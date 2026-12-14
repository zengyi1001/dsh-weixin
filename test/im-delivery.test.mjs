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
  const dir = mkdtempSync(join(tmpdir(), 'wx-queue-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'inbox.sqlite')
}
const ids = (batch) => batch.originals.map((m) => m.message_id)
async function until(ready) {
  for (let i = 0; i < 100; i++) {
    if (ready()) return
    await sleep(10)
  }
  assert.fail('timeout')
}

test('image burst renews from last image, caption flushes, IDs survive, isolated command splits', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('1', null)], 'one', false, 1000)
  j.accept([msg('2', null)], 'two', false, 1600)
  assert.equal(j.take(false, 1000, 2000), 5600)
  j.accept([msg('3', '描述'), msg('4', '/echo hi'), msg('5')], 'three', false, 2100)
  assert.deepEqual(ids(j.take(false, 1000, 3100)), ['1', '2', '3'])
  j.admitted('3', false)
  assert.deepEqual(ids(j.take(false, 1000)), ['4'])
  j.admitted('4', false)
  assert.deepEqual(ids(j.take(false, 1000)), ['5'])
})

test('text, attachments and voice reset their own debounce; max wait bounds the first message', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  const attachment = (id, type = 4) => ({ ...msg(id), item_list: [{ type, file_item: { file_name: id } }] })
  const voice = (id) => ({ ...msg(id), item_list: [{ type: 3, voice_item: {} }] })
  j.accept([msg('t1')], undefined, false, 1000)
  const overrides = { attachmentDebounceMs: 4000, voiceDebounceMs: 2000, maxDebounceMs: 15000 }
  assert.equal(j.take(false, 800, 1700, overrides), 100)
  j.accept([msg('t2')], undefined, false, 1750)
  assert.equal(j.take(false, 800, 2000, overrides), 550)
  assert.deepEqual(ids(j.take(false, 800, 3000, overrides)), ['t1', 't2'])
  j.admitted('t2', false)
  j.accept([attachment('a1')], undefined, false, 3000)
  assert.equal(j.take(false, 800, 5000, overrides), 2000)
  j.accept([voice('v1')], undefined, false, 6000)
  assert.equal(j.take(false, 800, 7000, overrides), 1000)
  j.accept([attachment('a2')], undefined, false, 8000)
  assert.deepEqual(ids(j.take(false, 800, 10000, overrides)), ['a1', 'v1'])
  j.admitted('v1', false)
  assert.deepEqual(ids(j.take(false, 800, 10000, { maxDebounceMs: 1500 })), ['a2'])
})

test('default debounce windows are 3500ms for text, 6000ms for attachments, 3000ms for voice, capped at 15000ms', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  const attachment = (id) => ({ ...msg(id), item_list: [{ type: 4, file_item: { file_name: id } }] })
  const voice = (id) => ({ ...msg(id), item_list: [{ type: 3, voice_item: {} }] })

  j.accept([msg('text')], undefined, false, 1000)
  assert.equal(j.take(false, 3500, 4499), 1)
  assert.deepEqual(ids(j.take(false, 3500, 4500)), ['text'])
  j.admitted('text', false)

  j.accept([attachment('file1')], undefined, false, 10000)
  j.accept([attachment('file2')], undefined, false, 15000)
  j.accept([attachment('file3')], undefined, false, 20000)
  j.accept([attachment('file4')], undefined, false, 24000)
  assert.equal(j.take(false, 3500, 24999), 1)
  assert.deepEqual(ids(j.take(false, 3500, 25000)), ['file1', 'file2', 'file3', 'file4'])
  j.admitted('file4', false)

  j.accept([voice('voice')], undefined, false, 20000)
  assert.equal(j.take(false, 3500, 22999), 1)
  assert.deepEqual(ids(j.take(false, 3500, 23000)), ['voice'])
})

test('accept returns newly inserted originals and pending excludes frozen work', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  assert.deepEqual(
    j.accept([msg('a'), msg('b')], undefined, false, 1000).map((m) => m.message_id),
    ['a', 'b'],
  )
  assert.deepEqual(
    j.accept([msg('a'), msg('c')], undefined, false, 1100).map((m) => m.message_id),
    ['c'],
  )
  assert.deepEqual(
    j.pending(1).map((m) => m.message_id),
    ['a'],
  )
  j.take(false, 0)
  assert.deepEqual(
    j.pending().map((m) => m.message_id),
    ['b', 'c'],
  )
})

test('disabled batching preserves individual messages and rejects group and non-owner input', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept(
    [
      { ...msg('x'), group_id: 'g' },
      { ...msg('z'), from_user_id: 'stranger' },
      msg('1', null),
      msg('1'),
      msg('2'),
    ],
    'two',
    true,
  )
  assert.equal(j.count, 2)
  assert.deepEqual(ids(j.take(false, 0)), ['1'])
  j.admitted('1', false)
  assert.deepEqual(ids(j.take(false, 0)), ['2'])
})

test('frozen membership survives restart, admitted turn is never replayed, journal scoped to bot and owner', (t) => {
  const path = temp(t)
  let j = new Journal(path, 'owner', 'bot', 'old')
  j.accept([msg('a'), msg('b')], 'new', true)
  assert.deepEqual(ids(j.take(false, 1000, Date.now() + 10000)), ['a', 'b'])
  j.close()
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.throws(() => new Journal(path, 'other', 'bot'))
  j = new Journal(path, 'owner', 'bot')
  assert.equal(j.cursor, 'new')
  j.accept([msg('b'), msg('c')], 'last', true)
  assert.deepEqual(ids(j.take(false, 1000, Date.now() + 10000)), ['a', 'b'])
  j.admitted('b', true)
  j.close()
  j = new Journal(path, 'owner', 'bot')
  assert.equal(j.waiting, 'b')
  j.finish('b', true)
  j.accept([msg('b')], 'next', false)
  assert.deepEqual(ids(j.take(false, 1000, Date.now() + 10000)), ['c'])
  j.close()
  const db = new DatabaseSync(path, { readOnly: true })
  assert.equal(
    db.prepare("SELECT count(*) n FROM inbox WHERE state='interrupted' AND payload IS NULL").get().n,
    1,
  )
  db.close()
})

test('a checkpoint write failure rolls back originals and stops the queue', async (t) => {
  const path = temp(t)
  const j = new Journal(path, 'owner', 'bot', 'before')
  const db = new DatabaseSync(path)
  db.exec("CREATE TRIGGER broken BEFORE UPDATE ON checkpoint BEGIN SELECT RAISE(ABORT,'disk full'); END")
  db.close()
  let failure
  const q = new Delivery(j, 100, {
    failed: (e) => {
      failure = e
    },
    deliver: async () => assert.fail(),
    retry: assert.fail,
    stage: () => 'idle',
  })
  q.accept([msg('a')], 'after')
  assert.match(failure.message, /disk full/)
  assert.equal(j.cursor, 'before')
  assert.equal(j.count, 0)
  await q.stop()
  j.close()
})

test('in-flight IM turn holds and merges follow-ups while approval and stop bypass it', async (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  let busy = true
  const delivered = []
  const q = new Delivery(j, 100, {
    stage: (id) => (id === 'a' && busy ? 'busy' : 'idle'),
    failed: assert.fail,
    retry: assert.fail,
    deliver: async (b) => {
      delivered.push(ids(b))
    },
  })
  t.after(async () => {
    await q.stop()
    j.close()
  })
  q.accept([msg('a')], 'a')
  await until(() => j.waiting === 'a')
  q.accept([msg('b'), msg('c'), msg('d', '/approve abc'), msg('e'), msg('f'), msg('g', '/stop')], 'g')
  await until(() => delivered.length === 3)
  assert.deepEqual(delivered, [['a'], ['d'], ['g']])
  busy = false
  await until(() => j.count === 0)
  assert.deepEqual(delivered.slice(3), [
    ['b', 'c'],
    ['e', 'f'],
  ])
})

test('unrelated running host turn holds incoming messages, shutdown preserves pending image', async (t) => {
  const path = temp(t)
  const j = new Journal(path, 'owner', 'bot')
  const q = new Delivery(j, 1000, {
    stage: () => 'idle',
    busy: () => true,
    failed: assert.fail,
    retry: assert.fail,
    deliver: async () => assert.fail(),
  })
  q.accept([msg('a', null), msg('b')], 'b')
  await q.stop()
  j.close()
  const resumed = new Journal(path, 'owner', 'bot')
  assert.deepEqual(ids(resumed.take(false, 1000, Date.now() + 10000)), ['a', 'b'])
  resumed.close()
})

test('attachments obey disabled mode, last-message quiet time and the absolute deadline', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('off', null)], undefined, false, 1000)
  assert.deepEqual(ids(j.take(false, 0, 1000)), ['off'])
  j.admitted('off', false)
  j.accept([msg('photo', null)], undefined, false, 2000)
  j.accept([msg('caption')], undefined, false, 5100)
  assert.equal(j.take(false, 1200, 5200), 1100)
  assert.deepEqual(ids(j.take(false, 1200, 6300)), ['photo', 'caption'])
  j.admitted('caption', false)
  for (let i = 0; i < 6; i++) j.accept([msg(String(i), null)], undefined, false, 10000 + i * 3000)
  assert.deepEqual(ids(j.take(false, 1200, 25000)), ['0', '1', '2', '3', '4'])
})

test('busy follow-ups stay together until the cap, including a caption just after idle', (t) => {
  const j = new Journal(':memory:', 'owner', 'bot')
  t.after(() => j.close())
  j.accept([msg('a')], undefined, true, 0)
  j.accept([msg('b', null)], undefined, true, 10000)
  j.accept([msg('c')], undefined, false, 13000)
  j.accept([msg('d')], undefined, false, 15000)
  assert.deepEqual(ids(j.take(false, 1200, 15000)), ['a', 'b', 'c'])
})
