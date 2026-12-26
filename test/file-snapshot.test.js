import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { takeFileSnapshot } from '../file-snapshot.js'

async function scratch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-telegram-snapshot-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, source: path.join(dir, 'source.txt'), scratchDir: path.join(dir, 'snapshots') }
}

test('File snapshot keeps a frozen copy, cleans up, and respects cancellation', async t => {
  const { source, scratchDir } = await scratch(t)
  await writeFile(source, 'first-version')
  const snapshot = await takeFileSnapshot(source, { directory: scratchDir })
  const bytes = snapshot.path
  assert.equal(snapshot.size, 13)
  await writeFile(source, 'changed-version')
  assert.equal(await readFile(bytes, 'utf8'), 'first-version')
  await Promise.all([snapshot.dispose(), snapshot.dispose()])
  await assert.rejects(access(bytes))
  assert.equal(await readFile(source, 'utf8'), 'changed-version')
  await assert.rejects(takeFileSnapshot(source, { directory: scratchDir, signal: AbortSignal.abort() }), error => error.name === 'AbortError')
})

test('File snapshot enforces byte ceiling and rejects missing or over-limit sources', async t => {
  const { dir, source, scratchDir } = await scratch(t)
  await writeFile(source, '12345')
  await assert.rejects(takeFileSnapshot(source, { directory: scratchDir, maxBytes: 4 }), error => error.code === 'file_too_large')
  await assert.rejects(takeFileSnapshot(path.join(dir, 'missing.txt'), { directory: scratchDir }), error => error.code === 'file_unavailable')
})

test('File snapshot rejects edits, rewrites, truncation, and path replacement during copy', async t => {
  for (const phase of ['before', 'after']) {
    const { source, scratchDir } = await scratch(t)
    const content = 'AAAABBBB'.repeat(12000)
    await writeFile(source, content)
    await assert.rejects(takeFileSnapshot(source, {
      directory: scratchDir,
      [phase === 'before' ? 'beforeEachWrite' : 'afterWrite']: async () => writeFile(source, 'WXYZ1234'.repeat(12000)),
    }), error => error.code === 'file_changed', phase)
    assert.deepEqual(await readdir(scratchDir), [], phase)
  }
  const { source, scratchDir, dir } = await scratch(t)
  await writeFile(source, 'original-stable-bytes')
  let count = 0
  await assert.rejects(takeFileSnapshot(source, {
    directory: scratchDir,
    beforeEachWrite: async file => {
      if (count++ > 0) return
      await writeFile(path.join(dir, 'replacement.txt'), 'replacement-same-bytes'.slice(0, (await readFile(file, 'utf8')).length))
      await rename(path.join(dir, 'replacement.txt'), file)
    },
  }), error => ['file_changed', 'file_unavailable'].includes(error.code))
  assert.deepEqual(await readdir(scratchDir), [])
})
