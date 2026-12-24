import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TELEGRAM_PRIVATE_CHAT_SCOPE,
  TelegramApiError,
  createTelegramApi,
  extractAssistantText,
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
