/**
 * DSH conversation bridge used by the Telegram host plugin.
 *
 * It owns per-chat workspace/session selection, inline-keyboard callbacks,
 * and a bounded per-chat queue that submits prompts to the selected Session
 * and relays assistant text back to Telegram.
 */

import { createHash, randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import nodePath from 'node:path'
import { ChatQueue } from './chat-queue.js'
import { ChoiceCards } from './callback-cards.js'
import { Semaphore } from './semaphore.js'
import { takeFileSnapshot } from './file-snapshot.js'
import {
  MAX_TELEGRAM_DOCUMENT_BYTES,
  MAX_TELEGRAM_DOWNLOAD_BYTES,
  extractAssistantText,
  extractAssistantFileLinks,
  extractPresentedFiles,
  extractRecentConversation,
  formatDisplayText,
  parseTelegramCommand,
  splitMessageText,
} from './core.js'

const MAX_WORKSPACES_SHOWN = 15
const MAX_SESSIONS_SHOWN = 20
const WAIT_SLICE_MS = 30_000
const PROGRESS_AFTER_MS = 60_000
const RECENT_MESSAGE_LIMIT = 4
const RECENT_TEXT_LENGTH = 280
const RECENT_PAGE_MESSAGES = 80
const RECENT_MAX_PAGES = 3
const RECENT_REQUEST_TIMEOUT_MS = 15_000
const RECENT_FRESH_MS = 15_000
const RECENT_ERROR_FRESH_MS = 30_000
const MAX_TURN_FILES = 10
const MAX_TURN_FILE_NOTICES = 5
const FILE_DELIVERY_UNCONFIRMED = '⚠️ 文件发送结果未确认，请先在 Telegram 核对，不要重复发送。'
const FILE_DELIVERY_CHANGED = '文件在发送前发生变化，未发送。'
const FILE_DELIVERY_CANCELLED = '插件已停用，文件发送已取消。'
const TURN_FILES_PAGE_MESSAGES = 80
const TURN_FILES_MAX_PAGES = 6
const TURN_FILES_REQUEST_TIMEOUT_MS = 15_000
const FILE_DOWNLOAD_TIMEOUT_MS = 130_000
const FILE_UPLOAD_TIMEOUT_MS = 30_000
const PROMPT_TIMEOUT_MS = 20_000
const WAIT_OUTPUT_MESSAGES = 100
const INPUT_REQUIRED_POLL_MS = 500
const MAX_CONCURRENT_FILE_TRANSFERS = 2
const INPUT_REQUIRED_NOTICE = '⚠️ 这个对话需要你先在 DSH 中处理确认或问题，机器人无法代你批准。处理后可在这里继续发消息。'
const INPUT_REQUIRED_STEER_NOTICE = '⚠️ 这个对话需要你先在 DSH 中处理确认或问题，机器人无法代你批准。处理后会继续等待已插队消息的结果。'
const TRUNCATED_NOTICE = '⚠️ 本轮助手消息超过 100 条，较早内容未转发；请在 DSH 查看完整记录。'

const HELP_TEXT = [
  'DSH 对话桥接',
  '',
  '/workspaces — 查看工作区并点击选择',
  '/sessions — 查看当前工作区的对话',
  '/use <编号> — 选择当前工作区的某个对话',
  '/new [标题] — 在当前工作区新建并选择对话',
  '/current — 查看当前工作区、对话、最近交流和任务状态',
  '/detach — 解除当前对话绑定',
  '/help — 查看这份帮助',
  '',
  '在 Telegram 输入 / 或点聊天菜单按钮，可直接选择快捷指令。',
  '选定对话后，直接发送文字就会交给它继续任务，完成后回复会发回这里。',
  '任务运行中再发消息会立即插队，在下一步处理，不用等整轮回复结束。',
  '也可以直接发送文件或图片作为附件；文件会下载并附加到所选 DSH 对话（单个不超过 20 MB）。',
  '助手通过 present 交付的文件，或回复中指向当前工作区内的本地文件链接，也会作为文档发送到这里。',
  '需要你在 DSH 中确认或回答的问题不会由机器人代为批准；若已有插队消息，处理后会继续等待结果。',
].join('\n')

function callbackRef(id) {
  return createHash('sha256').update(String(id)).digest('base64url').slice(0, 16)
}

function callbackToken(prefix, id) {
  const value = `${prefix}:${id}`
  return Buffer.byteLength(value, 'utf8') <= 64 ? value : `${prefix}@${callbackRef(id)}`
}

function parsePositiveIndex(value) {
  if (!/^[1-9]\d*$/.test(value)) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

function recentTimeLabel(value) {
  const timestamp = Number(value)
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  const options = sameDay
    ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : sameYear
      ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  try {
    return new Intl.DateTimeFormat('zh-CN', options).format(date)
  } catch {
    return date.toLocaleString('zh-CN', options)
  }
}

export class TelegramBridge {
  constructor({
    ctx,
    allowedSet,
    sendText,
    sendDocument = null,
    downloadFile = null,
    onChange = () => {},
    log = () => {},
    signal,
    queueLimit = 12,
    fileTransfers = new Semaphore(MAX_CONCURRENT_FILE_TRANSFERS),
    choiceCards = new ChoiceCards(),
  }) {
    this.ctx = ctx
    this.allowedSet = allowedSet
    this.sendText = sendText
    this.sendDocument = sendDocument
    this.downloadFile = downloadFile
    this.onChange = onChange
    this.log = log
    this.signal = signal ?? new AbortController().signal
    this.queueLimit = queueLimit
    this.disposed = false
    this.workspaceByChat = new Map()
    this.bindingByChat = new Map()
    this.labelsByChat = new Map()
    this.queues = new Map()
    this.recentByChat = new Map()
    this.recentRequests = new Map()
    this.fileTransfers = fileTransfers
    this.choiceCards = choiceCards
  }

  importState(value) {
    this.workspaceByChat.clear()
    this.bindingByChat.clear()
    this.labelsByChat.clear()
    this.recentByChat.clear()
    this.recentRequests.clear()
    this.choiceCards.dispose()
    if (!value || typeof value !== 'object') return

    const validChat = chatId => typeof chatId === 'string' && this.allowedSet.has(chatId)
    if (value.workspaces && typeof value.workspaces === 'object' && !Array.isArray(value.workspaces)) {
      for (const [chatId, workspaceId] of Object.entries(value.workspaces)) {
        if (validChat(chatId) && typeof workspaceId === 'string' && workspaceId !== '') {
          this.workspaceByChat.set(chatId, workspaceId)
        }
      }
    }
    if (value.bindings && typeof value.bindings === 'object' && !Array.isArray(value.bindings)) {
      for (const [chatId, sessionId] of Object.entries(value.bindings)) {
        if (validChat(chatId) && typeof sessionId === 'string' && sessionId !== '') {
          this.bindingByChat.set(chatId, sessionId)
        }
      }
    }
    if (value.labels && typeof value.labels === 'object' && !Array.isArray(value.labels)) {
      for (const [chatId, raw] of Object.entries(value.labels)) {
        if (!validChat(chatId) || !raw || typeof raw !== 'object') continue
        const label = {}
        for (const key of ['workspaceTitle', 'workspacePath', 'sessionTitle']) {
          if (typeof raw[key] === 'string') label[key] = raw[key].slice(0, 500)
        }
        this.labelsByChat.set(chatId, label)
      }
    }
  }

  exportState() {
    return {
      workspaces: Object.fromEntries(this.workspaceByChat),
      bindings: Object.fromEntries(this.bindingByChat),
      labels: Object.fromEntries([...this.labelsByChat].map(([chatId, label]) => [chatId, { ...label }])),
    }
  }

  snapshot(chatId) {
    const chat = String(chatId ?? '')
    const workspaceId = this.workspaceByChat.get(chat) ?? null
    let workspace = null
    if (workspaceId) {
      try {
        const found = this.ctx.workspaceRegistry?.get(workspaceId)
        if (found) {
          workspace = {
            id: found.id,
            title: formatDisplayText(found.title, 100, found.id),
            path: this.#workspacePath(found) ?? null,
          }
        }
      } catch {
        workspace = null
      }
    }

    const sessionId = this.bindingByChat.get(chat) ?? null
    let session = null
    if (sessionId) {
      const label = this.labelsByChat.get(chat)?.sessionTitle
      session = {
        id: sessionId,
        title: formatDisplayText(label, 120, `未命名对话 · ${String(sessionId).slice(-8)}`),
        running: this.#isRunning(sessionId),
      }
    }
    if (sessionId && !this.disposed) {
      const inFlight = this.recentRequests.get(chat)
      if ((!inFlight || inFlight.sessionId !== sessionId) && !this.#recentFresh(chat, sessionId)) {
        void this.refreshRecent(chat).catch(() => {})
      }
    }
    const recent = sessionId ? this.#recentSnapshot(chat, sessionId) : null
    const queue = this.queues.get(chat)
    const pending = queue?.pending ?? 0
    const active = queue?.active === true
    return { workspace, session, recent, pending, active, totalPending: pending + (active ? 1 : 0) }
  }

  dispose() {
    this.disposed = true
    for (const queue of this.queues.values()) queue.dispose()
    this.queues.clear()
    this.recentByChat.clear()
    this.recentRequests.clear()
  }

  async refreshRecent(chatId, { force = false } = {}) {
    const chat = String(chatId ?? '')
    if (this.disposed || !this.allowedSet.has(chat)) return null
    const sessionId = this.bindingByChat.get(chat) ?? null
    if (!sessionId) {
      this.recentByChat.delete(chat)
      return null
    }
    const inFlight = this.recentRequests.get(chat)
    if (inFlight && inFlight.sessionId === sessionId && !force) return inFlight.promise
    if (!force && this.#recentFresh(chat, sessionId)) return this.#recentSnapshot(chat, sessionId)

    const previous = this.recentByChat.get(chat)
    const cached = previous && previous.sessionId === sessionId ? previous : null
    const request = { sessionId }
    this.recentRequests.set(chat, request)
    this.recentByChat.set(chat, {
      sessionId,
      messages: (cached?.messages ?? []).map(message => ({ ...message })),
      fetchedAt: cached?.fetchedAt ?? 0,
      loading: true,
      error: false,
    })
    request.promise = (async () => {
      try {
        const messages = await this.#readRecentConversation(sessionId)
        if (this.disposed || this.recentRequests.get(chat) !== request) {
          return this.#recentSnapshot(chat, this.bindingByChat.get(chat) ?? sessionId)
        }
        if (this.bindingByChat.get(chat) !== sessionId) {
          return this.#recentSnapshot(chat, this.bindingByChat.get(chat) ?? null)
        }
        this.recentByChat.set(chat, {
          sessionId,
          messages,
          fetchedAt: Date.now(),
          loading: false,
          error: false,
        })
        return this.#recentSnapshot(chat, sessionId)
      } catch (error) {
        if (this.disposed || this.signal?.aborted || error?.name === 'AbortError') {
          if (this.recentRequests.get(chat) === request) this.recentByChat.delete(chat)
          return null
        }
        this.log('warn', `读取最近对话失败（${error?.code ?? error?.name ?? 'unknown'}）`)
        if (this.recentRequests.get(chat) === request) {
          this.recentByChat.set(chat, {
            sessionId,
            messages: (cached?.messages ?? []).map(message => ({ ...message })),
            fetchedAt: Date.now(),
            loading: false,
            error: true,
          })
        }
        return this.#recentSnapshot(chat, this.bindingByChat.get(chat) ?? sessionId)
      } finally {
        if (this.recentRequests.get(chat) === request) this.recentRequests.delete(chat)
      }
    })()
    return request.promise
  }

  async handleMessage(chatId, text, kind = 'text', file = null) {
    const chat = String(chatId)
    if (this.disposed || !this.allowedSet.has(chat)) return
    try {
      if (file && typeof file === 'object') {
        await this.#acceptPlainText(chat, typeof text === 'string' ? text : '', file)
        return
      }
      if (kind !== 'text') {
        await this.#safeSend(chat, '目前只支持文本和文件消息。发送 /help 查看可用命令。')
        return
      }
      const command = parseTelegramCommand(text)
      if (command) {
        await this.#handleCommand(chat, command)
        return
      }
      await this.#acceptPlainText(chat, text)
    } catch (error) {
      this.log('warn', `Telegram 命令处理失败（${error?.code ?? error?.name ?? 'unknown'}）`)
      await this.#safeSend(chat, `⚠️ 操作失败：${this.#friendlyError(error)}`)
    }
  }

  async handleCallback(chatId, data) {
    const chat = String(chatId)
    if (this.disposed || !this.allowedSet.has(chat)) return false
    try {
      const text = typeof data === 'string' ? data : ''
      if (text === 'wslist') {
        await this.#sendWorkspaceList(chat)
        return true
      }
      if (text.startsWith('v2:')) {
        const { card, option, code: refusal } = this.choiceCards.claim(chat, text)
        if (refusal) {
          await this.#safeSend(chat, refusal === 'choice_expired'
            ? '按钮已过期或处理过，请重新打开列表。' : '按钮已失效，请重新打开列表。')
          return true
        }
        const claim = { card, option }
        try {
          if (claim.card.kind === 'workspaces') {
            const workspace = this.#allWorkspaces().find(item => item.id === claim.option.id)
            this.choiceCards.supersede(chat, 'workspaces')
            if (!workspace) throw Object.assign(new Error('工作区不可用。'), { code: 'choice_expired' })
            this.choiceCards.settle(claim.card.nonce)
            this.#setWorkspace(chat, workspace)
            await this.#sendSessionList(chat, `已选择工作区：${formatDisplayText(workspace.title, 60, workspace.id)}`)
          } else if (claim.card.kind === 'sessions') {
            this.choiceCards.supersede(chat, 'sessions')
            const current = this.#currentWorkspace(chat)
            if (!current || current.id !== claim.option.workspaceId) {
              this.choiceCards.settle(claim.card.nonce)
              throw Object.assign(new Error('当前工作区已切换。'), { code: 'choice_expired' })
            }
            const summaries = await this.#summaries()
            const summariesArchive = this.#archivedSet()
            const choices = this.#sessionChoices(current, summaries, summariesArchive)
            const claimedSessionId = String(claim.option.id)
            const choice = choices.find(candidate => String(candidate.id) === claimedSessionId)
            if (!choice) {
              this.choiceCards.settle(claim.card.nonce)
              throw Object.assign(new Error('对话不可用。'), { code: 'choice_expired' })
            }
            this.choiceCards.settle(claim.card.nonce)
            await this.#bindSession(chat, current, choice)
          } else throw Object.assign(new Error('按钮不支持。'), { code: 'choice_invalid' })
        } finally {
          this.choiceCards.settle(claim.card.nonce)
        }
        return true
      }
      if (text.startsWith('ws:') || text.startsWith('ws@') || text.startsWith('ws#')) {
        if (text.startsWith('ws#')) {
          await this.#safeSend(chat, '按钮已过期，请重新发送 /workspaces 选择工作区。')
          return true
        }
        const workspaces = this.#allWorkspaces()
        const workspace = text.startsWith('ws:')
          ? workspaces.find(candidate => candidate.id === text.slice(3))
          : workspaces.find(candidate => callbackRef(candidate.id) === text.slice(3))
        if (!workspace) {
          await this.#safeSend(chat, '列表已变化，请重新发送 /workspaces 选择工作区。')
          return true
        }
        this.#setWorkspace(chat, workspace)
        await this.#sendSessionList(chat, `已选择工作区：${formatDisplayText(workspace.title, 60, workspace.id)}`)
        return true
      }
      if (text.startsWith('ss:') || text.startsWith('ss@') || text.startsWith('ss#')) {
        if (text.startsWith('ss#')) {
          await this.#safeSend(chat, '按钮已过期，请重新发送 /sessions 选择对话。')
          return true
        }
        const workspace = this.#currentWorkspace(chat)
        if (!workspace) {
          await this.#safeSend(chat, '请先发送 /workspaces 选择工作区。')
          return true
        }
        const summaries = await this.#summaries()
        const choices = this.#sessionChoices(workspace, summaries, this.#archivedSet())
        const choice = text.startsWith('ss:')
          ? choices.find(candidate => candidate.id === text.slice(3))
          : choices.find(candidate => callbackRef(candidate.id) === text.slice(3))
        if (!choice) {
          await this.#safeSend(chat, '这个对话已不存在或列表已变化，请重新发送 /sessions。')
          return true
        }
        await this.#bindSession(chat, workspace, choice)
        return true
      }
      return false
    } catch (error) {
      this.log('warn', `Telegram 按钮处理失败（${error?.code ?? error?.name ?? 'unknown'}）`)
      await this.#safeSend(chat, `⚠️ 操作失败：${this.#friendlyError(error)}`)
      return true
    }
  }

  async #handleCommand(chat, { name, rest }) {
    if (name === 'help' || name === 'start') {
      await this.#safeSend(chat, HELP_TEXT)
      return
    }
    if (name === 'workspaces' || name === 'ws') {
      await this.#sendWorkspaceList(chat)
      return
    }
    if (name === 'workspace') {
      const index = parsePositiveIndex(rest.split(/\s+/)[0] ?? '')
      const workspaces = this.#allWorkspaces()
      if (index === null || index > workspaces.length) {
        await this.#safeSend(chat, `用法：/workspace 编号。先发送 /workspaces 查看可用工作区（当前共 ${workspaces.length} 个）。`)
        return
      }
      const workspace = workspaces[index - 1]
      this.#setWorkspace(chat, workspace)
      await this.#sendSessionList(chat, `已选择工作区：${formatDisplayText(workspace.title, 60, workspace.id)}`)
      return
    }
    if (name === 'sessions' || name === 'ls') {
      const workspace = this.#currentWorkspace(chat)
      if (!workspace) {
        await this.#safeSend(chat, '还没有选择工作区。发送 /workspaces 查看并选择。')
        return
      }
      await this.#sendSessionList(chat)
      return
    }
    if (name === 'use') {
      const workspace = this.#currentWorkspace(chat)
      if (!workspace) {
        await this.#safeSend(chat, '还没有选择工作区。发送 /workspaces 查看并选择。')
        return
      }
      const index = parsePositiveIndex(rest.split(/\s+/)[0] ?? '')
      const choices = this.#sessionChoices(workspace, await this.#summaries(), this.#archivedSet())
      if (index === null || index > choices.length) {
        await this.#safeSend(chat, `用法：/use 编号。当前工作区有 ${choices.length} 个可选对话，发送 /sessions 查看列表。`)
        return
      }
      await this.#bindSession(chat, workspace, choices[index - 1])
      return
    }
    if (name === 'current' || name === 'status') {
      await this.#safeSend(chat, await this.#currentSummary(chat))
      return
    }
    if (name === 'new') {
      const workspace = this.#currentWorkspace(chat)
      if (!workspace) {
        await this.#safeSend(chat, '还没有选择工作区。先发送 /workspaces 选择一个工作区，再发送 /new 新建对话。')
        return
      }
      let created
      try {
        created = await this.ctx.sessionController.create({ workspaceId: workspace.id })
      } catch (error) {
        if (error?.code === 'workspace/not-found') {
          this.#forgetWorkspace(chat)
          await this.#safeSend(chat, '工作区已不存在，请重新发送 /workspaces 选择。')
          return
        }
        throw error
      }
      const sessionId = created?.sessionId
      if (typeof sessionId !== 'string' || sessionId === '') throw new Error('DSH 没有返回新对话 ID。')
      const requestedTitle = formatDisplayText(rest, 120, '')
      let title = requestedTitle || '新对话'
      if (requestedTitle !== '') {
        try {
          const renamed = await this.ctx.sessionController.rename({ sessionId, title: requestedTitle })
          if (typeof renamed?.title === 'string' && renamed.title !== '') title = renamed.title
        } catch (error) {
          this.log('warn', `新对话重命名失败（${error?.code ?? error?.name ?? 'unknown'}）`)
        }
      }
      await this.#bindSession(chat, workspace, {
        id: sessionId,
        title,
        running: false,
        updatedAt: Date.now(),
      })
      return
    }
    if (name === 'detach' || name === 'unbind') {
      const hadBinding = this.bindingByChat.has(chat)
      if (hadBinding) {
        this.bindingByChat.delete(chat)
        this.#invalidateRecent(chat)
        const label = { ...(this.labelsByChat.get(chat) ?? {}) }
        delete label.sessionTitle
        this.labelsByChat.set(chat, label)
      }
      const cleared = this.#clearPending(chat)
      this.onChange?.()
      if (!hadBinding) {
        await this.#safeSend(chat, '当前没有绑定对话。')
        return
      }
      await this.#safeSend(chat, `已解除对话绑定。${cleared ? '排队中的待发送消息已取消。' : ''}工作区保持不变，发送 /sessions 可重新选择对话。`)
      return
    }
    await this.#safeSend(chat, '未知命令。发送 /help 查看可用命令。')
  }

  async #acceptPlainText(chat, rawText, file = null) {
    const text = typeof rawText === 'string' ? rawText.trim() : ''
    if (text === '' && !file) return
    if (file) {
      if (typeof file.fileId !== 'string' || file.fileId.trim() === ''
        || typeof file.fileName !== 'string' || file.fileName.trim() === '') {
        await this.#safeSend(chat, '⚠️ 文件消息无效，请在 Telegram 中重新选择文件发送。')
        return
      }
      const declaredSize = Number(file.fileSize)
      if (Number.isFinite(declaredSize) && declaredSize > MAX_TELEGRAM_DOWNLOAD_BYTES) {
        await this.#safeSend(chat, `⚠️ 文件「${formatDisplayText(file.fileName, 80, '文件')}」超过 Telegram 的 20 MB 下载上限，无法交给 DSH。请在 DSH 中直接添加该文件。`)
        return
      }
    }
    const workspace = this.#currentWorkspace(chat)
    if (!workspace) {
      await this.#safeSend(chat, file
        ? '还没有选择工作区，文件没有发送。先发送 /workspaces 选择工作区，再选择或新建一个对话。'
        : '还没有选择工作区。发送 /workspaces 查看并选择工作区，再选择或新建一个对话。')
      return
    }
    const bound = this.#resolveBinding(chat)
    if (!bound) {
      await this.#safeSend(chat, file
        ? '当前还没有选择 DSH 对话，文件没有发送。发送 /sessions 查看当前工作区的对话，或发送 /new [标题] 新建一个对话。'
        : '当前还没有选择对话。发送 /sessions 查看当前工作区的对话，或发送 /new [标题] 新建一个对话。')
      return
    }
    const label = this.labelsByChat.get(chat)?.sessionTitle
    const item = {
      chatId: chat,
      sessionId: bound.sessionId,
      workspaceTitle: formatDisplayText(workspace.title, 80, workspace.id),
      sessionTitle: formatDisplayText(label, 80, `未命名对话 · ${String(bound.sessionId).slice(-8)}`),
      text,
    }
    if (file) {
      item.file = {
        fileId: file.fileId.trim(),
        fileName: file.fileName.trim(),
        fileSize: Number.isFinite(Number(file.fileSize)) ? Number(file.fileSize) : null,
        mimeType: typeof file.mimeType === 'string' ? file.mimeType : null,
        mediaKind: typeof file.mediaKind === 'string' ? file.mediaKind : 'document',
      }
    }
    const enqueued = await this.#enqueue(chat, item)
    if (!enqueued) {
      await this.#safeSend(chat, `⚠️ 等待队列已满（最多 ${this.queueLimit} 条），请等当前任务完成后再发送。`)
    }
  }

  #workspacePath(workspace) {
    try {
      const value = this.ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
      return typeof value === 'string' && value !== '' ? value : null
    } catch {
      return null
    }
  }

  #allWorkspaces() {
    const list = this.ctx.workspaceRegistry.list()
    return Array.isArray(list) ? list : []
  }

  #archivedSet() {
    return new Set(this.ctx.workspaceRegistry.archivedSessionIds ?? [])
  }

  #isRunning(sessionId) {
    try {
      return this.ctx.agents?.get(sessionId)?.status === 'running'
    } catch {
      return false
    }
  }

  #recentFresh(chat, sessionId) {
    const cached = this.recentByChat.get(chat)
    if (!cached || cached.sessionId !== sessionId || cached.loading) return false
    const ttl = cached.error ? RECENT_ERROR_FRESH_MS : RECENT_FRESH_MS
    return Date.now() - cached.fetchedAt < ttl
  }

  #invalidateRecent(chat) {
    this.recentByChat.delete(chat)
    this.recentRequests.delete(chat)
  }

  #recentSnapshot(chat, sessionId) {
    const cached = this.recentByChat.get(chat)
    if (!sessionId || !cached || cached.sessionId !== sessionId) return null
    return {
      messages: cached.messages.map(message => ({ ...message })),
      loading: cached.loading === true,
      error: cached.error === true,
      fetchedAt: cached.fetchedAt || null,
    }
  }

  async #readRecentConversation(sessionId) {
    const collected = []
    let beforeSeq = null
    let cursor = null
    let pages = 0
    while (pages < RECENT_MAX_PAGES) {
      const request = {
        address: { kind: 'session', sessionId },
        maxMessages: RECENT_PAGE_MESSAGES,
      }
      if (beforeSeq !== null) request.beforeSeq = beforeSeq
      if (cursor !== null) request.throughSeq = cursor
      const page = await this.ctx.sessionController.events(request, this.#requestSignal(RECENT_REQUEST_TIMEOUT_MS))
      pages += 1
      const records = Array.isArray(page?.records) ? page.records : []
      if (records.length === 0) break
      for (const record of records) collected.push(record)
      const visible = extractRecentConversation(collected, {
        limit: RECENT_MESSAGE_LIMIT,
        maxChars: RECENT_TEXT_LENGTH,
      })
      if (visible.length >= RECENT_MESSAGE_LIMIT && visible.some(message => message.role === 'user')) return visible
      if (page?.hasMore !== true) break
      let oldestSeq = null
      let newestSeq = null
      for (const record of records) {
        const event = record?.type === 'event' ? record.event : record?.event ?? record
        const seq = Number(event?.seq)
        if (!Number.isFinite(seq)) continue
        if (oldestSeq === null || seq < oldestSeq) oldestSeq = seq
        if (newestSeq === null || seq > newestSeq) newestSeq = seq
      }
      if (oldestSeq === null) break
      beforeSeq = oldestSeq
      if (Number.isFinite(page?.cursor)) cursor = page.cursor
      else if (cursor === null && newestSeq !== null) cursor = newestSeq
    }
    return extractRecentConversation(collected, {
      limit: RECENT_MESSAGE_LIMIT,
      maxChars: RECENT_TEXT_LENGTH,
    })
  }

  #recentConversationLines(recent) {
    const lines = ['【最近对话】']
    const messages = Array.isArray(recent?.messages) ? recent.messages : []
    if (!recent) {
      lines.push('暂时无法读取最近对话。')
    } else if (recent.loading && messages.length === 0) {
      lines.push('正在读取…')
    } else if (recent.error && messages.length === 0) {
      lines.push('暂时无法读取最近对话。')
    } else {
      if (recent.error) lines.push('暂时无法读取最新内容，以下为上次读取的结果：')
      else if (recent.loading) lines.push('正在刷新，以下为上次读取的结果：')
      if (recent.error || recent.loading) lines.push('')
      if (messages.length === 0) {
        lines.push('暂无可显示的文本消息。')
      } else {
        for (const [index, message] of messages.entries()) {
          if (index > 0) lines.push('')
          const speaker = message.role === 'assistant' ? '助手' : '你'
          const when = recentTimeLabel(message.at)
          lines.push(when ? `${speaker} · ${when}` : speaker)
          lines.push(typeof message.text === 'string' ? message.text : '')
        }
      }
    }
    return lines
  }

  async #collectPresentedFiles(sessionId, afterSeq, throughSeq) {
    const collected = []
    let beforeSeq = null
    const initialCursor = Number(throughSeq)
    let cursor = Number.isFinite(initialCursor) ? initialCursor : null
    let pages = 0
    while (pages < TURN_FILES_MAX_PAGES) {
      const request = {
        address: { kind: 'session', sessionId },
        maxMessages: TURN_FILES_PAGE_MESSAGES,
      }
      if (beforeSeq !== null) request.beforeSeq = beforeSeq
      if (cursor !== null) request.throughSeq = cursor
      const page = await this.ctx.sessionController.events(request, this.#requestSignal(TURN_FILES_REQUEST_TIMEOUT_MS))
      pages += 1
      const records = Array.isArray(page?.records) ? page.records : []
      if (records.length === 0) break
      for (const record of records) collected.push(record)
      let oldestSeq = null
      let newestSeq = null
      for (const record of records) {
        const event = record?.type === 'event' ? record.event : record?.event ?? record
        const seq = Number(event?.seq)
        if (!Number.isFinite(seq)) continue
        if (oldestSeq === null || seq < oldestSeq) oldestSeq = seq
        if (newestSeq === null || seq > newestSeq) newestSeq = seq
      }
      if (oldestSeq === null || oldestSeq <= afterSeq) break
      if (page?.hasMore !== true) break
      beforeSeq = oldestSeq
      if (Number.isFinite(page?.cursor)) cursor = page.cursor
      else if (cursor === null && newestSeq !== null) cursor = newestSeq
    }
    return extractPresentedFiles(collected, afterSeq)
  }

  async #resolveTurnFile(rawPath, basePath, requireWorkspace = false) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return null
    const clean = rawPath.trim()
    if (/^[\\/]{2}/.test(clean)) return null
    const root = requireWorkspace && basePath ? await realpath(basePath).catch(() => null) : null
    if (requireWorkspace && !root) return null
    const variants = new Set([clean, clean.replace(/#L\d+(?:-L\d+)?$/i, '')])
    for (const value of [...variants]) {
      try {
        const decoded = decodeURIComponent(value)
        variants.add(decoded)
        variants.add(decoded.replace(/#L\d+(?:-L\d+)?$/i, ''))
      } catch {
        // A literal percent sign is a valid file name; keep the original path.
      }
    }
    for (const variant of variants) {
      if (variant === '') continue
      const candidate = nodePath.resolve(basePath || process.cwd(), variant)
      try {
        const real = await realpath(candidate)
        if (root) {
          const rel = nodePath.relative(root, real)
          if (rel === '..' || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) continue
        }
        const info = await stat(real)
        if (info.isFile()) return real
      } catch {
        // Try the next spelling (decoded, line-suffix removed, etc.).
      }
    }
    return null
  }

  async #sendTurnFiles(chat, sessionId, records, afterSeq, throughSeq) {
    if (typeof this.sendDocument !== 'function') return
    let presented = []
    try {
      presented = await this.#collectPresentedFiles(sessionId, afterSeq, throughSeq)
    } catch (error) {
      this.log('warn', `读取交付文件失败（${error?.code ?? error?.name ?? 'unknown'}）`)
    }
    const candidates = presented.map(file => ({ ...file, required: true }))
    for (const target of extractAssistantFileLinks(records)) {
      candidates.push({ path: target, description: '', required: false, linkOnly: true })
    }
    if (candidates.length === 0) return

    const workspace = this.#currentWorkspace(chat)
    const basePath = workspace ? this.#workspacePath(workspace) : null
    const notices = []
    const unique = new Map()
    for (const candidate of candidates) {
      const resolved = await this.#resolveTurnFile(candidate.path, basePath, candidate.linkOnly === true)
      if (!resolved) {
        if (candidate.required) {
          notices.push(`「${formatDisplayText(nodePath.basename(candidate.path) || candidate.path, 80, '文件')}」不存在或不是普通文件`)
        }
        continue
      }
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
      const existing = unique.get(key)
      if (!existing) {
        unique.set(key, { filePath: resolved, description: candidate.description || '' })
      } else if (candidate.description) {
        existing.description = candidate.description
      }
    }

    const files = [...unique.values()]
    if (files.length > MAX_TURN_FILES) {
      notices.push(`超过单轮发送上限，另有 ${files.length - MAX_TURN_FILES} 个文件未发送`)
    }
    for (const file of files.slice(0, MAX_TURN_FILES)) {
      if (this.disposed || this.signal.aborted) break
      const filename = nodePath.basename(file.filePath)
      const displayName = formatDisplayText(filename, 80, '文件')
      let snapshot = null
      let stage = 'snapshot'
      try {
        const info = await stat(file.filePath)
        if (!info.isFile()) {
          notices.push(`「${displayName}」不是普通文件`)
          continue
        }
        if (info.size > MAX_TELEGRAM_DOCUMENT_BYTES) {
          notices.push(`「${displayName}」超过 Telegram 的 50 MB 上限`)
          continue
        }
        stage = 'snapshot'
        snapshot = await this.#withFileTransfer(() => takeFileSnapshot(file.filePath, { signal: this.signal }))
        if (this.disposed || this.signal.aborted) throw Object.assign(new Error('发送已取消。'), {
          code: 'file_delivery_cancelled', deliveryOutcome: 'not_sent',
        })
        stage = 'send'
        const sent = await this.#withFileTransfer(() => this.sendDocument(
          chat,
          { filename, path: snapshot.path, size: snapshot.size, snapshot: true },
          file.description || '',
          this.signal,
        ))
        const messageId = Number(sent?.message_id)
        if (!Number.isSafeInteger(messageId) || messageId <= 0) {
          throw Object.assign(new Error('Telegram 未确认文档回执。'), {
            code: 'file_delivery_unconfirmed', deliveryOutcome: 'unknown',
          })
        }
      } catch (error) {
        const uncertain = stage === 'send' && error?.deliveryOutcome !== 'not_sent'
        const cancelled = this.disposed || this.signal.aborted
        const code = cancelled ? 'file_delivery_cancelled'
          : uncertain ? 'file_delivery_unconfirmed'
          : error?.code === 'file_too_large' ? 'file_too_large'
            : ['file_changed', 'file_unavailable', 'file_not_regular'].includes(error?.code) ? error.code : 'file_delivery_failed'
        this.log('warn', `发送对话文件${uncertain ? '结果未确认' : '失败'}（${code}）`)
        if (cancelled) notices.push(`「${displayName}」${uncertain ? FILE_DELIVERY_UNCONFIRMED : FILE_DELIVERY_CANCELLED}`)
        else if (uncertain) notices.push(`「${displayName}」${FILE_DELIVERY_UNCONFIRMED}`)
        else if (code === 'file_too_large') notices.push(`「${displayName}」超过 Telegram 的 50 MB 上限`)
        else if (code === 'file_changed') notices.push(`「${displayName}」${FILE_DELIVERY_CHANGED}`)
        else notices.push(`「${displayName}」发送失败`)
      } finally {
        await snapshot?.dispose().catch(error => {
          this.log('warn', `清理文件快照失败（${error?.code ?? error?.name ?? 'unknown'}）`)
        })
      }
    }
    if (notices.length > 0) {
      const lines = ['⚠️ 文件未全部发送：', ...notices.slice(0, MAX_TURN_FILE_NOTICES).map(item => `• ${item}`)]
      if (notices.length > MAX_TURN_FILE_NOTICES) lines.push(`…另有 ${notices.length - MAX_TURN_FILE_NOTICES} 条提示。`)
      lines.push('请在 DSH 中查看文件。')
      await this.#safeSend(chat, lines.join('\n'))
    }
  }

  #requestSignal(timeoutMs) {
    const timeout = AbortSignal.timeout(timeoutMs)
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([this.signal, timeout]) : timeout
  }

  async #withFileTransfer(operation) {
    const release = await this.fileTransfers.acquire(this.signal)
    try {
      return await operation()
    } finally {
      release()
    }
  }

  async #summaries() {
    const response = await this.ctx.sessionController.list({}, this.#requestSignal(15_000))
    return Array.isArray(response?.items) ? response.items : []
  }

  #sessionTitle(summary) {
    return formatDisplayText(
      summary?.projections?.values?.title,
      120,
      `未命名对话 · ${String(summary?.sessionId ?? '').slice(-8)}`,
    )
  }

  #sessionChoices(workspace, summaries, archived) {
    const members = new Set(workspace.sessionIds ?? [])
    return summaries
      .filter(summary => members.has(summary.sessionId)
        && !archived.has(summary.sessionId)
        && summary.blank !== true
        && summary.origin !== 'subagent'
        && summary.origin !== 'side')
      .map(summary => ({
        id: summary.sessionId,
        workspaceId: workspace.id,
        title: this.#sessionTitle(summary),
        running: Boolean(summary.running) || this.#isRunning(summary.sessionId),
        updatedAt: Number(summary.updatedAt) || 0,
      }))
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  #currentWorkspace(chat) {
    const id = this.workspaceByChat.get(chat)
    if (!id) return null
    const workspace = this.ctx.workspaceRegistry.get(id)
    if (!workspace) {
      this.#forgetWorkspace(chat)
      return null
    }
    return workspace
  }

  #forgetWorkspace(chat) {
    this.workspaceByChat.delete(chat)
    this.bindingByChat.delete(chat)
    this.labelsByChat.delete(chat)
    this.#invalidateRecent(chat)
    this.#clearPending(chat)
    this.onChange?.()
  }

  #resolveBinding(chat) {
    const workspace = this.#currentWorkspace(chat)
    if (!workspace) return null
    const sessionId = this.bindingByChat.get(chat)
    if (!sessionId) return null
    if (!(workspace.sessionIds ?? []).includes(sessionId) || this.#archivedSet().has(sessionId)) {
      this.bindingByChat.delete(chat)
      this.#invalidateRecent(chat)
      const label = { ...(this.labelsByChat.get(chat) ?? {}) }
      delete label.sessionTitle
      this.labelsByChat.set(chat, label)
      this.#clearPending(chat)
      this.onChange?.()
      return null
    }
    return { workspace, sessionId }
  }

  #setWorkspace(chat, workspace) {
    const previous = this.workspaceByChat.get(chat)
    this.workspaceByChat.set(chat, workspace.id)
    const label = { ...(this.labelsByChat.get(chat) ?? {}) }
    label.workspaceTitle = formatDisplayText(workspace.title, 120, workspace.id)
    const workspacePath = this.#workspacePath(workspace)
    if (workspacePath) label.workspacePath = workspacePath
    else delete label.workspacePath
    let bindingChanged = false
    const current = this.bindingByChat.get(chat)
    if (current && (!(workspace.sessionIds ?? []).includes(current) || this.#archivedSet().has(current))) {
      this.bindingByChat.delete(chat)
      delete label.sessionTitle
      bindingChanged = true
    }
    this.labelsByChat.set(chat, label)
    if (previous !== workspace.id || bindingChanged) {
      this.#clearPending(chat)
      this.#invalidateRecent(chat)
    }
    this.onChange?.()
  }

  #telegramContextLines(chat, linked) {
    const lines = [
      '【Telegram 聊天】',
      `与 Bot 的私聊 · 聊天 ID：${chat}`,
    ]
    if (linked) lines.push('你在这里发送的文字会进入下面选中的 DSH 对话。')
    return lines
  }

  async #bindSession(chat, workspace, choice) {
    this.workspaceByChat.set(chat, workspace.id)
    this.bindingByChat.set(chat, choice.id)
    const label = {
      ...(this.labelsByChat.get(chat) ?? {}),
      workspaceTitle: formatDisplayText(workspace.title, 120, workspace.id),
      sessionTitle: formatDisplayText(choice.title, 120, choice.id),
    }
    const workspacePath = this.#workspacePath(workspace)
    if (workspacePath) label.workspacePath = workspacePath
    this.labelsByChat.set(chat, label)
    this.#invalidateRecent(chat)
    this.#clearPending(chat)
    this.onChange?.()
    await this.#safeSend(chat, [
      '已选择 DSH 对话。',
      '',
      ...this.#telegramContextLines(chat, true),
      '',
      '【DSH 对话】',
      `工作区：${formatDisplayText(workspace.title, 80, workspace.id)}${workspacePath ? `（${formatDisplayText(workspacePath, 100)}）` : ''}`,
      `对话：${formatDisplayText(choice.title, 80, choice.id)}`,
      choice.running ? '状态：执行中（新消息会立即插队）' : '状态：空闲',
      '',
      ...this.#recentConversationLines(await this.refreshRecent(chat)),
      '',
      '现在直接发送文字，就会交给这个 DSH 对话继续任务。',
      '/current 查看两个上下文 · /sessions 切换对话 · /detach 解除绑定。',
    ].join('\n'))
  }

  async #sendWorkspaceList(chat) {
    const workspaces = this.#allWorkspaces()
    if (workspaces.length === 0) {
      this.choiceCards.supersede(chat, 'workspaces')
      await this.#safeSend(chat, '还没有可用工作区。请先在 DSH 中创建或添加工作区。')
      return
    }
    this.choiceCards.supersede(chat, 'workspaces')
    const summaries = await this.#summaries()
    const archived = this.#archivedSet()
    const currentId = this.workspaceByChat.get(chat)
    const shown = workspaces.slice(0, MAX_WORKSPACES_SHOWN)
    const lines = ['选择工作区（点击按钮，或发送 /workspace 编号）：']
    const keyboard = []
    const card = this.choiceCards.publish(chat, 'workspaces', shown.map(workspace => ({ id: workspace.id })))
    for (let index = 0; index < shown.length; index++) {
      const workspace = shown[index]
      const count = this.#sessionChoices(workspace, summaries, archived).length
      const path = this.#workspacePath(workspace)
      lines.push(`${workspace.id === currentId ? '●' : '○'} ${index + 1}. ${formatDisplayText(workspace.title, 48, workspace.id)} · ${count} 个对话${path ? ` · ${formatDisplayText(path, 60)}` : ''}`)
      keyboard.push([{
        text: `${workspace.id === currentId ? '✓ ' : ''}${index + 1}. ${formatDisplayText(workspace.title, 36, workspace.id)}`,
        callback_data: card.callback(index),
      }])
    }
    if (workspaces.length > shown.length) {
      lines.push(`…另有 ${workspaces.length - shown.length} 个工作区，可用 /workspace 编号选择。`)
    }
    const current = workspaces.find(workspace => workspace.id === currentId)
    lines.push('', `当前工作区：${current ? formatDisplayText(current.title, 60, current.id) : '未选择'}`)
    keyboard.push([{ text: '刷新列表', callback_data: 'wslist' }])
    const sent = await this.#safeSend(chat, lines.join('\n'), { reply_markup: { inline_keyboard: keyboard } })
    if (!sent) card.discard()
  }

  async #sessionListPayload(chat, workspace, prefix) {
    this.choiceCards.supersede(chat, 'sessions')
    const summaries = await this.#summaries()
    const choices = this.#sessionChoices(workspace, summaries, this.#archivedSet())
    const currentId = this.bindingByChat.get(chat)
    const shown = choices.slice(0, MAX_SESSIONS_SHOWN)
    const lines = []
    if (prefix) lines.push(prefix, '')
    lines.push(`工作区「${formatDisplayText(workspace.title, 60, workspace.id)}」的对话（共 ${choices.length} 个）：`)
    if (choices.length === 0) {
      lines.push('还没有可继续的对话。发送 /new [标题] 在当前工作区新建一个对话。')
    } else {
      for (let index = 0; index < shown.length; index++) {
        const choice = shown[index]
        lines.push(`${choice.id === currentId ? '●' : '○'} ${index + 1}. ${formatDisplayText(choice.title, 48)}${choice.running ? ' · 执行中' : ''}`)
      }
      if (choices.length > shown.length) {
        lines.push(`…另有 ${choices.length - shown.length} 个对话未显示，可用 /use 编号选择。`)
      }
    }
    const label = this.labelsByChat.get(chat)
    const currentChoice = choices.find(choice => choice.id === currentId)
    const currentTitle = currentChoice?.title ?? label?.sessionTitle
    lines.push('', currentId
      ? `当前对话：${currentTitle ? formatDisplayText(currentTitle, 60) : '已选择'}`
      : '当前未选择对话')
    lines.push('此处选择的是要续写的 DSH 对话；Telegram 聊天仍是当前这个私聊。')
    lines.push('点击按钮或发送 /use 编号选择；/new [标题] 新建；/current 查看状态。')
    const card = this.choiceCards.publish(chat, 'sessions', shown.map(choice => ({
      id: choice.id, workspaceId: workspace.id,
    })))
    const keyboard = shown.map((choice, index) => [{
      text: `${choice.id === currentId ? '✓ ' : ''}${index + 1}. ${formatDisplayText(choice.title, 36)}${choice.running ? ' · 运行中' : ''}`,
      callback_data: card.callback(index),
    }])
    keyboard.push([{ text: '← 切换工作区', callback_data: 'wslist' }])
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard }, card }
  }

  async #sendSessionList(chat, prefix) {
    const workspace = this.#currentWorkspace(chat)
    if (!workspace) {
      if (this.choiceCards.supersede(chat, 'sessions')) {
        await this.#safeSend(chat, '按钮已过期。发送 /workspaces 重新选择工作区。')
        return
      }
      await this.#safeSend(chat, '还没有选择工作区。发送 /workspaces 查看并选择。')
      return
    }
    const payload = await this.#sessionListPayload(chat, workspace, prefix)
    const sent = await this.#safeSend(chat, payload.text, { reply_markup: payload.reply_markup })
    if (!sent) payload.card.discard()
  }

  async #currentSummary(chat) {
    const workspace = this.#currentWorkspace(chat)
    const binding = workspace ? this.#resolveBinding(chat) : null
    const lines = [
      '当前选择',
      '',
      ...this.#telegramContextLines(chat, Boolean(binding)),
      '',
    ]
    if (!workspace) {
      lines.push('【DSH 对话】', '尚未选择工作区。发送 /workspaces 查看并选择。')
      return lines.join('\n')
    }
    const path = this.#workspacePath(workspace)
    lines.push('【DSH 对话】', `工作区：${formatDisplayText(workspace.title, 80, workspace.id)}${path ? `（${formatDisplayText(path, 80)}）` : ''}`)
    if (!binding) {
      lines.push('对话：未选择', '发送 /sessions 查看当前工作区的对话，或 /new [标题] 新建对话。')
      return lines.join('\n')
    }
    let title = this.labelsByChat.get(chat)?.sessionTitle ?? `未命名对话 · ${binding.sessionId.slice(-8)}`
    let running = this.#isRunning(binding.sessionId)
    try {
      const summaries = await this.#summaries()
      const summary = summaries.find(item => item.sessionId === binding.sessionId)
      if (summary) {
        title = this.#sessionTitle(summary)
        running = running || Boolean(summary.running)
        if (title !== this.labelsByChat.get(chat)?.sessionTitle) {
          const label = { ...(this.labelsByChat.get(chat) ?? {}), sessionTitle: title }
          this.labelsByChat.set(chat, label)
          this.onChange?.()
        }
      }
    } catch (error) {
      this.log('warn', `刷新对话标题失败（${error?.code ?? error?.name ?? 'unknown'}）`)
    }
    const queue = this.queues.get(chat)
    const pending = (queue?.pending ?? 0) + (queue?.active ? 1 : 0)
    lines.push(`对话：${formatDisplayText(title, 80)}`, `状态：${running ? '执行中（新消息会立即插队）' : '空闲'}`)
    if (pending > 0) lines.push(`队列：${pending} 条`)
    lines.push('', ...this.#recentConversationLines(await this.refreshRecent(chat, { force: true })))
    lines.push('直接发送文字或文件即可继续任务；任务运行中再发会立即插队。')
    lines.push('/sessions 切换对话，/detach 解除绑定。')
    return lines.join('\n')
  }

  async #enqueue(chat, item) {
    for (;;) {
      if (this.disposed) return true
      let queue = this.queues.get(chat)
      if (!queue) {
        queue = new ChatQueue()
        this.queues.set(chat, queue)
      }
      if (queue.needsAdmission(item.sessionId)) {
        await queue.awaitAdmission()
        continue
      }
      if (queue.canSteer(item.sessionId)) {
        const steerPromise = this.#steerPrompt(item)
        queue.beginSteer(steerPromise)
        this.onChange?.()
        try {
          await steerPromise
        } catch (error) {
          if (!this.disposed && !this.signal?.aborted) {
            this.log('warn', `Telegram 插队处理失败（${error?.code ?? error?.name ?? 'unknown'}）`)
            await this.#safeSend(chat, `⚠️ 插队失败：${this.#friendlyError(error)}`)
          }
        } finally {
          queue.endSteer(steerPromise)
          this.onChange?.()
        }
        return true
      }
      if (!queue.enqueue(item, this.queueLimit)) return false
      this.onChange?.()
      if (!queue.active) {
        queue.start()
        void this.#drain(chat)
      }
      return true
    }
  }

  #clearPending(chat) {
    const queue = this.queues.get(chat)
    if (!queue?.clearPending()) return false
    this.onChange?.()
    return true
  }

  async #drain(chat) {
    const queue = this.queues.get(chat)
    if (!queue) return
    try {
      while (queue.pending > 0 && !this.disposed) {
        const item = queue.nextItem()
        if (!item || this.disposed) break
        queue.beginRun(item)
        try {
          await this.#runPrompt(item)
        } catch (error) {
          if (this.disposed || this.signal.aborted) break
          this.log('warn', `Telegram 任务处理失败（${error?.code ?? error?.name ?? 'unknown'}）`)
          await this.#safeSend(chat, `⚠️ 处理失败：${this.#friendlyError(error)}`)
        } finally {
          queue.endRun()
        }
        this.onChange?.()
      }
    } finally {
      queue.finishDrain()
      if (queue.pending === 0 && this.queues.get(chat) === queue) this.queues.delete(chat)
      this.onChange?.()
    }
  }

  async #stageIncomingFile(sessionId, file, verifyBinding = null) {
    if (typeof this.downloadFile !== 'function') {
      const error = new Error('当前插件没有可用的 Telegram 文件下载通道。')
      error.code = 'file_transfer_unavailable'
      throw error
    }
    const declaredSize = Number(file.fileSize)
    if (Number.isFinite(declaredSize) && declaredSize > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      const error = new Error(`文件「${formatDisplayText(file.fileName, 80, '文件')}」超过 Telegram 的 20 MB 下载上限，无法获取。`)
      error.code = 'file_too_large'
      throw error
    }
    return this.#withFileTransfer(async () => {
      let data
      try {
        data = await this.downloadFile(file.fileId, this.#requestSignal(FILE_DOWNLOAD_TIMEOUT_MS))
      } catch (error) {
        this.log('warn', `下载 Telegram 文件失败（${error?.code ?? error?.name ?? 'unknown'}）`)
        const wrapped = new Error(error?.message || '下载 Telegram 文件失败，请稍后重试。')
        wrapped.code = error?.code ?? 'file_download_failed'
        throw wrapped
      }
      if (!data || typeof data.byteLength !== 'number') {
        const error = new Error('Telegram 文件内容无效。')
        error.code = 'file_download_failed'
        throw error
      }
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
      if (bytes.length > MAX_TELEGRAM_DOWNLOAD_BYTES) {
        const error = new Error(`文件「${formatDisplayText(file.fileName, 80, '文件')}」超过 Telegram 的 20 MB 下载上限，无法获取。`)
        error.code = 'file_too_large'
        throw error
      }
      if (verifyBinding && !verifyBinding()) {
        const error = new Error('对话已切换，消息没有发送。')
        error.code = 'conversation_changed'
        throw error
      }
      if (!this.ctx.fileUploads || typeof this.ctx.fileUploads.uploadStream !== 'function') {
        const error = new Error('当前 DSH 不支持流式文件上传，请更新 DSH 后重试。')
        error.code = 'file_upload_unavailable'
        throw error
      }
      try {
        const uploaded = await this.ctx.fileUploads.uploadStream({
          sessionId,
          data: (async function* () { yield bytes })(),
          name: file.fileName,
          signal: this.#requestSignal(FILE_UPLOAD_TIMEOUT_MS),
        })
        if (!uploaded || typeof uploaded.receiptId !== 'string' || uploaded.receiptId === '') {
          throw new Error('DSH 没有返回文件上传凭据。')
        }
        return { type: 'file', receiptId: uploaded.receiptId }
      } catch (error) {
        this.log('warn', `上传 Telegram 文件到 DSH 失败（${error?.code ?? error?.name ?? 'unknown'}）`)
        const wrapped = new Error('文件无法附加到所选 DSH 对话，请稍后重试。')
        wrapped.code = 'file_upload_failed'
        throw wrapped
      }
    })
  }

  #acceptanceText(item, steered) {
    const title = formatDisplayText(item.sessionTitle, 60, item.sessionId)
    if (item.file) {
      const name = formatDisplayText(item.file.fileName, 60, '文件')
      return steered
        ? `📎 已立即插队：文件「${name}」已交给「${title}」的当前任务，将在下一步处理。`
        : `📎 已收到文件「${name}」，已交给「${title}」处理，完成后会在这里回复。`
    }
    return steered
      ? `⏩ 已立即插队，交给「${title}」的当前任务，将在下一步处理。`
      : `⏳ 已交给「${title}」处理，完成后会在这里回复。`
  }

  async #submitPrompt(chat, sessionId, content, mode) {
    await this.ctx.sessionController.prompt({
      requestId: randomUUID(),
      sessionId,
      mode,
      content,
    }, this.#requestSignal(PROMPT_TIMEOUT_MS))
    this.#invalidateRecent(chat)
  }

  async #waitForSteers(queue) {
    while (queue.steering > 0 && !this.disposed && !this.signal.aborted) {
      const pending = queue.pendingSteerPromises()
      if (pending.length === 0) {
        await new Promise(resolve => setTimeout(resolve, 25))
        continue
      }
      await Promise.allSettled(pending)
    }
  }

  async #waitForInputResolution(sessionId) {
    while (!this.disposed && !this.signal.aborted) {
      let state
      try {
        state = await this.ctx.sessionController.state({ sessionId }, this.signal)
      } catch (error) {
        if (this.disposed || this.signal.aborted || error?.name === 'AbortError') return
        throw error
      }
      if (!Array.isArray(state?.pendingInput) || state.pendingInput.length === 0) return
      await new Promise(resolve => setTimeout(resolve, INPUT_REQUIRED_POLL_MS))
    }
  }

  async #promptContent(item, verifyBinding = null) {
    const promptContent = []
    if (item.text !== '') promptContent.push({ type: 'text', text: item.text })
    if (item.file) promptContent.push(await this.#stageIncomingFile(item.sessionId, item.file, verifyBinding))
    if (promptContent.length === 0) promptContent.push({ type: 'text', text: item.text })
    return promptContent
  }

  async #steerPrompt(item) {
    const chat = item.chatId
    const { sessionId } = item
    const bound = this.#resolveBinding(chat)
    if (!bound || bound.sessionId !== sessionId) {
      await this.#safeSend(chat, '对话已切换，这条消息没有插队。')
      return
    }
    const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
    if (!resolved || 'error' in resolved) {
      const error = new Error(resolved?.error?.message || '无法恢复所选对话。')
      error.code = resolved?.error?.code
      throw error
    }
    let promptContent
    try {
      promptContent = await this.#promptContent(item, () => {
        const current = this.#resolveBinding(chat)
        return Boolean(current && current.sessionId === sessionId)
      })
    } catch (error) {
      if (error?.code === 'conversation_changed') {
        await this.#safeSend(chat, '对话已切换，这条消息没有插队。')
        return
      }
      throw error
    }
    const current = this.#resolveBinding(chat)
    if (!current || current.sessionId !== sessionId) {
      await this.#safeSend(chat, '对话已切换，这条消息没有插队。')
      return
    }
    await this.#submitPrompt(chat, sessionId, promptContent, 'steer')
    const queue = this.queues.get(chat)
    queue?.markSteerAccepted()
    await this.#safeSend(chat, this.#acceptanceText(item, true))
  }

  async #runPrompt(item) {
    const chat = item.chatId
    const { sessionId } = item
    const queue = this.queues.get(chat)
    const bound = this.#resolveBinding(chat)
    if (!bound || bound.sessionId !== sessionId) {
      await this.#safeSend(chat, '对话已切换，之前排队的消息没有发送。')
      return
    }

    const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
    if (!resolved || 'error' in resolved) {
      const error = new Error(resolved?.error?.message || '无法恢复所选对话。')
      error.code = resolved?.error?.code
      throw error
    }
    const beforeSeq = Number(resolved.agent?.session?.seq)
    const startSeq = Number.isFinite(beforeSeq) ? beforeSeq : 0
    const afterSeq = startSeq - 1
    const runEpoch = queue?.steerEpoch ?? 0
    let promptContent
    try {
      promptContent = await this.#promptContent(item, () => {
        const current = this.#resolveBinding(chat)
        return Boolean(current && current.sessionId === sessionId)
      })
    } catch (error) {
      if (error?.code === 'conversation_changed') {
        await this.#safeSend(chat, '对话已切换，之前排队的消息没有发送。')
        return
      }
      throw error
    }
    const current = this.#resolveBinding(chat)
    if (!current || current.sessionId !== sessionId) {
      await this.#safeSend(chat, '对话已切换，之前排队的消息没有发送。')
      return
    }
    const steered = this.#isRunning(sessionId)
    await this.#submitPrompt(chat, sessionId, promptContent, steered ? 'steer' : 'queue')
    if (steered) queue?.markSteerAccepted()
    await this.#safeSend(chat, this.#acceptanceText(item, steered))
    queue?.openAdmission()
    const startedAt = Date.now()
    let progressSent = false

    while (!this.disposed && !this.signal.aborted) {
      const seenEpoch = queue?.steerEpoch ?? 0
      let waited
      try {
        waited = await this.ctx.sessionController.wait({
          sessionId,
          timeoutMs: WAIT_SLICE_MS,
          afterSeq,
          maxMessages: WAIT_OUTPUT_MESSAGES,
        }, this.signal)
      } catch (error) {
        if (this.disposed || this.signal.aborted || error?.name === 'AbortError') return
        throw error
      }

      const records = Array.isArray(waited?.output?.records) ? waited.output.records : []
      if (waited?.reason === 'idle' || waited?.reason === 'input-required') {
        if (queue && queue.steering > 0) await this.#waitForSteers(queue)
        const steeredDuringWait = Boolean(queue && queue.steerEpoch !== seenEpoch)
        if (waited.reason === 'idle' && steeredDuringWait) continue
        if (waited.reason === 'input-required' && queue && queue.steerEpoch !== runEpoch) {
          queue.requestFinalize()
          await this.#safeSend(chat, INPUT_REQUIRED_STEER_NOTICE)
          await this.#waitForInputResolution(sessionId)
          if (this.disposed || this.signal.aborted) return
          queue.reopenForWatch()
          continue
        }
        if (waited.reason === 'idle' && records.length === 0 && Number(waited?.state?.cursor ?? -1) <= afterSeq) {
          let started = false
          for (let attempt = 0; attempt < 5 && !this.disposed && !this.signal.aborted; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 200))
            if (typeof this.ctx.sessionController.state === 'function') {
              try {
                const state = await this.ctx.sessionController.state({ sessionId }, this.signal)
                if (state?.running || Number(state?.cursor ?? -1) > afterSeq) {
                  started = true
                  break
                }
              } catch {
                break
              }
            }
          }
          if (started) continue
        }
        if (waited.reason === 'idle' && queue && (queue.steering > 0 || queue.steerEpoch !== seenEpoch)) continue
        queue?.requestFinalize()
        const text = extractAssistantText(records)
        if (waited.reason === 'input-required') {
          await this.#sendLongText(chat, text ? `${text}\n\n${INPUT_REQUIRED_NOTICE}` : INPUT_REQUIRED_NOTICE)
        } else if (text !== '') {
          await this.#sendLongText(chat, text)
        } else {
          await this.#safeSend(chat, '对话已完成本轮处理，但没有返回可发送的文本内容。')
        }
        if (waited?.output?.truncated === true) {
          await this.#safeSend(chat, TRUNCATED_NOTICE)
        }
        await this.#refreshBindingTitle(chat, sessionId)
        try {
          await this.#sendTurnFiles(chat, sessionId, records, afterSeq, waited?.state?.cursor)
        } catch (error) {
          this.log('warn', `发送本轮文件失败（${error?.code ?? error?.name ?? 'unknown'}）`)
          await this.#safeSend(chat, '⚠️ 本轮文件发送失败，请在 DSH 中查看。')
        }
        this.#invalidateRecent(chat)
        return
      }

      if (!progressSent && Date.now() - startedAt >= PROGRESS_AFTER_MS) {
        progressSent = true
        await this.#safeSend(chat, '⏳ 任务仍在执行，完成后会继续在这里回复。')
      }
    }
  }

  async #refreshBindingTitle(chat, sessionId) {
    try {
      if (this.bindingByChat.get(chat) !== sessionId) return
      const summaries = await this.#summaries()
      const summary = summaries.find(item => item.sessionId === sessionId)
      if (!summary) return
      const title = this.#sessionTitle(summary)
      if (title !== this.labelsByChat.get(chat)?.sessionTitle) {
        const label = { ...(this.labelsByChat.get(chat) ?? {}), sessionTitle: title }
        this.labelsByChat.set(chat, label)
        this.onChange?.()
      }
    } catch {
      // A stale display title never blocks delivering the assistant reply.
    }
  }

  async #sendLongText(chat, text) {
    const { chunks, truncated } = splitMessageText(text, 3900, 4)
    for (const chunk of chunks) await this.#safeSend(chat, chunk, undefined, { markdown: true })
    if (truncated) {
      await this.#safeSend(chat, '…（回复过长，已截断；请在 DSH 中查看完整内容。）')
    }
  }

  async #safeSend(chat, text, extra = undefined, options = undefined) {
    try {
      await this.sendText(chat, text, extra, options)
      return true
    } catch (error) {
      this.log('warn', `向 Telegram 发送消息失败（${error?.code ?? error?.name ?? 'unknown'}）`)
      return false
    }
  }

  #friendlyError(error) {
    if (error?.code === 'session/not-found') return '所选对话不存在或已被删除，请发送 /sessions 重新选择。'
    if (error?.code === 'session/workspace-attach-failed') return '对话已创建，但未能加入当前工作区。'
    if (error?.code === 'session/writer-held') return '这个对话当前被另一个 Host 进程占用，暂时无法继续。'
    if (error?.code === 'session/agent-busy') return '这个对话暂时无法接受新消息，请稍后重试。'
    if (error?.code === 'session/attachment-invalid') return '文件未能附加到所选对话；可能超过 DSH 限制或当前模型不接受附件。'
    if (error?.code === 'choice_busy') return '这个选项正在处理中，请稍候，不要重复点击。'
    if (error?.code === 'choice_invalid' || error?.code === 'choice_expired') return '按钮已过期或选项已变化，请重新打开列表。'
    if (error?.code === 'choice_busy') return '这个选项正在处理中，请稍候，不要重复点击。'
    if (error?.code === 'choice_invalid') return '这个按钮已失效，请重新打开列表。'
    if (error?.code === 'choice_expired') return '按钮已过期或选项已变化，请重新打开列表。'
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'DSH 操作超时，请稍后重试。'
    return formatDisplayText(error?.message, 180, 'DSH 服务暂时不可用，请稍后重试。')
  }
}
