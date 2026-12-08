import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachScheduleNotifications } from '../lib/src/notifications.js'

const row = (id: string) => ({ id, title: id, kind: 'every', prompt: 'private input', timeZone: 'UTC', target: { kind: 'session', sessionId: 'session-1' }, lastDelivery: { deliveredAt: '2026-12-08T00:00:00.000Z' } })
const record = (messageId: string, taskId: string) => ({ messageId, targetSessionId: 'session-1', deliveredAt: '2026-12-08T00:00:00.000Z', scheduledAt: '2026-12-08T00:00:00.000Z', prompt: 'do not disclose' })
const receipt = (status: 'queued' | 'accepted' | 'blocked' | 'unknown' | 'partial', deliveryId: string) => ({ status, deliveryId, acceptedParts: status === 'accepted' ? 1 : 0, partCount: 1 }) as const
const pause = () => new Promise(resolve => setTimeout(resolve, 30))

test('waits for closed turns, groups shared batch messages, and submits once', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'schedule-notices-'))
  let ready = false
  const sent: Array<{ text: string; idempotencyKey: string }> = []
  const schedule = { catalog: async () => [row('a'), row('b')], history: async ({ id }: { id: string }) => ({
    id, records: [record('shared-message', id)], earlierRecordsUnavailable: false, earlierRecordsPruned: false,
    retention: { maxAgeMs: 10000000, maxRecords: 100 },
  }) }
  const outbox = attachScheduleNotifications({ ctx: {} as never, schedule: schedule as never, profileDir,
    approvedGrant: () => 'grant-a', send: message => { sent.push(message); return receipt('accepted', 'd1') }, delivery: () => undefined,
    now: () => Date.parse('2026-12-08T00:01:00Z'), intervalMs: 100000,
    readTurns: async () => ready ? new Map([['shared-message', { reason: 'completed', text: 'Finished [source](https://example.com/a)' }]]) : new Map(),
  })
  try {
    await pause()
    assert.equal(sent.length, 0)
    ready = true
    outbox.wake()
    await pause()
    outbox.wake()
    await pause()
    assert.equal(sent.length, 1)
    assert.match(sent[0].text, /【a、b】/u)
    assert.match(sent[0].text, /https:\/\/example.com\/a/u)
    assert.doesNotMatch(sent[0].text, /private input|do not disclose/u)
  } finally { await outbox.close(); rmSync(profileDir, { recursive: true, force: true }) }
})

test('persists frozen notice and grant ownership; retries only blocked delivery with the same key', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'schedule-notices-'))
  let taskPresent = true
  const schedule = { catalog: async () => taskPresent ? [row('a')] : [], history: async () => ({ id: 'a', records: [record('message', 'a')],
    earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { maxAgeMs: 10000000, maxRecords: 100 } }) }
  const readTurns = async () => new Map([['message', { reason: 'completed', text: 'Frozen original result' }]])
  const sent: Array<{ text: string; idempotencyKey: string }> = []
  let grant = 'grant-a'
  let status: 'blocked' | 'accepted' = 'blocked'
  const common = { ctx: {} as never, schedule: schedule as never, profileDir, approvedGrant: () => grant,
    send: (message: { text: string; idempotencyKey: string; retryIfUnsent: true }) => { sent.push(message); return receipt(status, 'delivery-1') },
    delivery: () => undefined, now: () => Date.parse('2026-12-08T00:01:00Z'), intervalMs: 100000, readTurns,
  }
  let outbox = attachScheduleNotifications(common)
  await pause()
  await outbox.close()
  assert.equal(sent.length, 1)
  taskPresent = false
  const key = sent[0].idempotencyKey
  grant = 'new-grant-after-rebind'
  outbox = attachScheduleNotifications(common)
  await pause()
  await outbox.close()
  assert.equal(sent.length, 1)
  grant = 'grant-a'
  status = 'accepted'
  outbox = attachScheduleNotifications(common)
  await pause()
  await outbox.close()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].idempotencyKey, key)
  assert.equal(sent[1].text, sent[0].text)
  rmSync(profileDir, { recursive: true, force: true })
})

test('does not merge a later occurrence into an earlier notice for the same Session', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'schedule-notices-'))
  let records = [record('message-1', 'a')]
  const schedule = { catalog: async () => [row('a')], history: async () => ({ id: 'a', records,
    earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { maxAgeMs: 10000000, maxRecords: 100 } }) }
  const sent: Array<{ text: string; idempotencyKey: string }> = []
  const outbox = attachScheduleNotifications({ ctx: {} as never, schedule: schedule as never, profileDir,
    approvedGrant: () => 'grant-a', send: message => { sent.push(message); return receipt('accepted', `d${sent.length}`) }, delivery: () => undefined,
    now: () => Date.parse('2026-12-08T00:01:00Z'), intervalMs: 100000,
    readTurns: async (_ctx, _session, ids) => new Map([...ids].map(id => [id, { reason: 'completed', text: `Result ${id}` }])),
  })
  try {
    await pause()
    records = [...records, record('message-2', 'a')]
    outbox.wake()
    await pause()
    assert.equal(sent.length, 2)
    assert.notEqual(sent[0].idempotencyKey, sent[1].idempotencyKey)
    assert.match(sent[0].text, /Result message-1/u)
    assert.match(sent[1].text, /Result message-2/u)
  } finally { await outbox.close(); rmSync(profileDir, { recursive: true, force: true }) }
})

test('keeps tracking an observed execution after the lookback window and a restart', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'schedule-notices-'))
  let clock = Date.parse('2026-12-08T00:01:00Z')
  let turnsClosed = false
  const schedule = { catalog: async () => [row('a')], history: async () => ({ id: 'a', records: [record('long-run', 'a')] }) }
  const sent: Array<{ text: string }> = []
  const options = { ctx: {} as never, schedule: schedule as never, profileDir, now: () => clock,
    approvedGrant: () => 'grant-a', intervalMs: 100000,
    send: (message: { text: string }) => { sent.push(message); return receipt('accepted', 'long-delivery') }, delivery: () => undefined,
    readTurns: async () => turnsClosed ? new Map([['long-run', { reason: 'completed', text: 'Long-running work finished' }]]) : new Map(),
  }
  const before = attachScheduleNotifications(options)
  await pause(); await before.close()
  assert.equal(sent.length, 0)
  clock += 3 * 60 * 60_000
  turnsClosed = true
  const after = attachScheduleNotifications(options)
  try {
    await pause()
    assert.equal(sent.length, 1)
    assert.match(sent[0].text, /Long-running work finished/u)
  } finally { await after.close(); rmSync(profileDir, { recursive: true, force: true }) }
})
