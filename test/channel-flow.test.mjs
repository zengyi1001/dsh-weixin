import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { accountInboxConversationId, ChannelRuntime, WeixinChannelService } from '../lib/src/channel/service.js'
import { ChannelInbound } from '../lib/src/channel/inbound.js'
import { createChannelModelRouter, RoutingModelError } from '../lib/src/channel/model-router.js'

// Standalone model-router cases use a deterministic model fixture.
function fixtureModel() {
  return { async decide(input) {
    if (input.clarification) {
      const option = input.clarification.options.find(({ label }) => input.text.includes(label) || input.text.includes(label.slice(0, 2)))
      return option ? { kind: 'confirm', optionId: option.id } : { kind: 'default' }
    }
    const key = input.text.normalize('NFKC').trim().toLocaleLowerCase()
    const waits = input.waits.filter(wait => wait.expectedAnswers.some(answer =>
      answer.normalize('NFKC').trim().toLocaleLowerCase() === key))
    if (waits.length === 1) return { kind: 'continue', interactionId: waits[0].interactionId, waitId: waits[0].waitId }
    if (waits.length > 1) return { kind: 'clarify', candidateIds: waits.map(wait => wait.waitId) }
    const exactTarget = input.targets.find(target => target.canOpen !== false && target.examples.some(example =>
      example.normalize('NFKC').trim().toLocaleLowerCase() === key))
    if (exactTarget) return { kind: 'invoke', targetId: exactTarget.targetId }
    const namedExplicitTarget = input.targets.find(target => target.explicit && target.canOpen !== false
      && [target.title, target.alias && `/${target.alias}`].some(label => label?.normalize('NFKC').trim().toLocaleLowerCase() === key))
    if (namedExplicitTarget) return { kind: 'invoke', targetId: namedExplicitTarget.targetId }
    return { kind: 'default' }
  } }
}

async function fixture(t, modelRouter) {
  const app = new Context()
  const installations = new Map()
  const entries = new WeakMap()
  app.provide('loader', { locate: fiber => entries.get(fiber), resolve: id => installations.get(id) })
  const token = 'mock-context'
  const auth = { ownerId: 'mock-owner', token: 'mock-auth' }
  const controller = new AbortController()
  const binding = { auth, epoch: 'first', signal: controller.signal,
    destination: async () => ({ to: auth.ownerId, contextToken: token }) }
  let current = binding
  const runtime = new ChannelRuntime(await SqliteChannelStore.open(':memory:'), () => current)
  const destinations = new Map([[auth.ownerId, token]])
  const extraBindings = []
  runtime.allBindings = () => [current, ...extraBindings]
  const channel = new WeixinChannelService(app, runtime)
  const router = typeof modelRouter === 'function' ? modelRouter(app) : modelRouter ?? {
    decide: (input, signal) => (app.get('weixinChannelRouter') ?? fixtureModel()).decide(input, signal),
  }
  let inbound = new ChannelInbound(app, runtime, router)
  const sent = []
  const sentTo = []
  let send = async () => Response.json({ ret: 0 })
  let upload = async () => new Response(null, { headers: { 'x-encrypted-param': 'mock-upload' } })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const address = new URL(url)
    if (address.hostname === 'novac2c.cdn.weixin.qq.com') return upload()
    assert.equal(address.hostname, 'ilinkai.weixin.qq.com')
    if (address.pathname.endsWith('/getuploadurl')) return Response.json({ ret: 0, upload_param: 'mock-file-target' })
    const request = JSON.parse(options.body)
    assert.equal(destinations.get(request.msg.to_user_id), request.msg.context_token)
    sentTo.push(request.msg.to_user_id)
    const [item] = request.msg.item_list
    sent.push(item.text_item?.text ?? item.file_item?.file_name)
    return send()
  })
  t.after(async () => {
    controller.abort()
    await inbound.settle()
    await app.fiber.dispose()
    await runtime.close()
  })
  return {
    app, runtime, channel, sent, sentTo, addBinding: (ownerId, epoch = ownerId) => {
      const extraController = new AbortController()
      const extraToken = `context-${ownerId}`
      const extra = { auth: { ownerId, token: `auth-${ownerId}` }, epoch, signal: extraController.signal,
        destination: async () => ({ to: ownerId, contextToken: extraToken }) }
      destinations.set(ownerId, extraToken)
      extraBindings.push(extra)
      t.after(() => extraController.abort())
      return extra
    }, restartRouting: async () => {
      await inbound.settle()
      inbound = new ChannelInbound(app, runtime, router)
    }, setSend: callback => { send = callback }, setUpload: callback => { upload = callback },
    setEpoch: epoch => { current = { ...binding, epoch } },
    receive: (text, id) => inbound.receive(current, text, token, id),
    settle: async () => { await inbound.settle(); await runtime.delivery.settle() },
    register: async (id, version = '1') => {
      let handle
      const fiber = app.plugin({ apply(ctx) {
        installations.set(id, { fiber: ctx.fiber, disabled: false, options: { name: id + '-module' } })
        entries.set(ctx.fiber, id)
        handle = ctx.weixinChannel.registerConsumer({ title: id, version })
      } })
      await fiber
      return { handle, fiber }
    },
  }
}

function configureMode(runtime, update) {
  const settings = runtime.accessView(false).settings
  runtime.configureMode({ ...settings, ...update, expectedRevision: settings.revision })
}

test('account inbox routes directly to one registered plugin and invalidates old claims', async t => {
  const { app, runtime, register, sent } = await fixture(t, { decide() { throw new Error('Inbox must not call a model') } })
  const first = (await register('selected-inbox')).handle.registerCapability({ capabilityId: 'a', title: 'A', description: 'A consumer' })
  const second = (await register('other-inbox')).handle.registerCapability({ capabilityId: 'b', title: 'B', description: 'B consumer' })
  const binding = runtime.requireBinding()
  let selection = { inboxTargetId: first.targetId, inboxGrantId: 'grant-one' }
  runtime.inboxSelection = epoch => epoch === binding.epoch ? selection : undefined
  const inbound = new ChannelInbound(app, runtime)
  const enqueue = (text, messageId) => inbound.receiveInbox(binding, text, 'mock-context', messageId, [])
  assert.equal(enqueue('first', 'msg1'), true)
  assert.equal(enqueue('first', 'msg1'), false)
  assert.equal(enqueue('second', 'msg2'), true)
  const claim = await first.inbox.claimNext()
  assert.equal(claim.text, 'first')
  assert.equal(claim.weixinUserId, binding.auth.ownerId)
  assert.equal(await first.inbox.claimNext(), undefined)
  assert.equal(await second.inbox.claimNext(), undefined)
  assert.equal((await claim.reply({ idempotencyKey: 'r1', text: 'reply' })).status, 'accepted')
  await first.inbox.ack(claim.claimToken)
  assert.deepEqual(sent, ['reply'])
  const next = await first.inbox.claimNext()
  assert.equal(next.text, 'second')
  assert.equal(next.conversationId, claim.conversationId)
  selection = { inboxTargetId: second.targetId, inboxGrantId: 'grant-two' }
  assert.throws(() => next.assertCurrent(), { code: 'inbox_claim_invalid' })
  assert.equal(await first.inbox.claimNext(), undefined)
  assert.equal(enqueue('new target', 'msg3'), true)
  assert.equal((await second.inbox.claimNext()).text, 'new target')
  selection = { inboxTargetId: first.targetId, inboxGrantId: 'grant-three' }
  assert.equal(await first.inbox.claimNext(), undefined)
})

test('live proactive push follows the bound inbox grant and active account', async t => {
  const { runtime, register, addBinding, sent, setUpload, settle } = await fixture(t)
  const { handle } = await register('bound-inbox-pusher')
  const route = handle.registerCapability({ capabilityId: 'inbox', title: 'Inbox', description: 'Bound account inbox',
    repliesWith: ['text', 'file'] })
  const first = runtime.requireBinding()
  const second = addBinding('second-owner', 'second')
  configureMode(runtime, { mode: 'normal', inboundPlugins: [], pushRestricted: false, pushPlugins: [] })
  const selections = new Map()
  runtime.inboxSelection = epoch => selections.get(epoch)
  let allowImplicitRecipient = true
  runtime.setTargetedPushEnabled(() => true, () => allowImplicitRecipient)

  // A permissive legacy consumer allowlist cannot authorize a push without a bound inbox.
  selections.set(second.epoch, { inboxTargetId: route.targetId, inboxGrantId: 'second-grant' })
  assert.throws(() => handle.sendToOwner({ weixinUserId: first.auth.ownerId, targetId: route.targetId,
    text: 'unbound', idempotencyKey: 'unbound' }), { code: 'permission_denied' })

  selections.set(first.epoch, { inboxTargetId: route.targetId, inboxGrantId: 'grant-one' })
  const conversationId = accountInboxConversationId(first, route.targetId, 'grant-one')
  runtime.store.createInteraction({ interactionId: conversationId, bindingEpoch: first.epoch,
    peerId: first.auth.ownerId, targetId: route.targetId, destinationRef: 'mock-context', title: 'Inbox' })
  assert.throws(() => handle.sendToOwner({ text: 'ambiguous', idempotencyKey: 'ambiguous' }),
    { code: 'ambiguous_binding' })
  allowImplicitRecipient = false
  assert.throws(() => handle.sendToOwner({ text: 'implicit-disabled', idempotencyKey: 'implicit-disabled' }),
    { code: 'ambiguous_binding' })
  allowImplicitRecipient = true
  const accepted = handle.sendToOwner({ weixinUserId: first.auth.ownerId, targetId: route.targetId,
    conversationId, text: 'bound', idempotencyKey: 'bound' })
  await settle()
  assert.equal(handle.getDelivery(accepted.deliveryId).status, 'accepted')
  assert.deepEqual(sent, ['bound'])

  selections.set(first.epoch, { inboxTargetId: route.targetId, inboxGrantId: 'grant-two' })
  assert.throws(() => handle.sendToOwner({ weixinUserId: first.auth.ownerId, targetId: route.targetId,
    conversationId, text: 'stale', idempotencyKey: 'stale' }), { code: 'invalid_access' })

  let release
  let started
  const begun = new Promise(resolve => { started = resolve })
  setUpload(() => new Promise(resolve => {
    release = () => resolve(new Response(null, { headers: { 'x-encrypted-param': 'mock-upload' } }))
    started()
  }))
  const uploaded = handle.sendToOwner({ weixinUserId: first.auth.ownerId, targetId: route.targetId,
    file: { name: 'inbox.txt', bytes: Buffer.from('private') }, idempotencyKey: 'upload-revoke' })
  await begun
  selections.set(first.epoch, { inboxTargetId: route.targetId, inboxGrantId: 'grant-three' })
  release()
  await settle()
  assert.equal(handle.getDelivery(uploaded.deliveryId).status, 'blocked')
  assert.deepEqual(sent, ['bound'])
})

test('checks revocation again after attachment upload before sending the file to Weixin', async t => {
  const { runtime, register, setUpload, settle, sent } = await fixture(t)
  const { handle } = await register('file-sender')
  const { requestId } = handle.requestAccess({ permissions: ['send.file'] })
  runtime.decideAccess(requestId, 'approved')
  const first = handle.sendToOwner({ idempotencyKey: 'first', file: { name: 'report.txt', bytes: Buffer.from('ok') } })
  await settle()
  assert.equal(handle.getDelivery(first.deliveryId).status, 'accepted')
  let release
  let started
  const begun = new Promise(resolve => { started = resolve })
  setUpload(() => new Promise(resolve => {
    release = () => resolve(new Response(null, { headers: { 'x-encrypted-param': 'mock-upload' } }))
    started()
  }))
  const second = handle.sendToOwner({ idempotencyKey: 'second', file: { name: 'private.txt', bytes: Buffer.from('private') } })
  await begun
  runtime.decideAccess(requestId, 'revoked')
  release()
  await settle()
  assert.equal(handle.getDelivery(second.deliveryId).status, 'blocked')
  assert.deepEqual(sent, ['report.txt'])
})

test('ordinary inbound bypasses SuperAgent routing and stays in the ClawBot pipeline', async t => {
  const { app, runtime, register, receive, settle, sent } = await fixture(t)
  const { handle } = await register('routing')
  const delivered = []
  const auto = handle.registerTarget({ capabilityId: 'auto', title: '自动', description: '同意自动识别' }, () => delivered.push('auto'))
  let modelCalls = 0
  app.provide('weixinChannelRouter', { async decide() {
    modelCalls++
    throw new Error('ordinary traffic must not invoke the channel router')
  } })
  assert.equal(await receive('ordinary conversation', 'ordinary-pass-through'), false)
  await settle()
  assert.deepEqual(delivered, [])
  assert.equal(modelCalls, 0)
  assert.equal(sent.length, 0)
  assert.ok(auto.targetId)
})

test('send approvals are isolated by consumer and binding and checked before queued sends', async t => {
  const { runtime, register, setEpoch, setSend, settle, sent } = await fixture(t)
  const { handle: sender } = await register('sender')
  const { handle: other } = await register('other')
  const { requestId } = sender.requestAccess({ permissions: ['send.text'] })
  runtime.decideAccess(requestId, 'approved')
  assert.throws(() => other.sendToOwner({ text: 'Private', idempotencyKey: 'same' }), { code: 'permission_denied' })
  let release
  let started
  const begun = new Promise(resolve => { started = resolve })
  setSend(() => new Promise(resolve => {
    release = () => resolve(Response.json({ ret: 0 }))
    started()
  }))
  const first = sender.sendToOwner({ text: 'First', idempotencyKey: 'first' })
  assert.equal(sender.sendToOwner({ text: 'First', idempotencyKey: 'first' }).deliveryId, first.deliveryId)
  assert.throws(() => sender.sendToOwner({ text: 'Changed', idempotencyKey: 'first' }), { code: 'idempotency_conflict' })
  await begun
  const second = sender.sendToOwner({ text: 'Queued', idempotencyKey: 'second' })
  runtime.decideAccess(requestId, 'revoked')
  release()
  await settle()
  assert.equal(sender.getDelivery(first.deliveryId).status, 'accepted')
  assert.equal(sender.getDelivery(second.deliveryId).status, 'blocked')
  assert.equal(other.getDelivery(first.deliveryId), undefined)
  assert.deepEqual(sent, ['First'])
  setEpoch('second')
  assert.equal(sender.getDelivery(first.deliveryId), undefined)
  assert.throws(() => sender.sendToOwner({ text: 'New binding', idempotencyKey: 'first' }), { code: 'permission_denied' })
})

test('targeted send selects one binding and validates its account push permission and conversation', async t => {
  const { runtime, register, addBinding, settle, sent, sentTo } = await fixture(t)
  const { handle } = await register('targeted-sender')
  const second = addBinding('owner-two', 'second')
  let enabled = false
  runtime.setTargetedPushEnabled((epoch, weixinUserId) => enabled && epoch === 'second' && weixinUserId === 'owner-two')

  assert.throws(() => handle.sendToOwner({ text: 'missing', idempotencyKey: 'missing', weixinUserId: 'unknown' }),
    { code: 'owner_unbound' })
  const settings = runtime.accessViewForEpoch(second.epoch).settings
  runtime.configureModeForEpoch(second.epoch, { ...settings, expectedRevision: settings.revision,
    pushPlugins: [handle.consumerId] })
  assert.throws(() => handle.sendToOwner({ text: 'denied', idempotencyKey: 'denied', weixinUserId: 'owner-two' }),
    { code: 'permission_denied' })

  const target = handle.registerTarget({ capabilityId: 'targeted', title: 'Targeted', description: 'Targeted route' }, () => {})
  runtime.store.createInteraction({ interactionId: 'second-conversation', bindingEpoch: second.epoch,
    peerId: second.auth.ownerId, targetId: target.targetId, destinationRef: second.auth.ownerId })
  runtime.store.createInteraction({ interactionId: 'wrong-conversation', bindingEpoch: 'first',
    peerId: 'mock-owner', targetId: target.targetId, destinationRef: 'mock-owner' })
  enabled = true
  assert.throws(() => handle.sendToOwner({ text: 'wrong conversation', idempotencyKey: 'wrong-conversation',
    weixinUserId: 'owner-two', conversationId: 'wrong-conversation' }), { code: 'invalid_access' })

  const receipt = handle.sendToOwner({ text: 'only owner two', idempotencyKey: 'targeted-ok',
    weixinUserId: 'owner-two', conversationId: 'second-conversation' })
  await settle()
  assert.equal(handle.getDelivery(receipt.deliveryId).status, 'accepted')
  assert.deepEqual(sent, ['only owner two'])
  assert.deepEqual(sentTo, ['owner-two'])

  addBinding('owner-two', 'second-duplicate')
  assert.throws(() => handle.sendToOwner({ text: 'ambiguous', idempotencyKey: 'ambiguous', weixinUserId: 'owner-two' }),
    { code: 'ambiguous_binding' })
})

test('one target approval scopes inbound and proactive sends to that capability', async t => {
  const { runtime, register, receive, settle, sent } = await fixture(t)
  const { handle } = await register('scoped')
  const target = handle.registerTarget({ capabilityId: 'scope', title: 'Scoped', description: 'Scoped capability',
    examples: ['scope this'] }, async (_request, context) => { await context.reply({ text: 'scoped reply' }) })
  const { requestId } = handle.requestAccess({ targetId: target.targetId,
    permissions: ['inbound.auto', 'interaction.reply', 'send.text'] })
  assert.equal(await receive('scope this', 'before'), false)
  assert.throws(() => handle.sendToOwner({ text: 'unscoped', idempotencyKey: 'unscoped' }), { code: 'permission_denied' })
  runtime.decideAccess(requestId, 'approved')
  const settings = runtime.accessView(false).settings
  runtime.configureMode({ ...settings, mode: 'exclusive', expectedRevision: settings.revision,
    exclusiveRequestId: requestId })
  runtime.store.recordMessage({ bindingEpoch: 'first', peerId: 'mock-owner', id: 'after',
    direction: 'inbound', source: 'Owner', status: 'received', text: 'scope this' })
  assert.equal(await receive('scope this', 'after'), true)
  await settle()
  const receipt = handle.sendToOwner({ targetId: target.targetId, text: 'scoped send', idempotencyKey: 'scoped' })
  await settle()
  assert.equal(handle.getDelivery(receipt.deliveryId).status, 'accepted')
  assert.deepEqual(sent, ['scoped reply', 'scoped send'])
  const [{ id: businessId, name }] = runtime.store.listMessageBusinesses('first').items
  assert.equal(name, 'scoped')
  const groups = runtime.store.listMessageGroups('first', { businessId }).items
  const messages = kind => runtime.store.listGroupMessages('first', {
    businessId, groupId: groups.find(group => group.kind === kind).id,
  }).items.map(message => message.text)
  assert.deepEqual(new Set(messages('conversation')), new Set(['scope this', 'scoped reply']))
  assert.deepEqual(messages('push'), ['scoped send'])
  runtime.decideAccess(requestId, 'revoked')
  configureMode(runtime, { mode: 'normal', inboundPlugins: [], pushRestricted: true, pushPlugins: [] })
  assert.throws(() => handle.sendToOwner({ targetId: target.targetId, text: 'revoked', idempotencyKey: 'revoked' }),
    { code: 'permission_denied' })
  const { handle: other } = await register('scoped-other')
  assert.throws(() => other.sendToOwner({ targetId: target.targetId, text: 'cross consumer', idempotencyKey: 'cross' }),
    { code: 'invalid_access' })
})

test('registered tools are available by default independently of proactive push permission', async t => {
  const { runtime, register } = await fixture(t)
  const { handle } = await register('split-permissions')
  const noopTool = {
    name: 'consumer_status', description: 'Read consumer status', parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object', properties: {}, additionalProperties: false }, render: () => [] },
    async execute() { return {} },
  }
  assert.equal(runtime.agentToolAllowed('first', handle.consumerId), false)
  const unregister = handle.registerAgentTools([noopTool])
  assert.equal(runtime.agentToolAllowed('first', handle.consumerId), true)
  assert.ok(handle.getAgentToolAccess())
  assert.equal(handle.getPushAccess(), undefined)

  configureMode(runtime, { mode: 'normal', inboundPlugins: [], pushRestricted: true, pushPlugins: [] })
  assert.equal(runtime.agentToolAllowed('first', handle.consumerId), true)
  assert.equal(handle.getPushAccess(), undefined)
  assert.throws(() => handle.sendToOwner({ text: 'blocked push', idempotencyKey: 'blocked-push' }), { code: 'permission_denied' })

  configureMode(runtime, { mode: 'normal', inboundPlugins: [], pushRestricted: false, pushPlugins: [] })
  assert.equal(runtime.agentToolAllowed('first', handle.consumerId), true)
  assert.ok(handle.getPushAccess())

  unregister()
  assert.equal(runtime.agentToolAllowed('first', handle.consumerId), false)
  assert.equal(handle.getAgentToolAccess(), undefined)
})

test('channel mode and allowlists survive a SQLite store restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-weixin-mode-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'channel.sqlite')
  const store = await SqliteChannelStore.open(filename)
  const current = store.modeSettings('epoch-one')
  const update = { mode: 'normal', bindingId: current.bindingId, expectedRevision: current.revision,
    inboundPlugins: ['tool-consumer'], pushRestricted: false, pushPlugins: [] }
  assert.equal(store.configureMode('epoch-one', update), true)
  await store.close()
  const reopened = await SqliteChannelStore.open(filename)
  t.after(() => reopened.close())
  assert.deepEqual(reopened.modeSettings('epoch-one'), {
    mode: 'normal', bindingId: current.bindingId, revision: 1, modeRevision: current.modeRevision,
    inboundPlugins: ['tool-consumer'], pushRestricted: false, pushPlugins: [],
  })
})

test('sendToOwner can retry only a known blocked delivery when explicitly requested', async t => {
  const { runtime, register, settle, sent, setSend } = await fixture(t)
  const { handle } = await register('retry-sender')
  const { requestId } = handle.requestAccess({ permissions: ['send.text'] })
  runtime.decideAccess(requestId, 'approved')

  const originalDestination = runtime.currentBinding
  let destinationAvailable = false
  runtime.currentBinding = () => {
    const binding = originalDestination()
    return { ...binding, destination: async () => destinationAvailable ? binding.destination() : undefined }
  }
  const blocked = handle.sendToOwner({ text: 'Retry me', idempotencyKey: 'retryable' })
  await settle()
  assert.equal(handle.getDelivery(blocked.deliveryId).status, 'blocked')
  assert.deepEqual(sent, [])

  destinationAvailable = true
  const retried = handle.sendToOwner({ text: 'Retry me', idempotencyKey: 'retryable', retryIfUnsent: true })
  assert.equal(retried.deliveryId, blocked.deliveryId)
  await settle()
  assert.equal(handle.getDelivery(blocked.deliveryId).status, 'accepted')
  assert.deepEqual(sent, ['Retry me'])

  handle.sendToOwner({ text: 'Retry me', idempotencyKey: 'retryable', retryIfUnsent: true })
  await settle()
  assert.deepEqual(sent, ['Retry me'])

  setSend(async () => { throw new Error('transport outcome unknown') })
  const uncertain = handle.sendToOwner({ text: 'Do not duplicate', idempotencyKey: 'uncertain' })
  await settle()
  assert.equal(handle.getDelivery(uncertain.deliveryId).status, 'unknown')
  handle.sendToOwner({ text: 'Do not duplicate', idempotencyKey: 'uncertain', retryIfUnsent: true })
  await settle()
  assert.equal(handle.getDelivery(uncertain.deliveryId).status, 'unknown')
  assert.deepEqual(sent, ['Retry me', 'Do not duplicate'])
})

function isIntentRequest(request) { return request.system.includes('with the field intent') }

async function* intentReply(intent) {
  yield { type: 'text-delta', text: JSON.stringify({ intent }) }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

test('the model router serializes authorized descriptions into the current model input', async () => {
  const observed = []
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-test', model: 'router' }) },
    llm: { async *stream(input) {
      assert.deepEqual(input.tools, [])
      if (isIntentRequest(input)) return yield* intentReply('business')
      const data = JSON.parse(input.messages[0].content[0].text)
      observed.push(data)
      const choice = data.targets.find(item => item.description === '整理工作进展')
      yield { type: 'text-delta', text: JSON.stringify({ kind: 'invoke', targetId: choice.targetId }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  })
  const input = { text: '帮我把官网的进展整理一下', waits: [], conversations: [], targets: [
    { targetId: 'one', title: '能力一', description: '整理工作进展', examples: ['整理官网周报'], auto: true, explicit: false },
    { targetId: 'two', title: '能力二', description: '查询历史周报', examples: ['找上周报告'], auto: true, explicit: false },
  ] }
  const signal = new AbortController().signal
  assert.deepEqual(await router.decide(input, signal), { kind: 'invoke', targetId: 'one' })
  const swapped = input.targets.map((entry, index) => ({ ...input.targets[1 - index], targetId: entry.targetId }))
  assert.deepEqual(await router.decide({ ...input, targets: swapped }, signal), { kind: 'invoke', targetId: 'two' })
  assert.equal(observed[0].text, input.text)
  assert.deepEqual(observed[0].targets.map(item => item.description), input.targets.map(item => item.description))
  const references = observed[0].targets.map(item => item.targetId)
  assert.equal(new Set(references).size, 2)
  assert.ok(references.every(reference => reference !== 'one' && reference !== 'two'))
})

test('the model router makes one correction when the model invents a wait on an active conversation', async () => {
  const requests = []
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
    llm: { async *stream(request) {
      if (isIntentRequest(request)) return yield* intentReply('business')
      requests.push(request)
      const input = JSON.parse(request.messages[0].content[0].text)
      const decision = { kind: 'continue', interactionId: input.conversations[0].interactionId }
      if (requests.length === 1) decision.waitId = 'w1'
      yield { type: 'text-delta', text: JSON.stringify(decision) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  })
  const targetId = 'private-capability-hash'
  const interactionId = 'private-conversation-id'
  const input = {
    text: '刚才的任务有哪些需要我关注？', waits: [],
    targets: [{ targetId, title: '任务看板', description: '查询任务', examples: [], auto: true, explicit: false }],
    conversations: [{ interactionId, targetId, title: '当前查询' }],
    recent: [{ text: '查看看板', reply: '看板摘要', interactionId, targetId }],
  }
  assert.deepEqual(await router.decide(input, new AbortController().signal), { kind: 'continue', interactionId })
  assert.equal(requests.length, 2)
  assert.notEqual(requests[0].system, requests[1].system)
  for (const request of requests) {
    assert.doesNotMatch(request.system, /"waitId"/u)
    const payload = request.messages[0].content[0].text
    assert.ok(!payload.includes(targetId) && !payload.includes(interactionId))
    const compact = JSON.parse(payload)
    assert.equal(compact.conversations[0].targetId, compact.targets[0].targetId)
    assert.equal(compact.recent[0].interactionId, compact.conversations[0].interactionId)
  }
})

test('business routing cannot return a catalog or fall through to ordinary conversation', async () => {
  const signal = new AbortController().signal
  for (const { text, intent, first, route, passes } of [
    { text: '上周那项库存盘点现在可以开始了', intent: 'business', first: 'catalog', route: { kind: 'invoke', targetId: 'board' }, passes: 3 },
    { text: '把外部审批流程先终止', intent: 'business', first: 'default', route: { kind: 'unmatchedBusiness' }, passes: 3 },
    { text: '你有哪些可用的插件能力？', intent: 'catalog', route: { kind: 'catalog' }, passes: 1 },
    { text: '/apps', route: { kind: 'catalog' }, passes: 0 },
  ]) {
    const prompts = []
    const input = { text, waits: [], targets: [{ targetId: 'board', title: '任务看板', description: '执行看板任务', examples: [], auto: true, explicit: false }] }
    const router = createChannelModelRouter({
      agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
      llm: { async *stream(request) {
        prompts.push(request.system)
        if (isIntentRequest(request)) {
          assert.equal(JSON.parse(request.messages[0].content[0].text).targets, undefined)
          return yield* intentReply(intent)
        }
        const targets = JSON.parse(request.messages[0].content[0].text).targets
        const decision = prompts.length === 2 ? { kind: first }
          : route.kind === 'invoke' ? { kind: 'invoke', targetId: targets[0].targetId } : route
        yield { type: 'text-delta', text: JSON.stringify(decision) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } },
    })
    assert.deepEqual(await router.decide(input, signal), route)
    assert.equal(prompts.length, passes)
    if (passes === 3) assert.ok(prompts[1] !== prompts[0] && prompts[2] !== prompts[1])
  }
})

test('the model router requests the adapter declared lowest reasoning effort', async () => {
  let requestSeen
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'lean' }, { id: 'deep' }] } }),
      async *stream(request) {
        requestSeen = request
        yield { type: 'text-delta', text: '```json\n{"intent":"conversation"}\n```' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  assert.deepEqual(await router.decide({ text: 'hello', waits: [], conversations: [], targets: [] }, new AbortController().signal), { kind: 'default' })
  assert.equal(requestSeen.reasoningEffort, 'lean')
})

test('the model router reports safe structured JSON and finish failures', async () => {
  async function failure(text, reason) {
    const router = createChannelModelRouter({
      agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
      llm: { async *stream() {
        if (text) yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: reason } }
      } },
    })
    await assert.rejects(router.decide({ text: 'hello', waits: [], conversations: [], targets: [] }, new AbortController().signal), error => {
      assert.ok(error instanceof RoutingModelError)
      return true
    })
  }
  await failure('{', 'stop')
  await failure('{"kind":"default"}', 'length')
  await failure('', 'error')
})

test('exclusive approval replaces the receiving plugin, revokes queued work and reuses its conversation', async t => {
  let modelCalls = 0
  const { runtime, register, receive, settle, sent, restartRouting, setEpoch } = await fixture(t, {
    async decide(input) {
      modelCalls++
      const wait = input.waits[0]
      return wait && input.text === '确认'
        ? { kind: 'continue', interactionId: wait.interactionId, waitId: wait.waitId }
        : { kind: 'default' }
    },
  })
  const { handle: first, fiber: firstFiber } = await register('roleplay')
  const { handle: second } = await register('taskboard')
  const one = first.registerCapability({ capabilityId: 'roleplay-chat', title: '角色扮演', description: '角色扮演' })
  const two = second.registerCapability({ capabilityId: 'tasks', title: '看板', description: '任务看板' })
  const permissions = ['inbound.auto', 'interaction.reply', 'send.text']
  const firstRequest = first.requestAccess({ targetId: one.targetId, permissions }).requestId
  const secondRequest = second.requestAccess({ targetId: two.targetId, permissions }).requestId
  runtime.decideAccess(firstRequest, 'approved')
  configureMode(runtime, { mode: 'exclusive', exclusiveRequestId: firstRequest,
    inboundPlugins: [], pushRestricted: true, pushPlugins: [] })
  assert.deepEqual(runtime.accessView(false).exclusive, { consumer: 'roleplay', requestId: firstRequest, ready: true })
  await receive('先来聊天', 'exclusive-1')
  await receive('/roles', 'exclusive-2')
  const firstClaim = await one.inbox.claimNext()
  assert.equal(firstClaim.text, '先来聊天')
  assert.equal(await one.inbox.claimNext(), undefined)
  assert.equal(await two.inbox.claimNext(), undefined)
  await one.inbox.ack(firstClaim.claimToken)
  await restartRouting()
  const secondClaim = await one.inbox.claimNext()
  assert.equal(secondClaim.text, '/roles')
  assert.equal(secondClaim.conversationId, firstClaim.conversationId)
  const wait = await secondClaim.requestReply({ taskLabel: '确认操作', text: '可以继续吗？', expectedAnswers: ['确认'],
    stateRef: 'operation', expiresAt: Date.now() + 60_000 })
  await one.inbox.ack(secondClaim.claimToken)
  await receive('确认', 'exclusive-confirm')
  const confirmation = await one.inbox.claimNext()
  assert.equal(confirmation.waitId, wait.waitId)
  assert.equal(confirmation.stateRef, 'operation')
  assert.equal(modelCalls, 1)

  runtime.decideAccess(secondRequest, 'approved')
  configureMode(runtime, { mode: 'exclusive', exclusiveRequestId: secondRequest,
    inboundPlugins: [], pushRestricted: true, pushPlugins: [] })
  assert.throws(() => confirmation.assertCurrent(), { code: 'inbox_claim_invalid' })
  assert.throws(() => first.sendToOwner({ targetId: one.targetId, text: 'old', idempotencyKey: 'old' }), { code: 'permission_denied' })
  await receive('新消息直接交给看板', 'exclusive-3')
  await receive('新消息直接交给看板', 'exclusive-3')
  const newClaim = await two.inbox.claimNext()
  assert.equal(newClaim.text, '新消息直接交给看板')
  assert.notEqual(newClaim.conversationId, firstClaim.conversationId)
  await two.inbox.ack(newClaim.claimToken)
  assert.equal(await two.inbox.claimNext(), undefined)

  configureMode(runtime, { mode: 'exclusive', exclusiveRequestId: firstRequest,
    inboundPlugins: [], pushRestricted: true, pushPlugins: [] })
  await receive('继续之前的角色剧情', 'exclusive-4')
  const restored = await one.inbox.claimNext()
  assert.equal(restored.conversationId, firstClaim.conversationId)
  await one.inbox.ack(restored.claimToken)
  await firstFiber.dispose()
  assert.equal(runtime.accessView(false).exclusive.ready, false)
  assert.equal(await receive('插件下线时不走 ClawBot', 'exclusive-5'), true)
  await settle()
  assert.match(sent.at(-1), /独占接收插件不可用/u)
  assert.equal(modelCalls, 1)
  runtime.decideAccess(firstRequest, 'revoked')
  assert.equal(runtime.accessView(false).exclusive, undefined)
  setEpoch('fresh-binding')
  assert.equal(runtime.accessView(false).exclusive, undefined)
  setEpoch('first')
  assert.equal(runtime.accessView(false).exclusive, undefined)
  assert.equal(await receive('恢复默认聊天', 'exclusive-6'), false)
})
