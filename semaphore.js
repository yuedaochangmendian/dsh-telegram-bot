function abortError() {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

/**
 * Small abort-aware counting semaphore for bounding large file transfers.
 * Slots are transferred directly to the next waiter when released.
 */
export class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, Math.floor(Number(limit) || 1))
    this.active = 0
    this.waiters = []
  }

  acquire(signal) {
    if (signal?.aborted) return Promise.reject(abortError())
    if (this.active < this.limit) {
      this.active += 1
      return Promise.resolve(this.#releaser())
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, onAbort: null }
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter)
          if (index >= 0) this.waiters.splice(index, 1)
          reject(abortError())
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.waiters.push(waiter)
    })
  }

  #releaser() {
    let released = false
    return () => {
      if (released) return
      released = true
      this.#release()
    }
  }

  #release() {
    for (;;) {
      const waiter = this.waiters.shift()
      if (!waiter) {
        this.active = Math.max(0, this.active - 1)
        return
      }
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort)
      }
      if (waiter.signal?.aborted) {
        waiter.reject(abortError())
        continue
      }
      waiter.resolve(this.#releaser())
      return
    }
  }
}
