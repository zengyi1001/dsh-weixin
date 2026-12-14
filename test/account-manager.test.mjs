import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { AccountConfigStore } from '../lib/src/accounts/store.js'
import { WeixinAccountManager } from '../lib/src/accounts/manager.js'
import { ExpiredCredentialError } from '../lib/src/ilink.js'

function createMemoryCredentials(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    async readRecord(key) { return map.get(key) },
    async modifyRecord(key, fn) {
      const next = await fn(map.get(key))
      map.set(key, next)
      return next
    },
    async deleteRecord(key) { map.delete(key) },
  }
}

test('WeixinAccountManager migrates a legacy account and revalidates its bound DSH session before sending', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-weixin-mgr-'))
  const dbPath = join(dir, 'channel.sqlite')
  const abort = new AbortController()
  const sent = []
  let activeTurnResolve
  let turnActive = false

  try {
    const store = await SqliteChannelStore.open(dbPath)
    const accounts = new AccountConfigStore(store.database())
    const credentials = createMemoryCredentials({
      'dsh-weixin/ilink-bot': {
        kind: 'grant',
        payload: { token: 'tok-legacy', botId: 'bot-legacy', ownerId: 'owner-1', bindingEpoch: 'epoch-legacy' },
      },
    })

    const mockRouter = {
      async routeInbound() { return { outcome: 'queued' } },
      isBoundPushSession(_accountId, _peer, sessionId) { return sessionId === 'bound-session' },
      isAccountTurnActive() { return turnActive },
      async waitForAccountTurnIdle() {
        if (!turnActive) return
        await new Promise(resolve => { activeTurnResolve = resolve })
      },
      async clearAccount() {},
      async dispose() {},
    }

    let firstPoll = true
    const ctx = { credentials, get() { return undefined } }
    const manager = new WeixinAccountManager({
      ctx,
      store,
      accounts,
      router: mockRouter,
      signal: abort.signal,
      transport: {
        async getUpdates(auth, _cursor, _timeout, signal) {
          if (auth.token === 'tok-expired') throw new ExpiredCredentialError('expired')
          if (auth.token === 'tok-legacy' && firstPoll) {
            firstPoll = false
            return {
              get_updates_buf: 'c1',
              msgs: [{ from_user_id: 'owner-1', context_token: 'ctx-1', message_id: 'm-init', message_type: 1, item_list: [{ type: 1, text_item: { text: 'hi' } }] }],
            }
          }
          await new Promise((_, reject) => {
            if (signal.aborted) reject(signal.reason)
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
          return { msgs: [] }
        },
        async sendText(auth, to, text) {
          sent.push({ botId: auth.botId, to, text })
        },
      },
    })

    await manager.initialize()
    await new Promise(resolve => setTimeout(resolve, 30))

    const overview = manager.listViews()
    assert.equal(overview.accounts.length, 1)
    assert.equal(overview.accounts[0].label, '默认微信账号')
    assert.equal(overview.accounts[0].allowPush, true)
    assert.equal(overview.accounts[0].state, 'connected')
    assert.equal(overview.accounts[0].canPush, true)
    const acc = overview.accounts[0]
    const message = {
      weixinUserId: 'owner-1', bindingEpoch: 'epoch-legacy', sessionId: 'bound-session',
      accountRevision: acc.revision, text: '任务完成', source: 'DSH Agent',
    }

    const blocked = await manager.sendProactivePush({
      ...message, sessionId: 'unbound-session',
    })
    assert.equal(blocked.eligibleCount, 0)
    assert.equal(sent.length, 0)

    turnActive = true
    const pushPromise = manager.sendProactivePush(message)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(sent.length, 0) // still waiting for active turn

    turnActive = false
    activeTurnResolve()
    const delivered = await pushPromise
    assert.equal(delivered.eligibleCount, 1)
    assert.equal(delivered.deliveredCount, 1)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, '[通知 · DSH Agent] 任务完成')

    // Pausing message exchange cancels a notification waiting for the turn to finish.
    turnActive = true
    const queuedPush = manager.sendProactivePush({ ...message, text: '等待中的通知' })
    const paused = await manager.configureAccount(acc.accountId, { expectedRevision: acc.revision, enabled: false })
    assert.equal(paused.accounts[0].allowPush, true)
    assert.equal(paused.accounts[0].canPush, false)
    turnActive = false
    activeTurnResolve()
    assert.equal((await queuedPush).deliveredCount, 0)
    assert.equal(sent.length, 1)

    const resumed = await manager.configureAccount(acc.accountId, {
      expectedRevision: paused.accounts[0].revision,
      enabled: true,
    })
    assert.equal(resumed.accounts[0].canPush, true)
    const afterResume = await manager.sendProactivePush({ ...message, accountRevision: resumed.accounts[0].revision, text: '恢复后的通知' })
    assert.equal(afterResume.deliveredCount, 1)

    assert.equal((await manager.sendProactivePush(message)).eligibleCount, 0)
    assert.equal(sent.length, 2)

    await manager.close()
    store.close()
  } finally {
    abort.abort()
    await rm(dir, { recursive: true, force: true })
  }
})

test('Agent push targets one eligible bound user and can complete during that user’s current turn', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-weixin-targeted-manager-'))
  const store = await SqliteChannelStore.open(join(dir, 'channel.sqlite'))
  const accounts = new AccountConfigStore(store.database())
  const abort = new AbortController()
  const sent = []
  const waits = []
  let disableOnSend = false
  const accountIds = ['a', 'b']
  const credentials = createMemoryCredentials({
    'dsh-weixin/accounts': { kind: 'grant', payload: { accountIds } },
    ...Object.fromEntries(accountIds.map(id => [`dsh-weixin/account-auth-${id}`, {
      kind: 'grant', payload: { token: `token-${id}`, botId: `bot-${id}`, ownerId: `user-${id}`,
        bindingEpoch: `epoch-${id}`, ownerContext: `context-${id}` },
    }])),
  })
  for (const id of accountIds) accounts.create({ accountId: id, bindingEpoch: `epoch-${id}`, label: id, allowPush: false })
  const manager = new WeixinAccountManager({
    ctx: { credentials, get() {} }, accounts, signal: abort.signal,
    router: {
      isBoundPushSession(id, peer, sessionId) { return peer === `user-${id}` && sessionId === `session-${id}` },
      async waitForAccountTurnIdle(id) { waits.push(id) },
    },
    transport: {
      async getUpdates(_auth, _cursor, _timeout, signal) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
        return { msgs: [] }
      },
      async sendText(auth, to, _text, token) {
        sent.push([auth.botId, to, token])
        if (disableOnSend) {
          const account = accounts.get('b')
          accounts.update('b', { expectedRevision: account.revision, enabled: false })
        }
      },
    },
  })
  t.after(async () => {
    abort.abort()
    await manager.close()
    store.close()
    await rm(dir, { force: true, recursive: true })
  })
  await manager.initialize()

  assert.equal(manager.canAgentPush('session-b'), true)
  assert.equal(manager.canAgentPush('unbound-session'), false)
  const message = { text: 'only B', source: 'DSH Agent', weixinUserId: 'user-b',
    bindingEpoch: 'epoch-b', sessionId: 'session-b', accountRevision: accounts.get('b').revision }
  const recipient = await manager.sendProactivePush({ ...message, fromCurrentTurn: true })
  assert.equal(recipient.deliveredCount, 1)
  assert.deepEqual(sent, [['bot-b', 'user-b', 'context-b']])
  assert.deepEqual(waits, [])
  const wrongBinding = await manager.sendProactivePush({ ...message, bindingEpoch: 'epoch-a' })
  assert.equal(wrongBinding.eligibleCount, 0)
  assert.equal((await manager.sendProactivePush({ ...message, sessionId: 'session-a' })).eligibleCount, 0)
  assert.equal(sent.length, 1)
  disableOnSend = true
  const revokedDuringSend = await manager.sendProactivePush({ ...message, text: '分'.repeat(5000) })
  assert.equal(revokedDuringSend.failedCount, 1)
  assert.deepEqual(sent.slice(1), [['bot-b', 'user-b', 'context-b']])
})
