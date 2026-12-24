/**
 * Transport-neutral helpers for the Telegram bot DSH plugin.
 *
 * This module intentionally has no DSH imports, so its filtering and Bot API
 * behaviour can be tested with plain Node.js.
 */

export const MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_BOT_API = 'https://api.telegram.org';
export const TELEGRAM_PRIVATE_CHAT_SCOPE = Object.freeze({ type: 'all_private_chats' });

const QUICK_COMMAND_DEFINITIONS = Object.freeze([
  Object.freeze({ command: 'workspaces', zh: '查看并选择 DSH 工作区', en: 'Choose a DSH workspace' }),
  Object.freeze({ command: 'sessions', zh: '选择当前工作区的 DSH 对话', en: 'Choose a DSH conversation' }),
  Object.freeze({ command: 'current', zh: '查看当前 DSH 对话与状态', en: 'Show the current DSH selection' }),
  Object.freeze({ command: 'new', zh: '新建并选择 DSH 对话', en: 'Start a new DSH conversation' }),
  Object.freeze({ command: 'detach', zh: '解除当前 DSH 对话绑定', en: 'Detach the DSH conversation' }),
  Object.freeze({ command: 'help', zh: '查看快捷指令帮助', en: 'Show quick command help' }),
]);

/**
 * Bot command menu shown by Telegram clients. Descriptions stay within the
 * Bot API's 3-256 character range for every supported language.
 * @param {'zh' | 'en'} [language]
 */
export function quickCommands(language = 'zh') {
  const key = language === 'en' ? 'en' : 'zh';
  return QUICK_COMMAND_DEFINITIONS.map(item => ({ command: item.command, description: item[key] }));
}

export class TelegramAbortError extends Error {
  constructor() {
    super('Telegram request aborted')
    this.name = 'TelegramAbortError'
  }
}

export class TelegramApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'TelegramApiError'
    this.code = options.code ?? 0
    this.fatal = options.fatal === true
    this.network = options.network === true
    this.retryAfterMs = options.retryAfterMs ?? null
  }
}

function canonicalTelegramId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value.trim())) return value.trim()
  return null
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

function authorName(from) {
  if (!from || typeof from !== 'object') return null
  const fullName = [from.first_name, from.last_name].filter(part => typeof part === 'string' && part.trim() !== '').join(' ').trim()
  return cleanText(fullName || (typeof from.username === 'string' ? from.username : ''), 120) || null
}

/**
 * Validate the non-secret part of this plugin's configuration.
 * @param {Record<string, unknown> | undefined} raw
 */
export function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {}
  if (config.allowedUserIds !== undefined && !Array.isArray(config.allowedUserIds)) {
    throw new Error('allowedUserIds 必须是 Telegram 用户 ID 数组。')
  }

  const allowedUserIds = []
  for (const value of config.allowedUserIds ?? []) {
    const id = canonicalTelegramId(value)
    if (id === null) throw new Error('allowedUserIds 必须包含正整数 Telegram 用户 ID。')
    if (!allowedUserIds.includes(id)) allowedUserIds.push(id)
  }

  let defaultChatId = allowedUserIds[0] ?? null
  if (config.defaultChatId !== undefined && config.defaultChatId !== null && config.defaultChatId !== '') {
    defaultChatId = canonicalTelegramId(config.defaultChatId)
    if (defaultChatId === null) throw new Error('defaultChatId 必须是正整数 Telegram 聊天 ID。')
    if (!allowedUserIds.includes(defaultChatId)) throw new Error('defaultChatId 必须位于 allowedUserIds 中。')
  }

  let pollTimeoutSeconds = Number(config.pollTimeoutSeconds ?? 25)
  if (!Number.isFinite(pollTimeoutSeconds)) pollTimeoutSeconds = 25
  pollTimeoutSeconds = Math.max(5, Math.min(50, Math.round(pollTimeoutSeconds)))

  if (config.proxyUrl !== undefined && config.proxyUrl !== null && typeof config.proxyUrl !== 'string') {
    throw new Error('proxyUrl 必须是字符串。')
  }
  const proxyUrl = typeof config.proxyUrl === 'string' ? config.proxyUrl.trim() : undefined

  return {
    allowedUserIds,
    allowedSet: new Set(allowedUserIds),
    defaultChatId,
    pollTimeoutSeconds,
    proxyUrl,
  }
}

export function normalizeBot(me) {
  if (!me || typeof me !== 'object') throw new Error('Telegram returned an invalid bot profile.')
  return {
    id: String(me.id ?? ''),
    firstName: cleanText(me.first_name, 120) || 'Bot',
    username: cleanText(me.username, 120) || null,
  }
}

/**
 * Only a non-bot sender in their own private chat may reach this personal bot.
 * Checking both sides also prevents an allowlisted user's messages in a group
 * from entering the personal inbox.
 */
export function isAllowedPrivateMessage(message, allowedSet) {
  if (!message || typeof message !== 'object' || !message.from || !message.chat) return false
  if (message.chat.type !== 'private' || message.from.is_bot === true) return false
  const fromId = canonicalTelegramId(message.from.id)
  const chatId = canonicalTelegramId(message.chat.id)
  return fromId !== null && chatId !== null && fromId === chatId && allowedSet.has(fromId)
}

export function isAllowedPrivateCallback(query, allowedSet) {
  if (!query || typeof query !== 'object' || !query.from || !query.message?.chat) return false
  if (query.message.chat.type !== 'private' || query.from.is_bot === true) return false
  if (typeof query.data !== 'string' || query.data.length === 0) return false
  const fromId = canonicalTelegramId(query.from.id)
  const chatId = canonicalTelegramId(query.message.chat.id)
  return fromId !== null && chatId !== null && fromId === chatId && allowedSet.has(fromId)
}

export function normalizeIncomingMessage(update, now = Date.now()) {
  const message = update?.message
  if (!message || typeof message !== 'object') return null
  const rawText = typeof message.text === 'string'
    ? message.text
    : typeof message.caption === 'string'
      ? message.caption
      : null
  const date = Number(message.date)
  const messageId = Number(message.message_id)
  return {
    id: `in:${String(update.update_id)}:${String(message.message_id)}`,
    direction: 'in',
    kind: rawText === null ? 'unsupported' : 'text',
    text: rawText === null ? '' : cleanText(rawText, MAX_MESSAGE_LENGTH),
    messageId: Number.isFinite(messageId) ? messageId : null,
    at: Number.isFinite(date) && date > 0 ? date * 1000 : now,
    author: authorName(message.from),
    username: typeof message.from?.username === 'string' ? cleanText(message.from.username, 120) : null,
  }
}

export function makeOutgoingMessage(sent, text, now = Date.now()) {
  const date = Number(sent?.date)
  const messageId = Number(sent?.message_id)
  return {
    id: `out:${String(sent?.message_id ?? 'local')}:${String(sent?.date ?? now)}`,
    direction: 'out',
    kind: 'text',
    text: cleanText(text, MAX_MESSAGE_LENGTH),
    messageId: Number.isFinite(messageId) ? messageId : null,
    at: Number.isFinite(date) && date > 0 ? date * 1000 : now,
    author: null,
    username: null,
  }
}

export function parseTelegramCommand(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const match = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return null
  return { name: match[1].toLowerCase(), rest: (match[2] ?? '').trim() }
}

export function formatDisplayText(value, maxLength = 80, fallback = '') {
  const text = typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    : ''
  if (text === '') return fallback
  const characters = Array.from(text)
  if (characters.length <= maxLength) return text
  return `${characters.slice(0, Math.max(1, maxLength - 1)).join('').trimEnd()}…`
}

export function extractAssistantText(records) {
  if (!Array.isArray(records)) return ''
  const seen = new Set()
  const events = []
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record?.event ?? record
    if (event?.type !== 'assistant/message' || seen.has(event.seq)) continue
    seen.add(event.seq)
    events.push(event)
  }
  events.sort((left, right) => Number(left.seq) - Number(right.seq))
  const parts = []
  for (const event of events) {
    const content = event?.data?.message?.content
    if (!Array.isArray(content)) continue
    const text = content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
    if (text !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

export function splitMessageText(text, maxLength = 3900, maxChunks = 4) {
  const source = typeof text === 'string' ? text : ''
  if (source === '') return { chunks: [], truncated: false }
  const chunks = []
  let index = 0
  while (index < source.length && chunks.length < maxChunks) {
    let end = Math.min(source.length, index + maxLength)
    if (end < source.length) {
      const codeUnit = source.charCodeAt(end - 1)
      if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF) end -= 1
      const newline = source.lastIndexOf('\n', end - 1)
      if (newline > index + Math.floor(maxLength * 0.6)) end = newline + 1
    }
    if (end <= index) end = Math.min(source.length, index + 1)
    chunks.push(source.slice(index, end))
    index = end
  }
  return { chunks, truncated: index < source.length }
}

function publicTelegramError(code, description, retryAfter, token) {
  const safeDescription = cleanText(description, 240).split(token).join('[redacted]')
  if (code === 401 || code === 404) {
    return new TelegramApiError('Bot Token 无效或已失效，请重新保存 Token。', { code, fatal: true })
  }
  if (code === 409) {
    return new TelegramApiError('Telegram 返回冲突：另一个程序正在轮询同一 Bot，或该 Bot 已设置 Webhook。', { code })
  }
  if (code === 429) {
    return new TelegramApiError('Telegram 请求过于频繁，正在稍后重试。', {
      code,
      retryAfterMs: Number.isFinite(retryAfter) ? Math.max(1000, retryAfter * 1000) : null,
    })
  }
  if (code === 403) {
    return new TelegramApiError(`Telegram 拒绝了请求${safeDescription ? `：${safeDescription}` : '。'}`, { code })
  }
  return new TelegramApiError(`Telegram API 请求失败${code ? `（${code}）` : ''}${safeDescription ? `：${safeDescription}` : '。'}`, { code })
}

/**
 * Create a small Bot API client that never includes the token in an error.
 * @param {string} token
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createTelegramApi(token, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持 fetch。')

  async function call(method, payload, signal, timeoutMs) {
    if (!token || typeof token !== 'string') {
      throw new TelegramApiError('未配置 Bot Token。', { code: 0 })
    }
    if (signal?.aborted) throw new TelegramAbortError()

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const forwardAbort = () => controller.abort()
    signal?.addEventListener('abort', forwardAbort, { once: true })

    let response
    let data = null
    try {
      response = await fetchImpl(`${TELEGRAM_BOT_API}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: controller.signal,
      })
      data = await response.json().catch(() => null)
    } catch {
      if (signal?.aborted) throw new TelegramAbortError()
      if (timedOut) {
        throw new TelegramApiError('连接 Telegram 超时，请检查网络或代理设置。', { code: 0, network: true })
      }
      throw new TelegramApiError('无法连接 Telegram Bot API，请检查网络或代理设置。', { code: 0, network: true })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }

    if (!response.ok || !data || data.ok !== true) {
      const code = Number(data?.error_code) || response.status
      const retryAfter = Number(data?.parameters?.retry_after)
      throw publicTelegramError(code, typeof data?.description === 'string' ? data.description : '', retryAfter, token)
    }
    return data.result
  }

  return {
    getMe(signal) {
      return call('getMe', {}, signal, 15000)
    },
    getUpdates({ offset, timeout }, signal) {
      const payload = { timeout, allowed_updates: ['message', 'callback_query'] }
      if (offset !== undefined && offset !== null) payload.offset = offset
      return call('getUpdates', payload, signal, (Number(timeout) + 20) * 1000)
    },
    sendMessage(chatId, text, signal, extra = {}) {
      return call('sendMessage', {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...extra,
      }, signal, 20000)
    },
    answerCallbackQuery(callbackQueryId, signal, text) {
      return call('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(typeof text === 'string' && text !== '' ? { text } : {}),
      }, signal, 10000)
    },
    setMyCommands(commands, { scope, languageCode } = {}, signal) {
      const payload = { commands }
      if (scope !== undefined) payload.scope = scope
      if (typeof languageCode === 'string' && languageCode !== '') payload.language_code = languageCode
      return call('setMyCommands', payload, signal, 10000)
    },
  }
}
