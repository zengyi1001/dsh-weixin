import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { AccountConfigStore } from '../lib/src/accounts/store.js'
import { WeixinSessionRouter, listSelectableSessions } from '../lib/src/accounts/session-router.js'

function createMockHost(existingSessions = new Map(), archivedSessionIds = []) {
  const listeners = new Map()
  const agents = new Map()
  const followups = []
  const restricted = new Set()

  function emit(event, ...args) {
    for (const fn of listeners.get(event) ?? []) fn(...args)
  }

  function makeAgent(id, header = {}) {
    const agent = {
      id,
      ctx: {
        tools: {
          restrict() { restricted.add(id) },
          guard() {},
        },
        effect() {},
      },
      session: {
        id,
        header: { id, cwd: header.cwd ?? '/tmp/project', title: header.title ?? id, archived: header.archived ?? false },
        snapshotEvents() { return [] },
      },
      followup(message) {
        followups.push({ sessionId: id, message })
      },
      steer() {
        throw new Error('steer must never be called')
      },
    }
    agents.set(id, agent)
    return agent
  }

  for (const [id, meta] of existingSessions.entries()) {
    if (meta.live) makeAgent(id, meta)
  }

  const ctx = {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(fn)
      return () => listeners.get(event)?.delete(fn)
    },
    get(name) {
      if (name === 'sessionPersistence') {
        return {
          async list() {
            return [...existingSessions.entries()].map(([id, meta]) => ({
              header: { id, title: meta.title ?? id, cwd: meta.cwd, archived: meta.archived ?? false, updatedAt: meta.updatedAt ?? 1000 },
            }))
          },
        }
      }
      if (name === 'workspaceRegistry') return { archivedSessionIds }
      return undefined
    },
    agentDefaultModel: {
      currentSelection() { return { provider: 'deepseek-official', model: 'deepseek-chat' } },
    },
    agents: {
      get(id) { return agents.get(id) },
      async resume({ resumeSessionId }) {
        const meta = existingSessions.get(resumeSessionId)
        if (!meta) {
          const err = new Error(`session "${resumeSessionId}" not found`)
          err.sessionId = resumeSessionId
          err.name = 'SessionPersistenceNotFoundError'
          throw err
        }
        const agent = makeAgent(resumeSessionId, meta)
        return { agent, dispose: async () => {} }
      },
      async create({ sessionId, meta }) {
        const agent = makeAgent(sessionId, meta)
        return { agent, dispose: async () => {} }
      },
    },
  }

  return { ctx, emit, agents, followups, restricted }
}

test('archived auto sessions are replaced while pinned sessions reject or fall back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-weixin-archived-router-'))
  const abort = new AbortController()
  try {
    const store = await SqliteChannelStore.open(join(dir, 'channel.sqlite'))
    const accounts = new AccountConfigStore(store.database())
    const archivedSessionIds = []
    const existing = new Map([
      ['auto-live', { title: '微信会话', cwd: dir, live: true }],
      ['auto-persisted', { title: '旧微信会话', cwd: dir, live: false }],
      ['pinned-archived', { title: '已归档目标', cwd: dir, live: true }],
    ])
    const host = createMockHost(existing, archivedSessionIds)
    const mappings = new Map()
    const replies = []
    const autoKey = accountId => createHash('sha256').update(JSON.stringify(['auto-v1', accountId, 'wx'])).digest('hex')
    const autoSessionIdStore = {
      get(key) { return mappings.get(key) },
      set(key, value) { mappings.set(key, value) },
    }
    const router = new WeixinSessionRouter({
      ctx: host.ctx, store, accounts, signal: abort.signal,
      workspaceDir: async () => dir,
      autoSessionIdStore,
      deliverReply: async reply => { replies.push(reply) },
    })
    accounts.create({ accountId: 'auto-live-user', bindingEpoch: 'e1', label: '用户', routing: { mode: 'auto' } })
    accounts.create({ accountId: 'auto-cold-user', bindingEpoch: 'e2', label: '用户', routing: { mode: 'auto' } })
    accounts.create({ accountId: 'pinned-reject', bindingEpoch: 'e3', label: '用户', routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'pinned-archived', onPinnedUnavailable: 'reject' } })
    accounts.create({ accountId: 'pinned-fallback', bindingEpoch: 'e4', label: '用户', routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'pinned-archived', onPinnedUnavailable: 'fallback_auto' } })

    mappings.set(autoKey('auto-live-user'), 'auto-live')
    const first = await router.routeInbound({ accountId: 'auto-live-user', bindingEpoch: 'e1', peerId: 'wx', messageId: 'live-1', contextToken: 't', text: 'hi', content: [{ type: 'text', text: 'hi' }] })
    assert.equal(first.sessionId, 'auto-live')
    assert.equal(router.isBoundPushSession('auto-live-user', 'wx', first.sessionId), true)
    assert.equal(router.isBoundPushSession('auto-live-user', 'other-peer', first.sessionId), false)
    const oldAgent = host.agents.get(first.sessionId)
    const claimedMessage = host.followups.at(-1).message
    host.emit('agent/inbox/claimed', { agent: oldAgent, message: claimedMessage, turn: 1 })
    await router.routeInbound({ accountId: 'auto-live-user', bindingEpoch: 'e1', peerId: 'wx', messageId: 'archive-queued', contextToken: 't', text: 'queued', content: [{ type: 'text', text: 'queued' }] })
    const queuedMessage = host.followups.at(-1).message
    archivedSessionIds.push(first.sessionId)
    assert.equal(router.isBoundPushSession('auto-live-user', 'wx', first.sessionId), false)
    host.emit('session/event', oldAgent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } })
    assert.match(replies.at(-1).text, /已归档.*重发/)
    const noticeCount = replies.length
    host.emit('agent/inbox/discarded', { agent: oldAgent, message: queuedMessage })
    assert.equal(replies.length, noticeCount + 1)
    assert.match(replies.at(-1).text, /已归档.*重发/)
    const liveReplacement = await router.routeInbound({ accountId: 'auto-live-user', bindingEpoch: 'e1', peerId: 'wx', messageId: 'live-2', contextToken: 't', text: 'again', content: [{ type: 'text', text: 'again' }] })
    assert.notEqual(liveReplacement.sessionId, first.sessionId)
    assert.equal(mappings.get(autoKey('auto-live-user')), liveReplacement.sessionId)
    const followup = await router.routeInbound({ accountId: 'auto-live-user', bindingEpoch: 'e1', peerId: 'wx', messageId: 'live-3', contextToken: 't', text: 'hi', content: [{ type: 'text', text: 'hi' }] })
    assert.equal(followup.sessionId, liveReplacement.sessionId)

    const coldKey = autoKey('auto-cold-user')
    mappings.set(coldKey, 'auto-persisted')
    archivedSessionIds.push('auto-persisted')
    const coldReplacement = await router.routeInbound({ accountId: 'auto-cold-user', bindingEpoch: 'e2', peerId: 'wx', messageId: 'cold-1', contextToken: 't', text: 'hi', content: [{ type: 'text', text: 'hi' }] })
    assert.notEqual(coldReplacement.sessionId, 'auto-persisted')
    assert.equal(mappings.get(coldKey), coldReplacement.sessionId)

    archivedSessionIds.push('pinned-archived')
    const pinnedRejected = await router.routeInbound({ accountId: 'pinned-reject', bindingEpoch: 'e3', peerId: 'wx', messageId: 'pin-1', contextToken: 't', text: 'hi', content: [{ type: 'text', text: 'hi' }] })
    assert.deepEqual(pinnedRejected, { outcome: 'rejected', reason: 'pinned_archived' })
    assert.match(replies.at(-1).text, /已归档/)
    assert.deepEqual(await listSelectableSessions(host.ctx), [])
    const pinnedFallback = await router.routeInbound({ accountId: 'pinned-fallback', bindingEpoch: 'e4', peerId: 'wx', messageId: 'pin-2', contextToken: 't', text: 'hi', content: [{ type: 'text', text: 'hi' }] })
    assert.equal(pinnedFallback.outcome, 'queued')
    assert.equal(pinnedFallback.mode, 'auto')
    assert.equal(pinnedFallback.fallback, true)

    await router.dispose()
    store.close()
  } finally {
    abort.abort()
    await rm(dir, { recursive: true, force: true })
  }
})

test('WeixinSessionRouter enforces pinned admission gate, preserves pinned session, attributes multi-user, and isolates Web turns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-weixin-router-'))
  const dbPath = join(dir, 'channel.sqlite')
  const abort = new AbortController()
  const replies = []
  try {
    const store = await SqliteChannelStore.open(dbPath)
    const accounts = new AccountConfigStore(store.database())
    const existing = new Map([
      ['sess-project', { title: '核心项目', cwd: '/work/proj', live: true, updatedAt: 2000 }],
      ['sess-archived', { title: '旧归档', cwd: '/work/old', archived: true, updatedAt: 500 }],
    ])
    const host = createMockHost(existing)

    const selectable = await listSelectableSessions(host.ctx)
    assert.equal(selectable.length, 1)
    assert.equal(selectable[0].sessionId, 'sess-project')
    assert.equal(selectable[0].active, true)

    const router = new WeixinSessionRouter({
      ctx: host.ctx,
      store,
      accounts,
      signal: abort.signal,
      workspaceDir: async () => dir,
      deliverReply: async item => { replies.push(item) },
    })

    // 1. Pinned mode without explicit allowPinnedSession is rejected
    accounts.create({
      accountId: 'u1',
      bindingEpoch: 'e1',
      label: '张三',
      routing: { mode: 'pinned', allowPinnedSession: false, pinnedSessionId: 'sess-project', onPinnedUnavailable: 'reject' },
    })
    const blocked = await router.routeInbound({
      accountId: 'u1', bindingEpoch: 'e1', peerId: 'wx1', messageId: 'm1', contextToken: 'tok1',
      text: '你好', content: [{ type: 'text', text: '你好' }],
    })
    assert.equal(blocked.outcome, 'rejected')
    assert.equal(blocked.reason, 'pinned_not_allowed')
    assert.equal(replies.length, 1)
    assert.match(replies[0].text, /未开启/)

    // 2. Enable allowPinnedSession + add second user to same pinned session
    accounts.update('u1', {
      expectedRevision: 1,
      routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'sess-project', onPinnedUnavailable: 'reject' },
    })
    accounts.create({
      accountId: 'u2',
      bindingEpoch: 'e2',
      label: '李四',
      routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'sess-project', onPinnedUnavailable: 'reject' },
    })

    const r1 = await router.routeInbound({
      accountId: 'u1', bindingEpoch: 'e1', peerId: 'wx1', messageId: 'm2', contextToken: 'tok1',
      text: '查一下状态', content: [{ type: 'text', text: '查一下状态' }],
    })
    assert.equal(r1.outcome, 'queued')
    assert.equal(r1.sessionId, 'sess-project')
    assert.equal(router.isBoundPushSession('u1', 'wx1', 'sess-project'), true)
    assert.equal(router.isBoundPushSession('u1', 'wx1', 'unrelated-session'), false)
    // Pinned session must NOT be restricted to Weixin tools
    assert.equal(host.restricted.has('sess-project'), false)
    // Multi-user attribution prefix applied
    assert.equal(host.followups[0].message.content[0].text, '[微信 · 张三] 查一下状态')
    assert.match(host.followups[0].message.content[1].text, /weixinUserId="wx1"$/)

    // 3. Simulate Web turn on same session -> must NOT send reply to Weixin
    const projectAgent = host.agents.get('sess-project')
    assert.equal(router.currentWeixinSource(projectAgent), undefined)
    host.emit('agent/inbox/claimed', {
      agent: projectAgent,
      message: { id: 'web-msg-1', source: { kind: 'user' } },
      turn: 1,
    })
    host.emit('session/event', projectAgent.session, {
      type: 'assistant/message',
      data: { turn: 1, interrupted: false, message: { content: [{ type: 'text', text: 'Web 自己的回复' }] } },
    })
    host.emit('session/event', projectAgent.session, {
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    assert.equal(replies.length, 1) // still only the earlier rejection notice

    // 4. Simulate Weixin-triggered turn -> MUST reply ONLY to u1
    const wxMsgId = host.followups[0].message.id
    host.emit('agent/inbox/claimed', {
      agent: projectAgent,
      message: { id: wxMsgId, source: { kind: 'user' } },
      turn: 2,
    })
    assert.equal(router.isAccountTurnActive('u1'), true)
    assert.equal(router.isAccountTurnActive('u2'), false)
    assert.deepEqual(router.currentWeixinSource(projectAgent), { weixinUserId: 'wx1', bindingEpoch: 'e1', messageId: wxMsgId })
    host.emit('session/event', projectAgent.session, {
      type: 'assistant/message',
      data: { turn: 2, interrupted: false, message: { content: [{ type: 'text', text: '项目一切正常' }] } },
    })
    host.emit('session/event', projectAgent.session, {
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(replies.length, 2)
    assert.equal(replies[1].accountId, 'u1')
    assert.equal(replies[1].text, '项目一切正常')
    assert.equal(router.isAccountTurnActive('u1'), false)
    assert.equal(router.currentWeixinSource(projectAgent), undefined)

    // 5. Missing pinned session with fallback_auto
    accounts.create({
      accountId: 'u3',
      bindingEpoch: 'e3',
      label: '王五',
      routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'missing-session', onPinnedUnavailable: 'fallback_auto' },
    })
    const r3 = await router.routeInbound({
      accountId: 'u3', bindingEpoch: 'e3', peerId: 'wx3', messageId: 'm3', contextToken: 'tok3',
      text: '在吗', content: [{ type: 'text', text: '在吗' }],
    })
    assert.equal(r3.outcome, 'queued')
    assert.equal(r3.mode, 'auto')
    assert.equal(r3.fallback, true)

    // A deleted target may still be present in the router's handle cache.
    existing.delete('sess-project')
    host.agents.delete('sess-project')
    const followupsBeforeReject = host.followups.length
    const rejected = await router.routeInbound({
      accountId: 'u1', bindingEpoch: 'e1', peerId: 'wx1', messageId: 'after-delete', contextToken: 'tok1',
      text: '继续', content: [{ type: 'text', text: '继续' }],
    })
    assert.deepEqual(rejected, { outcome: 'rejected', reason: 'pinned_missing' })
    assert.equal(host.followups.length, followupsBeforeReject)
    assert.match(replies.at(-1).text, /指定的 DSH 会话已不存在.*重新选择目标会话.*重发/)
    assert.doesNotMatch(replies.at(-1).text, /模型/)

    // Once a turn starts, recognize a missing target reported by the host's turn-end event.
    existing.set('sess-new', { title: '新项目' })
    accounts.update('u1', {
      expectedRevision: accounts.get('u1').revision,
      routing: { mode: 'pinned', allowPinnedSession: true, pinnedSessionId: 'sess-new', onPinnedUnavailable: 'reject' },
    })
    await router.routeInbound({
      accountId: 'u1', bindingEpoch: 'e1', peerId: 'wx1', messageId: 'target-lost-mid-turn', contextToken: 'tok1',
      text: '继续', content: [{ type: 'text', text: '继续' }],
    })
    const newAgent = host.agents.get('sess-new')
    host.emit('agent/inbox/claimed', { agent: newAgent, message: host.followups.at(-1).message, turn: 1 })
    host.emit('session/event', newAgent.session, {
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'session "sess-new" not found' } } },
    })
    assert.match(replies.at(-1).text, /指定的 DSH 会话已不存在/)

    await router.routeInbound({
      accountId: 'u1', bindingEpoch: 'e1', peerId: 'wx1', messageId: 'model-error', contextToken: 'tok1',
      text: '继续', content: [{ type: 'text', text: '继续' }],
    })
    host.emit('agent/inbox/claimed', { agent: newAgent, message: host.followups.at(-1).message, turn: 2 })
    host.emit('session/event', newAgent.session, {
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH_INVALID', message: 'Invalid API key' } } },
    })
    assert.match(replies.at(-1).text, /模型设置/)

    await router.dispose()
    store.close()
  } finally {
    abort.abort()
    await rm(dir, { recursive: true, force: true })
  }
})

test('listSelectableSessions exposes workspace name + human title instead of raw sessionId', async () => {
  const coldEvents = new Map([
    ['uuid-cold-title', [{ type: 'session/title', data: { title: '重构多用户路由' } }]],
    ['uuid-cold-msg', [{ type: 'user/message', data: { content: [{ type: 'text', text: '帮我排查登录超时问题' }] } }]],
    ['uuid-cold-empty', []],
  ])
  const ctx = {
    agents: new Map(),
    get(key) {
      if (key === 'sessionProjectionCache') {
        return {
          cachedSnapshot(header) {
            if (header.id === 'uuid-cached') return { values: { title: '缓存里的会话名' } }
            return undefined
          },
        }
      }
      if (key === 'sessionPersistence') {
        return {
          async list() {
            return [
              { header: { id: 'uuid-cached', cwd: '/Users/dev/Projects/DSH-WX', updatedAt: 400 } },
              { header: { id: 'uuid-cold-title', cwd: '/Users/dev/work/backend-api/', updatedAt: 300 } },
              { header: { id: 'uuid-cold-msg', cwd: '/Users/dev/notes', updatedAt: 200 } },
              { header: { id: 'uuid-cold-empty', updatedAt: 100 } },
              { header: { id: 'uuid-subagent', origin: 'subagent', cwd: '/Users/dev/Projects/DSH-WX', updatedAt: 500 } },
            ]
          },
          async open(id) {
            return {
              async read() { return { events: coldEvents.get(id) ?? [] } },
              async close() {},
            }
          },
        }
      }
      return undefined
    },
  }

  const items = await listSelectableSessions(ctx)
  assert.equal(items.length, 4) // subagent filtered out
  assert.deepEqual(
    items.map(i => ({ workspace: i.workspace, title: i.title })),
    [
      { workspace: 'DSH-WX', title: '缓存里的会话名' },
      { workspace: 'backend-api', title: '重构多用户路由' },
      { workspace: 'notes', title: '帮我排查登录超时问题' },
      { workspace: '默认工作区', title: '未命名会话' },
    ],
  )
  // Filtering by workspace name works
  const byWs = await listSelectableSessions(ctx, 'backend-api')
  assert.equal(byWs.length, 1)
  assert.equal(byWs[0].title, '重构多用户路由')
})
