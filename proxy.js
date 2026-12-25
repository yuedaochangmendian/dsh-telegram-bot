/**
 * A tiny HTTP(S)-proxy CONNECT transport for the Telegram Bot API.
 *
 * Node's built-in fetch does not consult the Windows system proxy. DSH hosts
 * on such networks need an explicit CONNECT tunnel, so this module turns an
 * HTTP(S) proxy URL into a fetch-shaped function without adding a dependency.
 */

import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import tls from 'node:tls'

const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024

function abortError() {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function isSupportedProxyUrl(value) {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

/** Proxy from the launch environment; SOCKS URLs are intentionally not guessed. */
export function environmentProxyUrl(env = process.env) {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const value = env[name]
    if (typeof value === 'string' && value.trim() !== '' && isSupportedProxyUrl(value.trim())) return value.trim()
  }
  return null
}

function normalizeProxyServer(server) {
  let value = server.trim()
  if (value.includes('=')) {
    const entries = Object.fromEntries(value.split(';').map(part => part.split('=').map(item => item.trim())))
    value = entries.https || entries.http || Object.values(entries).find(Boolean) || ''
  }
  if (value === '') return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`
  return isSupportedProxyUrl(value) ? value : null
}

/** Read the current user's Windows system proxy without changing any setting. */
export function readWindowsSystemProxy() {
  return new Promise(resolve => {
    execFile('reg.exe', [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    ], { windowsHide: true, timeout: 4000 }, (error, stdout) => {
      if (error) {
        resolve(null)
        return
      }
      const text = String(stdout)
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)
      const server = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(text)?.[1]
      resolve(enabled && server ? normalizeProxyServer(server) : null)
    })
  })
}

/** Resolve the effective proxy unless the plugin configuration overrides it. */
export async function resolveAutoProxyUrl() {
  const environment = environmentProxyUrl()
  if (environment) return environment
  if (process.platform === 'win32') return readWindowsSystemProxy()
  return null
}

function openTunnel({ proxy, targetHost, targetPort, signal }) {
  const proxyModule = proxy.protocol === 'https:' ? https : http
  const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80))
  const auth = proxy.username || proxy.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : null
  return new Promise((resolve, reject) => {
    let settled = false
    const request = proxyModule.request({
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        host: `${targetHost}:${targetPort}`,
        'proxy-connection': 'keep-alive',
        ...(auth ? { 'proxy-authorization': auth } : {}),
      },
      ...(signal ? { signal } : {}),
    })

    const finish = (error, socket) => {
      if (settled) {
        socket?.destroy()
        return
      }
      settled = true
      request.off('connect', onConnect)
      request.off('response', onResponse)
      request.off('error', onError)
      request.off('timeout', onTimeout)
      if (error) reject(error)
      else resolve(socket)
    }
    const onConnect = (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        finish(new Error(`代理服务器拒绝 CONNECT（HTTP ${response.statusCode}）。`))
        return
      }
      if (head?.length) socket.unshift(head)
      finish(null, socket)
    }
    const onResponse = response => {
      response.resume()
      finish(new Error(`代理服务器不支持 CONNECT（HTTP ${response.statusCode}）。`))
    }
    const onError = error => finish(error)
    const onTimeout = () => {
      request.destroy()
      finish(new Error('连接代理服务器超时。'))
    }

    request.on('connect', onConnect)
    request.on('response', onResponse)
    request.on('error', onError)
    request.on('timeout', onTimeout)
    request.setTimeout(12000)
    request.end()
  })
}

function upgradeToTls(socket, host, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      socket.destroy()
      reject(abortError())
      return
    }
    const secureSocket = tls.connect({
      socket,
      ...(isIP(host) === 0 ? { servername: host } : {}),
      ALPNProtocols: ['http/1.1'],
    })
    let settled = false
    const onConnected = () => {
      if (settled) return
      settled = true
      secureSocket.off('error', onError)
      signal?.removeEventListener('abort', onAbort)
      resolve(secureSocket)
    }
    const onError = error => {
      if (settled) return
      settled = true
      secureSocket.off('secureConnect', onConnected)
      signal?.removeEventListener('abort', onAbort)
      secureSocket.destroy()
      reject(error)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      secureSocket.off('secureConnect', onConnected)
      secureSocket.off('error', onError)
      secureSocket.destroy()
      reject(abortError())
    }
    secureSocket.once('secureConnect', onConnected)
    secureSocket.once('error', onError)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Collect one response body while enforcing an optional byte limit.
 * Exported for transport-level tests; the limit is applied before concatenation.
 */
export function collectResponseBuffer(response, maxBytes = DEFAULT_MAX_RESPONSE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const limit = Number(maxBytes)
    let total = 0
    let failed = false
    response.on('data', chunk => {
      if (failed) return
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += part.length
      if (Number.isFinite(limit) && limit > 0 && total > limit) {
        failed = true
        const error = new Error('代理响应超过大小上限。')
        error.code = 'response_too_large'
        response.destroy(error)
        return
      }
      chunks.push(part)
    })
    response.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks))
    })
    response.on('error', reject)
  })
}

function requestThroughSocket({ socket, target, method, headers, body, signal, maxBytes }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      socket.destroy()
      reject(abortError())
      return
    }
    const payload = body === undefined || body === null
      ? null
      : Buffer.isBuffer(body) ? body : Buffer.from(String(body))
    const outboundHeaders = {}
    for (const [name, value] of Object.entries(headers || {})) outboundHeaders[name] = value
    outboundHeaders.host = target.host
    outboundHeaders.connection = 'close'
    outboundHeaders['accept-encoding'] = 'identity'
    if (payload) outboundHeaders['content-length'] = String(payload.length)

    // A one-request Agent is what makes Node.js use our already-established
    // TLS socket. Passing only `createConnection` alongside `agent: false`
    // silently uses the built-in Agent instead and tries a direct connection.
    const agent = new http.Agent({ keepAlive: false })
    agent.createConnection = () => socket
    const request = http.request({
      hostname: target.hostname,
      port: Number(target.port || 443),
      path: `${target.pathname}${target.search}`,
      method,
      headers: outboundHeaders,
      agent,
      ...(signal ? { signal } : {}),
    }, response => {
      collectResponseBuffer(response, maxBytes).then(raw => {
        const contentType = response.headers['content-type']
        const contentLength = response.headers['content-length']
        const status = response.statusCode ?? 0
        resolve({
          ok: status >= 200 && status < 300,
          status,
          headers: {
            get(name) {
              const key = String(name).toLowerCase()
              if (key === 'content-type') return contentType ?? null
              if (key === 'content-length') return contentLength ?? null
              return null
            },
          },
          json: async () => {
            try {
              return JSON.parse(raw.toString('utf8'))
            } catch {
              return null
            }
          },
          arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
        })
      }, reject)
    })
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

/**
 * Build a fetch-shaped transport that sends HTTPS requests through an HTTP(S)
 * CONNECT proxy. Errors deliberately omit the proxy URL, which may hold
 * credentials.
 * @param {string} proxyUrl
 */
export function createProxyFetch(proxyUrl) {
  let proxy
  try {
    proxy = new URL(proxyUrl)
  } catch {
    throw new Error('proxyUrl 不是有效的代理地址。')
  }
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
    throw new Error('proxyUrl 仅支持 http:// 或 https:// 代理。')
  }
  if (proxy.hostname === '') throw new Error('proxyUrl 缺少主机名。')

  return async function proxyFetch(url, init = {}) {
    const signal = init.signal
    if (signal?.aborted) throw abortError()
    const target = new URL(url)
    if (target.protocol !== 'https:') throw new Error('代理传输仅支持 HTTPS 目标。')
    let tunnel = null
    try {
      tunnel = await openTunnel({ proxy, targetHost: target.hostname, targetPort: Number(target.port || 443), signal })
      const socket = await upgradeToTls(tunnel, target.hostname, signal)
      return await requestThroughSocket({
        socket,
        target,
        method: init.method || 'POST',
        headers: init.headers || {},
        body: init.body,
        signal,
        maxBytes: init.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
      })
    } catch (error) {
      tunnel?.destroy()
      if (signal?.aborted || error?.name === 'AbortError') throw abortError()
      throw error
    }
  }
}
