import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { Journal } from '../lib/im/src/im/journal.js'
import { Delivery } from '../lib/im/src/im/delivery.js'

function msg(id, text = id) {
  return {
    message_id: id,
    context_token: 'ctx' + id,
    from_user_id: 'owner',
    message_type: 1,
    item_list: [text === null ? { type: 2 } : { type: 1, text_item: { text } }],
  }
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wx-journal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'inbox.sqlite')
}
function take(j, ...args) {
  const batch = j.take(...args)
  if (batch && typeof batch === 'object') j.freeze(batch)
  return batch
}
const ids = (b) => b.originals.map((m) => m.message_id)
async function until(ready, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (ready()) return
    await sleep(10)
  }
  assert.fail('timeout')
}

test('accept persists originals and cursor atomically, de-duplicates IDs, pending excludes frozen work', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  assert.deepEqual(
    j.accept([msg('a'), msg('b')], 'one', 1000).map((m) => m.message_id),
    ['a', 'b'],
  )
  assert.deepEqual(
    j.accept([msg('a'), msg('c')], 'two', 1100).map((m) => m.message_id),
    ['c'],
  )
  assert.equal(j.cursor, 'two')
  assert.deepEqual(
    j.pending(1).map((m) => m.message_id),
    ['a'],
  )
  const b = take(j, 200, 1300)
  assert.deepEqual(ids(b), ['a', 'b', 'c'])
  assert.deepEqual(j.pending(), [])
})

test('debounce accepts per-kind windows and zero disables it', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('a', null)], undefined, 1000)
  assert.equal(take(j, 800, 5000), 2000)
  assert.deepEqual(ids(take(j, 0, 5000)), ['a'])
})

test('slash commands are standalone FIFO boundaries and absolute paths are ordinary text', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('a'), msg('b', '/new B'), msg('c', '/tmp/path'), msg('d')], undefined, 1000)
  assert.deepEqual(ids(take(j, 500, 1000)), ['a'])
  j.admitted('a')
  assert.deepEqual(ids(take(j, 500, 1600)), ['b'])
  j.admitted('b')
  assert.deepEqual(ids(take(j, 500, 2000)), ['c', 'd'])
})

test('frozen group is stable across restart and duplicate delivery does not replay completed IDs', (t) => {
  const path = temp(t)
  let j = new Journal(path, 'owner', 'bot', 'old')
  j.accept([msg('a'), msg('b')], 'new', 1000)
  assert.deepEqual(ids(take(j, 100, 1100)), ['a', 'b'])
  j.close()
  assert.equal(statSync(path).mode & 0o777, 0o600)
  j = new Journal(path, 'owner', 'bot')
  assert.equal(j.cursor, 'new')
  assert.deepEqual(ids(take(j, 0, 5000)), ['a', 'b'])
  j.admitted('b')
  j.accept([msg('a'), msg('b'), msg('c')], 'last', 6000)
  assert.deepEqual(ids(take(j, 0, 6000)), ['c'])
  j.close()
  const db = new DatabaseSync(path, { readOnly: true })
  assert.equal(Number(db.prepare("SELECT count(*) n FROM inbox WHERE state='done'").get().n), 2)
  db.close()
})

test('delivery invokes warm and retries the same frozen batch without waiting on agent status', async (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  const seen = []
  let attempts = 0
  const q = new Delivery(j, 15, {
    warm: (ms) => seen.push(...ms.map((m) => m.message_id)),
    prepare: async (b) => ({
      batch: b,
      send: async () => {
        attempts++
        if (attempts === 1) {
          assert.deepEqual(ids(b), ['a', 'b'])
          throw Error('transient')
        }
        seen.push(ids(b).join(','))
      },
    }),
    failed: assert.fail,
    retry: () => {},
  })
  t.after(async () => {
    await q.stop()
    j.close()
  })
  q.accept([msg('a'), msg('b')], 'c')
  // Allow for the initial debounce, the 2 s retry delay and CI scheduling.
  await until(() => attempts === 2 && j.count === 0, 5000)
  assert.deepEqual(seen, ['a', 'b', 'a,b'])
})

test('old journal columns remain readable', (t) => {
  const path = temp(t)
  const db = new DatabaseSync(path)
  db.exec(
    "CREATE TABLE checkpoint (singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, bot TEXT, cursor TEXT, burst INTEGER); INSERT INTO checkpoint VALUES(1,'owner','bot','kept',4); CREATE TABLE inbox (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, payload TEXT, kind TEXT, arrived INTEGER, groupId TEXT, burst INTEGER, state TEXT); CREATE TABLE resources (id TEXT PRIMARY KEY, size INTEGER, mime TEXT, expiresAt INTEGER, digest TEXT); CREATE TABLE replies (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, token TEXT); INSERT INTO replies VALUES(1,'old','old-token');",
  )
  db.close()
  const j = new Journal(path, 'owner', 'bot')
  t.after(() => j.close())
  assert.equal(j.cursor, 'kept')
  assert.equal(j.replyToken('old'), 'old-token')
})

test('zero disables merging even for text, voice and media from a single poll', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('a'), msg('b'), msg('c', null), { ...msg('d'), item_list: [{ type: 3 }] }], 'new', 1000)
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.deepEqual(ids(take(j, 0, 1000)), [id])
    j.admitted(id)
  }
})

test('restart during debounce preserves elapsed time, originals and cursor', (t) => {
  const path = temp(t)
  let j = new Journal(path, 'owner', 'bot')
  j.accept([msg('a', null)], 'one', 1000)
  assert.equal(take(j, 3500, 2000), 5000)
  j.close()
  j = new Journal(path, 'owner', 'bot')
  t.after(() => j.close())
  assert.equal(j.cursor, 'one')
  assert.equal(take(j, 3500, 3000), 4000)
  j.accept([msg('a', null), msg('b')], 'two', 4000)
  assert.equal(take(j, 3500, 4100), 3400)
  assert.deepEqual(ids(take(j, 3500, 7500)), ['a', 'b'])
})

test('failed checkpoint rolls back the whole poll', (t) => {
  const path = temp(t),
    j = new Journal(path, 'owner', 'bot', 'old')
  t.after(() => j.close())
  const db = new DatabaseSync(path)
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON checkpoint BEGIN SELECT RAISE(ABORT,'storage failure'); END;")
  db.close()
  assert.throws(() => j.accept([msg('a')], 'new'), /storage failure/)
  assert.equal(j.count, 0)
  assert.equal(j.cursor, 'old')
})

test('slash boundaries remain FIFO while an earlier delivery is blocked', async (t) => {
  const j = new Journal(':memory:', 'owner', 'bot'),
    seen = []
  const gate = Promise.withResolvers()
  const q = new Delivery(j, 10, {
    prepare: async (b) => ({
      batch: b,
      send: async () => {
        seen.push(ids(b))
        if (b.id === 'a') await gate.promise
      },
    }),
    failed: assert.fail,
    retry: assert.fail,
  })
  t.after(async () => {
    gate.resolve()
    await q.stop()
    j.close()
  })
  q.accept([msg('a')])
  await until(() => seen.length === 1)
  q.accept([msg('b'), msg('stop', '/stop'), msg('c')])
  await sleep(30)
  assert.deepEqual(seen, [['a']])
  gate.resolve()
  await until(() => j.count === 0)
  assert.deepEqual(seen.slice(1), [['b'], ['stop'], ['c']])
})

test('continuous input respects the maximum window and voice uses its own delay', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([{ ...msg('a'), item_list: [{ type: 3 }] }], undefined, 1000)
  assert.equal(take(j, 3500, 1000), 3000)
  j.accept([msg('b')], undefined, 3000)
  assert.deepEqual(ids(take(j, 3500, 4000, { maxDebounceMs: 3000 })), ['a', 'b'])
})

test('journal rejects other senders, groups and reopening with a different identity', (t) => {
  const path = temp(t)
  const j = new Journal(path, 'owner', 'bot')
  j.accept([{ ...msg('a'), from_user_id: 'other' }, { ...msg('b'), group_id: 'room' }, msg('c')])
  assert.deepEqual(ids(take(j, 0)), ['c'])
  j.close()
  assert.throws(() => new Journal(path, 'other', 'bot'), /不匹配/)
  assert.throws(() => new Journal(path, 'owner', 'other'), /不匹配/)
})

test('legacy waiting events stay admitted and legacy controls remain queued in FIFO order', (t) => {
  const path = temp(t)
  const j = new Journal(path, 'owner', 'bot')
  j.accept([msg('a'), msg('b', '/stop')])
  j.close()
  const db = new DatabaseSync(path)
  db.exec("UPDATE inbox SET state='waiting' WHERE id='a'; UPDATE inbox SET kind='control' WHERE id='b'")
  db.close()
  const reopened = new Journal(path, 'owner', 'bot')
  t.after(() => reopened.close())
  assert.deepEqual(ids(reopened.take(0)), ['b'])
})

test('reply lookup survives restart and expires by age, not traffic', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  const path = temp(t)
  let j = new Journal(path, 'owner', 'bot', '', 60000, [['legacy', 'old']])
  j.accept(Array.from({ length: 129 }, (_, i) => msg(String(i + 1))))
  while (j.count) j.admitted(take(j, 0).id)
  j.close()
  j = new Journal(path, 'owner', 'bot', '', 60000)
  t.after(() => j.close())
  assert.equal(j.replyToken('legacy'), 'old')
  assert.equal(j.replyToken('1'), 'ctx1')
  assert.equal(j.replyToken(), 'ctx129')
  t.mock.timers.tick(60000)
  assert.equal(j.replyToken('1'), undefined)
  assert.equal(j.replyToken(), undefined)
})

test('size-selected prefix survives restart and leaves the suffix queued', (t) => {
  const path = temp(t)
  let j = new Journal(path, 'owner', 'bot')
  j.accept([msg('a'), msg('b'), msg('c')], 'ok', 1000)
  const candidate = j.take(100, 1500)
  assert.equal(candidate.frozen, false)
  assert.equal(j.pending().length, 3)
  j.freeze({ ...candidate, id: 'b', originals: candidate.originals.slice(0, 2) })
  j.close()
  j = new Journal(path, 'owner', 'bot')
  t.after(() => j.close())
  const replay = j.take(0)
  assert.equal(replay.frozen, true)
  assert.deepEqual(ids(replay), ['a', 'b'])
  j.admitted(replay.id)
  assert.deepEqual(ids(j.take(0)), ['c'])
})
