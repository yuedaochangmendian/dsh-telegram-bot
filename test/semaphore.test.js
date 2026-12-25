import assert from 'node:assert/strict'
import test from 'node:test'
import { Semaphore } from '../semaphore.js'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

test('Semaphore enforces its limit, hands slots out in order, and ignores duplicate releases', async () => {
  const semaphore = new Semaphore(2)
  const releaseFirst = await semaphore.acquire()
  const releaseSecond = await semaphore.acquire()
  assert.equal(semaphore.active, 2)
  const third = semaphore.acquire()
  const fourth = semaphore.acquire()
  assert.equal(semaphore.active, 2)
  assert.equal(semaphore.waiters.length, 2)

  releaseFirst()
  releaseFirst()
  const releaseThird = await third
  assert.equal(semaphore.active, 2)
  let fourthReady = false
  const gotFourth = fourth.then(release => {
    fourthReady = true
    return release
  })
  await Promise.resolve()
  assert.equal(fourthReady, false)
  assert.equal(semaphore.waiters.length, 1)

  releaseSecond()
  const releaseFourth = await gotFourth
  releaseThird()
  releaseFourth()
  assert.equal(semaphore.active, 0)
  assert.equal(semaphore.waiters.length, 0)
})

test('Semaphore removes an aborted waiter and accepts a new acquirer', async () => {
  const semaphore = new Semaphore(1)
  const release = await semaphore.acquire()
  const controller = new AbortController()
  const waiting = semaphore.acquire(controller.signal)
  controller.abort()
  await assert.rejects(waiting, error => error.name === 'AbortError')
  assert.equal(semaphore.waiters.length, 0)
  assert.equal(semaphore.active, 1)
  release()
  assert.equal(semaphore.active, 0)

  const next = await semaphore.acquire()
  assert.equal(semaphore.active, 1)
  next()
  assert.equal(semaphore.active, 0)
})

test('Semaphore rejects an already aborted signal without taking a slot', async () => {
  const semaphore = new Semaphore(1)
  await assert.rejects(semaphore.acquire(AbortSignal.abort()), error => error.name === 'AbortError')
  assert.equal(semaphore.active, 0)
  assert.equal(semaphore.waiters.length, 0)
})

test('Semaphore skips a queued waiter whose signal aborted before a slot arrived', async () => {
  const semaphore = new Semaphore(1)
  const release = await semaphore.acquire()
  const signal = {
    aborted: false,
    listeners: [],
    addEventListener(type, listener) { if (type === 'abort') this.listeners.push(listener) },
    removeEventListener() {},
  }
  const cancelled = deferred()
  void semaphore.acquire(signal).then(
    () => cancelled.resolve('acquired'),
    error => { cancelled.resolve(error.name) },
  )
  const next = semaphore.acquire()
  signal.aborted = true
  release()
  const nextRelease = await next
  assert.equal(await cancelled.promise, 'AbortError')
  assert.equal(semaphore.active, 1)
  nextRelease()
  assert.equal(semaphore.active, 0)
})
