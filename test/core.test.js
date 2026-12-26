import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  MAX_TELEGRAM_DOWNLOAD_BYTES,
  TELEGRAM_PRIVATE_CHAT_SCOPE,
  TelegramApiError,
  TelegramAbortError,
  createTelegramApi,
  extractAssistantText,
  extractAssistantFileLinks,
  extractPresentedFiles,
  extractRecentConversation,
  formatDisplayText,
  formatTelegramMarkdown,
  isAllowedPrivateCallback,
  isAllowedPrivateMessage,
  normalizeBot,
  normalizeConfig,
  normalizeIncomingMessage,
  parseTelegramCommand,
  quickCommands,
  splitMessageText,
} from '../core.js'

test('normalizeConfig canonicalizes allowlist values and clamps polling', () => {
  const config = normalizeConfig({
    allowedUserIds: [42, '42', '43'],
    defaultChatId: '42',
    pollTimeoutSeconds: 500,
  })
  assert.deepEqual(config.allowedUserIds, ['42', '43'])
  assert.equal(config.defaultChatId, '42')
  assert.equal(config.pollTimeoutSeconds, 50)
  assert.equal(config.allowedSet.has('42'), true)

  assert.throws(() => normalizeConfig({ allowedUserIds: ['not-an-id'] }), /allowedUserIds/)
  assert.throws(() => normalizeConfig({ allowedUserIds: [42], defaultChatId: 99 }), /defaultChatId/)
  assert.throws(() => normalizeConfig({ allowedUserIds: '42' }), /allowedUserIds/)
})

test('only an allowlisted human in their own private chat is admitted', () => {
  const allowed = new Set(['42'])
  const message = (overrides = {}) => ({
    chat: { id: 42, type: 'private' },
    from: { id: 42, is_bot: false, first_name: 'Owner' },
    ...overrides,
  })
  assert.equal(isAllowedPrivateMessage(message(), allowed), true)
  assert.equal(isAllowedPrivateMessage(message({ chat: { id: -100, type: 'supergroup' } }), allowed), false)
  assert.equal(isAllowedPrivateMessage(message({ from: { id: 99, is_bot: false } }), allowed), false)
  assert.equal(isAllowedPrivateMessage(message({ from: { id: 42, is_bot: true } }), allowed), false)
  assert.equal(isAllowedPrivateMessage(message({ chat: { id: 43, type: 'private' } }), allowed), false)
  assert.equal(isAllowedPrivateMessage(null, allowed), false)
})

test('inline-keyboard callbacks follow the same private-chat allowlist', () => {
  const allowed = new Set(['42'])
  const query = {
    from: { id: 42, is_bot: false },
    message: { chat: { id: 42, type: 'private' } },
    data: 'ws:workspace-a',
  }
  assert.equal(isAllowedPrivateCallback(query, allowed), true)
  assert.equal(isAllowedPrivateCallback({ ...query, from: { id: 99 } }, allowed), false)
  assert.equal(isAllowedPrivateCallback({
    ...query,
    message: { chat: { id: -100, type: 'supergroup' } },
  }, allowed), false)
  assert.equal(isAllowedPrivateCallback({ ...query, data: '' }, allowed), false)
})

test('Telegram commands keep their raw arguments and display helpers stay bounded', () => {
  assert.deepEqual(parseTelegramCommand(' /Use@desk_bot 2 '), { name: 'use', rest: '2' })
  assert.deepEqual(parseTelegramCommand('/new 修复 登录\n并验证'), { name: 'new', rest: '修复 登录\n并验证' })
  assert.equal(parseTelegramCommand('/bad-command'), null)
  assert.equal(parseTelegramCommand('/'), null)
  assert.equal(parseTelegramCommand('hello'), null)
  assert.equal(formatDisplayText('  hello\n\nworld   again  ', 12), 'hello world…')
  assert.equal(formatDisplayText('   ', 8, 'fallback'), 'fallback')
})

test('assistant text extraction is ordered, text-only, and deduplicated', () => {
  const event = (seq, content) => ({
    type: 'event',
    event: { type: 'assistant/message', seq, data: { message: { content } } },
  })
  const records = [
    event(5, [{ type: 'text', text: 'second' }]),
    event(5, [{ type: 'text', text: 'second' }]),
    event(3, [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'first' }]),
    { type: 'event', event: { type: 'tool/result', seq: 4, data: {} } },
  ]
  assert.equal(extractAssistantText(records), 'first\n\nsecond')
  assert.equal(extractAssistantText([]), '')
})

test('recent conversation keeps only real human and assistant text in chronological order', () => {
  const event = (seq, time, type, data) => ({
    type: 'event',
    event: { type, seq, time, data },
  })
  const records = [
    event(5, 5000, 'user/message', {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '第二个问题\n带换行' }, { type: 'image' }],
    }),
    event(1, 1000, 'user/message', {
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: '<system-reminder>injected</system-reminder>' }],
    }),
    event(3, 3000, 'assistant/message', {
      message: { content: [
        { type: 'reasoning', text: 'private thinking' },
        { type: 'tool-call', name: 'hidden tool' },
        { type: 'text', text: '第一段回答' },
      ] },
    }),
    event(2, 2000, 'user/message', {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '  第一个问题  ' }],
    }),
    event(4, 4000, 'assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'only thinking' }, { type: 'tool-call' }] },
    }),
    event(6, 6000, 'assistant/message', {
      message: { content: [{ type: 'text', text: 'a'.repeat(30) }] },
    }),
    event(5, 5000, 'user/message', {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '重复事件' }],
    }),
    event(7, 7000, 'user/message', {
      source: { kind: 'time-context' },
      content: [{ type: 'text', text: 'hidden time' }],
    }),
    event(8, 8000, 'tool/result', { text: 'hidden tool result' }),
  ]
  const all = extractRecentConversation(records, { limit: 10, maxChars: 100 })
  assert.deepEqual(all, [
    { role: 'user', text: '第一个问题', at: 2000 },
    { role: 'assistant', text: '第一段回答', at: 3000 },
    { role: 'user', text: '第二个问题\n带换行', at: 5000 },
    { role: 'assistant', text: 'a'.repeat(30), at: 6000 },
  ])
  assert.equal(JSON.stringify(all).includes('system-reminder'), false)
  assert.equal(JSON.stringify(all).includes('private thinking'), false)
  assert.equal(JSON.stringify(all).includes('hidden tool'), false)
  assert.equal(JSON.stringify(all).includes('hidden time'), false)
  assert.deepEqual(extractRecentConversation(records, { limit: 2, maxChars: 20 }), [
    { role: 'user', text: '第二个问题\n带换行', at: 5000 },
    { role: 'assistant', text: `${'a'.repeat(19)}…`, at: 6000 },
  ])
  assert.deepEqual(extractRecentConversation(null), [])
})

test('recent conversation excerpts keep paragraphs, lists, and line breaks', () => {
  const event = (seq, role, text) => ({
    type: 'event',
    event: role === 'user'
      ? {
          type: 'user/message', seq, time: seq * 1000,
          data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
        }
      : {
          type: 'assistant/message', seq, time: seq * 1000,
          data: { message: { content: [{ type: 'text', text }] } },
        },
  })
  const extracted = extractRecentConversation([
    event(1, 'user', '\n第一行  \n\n\n- 第二行\n- 第三行   '),
    event(2, 'assistant', `前言\n\n1. 第一项\n2. 第二项 ${'x'.repeat(60)}`),
  ], { limit: 2, maxChars: 60 })
  assert.equal(extracted[0].text, '第一行\n\n- 第二行\n- 第三行')
  assert.equal(extracted[1].text.startsWith('前言\n\n1. 第一项\n2. 第二项'), true)
  assert.equal(extracted[1].text.endsWith('…'), true)
  assert.equal(Array.from(extracted[1].text).length, 60)
})

test('recent conversation keeps the latest user prompt when assistant progress fills the window', () => {
  const records = [
    { type: 'event', event: {
      type: 'user/message', seq: 1, time: 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '最新问题' }] },
    } },
    ...[2, 3, 4, 5, 6].map(seq => ({ type: 'event', event: {
      type: 'assistant/message', seq, time: seq * 1000,
      data: { message: { content: [{ type: 'text', text: `进度 ${seq}` }] } },
    } })),
  ]
  assert.deepEqual(
    extractRecentConversation(records, { limit: 4, maxChars: 100 }).map(message => message.text),
    ['最新问题', '进度 4', '进度 5', '进度 6'],
  )
})

test('presented file events are limited to the current turn and sorted', () => {
  const event = (seq, files) => ({
    type: 'event',
    event: { type: 'deliverables/presented', seq, time: seq * 1000, data: { files } },
  })
  const records = [
    event(30, [{ path: ' C:\\out\\last.docx ', description: '最后的文件' }]),
    event(10, [{ path: 'C:\\out\\old.txt' }]),
    event(20, [{ path: '/tmp/new.txt', description: 'line one\nline two' }, { path: '' }]),
    { type: 'event', event: { type: 'tool/result', seq: 25, data: {} } },
  ]
  assert.deepEqual(extractPresentedFiles(records, 15), [
    { path: '/tmp/new.txt', description: 'line one line two' },
    { path: 'C:\\out\\last.docx', description: '最后的文件' },
  ])
  assert.equal(extractPresentedFiles(records)[0].path, 'C:\\out\\old.txt')
  assert.deepEqual(extractPresentedFiles(null), [])
})

test('assistant file links select local targets and skip code examples', () => {
  const message = (seq, content) => ({
    type: 'event',
    event: { type: 'assistant/message', seq, data: { message: { content } } },
  })
  const text = [
    '已完成。',
    '[报告](<C:\\out\\最终 报告.docx>)',
    '![预览](<C:/out/preview.png>)',
    '[说明](file:///tmp/notes.md#L10-L20)',
    '[片段](<C:\\out\\line.js#L24-L30>)',
    '[带斜杠的链接](</E:/out/slash.txt>)',
    '[网页](https://example.com/file.pdf)',
    '[相对](notes.md)',
    '`[内联示例](C:/skip.txt)`',
    '```md',
    '[代码块示例](C:/skip-too.txt)',
    '```',
    '<C:\\out\\auto.txt>',
    '重复 [报告](<C:\\out\\最终 报告.docx>)',
  ].join('\n')
  const records = [
    message(5, [
      { type: 'reasoning', text: '[隐藏](C:/hidden.txt)' },
      { type: 'text', text },
    ]),
    message(3, [{ type: 'text', text: '早期附件 [旧附件](<C:/out/older.txt>)' }]),
  ]
  assert.deepEqual(extractAssistantFileLinks(records), [
    'C:/out/older.txt',
    'C:\\out\\最终 报告.docx',
    'C:/out/preview.png',
    '/tmp/notes.md',
    'C:\\out\\line.js',
    'E:/out/slash.txt',
    'C:\\out\\auto.txt',
  ])
  assert.deepEqual(extractAssistantFileLinks(null), [])
})

test('assistant file links reject UNC, device, and remote file URLs', () => {
  const message = text => ({
    type: 'event',
    event: { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text }] } } },
  })
  const text = [
    '[unc](<' + '\\\\attacker\\share\\x' + '>)',
    '[remote](file://attacker/share/x)',
    '[device](<' + '\\\\?\\C:\\secret.txt' + '>)',
    '[local](file:///tmp/notes.md)',
  ].join('\n')
  assert.deepEqual(extractAssistantFileLinks([message(text)]), ['/tmp/notes.md'])
})

test('long assistant replies split below Telegram limits and report truncation', () => {
  const { chunks, truncated } = splitMessageText('a'.repeat(25) + '\n' + 'b'.repeat(25), 20, 3)
  assert.equal(truncated, false)
  assert.equal(chunks.length, 3)
  assert.ok(chunks.every(chunk => chunk.length <= 20))
  assert.equal(chunks.join(''), 'a'.repeat(25) + '\n' + 'b'.repeat(25))
  const clipped = splitMessageText('x'.repeat(65), 20, 3)
  assert.equal(clipped.truncated, true)
  assert.deepEqual(clipped.chunks.map(chunk => chunk.length), [20, 20, 20])
  const short = splitMessageText('short', 20, 3)
  assert.deepEqual(short, { chunks: ['short'], truncated: false })
})

test('incoming updates become bounded text or unsupported entries', () => {
  const message = {
    message_id: 7,
    date: 1700000000,
    from: { first_name: 'Ada', last_name: 'Lovelace', username: 'ada' },
    chat: { id: 42, type: 'private' },
    text: 'hello',
  }
  const text = normalizeIncomingMessage({ update_id: 9, message }, 10)
  assert.deepEqual(text, {
    id: 'in:9:7',
    direction: 'in',
    kind: 'text',
    text: 'hello',
    messageId: 7,
    at: 1700000000000,
    author: 'Ada Lovelace',
    username: 'ada',
  })

  const unsupported = normalizeIncomingMessage({
    update_id: 10,
    message: { message_id: 8, date: 1700000001, from: { first_name: 'Ada' }, sticker: {} },
  }, 10)
  assert.equal(unsupported.kind, 'unsupported')
  assert.equal(unsupported.text, '')
  assert.equal(unsupported.author, 'Ada')

  const long = normalizeIncomingMessage({
    update_id: 11,
    message: { message_id: 9, date: 1700000002, from: {}, caption: 'x'.repeat(5000) },
  }, 10)
  assert.equal(long.kind, 'text')
  assert.equal(long.text.length, 4096)
})

test('incoming Telegram documents and media become file messages', () => {
  const base = {
    date: 1700000010,
    from: { first_name: 'Ada' },
    chat: { id: 42, type: 'private' },
  }
  const document = normalizeIncomingMessage({
    update_id: 12,
    message: {
      ...base,
      message_id: 12,
      caption: '请检查这份报告',
      document: {
        file_id: 'doc-1',
        file_unique_id: 'unique-1',
        file_name: '最终 报告.pdf',
        mime_type: 'application/pdf',
        file_size: 1234,
      },
    },
  }, 10)
  assert.deepEqual(document, {
    id: 'in:12:12',
    direction: 'in',
    kind: 'file',
    text: '📎 最终 报告.pdf\n请检查这份报告',
    caption: '请检查这份报告',
    file: {
      fileId: 'doc-1',
      fileName: '最终 报告.pdf',
      fileSize: 1234,
      mimeType: 'application/pdf',
      mediaKind: 'document',
    },
    messageId: 12,
    at: 1700000010000,
    author: 'Ada',
    username: null,
  })

  const photo = normalizeIncomingMessage({
    update_id: 13,
    message: {
      ...base,
      message_id: 13,
      date: 1700000011,
      photo: [
        { file_id: 'small', width: 100, height: 100, file_size: 100 },
        { file_id: 'large', width: 800, height: 600, file_size: 5000 },
      ],
    },
  }, 10)
  assert.equal(photo.kind, 'file')
  assert.equal(photo.file.fileId, 'large')
  assert.equal(photo.file.fileName, 'telegram-13-photo.jpg')
  assert.equal(photo.file.fileSize, 5000)
  assert.equal(photo.file.mimeType, 'image/jpeg')
  assert.equal(photo.file.mediaKind, 'photo')
  assert.equal(photo.text, '📎 telegram-13-photo.jpg')
  assert.equal(photo.caption, '')

  const video = normalizeIncomingMessage({
    update_id: 14,
    message: {
      ...base,
      message_id: 14,
      date: 1700000012,
      video: { file_id: 'video-1', file_name: 'clip.mp4', mime_type: 'video/mp4', file_size: 999 },
    },
  }, 10)
  assert.equal(video.kind, 'file')
  assert.equal(video.file.fileName, 'clip.mp4')
  assert.equal(video.file.mediaKind, 'video')

  const sanitized = normalizeIncomingMessage({
    update_id: 15,
    message: {
      ...base,
      message_id: 15,
      date: 1700000013,
      document: { file_id: 'doc-2', file_name: '../a\\b.txt' },
    },
  }, 10)
  assert.equal(sanitized.file.fileName, '.._a_b.txt')
})

test('normalizeBot keeps only display metadata', () => {
  assert.deepEqual(normalizeBot({ id: 5, first_name: 'Desk', username: 'desk_bot', token: 'ignored' }), {
    id: '5', firstName: 'Desk', username: 'desk_bot',
  })
  assert.throws(() => normalizeBot(null))
})

test('quick commands define a valid bilingual Telegram bot menu', () => {
  const zh = quickCommands('zh')
  const en = quickCommands('en')
  assert.deepEqual(zh.map(item => item.command), ['workspaces', 'sessions', 'current', 'new', 'detach', 'help'])
  assert.deepEqual(quickCommands(), zh)
  assert.deepEqual(quickCommands('unknown-language'), zh)
  assert.equal(zh.length, en.length)
  for (const [index, item] of zh.entries()) {
    assert.match(item.command, /^[a-z0-9_]{1,32}$/)
    assert.equal(en[index].command, item.command)
    for (const description of [item.description, en[index].description]) {
      assert.equal(typeof description, 'string')
      const length = [...description].length
      assert.ok(length >= 3 && length <= 256, `description length ${length}`)
    }
    assert.notEqual(item.description, en[index].description)
  }
  assert.deepEqual(TELEGRAM_PRIVATE_CHAT_SCOPE, { type: 'all_private_chats' })
})

test('Markdown replies become Telegram MarkdownV2 with plain text safely escaped', () => {
  assert.equal(
    formatTelegramMarkdown('**粗体** 和 *斜体*，`code_1` 与 ~~删除~~。'),
    '*粗体* 和 _斜体_，`code_1` 与 ~删除~。',
  )
  assert.equal(formatTelegramMarkdown('***both***'), '*_both_*')
  assert.equal(formatTelegramMarkdown('**粗体 _斜体_**'), '*粗体 _斜体_*')
  assert.equal(formatTelegramMarkdown('1. a-b (see [x])'), '1\\. a\\-b \\(see \\[x\\]\\)')
  assert.equal(formatTelegramMarkdown('2 * 3 and _x and **open'), '2 \\* 3 and \\_x and \\*\\*open')
  assert.equal(formatTelegramMarkdown('\\*literal\\*'), '\\*literal\\*')
  assert.equal(formatTelegramMarkdown('C:\\Users\\me'), 'C:\\\\Users\\\\me')
  assert.equal(formatTelegramMarkdown(''), '')
  assert.equal(formatTelegramMarkdown(null), '')
})

test('MarkdownV2 conversion covers headings, lists, quotes, links, and code fences', () => {
  assert.equal(
    formatTelegramMarkdown('# 标题\n- **一**\n- 二\n> 引用'),
    '*标题*\n• *一*\n• 二\n>引用',
  )
  assert.equal(formatTelegramMarkdown('# C#'), '*C\\#*')
  assert.equal(
    formatTelegramMarkdown('[**docs**](https://example.com/a_(b))'),
    '[*docs*](https://example.com/a_(b\\))',
  )
  assert.equal(
    formatTelegramMarkdown('see <https://example.com/a_b>'),
    'see [https://example\\.com/a\\_b](https://example.com/a_b)',
  )
  assert.equal(
    formatTelegramMarkdown('```js\nconst value = **x**; // `tick` and \\path\n```'),
    '```js\nconst value = **x**; // \\`tick\\` and \\\\path\n```',
  )
  assert.equal(
    formatTelegramMarkdown('```\nunclosed code\nstill literal'),
    '```\nunclosed code\nstill literal\n```',
  )
})

test('Bot API calls shape the polling and send payloads without exposing the token', async () => {
  const calls = []
  const token = '123456:secretTOKEN'
  const fetchImpl = async (url, init) => {
    calls.push({ url, payload: JSON.parse(init.body) })
    if (url.endsWith('/getMe')) {
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, result: { id: 1, is_bot: true, first_name: 'Desk', username: 'desk_bot' } }),
      }
    }
    if (url.endsWith('/getUpdates')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) }
    }
    if (url.endsWith('/answerCallbackQuery')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) }
    }
    if (url.endsWith('/setMyCommands')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 3, date: 1700000005 } }) }
  }
  const api = createTelegramApi(token, { fetchImpl })
  const me = await api.getMe()
  assert.equal(me.username, 'desk_bot')
  assert.deepEqual(await api.getUpdates({ offset: 9, timeout: 25 }), [])
  assert.deepEqual(await api.sendMessage('42', 'hi', undefined, {
    reply_markup: { inline_keyboard: [[{ text: 'Choose', callback_data: 'ws:one' }]] },
  }), { message_id: 3, date: 1700000005 })
  assert.equal(await api.answerCallbackQuery('callback-1'), true)
  assert.equal(await api.setMyCommands(quickCommands('zh'), { scope: TELEGRAM_PRIVATE_CHAT_SCOPE }), true)
  assert.equal(await api.setMyCommands(quickCommands('en'), {
    scope: TELEGRAM_PRIVATE_CHAT_SCOPE,
    languageCode: 'en',
  }), true)

  assert.deepEqual(calls[0].payload, {})
  assert.deepEqual(calls[1].payload, { timeout: 25, allowed_updates: ['message', 'callback_query'], offset: 9 })
  assert.deepEqual(calls[2].payload, {
    chat_id: '42',
    text: 'hi',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Choose', callback_data: 'ws:one' }]] },
  })
  assert.deepEqual(calls[3].payload, { callback_query_id: 'callback-1' })
  assert.deepEqual(calls[4].payload, {
    commands: quickCommands('zh'),
    scope: { type: 'all_private_chats' },
  })
  assert.deepEqual(calls[5].payload, {
    commands: quickCommands('en'),
    scope: { type: 'all_private_chats' },
    language_code: 'en',
  })
})

test('sendDocument uploads multipart form fields, filename, caption, and bytes', async () => {
  const calls = []
  const token = '123456:secretTOKEN'
  const api = createTelegramApi(token, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 8, date: 1700000009 } }) }
    },
  })
  const result = await api.sendDocument('42', {
    filename: '最终 报告 "\r\nX-Test: 1.docx',
    data: Buffer.from('file-bytes'),
  }, '交付说明\n第二行')
  assert.equal(result.message_id, 8)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/sendDocument$/)
  const contentType = calls[0].init.headers['content-type']
  assert.match(contentType, /^multipart\/form-data; boundary=----dsh-telegram-/)
  assert.ok(Buffer.isBuffer(calls[0].init.body))
  const boundary = contentType.slice(contentType.indexOf('boundary=') + 'boundary='.length)
  const body = calls[0].init.body.toString('utf8')
  assert.match(body, /name="chat_id"\r\n\r\n42\r\n/)
  assert.match(body, /name="caption"\r\n\r\n交付说明\n第二行\r\n/)
  assert.match(body, /name="document"; filename="最终 报告 _X-Test: 1\.docx"\r\n/)
  assert.match(body, /Content-Type: application\/octet-stream\r\n\r\nfile-bytes\r\n/)
  assert.ok(body.endsWith(`\r\n--${boundary}--\r\n`))
  assert.equal(body.includes('secretTOKEN'), false)
  assert.equal(body.includes('\r\nX-Test:'), false)
})

test('sendDocument reads a file path into one multipart body', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-send-path-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filePath = path.join(dir, '路径 文件.txt')
  await writeFile(filePath, 'path-file-bytes')
  const calls = []
  const api = createTelegramApi('token', {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 11, date: 1700000010 } }) }
    },
  })

  const result = await api.sendDocument('42', { filename: '路径 文件.txt', path: filePath }, '路径说明')
  assert.equal(result.message_id, 11)
  assert.ok(Buffer.isBuffer(calls[0].init.body))
  const body = calls[0].init.body.toString('utf8')
  assert.match(body, /name="caption"\r\n\r\n路径说明\r\n/)
  assert.match(body, /path-file-bytes/)
  assert.match(body, /name="document"; filename="路径 文件\.txt"/)
})

test('getFile and downloadFile retrieve file bytes through the Bot API', async () => {
  const token = '123456:secretTOKEN'
  const payload = Buffer.from([0, 1, 2, 255])
  const calls = []
  const api = createTelegramApi(token, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (url.endsWith('/getFile')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: {
              file_id: 'file-1',
              file_unique_id: 'unique-1',
              file_size: payload.length,
              file_path: 'documents/file 1.bin',
            },
          }),
        }
      }
      if (url.includes('/file/bot')) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: name => String(name).toLowerCase() === 'content-length' ? String(payload.length) : null,
          },
          arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        }
      }
      throw new Error('unexpected URL')
    },
  })
  const info = await api.getFile('file-1')
  assert.equal(info.file_path, 'documents/file 1.bin')
  assert.deepEqual(JSON.parse(calls[0].init.body), { file_id: 'file-1' })
  assert.deepEqual(await api.downloadFile(info.file_path), payload)
  assert.match(calls[1].url, /\/file\/bot123456:secretTOKEN\/documents\/file%201\.bin$/)
  assert.equal(calls[1].init.method, 'GET')
  assert.equal(calls[1].init.maxBytes, MAX_TELEGRAM_DOWNLOAD_BYTES)

  const tooLarge = createTelegramApi(token, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => String(MAX_TELEGRAM_DOWNLOAD_BYTES + 1) },
      arrayBuffer: async () => new ArrayBuffer(0),
    }),
  })
  await assert.rejects(() => tooLarge.downloadFile('big.bin'), error =>
    error instanceof TelegramApiError && /20 MB/.test(error.message))

  const denied = createTelegramApi(token, {
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ ok: false, error_code: 404, description: `Not Found ${token}` }),
    }),
  })
  await assert.rejects(() => denied.downloadFile('missing.bin'), error =>
    error instanceof TelegramApiError && !error.message.includes(token))
})

test('downloadFile maps a proxy response cap error to the 20 MB message', async () => {
  const api = createTelegramApi('token', {
    fetchImpl: async () => {
      const error = new Error('response too large')
      error.code = 'response_too_large'
      throw error
    },
  })
  await assert.rejects(() => api.downloadFile('big.bin'), error =>
    error instanceof TelegramApiError && /20 MB/.test(error.message))
})

test('Telegram errors are safe, actionable, and never quote the token', async () => {
  const token = '123456:secretTOKEN'
  const unauthorized = createTelegramApi(token, {
    fetchImpl: async () => ({
      ok: false, status: 401,
      json: async () => ({ ok: false, error_code: 401, description: `Unauthorized ${token}` }),
    }),
  })
  await assert.rejects(() => unauthorized.getMe(), error => {
    assert.ok(error instanceof TelegramApiError)
    assert.equal(error.fatal, true)
    assert.match(error.message, /Token/)
    assert.equal(error.message.includes(token), false)
    return true
  })

  const conflict = createTelegramApi(token, {
    fetchImpl: async () => ({
      ok: false, status: 409,
      json: async () => ({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' }),
    }),
  })
  await assert.rejects(() => conflict.getUpdates({ timeout: 5 }), error => {
    assert.equal(error.code, 409)
    assert.match(error.message, /冲突/)
    assert.equal(error.message.includes(token), false)
    return true
  })

  const offline = createTelegramApi(token, {
    fetchImpl: async () => { throw new TypeError('fetch failed') },
  })
  await assert.rejects(() => offline.getMe(), error => {
    assert.equal(error.network, true)
    assert.match(error.message, /无法连接/)
    assert.equal(error.message.includes(token), false)
    return true
  })
})

test('write calls distinguish explicit refusals from uncertain Telegram delivery', async () => {
  const token = '123456:secretTOKEN'
  const result = { message_id: 91, date: 1700000000 }
  const apiWith = fetchImpl => createTelegramApi(token, { fetchImpl })
  const response = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  const rejection = (status, data) => apiWith(async () => response(status, data))
  const document = { filename: 'report.txt', data: Buffer.from('report') }
  const refusal = apiWith(async () => response(400, { ok: false, error_code: 400, description: 'Bad Request: test refusal' }))
  await assert.rejects(refusal.sendMessage('42', 'text'), error => error.deliveryOutcome === 'not_sent')
  await assert.rejects(refusal.sendDocument('42', document), error => error.deliveryOutcome === 'not_sent')
  const writeApi = rejection(429, { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } })
  await assert.rejects(writeApi.sendDocument('42', document), error => {
    assert.equal(error.deliveryOutcome, 'not_sent')
    assert.equal(error.retryAfterMs, null)
    return true
  })

  for (const method of ['sendMessage', 'sendDocument']) {
    let count = 0
    const send = method === 'sendMessage' ? (api, signal) => api.sendMessage('42', 'text', signal)
      : (api, signal) => api.sendDocument('42', document, '', signal)
    const transport = apiWith(async () => { count += 1; throw new TypeError('connection reset') })
    await assert.rejects(send(transport), error => error instanceof TelegramApiError
      && error.network && error.deliveryOutcome === 'unknown' && error.message.includes('429') === false)
    assert.equal(count, 1)
    const malformed = rejection(200, { ok: true, result: { date: 1700000000 } })
    await assert.rejects(send(malformed), error => error instanceof TelegramApiError && error.deliveryOutcome === 'unknown')
    const gateway = rejection(502, { ok: false, error_code: 502, description: 'Bad Gateway' })
    await assert.rejects(send(gateway), error => error.deliveryOutcome === 'unknown' && error.retryAfterMs === null)
    if (method === 'sendMessage') {
      const badText = apiWith(async () => response(200, { ok: true, result: { message_id: 'integer required' } }))
      await assert.rejects(badText.sendMessage('42', 'text'),
        error => error.deliveryOutcome === 'unknown' && error.message.includes('回执'))
    }
    await assert.rejects(send(apiWith(async (url, init) => {
      assert.equal(init.redirect, 'error')
      throw new TypeError('redirect refused by fetch')
    })), error => error.deliveryOutcome === 'unknown')
    const redirectResponse = response(200, { ok: true, result: { ...result } })
    redirectResponse.redirected = true
    await assert.rejects(send(apiWith(async () => redirectResponse)),
      error => error.deliveryOutcome === 'unknown')
    await assert.rejects(apiWith(async () => response(200, { ok: false, error_code: 0 })).sendDocument('42', document),
      error => error.deliveryOutcome === 'unknown')
    const aborted = new AbortController()
    aborted.abort()
    let requests = 0
    await assert.rejects(send(apiWith(async () => { requests += 1; return response(200, { ok: true, result }) }), aborted.signal),
      error => error instanceof TelegramAbortError)
    assert.equal(requests, 0)
  }
  assert.equal((await apiWith(async () => response(200, { ok: true, result })).sendMessage('42', 'text')).message_id, 91)
})

test('a file-path document preserves known bytes and rejects changed length without sending', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-doc-bytes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'stream.txt')
  const bytes = 'exact file bytes\n'
  await writeFile(file, bytes)
  const seen = []
  const api = createTelegramApi('123456:secretTOKEN', { fetchImpl: async (url, init) => {
    seen.push(init.body)
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 10, date: 1700000000 } }) }
  } })
  await api.sendDocument('42', { filename: 'stream.txt', path: file })
  assert.equal(seen.length, 1)
  assert.ok(seen[0].includes(Buffer.from(bytes)))
  await writeFile(file, `${bytes}extra`)
  await assert.rejects(api.sendDocument('42', { filename: 'stream.txt', path: file, size: Buffer.byteLength(bytes) }),
    error => error.message.includes('发生变化'))
  await assert.rejects(api.sendDocument('42', { filename: 'report.txt', data: Buffer.from('bytes'), size: 4 }),
    error => error.message.includes('发生变化'))
  assert.equal(seen.length, 1)
})
