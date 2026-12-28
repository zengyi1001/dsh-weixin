import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installActivity } from '../lib/im/src/im/activity.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

function fixture(t, im) {
  const listeners = new Map()
  const requests = []
  const ctx = {
    get: name => name === 'im' ? im : undefined,
    on(name, callback) {
      listeners.set(name, callback)
      return () => listeners.delete(name)
    },
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/getconfig')) return Response.json({ typing_ticket: 'ticket' })
    requests.push(JSON.parse(options.body))
    return Response.json({})
  })
  const service = installActivity(
    ctx,
    'weixin:b',
    {
      ownerId: 'u',
      botId: 'b',
      token: 'secret',
      baseUrl: 'https://ilinkai.weixin.qq.com',
    },
    (id) => (id === 'message-1' ? 'context' : undefined),
  )
  t.after(() => service.dispose())
  const base = {
    session: { sessionId: 'session-1', bindings: [{ chat: 'weixin:b|u', writable: true }] },
    turn: 1,
    status: 'running',
    segments: [],
    trigger: {
      chat: { key: 'weixin:b|u', bot: 'weixin:b', ref: { type: 'direct', id: 'u' } },
      sender: { id: 'u', self: false },
      via: 'platform',
      referrer: { messageId: 'message-1' },
    },
    startedAt: Date.now(),
    updatedAt: Date.now(),
  }
  return { listeners, requests, service, base }
}

test('typing starts after a delay, renews, and stops when the turn ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base } = fixture(t)
  const activity = listeners.get('im/activity')
  activity(base, 'start')
  t.mock.timers.tick(599)
  await tick()
  assert.deepEqual(requests, [])
  t.mock.timers.tick(1)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1],
  )
  t.mock.timers.tick(5_000)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1, 1],
  )
  activity({ ...base, status: 'done' }, 'end')
  t.mock.timers.tick(10_000)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1, 1, 2],
  )
})

test('read-only sessions never start typing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base } = fixture(t)
  const activity = listeners.get('im/activity')
  const readonly = {
    ...base,
    session: {
      ...base.session,
      bindings: [
        { chat: 'weixin:b|u', writable: false },
        { chat: 'other', writable: true },
      ],
    },
  }
  activity(readonly, 'start')
  activity(
    { ...readonly, segments: [{ kind: 'tool', name: 'lookup', callId: 'a', status: 'running' }] },
    'tool',
  )
  t.mock.timers.tick(10_000)
  await tick()
  assert.deepEqual(requests, [])
})

test('typing stops when the session loses its writable binding', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base } = fixture(t)
  const activity = listeners.get('im/activity')
  activity(base, 'start')
  t.mock.timers.tick(600)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1],
  )
  activity(
    {
      ...base,
      session: { ...base.session, bindings: [{ chat: 'weixin:b|u', writable: false }] },
    },
    'delta',
  )
  t.mock.timers.tick(10_000)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1, 2],
  )
})

test('typing stops when the activity service is disposed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base, service } = fixture(t)
  listeners.get('im/activity')(base, 'start')
  t.mock.timers.tick(600)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1],
  )
  service.dispose()
  t.mock.timers.tick(10_000)
  await tick()
  assert.deepEqual(
    requests.map((request) => request.status),
    [1, 2],
  )
})

test('only inbound owner direct turns for this bot trigger typing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base } = fixture(t)
  const activity = listeners.get('im/activity')
  for (const trigger of [
    { ...base.trigger, via: 'self' },
    { ...base.trigger, sender: { id: 'stranger', self: false } },
    { ...base.trigger, chat: { ...base.trigger.chat, bot: 'weixin:other' } },
    { ...base.trigger, chat: { ...base.trigger.chat, ref: { type: 'group', id: 'u' } } },
  ])
    activity({ ...base, trigger }, 'start')
  t.mock.timers.tick(10_000)
  await tick()
  assert.deepEqual(requests, [])
})

test('0.4 uses native output resolution and stops renewing after permission is revoked', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const { listeners, requests, base } = fixture(t, {
    async resolveChat(request) {
      calls.push(request)
      if (calls.length > 1) throw new Error('read-only')
      return request.trigger.chat
    },
  })
  delete base.session.bindings
  listeners.get('im/activity')(base, 'start')
  t.mock.timers.tick(600)
  await tick()
  assert.deepEqual(calls, [{ session: base.session, trigger: base.trigger, kind: 'output', purpose: 'output' }])
  assert.deepEqual(requests.map(r => r.status), [1])
  t.mock.timers.tick(5000)
  await tick()
  assert.deepEqual(requests.map(r => r.status), [1, 2])
})

test('0.4 never falls back to a legacy grant when output is redirected or denied', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listeners, requests, base } = fixture(t, {
    async resolveChat({ session }) {
      if (session.sessionId === 'denied') throw new Error('denied')
      return { key: 'other' }
    },
  })
  for (const sessionId of ['denied', 'redirected']) {
    listeners.get('im/activity')({ ...base, session: { ...base.session, sessionId } }, 'start')
  }
  t.mock.timers.tick(600)
  await tick()
  assert.deepEqual(requests, [])
})

test('a late output grant cannot start typing after the turn ends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const { listeners, requests, base } = fixture(t, { resolveChat: () => pending.promise })
  delete base.session.bindings
  const activity = listeners.get('im/activity')
  activity(base, 'start')
  t.mock.timers.tick(600)
  activity(base, 'end')
  pending.resolve(base.trigger.chat)
  await tick()
  assert.deepEqual(requests, [])
})
