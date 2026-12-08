import test from 'node:test'
import assert from 'node:assert/strict'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { findScheduleTurns, readScheduleTurns } from '../lib/src/turn-results.js'

const event = (value: unknown) => value as SessionEvent
const start = (turn: number) => event({ type: 'turn/start', seq: 0, time: 0, data: { turn } })
const user = (id: string, kind = 'schedule') => event({ type: 'user/message', seq: 1, time: 0, data: { id, content: [], source: { kind } }, surfaceOp: 'append' })
const assistant = (turn: number, text: string, interrupted = false) => event({
  type: 'assistant/message', seq: 2, time: 0, data: { turn, step: 0, message: { content: [{ type: 'text', text }] }, stream: [], ...(interrupted ? { interrupted: true } : {}) }, surfaceOp: 'append',
})
const end = (turn: number, kind = 'completed') => event({ type: 'turn/end', seq: 3, time: 0, data: { turn, reason: { kind } } })

test('pairs final text only with the exact source message and turn', () => {
  const results = findScheduleTurns([
    start(4), user('other'), assistant(4, 'unrelated'), end(4),
    start(5), user('source'), assistant(5, 'schedule result'), end(5),
    start(6), user('manual'), assistant(6, 'later manual text'), end(6),
  ], new Set(['source']))
  assert.deepEqual([...results], [['source', { reason: 'completed', text: 'schedule result' }]])
})

test('retains failure reasons without exposing error details and ignores interrupted text', () => {
  const results = findScheduleTurns([
    start(1), user('failed'), end(1, 'error'),
    start(2), user('cancelled'), assistant(2, 'partial', true), end(2, 'aborted'),
  ], new Set(['failed', 'cancelled']))
  assert.deepEqual([...results], [
    ['failed', { reason: 'error' }],
    ['cancelled', { reason: 'aborted' }],
  ])
})

test('allows system context and native Schedule change notices in a reused session turn', () => {
  const change = event({ type: 'user/message', seq: 1, time: 0,
    data: { id: 'change', source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE CHANGE]\nMetadata changed' }] } })
  const results = findScheduleTurns([start(2), change, user('reminder'), user('runtime', 'runtime-context'),
    user('skills', 'skill-catalog'), user('time', 'time-context'), assistant(2, 'Round two result'), end(2)], new Set(['reminder']))
  assert.deepEqual([...results], [['reminder', { reason: 'completed', text: 'Round two result' }]])
})

test('does not resolve open turns', () => {
  assert.deepEqual(findScheduleTurns([start(1), user('pending'), assistant(1, 'not final')], new Set(['pending'])), new Map())
})

test('rejects turns with ambiguous source messages or unrelated native input', () => {
  assert.deepEqual(findScheduleTurns([
    start(1), user('wanted'), user('other-schedule'), assistant(1, 'ambiguous'), end(1),
    start(2), user('native', 'weixin'), user('wanted-2'), assistant(2, 'ambiguous'), end(2),
  ], new Set(['wanted', 'wanted-2'])), new Map())
})

test('reads stored sessions in bounded pages and closes the handle', async () => {
  const calls: Array<[number | undefined, number | undefined]> = []
  let closed = false
  const pages = [[start(1), user('stored')], [assistant(1, 'recovered'), end(1)]]
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? {
    stat: async () => ({ eventCount: 4 }),
    open: async () => ({
      header: {},
      read: async (offset?: number, length?: number) => {
        calls.push([offset, length])
        return { events: pages[offset === 0 ? 0 : 1] }
      },
      close: async () => { closed = true },
    }),
  } : undefined } as never
  const result = await readScheduleTurns(ctx, 'session', new Set(['stored']), new AbortController().signal)
  assert.deepEqual([...result], [['stored', { reason: 'completed', text: 'recovered' }]])
  assert.deepEqual(calls, [[0, 4], [2, 2]])
  assert.equal(closed, true)
})

test('does not use a live result when native flush does not acknowledge durability', async () => {
  const events = [start(1), user('live'), assistant(1, 'visible but unflushed'), end(1)]
  let read = false
  const services = { agents: { get: () => ({ session: { snapshotEvents: () => events } }) },
    sessions: { flush: async () => false }, sessionPersistence: { stat: async () => { read = true; return undefined } } }
  const ctx = { get: name => services[name] }
  assert.deepEqual(await readScheduleTurns(ctx, 'session', new Set(['live']), new AbortController().signal), new Map())
  assert.equal(read, false)
})
