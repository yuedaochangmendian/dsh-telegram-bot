/**
 * Host half of the Telegram bot plugin: credential lookup, private-chat
 * allowlisting, Bot API long polling, local message history, and authenticated
 * same-origin routes consumed by the sidebar page.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_MESSAGE_LENGTH,
  MAX_TELEGRAM_DOCUMENT_BYTES,
  MAX_TELEGRAM_DOWNLOAD_BYTES,
  TELEGRAM_PRIVATE_CHAT_SCOPE,
  TelegramAbortError,
  TelegramApiError,
  createTelegramApi,
  formatTelegramMarkdown,
  isAllowedPrivateCallback,
  isAllowedPrivateMessage,
  makeOutgoingMessage,
  normalizeBot,
  normalizeConfig,
  normalizeIncomingMessage,
  quickCommands,
} from './core.js'
import { TelegramBridge } from './bridge.js'
import { createProxyFetch, resolveAutoProxyUrl } from './proxy.js'

export const inject = ['webServer', 'credentials', 'agents', 'workspaceRegistry', 'sessionController', 'fileUploads']

const API_PREFIX = '/plugins/dsh-telegram-bot'
const RECORD_KEY = 'dsh-telegram-bot/bot'
const MAX_MESSAGES = 80
const MAX_BODY_BYTES = 24 * 1024
const TOKEN_MAX_LENGTH = 256
const MAX_INBOUND_BACKLOG = 24
const INBOUND_OVERFLOW_NOTICE_INTERVAL_MS = 5_000

class HttpError extends Error {
  constructor(status, message, code = 'request_failed') {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

function telegramErrorCode(error) {
  if (!(error instanceof TelegramApiError)) return 'telegram_api_error'
  if (error.network) return 'telegram_unreachable'
  if (error.code === 401 || error.code === 404) return 'telegram_token_invalid'
  if (error.code === 409) return 'telegram_conflict'
  if (error.code === 429) return 'telegram_rate_limited'
  if (error.code === 403) return 'telegram_forbidden'
  return 'telegram_api_error'
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TelegramAbortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new TelegramAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(payload)
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += part.length
    if (total > MAX_BODY_BYTES) throw new HttpError(413, '请求内容过大。', 'body_too_large')
    chunks.push(part)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return {}
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw new HttpError(400, '请求内容不是有效的 JSON。', 'bad_request')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, '请求内容必须是一个 JSON 对象。', 'bad_request')
  }
  return value
}

function requestHeader(req, name) {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()]
}

function checkWriteRequest(req, webServer) {
  const contentType = requestHeader(req, 'content-type')
  const mediaType = typeof contentType === 'string' ? contentType.split(';', 1)[0].trim().toLowerCase() : ''
  if (mediaType !== 'application/json') {
    throw new HttpError(415, '请求必须使用 application/json。', 'unsupported_media_type')
  }
  const origin = requestHeader(req, 'origin')
  if (origin === undefined) return
  let trustedOrigin = null
  try {
    if (typeof webServer?.getOrigin === 'function') trustedOrigin = new URL(webServer.getOrigin()).origin
  } catch {
    trustedOrigin = null
  }
  let requestOrigin = null
  if (typeof origin === 'string' && origin !== 'null') {
    try {
      const parsed = new URL(origin)
      if (parsed.origin === origin) requestOrigin = parsed.origin
    } catch {
      requestOrigin = null
    }
  }
  if (trustedOrigin === null || requestOrigin === null || requestOrigin !== trustedOrigin) {
    throw new HttpError(403, '请求来源与 DSH Web 界面不一致。', 'origin_forbidden')
  }
}

function normalizeStoredHistory(value) {
  const stats = {
    received: Math.max(0, Number(value?.stats?.received) || 0),
    sent: Math.max(0, Number(value?.stats?.sent) || 0),
    ignored: Math.max(0, Number(value?.stats?.ignored) || 0),
  }
  const lastUpdateId = Number.isSafeInteger(Number(value?.lastUpdateId)) && Number(value.lastUpdateId) > 0
    ? Number(value.lastUpdateId)
    : 0
  const messages = []
  if (Array.isArray(value?.messages)) {
    for (const item of value.messages.slice(-MAX_MESSAGES)) {
      if (!item || (item.direction !== 'in' && item.direction !== 'out')) continue
      messages.push({
        id: typeof item.id === 'string' ? item.id : `${item.direction}:${String(item.at)}`,
        direction: item.direction,
        kind: item.kind === 'unsupported' ? 'unsupported' : 'text',
        text: typeof item.text === 'string' ? item.text.slice(0, MAX_MESSAGE_LENGTH) : '',
        messageId: Number.isFinite(Number(item.messageId)) ? Number(item.messageId) : null,
        at: Number.isFinite(Number(item.at)) ? Number(item.at) : Date.now(),
        author: typeof item.author === 'string' ? item.author.slice(0, 120) : null,
        username: typeof item.username === 'string' ? item.username.slice(0, 120) : null,
      })
    }
  }
  return {
    messages,
    stats,
    lastUpdateId,
    bridge: value?.bridge && typeof value.bridge === 'object' ? value.bridge : null,
  }
}

/**
 * Register the Telegram host plugin.
 * @param {any} ctx
 * @param {{ allowedUserIds?: Array<number|string>, defaultChatId?: number|string, pollTimeoutSeconds?: number }} [config]
 */
export function apply(ctx, config = {}) {
  const settings = normalizeConfig(config)
  const stateFile = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'telegram-bot', 'state.json')

  let disposed = false
  let ready = false
  let token = null
  let tokenConfigured = false
  let bot = null
  let status = 'starting'
  let lastError = null
  let lastErrorCode = null
  let lastSyncAt = null
  let updatedAt = Date.now()
  let messages = []
  let stats = { received: 0, sent: 0, ignored: 0 }
  let lastUpdateId = 0
  let generation = 0
  let pollingPromise = null
  let pollAbort = null
  let persistChain = Promise.resolve()
  let tokenQueue = Promise.resolve()
  let proxyFetchPromise = null
  let bridge = null
  const bridgeAbort = new AbortController()
  const inboundChains = new Map()
  const inboundOverflowNoticeAt = new Map()

  function log(level, message) {
    try {
      const logger = ctx.logger
      const fn = logger && typeof logger[level] === 'function' ? logger[level].bind(logger) : null
      fn?.(`[dsh-telegram-bot] ${message}`)
    } catch {
      // Logging must never change plugin behaviour.
    }
  }

  function touch() {
    updatedAt = Date.now()
  }

  function transition(nextStatus, nextError, nextErrorCode = null) {
    const changed = status !== nextStatus
    status = nextStatus
    lastError = nextError ?? null
    lastErrorCode = nextStatus === 'error' || nextStatus === 'reconnecting' ? nextErrorCode ?? null : null
    updatedAt = Date.now()
    if (!changed) return
    if (nextStatus === 'connected') {
      log('info', `已连接 Telegram Bot${bot?.username ? ` @${bot.username}` : ''}`)
    } else if (nextStatus === 'error') {
      log('warn', `连接异常：${lastError ?? '未知错误'}`)
    } else if (nextStatus === 'not_configured') {
      log('info', '尚未配置 Bot Token。')
    }
  }

  function snapshot() {
    return {
      ready,
      status,
      tokenConfigured,
      bot: bot ? { ...bot } : null,
      allowedUserIds: [...settings.allowedUserIds],
      defaultChatId: settings.defaultChatId,
      messages: messages.map(message => ({ ...message })),
      stats: { ...stats },
      lastError,
      lastErrorCode,
      lastSyncAt,
      updatedAt,
      bridge: bridge ? bridge.snapshot(settings.defaultChatId ?? settings.allowedUserIds[0] ?? '') : null,
      pollTimeoutSeconds: settings.pollTimeoutSeconds,
      maxMessageLength: MAX_MESSAGE_LENGTH,
    }
  }

  function queuePersist() {
    const payload = JSON.stringify({
      version: 1,
      messages,
      stats,
      lastUpdateId,
      bridge: bridge ? bridge.exportState() : null,
    })
    persistChain = persistChain.catch(() => {}).then(async () => {
      await mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 })
      const temporary = `${stateFile}.${process.pid}.${randomBytes(5).toString('hex')}.tmp`
      try {
        await writeFile(temporary, payload, { encoding: 'utf8', mode: 0o600 })
        await rename(temporary, stateFile)
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        throw error
      }
    }).catch(error => {
      log('warn', `无法保存本地消息记录（${error?.code ?? error?.name ?? 'unknown'}）`)
    })
    return persistChain
  }

  async function loadPersistedHistory() {
    try {
      const raw = await readFile(stateFile, 'utf8')
      const stored = normalizeStoredHistory(JSON.parse(raw))
      messages = stored.messages
      stats = stored.stats
      lastUpdateId = stored.lastUpdateId
      bridge?.importState(stored.bridge)
    } catch (error) {
      if (error?.code !== 'ENOENT') log('warn', '本地消息记录无法读取，将从空记录开始。')
    }
  }

  async function readTokenFromStore() {
    const record = await ctx.credentials.readRecord(RECORD_KEY)
    if (record?.kind !== 'api-key' || typeof record.key !== 'string') return null
    const value = record.key.trim()
    return value === '' ? null : value
  }

  function getProxyFetch() {
    if (!proxyFetchPromise) {
      proxyFetchPromise = (async () => {
        let proxyUrl = settings.proxyUrl
        if (proxyUrl === undefined) proxyUrl = await resolveAutoProxyUrl()
        if (!proxyUrl) return null
        try {
          return createProxyFetch(proxyUrl)
        } catch (error) {
          log('warn', `代理配置无效，将尝试直连（${error?.message ?? 'unknown'}）`)
          return null
        }
      })()
    }
    return proxyFetchPromise
  }

  async function telegramApi(tokenValue) {
    const fetchImpl = await getProxyFetch()
    return createTelegramApi(tokenValue, fetchImpl ? { fetchImpl } : undefined)
  }

  async function downloadIncomingFile(fileId, signal) {
    const api = await telegramApi(token)
    const info = await api.getFile(fileId, signal)
    const size = Number(info?.file_size)
    if (Number.isFinite(size) && size > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      const error = new Error('文件超过 Telegram 的 20 MB 下载上限，无法获取。')
      error.code = 'file_too_large'
      throw error
    }
    const filePath = typeof info?.file_path === 'string' ? info.file_path : ''
    if (filePath === '') {
      const error = new Error('Telegram 没有返回可下载的文件路径。')
      error.code = 'file_download_failed'
      throw error
    }
    return api.downloadFile(filePath, signal)
  }

  async function syncQuickCommands(api, signal) {
    let synced = true
    for (const [language, languageCode] of [['zh', undefined], ['en', 'en']]) {
      try {
        await api.setMyCommands(
          quickCommands(language),
          {
            scope: TELEGRAM_PRIVATE_CHAT_SCOPE,
            ...(languageCode ? { languageCode } : {}),
          },
          signal,
        )
      } catch (error) {
        if (signal?.aborted || error?.name === 'TelegramAbortError') return false
        synced = false
        log('warn', `Telegram 快捷指令同步失败（${language}：${error?.code ?? error?.name ?? 'unknown'}）`)
      }
    }
    return synced
  }

  function active(mine) {
    return !disposed && mine === generation
  }

  function stopPolling() {
    generation += 1
    pollAbort?.abort()
    pollAbort = null
  }

  function processUpdates(updates) {
    let changed = false
    const events = []
    const ordered = [...updates].sort((a, b) => Number(a?.update_id) - Number(b?.update_id))
    for (const update of ordered) {
      const updateId = Number(update?.update_id)
      if (!Number.isSafeInteger(updateId) || updateId <= lastUpdateId) continue
      lastUpdateId = updateId
      changed = true
      if (update?.callback_query) {
        if (isAllowedPrivateCallback(update.callback_query, settings.allowedSet)) {
          events.push({ type: 'callback', callback: update.callback_query })
        } else {
          stats.ignored += 1
        }
        continue
      }
      const message = update?.message
      if (!message || typeof message !== 'object') continue
      if (!isAllowedPrivateMessage(message, settings.allowedSet)) {
        stats.ignored += 1
        continue
      }
      const normalized = normalizeIncomingMessage(update)
      if (!normalized) continue
      const file = normalized.kind === 'file' ? normalized.file : null
      if (file) {
        const visible = { ...normalized, kind: 'text' }
        delete visible.file
        delete visible.caption
        messages.push(visible)
      } else {
        messages.push(normalized)
      }
      if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES)
      stats.received += 1
      events.push({
        type: 'message',
        chatId: String(message.chat.id),
        text: file ? normalized.caption : normalized.text,
        kind: normalized.kind,
        file,
      })
    }
    if (changed) {
      touch()
      void queuePersist()
    }
    return events
  }

  function scheduleInbound(chatId, operation) {
    if (!chatId || !bridge) return false
    let state = inboundChains.get(chatId)
    if (state && state.pending >= MAX_INBOUND_BACKLOG) return false
    if (!state) {
      state = { tail: Promise.resolve(), pending: 0 }
      inboundChains.set(chatId, state)
    }
    state.pending += 1
    const next = state.tail.catch(() => {}).then(operation).catch(error => {
      log('warn', `Telegram 入站处理失败（${error?.name ?? 'unknown'}）`)
    }).finally(() => {
      state.pending -= 1
      if (inboundChains.get(chatId) === state && state.pending === 0) inboundChains.delete(chatId)
    })
    state.tail = next
    return true
  }

  async function notifyInboundOverflow(chatId) {
    const now = Date.now()
    const previous = inboundOverflowNoticeAt.get(chatId)
    if (previous !== undefined && now - previous < INBOUND_OVERFLOW_NOTICE_INTERVAL_MS) return
    inboundOverflowNoticeAt.set(chatId, now)
    log('warn', 'Telegram 入站处理积压达到上限，已丢弃最迟到达的更新。')
    try {
      await sendOutbound(chatId, '⚠️ 短时间内收到的消息过多，部分消息未处理。请稍后重发。')
    } catch (error) {
      log('warn', `Telegram 入站积压提示发送失败（${error?.name ?? 'unknown'}）`)
    }
  }

  function dispatchAcceptedUpdates(events) {
    if (!bridge) return
    for (const event of events) {
      if (event.type === 'message') {
        if (!scheduleInbound(event.chatId, () => bridge.handleMessage(event.chatId, event.text, event.kind, event.file))) {
          void notifyInboundOverflow(event.chatId)
        }
      } else if (event.type === 'callback') {
        const callback = event.callback
        const chatId = String(callback.message?.chat?.id ?? callback.from?.id ?? '')
        const accepted = scheduleInbound(chatId, async () => {
          try {
            const api = await telegramApi(token)
            await api.answerCallbackQuery(callback.id)
          } catch (error) {
            log('warn', `Telegram 按钮应答失败（${error?.name ?? 'unknown'}）`)
          }
          await bridge.handleCallback(chatId, typeof callback.data === 'string' ? callback.data : '')
        })
        if (!accepted) void notifyInboundOverflow(chatId)
      }
    }
  }

  async function pollLoop(mine, tokenValue, signal) {
    const api = await telegramApi(tokenValue)
    let backoff = 2000
    let commandsSynced = false
    while (active(mine) && !signal.aborted) {
      try {
        if (!bot) {
          const me = await api.getMe(signal)
          if (!active(mine)) return
          bot = normalizeBot(me)
          lastSyncAt = Date.now()
          transition('connected', null)
        }
        if (!commandsSynced) {
          commandsSynced = await syncQuickCommands(api, signal)
          if (!active(mine) || signal.aborted) return
        }
        const updates = await api.getUpdates({
          offset: lastUpdateId > 0 ? lastUpdateId + 1 : undefined,
          timeout: settings.pollTimeoutSeconds,
        }, signal)
        if (!active(mine)) return
        if (Array.isArray(updates) && updates.length > 0) {
          const accepted = processUpdates(updates)
          if (accepted.length > 0) dispatchAcceptedUpdates(accepted)
        }
        lastSyncAt = Date.now()
        transition('connected', null)
        backoff = 2000
      } catch (error) {
        if (!active(mine) || signal.aborted || error?.name === 'TelegramAbortError') return
        if (error instanceof TelegramApiError && error.fatal) {
          transition('error', error.message, telegramErrorCode(error))
          return
        }
        transition(
          'reconnecting',
          error instanceof TelegramApiError ? error.message : 'Telegram 连接暂时中断，正在重试。',
          telegramErrorCode(error),
        )
        const wait = error?.retryAfterMs ?? backoff
        backoff = Math.min(backoff * 2, 30000)
        try {
          await delay(wait, signal)
        } catch {
          return
        }
      }
    }
  }

  async function restartPolling(knownBot = null) {
    const previous = pollingPromise
    stopPolling()
    if (previous) await previous.catch(() => {})
    if (disposed) return
    if (!token) {
      bot = null
      transition('not_configured', null)
      return
    }
    const mine = generation + 1
    generation = mine
    const abort = new AbortController()
    pollAbort = abort
    bot = knownBot
    if (knownBot) lastSyncAt = Date.now()
    transition(knownBot ? 'connected' : 'connecting', null)
    const job = pollLoop(mine, token, abort.signal).catch(error => {
      if (active(mine)) {
        log('warn', `轮询异常停止（${error?.name ?? 'unknown'}）`)
        transition('error', 'Telegram 轮询异常停止，请点击刷新重试。', 'poll_failed')
      }
    }).finally(() => {
      if (pollingPromise === job) {
        pollingPromise = null
        pollAbort = null
      }
    })
    pollingPromise = job
  }

  function validateTokenInput(raw) {
    if (typeof raw !== 'string') throw new HttpError(400, '请输入 Bot Token。', 'token_empty')
    const value = raw.trim()
    if (value === '') throw new HttpError(400, '请输入 Bot Token。', 'token_empty')
    if (value.length > TOKEN_MAX_LENGTH) throw new HttpError(400, 'Bot Token 过长。', 'token_too_long')
    if (/[\s\x00-\x1f\x7f]/.test(value)) throw new HttpError(400, 'Bot Token 格式不正确。', 'token_invalid_format')
    return value
  }

  function enqueueTokenOperation(operation) {
    const run = tokenQueue.then(operation)
    tokenQueue = run.catch(() => {})
    return run
  }

  function saveToken(raw) {
    return enqueueTokenOperation(async () => {
      const nextToken = validateTokenInput(raw)
      const me = await (await telegramApi(nextToken)).getMe()
      const nextBot = normalizeBot(me)
      if (disposed) throw new HttpError(503, '插件已停止。', 'plugin_disposed')
      const previousToken = token
      const previousConfigured = tokenConfigured
      token = nextToken
      tokenConfigured = true
      bot = nextBot
      lastError = null
      lastSyncAt = Date.now()
      touch()
      try {
        await ctx.credentials.modifyRecord(RECORD_KEY, async () => ({ kind: 'api-key', key: nextToken }))
      } catch (error) {
        token = previousToken
        tokenConfigured = previousConfigured
        bot = null
        log('warn', `保存 Telegram Bot Token 失败（${error?.name ?? 'unknown'}）`)
        await restartPolling()
        throw new HttpError(500, '无法保存 Bot Token，请稍后重试。', 'save_failed')
      }
      await restartPolling(nextBot)
      return snapshot()
    })
  }

  function disconnect() {
    return enqueueTokenOperation(async () => {
      if (!token && !tokenConfigured) {
        await ctx.credentials.deleteRecord(RECORD_KEY)
        await restartPolling()
        return snapshot()
      }
      token = null
      tokenConfigured = false
      bot = null
      lastError = null
      touch()
      try {
        await ctx.credentials.deleteRecord(RECORD_KEY)
      } catch (error) {
        log('warn', `移除 Telegram Bot Token 失败（${error?.name ?? 'unknown'}）`)
        try {
          const restored = await readTokenFromStore()
          token = restored
          tokenConfigured = restored !== null
          await restartPolling()
        } catch {
          transition('error', '无法读取 DSH 凭据库。', 'credentials_unavailable')
        }
        throw new HttpError(500, '无法断开 Bot 连接，请稍后重试。', 'disconnect_failed')
      }
      await restartPolling()
      return snapshot()
    })
  }

  async function refreshConnection() {
    if (!token) throw new HttpError(409, '尚未配置 Bot Token。', 'not_connected')
    try {
      const me = await (await telegramApi(token)).getMe()
      const nextBot = normalizeBot(me)
      bot = nextBot
      if (!pollingPromise) {
        await restartPolling(nextBot)
      } else {
        lastSyncAt = Date.now()
        transition('connected', null)
      }
      return snapshot()
    } catch (error) {
      if (error instanceof TelegramApiError && error.fatal) {
        stopPolling()
        transition('error', error.message, telegramErrorCode(error))
      }
      throw error
    }
  }

  async function sendOutbound(chatId, rawText, extra = undefined, options = undefined) {
    if (!token || !tokenConfigured) throw new HttpError(409, '请先连接 Telegram Bot。', 'not_connected')
    const chat = String(chatId)
    if (!settings.allowedSet.has(chat)) throw new HttpError(403, '接收者不在 Telegram 白名单中。', 'no_recipient')
    if (typeof rawText !== 'string' || rawText.trim() === '') throw new HttpError(400, '消息内容无效。', 'message_empty')
    const text = rawText
    if (text.length > MAX_MESSAGE_LENGTH) throw new HttpError(400, `消息不能超过 ${MAX_MESSAGE_LENGTH} 个字符。`, 'message_too_long')
    const api = await telegramApi(token)
    let sent
    if (options?.markdown === true) {
      const formatted = formatTelegramMarkdown(text)
      try {
        sent = await api.sendMessage(chat, formatted, undefined, {
          ...(extra ?? {}),
          parse_mode: 'MarkdownV2',
        })
      } catch (error) {
        if (!(error instanceof TelegramApiError) || error.code !== 400) throw error
        log('warn', 'Telegram 拒绝了 Markdown 格式，已改为纯文本重试。')
        sent = await api.sendMessage(chat, text, undefined, extra ?? {})
      }
    } else {
      sent = await api.sendMessage(chat, text, undefined, extra ?? {})
    }
    messages.push(makeOutgoingMessage(sent, text))
    if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES)
    stats.sent += 1
    touch()
    await queuePersist()
    return sent
  }

  async function sendOutboundDocument(chatId, file, caption = '', signal = undefined) {
    if (!token || !tokenConfigured) throw new HttpError(409, '请先连接 Telegram Bot。', 'not_connected')
    const chat = String(chatId)
    if (!settings.allowedSet.has(chat)) throw new HttpError(403, '接收者不在 Telegram 白名单中。', 'no_recipient')
    const hasData = file && file.data !== undefined && file.data !== null
    const hasPath = file && typeof file.path === 'string' && file.path !== ''
    if (!file || typeof file.filename !== 'string' || (!hasData && !hasPath)) {
      throw new HttpError(400, '文件内容无效。', 'file_empty')
    }
    let data = null
    if (hasData) {
      data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data)
      if (data.length > MAX_TELEGRAM_DOCUMENT_BYTES) {
        throw new HttpError(413, '文件超过 Telegram 的 50 MB 上限。', 'file_too_large')
      }
    }
    const filename = file.filename.slice(0, 160)
    const api = await telegramApi(token)
    if (signal?.aborted) {
      const error = new TelegramAbortError()
      error.deliveryOutcome = 'not_sent'
      throw error
    }
    const sent = await api.sendDocument(chat, hasData ? { filename, data } : { filename, path: file.path }, caption, signal)
    if (!Number.isSafeInteger(Number(sent?.message_id)) || Number(sent?.message_id) <= 0) {
      // Calculate a fresh receipt at this final boundary as well, when a
      // different TelegramApi implementation is injected into the host.
      throw new HttpError(502, 'Telegram 未确认文档回执，请先核对是否已收到。', 'file_delivery_unconfirmed')
    }
    const record = caption ? `📎 ${filename}\n${caption}` : `📎 ${filename}`
    messages.push(makeOutgoingMessage(sent, record))
    if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES)
    stats.sent += 1
    touch()
    await queuePersist()
    return sent
  }

  async function sendText(rawText) {
    if (!token || !tokenConfigured) throw new HttpError(409, '请先连接 Telegram Bot。', 'not_connected')
    if (!settings.defaultChatId) throw new HttpError(409, '尚未配置允许接收消息的 Telegram 用户 ID。', 'no_recipient')
    if (typeof rawText !== 'string') throw new HttpError(400, '请输入要发送的消息。', 'message_empty')
    const text = rawText.trim()
    if (text === '') throw new HttpError(400, '请输入要发送的消息。', 'message_empty')
    if (text.length > MAX_MESSAGE_LENGTH) throw new HttpError(400, `消息不能超过 ${MAX_MESSAGE_LENGTH} 个字符。`, 'message_too_long')
    try {
      await sendOutbound(settings.defaultChatId, text, undefined, { markdown: true })
    } catch (error) {
      if (error instanceof TelegramApiError && error.fatal) {
        stopPolling()
        transition('error', error.message, telegramErrorCode(error))
      }
      throw error
    }
    return snapshot()
  }

  async function handleCredentialChange(key) {
    if (disposed || String(key) !== RECORD_KEY) return
    let nextToken
    try {
      nextToken = await readTokenFromStore()
    } catch {
      return
    }
    if (nextToken === token) return
    token = nextToken
    tokenConfigured = nextToken !== null
    bot = null
    lastError = null
    touch()
    await restartPolling()
  }

  bridge = new TelegramBridge({
    ctx,
    allowedSet: settings.allowedSet,
    sendText: (chatId, text, extra, options) => sendOutbound(chatId, text, extra, options),
    sendDocument: (chatId, file, caption, signal) => sendOutboundDocument(chatId, file, caption, signal),
    downloadFile: (fileId, signal) => downloadIncomingFile(fileId, signal),
    onChange: () => {
      touch()
      void queuePersist()
    },
    log,
    signal: bridgeAbort.signal,
  })

  function registerRoute(routePath, method, operation) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: `${API_PREFIX}${routePath}`,
      auth: 'required',
      handler: async (req, res, peer) => {
        try {
          if (req.method !== method) {
            sendJson(res, 405, { ok: false, error: '不支持的请求方法。', code: 'method_not_allowed' }, { allow: method })
            return
          }
          if (!peer || peer.principal?.kind !== 'owner') {
            sendJson(res, 403, { ok: false, error: '仅 DSH 的所有者可以操作 Telegram 连接。', code: 'forbidden' })
            return
          }
          if (method === 'POST') checkWriteRequest(req, ctx.webServer)
          await operation(req, res)
        } catch (error) {
          if (error instanceof HttpError) {
            sendJson(res, error.status, { ok: false, error: error.message, code: error.code })
            return
          }
          if (error instanceof TelegramApiError) {
            const status = routePath === '/token' ? 400 : 502
            sendJson(res, status, { ok: false, error: error.message, code: telegramErrorCode(error) })
            return
          }
          if (error?.deliveryOutcome === 'unknown' && method === 'POST') {
            // Direct side-panel sends do not retry after an ambiguous write.
            sendJson(res, 502, { ok: false, error: '发送结果未确认，请先在 Telegram 核对。', code: 'delivery_unconfirmed' })
            return
          }
          log('warn', `API ${routePath} 处理失败（${error?.name ?? 'unknown'}）`)
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: '操作失败，请稍后重试。', code: 'request_failed' })
          else try { res.end() } catch {}
        }
      },
    }), `telegram: route ${routePath}`)
  }

  registerRoute('/state', 'GET', async (_req, res) => {
    sendJson(res, 200, snapshot())
  })

  registerRoute('/token', 'POST', async (req, res) => {
    const body = await readJsonBody(req)
    const next = await saveToken(body.token)
    sendJson(res, 200, { ok: true, state: next })
  })

  registerRoute('/refresh', 'POST', async (_req, res) => {
    const next = await refreshConnection()
    sendJson(res, 200, { ok: true, state: next })
  })

  registerRoute('/send', 'POST', async (req, res) => {
    const body = await readJsonBody(req)
    const next = await sendText(body.text)
    sendJson(res, 200, { ok: true, state: next })
  })

  registerRoute('/disconnect', 'POST', async (_req, res) => {
    const next = await disconnect()
    sendJson(res, 200, { ok: true, state: next })
  })

  ctx.effect(() => ctx.on('credentials/record-updated', key => {
    if (String(key) === RECORD_KEY) void handleCredentialChange(key)
  }), 'telegram: credential updates')

  ctx.effect(() => () => {
    disposed = true
    ready = false
    bridgeAbort.abort()
    bridge?.dispose()
    stopPolling()
    inboundChains.clear()
    inboundOverflowNoticeAt.clear()
  }, 'telegram: polling lifecycle')

  async function bootstrap() {
    await loadPersistedHistory()
    if (disposed) return
    try {
      token = await readTokenFromStore()
      tokenConfigured = token !== null
    } catch {
      ready = true
      transition('error', '无法读取 DSH 凭据库。', 'credentials_unavailable')
      return
    }
    if (disposed) return
    ready = true
    await restartPolling()
  }

  void bootstrap().catch(error => {
    if (disposed) return
    ready = true
    log('warn', `插件启动失败（${error?.name ?? 'unknown'}）`)
    transition('error', 'Telegram 插件启动失败，请重新加载插件。', 'startup_failed')
  })
}
