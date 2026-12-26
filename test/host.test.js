import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'
import { quickCommands } from '../core.js'

const RECORD_KEY = 'dsh-telegram-bot/bot'
const TOKEN = '123456:test-token'

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, message = 'condition was not reached', timeout = 3000) {
  const deadline = Date.now() + timeout
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await wait(10)
  }
  if (lastError) throw new Error(`${message}: ${lastError.message}`)
  throw new Error(message)
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

function createTelegramFetch() {
  const state = {
    calls: [],
    queues: new Map(),
    waiters: new Set(),
    files: new Map(),
    nextMessageId: 500,
    rejectCommands: false,
    rejectMarkdown: false,
    documentGate: null,
    rejectDocuments: false,
    documentReceipt: true,
    contentChecks: [],
  }

  async function fetchImpl(url, init = {}) {
    const fileDownload = /^https:\/\/api\.telegram\.org\/file\/bot([^/]+)\/(.+)$/.exec(url)
    if (fileDownload) {
      const token = fileDownload[1]
      const filePath = fileDownload[2].split('/').map(decodeURIComponent).join('/')
      state.calls.push({ token, method: 'downloadFile', path: filePath, url })
      const file = [...state.files.values()].find(entry => entry.file_path === filePath)
      if (!file) {
        return {
          ok: false, status: 404,
          json: async () => ({ ok: false, error_code: 404, description: 'Not Found' }),
        }
      }
      const data = Buffer.from(file.data)
      return {
        ok: true,
        status: 200,
        headers: { get: name => String(name).toLowerCase() === 'content-length' ? String(data.length) : null },
        arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      }
    }
    const found = /\/bot([^/]+)\/(getMe|getUpdates|getFile|sendMessage|sendDocument|answerCallbackQuery|setMyCommands)$/.exec(url)
    assert.ok(found, `unexpected Telegram URL: ${url}`)
    const [, token, method] = found
    const multipart = Buffer.isBuffer(init.body)
    const payload = multipart ? null : JSON.parse(init.body || '{}')
    const call = {
      token,
      method,
      payload,
      signal: init.signal,
      headers: init.headers,
      body: multipart ? init.body : null,
    }
    state.calls.push(call)

    if (method === 'getMe') {
      if (token === 'bad-token') {
        return jsonResponse(401, { ok: false, error_code: 401, description: 'Unauthorized' })
      }
      return jsonResponse(200, {
        ok: true,
        result: {
          id: token === 'new-token' ? 2 : 1,
          is_bot: true,
          first_name: token === 'new-token' ? 'New Bot' : 'Test Bot',
          username: token === 'new-token' ? 'new_bot' : 'test_bot',
        },
      })
    }

    if (method === 'getUpdates') {
      const queue = state.queues.get(token)
      if (queue?.length) return jsonResponse(200, { ok: true, result: queue.shift() })
      return await new Promise((resolve, reject) => {
        const waiter = {
          token,
          settle(updates) {
            state.waiters.delete(waiter)
            resolve(jsonResponse(200, { ok: true, result: updates }))
          },
        }
        state.waiters.add(waiter)
        const abort = () => {
          state.waiters.delete(waiter)
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (init.signal?.aborted) abort()
        else init.signal?.addEventListener('abort', abort, { once: true })
      })
    }

    if (method === 'getFile') {
      const file = state.files.get(payload.file_id)
      if (!file) {
        return jsonResponse(400, { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' })
      }
      return jsonResponse(200, {
        ok: true,
        result: {
          file_id: payload.file_id,
          file_unique_id: 'unique-file',
          file_size: file.data.length,
          file_path: file.file_path,
        },
      })
    }

    if (method === 'sendMessage') {
      if (payload.parse_mode && state.rejectMarkdown) {
        state.rejectMarkdown = false
        return jsonResponse(400, {
          ok: false,
          error_code: 400,
          description: "Bad Request: can't parse entities: test failure",
        })
      }
      return jsonResponse(200, {
        ok: true,
        result: { message_id: state.nextMessageId++, date: Math.floor(Date.now() / 1000) },
      })
    }
    if (method === 'sendDocument') {
      if (state.rejectDocuments) {
        return jsonResponse(400, { ok: false, error_code: 400, description: 'Bad Request: test document rejection' })
      }
      if (state.documentGate) await state.documentGate
      const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(init.headers['content-type'])?.[1]
      const headers = init.body.indexOf(Buffer.from('name="document"'))
      const media = init.body.indexOf(Buffer.from('\r\n\r\n'), headers) + 4
      const end = init.body.indexOf(Buffer.from(`\r\n--${boundary}--`), media)
      const filename = /filename="([^"]*)"/.exec(init.body.subarray(headers, media).toString('utf8'))?.[1]
      state.contentChecks.push({
        filename: filename?.replaceAll('_', ' '),
        bytes: init.body.subarray(media, end).toString('utf8'),
        chat: init.body.includes(Buffer.from('name="chat_id"\r\n\r\n42\r\n')),
        signal: init.signal,
      })
      if (!state.documentReceipt) {
        return jsonResponse(200, { ok: true, result: { date: 1700000000, document: { file_name: filename } } })
      }
      return jsonResponse(200, {
        ok: true,
        result: {
          message_id: state.nextMessageId++,
          date: Math.floor(Date.now() / 1000),
          document: { file_name: 'test-file' },
        },
      })
    }
    if (method === 'answerCallbackQuery') return jsonResponse(200, { ok: true, result: true })
    if (method === 'setMyCommands') {
      if (state.rejectCommands) {
        return jsonResponse(500, { ok: false, error_code: 500, description: 'Temporary menu registration failure' })
      }
      return jsonResponse(200, { ok: true, result: true })
    }
    throw new Error(`unsupported Telegram method: ${method}`)
  }

  state.deliver = (updates, token) => {
    let delivered = false
    for (const waiter of [...state.waiters]) {
      if (token !== undefined && waiter.token !== token) continue
      waiter.settle(updates)
      delivered = true
    }
    return delivered
  }
  return { state, fetchImpl }
}

function createHostHarness(records = {}, dsh = {}) {
  const routes = new Map()
  const cleanups = []
  const listeners = new Map()
  const credentialRecords = new Map(Object.entries(records))
  const logs = []

  const emit = (event, ...args) => {
    for (const listener of [...(listeners.get(event) || [])]) listener(...args)
  }

  const ctx = {
    agents: dsh.agents ?? { get: () => undefined },
    workspaceRegistry: dsh.workspaceRegistry ?? {
      archivedSessionIds: [],
      environments: { mainDirectory: () => undefined },
      list: () => [],
      get: () => undefined,
    },
    sessionController: dsh.sessionController ?? {
      list: async () => ({ items: [] }),
      events: async () => ({ records: [], hasMore: false, cursor: 0 }),
    },
    fileUploads: dsh.fileUploads ?? {
      uploadStream: async request => {
        let bytes = 0
        for await (const chunk of request.data) bytes += chunk.length
        return {
          receiptId: 'receipt-default',
          file: { name: request?.name ?? 'file', bytes },
        }
      },
    },
    logger: {
      info: message => logs.push(['info', message]),
      warn: message => logs.push(['warn', message]),
      error: message => logs.push(['error', message]),
    },
    effect(fn) {
      const dispose = fn()
      cleanups.push(dispose)
      return dispose
    },
    on(event, listener) {
      const list = listeners.get(event) || []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const list = listeners.get(event) || []
        const index = list.indexOf(listener)
        if (index >= 0) list.splice(index, 1)
      }
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
    credentials: {
      async readRecord(key) {
        return credentialRecords.get(key)
      },
      async modifyRecord(key, mutate) {
        const next = await mutate(credentialRecords.get(key))
        if (next === undefined) return credentialRecords.get(key)
        credentialRecords.set(key, next)
        emit('credentials/record-updated', key)
        return next
      },
      async deleteRecord(key) {
        if (credentialRecords.has(key)) {
          credentialRecords.delete(key)
          emit('credentials/record-updated', key)
        }
      },
    },
  }

  return {
    ctx,
    routes,
    credentialRecords,
    logs,
    dispose() {
      for (const cleanup of cleanups.reverse()) {
        if (typeof cleanup === 'function') cleanup()
      }
      cleanups.length = 0
    },
  }
}

function makeResponse() {
  return {
    headersSent: false,
    statusCode: null,
    headers: {},
    body: '',
    ended: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
      this.headersSent = true
    },
    end(payload = '') {
      this.body = payload
      this.ended = true
    },
  }
}

async function callRoute(routes, suffix, {
  method = 'POST',
  body,
  peer = { principal: { kind: 'owner' } },
  headers = {},
} = {}) {
  const route = routes.get(`/plugins/dsh-telegram-bot${suffix}`)
  assert.ok(route, `missing route ${suffix}`)
  const requestHeaders = {
    ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    ...headers,
  }
  const req = body === undefined
    ? { method, headers: requestHeaders }
    : Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: requestHeaders })
  const res = makeResponse()
  await route.handler(req, res, peer)
  assert.equal(res.ended, true)
  return { status: res.statusCode, headers: res.headers, data: JSON.parse(res.body || '{}') }
}

async function readState(routes) {
  return (await callRoute(routes, '/state', { method: 'GET' })).data
}

test('host routes require an authenticated owner and show a safe unconfigured state', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-unconfigured-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const harness = createHostHarness()
  t.after(async () => {
    harness.dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], defaultChatId: '42', pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(async () => {
    const state = await readState(harness.routes)
    return state.ready && state.status === 'not_configured'
  }, 'plugin did not reach not_configured')

  const state = await readState(harness.routes)
  assert.equal(state.tokenConfigured, false)
  assert.deepEqual(state.allowedUserIds, ['42'])
  assert.equal(state.defaultChatId, '42')
  assert.equal('token' in state, false)
  assert.equal(JSON.stringify(state).includes(TOKEN), false)

  const intruder = await callRoute(harness.routes, '/state', {
    method: 'GET', peer: { principal: { kind: 'guest' } },
  })
  assert.equal(intruder.status, 403)
  assert.equal(intruder.data.code, 'forbidden')

  const noPeer = await callRoute(harness.routes, '/state', { method: 'GET', peer: null })
  assert.equal(noPeer.status, 403)

  const wrongMethod = await callRoute(harness.routes, '/state', { method: 'POST', body: {} })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'GET')
})

test('host write routes require JSON and reject foreign or malformed origins', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-route-guard-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const harness = createHostHarness()
  t.after(async () => {
    harness.dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(async () => (await readState(harness.routes)).ready, 'host did not become ready')

  const missingType = await callRoute(harness.routes, '/refresh', {
    body: {}, headers: { 'content-type': undefined },
  })
  assert.equal(missingType.status, 415)
  assert.equal(missingType.data.code, 'unsupported_media_type')

  const formType = await callRoute(harness.routes, '/refresh', {
    body: {}, headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })
  assert.equal(formType.status, 415)

  const unverifiableOrigin = await callRoute(harness.routes, '/refresh', {
    body: {}, headers: { origin: 'https://dsh.test:8443' },
  })
  assert.equal(unverifiableOrigin.status, 403)
  assert.equal(unverifiableOrigin.data.code, 'origin_forbidden')

  harness.ctx.webServer.getOrigin = () => 'https://dsh.test:8443'
  const badOrigins = [
    'https://attacker.test',
    'https://dsh.test:8444',
    'http://dsh.test:8443',
    'null',
    'not an origin',
    'https://dsh.test:8443/path',
  ]
  for (const origin of badOrigins) {
    const response = await callRoute(harness.routes, '/refresh', {
      body: {}, headers: { origin },
    })
    assert.equal(response.status, 403, `origin should be rejected: ${origin}`)
    assert.equal(response.data.code, 'origin_forbidden')
  }

  const sameOrigin = await callRoute(harness.routes, '/refresh', {
    body: {},
    headers: { origin: 'https://dsh.test:8443', 'content-type': 'application/json; charset=utf-8' },
  })
  assert.equal(sameOrigin.status, 409)
  assert.equal(sameOrigin.data.code, 'not_connected')

  const noOrigin = await callRoute(harness.routes, '/refresh', {
    body: {}, headers: { origin: undefined },
  })
  assert.equal(noOrigin.status, 409)
})

test('host filters updates, persists local history, sends replies, and keeps the token private', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-host-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  telegram.state.queues.set(TOKEN, [[
    {
      update_id: 10,
      message: {
        message_id: 1, date: 1700000000,
        from: { id: 42, is_bot: false, first_name: 'Owner', username: 'owner' },
        chat: { id: 42, type: 'private' }, text: 'hello from Telegram',
      },
    },
    {
      update_id: 11,
      message: {
        message_id: 2, date: 1700000001,
        from: { id: 99, is_bot: false, first_name: 'Intruder' },
        chat: { id: 99, type: 'private' }, text: 'should not be stored',
      },
    },
    {
      update_id: 12,
      message: {
        message_id: 3, date: 1700000002,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: -100123, type: 'supergroup' }, text: 'group message must be ignored',
      },
    },
    {
      update_id: 13,
      message: {
        message_id: 4, date: 1700000003,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: 42, type: 'private' }, photo: [{}], caption: 'photo caption',
      },
    },
    {
      update_id: 14,
      message: {
        message_id: 5, date: 1700000004,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: 42, type: 'private' }, sticker: {},
      },
    },
  ]])
  globalThis.fetch = telegram.fetchImpl
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } })
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(30)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(async () => {
    const state = await readState(harness.routes)
    return state.status === 'connected' && state.stats.received === 3 && state.stats.sent === 3
  }, 'host did not process the incoming update batch')

  let state = await readState(harness.routes)
  assert.equal(state.tokenConfigured, true)
  assert.equal(state.bot.username, 'test_bot')
  assert.equal(state.stats.received, 3)
  assert.equal(state.stats.ignored, 2)
  assert.equal(state.messages.length, 6)
  assert.equal(state.messages[0].text, 'hello from Telegram')
  assert.equal(state.messages[1].text, 'photo caption')
  assert.equal(state.messages[2].kind, 'unsupported')
  const guidance = state.messages.slice(3)
  assert.equal(guidance.every(message => message.direction === 'out'), true)
  assert.equal(guidance.filter(message => /还没有选择工作区/.test(message.text)).length, 2)
  assert.equal(guidance.filter(message => /目前只支持文本和文件消息/.test(message.text)).length, 1)
  assert.equal(JSON.stringify(state).includes('should not be stored'), false)
  assert.equal(JSON.stringify(state).includes('group message must be ignored'), false)
  assert.equal(JSON.stringify(state).includes(TOKEN), false)

  await waitFor(() => telegram.state.calls.filter(call => call.method === 'getUpdates').length >= 2,
    'second getUpdates call was not made')
  const updateCalls = telegram.state.calls.filter(call => call.method === 'getUpdates')
  assert.equal(updateCalls[0].payload.offset, undefined)
  assert.equal(updateCalls[1].payload.offset, 15)
  assert.equal(updateCalls[0].payload.timeout, 5)
  assert.deepEqual(updateCalls[0].payload.allowed_updates, ['message', 'callback_query'])

  const statePath = path.join(home, 'telegram-bot', 'state.json')
  await waitFor(async () => {
    const raw = await readFile(statePath, 'utf8').catch(() => '')
    return raw.includes('hello from Telegram')
  }, 'persisted history was not written')
  const persisted = await readFile(statePath, 'utf8')
  assert.equal(persisted.includes(TOKEN), false)
  assert.equal(persisted.includes('should not be stored'), false)

  const sent = await callRoute(harness.routes, '/send', { body: { text: '  reply from DSH  ' } })
  assert.equal(sent.status, 200)
  assert.equal(sent.data.ok, true)
  assert.equal(sent.data.state.stats.sent, 4)
  assert.equal(sent.data.state.messages.at(-1).direction, 'out')
  assert.equal(sent.data.state.messages.at(-1).text, 'reply from DSH')
  const sendCall = telegram.state.calls.find(call => call.method === 'sendMessage' && call.payload.text === 'reply from DSH')
  assert.deepEqual(sendCall.payload, {
    chat_id: '42', text: 'reply from DSH', link_preview_options: { is_disabled: true }, parse_mode: 'MarkdownV2',
  })
  assert.equal(JSON.stringify(sent.data).includes(TOKEN), false)

  const empty = await callRoute(harness.routes, '/send', { body: { text: '   ' } })
  assert.equal(empty.status, 400)
  assert.equal(empty.data.code, 'message_empty')
  const tooLong = await callRoute(harness.routes, '/send', { body: { text: 'x'.repeat(4097) } })
  assert.equal(tooLong.status, 400)
  assert.equal(tooLong.data.code, 'message_too_long')
  assert.equal(telegram.state.calls.filter(call => call.method === 'sendMessage').length, 4)
})

test('host renders outbound MarkdownV2, keeps source history, and falls back to plain text', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-markdown-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  globalThis.fetch = telegram.fetchImpl
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } })
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(30)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(async () => {
    const state = await readState(harness.routes)
    return state.ready && state.status === 'connected'
  }, 'plugin did not reach connected for Markdown test')

  const source = '**bold** and [docs](https://example.com/a_(b))'
  const sent = await callRoute(harness.routes, '/send', { body: { text: source } })
  assert.equal(sent.status, 200)
  assert.equal(sent.data.state.messages.at(-1).text, source)
  const rich = telegram.state.calls.find(call => call.method === 'sendMessage' && call.payload.text.includes('*bold*'))
  assert.equal(rich.payload.parse_mode, 'MarkdownV2')
  assert.equal(rich.payload.text, '*bold* and [docs](https://example.com/a_(b\\))')

  const fallbackSource = '**fallback** and `code`'
  telegram.state.rejectMarkdown = true
  const fallback = await callRoute(harness.routes, '/send', { body: { text: fallbackSource } })
  assert.equal(fallback.status, 200)
  assert.equal(fallback.data.state.messages.at(-1).text, fallbackSource)
  assert.equal(fallback.data.state.stats.sent, 2)
  const sends = telegram.state.calls.filter(call => call.method === 'sendMessage')
  assert.ok(sends.some(call => call.payload.parse_mode === 'MarkdownV2' && call.payload.text.includes('*fallback*')))
  assert.ok(sends.some(call => call.payload.text === fallbackSource && call.payload.parse_mode === undefined))
  assert.ok(harness.logs.some(([level, message]) => level === 'warn' && message.includes('Markdown')))
  assert.equal(JSON.stringify(fallback.data).includes(TOKEN), false)
})

test('saving a token validates first, stores it through credentials, and disconnected polling changes token', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-token-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  globalThis.fetch = telegram.fetchImpl
  const harness = createHostHarness()
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(30)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(async () => (await readState(harness.routes)).ready)

  const invalid = await callRoute(harness.routes, '/token', { body: { token: 'bad-token' } })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.data.code, 'telegram_token_invalid')
  assert.equal(harness.credentialRecords.has(RECORD_KEY), false)

  const saved = await callRoute(harness.routes, '/token', { body: { token: TOKEN } })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.ok, true)
  assert.equal(saved.data.state.status, 'connected')
  assert.equal(saved.data.state.bot.username, 'test_bot')
  assert.equal(harness.credentialRecords.get(RECORD_KEY).key, TOKEN)
  assert.equal(JSON.stringify(saved.data).includes(TOKEN), false)
  assert.equal(harness.logs.some(([, message]) => message.includes(TOKEN)), false)

  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN),
    'long poll for saved token did not start')
  const savedCommandCalls = telegram.state.calls.filter(call =>
    call.token === TOKEN && call.method === 'setMyCommands')
  assert.equal(savedCommandCalls.length, 2)
  assert.deepEqual(savedCommandCalls[0].payload, {
    commands: quickCommands('zh'),
    scope: { type: 'all_private_chats' },
  })
  assert.deepEqual(savedCommandCalls[1].payload, {
    commands: quickCommands('en'),
    scope: { type: 'all_private_chats' },
    language_code: 'en',
  })
  const refreshed = await callRoute(harness.routes, '/refresh', { body: {} })
  assert.equal(refreshed.status, 200)
  assert.equal(refreshed.data.state.status, 'connected')

  const replaced = await callRoute(harness.routes, '/token', { body: { token: 'new-token' } })
  assert.equal(replaced.status, 200)
  assert.equal(replaced.data.state.bot.username, 'new_bot')
  assert.equal(harness.credentialRecords.get(RECORD_KEY).key, 'new-token')
  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === 'new-token'),
    'long poll for replacement token did not start')
  assert.equal(telegram.state.calls.filter(call =>
    call.token === 'new-token' && call.method === 'setMyCommands').length, 2)

  const disconnected = await callRoute(harness.routes, '/disconnect', { body: {} })
  assert.equal(disconnected.status, 200)
  assert.equal(disconnected.data.state.status, 'not_configured')
  assert.equal(disconnected.data.state.tokenConfigured, false)
  assert.equal(harness.credentialRecords.has(RECORD_KEY), false)
  assert.equal([...telegram.state.waiters].some(waiter => waiter.token === 'new-token'), false)
  assert.equal(harness.routes.size, 5)
})

test('polling dispatches workspace buttons, binds a session, and relays a host prompt reply', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-bridge-host-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  globalThis.fetch = telegram.fetchImpl

  const workspace = {
    id: 'ws-a',
    title: 'Alpha',
    defaultEnvironmentId: 'env-a',
    sessionIds: ['s-a'],
  }
  const summary = {
    sessionId: 's-a',
    updatedAt: 100,
    running: false,
    blank: false,
    projections: { values: { title: 'Existing task' } },
  }
  const deliveredFile = path.join(home, '交付文件.txt')
  await writeFile(deliveredFile, 'delivered file contents')
  const dshState = { prompts: [], seq: 10 }
  const dshServices = {
    agents: { get: () => undefined },
    workspaceRegistry: {
      archivedSessionIds: [],
      environments: { mainDirectory: () => 'E:\\alpha' },
      list: () => [workspace],
      get: id => id === workspace.id ? workspace : undefined,
    },
    sessionController: {
      list: async () => ({ items: [summary] }),
      create: async () => ({ sessionId: 's-new' }),
      rename: async request => ({ title: request.title, seq: 1 }),
      resolveAgent: async () => ({ agent: { session: { seq: dshState.seq } } }),
      prompt: async request => {
        dshState.prompts.push(request)
        return { accepted: true }
      },
      events: async request => {
        dshState.eventRequests ??= []
        dshState.eventRequests.push(request)
        return {
          records: [
            {
              type: 'event',
              event: {
                type: 'user/message',
                seq: 1,
                time: 1000,
                data: {
                  source: { kind: 'user' },
                  content: [{ type: 'text', text: '之前的请求' }],
                },
              },
            },
            {
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: 2,
                time: 2000,
                data: { message: { content: [{ type: 'text', text: '之前的回答' }] } },
              },
            },
            {
              type: 'event',
              event: {
                type: 'deliverables/presented',
                seq: 13,
                time: 3000,
                data: {
                  turn: 1,
                  files: [{ path: deliveredFile, description: '交付文件说明' }],
                },
              },
            },
          ],
          hasMore: false,
          cursor: dshState.seq,
        }
      },
      wait: async () => {
        dshState.seq += 2
        return {
          reason: 'idle',
          state: { cursor: dshState.seq },
          output: {
            records: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: dshState.seq,
                data: { message: { content: [{ type: 'text', text: 'Host bridge reply' }] } },
              },
            }],
          },
        }
      },
      state: async () => ({ running: false, cursor: dshState.seq }),
    },
  }
  telegram.state.queues.set(TOKEN, [[{
    update_id: 50,
    message: {
      message_id: 10, date: 1700000100,
      from: { id: 42, is_bot: false, first_name: 'Owner' },
      chat: { id: 42, type: 'private' }, text: '/workspaces',
    },
  }]])

  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } }, dshServices)
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(50)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('选择工作区')), 'workspace list was not sent')
  let listCall = [...telegram.state.calls].reverse().find(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('选择工作区'))
  const workspaceCallback = listCall.payload.reply_markup.inline_keyboard[0][0].callback_data
  assert.match(workspaceCallback, /^v2:[0-9a-f-]{36}:0$/)

  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN))
  assert.equal(telegram.state.deliver([{
    update_id: 51,
    callback_query: {
      id: 'callback-workspace',
      from: { id: 42, is_bot: false, first_name: 'Owner' },
      message: { message_id: 20, chat: { id: 42, type: 'private' } },
      data: workspaceCallback,
    },
  }], TOKEN), true)

  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('工作区「Alpha」的对话')), 'session list was not sent')
  assert.equal(telegram.state.calls.some(call => call.method === 'answerCallbackQuery'
    && call.payload.callback_query_id === 'callback-workspace'), true)
  listCall = [...telegram.state.calls].reverse().find(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('工作区「Alpha」的对话'))
  const sessionCallback = listCall.payload.reply_markup.inline_keyboard[0][0].callback_data
  assert.match(sessionCallback, /^v2:[0-9a-f-]{36}:0$/)

  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN))
  assert.equal(telegram.state.deliver([{
    update_id: 52,
    callback_query: {
      id: 'callback-session',
      from: { id: 42, is_bot: false, first_name: 'Owner' },
      message: { message_id: 21, chat: { id: 42, type: 'private' } },
      data: sessionCallback,
    },
  }], TOKEN), true)

  await waitFor(async () => (await readState(harness.routes)).bridge?.session?.id === 's-a',
    'selected session was not visible in plugin state')
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('已选择 DSH 对话')), 'selection confirmation missing')
  const confirmation = [...telegram.state.calls].reverse().find(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('已选择 DSH 对话'))
  assert.match(confirmation.payload.text, /【最近对话】/)
  assert.match(confirmation.payload.text, /你 · [^\n]+\n之前的请求/)
  assert.match(confirmation.payload.text, /助手 · [^\n]+\n之前的回答/)
  const selectedState = await readState(harness.routes)
  assert.deepEqual(selectedState.bridge.recent.messages.map(({ role, text }) => ({ role, text })), [
    { role: 'user', text: '之前的请求' },
    { role: 'assistant', text: '之前的回答' },
  ])
  assert.equal(dshState.eventRequests.at(-1).address.sessionId, 's-a')
  assert.equal(telegram.state.calls.some(call => call.method === 'answerCallbackQuery'
    && call.payload.callback_query_id === 'callback-session'), true)

  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN))
  assert.equal(telegram.state.deliver([{
    update_id: 53,
    message: {
      message_id: 11, date: 1700000200,
      from: { id: 42, is_bot: false, first_name: 'Owner' },
      chat: { id: 42, type: 'private' }, text: 'continue host task',
    },
  }], TOKEN), true)

  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text === 'Host bridge reply'), 'assistant reply was not sent')
  assert.equal(telegram.state.calls.filter(call =>
    call.token === TOKEN && call.method === 'setMyCommands').length, 2)
  assert.equal(dshState.prompts.length, 1)
  assert.equal(dshState.prompts[0].sessionId, 's-a')
  assert.deepEqual(dshState.prompts[0].content, [{ type: 'text', text: 'continue host task' }])
  telegram.state.documentReceipt = false
  const attemptsBefore = telegram.state.calls.filter(call => call.method === 'sendDocument').length
  await waitFor(() => telegram.state.calls.some(call =>
    call.token === TOKEN && call.method === 'sendDocument'), 'presented file was not uploaded to Telegram')
  const documentCall = telegram.state.calls.find(call =>
    call.token === TOKEN && call.method === 'sendDocument')
  assert.match(documentCall.headers['content-type'], /^multipart\/form-data; boundary=----dsh-telegram-/)
  const multipart = documentCall.body.toString('utf8')
  assert.match(multipart, /name="chat_id"\r\n\r\n42\r\n/)
  assert.match(multipart, /name="caption"\r\n\r\n交付文件说明\r\n/)
  assert.match(multipart, /name="document"; filename="交付文件\.txt"\r\n/)
  assert.match(multipart, /delivered file contents/)
  await waitFor(() => telegram.state.calls.some(call => call.method === 'sendMessage'
    && call.payload.text?.includes('文件发送结果未确认')))
  await wait(50)
  assert.equal(telegram.state.calls.filter(call => call.method === 'sendDocument').length, attemptsBefore + 1)
  const state = await readState(harness.routes)
  assert.equal(state.messages.some(message => message.direction === 'out' && message.text.includes('📎 交付文件.txt')), false)
  assert.equal(state.bridge.active, false)
  await waitFor(async () => {
    const raw = await readFile(path.join(home, 'telegram-bot', 'state.json'), 'utf8').catch(() => '')
    return raw.includes('"s-a"')
  }, 'bridge selection was not persisted')
  const persisted = JSON.parse(await readFile(path.join(home, 'telegram-bot', 'state.json'), 'utf8'))
  assert.equal(persisted.bridge.bindings['42'], 's-a')
  assert.equal(JSON.stringify(persisted).includes(TOKEN), false)
})

test('quick command sync failure is logged without the token and polling still starts', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-command-failure-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  telegram.state.rejectCommands = true
  globalThis.fetch = telegram.fetchImpl
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } })
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(40)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN),
    'polling did not start after quick command sync failed')
  const state = await readState(harness.routes)
  assert.equal(state.ready, true)
  assert.equal(state.status, 'connected')
  assert.equal(state.tokenConfigured, true)
  assert.equal(telegram.state.calls.filter(call => call.method === 'setMyCommands').length, 2)
  assert.ok(harness.logs.some(([level, message]) => level === 'warn' && message.includes('快捷指令同步失败')))
  assert.equal(harness.logs.some(([, message]) => String(message).includes(TOKEN)), false)
})

test('incoming Telegram document is downloaded, staged, and attached to the DSH prompt', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-inbound-file-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  const fileData = Buffer.from('inbound file bytes', 'utf8')
  telegram.state.files.set('tg-doc-1', { file_path: 'documents/报告.txt', data: fileData })
  telegram.state.queues.set(TOKEN, [
    [{
      update_id: 70,
      message: {
        message_id: 10, date: 1700000100,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: 42, type: 'private' }, text: '/workspace 1',
      },
    }],
    [{
      update_id: 71,
      message: {
        message_id: 11, date: 1700000101,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: 42, type: 'private' }, text: '/use 1',
      },
    }],
    [{
      update_id: 72,
      message: {
        message_id: 12, date: 1700000102,
        from: { id: 42, is_bot: false, first_name: 'Owner' },
        chat: { id: 42, type: 'private' },
        caption: '请分析这个文件',
        document: {
          file_id: 'tg-doc-1',
          file_unique_id: 'unique-1',
          file_name: '报告.txt',
          mime_type: 'text/plain',
          file_size: fileData.length,
        },
      },
    }],
  ])
  globalThis.fetch = telegram.fetchImpl

  const workspace = {
    id: 'ws-a',
    title: 'Alpha',
    defaultEnvironmentId: 'env-a',
    sessionIds: ['s-a'],
  }
  const summary = {
    sessionId: 's-a',
    updatedAt: 100,
    running: false,
    blank: false,
    projections: { values: { title: 'File task' } },
  }
  const dshState = { prompts: [], uploads: [], seq: 10 }
  const dshServices = {
    agents: { get: () => undefined },
    workspaceRegistry: {
      archivedSessionIds: [],
      environments: { mainDirectory: () => 'E:\\alpha' },
      list: () => [workspace],
      get: id => id === workspace.id ? workspace : undefined,
    },
    sessionController: {
      list: async () => ({ items: [summary] }),
      create: async () => ({ sessionId: 's-new' }),
      rename: async request => ({ title: request.title, seq: 1 }),
      resolveAgent: async () => ({ agent: { session: { seq: dshState.seq } } }),
      prompt: async request => {
        dshState.prompts.push(request)
        return { accepted: true }
      },
      events: async () => ({ records: [], hasMore: false, cursor: dshState.seq }),
      wait: async () => {
        dshState.seq += 2
        return {
          reason: 'idle',
          state: { cursor: dshState.seq },
          output: {
            records: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: dshState.seq,
                data: { message: { content: [{ type: 'text', text: '已收到文件并处理' }] } },
              },
            }],
          },
        }
      },
      state: async () => ({ running: false, cursor: dshState.seq }),
    },
    fileUploads: {
      uploadStream: async request => {
        const chunks = []
        for await (const chunk of request.data) chunks.push(Buffer.from(chunk))
        const data = Buffer.concat(chunks)
        dshState.uploads.push({
          sessionId: request.sessionId,
          request: { name: request.name },
          signal: request.signal,
          data,
        })
        return {
          receiptId: 'receipt-file-1',
          file: {
            attachmentId: 'attachment-1',
            name: request.name,
            bytes: data.length,
          },
        }
      },
    },
  }
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } }, dshServices)
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(50)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(() => dshState.prompts.length === 1, 'file prompt was not submitted')
  assert.equal(dshState.uploads.length, 1)
  assert.equal(dshState.uploads[0].request.name, '报告.txt')
  assert.deepEqual(dshState.uploads[0].data, fileData)
  assert.equal(dshState.uploads[0].sessionId, 's-a')
  assert.deepEqual(dshState.prompts[0].content, [
    { type: 'text', text: '请分析这个文件' },
    { type: 'file', receiptId: 'receipt-file-1' },
  ])
  assert.equal(telegram.state.calls.some(call =>
    call.method === 'getFile' && call.payload.file_id === 'tg-doc-1'), true)
  assert.equal(telegram.state.calls.some(call =>
    call.method === 'downloadFile' && call.path === 'documents/报告.txt'), true)
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text === '已收到文件并处理'), 'file reply was not relayed')
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('📎 已收到文件「报告.txt」')),
  'file acknowledgement was not sent')
  const state = await readState(harness.routes)
  const fileMessage = state.messages.find(message =>
    message.direction === 'in' && message.text === '📎 报告.txt\n请分析这个文件')
  assert.ok(fileMessage)
  assert.equal(fileMessage.kind, 'text')
  assert.equal('file' in fileMessage, false)
})

test('two chats can finish host-relayed document sends without the shared transfer limit deadlocking', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-host-concurrent-'))
  const deliveredDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-host-files-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  telegram.state.queues.set(TOKEN, [[
    {
      update_id: 200,
      message: {
        message_id: 20, date: 1700002000,
        from: { id: 42, is_bot: false, first_name: 'Owner A' },
        chat: { id: 42, type: 'private' }, text: '任务 A',
      },
    },
    {
      update_id: 201,
      message: {
        message_id: 21, date: 1700002001,
        from: { id: 43, is_bot: false, first_name: 'Owner B' },
        chat: { id: 43, type: 'private' }, text: '任务 B',
      },
    },
  ]])
  globalThis.fetch = telegram.fetchImpl
  await mkdir(path.join(home, 'telegram-bot'), { recursive: true })
  await writeFile(path.join(home, 'telegram-bot', 'state.json'), JSON.stringify({
    messages: [],
    stats: { received: 0, sent: 0, ignored: 0 },
    lastUpdateId: 0,
    bridge: {
      workspaces: { 42: 'ws-a', 43: 'ws-a' },
      bindings: { 42: 's-a', 43: 's-b' },
      labels: {},
    },
  }))
  const deliveredA = path.join(deliveredDir, 'a.txt')
  const deliveredB = path.join(deliveredDir, 'b.txt')
  await writeFile(deliveredA, 'document a')
  await writeFile(deliveredB, 'document b')

  const workspace = {
    id: 'ws-a',
    title: 'Alpha',
    defaultEnvironmentId: 'env-a',
    sessionIds: ['s-a', 's-b'],
  }
  const summaries = ['s-a', 's-b'].map((sessionId, index) => ({
    sessionId,
    updatedAt: 100 - index,
    running: false,
    blank: false,
    projections: { values: { title: `Task ${sessionId}` } },
  }))
  const seqBySession = new Map([['s-a', 10], ['s-b', 20]])
  const fileBySession = new Map([['s-a', deliveredA], ['s-b', deliveredB]])
  const prompts = []
  const dshServices = {
    agents: { get: () => undefined },
    workspaceRegistry: {
      archivedSessionIds: [],
      environments: { mainDirectory: () => deliveredDir },
      list: () => [workspace],
      get: id => id === workspace.id ? workspace : undefined,
    },
    sessionController: {
      list: async () => ({ items: summaries }),
      create: async () => ({ sessionId: 's-new' }),
      rename: async request => ({ title: request.title, seq: 1 }),
      resolveAgent: async sessionId => ({ agent: { session: { seq: seqBySession.get(sessionId) } } }),
      prompt: async request => {
        prompts.push(request)
        seqBySession.set(request.sessionId, seqBySession.get(request.sessionId) + 1)
        return { accepted: true }
      },
      events: async request => ({
        records: [],
        hasMore: false,
        cursor: seqBySession.get(request.address.sessionId) ?? 0,
      }),
      wait: async request => {
        const seq = seqBySession.get(request.sessionId) + 1
        seqBySession.set(request.sessionId, seq)
        const file = fileBySession.get(request.sessionId)
        return {
          reason: 'idle',
          state: { cursor: seq, active: true, running: false, queue: [], pendingInput: [] },
          output: {
            truncated: false,
            records: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq,
                data: { message: { content: [{ type: 'text', text: `完成 ${request.sessionId}\n[文件](<${file}>)` }] } },
              },
            }],
          },
        }
      },
      state: async () => ({ active: true, running: false, queue: [], pendingInput: [] }),
    },
  }
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } }, dshServices)
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(50)
    await rm(home, { recursive: true, force: true })
    await rm(deliveredDir, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42, 43], pollTimeoutSeconds: 5, proxyUrl: '' })
  await waitFor(() => prompts.length === 2, 'both chats did not submit prompts')
  await waitFor(() => telegram.state.calls.filter(call => call.method === 'sendDocument').length === 2,
    'both concurrent document sends did not finish')
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.chat_id === '42'
    && call.payload.text?.includes('完成 s')), 'first chat reply was not relayed')
  await waitFor(() => telegram.state.calls.some(call =>
    call.method === 'sendMessage' && call.payload.chat_id === '43'
    && call.payload.text?.includes('完成 s')), 'second chat reply was not relayed')
  assert.deepEqual(prompts.map(prompt => prompt.sessionId).sort(), ['s-a', 's-b'])
  assert.deepEqual(prompts.map(prompt => prompt.mode), ['queue', 'queue'])
})

test('a Telegram burst over the inbound backlog cap is dropped with a rate-limited notice', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-inbound-cap-'))
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const telegram = createTelegramFetch()
  globalThis.fetch = telegram.fetchImpl
  const burst = (start, count) => Array.from({ length: count }, (_, index) => ({
    update_id: start + index,
    message: {
      message_id: start + index,
      date: 1700001000 + index,
      from: { id: 42, is_bot: false, first_name: 'Owner' },
      chat: { id: 42, type: 'private' },
      text: `burst message ${start + index}`,
    },
  }))
  telegram.state.queues.set(TOKEN, [burst(100, 25)])
  const harness = createHostHarness({ [RECORD_KEY]: { kind: 'api-key', key: TOKEN } })
  t.after(async () => {
    harness.dispose()
    globalThis.fetch = previousFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await wait(50)
    await rm(home, { recursive: true, force: true })
  })

  apply(harness.ctx, { allowedUserIds: [42], pollTimeoutSeconds: 5, proxyUrl: '' })
  const guidanceCalls = () => telegram.state.calls.filter(call =>
    call.method === 'sendMessage'
    && call.payload.text?.includes('还没有选择工作区。发送 /workspaces 查看并选择工作区'))
  const overflowCalls = () => telegram.state.calls.filter(call =>
    call.method === 'sendMessage' && call.payload.text?.includes('部分消息未处理'))

  await waitFor(() => guidanceCalls().length === 24, 'the first 24 messages were not handled')
  await waitFor(() => overflowCalls().length === 1, 'the overflow notice was not sent')
  assert.equal(guidanceCalls().length, 24)
  assert.match(overflowCalls()[0].payload.text, /请稍后重发/)
  const persistedFile = path.join(home, 'telegram-bot', 'state.json')
  await waitFor(async () => {
    const persisted = JSON.parse(await readFile(persistedFile, 'utf8').catch(() => '{}'))
    return persisted.stats?.sent === 25
  }, 'the first burst replies were not persisted')
  await wait(20)
  await waitFor(() => [...telegram.state.waiters].some(waiter => waiter.token === TOKEN),
    'polling did not wait for the next batch')

  assert.equal(telegram.state.deliver(burst(125, 25), TOKEN), true)
  await waitFor(() => guidanceCalls().length === 48, 'the backlog did not recover after draining')
  await wait(30)
  assert.equal(overflowCalls().length, 1)
})
