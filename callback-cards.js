import { randomUUID } from 'node:crypto'

/**
 * Display-bound, short-lived choices for one chat. A callback is only an
 * identifier: access, freshness and current bindings still decide separately.
 * Completed or busy buttons are never offered again. No retry is queued.
 */
export class ChoiceCards {
  constructor({ now = Date.now, ttlMs = 30 * 60 * 1000 } = {}) {
    this.now = now
    this.ttlMs = ttlMs
    this.cards = new Map()
    this.handles = new WeakSet()
    this.claimed = new WeakSet()
  }

  #purge() {
    const now = this.now()
    for (const [nonce, card] of this.cards) {
      if (card.expiresAt <= now && !this.claimed.has(card)) this.cards.delete(nonce)
    }
  }

  /** The old picker remains visible; this merely prevents an obsolete choice. */
  supersede(chat, kind) {
    let removed = false
    for (const [nonce, card] of this.cards) {
      if (card.chat === chat && card.kind === kind && !this.claimed.has(card)) {
        this.cards.delete(nonce)
        removed = true
      }
    }
    return removed
  }

  publish(chat, kind, options) {
    this.#purge()
    for (const [nonce, card] of this.cards) {
      if (card.chat === chat && card.kind === kind && !this.claimed.has(card)) this.cards.delete(nonce)
    }
    const card = Object.freeze({
      chat, kind, options: Object.freeze(options.map(option => Object.freeze({ id: option.id, ...option }))),
      expiresAt: this.now() + this.ttlMs, nonce: randomUUID(),
    })
    this.cards.set(card.nonce, card)
    const handle = {
      callback: index => `v2:${card.nonce}:${index}`,
      discard: () => { if (!this.claimed.has(card) && this.handles.has(handle)) this.cards.delete(card.nonce) },
    }
    this.handles.add(handle)
    return handle
  }

  claim(chat, data) {
    this.#purge()
    const match = /^v2:([0-9a-f-]{36}):(\d{1,3})$/.exec(data)
    const card = match ? this.cards.get(match[1]) : undefined
    if (!card || card.chat !== chat) return { card: null, option: null, code: 'choice_invalid' }
    if (this.claimed.has(card)) return { card, option: null, code: 'choice_expired' }
    const index = Number(match[2])
    if (this.now() >= card.expiresAt || !card.options[index]) return { card, option: null, code: 'choice_expired' }
    this.claimed.add(card)
    return { card, option: card.options[index], code: null }
  }

  settle(nonce) {
    this.cards.delete(nonce)
  }

  dispose() {
    this.cards.clear()
    this.claimed = new WeakSet()
  }
}
