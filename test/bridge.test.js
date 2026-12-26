import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MAX_TELEGRAM_DOWNLOAD_BYTES, extractAssistantText } from '../core.js'
import { TelegramBridge } from '../bridge.js'

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, message = 'condition was not reached', timeout = 2500) {
  const until = performance.now() + timeout
  while (performance.now() < until) {
    if (await predicate()) return
    await wait(10)
  }
  throw new Error(message)
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function eventRecord(type, seq, data) {
  return { type: 'event', event: { type, seq, time: seq * 1000, data } }
}

function assistantRecord(seq, text) {
  return eventRecord('assistant/message', seq, {
    message: { content: [{ type: 'text', text }] },
  })
}

class FakeDsh {
  constructor() {
    this.workspaces = [
      { id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a', sessionIds: ['s-a1', 's-a2'] },
      { id: 'ws-b', title: 'Beta', defaultEnvironmentId: 'env-b', sessionIds: ['s-b1', 's-b2'] },
    ]
    this.environments = new Map([['env-a', 'E:\\alpha'], ['env-b', 'E:\\beta']])
    this.archivedSessionIds = []
    this.summaries = [
      { sessionId: 's-a1', updatedAt: 300, running: false, blank: false, projections: { values: { title: '修复登录' } } },
      { sessionId: 's-a2', updatedAt: 100, running: false, blank: false, projections: { values: { title: '写文档' } } },
      { sessionId: 's-b1', updatedAt: 200, running: false, blank: false, projections: { values: { title: 'Beta 对话' } } },
      { sessionId: 's-b2', updatedAt: 50, running: false, blank: false, projections: { values: { title: '旧对话' } } },
      { sessionId: 's-sub', updatedAt: 999, running: false, blank: false, origin: 'subagent', projections: { values: { title: 'Subagent' } } },
    ]
    this.seqBySession = new Map(this.summaries.map((summary, index) => [summary.sessionId, 10 + index * 5]))
    this.lastPromptText = new Map()
    this.promptCalls = []
    this.createCalls = []
    this.renameCalls = []
    this.waitCalls = 0
    this.createCounter = 0
    this.waitImpl = null
    this.liveAgents = new Map()
    this.recentRecords = []
    this.recentImpl = null
    this.recentCalls = []
    this.uploads = []

    this.agents = {
      get: id => this.liveAgents.get(id),
    }
    this.workspaceRegistry = {
      archivedSessionIds: this.archivedSessionIds,
      environments: { mainDirectory: id => this.environments.get(id) },
      list: () => this.workspaces,
      get: id => this.workspaces.find(workspace => workspace.id === id),
    }
    this.sessionController = {
      list: async () => ({ items: this.summaries }),
      create: async request => {
        this.createCalls.push(request)
        const sessionId = `s-new-${++this.createCounter}`
        const workspace = this.workspaces.find(item => item.id === request.workspaceId)
        workspace.sessionIds.unshift(sessionId)
        this.summaries.unshift({
          sessionId, updatedAt: Date.now(), running: false, blank: true,
          projections: { values: { title: '' } },
        })
        this.seqBySession.set(sessionId, 0)
        return { sessionId }
      },
      rename: async request => {
        this.renameCalls.push(request)
        const summary = this.summaries.find(item => item.sessionId === request.sessionId)
        summary.projections.values.title = request.title
        return { title: request.title, seq: 1 }
      },
      resolveAgent: async sessionId => {
        if (!this.summaries.some(item => item.sessionId === sessionId)) {
          return { error: { code: 'session/not-found', message: 'missing session' } }
        }
        return { agent: { session: { seq: this.seqBySession.get(sessionId) ?? 0 } } }
      },
      prompt: async request => {
        this.promptCalls.push(request)
        const text = request.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
        this.lastPromptText.set(request.sessionId, text)
        this.seqBySession.set(request.sessionId, (this.seqBySession.get(request.sessionId) ?? 0) + 1)
        return { accepted: true }
      },
      wait: async request => {
        this.waitCalls += 1
        if (this.waitImpl) return this.waitImpl(request)
        return this.defaultWait(request)
      },
      events: async request => {
        this.recentCalls.push(request)
        if (this.recentImpl) return this.recentImpl(request)
        let cursor = 0
        for (const record of this.recentRecords) {
          const seq = Number(record?.event?.seq)
          if (Number.isFinite(seq) && seq > cursor) cursor = seq
        }
        return { records: this.recentRecords, hasMore: false, cursor }
      },
      state: async request => ({
        running: false,
        cursor: this.seqBySession.get(request.sessionId) ?? 0,
      }),
    }
    this.fileUploads = {
      uploadStream: async request => {
        const chunks = []
        for await (const chunk of request.data) chunks.push(Buffer.from(chunk))
        const data = Buffer.concat(chunks)
        this.uploads.push({
          sessionId: request.sessionId,
          request: { name: request.name },
          signal: request.signal,
          data,
        })
        return {
          receiptId: `receipt-${this.uploads.length}`,
          file: {
            name: request?.name ?? 'file',
            bytes: data.length,
          },
        }
      },
    }
  }

  async defaultWait(request) {
    const seq = (this.seqBySession.get(request.sessionId) ?? 0) + 1
    this.seqBySession.set(request.sessionId, seq)
    const text = `回复：${this.lastPromptText.get(request.sessionId) ?? ''}`
    return {
      reason: 'idle',
      state: { cursor: seq, running: false, pendingInput: [] },
      output: {
        truncated: false,
        records: [{
          type: 'event',
          event: {
            type: 'assistant/message',
            seq,
            data: { message: { content: [{ type: 'text', text }] } },
          },
        }],
      },
    }
  }
}

function makeHarness(dsh = new FakeDsh(), options = {}) {
  const sent = []
  const documents = []
  const downloads = []
  let changes = 0
  const controller = new AbortController()
  const bridge = new TelegramBridge({
    ctx: dsh,
    allowedSet: options.allowedSet ?? new Set(['42']),
    sendText: async (chatId, text, extra, options) => {
      sent.push({ chatId, text, extra, options })
    },
    sendDocument: options.sendDocument ?? (async (chatId, file, caption, signal) => {
      const content = file.data !== undefined
        ? Buffer.from(file.data).toString('utf8')
        : await readFile(file.path, 'utf8')
      documents.push({
        chatId,
        filename: file.filename,
        content,
        caption,
        signal,
      })
    }),
    downloadFile: options.downloadFile ?? (async (fileId, signal) => {
      downloads.push({ fileId, signal })
      throw Object.assign(new Error('Telegram file download failed'), { code: 'file_download_failed' })
    }),
    onChange: () => { changes += 1 },
    log: () => {},
    signal: options.signal ?? controller.signal,
    queueLimit: options.queueLimit ?? 12,
  })
  return { dsh, bridge, sent, documents, downloads, changes: () => changes, controller, signal: bridge.signal }
}

test('selecting a workspace and conversation from Telegram continues that DSH conversation', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspaces')
  assert.equal(h.sent.length, 1)
  assert.match(h.sent[0].text, /选择工作区/)
  assert.match(h.sent[0].text, /1\. Alpha · 2 个对话/)
  assert.match(h.sent[0].text, /2\. Beta · 2 个对话/)
  const workspaceKeyboard = h.sent[0].extra.reply_markup.inline_keyboard
  assert.equal(workspaceKeyboard[0][0].text, '1. Alpha')
  assert.equal(workspaceKeyboard[1][0].text, '2. Beta')
  assert.match(workspaceKeyboard[0][0].callback_data, /^v2:[0-9a-f-]{36}:0$/)
  assert.equal(workspaceKeyboard[0][0].callback_data.split(':').slice(0, 2).join(':'),
    workspaceKeyboard[1][0].callback_data.split(':').slice(0, 2).join(':'))

  await h.bridge.handleCallback('42', workspaceKeyboard[1][0].callback_data)
  assert.match(h.sent.at(-1).text, /工作区「Beta」的对话/)
  assert.match(h.sent.at(-1).text, /1\. Beta 对话/)
  assert.match(h.sent.at(-1).text, /2\. 旧对话/)
  const sessionKeyboard = h.sent.at(-1).extra.reply_markup.inline_keyboard
  assert.match(sessionKeyboard[0][0].callback_data, /^v2:.*:0$/)
  assert.equal(sessionKeyboard.at(-1)[0].callback_data, 'wslist')

  await h.bridge.handleCallback('42', sessionKeyboard[0][0].callback_data)
  assert.match(h.sent.at(-1).text, /已选择 DSH 对话/)
  assert.match(h.sent.at(-1).text, /【Telegram 聊天】/)
  assert.match(h.sent.at(-1).text, /聊天 ID：42/)
  assert.match(h.sent.at(-1).text, /【DSH 对话】/)
  assert.match(h.sent.at(-1).text, /工作区：Beta/)
  assert.match(h.sent.at(-1).text, /Beta 对话/)
  let view = h.bridge.snapshot('42')
  assert.deepEqual(view.workspace, { id: 'ws-b', title: 'Beta', path: 'E:\\beta' })
  assert.equal(view.session.id, 's-b1')
  assert.equal(view.session.title, 'Beta 对话')

  await h.bridge.handleMessage('42', '继续完成登录测试')
  await waitFor(() => h.sent.some(message => message.text === '回复：继续完成登录测试'),
    'assistant answer was not relayed back to Telegram')
  assert.deepEqual(h.sent.find(message => message.text === '回复：继续完成登录测试').options, { markdown: true })
  assert.equal(h.sent[0].options, undefined)
  assert.equal(h.dsh.promptCalls.length, 1)
  assert.equal(h.dsh.promptCalls[0].sessionId, 's-b1')
  assert.equal(h.dsh.promptCalls[0].mode, 'queue')
  assert.deepEqual(h.dsh.promptCalls[0].content, [{ type: 'text', text: '继续完成登录测试' }])
  assert.ok(h.sent.some(message => message.text.startsWith('⏳ 已交给「Beta 对话」')))
  await waitFor(() => h.bridge.snapshot('42').active === false)

  const persisted = h.bridge.exportState()
  assert.equal(persisted.workspaces['42'], 'ws-b')
  assert.equal(persisted.bindings['42'], 's-b1')
  const restored = makeHarness(new FakeDsh())
  restored.bridge.importState(persisted)
  view = restored.bridge.snapshot('42')
  assert.equal(view.workspace.id, 'ws-b')
  assert.equal(view.session.id, 's-b1')
  assert.equal(view.session.title, 'Beta 对话')
})

test('numbered commands select workspaces, select sessions, create a title, and detach', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  assert.match(h.sent.at(-1).text, /已选择工作区：Alpha/)
  assert.match(h.sent.at(-1).text, /1\. 修复登录/)
  assert.match(h.sent.at(-1).text, /2\. 写文档/)
  assert.doesNotMatch(h.sent.at(-1).text, /Subagent/)

  await h.bridge.handleMessage('42', '/use 2')
  assert.equal(h.bridge.snapshot('42').session.id, 's-a2')
  assert.match(h.sent.at(-1).text, /已选择 DSH 对话/)
  assert.match(h.sent.at(-1).text, /【Telegram 聊天】/)
  assert.match(h.sent.at(-1).text, /【DSH 对话】/)
  assert.match(h.sent.at(-1).text, /写文档/)

  await h.bridge.handleMessage('42', '/current')
  assert.match(h.sent.at(-1).text, /当前选择/)
  assert.match(h.sent.at(-1).text, /【Telegram 聊天】/)
  assert.match(h.sent.at(-1).text, /聊天 ID：42/)
  assert.match(h.sent.at(-1).text, /你在这里发送的文字会进入下面选中的 DSH 对话/)
  assert.match(h.sent.at(-1).text, /【DSH 对话】/)
  assert.match(h.sent.at(-1).text, /工作区：Alpha/)
  assert.match(h.sent.at(-1).text, /对话：写文档/)
  assert.match(h.sent.at(-1).text, /状态：空闲/)

  await h.bridge.handleMessage('42', '/new 新任务')
  await waitFor(() => h.bridge.snapshot('42').session?.id === 's-new-1')
  assert.deepEqual(h.dsh.createCalls[0], { workspaceId: 'ws-a' })
  assert.deepEqual(h.dsh.renameCalls[0], { sessionId: 's-new-1', title: '新任务' })
  assert.match(h.sent.at(-1).text, /工作区：Alpha/)
  assert.match(h.sent.at(-1).text, /对话：新任务/)

  await h.bridge.handleMessage('42', '/current')
  assert.match(h.sent.at(-1).text, /对话：新任务/)

  await h.bridge.handleMessage('42', '/detach')
  assert.match(h.sent.at(-1).text, /已解除对话绑定/)
  assert.equal(h.bridge.snapshot('42').session, null)
  assert.equal(h.bridge.snapshot('42').workspace.id, 'ws-a')

  await h.bridge.handleMessage('42', '/use 99')
  assert.match(h.sent.at(-1).text, /当前工作区有 2 个可选对话/)
  await h.bridge.handleMessage('42', '/whatever')
  assert.match(h.sent.at(-1).text, /未知命令/)
  await h.bridge.handleMessage('42', '/help')
  assert.match(h.sent.at(-1).text, /\/workspaces/)
  assert.match(h.sent.at(-1).text, /需要你在 DSH 中确认/)
})

test('long IDs use bounded display callbacks that select the intended workspace and conversation', async () => {
  const dsh = new FakeDsh()
  const longWorkspaceId = `w-${'x'.repeat(70)}`
  const longSessionId = `s-${'y'.repeat(70)}`
  dsh.workspaces = [
    { id: longWorkspaceId, title: 'Long workspace', defaultEnvironmentId: 'env-a', sessionIds: [longSessionId] },
  ]
  dsh.sessionController.list = async () => ({
    items: [{
      sessionId: longSessionId, updatedAt: 10, running: false, blank: false,
      projections: { values: { title: 'Long conversation' } },
    }],
  })
  dsh.sessionController.resolveAgent = async sessionId => ({ agent: { session: { seq: 0 } } })
  const h = makeHarness(dsh)

  await h.bridge.handleMessage('42', '/workspaces')
  const workspaceButton = h.sent.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data
  assert.match(workspaceButton, /^v2:[0-9a-f-]{36}:0$/)
  await h.bridge.handleCallback('42', workspaceButton)
  const sessionButton = h.sent.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data
  assert.match(sessionButton, /^v2:[0-9a-f-]{36}:0$/)
  await h.bridge.handleCallback('42', sessionButton)
  assert.equal(h.bridge.snapshot('42').session.id, longSessionId)
  await h.bridge.handleCallback('42', 'ss#1')
  assert.match(h.sent.at(-1).text, /按钮已过期/)
  await h.bridge.handleCallback('42', workspaceButton)
  assert.match(h.sent.at(-1).text, /按钮已失效，请重新打开列表/)
})

test('long ID hash callbacks stay bound to the same session after the list reorders', async () => {
  const dsh = new FakeDsh()
  const longWorkspaceId = `w-${'x'.repeat(70)}`
  const firstId = `s-${'a'.repeat(70)}`
  const secondId = `s-${'b'.repeat(70)}`
  dsh.workspaces = [
    { id: longWorkspaceId, title: 'Long workspace', defaultEnvironmentId: 'env-a', sessionIds: [firstId, secondId] },
  ]
  dsh.summaries = [
    { sessionId: firstId, updatedAt: 200, running: false, blank: false, projections: { values: { title: 'First' } } },
    { sessionId: secondId, updatedAt: 100, running: false, blank: false, projections: { values: { title: 'Second' } } },
  ]
  dsh.seqBySession = new Map([[firstId, 0], [secondId, 0]])
  dsh.sessionController.list = async () => ({ items: dsh.summaries })
  dsh.sessionController.resolveAgent = async () => ({ agent: { session: { seq: 0 } } })
  const h = makeHarness(dsh)

  await h.bridge.handleMessage('42', '/workspaces')
  const workspaceButton = h.sent.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data
  await h.bridge.handleCallback('42', workspaceButton)
  const firstButton = h.sent.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data
  assert.match(firstButton, /^v2:/)

  dsh.summaries[0].updatedAt = 100
  dsh.summaries[1].updatedAt = 300
  await h.bridge.handleCallback('42', firstButton)
  assert.equal(h.bridge.snapshot('42').session.id, firstId)
})

test('plain text before a conversation is selected returns guidance instead of prompting', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '帮我继续任务')
  assert.match(h.sent.at(-1).text, /还没有选择工作区/)
  assert.equal(h.dsh.promptCalls.length, 0)

  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '帮我继续任务')
  assert.match(h.sent.at(-1).text, /当前还没有选择对话/)
  assert.equal(h.dsh.promptCalls.length, 0)
})

test('a message sent while a task is running steers immediately and input-required stops with a DSH notice', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  let waitNumber = 0
  let activeWaits = 0
  let maxActiveWaits = 0
  const finalResult = {
    reason: 'idle',
    state: { cursor: 99, running: false, pendingInput: [] },
    output: {
      truncated: false,
      records: [
        assistantRecord(98, '先完成了部分工作'),
        assistantRecord(99, '插队后的最终答复'),
      ],
    },
  }
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    activeWaits += 1
    maxActiveWaits = Math.max(maxActiveWaits, activeWaits)
    try {
      if (waitNumber === 1) return await firstWait.promise
      if (waitNumber === 2) return finalResult
      return await h.dsh.defaultWait(request)
    } finally {
      activeWaits -= 1
    }
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  await h.bridge.handleMessage('42', '改做另一件事')
  assert.equal(h.dsh.promptCalls.length, 2)
  assert.equal(h.dsh.promptCalls[1].mode, 'steer')
  assert.deepEqual(h.dsh.promptCalls[1].content, [{ type: 'text', text: '改做另一件事' }])
  assert.ok(h.sent.some(message => message.text.includes('已立即插队')))
  let view = h.bridge.snapshot('42')
  assert.equal(view.pending, 0)
  assert.equal(view.active, true)
  assert.equal(view.totalPending, 1)

  firstWait.resolve(finalResult)
  await waitFor(() => h.sent.some(message => message.text.includes('插队后的最终答复')), 'steered reply missing')
  assert.ok(h.sent.some(message => message.text.includes('先完成了部分工作')))
  await waitFor(() => h.bridge.snapshot('42').active === false)
  assert.equal(h.dsh.promptCalls.length, 2)
  assert.equal(maxActiveWaits, 1)
  assert.equal(h.bridge.snapshot('42').pending, 0)

  h.dsh.waitImpl = async () => ({ reason: 'input-required', state: { cursor: 100 }, output: { records: [] } })
  await h.bridge.handleMessage('42', '需要确认的任务')
  await waitFor(() => h.sent.some(message => message.text.includes('需要你先在 DSH 中处理确认或问题') && message.chatId === '42'),
    'input-required notice missing')
  assert.equal(extractAssistantText([{ type: 'event', event: { type: 'assistant/message', seq: 1, data: { message: { content: [] } } } }]), '')
})

test('a message for a newly selected conversation still waits behind the previous task', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  let waitNumber = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    return await h.dsh.defaultWait(request)
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '第二条任务')
  let view = h.bridge.snapshot('42')
  assert.equal(view.pending, 1)
  assert.equal(view.active, true)
  assert.equal(view.totalPending, 2)
  assert.equal(h.dsh.promptCalls.length, 1)

  firstWait.resolve({
    reason: 'idle',
    state: { cursor: 99 },
    output: { records: [assistantRecord(99, '第一条完成')] },
  })
  await waitFor(() => h.sent.some(message => message.text === '第一条完成'), 'first reply missing')
  await waitFor(() => h.dsh.promptCalls.length === 2, 'second prompt was not submitted')
  assert.equal(h.dsh.promptCalls[1].sessionId, 's-a2')
  assert.equal(h.dsh.promptCalls[1].mode, 'queue')
  await waitFor(() => h.sent.some(message => message.text === '回复：第二条任务'), 'second reply missing')
  await waitFor(() => h.bridge.snapshot('42').active === false)
  assert.equal(h.bridge.snapshot('42').pending, 0)
})

test('a second message waits for the first prompt admission before steering in order', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const admissionGate = deferred()
  const firstWait = deferred()
  const finalResult = {
    reason: 'idle',
    state: { cursor: 99, running: false, pendingInput: [] },
    output: { truncated: false, records: [assistantRecord(99, '两条都完成')] },
  }
  h.dsh.sessionController.prompt = async request => {
    h.dsh.promptCalls.push(request)
    if (h.dsh.promptCalls.length === 1) await admissionGate.promise
    const text = request.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    h.dsh.lastPromptText.set(request.sessionId, text)
    h.dsh.seqBySession.set(request.sessionId, (h.dsh.seqBySession.get(request.sessionId) ?? 0) + 1)
    return { accepted: true }
  }
  let waitNumber = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    if (waitNumber === 2) return finalResult
    return await h.dsh.defaultWait(request)
  }

  const firstSend = h.bridge.handleMessage('42', '第一条')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  const secondSend = h.bridge.handleMessage('42', '第二条')
  await wait(30)
  assert.equal(h.dsh.promptCalls.length, 1)
  admissionGate.resolve()
  await firstSend
  await secondSend
  await waitFor(() => h.dsh.promptCalls.length === 2, 'second message was not steered')
  assert.deepEqual(h.dsh.promptCalls.map(call => call.mode), ['queue', 'steer'])
  assert.deepEqual(h.dsh.promptCalls[1].content, [{ type: 'text', text: '第二条' }])

  firstWait.resolve(finalResult)
  await waitFor(() => h.sent.some(message => message.text.includes('两条都完成')), 'final reply missing')
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('a message sent to an already running DSH conversation is steered', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  h.dsh.liveAgents.set('s-a1', { status: 'running' })

  await h.bridge.handleMessage('42', '改变当前方向')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'steering prompt was not submitted')
  assert.equal(h.dsh.promptCalls[0].mode, 'steer')
  assert.ok(h.sent.some(message => message.text.includes('已立即插队')))
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('an in-flight file steer keeps the previous run waiting for the next step', async () => {
  const downloadStarted = deferred()
  const downloadGate = deferred()
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => {
      downloadStarted.resolve()
      return await downloadGate.promise
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  const secondWait = deferred()
  let waitNumber = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    if (waitNumber === 2) return await secondWait.promise
    return await h.dsh.defaultWait(request)
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  const sending = h.bridge.handleMessage('42', '', 'file', {
    fileId: 'tg-steer-file',
    fileName: '插队说明.txt',
    fileSize: 5,
    mimeType: 'text/plain',
    mediaKind: 'document',
  })
  await downloadStarted.promise
  firstWait.resolve({
    reason: 'idle',
    state: { cursor: 20 },
    output: { records: [assistantRecord(20, '旧轮次先完成')] },
  })
  await wait(60)
  assert.equal(h.sent.some(message => message.text === '旧轮次先完成'), false)
  assert.equal(waitNumber, 1)
  assert.equal(h.bridge.snapshot('42').active, true)

  downloadGate.resolve(Buffer.from('steer file'))
  await sending
  await waitFor(() => h.dsh.promptCalls.length === 2, 'file steer was not admitted')
  assert.equal(h.dsh.promptCalls[1].mode, 'steer')
  assert.deepEqual(h.dsh.promptCalls[1].content, [{ type: 'file', receiptId: 'receipt-1' }])
  assert.equal(h.dsh.uploads.length, 1)
  assert.equal(h.dsh.uploads[0].request.name, '插队说明.txt')
  assert.equal(h.dsh.uploads[0].sessionId, 's-a1')
  assert.equal(h.dsh.uploads[0].data.toString('utf8'), 'steer file')
  assert.ok(h.sent.some(message => message.text.includes('已立即插队') && message.text.includes('插队说明.txt')))
  await waitFor(() => waitNumber === 2, 'watcher did not resume waiting for the steered turn')
  secondWait.resolve({
    reason: 'idle',
    state: { cursor: 30 },
    output: { records: [assistantRecord(30, '插队后的最终答复')] },
  })
  await waitFor(() => h.sent.some(message => message.text === '插队后的最终答复'), 'final reply missing')
  assert.equal(h.sent.some(message => message.text === '旧轮次先完成'), false)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('a failed file steer reports the error and lets the original reply finish', async () => {
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => {
      throw Object.assign(new Error('无法下载 Telegram 文件，请稍后重试。'), { code: 'file_download_failed' })
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  let waitNumber = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    return await h.dsh.defaultWait(request)
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  await h.bridge.handleMessage('42', '', 'file', {
    fileId: 'broken-steer',
    fileName: '插队失败.txt',
    fileSize: 4,
    mimeType: 'text/plain',
    mediaKind: 'document',
  })
  assert.ok(h.sent.some(message => message.text.includes('⚠️ 插队失败：无法下载 Telegram 文件')))
  assert.equal(h.dsh.promptCalls.length, 1)
  assert.equal(h.dsh.uploads.length, 0)

  firstWait.resolve({
    reason: 'idle',
    state: { cursor: 99 },
    output: { records: [assistantRecord(99, '原任务完成')] },
  })
  await waitFor(() => h.sent.some(message => message.text === '原任务完成'), 'original reply missing')
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('a steer accepted before an old idle wait resolves keeps the watcher alive', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  let waitNumber = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    if (waitNumber === 2) {
      return {
        reason: 'idle',
        state: { cursor: 20, running: false, pendingInput: [] },
        output: { truncated: false, records: [assistantRecord(20, '最终答复')] },
      }
    }
    return await h.dsh.defaultWait(request)
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  await h.bridge.handleMessage('42', '插队任务')
  await waitFor(() => h.dsh.promptCalls.length === 2, 'steer was not submitted')
  firstWait.resolve({
    reason: 'idle',
    state: { cursor: 10, running: false, pendingInput: [] },
    output: { truncated: false, records: [assistantRecord(10, '旧轮次部分')] },
  })
  await waitFor(() => h.sent.some(message => message.text.includes('最终答复')), 'steered reply missing')
  assert.equal(waitNumber, 2)
  assert.equal(h.sent.some(message => message.text.includes('旧轮次部分')), false)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('an accepted steer keeps waiting after input-required is resolved', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const firstWait = deferred()
  let waitNumber = 0
  let stateCalls = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    return {
      reason: 'idle',
      state: { cursor: 20, running: false, pendingInput: [] },
      output: { truncated: false, records: [assistantRecord(20, '审批后的结果')] },
    }
  }
  h.dsh.sessionController.state = async () => {
    stateCalls += 1
    return {
      running: true,
      cursor: 11,
      pendingInput: stateCalls === 1 ? ['approval'] : [],
      queue: [],
    }
  }

  await h.bridge.handleMessage('42', '第一条任务')
  await waitFor(() => h.dsh.promptCalls.length === 1, 'first prompt was not submitted')
  await h.bridge.handleMessage('42', '插队任务')
  await waitFor(() => h.dsh.promptCalls.length === 2, 'steer was not submitted')
  firstWait.resolve({
    reason: 'input-required',
    state: { cursor: 11, running: true, pendingInput: ['approval'] },
    output: { truncated: false, records: [] },
  })
  await waitFor(() => h.sent.some(message => message.text.includes('处理后会继续等待已插队消息的结果')),
    'steer approval notice missing')
  await waitFor(() => h.sent.some(message => message.text.includes('审批后的结果')),
    'reply after approval missing')
  assert.equal(waitNumber, 2)
  assert.equal(stateCalls >= 2, true)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('an initial steer to an already running session also survives input-required', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  h.dsh.liveAgents.set('s-a1', { status: 'running' })

  const firstWait = deferred()
  let waitNumber = 0
  let stateCalls = 0
  h.dsh.waitImpl = async request => {
    waitNumber += 1
    if (waitNumber === 1) return await firstWait.promise
    return {
      reason: 'idle',
      state: { cursor: 20, running: false, pendingInput: [] },
      output: { truncated: false, records: [assistantRecord(20, '初始插队完成')] },
    }
  }
  h.dsh.sessionController.state = async () => {
    stateCalls += 1
    return {
      running: true,
      cursor: 11,
      pendingInput: stateCalls === 1 ? ['approval'] : [],
      queue: [],
    }
  }

  await h.bridge.handleMessage('42', '立即调整')
  await waitFor(() => waitNumber === 1, 'initial steer wait did not start')
  assert.equal(h.dsh.promptCalls[0].mode, 'steer')
  firstWait.resolve({
    reason: 'input-required',
    state: { cursor: 11, running: true, pendingInput: ['approval'] },
    output: { truncated: false, records: [] },
  })
  await waitFor(() => h.sent.some(message => message.text.includes('处理后会继续等待已插队消息的结果')),
    'steer approval notice missing')
  await waitFor(() => h.sent.some(message => message.text.includes('初始插队完成')),
    'reply after approval missing')
  assert.equal(waitNumber, 2)
  assert.equal(stateCalls >= 2, true)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('detaching during an initial file download does not prompt the old session', async () => {
  const downloadStarted = deferred()
  const downloadGate = deferred()
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => {
      downloadStarted.resolve()
      return await downloadGate.promise
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  await h.bridge.handleMessage('42', '', 'file', {
    fileId: 'tg-detached-file',
    fileName: '切换前文件.txt',
    fileSize: 4,
    mimeType: 'text/plain',
    mediaKind: 'document',
  })
  await downloadStarted.promise
  await h.bridge.handleMessage('42', '/detach')
  downloadGate.resolve(Buffer.from('detached file'))
  await waitFor(() => h.sent.some(message => message.text.includes('对话已切换，之前排队的消息没有发送。')),
    'binding-change notice missing')
  assert.equal(h.dsh.promptCalls.length, 0)
  assert.equal(h.dsh.uploads.length, 0)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('a truncated wait output is reported to Telegram', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  h.dsh.waitImpl = async () => ({
    reason: 'idle',
    state: { cursor: 99, running: false, pendingInput: [] },
    output: { truncated: true, records: [assistantRecord(99, '最后一条')] },
  })

  await h.bridge.handleMessage('42', '长任务')
  await waitFor(() => h.sent.some(message => message.text.includes('本轮助手消息超过 100 条')),
    'truncation notice missing')
  assert.ok(h.sent.some(message => message.text === '最后一条'))
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('long-running prompt keeps waiting past the former 15-minute limit', async t => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')

  const realNow = Date.now
  let now = 1_000_000_000
  Date.now = () => now
  t.after(() => { Date.now = realNow })

  let waits = 0
  const timeoutMsSeen = []
  h.dsh.waitImpl = async request => {
    waits += 1
    timeoutMsSeen.push(request.timeoutMs)
    now += 20 * 60 * 1000
    if (waits <= 3) return { reason: 'timeout', state: { cursor: 1 }, output: { records: [] } }
    return h.dsh.defaultWait(request)
  }

  await h.bridge.handleMessage('42', '耗时任务')
  await waitFor(() => h.sent.some(message => message.text === '回复：耗时任务'), 'long-running reply missing')

  assert.equal(waits, 4)
  assert.deepEqual(timeoutMsSeen, [30_000, 30_000, 30_000, 30_000])
  assert.equal(h.sent.some(message => message.text.includes('已等待超过 15 分钟')), false)
  assert.equal(h.sent.filter(message =>
    message.text.includes('任务仍在执行，完成后会继续在这里回复。')).length, 1)
  assert.equal(h.bridge.snapshot('42').active, false)
})

test('context summaries show recent human and assistant text without injected or tool-only events', async () => {
  const h = makeHarness()
  h.dsh.recentRecords = [
    eventRecord('user/message', 10, {
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: 'injected context' }],
    }),
    eventRecord('user/message', 11, {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '请继续修复' }],
    }),
    eventRecord('assistant/message', 12, {
      message: { content: [
        { type: 'reasoning', text: 'hidden thought' },
        { type: 'text', text: '我先检查一下。' },
      ] },
    }),
    eventRecord('assistant/message', 13, {
      message: { content: [{ type: 'reasoning', text: 'hidden' }, { type: 'tool-call' }] },
    }),
    eventRecord('assistant/message', 14, {
      message: { content: [{ type: 'text', text: '修复已经完成。' }] },
    }),
  ]

  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  let text = h.sent.at(-1).text
  assert.match(text, /【最近对话】/)
  assert.match(text, /你 · [^\n]+\n请继续修复/)
  assert.match(text, /助手 · [^\n]+\n我先检查一下。/)
  assert.match(text, /助手 · [^\n]+\n修复已经完成。/)
  assert.doesNotMatch(text, /injected context|hidden thought|tool-call/)
  let recent = h.bridge.snapshot('42').recent
  assert.equal(recent.loading, false)
  assert.equal(recent.error, false)
  assert.deepEqual(recent.messages.map(({ role, text: messageText }) => ({ role, text: messageText })), [
    { role: 'user', text: '请继续修复' },
    { role: 'assistant', text: '我先检查一下。' },
    { role: 'assistant', text: '修复已经完成。' },
  ])
  assert.equal(h.dsh.recentCalls.at(-1).address.sessionId, 's-a2')
  assert.equal(h.dsh.recentCalls.at(-1).maxMessages, 80)

  h.dsh.recentRecords = [
    eventRecord('user/message', 20, {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '再检查一遍' }],
    }),
    eventRecord('assistant/message', 21, {
      message: { content: [{ type: 'text', text: '已经检查完毕。' }] },
    }),
  ]
  await h.bridge.handleMessage('42', '/current')
  text = h.sent.at(-1).text
  assert.match(text, /【最近对话】/)
  assert.match(text, /你 · [^\n]+\n再检查一遍/)
  assert.match(text, /助手 · [^\n]+\n已经检查完毕。/)
  assert.doesNotMatch(text, /请继续修复/)
  recent = h.bridge.snapshot('42').recent
  assert.deepEqual(recent.messages.map(message => message.text), ['再检查一遍', '已经检查完毕。'])
  assert.equal(h.dsh.recentCalls.at(-1).address.sessionId, 's-a2')
})

test('recent conversation pages backwards past tool-only assistant steps', async () => {
  const h = makeHarness()
  const latest = [
    eventRecord('assistant/message', 400, { message: { content: [{ type: 'reasoning', text: 'hidden' }] } }),
    eventRecord('assistant/message', 401, { message: { content: [{ type: 'tool-call' }] } }),
  ]
  const older = [
    eventRecord('user/message', 100, {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '更早的问题' }],
    }),
    eventRecord('assistant/message', 110, {
      message: { content: [{ type: 'text', text: '更早的回答' }] },
    }),
  ]
  h.dsh.recentImpl = async request => {
    if (request.beforeSeq === undefined) return { records: latest, hasMore: true, cursor: 500 }
    return { records: older, hasMore: false, cursor: 500 }
  }

  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  const recent = h.bridge.snapshot('42').recent
  assert.deepEqual(recent.messages.map(({ role, text }) => ({ role, text })), [
    { role: 'user', text: '更早的问题' },
    { role: 'assistant', text: '更早的回答' },
  ])
  assert.equal(h.dsh.recentCalls.length, 2)
  assert.deepEqual(h.dsh.recentCalls[0], {
    address: { kind: 'session', sessionId: 's-a2' },
    maxMessages: 80,
  })
  assert.deepEqual(h.dsh.recentCalls[1], {
    address: { kind: 'session', sessionId: 's-a2' },
    maxMessages: 80,
    beforeSeq: 400,
    throughSeq: 500,
  })
})

test('a failed recent read is reported and keeps the last readable exchange', async () => {
  const h = makeHarness()
  h.dsh.recentRecords = [
    eventRecord('user/message', 1, {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '已有内容' }],
    }),
    eventRecord('assistant/message', 2, {
      message: { content: [{ type: 'text', text: '已有回答' }] },
    }),
  ]
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  h.dsh.recentImpl = async () => {
    const error = new Error('history unavailable')
    error.code = 'session/unavailable'
    throw error
  }
  await h.bridge.handleMessage('42', '/current')
  const text = h.sent.at(-1).text
  assert.match(text, /暂时无法读取最新内容，以下为上次读取的结果/)
  assert.match(text, /你 · [^\n]+\n已有内容/)
  assert.match(text, /助手 · [^\n]+\n已有回答/)
  const recent = h.bridge.snapshot('42').recent
  assert.equal(recent.error, true)
  assert.equal(recent.messages.length, 2)

  const fresh = makeHarness()
  fresh.dsh.recentImpl = async () => { throw new Error('history unavailable') }
  await fresh.bridge.handleMessage('42', '/workspace 1')
  await fresh.bridge.handleMessage('42', '/use 2')
  assert.match(fresh.sent.at(-1).text, /【最近对话】\n暂时无法读取最近对话。/)
})

test('completed prompt sends presented and workspace-linked local files once as documents', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh telegram files '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'dsh telegram outside '))
  t.after(() => rm(outsideDir, { recursive: true, force: true }))
  const reportPath = path.join(dir, '最终 报告.txt')
  const attachmentPath = path.join(dir, '附带 附件.txt')
  const outsidePath = path.join(outsideDir, '外部 链接.txt')
  await writeFile(reportPath, '报告内容')
  await writeFile(attachmentPath, '附件内容')
  await writeFile(outsidePath, '外部内容')

  const h = makeHarness()
  h.dsh.environments.set('env-a', dir)
  h.dsh.recentRecords = [
    eventRecord('deliverables/presented', 16, {
      turn: 1,
      files: [{ path: reportPath, description: '最终报告说明' }],
    }),
  ]
  h.dsh.waitImpl = async request => {
    const seq = (h.dsh.seqBySession.get(request.sessionId) ?? 0) + 1
    h.dsh.seqBySession.set(request.sessionId, seq)
    const text = [
      '文件已准备好。',
      `[报告](<${reportPath}>)`,
      `[附件](<${attachmentPath}>)`,
      `[外部](<${outsidePath}>)`,
      `重复 [报告](<${reportPath}>)`,
    ].join('\n')
    return {
      reason: 'idle',
      state: { cursor: seq },
      output: {
        records: [{
          type: 'event',
          event: {
            type: 'assistant/message',
            seq,
            data: { message: { content: [{ type: 'text', text }] } },
          },
        }],
      },
    }
  }

  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '请准备这两个文件')
  await waitFor(() => h.documents.length === 2, 'presented and linked files were not sent as documents')
  await waitFor(() => h.bridge.snapshot('42').active === false)

  assert.equal(h.documents.length, 2)
  assert.deepEqual(h.documents.map(document => document.filename), ['最终 报告.txt', '附带 附件.txt'])
  assert.deepEqual(h.documents.map(document => document.content), ['报告内容', '附件内容'])
  assert.equal(h.documents.some(document => document.content === '外部内容'), false)
  assert.deepEqual(h.documents.map(document => document.caption), ['最终报告说明', ''])
  assert.equal(h.documents.every(document => document.chatId === '42'), true)
})

test('an outbound file uses a private copy, survives its live rewrite, and is cleaned after one confirmed upload', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh telegram frozen '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = path.join(dir, 'live.txt')
  await writeFile(live, 'captured before send')
  const sent = []
  let signalInUse = null
  const h = makeHarness(new FakeDsh(), {
    sendDocument: async (chatId, file, caption, signal) => {
      assert.equal(file.snapshot, true)
      assert.notEqual(file.path, live)
      signalInUse = signal
      await writeFile(live, 'changed by the assistant during upload')
      sent.push({ file, content: await readFile(file.path, 'utf8') })
      return { message_id: 73, date: 1700000000 }
    },
  })
  h.dsh.environments.set('env-a', dir)
  h.dsh.waitImpl = async request => {
    const seq = (h.dsh.seqBySession.get(request.sessionId) ?? 0) + 1
    h.dsh.seqBySession.set(request.sessionId, seq)
    return {
      reason: 'idle', state: { cursor: seq },
      output: { records: [assistantRecord(3, `[文件](<${live}>)`)] },
    }
  }
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  await h.bridge.handleMessage('42', '准备文件')
  await waitFor(() => signalInUse !== null)
  assert.equal(signalInUse, h.signal)
  await waitFor(() => h.bridge.snapshot('42').active === false)
  await waitFor(async () => {
    try { await readFile(sent[0]?.file.path ?? ''); return false } catch { return true }
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].content, 'captured before send')
  assert.equal(sent[0].file.size, Buffer.byteLength('captured before send'))
  assert.equal(h.sent.some(message => message.text.includes('未确认')), false)
})

test('missing presented files are reported without blocking the reply', async () => {
  const missing = path.join(os.tmpdir(), `缺失的文件-${process.pid}-${Date.now()}.txt`)
  const h = makeHarness()
  h.dsh.recentRecords = [
    eventRecord('deliverables/presented', 16, {
      files: [{ path: missing, description: '缺失的文件' }],
    }),
  ]
  h.dsh.waitImpl = async request => {
    const seq = (h.dsh.seqBySession.get(request.sessionId) ?? 0) + 1
    h.dsh.seqBySession.set(request.sessionId, seq)
    return {
      reason: 'idle',
      state: { cursor: seq },
      output: {
        records: [{
          type: 'event',
          event: {
            type: 'assistant/message',
            seq,
            data: { message: { content: [{ type: 'text', text: '任务完成' }] } },
          },
        }],
      },
    }
  }

  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '处理文件')
  await waitFor(() => h.bridge.snapshot('42').active === false)

  assert.equal(h.documents.length, 0)
  assert.ok(h.sent.some(message => message.text === '任务完成'))
  const notice = h.sent.find(message => message.text.includes('⚠️ 文件未全部发送'))
  assert.ok(notice)
  assert.match(notice.text, /缺失的文件[^\n]*\.txt/)
  assert.match(notice.text, /不存在或不是普通文件/)
})

test('incoming file message downloads, stages, and prompts with caption and receipt', async () => {
  const downloaded = []
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async (fileId, signal) => {
      downloaded.push({ fileId, signal })
      return Buffer.from('文件内容')
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '请分析这个文件', 'file', {
    fileId: 'tg-doc-1',
    fileName: '报告.txt',
    fileSize: 12,
    mimeType: 'text/plain',
    mediaKind: 'document',
  })
  await waitFor(() => h.dsh.promptCalls.length === 1, 'file prompt was not submitted')
  await waitFor(() => h.bridge.snapshot('42').active === false)

  assert.equal(downloaded.length, 1)
  assert.equal(downloaded[0].fileId, 'tg-doc-1')
  assert.ok(downloaded[0].signal)
  assert.equal(h.dsh.uploads.length, 1)
  assert.equal(h.dsh.uploads[0].request.name, '报告.txt')
  assert.equal(h.dsh.uploads[0].data.toString('utf8'), '文件内容')
  assert.equal(h.dsh.uploads[0].sessionId, 's-a2')
  assert.deepEqual(h.dsh.promptCalls[0].content, [
    { type: 'text', text: '请分析这个文件' },
    { type: 'file', receiptId: 'receipt-1' },
  ])
  assert.ok(h.sent.some(message => message.text.includes('📎 已收到文件「报告.txt」')))
  await waitFor(() => h.sent.some(message => message.text === '回复：请分析这个文件'), 'file reply missing')
})

test('file-only message prompts with only the staged file part', async () => {
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => Buffer.from('abc'),
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '', 'file', {
    fileId: 'tg-doc-2',
    fileName: 'empty-caption.bin',
    fileSize: 3,
    mimeType: 'application/octet-stream',
    mediaKind: 'document',
  })
  await waitFor(() => h.dsh.promptCalls.length === 1, 'file-only prompt was not submitted')
  assert.deepEqual(h.dsh.promptCalls[0].content, [{ type: 'file', receiptId: 'receipt-1' }])
  assert.ok(h.sent.some(message => message.text.includes('📎 已收到文件「empty-caption.bin」')))
  await waitFor(() => h.bridge.snapshot('42').active === false)
})

test('oversized incoming file is rejected before download', async () => {
  let downloads = 0
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => {
      downloads += 1
      return Buffer.from('x')
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '', 'file', {
    fileId: 'too-big',
    fileName: '大文件.bin',
    fileSize: MAX_TELEGRAM_DOWNLOAD_BYTES + 1,
    mimeType: 'application/octet-stream',
    mediaKind: 'document',
  })
  assert.equal(downloads, 0)
  assert.match(h.sent.at(-1).text, /超过 Telegram 的 20 MB 下载上限/)
  assert.equal(h.dsh.promptCalls.length, 0)
})

test('a failed file download is reported and the queue continues', async () => {
  let attempts = 0
  const h = makeHarness(new FakeDsh(), {
    downloadFile: async () => {
      attempts += 1
      throw Object.assign(new Error('无法下载 Telegram 文件，请稍后重试。'), { code: 'file_download_failed' })
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 2')
  await h.bridge.handleMessage('42', '', 'file', {
    fileId: 'broken',
    fileName: 'broken.bin',
    fileSize: 4,
    mimeType: 'application/octet-stream',
    mediaKind: 'document',
  })
  await waitFor(() => h.sent.some(message => message.text.includes('⚠️ 处理失败：无法下载 Telegram 文件')))
  await waitFor(() => h.bridge.snapshot('42').active === false)
  await h.bridge.handleMessage('42', '后续文字')
  await waitFor(() => h.sent.some(message => message.text === '回复：后续文字'))
  assert.equal(attempts, 1)
  assert.equal(h.dsh.uploads.length, 0)
  assert.equal(h.dsh.promptCalls.length, 1)
})

test('incoming file staging shares a global transfer concurrency limit across chats', async () => {
  const gate = deferred()
  let active = 0
  let maximum = 0
  let uploads = 0
  const started = []
  const dsh = new FakeDsh()
  const uploadStream = dsh.fileUploads.uploadStream
  dsh.fileUploads.uploadStream = async request => {
    try {
      return await uploadStream(request)
    } finally {
      uploads += 1
      active -= 1
    }
  }
  const chats = ['42', '43', '44']
  const h = makeHarness(dsh, {
    allowedSet: new Set(chats),
    downloadFile: async fileId => {
      started.push(fileId)
      active += 1
      maximum = Math.max(maximum, active)
      await gate.promise
      return Buffer.from(fileId)
    },
  })
  for (const chat of chats) {
    await h.bridge.handleMessage(chat, '/workspace 1')
    await h.bridge.handleMessage(chat, '/use 1')
  }
  for (const [index, chat] of chats.entries()) {
    await h.bridge.handleMessage(chat, '', 'file', {
      fileId: `concurrent-${index}`,
      fileName: `concurrent-${index}.txt`,
      fileSize: 16,
      mimeType: 'text/plain',
      mediaKind: 'document',
    })
  }

  await waitFor(() => started.length === 2, 'two transfers did not start')
  await wait(30)
  assert.deepEqual(started, ['concurrent-0', 'concurrent-1'])
  assert.equal(maximum, 2)
  gate.resolve()
  await waitFor(() => dsh.promptCalls.length === 3 && uploads === 3, 'queued transfer did not finish')
  assert.deepEqual(started, ['concurrent-0', 'concurrent-1', 'concurrent-2'])
  assert.equal(maximum, 2)
  assert.equal(active, 0)
  assert.equal(h.sent.some(message => message.text.includes('⚠️ 处理失败')), false)
})

test('outbound turn file uploads obey the shared transfer concurrency limit', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tg-outbound-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = ['one.txt', 'two.txt', 'three.txt']
  for (const name of files) await writeFile(path.join(dir, name), `content:${name}`)
  const gate = deferred()
  const started = []
  let active = 0
  let maximum = 0
  let uploadNumber = 0
  const dsh = new FakeDsh()
  dsh.environments.set('env-a', dir)
  dsh.environments.set('env-b', dir)
  const fileBySession = new Map([
    ['s-a1', files[0]],
    ['s-a2', files[1]],
    ['s-b1', files[2]],
  ])
  dsh.waitImpl = async request => {
    uploadNumber += 1
    const seq = (dsh.seqBySession.get(request.sessionId) ?? 0) + uploadNumber
    dsh.seqBySession.set(request.sessionId, seq)
    const file = fileBySession.get(request.sessionId)
    return {
      reason: 'idle',
      state: { cursor: seq, running: false, pendingInput: [] },
      output: {
        truncated: false,
        records: [assistantRecord(seq, `已完成：[文件](<${path.join(dir, file)}>)`)],
      },
    }
  }
  const chats = ['42', '43', '44']
  const h = makeHarness(dsh, {
    allowedSet: new Set(chats),
    sendDocument: async (chatId, file) => {
      started.push(file.filename)
      active += 1
      maximum = Math.max(maximum, active)
      await gate.promise
      active -= 1
    },
  })
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  await h.bridge.handleMessage('43', '/workspace 1')
  await h.bridge.handleMessage('43', '/use 2')
  await h.bridge.handleMessage('44', '/workspace 2')
  await h.bridge.handleMessage('44', '/use 1')
  for (const chat of chats) await h.bridge.handleMessage(chat, '生成文件')

  await waitFor(() => started.length === 2, 'two outbound files did not start')
  await wait(30)
  assert.equal(started.length, 2)
  assert.equal(maximum, 2)
  gate.resolve()
  await waitFor(() => started.length === 3, 'third outbound file did not start')
  await waitFor(() => chats.every(chat => h.bridge.snapshot(chat).active === false), 'outbound runs did not finish')
  assert.deepEqual([...started].sort(), [...files].sort())
  assert.equal(maximum, 2)
  assert.equal(h.dsh.uploads.length, 0)
})

test('DSH contract fixture: wait output is newest-first and a timeout is reread until idle', async () => {
  const h = makeHarness()
  await h.bridge.handleMessage('42', '/workspace 1')
  await h.bridge.handleMessage('42', '/use 1')
  h.dsh.seqBySession.set('s-a1', 20)
  const waitRequests = []
  let waits = 0
  h.dsh.waitImpl = async request => {
    waitRequests.push(request)
    waits += 1
    if (waits === 1) {
      return {
        reason: 'timeout',
        state: { cursor: 20, active: true, running: true, queue: [], pendingInput: [] },
        output: { records: [assistantRecord(20, '超时中间态不发送')], truncated: false },
      }
    }
    const records = []
    for (let seq = 120; seq >= 20; seq -= 1) records.push(assistantRecord(seq, `第${seq}段`))
    return {
      reason: 'idle',
      state: { cursor: 120, active: true, running: false, queue: [], pendingInput: [] },
      output: {
        records: records.slice(0, 100),
        truncated: true,
      },
    }
  }

  await h.bridge.handleMessage('42', '按真实返回形状验证')
  await waitFor(() => h.sent.some(message => message.text.includes('本轮助手消息超过 100 条')),
    'truncation notice was not sent')
  assert.equal(waits, 2)
  assert.deepEqual(waitRequests, [
    { sessionId: 's-a1', timeoutMs: 30_000, afterSeq: 19, maxMessages: 100 },
    { sessionId: 's-a1', timeoutMs: 30_000, afterSeq: 19, maxMessages: 100 },
  ])
  assert.equal(h.dsh.promptCalls[0].mode, 'queue')
  const expected = Array.from({ length: 100 }, (_, index) => `第${index + 21}段`).join('\n\n')
  assert.ok(h.sent.some(message => message.text === expected))
  assert.equal(h.sent.some(message => message.text.includes('超时中间态不发送')), false)
  await waitFor(() => h.bridge.snapshot('42').active === false)
})
