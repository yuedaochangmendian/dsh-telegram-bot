/**
 * Per-chat queue, admission, and steering state for TelegramBridge.
 *
 * Keeping the transitions here makes it harder for the bridge to accidentally
 * combine stale admission, finishing, and steering counters. The bridge still
 * owns the asynchronous prompt work; this class only owns the state machine.
 */
export class ChatQueue {
  #items = []
  #running = false
  #activeSessionId = null
  #finishing = false
  #admitted = false
  #admission = null
  #steering = 0
  #steerPromises = new Set()
  #steerEpoch = 0

  get pending() {
    return this.#items.length
  }

  get active() {
    return this.#running
  }

  get activeSessionId() {
    return this.#activeSessionId
  }

  get finishing() {
    return this.#finishing
  }

  get admitted() {
    return this.#admitted
  }

  get steering() {
    return this.#steering
  }

  get steerEpoch() {
    return this.#steerEpoch
  }

  enqueue(item, limit) {
    if (this.#items.length >= limit) return false
    this.#items.push(item)
    return true
  }

  nextItem() {
    return this.#items.shift()
  }

  clearPending() {
    if (this.#items.length === 0) return false
    this.#items.length = 0
    return true
  }

  dispose() {
    this.finishDrain()
    this.#items.length = 0
  }

  start() {
    this.#running = true
  }

  needsAdmission(sessionId) {
    return this.#running && this.#activeSessionId === sessionId
      && !this.#finishing && !this.#admitted && Boolean(this.#admission)
  }

  awaitAdmission() {
    return this.#admission?.promise
  }

  canSteer(sessionId) {
    return this.#running && this.#activeSessionId === sessionId
      && !this.#finishing && this.#admitted
  }

  beginSteer(promise) {
    this.#steering += 1
    this.#steerPromises.add(promise)
  }

  endSteer(promise) {
    if (!this.#steerPromises.delete(promise)) return
    this.#steering = Math.max(0, this.#steering - 1)
  }

  pendingSteerPromises() {
    return [...this.#steerPromises]
  }

  markSteerAccepted() {
    this.#steerEpoch += 1
  }

  beginRun(item) {
    let resolveAdmission
    const promise = new Promise(resolve => { resolveAdmission = resolve })
    this.#admission = { promise, resolve: resolveAdmission }
    this.#admitted = false
    this.#finishing = false
    this.#activeSessionId = item.sessionId
  }

  openAdmission() {
    if (!this.#admission || this.#admitted) return false
    this.#admitted = true
    this.#admission.resolve()
    return true
  }

  requestFinalize() {
    this.#finishing = true
  }

  reopenForWatch() {
    this.#finishing = false
  }

  endRun() {
    this.#admitted = false
    this.#activeSessionId = null
    this.#finishing = false
    const admission = this.#admission
    this.#admission = null
    admission?.resolve()
  }

  finishDrain() {
    this.#running = false
    this.endRun()
  }
}
