import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runChats } from '../lib/src/chat.js'
import { DEFAULT_ROLE_ID, WeixinSettingsStore, readRoleSelection, writeRoleSelection } from '../lib/src/settings.js'

const auth = { token: 'fixture-token', botId: 'fixture-bot', ownerId: 'alice' }
const model = { provider: 'fixture', model: 'test-model', reasoningEffort: 'high' }
const defaultModel = { provider: 'dsh', model: 'default-model' }
const accountKey = `dsh-weixin/account-${createHash('sha256').update(auth.botId).digest('hex')}`

function makeFixture() {
  const records = new Map()
  const histories = new Map()
  const events = new Map()
  const turns = []
  const replies = []
  const ctx = {
    credentials: {
      readRecord: async key => records.get(key),
      modifyRecord: async (key, update) => {
        const updated = await update(records.get(key))
        if (updated) records.set(key, updated)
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
      model: { select: next => { selection = next } },
      followup(message) {
        const turn = history.length + 1
        emit('session/event', { id }, { type: 'turn/start', data: { turn } })
        emit('agent/inbox/claimed', { agent, message, turn })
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
      systemPrompt: { section: section => { prompt = section.text } },
      on: () => () => {},
    }, agent)
    return { agent, dispose: async () => {} }
  }

  const settings = new WeixinSettingsStore(ctx)
  return { ctx, settings, records, histories, events, turns, replies }
}

const inbound = (id, text, sender = 'alice') => ({
  message_id: id, from_user_id: sender, context_token: `context-${sender}`,
  item_list: [{ type: 1, text_item: { text } }],
})

async function run(fixture, batches, options = {}, beforeStop) {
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
      fixture.replies.push({ to: msg.to_user_id, text: msg.item_list[0].text_item.text })
    } else {
      assert.equal(url.pathname, '/ilink/bot/getconfig')
    }
    return Response.json({})
  }
  try {
    await runChats(fixture.ctx, auth, controller.signal, {
      ownerInteractions: false, ownerScheduledPush: false, ...options,
    }, fixture.settings)
  } finally {
    globalThis.fetch = originalFetch
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    await rm(home, { recursive: true })
  }
}

test('keeps legacy settings and history under the default role and isolates A → B → A', async () => {
  const fixture = makeFixture()
  const { ctx, settings, histories, records, turns, replies } = fixture
  const legacy = { prompt: 'Use role A.', model: null }
  records.set('dsh-weixin/channel-settings', { kind: 'grant', payload: legacy })
  records.set(accountKey, { kind: 'grant', payload: { cursor: '', seen: [], sessions: { alice: 'legacy-alice' } } })
  histories.set('legacy-alice', ['History from before role support'])
  await settings.load()
  assert.deepEqual(settings.role(DEFAULT_ROLE_ID), { id: DEFAULT_ROLE_ID, name: '默认', ...legacy })
  const roleB = await settings.save({ name: 'Writer', prompt: 'Use role B.', model }, new AbortController().signal)

  await run(fixture, [
    [inbound(1, '/roles'), inbound(2, 'A first'), inbound(3, '/use ｗＲＩＴＥＲ'), inbound(4, 'B first')],
    [inbound(5, '/role'), inbound(6, 'Other sender', 'bob'), inbound(7, '/use 默认'), inbound(8, 'A again')],
    [inbound(9, '/use'), inbound(10, '/use missing'), inbound(11, '/use Writer')],
  ])
  const [a1, b1, bob, a2] = turns
  assert.equal(turns.length, 4)
  assert.equal(a1.id, 'legacy-alice')
  assert.deepEqual(a1.history, ['History from before role support'])
  assert.notEqual(b1.id, a1.id)
  assert.deepEqual(b1.history, [])
  assert.equal(b1.prompt, 'Use role B.')
  assert.deepEqual(b1.selection, model)
  assert.notEqual(bob.id, a1.id)
  assert.notEqual(bob.id, b1.id)
  assert.equal(bob.prompt, legacy.prompt)
  assert.equal(a2.id, a1.id)
  assert.deepEqual(a2.history, ['History from before role support', 'A first'])
  assert.equal(a2.prompt, legacy.prompt)
  assert.deepEqual(a2.selection, defaultModel)
  assert.ok(replies.some(reply => reply.text.includes('• 默认（当前）')))
  assert.ok(replies.some(reply => reply.text.includes('当前角色是「Writer」')))
  assert.ok(replies.some(reply => reply.text.includes('找不到这个角色')))
  assert.ok(replies.some(reply => reply.text === '「默认」\n\nReceived: A first'))
  assert.ok(replies.some(reply => reply.text === '「Writer」\n\nReceived: B first'))
  assert.ok(replies.some(reply => reply.text === '「默认」\n\nReceived: A again'))
  assert.equal(await readRoleSelection(ctx, auth, 'alice'), roleB.id)
  assert.equal(await readRoleSelection(ctx, auth, 'bob'), DEFAULT_ROLE_ID)

  fixture.settings = new WeixinSettingsStore(ctx)
  await fixture.settings.load()
  await fixture.settings.save({ ...roleB, name: 'Editor', prompt: 'Edited role B.' }, new AbortController().signal)
  await run(fixture, [[inbound(12, '/role'), inbound(13, 'B after restart')]])
  assert.equal(turns.at(-1).id, b1.id)
  assert.deepEqual(turns.at(-1).history, ['B first'])
  assert.equal(turns.at(-1).prompt, 'Edited role B.')
  assert.ok(replies.some(reply => reply.text.includes('当前角色是「Editor」')))
  assert.ok(replies.some(reply => reply.text === '「Editor」\n\nReceived: B after restart'))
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

test('a saved schedule resumes the role that created it even after switching roles', async () => {
  const fixture = makeFixture()
  const { ctx, settings, histories, records, events, turns, replies } = fixture
  const role = await settings.save({ name: 'Reporter', prompt: 'Report only.', model }, new AbortController().signal)
  const roleKey = `role-${createHash('sha256').update(JSON.stringify([auth.ownerId, role.id])).digest('hex')}`
  const ownerBinding = createHash('sha256').update(JSON.stringify([auth.ownerId, auth.token])).digest('hex')
  records.set(accountKey, { kind: 'grant', payload: {
    cursor: '', sessions: { alice: 'default-session', [roleKey]: 'report-session' }, seen: [],
    ownerBinding, ownerContext: 'owner-context',
  } })
  histories.set('default-session', ['Default role history'])
  histories.set('report-session', ['Report role history'])
  await writeRoleSelection(ctx, auth, 'alice', DEFAULT_ROLE_ID)

  await run(fixture, [], { ownerScheduledPush: true }, async () => {
    const agent = await events.get('schedule/resolve-agent')('report-session', () => assert.fail('lost role target'))
    assert.equal(agent.id, 'report-session')
    agent.followup({ id: 'scheduled-1', source: { kind: 'schedule' }, content: [{ type: 'text', text: 'Run report' }] })
  })
  assert.deepEqual(turns[0].history, ['Report role history'])
  assert.equal(turns[0].prompt, 'Report only.')
  assert.deepEqual(turns[0].selection, model)
  assert.ok(replies.some(reply => reply.text === '「Reporter」\n\nReceived: Run report'))
})
