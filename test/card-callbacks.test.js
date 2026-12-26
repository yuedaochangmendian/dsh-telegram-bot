import assert from 'node:assert/strict'
import test from 'node:test'
import { ChoiceCards } from '../callback-cards.js'

function refusalCode(cards, chat, data) {
  const { option, code } = cards.claim(chat, data)
  return code ?? option.id
}

test('ChoiceCards binds presses to one displayed generation and rejects reuse', () => {
  const cards = new ChoiceCards({ now: () => 100 })
  try {
    const first = cards.publish('42', 'workspaces', [{ id: 'one' }, { id: 'two' }])
    assert.match(first.callback(1), /^v2:[0-9a-f-]{36}:1$/)
    assert.equal(refusalCode(cards, '43', first.callback(1)), 'choice_invalid')
    const second = cards.publish('42', 'workspaces', [{ id: 'other' }])
    assert.equal(refusalCode(cards, '42', first.callback(1)), 'choice_invalid')
    assert.equal(refusalCode(cards, '42', second.callback(3)), 'choice_expired')
    assert.equal(refusalCode(cards, '42', 'not-valid'), 'choice_invalid')
    const claim = cards.claim('42', second.callback(0))
    assert.deepEqual(claim.option, { id: 'other' })
    cards.settle(claim.card.nonce)
    assert.equal(refusalCode(cards, '42', second.callback(0)), 'choice_invalid')
    cards.settle(claim.card.nonce)
    const third = cards.publish('42', 'workspaces', [{ id: 'third' }])
    assert.equal(cards.claim('42', third.callback(0)).option.id, 'third')
  } finally { cards.dispose() }
})

test('ChoiceCards blocks concurrent presses and ignores stale or refresh callbacks', () => {
  const cards = new ChoiceCards({ now: () => 100 })
  try {
    const current = cards.publish('42', 'sessions', [{ id: 's1' }, { id: 's2' }])
    const claimed = cards.claim('42', current.callback(0))
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = cards.publish('42', 'sessions', [{ id: 'new' }])
      assert.equal(refusalCode(cards, '42', current.callback(1)), 'choice_expired')
      assert.deepEqual(cards.claim('42', next.callback(0)).option, { id: 'new' })
    }
    cards.settle(claimed.card.nonce)
    assert.equal(refusalCode(cards, '42', current.callback(0)), 'choice_invalid')
    assert.equal(refusalCode(cards, '42', current.callback(1)), 'choice_invalid')
    const replacement = cards.publish('42', 'sessions', [{ id: 's3' }])
    assert.equal(cards.claim('42', replacement.callback(0)).option.id, 's3')
  } finally { cards.dispose() }
})

test('ChoiceCards expires unclaimed choices; a claimed operation settles independently of the timer', () => {
  let now = 0
  const cards = new ChoiceCards({ now: () => now, ttlMs: 30 })
  const first = cards.publish('42', 'workspaces', [{ id: 'one' }])
  const claim = cards.claim('42', first.callback(0))
  now = 50
  assert.equal(refusalCode(cards, '42', first.callback(0)), 'choice_expired')
  assert.deepEqual(claim.option, { id: 'one' })
  cards.settle(claim.card.nonce)
  const other = cards.publish('42', 'workspaces', [{ id: 'two' }])
  assert.equal(refusalCode(cards, '43', other.callback(0)), 'choice_invalid')
  cards.dispose()
  assert.equal(refusalCode(cards, '42', other.callback(0)), 'choice_invalid')
})
