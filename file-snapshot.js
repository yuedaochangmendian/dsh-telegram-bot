import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { MAX_TELEGRAM_DOCUMENT_BYTES } from './core.js'

const CHUNK_BYTES = 64 * 1024
function snapshotError(code, message = '文件在交付前发生变化，未发送。') {
  const error = new Error(message)
  error.code = code
  return error
}
function abortError(signal) {
  return signal?.reason instanceof Error
    ? signal.reason : Object.assign(new Error('Aborted'), { name: 'AbortError' })
}
function sameFile(left, right) {
  return left.isFile() && right.isFile() && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs
    && left.dev === right.dev && left.ino === right.ino
}

/**
 * Copy regular-file bytes into one private snapshot. The sender gets only the
 * snapshot, not the caller's original path. A changed source, stale handle,
 * rename or short read is rejected. Snapshots never outlive this delivery.
 */
export async function takeFileSnapshot(filePath, {
  signal,
  directory = path.join(os.tmpdir(), 'dsh-telegram-bot-files'),
  maxBytes = MAX_TELEGRAM_DOCUMENT_BYTES,
  beforeEachWrite = async () => {},
  afterWrite = async () => {},
} = {}) {
  if (signal?.aborted) throw abortError(signal)
  const scratchPath = path.join(directory, `${randomUUID()}.partial`)
  const snapshotPath = scratchPath.replace(/\.partial$/, '.bin')
  let source = null
  let target = null
  let currentPath = scratchPath
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    source = await open(filePath, 'r')
    const initial = await source.stat()
    if (!initial.isFile()) throw snapshotError('file_not_regular')
    if (initial.size > maxBytes) throw snapshotError('file_too_large', '文件超过 50 MB 上传上限，未发送。')
    if (signal?.aborted) throw abortError(signal)
    target = await open(scratchPath, 'wx', 0o600)
    const buffer = Buffer.alloc(CHUNK_BYTES)
    let position = 0
    let last = null
    for (;;) {
      if (signal?.aborted) throw abortError(signal)
      await beforeEachWrite(filePath, position)
      const { bytesRead } = await source.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      if (position + bytesRead > maxBytes) throw snapshotError('file_too_large', '文件超过 50 MB 上传上限，未发送。')
      let written = 0
      while (written < bytesRead) {
        const result = await target.write(buffer, written, bytesRead - written)
        if (result.bytesWritten <= 0) throw snapshotError('file_unavailable')
        written += result.bytesWritten
      }
      last = Buffer.from(buffer.subarray(0, bytesRead))
      position += bytesRead
      await afterWrite(filePath, position)
    }
    if (position !== initial.size) throw snapshotError('file_changed')
    if (signal?.aborted) throw abortError(signal)
    // Check the directory entry after the copy, then open the final path `wx`:
    // replacing the source path while the old handle still returns old bytes is
    // rejected even if size and timestamps match.
    const originalAfter = await source.stat()
    const live = await open(filePath, 'r')
    let liveAfter
    try { liveAfter = await live.stat() } finally { await live.close().catch(() => {}) }
    if (!sameFile(initial, originalAfter) || !sameFile(initial, liveAfter)) throw snapshotError('file_changed')
    if (position > 0 && last !== null) {
      const lastRead = await open(filePath, 'r')
      try {
        const tail = Buffer.allocUnsafe(last.length)
        const result = await lastRead.read(tail, 0, last.length, position - last.length)
        if (result.bytesRead !== last.length || !tail.equals(last)) throw snapshotError('file_changed')
      } finally { await lastRead.close().catch(() => {}) }
    }
    if (signal?.aborted) throw abortError(signal)
    await target.close()
    target = null
    const final = await open(scratchPath, 'r+')
    let finalSize = 0
    try {
      finalSize = (await final.stat()).size
      const tail = Buffer.allocUnsafe(CHUNK_BYTES)
      let offset = finalSize
      const count = last?.length ?? 0
      const result = await final.read(tail, 0, count, offset - count)
      if (result.bytesRead !== count || !tail.subarray(0, count).equals(last ?? Buffer.alloc(0))) {
        throw snapshotError('file_unavailable')
      }
    } finally { await final.close().catch(() => {}) }
    if (finalSize !== position) throw snapshotError('file_unavailable')
    await rename(scratchPath, snapshotPath)
    currentPath = snapshotPath
    let owned = true
    return {
      path: snapshotPath,
      size: position,
      async dispose() {
        if (!owned) return
        owned = false
        await unlink(snapshotPath).catch(() => {})
      },
    }
  } catch (error) {
    const cleanup = await target?.close().then(() => true, () => false)
    if (cleanup || target === null) await unlink(currentPath).catch(() => {})
    if (signal?.aborted) throw abortError(signal)
    if (['file_changed', 'file_too_large', 'file_not_regular'].includes(error?.code)) throw error
    throw snapshotError('file_unavailable', '无法读取文件，未发送。')
  } finally {
    await source?.close().catch(() => {})
  }
}
