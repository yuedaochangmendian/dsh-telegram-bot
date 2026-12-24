import assert from 'node:assert/strict'
import test from 'node:test'
import { createProxyFetch, environmentProxyUrl } from '../proxy.js'

test('proxy environment resolution prefers HTTPS and ignores unsupported SOCKS URLs', () => {
  assert.equal(
    environmentProxyUrl({ HTTPS_PROXY: 'http://127.0.0.1:7890', HTTP_PROXY: 'http://127.0.0.1:7891' }),
    'http://127.0.0.1:7890',
  )
  assert.equal(environmentProxyUrl({ https_proxy: 'http://proxy.local:8080' }), 'http://proxy.local:8080')
  assert.equal(environmentProxyUrl({ ALL_PROXY: 'socks5://127.0.0.1:1080' }), null)
  assert.equal(environmentProxyUrl({ HTTPS_PROXY: 'not a proxy' }), null)
  assert.equal(environmentProxyUrl({}), null)
})

test('proxy transport rejects invalid configuration without exposing credentials', () => {
  assert.throws(() => createProxyFetch('socks5://127.0.0.1:1080'), /http:\/\/ 或 https:\/\//)
  assert.throws(() => createProxyFetch('not-a-url'), /不是有效/)
})
