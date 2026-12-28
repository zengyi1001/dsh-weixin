import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/migrate-im-sessions.mjs', import.meta.url))

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh migration '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'storages')
  mkdirSync(dir)
  const file = join(dir, 'im_sessions.json')
  const sessions = {}
  for (const key of ['weixin', 'qq']) {
    sessions[key] = {
      key, owner: 'im', sessionId: key + '-id', generation: 1, createdAt: 1, lastActiveAt: 2,
      composition: { agentPreset: 'standard', cwd: '/', provider: 'p', model: 'm' },
      bindings: [{ chat: key + '|chat', home: true, writable: true }], meta: { note: '保留' },
    }
  }
  const deliveries = { a: { session: 'qq-id', delivery: { id: 'a', content: [], mode: 'steer' }, createdAt: 1, admitted: false } }
  const resets = { b: { replaced: 'old', fromGeneration: 0, createdAt: 1 } }
  const data = { unit: { name: 'im_sessions', version: 1 }, global: null, tables: { sessions, deliveries, resets } }
  function run(args = ['--apply'], input = 'YES\n') {
    return spawnSync(process.execPath, [script, '--home', home, ...args], { input, encoding: 'utf8', timeout: 5000 })
  }
  return { dir, file, data, run }
}

test('offline conversion preserves session identities, pending deliveries, resets and byte-exact backup', t => {
  const { file, dir, data, run } = fixture(t)
  const before = JSON.stringify(data, null, 2)
  writeFileSync(file, before)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const files = readdirSync(dir)
  assert.equal(files.length, 2)
  assert.equal(readFileSync(join(dir, files.find(f => f.endsWith('.v1.bak'))), 'utf8'), before)
  data.unit.version = 2
  for (const s of Object.values(data.tables.sessions)) {
    s.chat = s.bindings[0].chat
    delete s.bindings
  }
  const after = readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(after), data)
  assert.equal(run().status, 0)
  assert.deepEqual(readdirSync(dir), files)
  assert.equal(readFileSync(file, 'utf8'), after)
})

test('missing file, preview and cancellation never write', t => {
  const { file, dir, data, run } = fixture(t)
  assert.equal(run().status, 0)
  assert.deepEqual(readdirSync(dir), [])
  const before = JSON.stringify(data)
  writeFileSync(file, before)
  assert.equal(run([]).status, 0)
  assert.equal(run(['--apply'], 'no\n').status, 0)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.deepEqual(readdirSync(dir), ['im_sessions.json'])
})

test('unsafe bindings, malformed records and unknown versions stop the whole migration', t => {
  const { file, dir, data, run } = fixture(t)
  const cases = [
    s => s.bindings.push({ ...s.bindings[0], chat: 'other' }),
    s => { s.bindings = [] },
    s => { s.bindings[0].writable = false },
    s => { s.bindings[0].home = false },
    s => { s.bindings[0].thread = 'thread' },
    s => { s.chat = 'existing' },
    (_, d) => { d.unit.version = 3 },
    (_, d) => { d.unit.name = 'other' },
    (_, d) => { delete d.tables.deliveries.a.delivery.id },
    (_, d) => { d.tables.resets.b = null },
  ]
  const inputs = cases.map(change => {
    const copy = structuredClone(data)
    change(copy.tables.sessions.qq, copy)
    return JSON.stringify(copy)
  })
  for (const input of [...inputs, '{bad json']) {
    writeFileSync(file, input)
    assert.equal(run().status, 1)
    assert.equal(readFileSync(file, 'utf8'), input)
    assert.deepEqual(readdirSync(dir), ['im_sessions.json'])
  }
})

test('another migration lock prevents writes and is left intact', t => {
  const { file, data, run } = fixture(t)
  const lock = file + '.migration.lock'
  writeFileSync(file, JSON.stringify(data))
  writeFileSync(lock, 'busy')
  assert.equal(run().status, 1)
  assert.equal(readFileSync(lock, 'utf8'), 'busy')
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(data))
})
