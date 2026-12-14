import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runChats } from '../lib/src/chat.js'
import { DEFAULT_ROLE_ID, WeixinSettingsStore, readRoleSelection, writeRoleSelection } from '../lib/src/settings.js'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { DeliveryQueue } from '../lib/src/channel/delivery.js'

const auth = { token: 'fixture-token', botId: 'fixture-bot', ownerId: 'alice' }
const model = { provider: 'fixture', model: 'test-model', reasoningEffort: 'high' }
const defaultModel = { provider: 'dsh', model: 'default-model' }
const accountKey = `dsh-weixin/account-${createHash('sha256').update(auth.botId).digest('hex')}`

function makeFixture() {
  const records = new Map()
  const histories = new Map()
  const sessionEvents = new Map()
  const events = new Map()
  const turns = []
  const promptSections = []
  const promptContexts = []
  const replies = []
  const ctx = {
    credentials: {
      readRecord: async key => records.get(key),
      modifyRecord: async (key, update) => {
        const updated = await update(records.get(key))
        if (updated) {
          // DSH's credential store rejects null-prototype objects instead of
          // silently normalizing them as JSON.stringify would.
          JSON.stringify(updated, (_key, value) => {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              assert.equal(Object.getPrototypeOf(value), Object.prototype)
            }
            return value
          })
          records.set(key, updated)
        }
        return updated
      },
    },
    agentDefaultModel: { currentSelection: () => defaultModel },
    llm: {
      listProviders: () => [{ id: model.provider }],
      listModels: async () => [{ id: model.model }],
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: model.reasoningEffort }] } }),
    },
    agents: {
      get: () => undefined,
      create: async ({ sessionId, setup }) => {
        assert.equal(histories.has(sessionId), false)
        histories.set(sessionId, [])
        return makeAgent(sessionId, setup)
      },
      resume: async ({ resumeSessionId, setup }) => {
        assert.equal(histories.has(resumeSessionId), true)
        return makeAgent(resumeSessionId, setup)
      },
    },
    on: (type, callback) => {
      events.set(type, callback)
      return () => events.delete(type)
    },
    get: () => undefined,
    logger: { warn: message => assert.fail(message) },
  }
  const emit = (type, ...args) => events.get(type)?.(...args)

  function makeAgent(id, setup) {
    let prompt
    let selection
    const history = histories.get(id)
    const agent = {
      id,
      session: { snapshotEvents: () => sessionEvents.get(id) ?? [] },
      model: { select: next => { selection = next } },
      followup(message) {
        const turn = history.length + 1
        emit('session/event', { id }, { type: 'turn/start', data: { turn } })
        emit('agent/inbox/claimed', { agent, message, turn })
        emit('session/event', { id }, { type: 'user/message', data: message })
        const text = message.content[0].text
        turns.push({ id, text, history: [...history], selection, prompt: prompt() })
        history.push(text)
        emit('session/event', { id }, { type: 'assistant/message', data: {
          turn, message: { content: [{ type: 'text', text: `Received: ${text}` }] },
        } })
        emit('session/event', { id }, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
      },
    }
    setup({
      tools: { register: () => {}, restrict: () => {}, guard: () => {} },
      systemPrompt: { context: section => promptContexts.push(section), section: section => {
        promptSections.push(section)
        prompt = () => typeof section.text === 'function' ? section.text() : section.text
      } },
      on: () => () => {},
    }, agent)
    return { agent, dispose: async () => {} }
  }

  const settings = new WeixinSettingsStore(ctx)
  return { ctx, settings, records, histories, sessionEvents, events, turns, replies, promptSections, promptContexts }
}

test('the default Weixin session gets a complete prompt and the configured DSH model', async () => {
  const fixture = makeFixture()
  await run(fixture, [[inbound(0, 'Hello')]])

  assert.equal(fixture.turns.length, 1)
  assert.ok(fixture.turns[0].prompt.trim().length > 0)
  assert.deepEqual(fixture.turns[0].selection, defaultModel)
  const clock = fixture.promptContexts.find(section => section.name === 'dsh-weixin:local-clock')
  assert.equal(clock.required, true)
  assert.match(clock.text(), /\d{4}-\d{2}-\d{2}/u)
  assert.ok(fixture.promptSections.length > 0)
  assert.ok(fixture.promptSections.every(section => section.complete === true))
})

const inbound = (id, text, sender = 'alice') => ({
  message_id: id, from_user_id: sender, context_token: `context-${sender}`,
  item_list: [{ type: 1, text_item: { text } }],
})

async function run(fixture, batches, options = {}, beforeStop, routing) {
  const originalFetch = globalThis.fetch
  const originalHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'weixin-role-test-'))
  process.env.DSH_HOME = home
  const controller = new AbortController()
  globalThis.fetch = async (url, request) => {
    if (url.pathname === '/ilink/bot/getupdates') {
      const messages = batches.shift()
      if (messages) return Response.json({ msgs: messages })
      await beforeStop?.()
      controller.abort()
      throw controller.signal.reason
    }
    if (url.pathname === '/ilink/bot/sendmessage') {
      const { msg } = JSON.parse(request.body)
      fixture.replies.push({ to: msg.to_user_id, text: msg.item_list[0].text_item.text, token: msg.context_token })
    } else {
      assert.equal(url.pathname, '/ilink/bot/getconfig')
    }
    return Response.json({})
  }
  try {
    await runChats(fixture.ctx, auth, controller.signal, {
      ownerInteractions: false, ownerScheduledPush: false, ...options,
    }, routing)
  } finally {
    globalThis.fetch = originalFetch
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    await rm(home, { recursive: true })
  }
}

test('ClawBot uses the shared inbox and delivery queue with per-sender session history', async t => {
  const fixture = makeFixture()
  const { turns, replies, records, histories, promptSections } = fixture
  const store = await SqliteChannelStore.open(':memory:')
  const delivery = new DeliveryQueue(store)
  t.after(() => store.close())
  records.set(accountKey, { kind: 'grant', payload: { cursor: '', seen: [], sessions: { alice: 'legacy-owner' } } })
  histories.set('legacy-owner', ['Legacy owner history'])

  await run(fixture, [
    [inbound(101, 'Owner first'), inbound(102, 'Owner second'), inbound(103, 'Owner third')],
    [inbound(104, 'Other sender', 'bob')],
  ], {}, async () => {
    const deadline = Date.now() + 500
    while (replies.filter(reply => reply.text.includes('Received:')).length < 4) {
      assert.ok(Date.now() < deadline, 'timed out waiting for ClawBot replies')
      await new Promise(resolve => setImmediate(resolve))
    }
    await delivery.settle()
  }, { builtinInbox: { store, delivery, bindingEpoch: 'fixture-epoch' } })

  assert.equal(store.hasInbound({ bindingEpoch: 'fixture-epoch', peerId: 'alice', messageId: '102' }), true)
  assert.equal(store.hasInbound({ bindingEpoch: 'fixture-epoch', peerId: 'alice', messageId: '103' }), true)
  assert.equal(store.hasInbound({ bindingEpoch: 'fixture-epoch', peerId: 'bob', messageId: '104' }), true)
  assert.equal(turns.length, 4)
  const byText = new Map(turns.map(turn => [turn.text, turn]))
  assert.ok(byText.get('Other sender').prompt.trim().length > 0)
  assert.notEqual(byText.get('Other sender').id, 'legacy-owner')
  assert.equal(byText.get('Owner first').id, 'legacy-owner')
  assert.equal(byText.get('Owner second').id, 'legacy-owner')
  assert.equal(byText.get('Owner third').id, 'legacy-owner')
  assert.deepEqual(byText.get('Owner third').history, ['Legacy owner history', 'Owner first', 'Owner second'])
  assert.ok(turns.every(turn => !turn.prompt.includes('Use role')))
  assert.ok(promptSections.every(section => section.complete === true))
  assert.ok(turns.every(turn => typeof turn.prompt === 'string' && turn.prompt.trim().length > 0))
  assert.ok(replies.some(reply => reply.to === 'bob' && reply.token === 'context-bob' && reply.text.includes('Other sender')))
  assert.ok(replies.some(reply => reply.to === 'alice' && reply.token === 'context-alice' && reply.text.includes('Owner second')))
  assert.equal(records.get(accountKey).payload.sessions.alice, 'legacy-owner')
  assert.deepEqual(histories.get('legacy-owner'), ['Legacy owner history', 'Owner first', 'Owner second', 'Owner third'])
})

test('ClawBot recovers an already completed DSH turn without prompting the model again', async t => {
  const fixture = makeFixture()
  const { records, histories, sessionEvents, turns, replies } = fixture
  const store = await SqliteChannelStore.open(':memory:')
  const delivery = new DeliveryQueue(store)
  t.after(() => store.close())
  const bindingEpoch = 'recover-binding'
  const peerId = 'alice'
  const requestId = 'request-before-restart'
  const sessionId = 'stored-session'
  const content = [{ type: 'text', text: 'Already evaluated' }]
  records.set(accountKey, { kind: 'grant', payload: { cursor: '', seen: [], sessions: { [peerId]: sessionId },
    inboxContexts: { epoch: bindingEpoch, peers: { [peerId]: { token: 'context-alice', updatedAt: Date.now() } } } } })
  histories.set(sessionId, ['Already evaluated'])
  sessionEvents.set(sessionId, [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { id: requestId, content } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'Recovered answer' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const interactionId = createHash('sha256').update(JSON.stringify(['dsh-weixin:clawbot', bindingEpoch, peerId])).digest('hex')
  assert.ok(store.enqueueInbound({ bindingEpoch, peerId, messageId: 'old-message', requestId, interactionId,
    targetId: 'dsh-weixin:clawbot', payload: { roleId: DEFAULT_ROLE_ID, content } }).accepted)
  store.createOutbound({ deliveryId: 'queued-before-restart', bindingEpoch, peerId, consumerId: 'dsh-weixin',
    idempotencyKey: `clawbot:${requestId}:0`, partCount: 1,
    contentHash: createHash('sha256').update(JSON.stringify([['Recovered answer'], null])).digest('hex'),
  })
  store.recoverOutboundAfterRestart()
  assert.equal(store.getOutbound('queued-before-restart').status, 'blocked')

  await run(fixture, [], {}, async () => {
    const deadline = Date.now() + 500
    while (!replies.length) {
      assert.ok(Date.now() < deadline, 'the completed reply was not recovered')
      await new Promise(resolve => setImmediate(resolve))
    }
    await delivery.settle()
  }, { builtinInbox: { store, delivery, bindingEpoch } })
  assert.equal(turns.length, 0)
  assert.deepEqual(replies, [{ to: peerId, text: 'Recovered answer', token: 'context-alice' }])
  assert.equal(store.getOutbound('queued-before-restart').status, 'accepted')
})

test('ignores legacy role selections and keeps the default DSH session and history', async () => {
  const fixture = makeFixture()
  const { ctx, settings, histories, records, turns, replies } = fixture
  const legacy = { prompt: 'Use retired role prompt.', model }
  records.set('dsh-weixin/channel-settings', { kind: 'grant', payload: legacy })
  records.set(accountKey, { kind: 'grant', payload: { cursor: '', seen: [], sessions: { alice: 'legacy-alice' } } })
  histories.set('legacy-alice', ['History from before role support'])
  await settings.load()
  assert.deepEqual(settings.role(DEFAULT_ROLE_ID), { id: DEFAULT_ROLE_ID, name: '默认', ...legacy })
  const roleB = await settings.save({ name: 'Writer', prompt: 'Use retired Writer prompt.', model }, new AbortController().signal)
  await writeRoleSelection(ctx, auth, 'alice', roleB.id)

  await run(fixture, [
    [inbound(1, 'First message'), inbound(2, 'Second message')],
    [inbound(3, 'Other sender', 'bob'), inbound(4, 'Third message')],
  ])
  const [first, second, bob, third] = turns
  assert.equal(turns.length, 4)
  assert.equal(first.id, 'legacy-alice')
  assert.deepEqual(first.history, ['History from before role support'])
  assert.equal(second.id, first.id)
  assert.deepEqual(second.history, ['History from before role support', 'First message'])
  assert.notEqual(bob.id, first.id)
  assert.deepEqual(bob.selection, defaultModel)
  assert.equal(third.id, first.id)
  assert.deepEqual(third.history, ['History from before role support', 'First message', 'Second message'])
  assert.deepEqual(first.selection, defaultModel)
  assert.ok(turns.every(turn => !turn.prompt.includes('Use retired')))
  assert.ok(replies.some(reply => reply.text === 'Received: First message'))
  assert.ok(replies.some(reply => reply.text === 'Received: Third message'))
  assert.equal(await readRoleSelection(ctx, auth, 'alice'), roleB.id)
  assert.equal(await readRoleSelection(ctx, auth, 'bob'), DEFAULT_ROLE_ID)
  assert.deepEqual(records.get('dsh-weixin/channel-settings').payload, legacy)
})

test('serializes role saves and keeps same names unique across simultaneous requests', async () => {
  const { ctx, settings } = makeFixture()
  const signal = new AbortController().signal
  const [first, second] = await Promise.all([
    settings.save({ name: 'A', prompt: '', model: null }, signal),
    settings.save({ name: 'B', prompt: '', model: null }, signal),
  ])
  assert.notEqual(first.id, second.id)
  assert.deepEqual(settings.roles.map(role => role.name), ['默认', 'A', 'B'])
  const duplicates = await Promise.allSettled([
    settings.save({ name: 'Worker', prompt: '', model: null }, signal),
    settings.save({ name: '  ＷＯＲＫＥＲ  ', prompt: '', model: null }, signal),
  ])
  assert.deepEqual(duplicates.map(outcome => outcome.status), ['fulfilled', 'rejected'])
  const restored = new WeixinSettingsStore(ctx)
  await restored.load()
  assert.deepEqual(restored.roles, settings.roles)
})

test('a saved schedule resumes the default Weixin session and DSH model', async () => {
  const fixture = makeFixture()
  const { ctx, histories, records, events, turns, replies } = fixture
  const ownerBinding = createHash('sha256').update(JSON.stringify([auth.ownerId, auth.token])).digest('hex')
  records.set(accountKey, { kind: 'grant', payload: {
    cursor: '', sessions: { alice: 'default-session' }, seen: [],
    ownerBinding, ownerContext: 'owner-context',
  } })
  histories.set('default-session', ['Default session history'])
  await writeRoleSelection(ctx, auth, 'alice', DEFAULT_ROLE_ID)

  await run(fixture, [], { ownerScheduledPush: true }, async () => {
    const agent = await events.get('schedule/resolve-agent')('default-session', () => assert.fail('lost default session target'))
    assert.equal(agent.id, 'default-session')
    agent.followup({ id: 'scheduled-1', source: { kind: 'schedule' }, content: [{ type: 'text', text: 'Run report' }] })
  })
  assert.deepEqual(turns[0].history, ['Default session history'])
  assert.deepEqual(turns[0].selection, defaultModel)
  assert.ok(replies.some(reply => reply.text === 'Received: Run report'))
})

test('keeps role tool configuration isolated and preserves it on legacy saves', async () => {
  const { ctx, settings } = makeFixture()
  const signal = new AbortController().signal
  await settings.save({ id: DEFAULT_ROLE_ID, name: '默认', prompt: '', model: null, tools: ['weather'] }, signal)
  const role = await settings.save({ name: 'Research', prompt: '', model: null, tools: ['web-search'] }, signal)
  await settings.save({ prompt: 'legacy update', model: null }, signal)
  const restored = new WeixinSettingsStore(ctx)
  await restored.load()
  assert.deepEqual(restored.role(DEFAULT_ROLE_ID).tools, ['weather'])
  assert.deepEqual(restored.role(role.id).tools, ['web-search'])
  await restored.save({ ...role, tools: [] }, signal)
  assert.equal(restored.role(role.id).tools, undefined)
  await assert.rejects(async () => restored.save({ ...role, tools: ['shell'] }, signal), /受支持的角色工具/u)
})
