import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function createReact(snapshot, options = {}) {
  const Fragment = Symbol('Fragment')
  let stateIndex = 0
  const flatten = items => items.flatMap(item => Array.isArray(item) ? flatten(item) : [item])
  return {
    Fragment,
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: flatten(children) }
    },
    useState(initial) {
      const index = stateIndex++
      let value = typeof initial === 'function' ? initial() : initial
      if (index === 0) value = snapshot
      return [value, () => {}]
    },
    useCallback(callback) { return callback },
    useRef(initial) { return { current: initial } },
    useEffect(effect, dependencies) {
      options.onEffect?.(effect, dependencies)
    },
  }
}

function renderTelegram(snapshot, options = {}) {
  let registration
  const storage = { getItem: () => null, setItem: () => {} }
  const sandbox = {
    window: {
      localStorage: storage,
      __ModuleLoader__: { load(definition) { registration = definition } },
    },
    requestAnimationFrame: callback => { callback(); return 1 },
    console,
    AbortController,
  }
  if (options.document !== undefined) sandbox.document = options.document
  if (options.fetch !== undefined) sandbox.fetch = options.fetch
  if (options.setTimeout !== undefined) sandbox.setTimeout = options.setTimeout
  if (options.clearTimeout !== undefined) sandbox.clearTimeout = options.clearTimeout
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })

  const plugin = registration.factory(name => {
    if (name === 'react') return createReact(snapshot, { onEffect: options.onEffect })
    throw new Error(`unexpected client dependency: ${name}`)
  })
  let dictionaries
  let main
  plugin.apply({
    effect(effect) { effect() },
    locale: {
      register(namespace, value) {
        assert.equal(namespace, 'dsh-telegram-bot')
        dictionaries = value
        return () => {}
      },
    },
    slots: {
      inject(name, callback) { return callback() },
      register(definition, component) {
        if (definition.name === 'main') main = component
        return () => {}
      },
    },
  })
  assert.equal(typeof main, 'function')
  return main({ t: key => dictionaries.zh[key] })
}

function descendants(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) descendants(child, predicate, found)
    return found
  }
  if (node.type && typeof node.type !== 'symbol' && predicate(node)) found.push(node)
  for (const child of node.children || []) descendants(child, predicate, found)
  return found
}

function byClass(node, className) {
  return descendants(node, element => String(element.props.className || '').split(/\s+/).includes(className))
}

function text(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  return (node.children || []).map(text).join(' ')
}

function connectedSnapshot(selected) {
  const now = Date.now()
  return {
    ready: true,
    status: 'connected',
    tokenConfigured: true,
    defaultChatId: '424242',
    bot: { id: 7, firstName: 'Example Bot', username: 'example_bot' },
    allowedUserIds: ['424242'],
    messages: [
      { id: 'm1', direction: 'in', text: 'Hello', at: now - 1000, author: 'Alice' },
      { id: 'm2', direction: 'out', text: 'Reply', at: now },
    ],
    stats: { received: 1, sent: 1, ignored: 0 },
    lastSyncAt: now,
    updatedAt: now,
    maxMessageLength: 4096,
    bridge: {
      workspace: selected ? { id: 'w1', title: 'Demo workspace', path: 'E:\\demo' } : null,
      session: selected ? { id: 's1', title: 'Existing conversation', running: true } : null,
      recent: selected ? { messages: [], loading: true, error: false, fetchedAt: null } : null,
      pending: [],
      active: selected,
      totalPending: selected ? 2 : 0,
    },
  }
}

test('connected client puts the chat first and keeps the overview closed by default', () => {
  const tree = renderTelegram(connectedSnapshot(true))
  const shell = byClass(tree, 'tg-shell')[0]
  assert.ok(shell)
  const children = shell.children.filter(child => child && typeof child === 'object')
  assert.deepEqual(children.map(child => child.type), ['header', 'section', 'details'])
  assert.equal(children[0].props.className, 'tg-header')
  assert.match(children[1].props.className, /\btg-chat-card\b/)
  assert.match(children[2].props.className, /\btg-overview\b/)
  assert.equal(children[2].props.open, undefined)
  assert.equal(byClass(children[0], 'tg-kicker').length, 0)
  assert.equal(byClass(children[0], 'tg-subtitle').length, 0)
  assert.equal(byClass(children[0], 'tg-handle').length, 1)

  const strip = byClass(children[1], 'tg-context-strip')
  assert.equal(strip.length, 1)
  assert.match(text(strip[0]), /Telegram 聊天/)
  assert.match(text(strip[0]), /DSH 对话/)
  assert.match(text(strip[0]), /Existing conversation/)
  assert.match(text(strip[0]), /Demo workspace/)
  assert.match(text(strip[0]), /执行中/)

  const overview = children[2]
  assert.equal(byClass(overview, 'tg-bot-card').length, 1)
  assert.equal(byClass(overview, 'tg-bridge-card').length, 1)
  assert.equal(byClass(overview, 'tg-security').length, 1)
  assert.equal(byClass(overview, 'tg-context-grid').length, 1)
  assert.equal(byClass(overview, 'tg-input').length, 1)
  assert.match(text(byClass(overview, 'tg-overview-label')[0]), /连接与概览/)

  const styles = children[0] && tree.children.find(child => child.type === 'style')
  assert.ok(styles)
  assert.match(styles.children[0], /\.tg-chat-card\s*\{[^}]*flex:\s*1 1 0;/s)
  assert.match(styles.children[0], /\.tg-messages\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s)
  assert.doesNotMatch(styles.children[0], /\.tg-messages\s*\{[^}]*max-height:/s)
})

test('unselected bridge shows a compact prompt without crowding the chat header', () => {
  const tree = renderTelegram(connectedSnapshot(false))
  const strip = byClass(tree, 'tg-context-strip')[0]
  assert.ok(strip)
  assert.match(text(strip), /未选择 DSH 对话/)
  assert.equal(byClass(tree, 'tg-chat-card').length, 1)
  assert.equal(byClass(tree, 'tg-overview').length, 1)
  assert.equal(byClass(tree, 'tg-messages').length, 1)
})

test('selected context lists the latest real user and assistant messages', () => {
  const snapshot = connectedSnapshot(true)
  snapshot.bridge.recent = {
    messages: [
      { role: 'user', text: '最近的问题\n第二行', at: 1000 },
      { role: 'assistant', text: '最近的回答', at: 2000 },
    ],
    loading: false,
    error: false,
    fetchedAt: 2000,
  }
  const tree = renderTelegram(snapshot)
  const recent = byClass(tree, 'tg-recent-conversation')
  assert.equal(recent.length, 1)
  assert.equal(recent[0].props.role, 'group')
  assert.equal(recent[0].props['aria-label'], '最近对话')
  const items = byClass(recent[0], 'tg-recent-item')
  assert.equal(items.length, 2)
  assert.match(items[0].props.className, /\btg-recent-item-user\b/)
  assert.match(text(items[0]), /你/)
  assert.match(text(items[0]), /最近的问题/)
  assert.match(items[1].props.className, /\btg-recent-item-assistant\b/)
  assert.match(text(items[1]), /助手/)
  assert.match(text(items[1]), /最近的回答/)
  const userBubble = byClass(items[0], 'tg-recent-bubble')[0]
  assert.equal(userBubble.children[0], '最近的问题\n第二行')
  const userTimes = descendants(items[0], node => node.type === 'time')
  assert.equal(userTimes.length, 1)
  assert.equal(userTimes[0].props.dateTime, '1970-01-01T00:00:01.000Z')
  assert.ok(text(userTimes[0]).length > 0)
  const styles = tree.children.find(child => child.type === 'style').children[0]
  assert.match(styles, /\.tg-recent-bubble\s*\{[^}]*white-space:\s*pre-wrap;/s)
  assert.match(styles, /\.tg-recent-item-user\s*\{[^}]*align-items:\s*flex-end;/s)
  assert.match(styles, /\.tg-recent-item-assistant\s*\{[^}]*align-items:\s*flex-start;/s)
})

test('recent conversation card explains loading, empty, stale, and error states', () => {
  const renderWith = recent => {
    const snapshot = connectedSnapshot(true)
    snapshot.bridge.recent = recent
    return text(byClass(renderTelegram(snapshot), 'tg-recent-conversation')[0])
  }
  assert.match(renderWith({ messages: [], loading: true, error: false, fetchedAt: null }), /正在读取最近对话/)
  assert.match(renderWith({ messages: [], loading: false, error: false, fetchedAt: 1 }), /暂无可显示的文本消息/)
  assert.match(renderWith({ messages: [], loading: false, error: true, fetchedAt: 1 }), /暂时无法读取最近对话/)
  const stale = renderWith({
    messages: [{ role: 'user', text: '上次内容', at: 1 }],
    loading: false,
    error: true,
    fetchedAt: 1,
  })
  assert.match(stale, /暂时无法刷新，以下是上次读取的内容/)
  assert.match(stale, /上次内容/)
})

test('opening the overview keeps the chat layout and reveals the out-of-flow details', () => {
  const tree = renderTelegram(connectedSnapshot(true))
  const styles = tree.children.find(child => child.type === 'style').children[0]
  assert.match(styles, /\.tg-overview\s*\{[^}]*position:\s*relative;[^}]*overflow:\s*visible;/s)
  assert.match(styles, /\.tg-overview-body\s*\{[^}]*position:\s*absolute;[^}]*top:\s*100%;/s)

  const details = byClass(tree, 'tg-overview')[0]
  assert.equal(details.props.className, 'tg-overview')
  let revealed
  details.props.onToggle({
    currentTarget: {
      open: true,
      querySelector(selector) {
        return {
          scrollIntoView(options) {
            revealed = { selector, options }
          },
        }
      },
    },
  })
  assert.equal(revealed.selector, '.tg-overview-body')
  assert.equal(revealed.options.block, 'nearest')
  assert.equal(revealed.options.inline, 'nearest')
})

test('polling pauses while the page is hidden, resumes on visibility, and cancels on cleanup', async () => {
  const listeners = new Set()
  const document = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.delete(listener)
    },
  }
  const setVisibility = hidden => {
    document.hidden = hidden
    document.visibilityState = hidden ? 'hidden' : 'visible'
    for (const listener of [...listeners]) listener()
  }
  let now = 0
  let nextTimerId = 1
  const timers = new Map()
  const fakeSetTimeout = (callback, delay = 0) => {
    const id = nextTimerId++
    timers.set(id, { at: now + Math.max(0, Number(delay) || 0), callback })
    return id
  }
  const fakeClearTimeout = id => { timers.delete(id) }
  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
    await new Promise(resolve => setImmediate(resolve))
  }
  const advance = async ms => {
    now += ms
    for (;;) {
      let chosen = null
      for (const [id, timer] of timers) {
        if (timer.at > now) continue
        if (!chosen || timer.at < chosen[1].at) chosen = [id, timer]
      }
      if (!chosen) break
      timers.delete(chosen[0])
      chosen[1].callback()
      await flush()
    }
    await flush()
  }
  const requests = []
  const fetchImpl = (url, init = {}) => new Promise((resolve, reject) => {
    const request = {
      url,
      init,
      respond: () => resolve({
        ok: true,
        status: 200,
        json: async () => connectedSnapshot(true),
      }),
    }
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {
      name: 'AbortError',
    })), { once: true })
    requests.push(request)
  })
  const effects = []
  renderTelegram(connectedSnapshot(true), {
    document,
    fetch: fetchImpl,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    onEffect: (effect, dependencies) => effects.push({ effect, dependencies }),
  })
  assert.ok(effects.length >= 1)
  const cleanup = effects[0].effect()
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /\/state$/)
  requests[0].respond()
  await flush()
  assert.equal(timers.size, 1)
  assert.equal([...timers.values()][0].at, now + 2500)

  setVisibility(true)
  assert.equal(timers.size, 0)
  await advance(20_000)
  assert.equal(requests.length, 1)

  setVisibility(false)
  await advance(0)
  assert.equal(requests.length, 2)
  cleanup()
  await flush()
  assert.equal(requests[1].init.signal.aborted, true)
  assert.equal(timers.size, 0)
  await advance(20_000)
  assert.equal(requests.length, 2)
})
