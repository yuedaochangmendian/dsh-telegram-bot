import assert from 'node:assert/strict'
import test from 'node:test'
import { ChatQueue } from '../chat-queue.js'

test('ChatQueue bounds pending items and drains without admitting them', () => {
  const queue = new ChatQueue()
  assert.equal(queue.active, false)
  assert.equal(queue.pending, 0)
  assert.equal(queue.enqueue({ id: 1 }, 2), true)
  assert.equal(queue.enqueue({ id: 2 }, 2), true)
  assert.equal(queue.enqueue({ id: 3 }, 2), false)
  assert.equal(queue.pending, 2)
  assert.deepEqual(queue.nextItem(), { id: 1 })
  queue.start()
  queue.beginRun({ sessionId: 's-1' })
  assert.equal(queue.needsAdmission('s-1'), true)
  assert.equal(queue.needsAdmission('s-2'), false)
  assert.equal(queue.canSteer('s-1'), false)
  assert.equal(queue.openAdmission(), true)
  assert.equal(queue.openAdmission(), false)
  assert.equal(queue.admitted, true)
  assert.equal(queue.canSteer('s-1'), true)
  assert.equal(queue.needsAdmission('s-1'), false)
  assert.equal(queue.clearPending(), true)
  assert.equal(queue.clearPending(), false)
  queue.endRun()
  assert.equal(queue.active, true)
  assert.equal(queue.activeSessionId, null)
  assert.equal(queue.admitted, false)
  queue.finishDrain()
  assert.equal(queue.active, false)
})

test('ChatQueue admission resolves once an accepted prompt opens it', async () => {
  const queue = new ChatQueue()
  queue.start()
  queue.beginRun({ sessionId: 's-1' })
  let admitted = false
  const pending = queue.awaitAdmission().then(() => { admitted = true })
  await Promise.resolve()
  assert.equal(admitted, false)
  assert.equal(queue.openAdmission(), true)
  await pending
  assert.equal(admitted, true)
  assert.equal(queue.canSteer('s-1'), true)
})

test('ChatQueue tracks completed steers, accepted epochs, and finalization', async () => {
  const queue = new ChatQueue()
  queue.start()
  queue.beginRun({ sessionId: 's-1' })
  queue.openAdmission()
  const first = Promise.resolve()
  queue.beginSteer(first)
  assert.equal(queue.steering, 1)
  assert.deepEqual(queue.pendingSteerPromises(), [first])
  assert.equal(queue.endSteer(Promise.resolve()), undefined)
  assert.equal(queue.steering, 1)
  await first
  queue.endSteer(first)
  queue.endSteer(first)
  assert.equal(queue.steering, 0)
  assert.deepEqual(queue.pendingSteerPromises(), [])

  assert.equal(queue.steerEpoch, 0)
  queue.markSteerAccepted()
  assert.equal(queue.steerEpoch, 1)
  queue.requestFinalize()
  assert.equal(queue.finishing, true)
  assert.equal(queue.canSteer('s-1'), false)
  assert.equal(queue.needsAdmission('s-1'), false)
  queue.reopenForWatch()
  assert.equal(queue.finishing, false)
  assert.equal(queue.canSteer('s-1'), true)
})

test('ChatQueue disposal and endRun release an admission waiter', async () => {
  const ending = new ChatQueue()
  ending.start()
  ending.beginRun({ sessionId: 's-1' })
  const waitForEnd = ending.awaitAdmission()
  ending.endRun()
  await waitForEnd
  assert.equal(ending.active, true)
  assert.equal(ending.awaitAdmission(), undefined)

  const disposed = new ChatQueue()
  disposed.start()
  disposed.enqueue({ id: 1 }, 1)
  disposed.beginRun({ sessionId: 's-1' })
  const waitForDispose = disposed.awaitAdmission()
  disposed.dispose()
  await waitForDispose
  assert.equal(disposed.active, false)
  assert.equal(disposed.pending, 0)
  assert.equal(disposed.activeSessionId, null)
})

test('ChatQueue state is read-only from outside the state machine', () => {
  const queue = new ChatQueue()
  assert.throws(() => { queue.active = true }, TypeError)
  assert.throws(() => { queue.pending = 3 }, TypeError)
  assert.throws(() => { queue.steering = 2 }, TypeError)
})
