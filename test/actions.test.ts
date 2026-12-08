import test from 'node:test'
import assert from 'node:assert/strict'
import { parseScheduleAction, prepareScheduleAction, executeScheduleAction, readScheduleList, readScheduleDetail } from '../lib/src/actions.js'

const now = Date.parse('2026-12-08T00:00:00Z')
const zone = 'Asia/Shanghai'
const entry = {
  id: 'schedule-a', kind: 'daily', title: '每日检查', prompt: '检查站点', time: '09:00:00.000',
  timeZone: zone, scheduledAt: '2026-12-09T01:00:00.000Z', target: { kind: 'new_once', sessionId: 'internal-session-id' },
  involvedSessionIds: [], status: 'active', updatedAt: '2026-12-08T00:00:00.000Z',
}
const service = { catalog: async () => [entry], view: async () => entry }

test('parses exact supported fields and converts short clock notation for the native API', () => {
  assert.deepEqual(parseScheduleAction('create', { title: ' T ', prompt: ' P ', timing: {
    kind: 'daily', daily: { time: '09:00', time_zone: zone },
  } }), { kind: 'create', title: 'T', prompt: 'P', timing: { kind: 'daily', daily: { time: '09:00:00', time_zone: zone } } })
  assert.equal(parseScheduleAction('create', { title: 'x', prompt: 'p', timing: { kind: 'after', after_seconds: 60 },
    target: { kind: 'new' } }), undefined)
  assert.equal(parseScheduleAction('run', { id: entry.id }), undefined)
  assert.equal(parseScheduleAction('edit', { id: entry.id, patch: { title: 'x' }, expectedUpdatedAt: null }), undefined)
  assert.equal(parseScheduleAction('edit', { id: entry.id, patch: { active: true } }), undefined)
})

test('freezes a relative one-shot into the exact time shown for confirmation', async () => {
  const prepared = await prepareScheduleAction(service, {
    kind: 'create', title: '提醒', prompt: '整理邮件', timing: { kind: 'after', after_seconds: 900 },
  }, zone, now)
  assert.deepEqual(prepared.operation.request.timing, { kind: 'at', at: '2026-12-08T00:15:00.000Z' })
  assert.match(prepared.preview, /08:15:00.*Asia\/Shanghai/u)
  assert.match(prepared.preview, /整理邮件.*DSH 会话/su)
})

test('rejects a nonexistent local time when preparing a one-shot', async () => {
  await assert.rejects(prepareScheduleAction(service, {
    kind: 'create', title: '提醒', prompt: '检查站点', timing: { kind: 'at', at: {
      date: '2027-03-14', time: '02:30:00', time_zone: 'America/New_York',
    } },
  }, zone, now), /无效/u)
})

test('captures the native revision and rejects a concurrent Web edit', async () => {
  const prepared = await prepareScheduleAction(service, {
    kind: 'edit', id: entry.id, patch: { title: '新版', prompt: '汇总检查结果' },
  }, zone, now)
  assert.match(prepared.preview, /新版.*汇总检查结果/su)
  await assert.rejects(executeScheduleAction({ edit: async request => {
    assert.equal(request.expectedUpdatedAt, entry.updatedAt)
    return { id: entry.id, code: 'schedule_conflict' }
  } }, prepared, AbortSignal.timeout(250)), /确认期间发生了变化/u)
})

test('list and detail expose task facts without internal session IDs', async () => {
  const page = await readScheduleList(service, zone, { status: 'active' })
  assert.equal(page.total, 1)
  assert.equal(page.items[0].id, entry.id)
  assert.match(page.items[0].nextRun, /2026年12月9日.*09:00/u)
  assert.doesNotMatch(JSON.stringify(page), /检查站点|internal-session-id/u)
  const detail = await readScheduleDetail(service, entry.id, zone)
  assert.equal(detail.prompt, '检查站点')
  assert.doesNotMatch(JSON.stringify(detail), /internal-session-id/u)
  assert.equal((await readScheduleList(service, zone, { status: 'paused' })).total, 0)
})
