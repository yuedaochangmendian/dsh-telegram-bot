/**
 * Transport-neutral helpers for the Telegram bot DSH plugin.
 *
 * This module intentionally has no DSH imports, so its filtering and Bot API
 * behaviour can be tested with plain Node.js.
 */

import { randomBytes } from 'node:crypto';
import { open, stat } from 'node:fs/promises';

export const MAX_MESSAGE_LENGTH = 4096;
export const MAX_TELEGRAM_DOCUMENT_BYTES = 50_000_000;
export const MAX_TELEGRAM_CAPTION_LENGTH = 1024;
export const MAX_TELEGRAM_DOWNLOAD_BYTES = 20_000_000;
export const TELEGRAM_BOT_API = 'https://api.telegram.org';
export const TELEGRAM_PRIVATE_CHAT_SCOPE = Object.freeze({ type: 'all_private_chats' });

const QUICK_COMMAND_DEFINITIONS = Object.freeze([
  Object.freeze({ command: 'workspaces', zh: '查看并选择 DSH 工作区', en: 'Choose a DSH workspace' }),
  Object.freeze({ command: 'sessions', zh: '选择当前工作区的 DSH 对话', en: 'Choose a DSH conversation' }),
  Object.freeze({ command: 'current', zh: '查看当前 DSH 对话、最近交流与状态', en: 'Show current DSH conversation and recent messages' }),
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
    this.deliveryOutcome = options.deliveryOutcome ?? 'not_sent'
    // Automatic retry is not supported for a write: Telegram may have accepted
    // it even when the response never reached this process.
    this.retryAfterMs = options.deliveryOutcome === 'unknown' ? null : (options.retryAfterMs ?? null)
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

function telegramFileName(value, fallback) {
  const name = typeof value === 'string'
    ? value.replace(/[\\/]+/g, '_').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    : ''
  return cleanText(name || fallback, 200)
}

/**
 * Normalize Telegram's downloadable media fields into one generic file
 * descriptor. Photos use their largest size; all media are submitted to DSH
 * as files so every file type follows the same durable attachment path.
 */
function telegramFileFromMessage(message) {
  const fallbackBase = `telegram-${String(message?.message_id ?? 'file')}`
  const candidate = (value, mediaKind, extension, defaultMime) => {
    if (!value || typeof value !== 'object' || typeof value.file_id !== 'string') return null
    const fileId = cleanText(value.file_id.trim(), 500)
    if (fileId === '') return null
    const size = Number(value.file_size)
    return {
      fileId,
      fileName: telegramFileName(value.file_name, `${fallbackBase}-${mediaKind}${extension}`),
      fileSize: Number.isSafeInteger(size) && size >= 0 ? size : null,
      mimeType: typeof value.mime_type === 'string' && value.mime_type.trim() !== ''
        ? cleanText(value.mime_type, 120)
        : defaultMime,
      mediaKind,
    }
  }
  const direct = candidate(message?.document, 'document', '', 'application/octet-stream')
  if (direct) return direct
  if (Array.isArray(message?.photo)) {
    let largest = null
    for (const photo of message.photo) {
      if (!photo || typeof photo !== 'object') continue
      const area = Math.max(0, Number(photo.width) || 0) * Math.max(0, Number(photo.height) || 0)
      if (!largest || area >= largest.area) largest = { ...photo, area }
    }
    const photo = largest && candidate(largest, 'photo', '.jpg', 'image/jpeg')
    if (photo) return photo
  }
  for (const [field, mediaKind, extension, mimeType] of [
    ['animation', 'animation', '.mp4', 'video/mp4'],
    ['audio', 'audio', '.mp3', 'audio/mpeg'],
    ['voice', 'voice', '.ogg', 'audio/ogg'],
    ['video', 'video', '.mp4', 'video/mp4'],
    ['video_note', 'video_note', '.mp4', 'video/mp4'],
  ]) {
    const file = candidate(message?.[field], mediaKind, extension, mimeType)
    if (file) return file
  }
  return null
}

export function normalizeIncomingMessage(update, now = Date.now()) {
  const message = update?.message
  if (!message || typeof message !== 'object') return null
  const date = Number(message.date)
  const messageId = Number(message.message_id)
  const shared = {
    id: `in:${String(update.update_id)}:${String(message.message_id)}`,
    direction: 'in',
    messageId: Number.isFinite(messageId) ? messageId : null,
    at: Number.isFinite(date) && date > 0 ? date * 1000 : now,
    author: authorName(message.from),
    username: typeof message.from?.username === 'string' ? cleanText(message.from.username, 120) : null,
  }
  const file = telegramFileFromMessage(message)
  if (file) {
    const caption = typeof message.caption === 'string' ? cleanText(message.caption, MAX_MESSAGE_LENGTH) : ''
    const label = caption === '' ? `📎 ${file.fileName}` : `📎 ${file.fileName}\n${caption}`
    return {
      ...shared,
      kind: 'file',
      text: cleanText(label, MAX_MESSAGE_LENGTH),
      caption,
      file,
    }
  }
  const rawText = typeof message.text === 'string'
    ? message.text
    : typeof message.caption === 'string'
      ? message.caption
      : null
  return {
    ...shared,
    kind: rawText === null ? 'unsupported' : 'text',
    text: rawText === null ? '' : cleanText(rawText, MAX_MESSAGE_LENGTH),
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

const TELEGRAM_MARKDOWN_SPECIAL = new Set('\\_*[]()~`>#+-=|{}.!')
const TELEGRAM_MARKDOWN_PUNCTUATION = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~')

function escapeTelegramMarkdown(value) {
  let output = ''
  for (const character of value) {
    output += TELEGRAM_MARKDOWN_SPECIAL.has(character) ? `\\${character}` : character
  }
  return output
}

function escapeTelegramCode(value) {
  let output = ''
  for (const character of value) {
    output += character === '\\' || character === '`' ? `\\${character}` : character
  }
  return output
}

function escapeTelegramLinkUrl(value) {
  let output = ''
  for (const character of value) {
    output += character === '\\' || character === ')' ? `\\${character}` : character
  }
  return output
}

function findTelegramCodeSpanEnd(text, from, runLength) {
  let cursor = from
  while ((cursor = text.indexOf('`', cursor)) !== -1) {
    let length = 0
    while (text[cursor + length] === '`') length += 1
    if (length === runLength) return cursor
    cursor += length
  }
  return -1
}

function canOpenTelegramDelimiter(text, index, marker, length) {
  const following = text[index + length]
  if (following === undefined || /\s/.test(following)) return false
  if (marker === '_' && index > 0 && /[A-Za-z0-9]/.test(text[index - 1])) return false
  return true
}

function canCloseTelegramDelimiter(text, index, marker, length) {
  if (index <= 0 || /\s/.test(text[index - 1])) return false
  const following = text[index + length]
  if (marker === '_' && following !== undefined && /[A-Za-z0-9]/.test(following)) return false
  return true
}

function findTelegramDelimiter(text, from, delimiter, marker) {
  let cursor = from
  while (cursor < text.length) {
    if (text[cursor] === '\\') {
      cursor += 2
      continue
    }
    if (text[cursor] === '`') {
      let runLength = 1
      while (text[cursor + runLength] === '`') runLength += 1
      const end = findTelegramCodeSpanEnd(text, cursor + runLength, runLength)
      cursor = end === -1 ? cursor + runLength : end + runLength
      continue
    }
    if (text.startsWith(delimiter, cursor) && canCloseTelegramDelimiter(text, cursor, marker, delimiter.length)) {
      const single = delimiter.length === 1
      const adjacent = text[cursor - 1] === marker || text[cursor + 1] === marker
      if (!single || !adjacent) return cursor
    }
    cursor += 1
  }
  return -1
}

function parseTelegramLink(text, start) {
  let cursor = start + 1
  let bracketDepth = 0
  for (; cursor < text.length; cursor += 1) {
    if (text[cursor] === '\\') {
      cursor += 1
      continue
    }
    if (text[cursor] === '[') bracketDepth += 1
    if (text[cursor] === ']') {
      if (bracketDepth === 0) break
      bracketDepth -= 1
    }
  }
  if (text[cursor] !== ']' || text[cursor + 1] !== '(') return null
  const label = text.slice(start + 1, cursor)
  let destination = cursor + 2
  let parenDepth = 1
  for (; destination < text.length; destination += 1) {
    if (text[destination] === '\\') {
      destination += 1
      continue
    }
    if (text[destination] === '(') parenDepth += 1
    if (text[destination] === ')') {
      parenDepth -= 1
      if (parenDepth === 0) break
    }
  }
  if (destination >= text.length || parenDepth !== 0) return null
  const target = text.slice(cursor + 2, destination).trim()
  let url = target.replace(/^<([^>]+)>$/, '$1')
  url = url.replace(/\s+["'][^"']*["']\s*$/, '').trim()
  if (url === '' || /\s/.test(url)) return null
  return { label, url, end: destination + 1 }
}

function formatTelegramInline(text, depth = 0) {
  if (depth > 16) return escapeTelegramMarkdown(text)
  let output = ''
  let cursor = 0
  while (cursor < text.length) {
    const character = text[cursor]
    if (character === '\\' && cursor + 1 < text.length) {
      const following = text[cursor + 1]
      if (TELEGRAM_MARKDOWN_PUNCTUATION.has(following)) {
        output += escapeTelegramMarkdown(following)
        cursor += 2
        continue
      }
    }
    if (character === '`') {
      let runLength = 1
      while (text[cursor + runLength] === '`') runLength += 1
      const end = findTelegramCodeSpanEnd(text, cursor + runLength, runLength)
      if (end !== -1) {
        output += `\`${escapeTelegramCode(text.slice(cursor + runLength, end))}\``
        cursor = end + runLength
        continue
      }
      output += escapeTelegramMarkdown('`'.repeat(runLength))
      cursor += runLength
      continue
    }
    if (character === '[') {
      const link = parseTelegramLink(text, cursor)
      if (link) {
        output += `[${formatTelegramInline(link.label, depth + 1)}](${escapeTelegramLinkUrl(link.url)})`
        cursor = link.end
        continue
      }
    }
    if (character === '<') {
      const autolink = /^<((?:https?:\/\/|mailto:)[^<>\s]+)>/.exec(text.slice(cursor))
      if (autolink) {
        output += `[${escapeTelegramMarkdown(autolink[1])}](${escapeTelegramLinkUrl(autolink[1])})`
        cursor += autolink[0].length
        continue
      }
    }
    if (character === '*' || character === '_') {
      if (text.startsWith(character.repeat(3), cursor) && canOpenTelegramDelimiter(text, cursor, character, 3)) {
        const delimiter = character.repeat(3)
        const end = findTelegramDelimiter(text, cursor + 3, delimiter, character)
        if (end !== -1) {
          output += `*_${formatTelegramInline(text.slice(cursor + 3, end), depth + 1)}_*`
          cursor = end + 3
          continue
        }
        output += escapeTelegramMarkdown(delimiter)
        cursor += 3
        continue
      }
      if (text.startsWith(character.repeat(2), cursor)) {
        const delimiter = character.repeat(2)
        if (canOpenTelegramDelimiter(text, cursor, character, 2)) {
          const end = findTelegramDelimiter(text, cursor + 2, delimiter, character)
          if (end !== -1) {
            output += `*${formatTelegramInline(text.slice(cursor + 2, end), depth + 1)}*`
            cursor = end + 2
            continue
          }
        }
        output += escapeTelegramMarkdown(delimiter)
        cursor += 2
        continue
      }
      if (canOpenTelegramDelimiter(text, cursor, character, 1)) {
        const end = findTelegramDelimiter(text, cursor + 1, character, character)
        if (end !== -1) {
          output += `_${formatTelegramInline(text.slice(cursor + 1, end), depth + 1)}_`
          cursor = end + 1
          continue
        }
      }
    }
    if (character === '~' && text[cursor + 1] === '~' && canOpenTelegramDelimiter(text, cursor, '~', 2)) {
      const end = findTelegramDelimiter(text, cursor + 2, '~~', '~')
      if (end !== -1) {
        output += `~${formatTelegramInline(text.slice(cursor + 2, end), depth + 1)}~`
        cursor = end + 2
        continue
      }
    }
    output += escapeTelegramMarkdown(character)
    cursor += 1
  }
  return output
}

/**
 * Convert the Markdown commonly found in DSH assistant replies into
 * Telegram MarkdownV2. Unmatched markers and arbitrary punctuation are
 * escaped so a plain reply can never be rejected by Telegram's parser.
 */
export function formatTelegramMarkdown(value) {
  if (typeof value !== 'string' || value === '') return ''
  const lines = value.replace(/\r\n?/g, '\n').split('\n')
  const output = []
  let cursor = 0
  while (cursor < lines.length) {
    const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(lines[cursor])
    if (fence) {
      const marker = fence[1][0]
      const count = fence[1].length
      const language = fence[2].trim().split(/\s+/)[0].replace(/[^A-Za-z0-9_+#.-]/g, '')
      const content = []
      cursor += 1
      while (cursor < lines.length) {
        const closing = new RegExp(`^\\s{0,3}${marker === '`' ? '`' : '~'}{${count},}\\s*$`)
        if (closing.test(lines[cursor])) {
          cursor += 1
          break
        }
        content.push(lines[cursor])
        cursor += 1
      }
      output.push(`\`\`\`${language}\n${escapeTelegramCode(content.join('\n'))}\n\`\`\``)
      continue
    }
    const line = lines[cursor]
    cursor += 1
    const heading = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
    if (heading) {
      output.push(`*${formatTelegramInline(heading[1])}*`)
      continue
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    if (bullet) {
      output.push(`${bullet[1]}• ${formatTelegramInline(bullet[2])}`)
      continue
    }
    const quote = /^\s{0,3}>\s?(.*)$/.exec(line)
    if (quote) {
      output.push(`>${formatTelegramInline(quote[1])}`)
      continue
    }
    output.push(formatTelegramInline(line))
  }
  return output.join('\n')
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

function extractTextContent(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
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
    const text = extractTextContent(event?.data?.message?.content)
    if (text !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

function formatConversationText(value, maxLength) {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (text === '') return ''
  const characters = Array.from(text)
  if (characters.length <= maxLength) return text
  return `${characters.slice(0, Math.max(1, maxLength - 1)).join('').trimEnd()}…`
}

/**
 * Select the latest human and assistant text messages from DSH history.
 *
 * User events also carry runtime context, skill catalogs, reminders, and
 * subagent messages. Only `source.kind === 'user'` is an actual chat turn.
 * Assistant messages may contain reasoning and tool calls; only their text
 * blocks are conversation content and are safe to show.
 */
export function extractRecentConversation(records, options = {}) {
  if (!Array.isArray(records)) return []
  const requestedLimit = Number(options.limit)
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(requestedLimit, 20)
    : 4
  const requestedChars = Number(options.maxChars)
  const maxChars = Number.isSafeInteger(requestedChars) && requestedChars >= 8
    ? Math.min(requestedChars, 1000)
    : 280
  const seen = new Set()
  const messages = []
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record?.event ?? record
    if (!event || typeof event !== 'object') continue
    const seq = Number(event.seq)
    const hasSeq = Number.isFinite(seq)
    if (hasSeq && seen.has(seq)) continue
    let role = null
    let text = ''
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      role = 'user'
      text = extractTextContent(event.data?.content)
    } else if (event.type === 'assistant/message') {
      role = 'assistant'
      text = extractTextContent(event.data?.message?.content)
    }
    if (!role || text === '') continue
    if (hasSeq) seen.add(seq)
    const at = Number(event.time)
    messages.push({ role, text, at: Number.isFinite(at) ? at : null, seq: hasSeq ? seq : null })
  }
  messages.sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0))
  let selected = messages.slice(-limit)
  // Long tool runs can emit many assistant progress notes. Keep the newest
  // messages, but do not let them push the latest actual user prompt out.
  if (messages.length > limit && !selected.some(message => message.role === 'user')) {
    let latestUser = -1
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'user') {
        latestUser = index
        break
      }
    }
    if (latestUser !== -1) {
      const chosen = new Set([latestUser])
      for (let index = messages.length - 1; index >= 0 && chosen.size < limit; index--) {
        chosen.add(index)
      }
      selected = messages.filter((_, index) => chosen.has(index))
    }
  }
  return selected.map(({ role, text, at }) => ({
    role,
    text: formatConversationText(text, maxChars),
    at,
  }))
}

/**
 * Extract files the assistant explicitly declared with `present`, limited to
 * events after the submitted prompt.
 */
export function extractPresentedFiles(records, afterSeq = -1) {
  if (!Array.isArray(records)) return []
  const threshold = Number(afterSeq)
  const minSeq = Number.isFinite(threshold) ? threshold : -1
  const entries = []
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record?.event ?? record
    if (event?.type !== 'deliverables/presented') continue
    const seq = Number(event.seq)
    if (Number.isFinite(seq) && seq <= minSeq) continue
    const files = event?.data?.files
    if (!Array.isArray(files)) continue
    for (const file of files) {
      if (typeof file?.path !== 'string' || file.path.trim() === '') continue
      entries.push({
        seq: Number.isFinite(seq) ? seq : 0,
        order: entries.length,
        path: file.path.trim(),
        description: formatDisplayText(file.description, 500, ''),
      })
    }
  }
  entries.sort((left, right) => left.seq - right.seq || left.order - right.order)
  return entries.map(({ path, description }) => ({ path, description }))
}

function localFileLinkTarget(rawTarget) {
  let target = typeof rawTarget === 'string' ? rawTarget.trim() : ''
  if (target === '') return null
  if (/^file:\/\//i.test(target)) {
    try {
      const url = new URL(target)
      if (url.protocol !== 'file:') return null
      if (url.hostname && url.hostname.toLowerCase() !== 'localhost') return null
      target = decodeURIComponent(url.pathname)
      if (/^\/[A-Za-z]:\//.test(target)) target = target.slice(1)
    } catch {
      return null
    }
  } else if (!/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(target)) {
    return null
  }
  target = target.replace(/#L\d+(?:-L\d+)?$/i, '')
  if (/^\/[A-Za-z]:[\\/]/.test(target)) target = target.slice(1)
  if (/^[\\/]{2}/.test(target)) return null
  return target === '' ? null : target
}

function localFileLinksInText(text) {
  const targets = []
  let fence = null
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence) {
      const trimmed = line.trim()
      if (trimmed.length >= fence.length && trimmed === fence[0].repeat(trimmed.length)) {
        if (trimmed[0] === fence[0] && trimmed.length >= fence.length) fence = null
      }
      continue
    }
    const opening = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) {
      fence = opening[1]
      continue
    }
    let cursor = 0
    while (cursor < line.length) {
      const character = line[cursor]
      if (character === '\\') {
        cursor += 2
        continue
      }
      if (character === '`') {
        let runLength = 1
        while (line[cursor + runLength] === '`') runLength += 1
        let search = cursor + runLength
        let closed = -1
        while (search < line.length) {
          if (line[search] !== '`') {
            search += 1
            continue
          }
          let closeLength = 1
          while (line[search + closeLength] === '`') closeLength += 1
          if (closeLength === runLength) {
            closed = search + closeLength
            break
          }
          search += closeLength
        }
        cursor = closed === -1 ? cursor + runLength : closed
        continue
      }
      let start = -1
      if (character === '[') start = cursor
      else if (character === '!' && line[cursor + 1] === '[') start = cursor + 1
      else if (character === '<') {
        const end = line.indexOf('>', cursor + 1)
        if (end !== -1) {
          const target = localFileLinkTarget(line.slice(cursor + 1, end))
          if (target) {
            targets.push(target)
            cursor = end + 1
            continue
          }
        }
      }
      if (start !== -1) {
        const link = parseTelegramLink(line, start)
        if (link) {
          const target = localFileLinkTarget(link.url)
          if (target) targets.push(target)
          cursor = link.end
          continue
        }
      }
      cursor += 1
    }
  }
  return targets
}

/**
 * Extract local files explicitly linked from assistant text. Links inside
 * inline or fenced code are ignored because those are examples, not output.
 */
export function extractAssistantFileLinks(records) {
  if (!Array.isArray(records)) return []
  const seenEvents = new Set()
  const events = []
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record?.event ?? record
    if (event?.type !== 'assistant/message' || seenEvents.has(event.seq)) continue
    seenEvents.add(event.seq)
    events.push(event)
  }
  events.sort((left, right) => Number(left.seq) - Number(right.seq))
  const seenTargets = new Set()
  const targets = []
  for (const event of events) {
    const content = event?.data?.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue
      for (const target of localFileLinksInText(block.text)) {
        if (seenTargets.has(target)) continue
        seenTargets.add(target)
        targets.push(target)
      }
    }
  }
  return targets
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

function telegramCaption(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (text.length <= MAX_TELEGRAM_CAPTION_LENGTH) return text
  let clipped = text.slice(0, MAX_TELEGRAM_CAPTION_LENGTH - 1).trimEnd()
  const last = clipped.charCodeAt(clipped.length - 1)
  if (last >= 0xD800 && last <= 0xDBFF) clipped = clipped.slice(0, -1).trimEnd()
  return `${clipped}…`
}

function telegramDocumentEnvelope(chatId, filename, caption) {
  const boundary = `----dsh-telegram-${randomBytes(12).toString('hex')}`
  const chunks = []
  const add = value => {
    chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8'))
  }
  const field = (name, value) => {
    add(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`)
    add(value)
    add('\r\n')
  }
  field('chat_id', String(chatId))
  if (caption !== '') field('caption', caption)
  add(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`)
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    prefix: Buffer.concat(chunks),
    suffix: Buffer.from(`\r\n--${boundary}--\r\n`),
  }
}

function telegramDocumentForm(chatId, filename, data, caption) {
  const { contentType, prefix, suffix } = telegramDocumentEnvelope(chatId, filename, caption)
  return { contentType, body: Buffer.concat([prefix, data, suffix]) }
}

async function telegramDocumentFormFromPath(chatId, filename, filePath, caption, expectedSize) {
  let info
  try {
    info = await stat(filePath)
  } catch {
    throw new TelegramApiError('文件内容无效。', { code: 0 })
  }
  if (!info.isFile()) throw new TelegramApiError('文件内容无效。', { code: 0 })
  if (info.size > MAX_TELEGRAM_DOCUMENT_BYTES) {
    throw new TelegramApiError('文件超过 Telegram 的 50 MB 上限，无法发送。', { code: 0 })
  }
  if (expectedSize !== undefined && info.size !== expectedSize) {
    throw new TelegramApiError('文件在交付前发生变化，未发送。', { code: 0 })
  }
  const { contentType, prefix, suffix } = telegramDocumentEnvelope(chatId, filename, caption)
  const body = Buffer.allocUnsafe(prefix.length + info.size + suffix.length)
  prefix.copy(body, 0)
  let handle
  try {
    handle = await open(filePath, 'r')
    let position = 0
    let bufferOffset = prefix.length
    let remaining = info.size
    while (remaining > 0) {
      const { bytesRead } = await handle.read(body, bufferOffset, Math.min(remaining, 1024 * 1024), position)
      if (bytesRead <= 0) throw new Error('short read')
      position += bytesRead
      bufferOffset += bytesRead
      remaining -= bytesRead
    }
  } catch {
    throw new TelegramApiError('文件读取失败，请稍后重试。', { code: 0 })
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
  suffix.copy(body, prefix.length + info.size)
  if (expectedSize !== undefined && await stat(filePath).then(after => after.isFile() && after.size === expectedSize, () => false) !== true) {
    throw new TelegramApiError('文件在交付前发生变化，未发送。', { code: 0 })
  }
  return { contentType, body }
}

/**
 * Create a small Bot API client that never includes the token in an error.
 * @param {string} token
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createTelegramApi(token, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持 fetch。')

  async function call(method, payload, signal, timeoutMs, multipart = null) {
    if (!token || typeof token !== 'string') {
      throw new TelegramApiError('未配置 Bot Token。', { code: 0, deliveryOutcome: 'not_sent' })
    }
    // Guard writes made through this API object. Text Markdown fallback
    // remains deliberate, based on a definite formatting rejection.
    const creatingMessage = ['sendMessage', 'sendDocument'].includes(method)
    if (signal?.aborted) {
      throw new TelegramAbortError()
    }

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
        ...(creatingMessage ? { redirect: 'error' } : {}),
        method: 'POST',
        headers: { 'content-type': multipart?.contentType ?? 'application/json' },
        body: multipart?.body ?? JSON.stringify(payload ?? {}),
        signal: controller.signal,
      })
      if (creatingMessage && response?.redirected === true) {
        throw new TelegramApiError('发送结果未确认，请先在 Telegram 核对。', {
          code: 0, deliveryOutcome: 'unknown',
        })
      }
      data = await response.json().catch(() => null)
    } catch {
      const outcome = creatingMessage ? 'unknown' : 'not_sent'
      if (signal?.aborted) {
        const error = new TelegramAbortError()
        error.deliveryOutcome = outcome
        throw error
      }
      if (timedOut) {
        throw new TelegramApiError('连接 Telegram 超时，发送结果未确认，请先在 Telegram 核对。',
          { code: 0, network: true, deliveryOutcome: outcome })
      }
      throw new TelegramApiError('无法连接 Telegram Bot API，请检查网络或代理设置。',
        { code: 0, network: true, deliveryOutcome: outcome })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }

    if (!response.ok || !data || data.ok !== true) {
      const code = Number(data?.error_code) || response.status
      const retryAfter = Number(data?.parameters?.retry_after)
      const error = publicTelegramError(code, typeof data?.description === 'string' ? data.description : '', retryAfter, token)
      if (creatingMessage) {
        // Only an explicit API rejection of this attempt is known not to have
        // delivered. Redirects, invalid 2xx replies and network failures are not.
        const definiteApiRefusal = Number.isInteger(code) && code >= 400 && code < 500
          && data.ok === false && Number(data.error_code) === code
        error.deliveryOutcome = definiteApiRefusal ? 'not_sent' : 'unknown'
        error.retryAfterMs = null
      }
      throw error
    }
    if (creatingMessage && method === 'sendMessage') {
      const messageId = Number(data.result?.message_id)
      if (!Number.isSafeInteger(messageId) || messageId <= 0) {
        throw new TelegramApiError('Telegram 未确认消息回执，请先核对是否已送达。', {
          code: 0, deliveryOutcome: 'unknown',
        })
      }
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
    getFile(fileId, signal) {
      if (typeof fileId !== 'string' || fileId.trim() === '') {
        return Promise.reject(new TelegramApiError('文件标识无效。', { code: 0 }))
      }
      return call('getFile', { file_id: fileId }, signal, 15000)
    },
    async downloadFile(filePath, signal = undefined) {
      if (!token || typeof token !== 'string') {
        throw new TelegramApiError('未配置 Bot Token。', { code: 0 })
      }
      if (typeof filePath !== 'string' || filePath.trim() === '' || filePath.includes('\u0000')) {
        throw new TelegramApiError('文件路径无效。', { code: 0 })
      }
      if (signal?.aborted) throw new TelegramAbortError()
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 120000)
      const forwardAbort = () => controller.abort()
      signal?.addEventListener('abort', forwardAbort, { once: true })
      try {
        const segments = filePath.replace(/\\/g, '/').split('/').filter(segment => segment !== '')
        const fileUrl = `${TELEGRAM_BOT_API}/file/bot${token}/${segments.map(encodeURIComponent).join('/')}`
        const response = await fetchImpl(fileUrl, {
          method: 'GET',
          signal: controller.signal,
          maxBytes: MAX_TELEGRAM_DOWNLOAD_BYTES,
        })
        if (!response.ok) {
          let data = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          const code = Number(data?.error_code) || response.status
          const retryAfter = Number(data?.parameters?.retry_after)
          throw publicTelegramError(
            code,
            typeof data?.description === 'string' ? data.description : '',
            retryAfter,
            token,
          )
        }
        const declaredSize = Number(response.headers?.get?.('content-length'))
        if (Number.isFinite(declaredSize) && declaredSize > MAX_TELEGRAM_DOWNLOAD_BYTES) {
          throw new TelegramApiError('文件超过 Telegram 的 20 MB 下载上限，无法获取。', { code: 0 })
        }
        const data = Buffer.from(await response.arrayBuffer())
        if (data.length > MAX_TELEGRAM_DOWNLOAD_BYTES) {
          throw new TelegramApiError('文件超过 Telegram 的 20 MB 下载上限，无法获取。', { code: 0 })
        }
        return data
      } catch (error) {
        if (error instanceof TelegramApiError) throw error
        if (signal?.aborted) throw new TelegramAbortError()
        if (error?.code === 'response_too_large') {
          throw new TelegramApiError('文件超过 Telegram 的 20 MB 下载上限，无法获取。', { code: 0 })
        }
        if (timedOut) {
          throw new TelegramApiError('下载 Telegram 文件超时，请稍后重试。', { code: 0, network: true })
        }
        throw new TelegramApiError('无法下载 Telegram 文件，请检查网络或代理设置。', { code: 0, network: true })
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', forwardAbort)
      }
    },
    async sendDocument(chatId, file, caption = '', signal = undefined) {
      const hasData = file && file.data !== undefined && file.data !== null
      const hasPath = file && typeof file.path === 'string' && file.path !== ''
      if (!file || typeof file.filename !== 'string' || (!hasData && !hasPath)) {
        throw new TelegramApiError('文件内容无效。', { code: 0 })
      }
      if (file.size !== undefined && (!Number.isSafeInteger(file.size) || file.size < 0
        || (hasData && file.size !== (Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data)).length))) {
        throw new TelegramApiError('文件在交付前发生变化，未发送。', { code: 0 })
      }
      const filename = cleanText(
        file.filename.replace(/[\r\n"\\/]+/g, '_').trim() || 'file',
        160,
      )
      let multipart
      if (hasData) {
        const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data)
        if (data.length > MAX_TELEGRAM_DOCUMENT_BYTES) {
          throw new TelegramApiError('文件超过 Telegram 的 50 MB 上限，无法发送。', { code: 0 })
        }
        multipart = telegramDocumentForm(chatId, filename, data, telegramCaption(caption))
      } else {
        if (file.snapshot !== true) {
          if (file.size !== undefined) {
            const info = await stat(file.path).catch(() => null)
            if (!info?.isFile() || info.size !== file.size) {
              throw new TelegramApiError('文件在交付前发生变化，未发送。', { code: 0 })
            }
          }
          multipart = await telegramDocumentFormFromPath(chatId, filename, file.path, telegramCaption(caption))
        } else {
          if (signal?.aborted) {
            const error = new TelegramAbortError()
            error.deliveryOutcome = 'not_sent'
            throw error
          }
          const { contentType, prefix, suffix } = telegramDocumentEnvelope(chatId, filename, telegramCaption(caption))
          const info = await stat(file.path).catch(() => null)
          if (!info?.isFile() || !Number.isSafeInteger(file.size) || file.size !== info.size) {
            throw new TelegramApiError('文件在交付前发生变化，未发送。', { code: 0 })
          }
          const body = Buffer.allocUnsafe(prefix.length + info.size + suffix.length)
          prefix.copy(body, 0)
          let reader = null
          let offset = 0
          try {
            reader = await open(file.path, 'r')
            while (offset < info.size) {
              const { bytesRead } = await reader.read(body, prefix.length + offset, info.size - offset, offset)
              if (bytesRead === 0) throw new Error('short read')
              offset += bytesRead
            }
          } catch {
            throw new TelegramApiError('文件读取失败，请稍后重试。', { code: 0 })
          } finally { await reader?.close().catch(() => {}) }
          suffix.copy(body, prefix.length + info.size)
          multipart = { contentType, body }
        }
      }
      const sent = await call('sendDocument', null, signal, 180000, multipart)
      const messageId = Number(sent?.message_id)
      if (!Number.isSafeInteger(messageId) || messageId <= 0) {
        throw new TelegramApiError('Telegram 未确认文档回执，请先核对是否已收到。',
          { code: 0, deliveryOutcome: 'unknown' })
      }
      return sent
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
