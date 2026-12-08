import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { ChannelRuntime, WeixinChannelService } from '../lib/src/channel/service.js'
import { ChannelInbound } from '../lib/src/channel/inbound.js'
import { createChannelModelRouter, RoutingModelError } from '../lib/src/channel/model-router.js'

// The fixture's default model keeps older integration cases deterministic while
// still exercising the same model-only boundary as production routing.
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
  new WeixinChannelService(app, runtime)
  const router = typeof modelRouter === 'function' ? modelRouter(app) : modelRouter ?? {
    decide: (input, signal) => (app.get('weixinChannelRouter') ?? fixtureModel()).decide(input, signal),
  }
  let inbound = new ChannelInbound(app, runtime, router)
  const sent = []
  let send = async () => Response.json({ ret: 0 })
  let upload = async () => new Response(null, { headers: { 'x-encrypted-param': 'mock-upload' } })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const address = new URL(url)
    if (address.hostname === 'novac2c.cdn.weixin.qq.com') return upload()
    assert.equal(address.hostname, 'ilinkai.weixin.qq.com')
    if (address.pathname.endsWith('/getuploadurl')) return Response.json({ ret: 0, upload_param: 'mock-file-target' })
    const request = JSON.parse(options.body)
    assert.equal(request.msg.to_user_id, auth.ownerId)
    assert.equal(request.msg.context_token, token)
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
    app, runtime, sent, restartRouting: async () => {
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

test('approved capabilities receive one request, wait, clarify and resume the original task', async t => {
  const { runtime, receive, settle, sent, register, restartRouting } = await fixture(t)
  const { handle } = await register('weekly')
  const requests = []
  const target = handle.registerTarget({ capabilityId: 'report', title: '周报', description: '生成周报',
    examples: ['帮我生成官网周报', '帮我生成销售周报'] }, async (request, ctx) => {
    requests.push(request)
    if (request.kind === 'invocation') {
      const label = request.text.includes('官网') ? '官网周报' : '销售周报'
      await ctx.requestReply({ taskLabel: label, text: '你想生成哪一周的周报？', expectedAnswers: ['本周', '上周'],
        stateRef: label, expiresAt: Date.now() + 30_000 })
    } else await ctx.reply({ text: request.stateRef + '已完成' })
  })
  const grant = handle.requestAccess({ targetId: target.targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  assert.equal(await receive('帮我生成官网周报', 'before-approval'), false)
  runtime.decideAccess(grant.requestId, 'approved')
  assert.equal(await receive('帮我生成官网周报', 'site'), true)
  assert.equal(await receive('帮我生成销售周报', 'sales'), true)
  await settle()
  assert.equal(await receive('本周', 'ambiguous'), true)
  await settle()
  assert.match(sent.at(-1), /官网周报[\s\S]*销售周报/u)
  await restartRouting()
  assert.equal(await receive('销售那份', 'pick'), true)
  await settle()
  assert.equal(requests.at(-1).text, '本周')
  assert.equal(requests.at(-1).interactionId, requests[1].interactionId)
  assert.equal(sent.at(-1), '销售周报已完成')
  assert.equal(await receive('销售那份', 'pick'), true)
  await settle()
  assert.equal(requests.length, 3)
  assert.equal(await receive('上周', 'site-week'), true)
  await settle()
  assert.equal(sent.at(-1), '官网周报已完成')
  assert.equal(requests.at(-1).interactionId, requests[0].interactionId)
  assert.equal(await receive('上周', 'site-week'), true)
  assert.equal(requests.length, 4)
  runtime.decideAccess(grant.requestId, 'revoked')
  assert.equal(await receive('帮我生成官网周报', 'after-revoke'), false)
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

test('router receives scoped candidates and cannot dispatch a revoked capability after choosing', async t => {
  const { app, runtime, register, receive, settle, sent } = await fixture(t)
  const { handle } = await register('routing')
  const delivered = []
  const auto = handle.registerTarget({ capabilityId: 'auto', title: '自动', description: '同意自动识别' }, () => delivered.push('auto'))
  const explicit = handle.registerTarget({ capabilityId: 'explicit', title: '点名', description: '接收明确请求' }, () => delivered.push('explicit'))
  const automaticGrant = handle.requestAccess({ targetId: auto.targetId, permissions: ['inbound.auto'] })
  const stableGrant = handle.requestAccess({ targetId: auto.targetId, permissions: ['inbound.explicit'] })
  const explicitGrant = handle.requestAccess({ targetId: explicit.targetId, permissions: ['inbound.explicit'] })
  for (const { requestId } of [automaticGrant, stableGrant, explicitGrant]) runtime.decideAccess(requestId, 'approved')
  let revokeBeforeReturn = true
  app.provide('weixinChannelRouter', { async decide(input) {
    assert.deepEqual(input.targets.map(target => target.targetId), [auto.targetId])
    assert.equal(JSON.stringify(input).includes('mock-auth'), false)
    if (revokeBeforeReturn) {
      revokeBeforeReturn = false
      runtime.decideAccess(automaticGrant.requestId, 'revoked')
    }
    return { kind: 'invoke', targetId: auto.targetId }
  } })
  assert.equal(await receive('拜托帮我处理一下今天的任务', 'model-choice'), true)
  await settle()
  assert.deepEqual(delivered, [])
  assert.match(sent.at(-1), /权限已经变更/u)
  assert.equal(await receive('自动', 'direct'), true)
  await settle()
  assert.deepEqual(delivered, ['auto'])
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

test('one target approval scopes inbound and proactive sends to that capability', async t => {
  const { runtime, register, receive, settle, sent } = await fixture(t)
  const { handle } = await register('scoped')
  const target = handle.registerTarget({ capabilityId: 'scope', title: 'Scoped', description: 'Scoped capability',
    examples: ['scope this'] }, () => {})
  const { requestId } = handle.requestAccess({ targetId: target.targetId,
    permissions: ['inbound.auto', 'interaction.reply', 'send.text'] })
  assert.equal(await receive('scope this', 'before'), false)
  assert.throws(() => handle.sendToOwner({ text: 'unscoped', idempotencyKey: 'unscoped' }), { code: 'permission_denied' })
  runtime.decideAccess(requestId, 'approved')
  assert.equal(await receive('scope this', 'after'), true)
  const receipt = handle.sendToOwner({ targetId: target.targetId, text: 'scoped send', idempotencyKey: 'scoped' })
  await settle()
  assert.equal(handle.getDelivery(receipt.deliveryId).status, 'accepted')
  assert.deepEqual(sent, ['scoped send'])
  runtime.decideAccess(requestId, 'revoked')
  assert.throws(() => handle.sendToOwner({ targetId: target.targetId, text: 'revoked', idempotencyKey: 'revoked' }),
    { code: 'permission_denied' })
  const { handle: other } = await register('scoped-other')
  assert.throws(() => other.sendToOwner({ targetId: target.targetId, text: 'cross consumer', idempotencyKey: 'cross' }),
    { code: 'invalid_access' })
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

test('capability inbox carries a weekly report conversation across a clarification turn', async t => {
  const { runtime, receive, settle, sent, register } = await fixture(t)
  const { handle } = await register('weekly-report')
  const { targetId, inbox } = handle.registerCapability({
    capabilityId: 'weekly-report',
    title: '每周业务报告',
    description: '汇总指定周的销售、产品和官网数据，并生成可发送的周报。',
    examples: ['生成本周业务周报', '生成上周的官网周报'],
  })
  const access = handle.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply'] })

  assert.equal(await receive('生成本周业务周报', 'before-approval'), false)
  runtime.decideAccess(access.requestId, 'approved')
  let notified = 0
  const unsubscribe = inbox.onAvailable(() => { notified += 1 })
  assert.equal(await receive('生成本周业务周报', 'weekly-report-start'), true)
  await settle()

  const invocation = await inbox.claimNext()
  assert.ok(invocation)
  assert.ok(invocation.conversationId)
  assert.ok(invocation.requestId)
  assert.equal(invocation.text, '生成本周业务周报')
  assert.equal(invocation.stateRef, undefined)
  assert.equal(invocation.waitId, undefined)
  assert.equal(notified, 1)
  const wait = await invocation.requestReply({
    taskLabel: '本周业务周报',
    text: '周报需要覆盖哪一周？',
    expectedAnswers: ['本周', '上周'],
    stateRef: 'weekly-report:last-weekly-run',
    expiresAt: Date.now() + 30_000,
  })
  await inbox.ack(invocation.claimToken)

  assert.equal(await inbox.claimNext(), undefined)
  assert.equal(await receive('上周', 'weekly-report-week'), true)
  await settle()
  const abandonedClaim = await inbox.claimNext()
  assert.ok(abandonedClaim)
  await inbox.release(abandonedClaim.claimToken)
  await new Promise(resolve => setTimeout(resolve, 550))
  const followup = await inbox.claimNext()
  assert.ok(followup)
  assert.equal(followup.conversationId, invocation.conversationId)
  assert.equal(followup.requestId, abandonedClaim.requestId)
  assert.notEqual(followup.requestId, invocation.requestId)
  assert.equal(followup.text, '上周')
  assert.equal(followup.stateRef, 'weekly-report:last-weekly-run')
  assert.equal(followup.waitId, wait.waitId)
  assert.doesNotThrow(() => followup.assertCurrent())
  await followup.reply({ idempotencyKey: 'weekly-result', text: '上周业务周报已整理：销售增长 8%，产品活跃度稳定，官网转化率提升 3%。' })
  await inbox.ack(followup.claimToken)
  assert.throws(() => followup.assertCurrent(), /领取已失效/u)
  await settle()

  assert.match(sent.at(-1), /上周业务周报已整理/u)
  assert.equal(await inbox.claimNext(), undefined)
  unsubscribe()
})

test('the model router serializes authorized descriptions into the current model input', async () => {
  const observed = []
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-test', model: 'router' }) },
    llm: { async *stream(input) {
      assert.deepEqual(input.tools, [])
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

test('the model router requests the adapter declared lowest reasoning effort', async () => {
  let requestSeen
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'lean' }, { id: 'deep' }] } }),
      async *stream(request) {
        requestSeen = request
        yield { type: 'text-delta', text: '```json\n{"kind":"default"}\n```' }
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

test('the model router can route a follow-up into a busy inbox before a wait is registered', async t => {
  const calls = []
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
    llm: { async *stream(request) {
      const input = JSON.parse(request.messages[0].content[0].text)
      calls.push(input)
      let result = { kind: 'default' }
      if (input.text === '生成官网周报') result = { kind: 'invoke', targetId: input.targets[0].targetId }
      if (input.text === '刚才那份再加一段风险') result = { kind: 'continue', interactionId: input.conversations[0].interactionId }
      yield { type: 'text-delta', text: JSON.stringify(result) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  })
  const { runtime, receive, register } = await fixture(t, router)
  const { handle } = await register('weekly-before-wait')
  const spec = { capabilityId: 'weekly', title: '生成周报', description: '生成项目周报', examples: ['生成官网周报'] }
  const { targetId, inbox } = handle.registerCapability(spec)
  const access = handle.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  runtime.decideAccess(access.requestId, 'approved')

  assert.equal(await receive('生成官网周报', 'first'), true)
  assert.equal(calls.length, 1)
  const first = await inbox.claimNext()
  assert.ok(first)

  assert.equal(await receive('刚才那份再加一段风险', 'second'), true)
  assert.deepEqual(calls[1].waits, [])
  assert.equal(calls[1].conversations[0].targetId, calls[1].targets[0].targetId)
  assert.equal(await inbox.claimNext(), undefined)
  assert.equal(await receive('普通聊天问题', 'plain'), false)

  await inbox.ack(first.claimToken)
  const second = await inbox.claimNext()
  assert.equal(second.conversationId, first.conversationId)
  assert.equal(second.text, '刚才那份再加一段风险')
  await inbox.ack(second.claimToken)
})

test('builtin model routing uses SQLite conversation context and keeps business inboxes separate', async t => {
  const calls = []
  const { runtime, receive, settle, register, sent } = await fixture(t, app => {
    app.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'fixture', model: 'router' }) })
    app.provide('llm', { async *stream(request) {
      assert.deepEqual(request.tools, [])
      const input = JSON.parse(request.messages[0].content[0].text)
      calls.push(input)
      const website = input.targets.find(item => item.title === '官网报告')
      const sales = input.targets.find(item => item.title === '销售报告')
      let result
      if (input.text.includes('官网')) {
        const active = input.recent?.findLast(item => item.reply && item.targetId === website.targetId)
        result = active ? { kind: 'continue', interactionId: active.interactionId }
          : { kind: 'invoke', targetId: website.targetId }
      } else if (input.text.includes('销售')) {
        const active = input.recent?.findLast(item => item.reply && item.targetId === sales.targetId)
        result = active ? { kind: 'continue', interactionId: active.interactionId }
          : { kind: 'invoke', targetId: sales.targetId }
      } else result = { kind: 'default' }
      yield { type: 'text-delta', text: JSON.stringify(result) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } })
    return createChannelModelRouter(app)
  })
  const website = await register('website')
  const sales = await register('sales')
  const websiteCapability = website.handle.registerCapability({ capabilityId: 'website-report', title: '官网报告',
    description: '整理官网流量与转化率', examples: ['生成官网报告'] })
  const salesCapability = sales.handle.registerCapability({ capabilityId: 'sales-report', title: '销售报告',
    description: '整理销售额和客户情况', examples: ['生成销售报告'] })
  const websiteTargetId = websiteCapability.targetId
  const salesTargetId = salesCapability.targetId
  const websiteGrant = website.handle.requestAccess({ targetId: websiteCapability.targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  const salesGrant = sales.handle.requestAccess({ targetId: salesCapability.targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  runtime.decideAccess(websiteGrant.requestId, 'approved')
  runtime.decideAccess(salesGrant.requestId, 'approved')

  assert.deepEqual(await Promise.all([
    receive('帮我梳理一下官网最近的表现', 'website-new'),
    receive('帮我梳理一下官网最近的表现', 'website-new'),
  ]), [true, true])
  assert.equal(calls.length, 1)
  assert.equal(await receive('帮我看一下销售最近的变化', 'sales-new'), true)
  await settle()
  const websiteStart = await websiteCapability.inbox.claimNext()
  const salesStart = await salesCapability.inbox.claimNext()
  assert.equal(websiteStart.text, '帮我梳理一下官网最近的表现')
  assert.equal(salesStart.text, '帮我看一下销售最近的变化')
  await websiteStart.requestReply({ taskLabel: '官网报告', text: '需要看哪一周？', expectedAnswers: ['官网上周'],
    stateRef: 'website:last-week', expiresAt: Date.now() + 60_000 })
  await websiteStart.reply({ text: '官网报告已生成，含移动端摘要', idempotencyKey: 'website-result' })
  await salesStart.requestReply({ taskLabel: '销售报告', text: '需要看哪一周？', expectedAnswers: ['上周'],
    stateRef: 'sales:last-week', expiresAt: Date.now() + 60_000 })
  await websiteCapability.inbox.ack(websiteStart.claimToken)
  await salesCapability.inbox.ack(salesStart.claimToken)
  await settle()

  // A unique expected answer still goes through the model with its wait in scope.
  const modelCallsBeforeExactAnswer = calls.length
  assert.equal(await receive('官网上周', 'website-exact-wait'), true)
  await settle()
  assert.equal(calls.length, modelCallsBeforeExactAnswer + 1)
  const waitingInput = calls.at(-1)
  assert.ok(waitingInput.waits.some(wait => wait.targetId === waitingInput.targets.find(item => item.title === '官网报告').targetId))
  const websiteAnswer = await websiteCapability.inbox.claimNext()
  assert.equal(websiteAnswer.text, '官网上周')
  assert.equal(websiteAnswer.conversationId, websiteStart.conversationId)
  assert.equal(websiteAnswer.stateRef, 'website:last-week')
  await websiteCapability.inbox.ack(websiteAnswer.claimToken)

  assert.equal(await receive('官网那份再补充一下移动端转化', 'website-followup'), true)
  assert.equal(await receive('销售那份也按地区拆开', 'sales-followup'), true)
  await settle()
  const websiteFollowup = await websiteCapability.inbox.claimNext()
  const salesFollowup = await salesCapability.inbox.claimNext()
  assert.equal(websiteFollowup.conversationId, websiteStart.conversationId)
  assert.equal(websiteFollowup.text, '官网那份再补充一下移动端转化')
  assert.equal(salesFollowup.conversationId, salesStart.conversationId)
  assert.equal(salesFollowup.text, '销售那份也按地区拆开')

  const websiteInput = calls.at(-2)
  const websiteContext = websiteInput.recent
  const websiteReference = websiteInput.targets.find(item => item.title === '官网报告').targetId
  const salesInput = calls.at(-1)
  const salesContext = salesInput.recent
  const salesReference = salesInput.targets.find(item => item.title === '销售报告').targetId
  assert.ok(websiteContext.some(item => item.text === '帮我梳理一下官网最近的表现'
    && websiteInput.conversations.some(conversation => conversation.targetId === websiteReference
      && conversation.interactionId === item.interactionId)))
  assert.ok(websiteContext.some(item => item.reply === '官网报告已生成，含移动端摘要'
    && item.targetId === websiteReference))
  assert.ok(salesContext.some(item => item.text === '帮我看一下销售最近的变化'
    && salesInput.conversations.some(conversation => conversation.targetId === salesReference
      && conversation.interactionId === item.interactionId)))
  assert.ok(salesContext.some(item => item.reply?.includes('销售报告')
    && item.targetId === salesReference))
  assert.equal(websiteFollowup.conversationId === salesFollowup.conversationId, false)
})

test('builtin model routing refuses invalid output and cannot route after scope revocation', async t => {
  let response = '{bad json'
  const { runtime, receive, settle, sent, register } = await fixture(t, app => {
    app.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'fixture', model: 'router' }) })
    app.provide('llm', { async *stream() {
      yield { type: 'text-delta', text: response }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } })
    return createChannelModelRouter(app)
  })
  const { handle } = await register('guarded')
  const capability = handle.registerCapability({ capabilityId: 'guarded-task', title: '安全任务',
    description: '执行安全任务', examples: ['执行安全任务'] })
  const access = handle.requestAccess({ targetId: capability.targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  runtime.decideAccess(access.requestId, 'approved')

  assert.equal(await receive('请根据上下文帮我处理安全任务', 'refused-output'), true)
  await settle()
  assert.equal(await capability.inbox.claimNext(), undefined)
  assert.match(sent.at(-1), /智能分派暂不可用/u)

  runtime.decideAccess(access.requestId, 'revoked')
  assert.equal(await receive('请继续处理安全任务', 'revoked-scope'), true)
  await settle()
  assert.equal(await capability.inbox.claimNext(), undefined)
})

test('model confirms natural language clarification, ignores numeric guesses, and keeps new requests current', async t => {
  const calls = []
  const { runtime, receive, settle, register, sent } = await fixture(t, app => {
    app.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'fixture', model: 'router' }) })
    app.provide('llm', { async *stream(request) {
      const input = JSON.parse(request.messages[0].content[0].text)
      calls.push(input)
      const websiteId = input.targets.find(item => item.title === '官网报告')?.targetId
      const salesId = input.targets.find(item => item.title === '销售报告')?.targetId
      let result
      if (input.text === '把报告整理一下') result = { kind: 'clarify', candidateIds: [websiteId, salesId] }
      else if (input.text === '2') result = { kind: 'default' }
      else if (input.clarification && input.text === '销售报告') {
        const option = input.clarification.options.find(item => item.targetId === salesId)
        result = { kind: 'confirm', optionId: option.id }
      } else if (input.clarification && input.text === '生成官网报告') {
        result = { kind: 'invoke', targetId: websiteId }
      } else if (input.clarification && input.text === '无效确认') {
        result = { kind: 'confirm', optionId: 'outside-scope' }
      } else result = { kind: 'default' }
      yield { type: 'text-delta', text: JSON.stringify(result) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } })
    return createChannelModelRouter(app)
  })

  const website = await register('website-confirm')
  const sales = await register('sales-confirm')
  const websiteCapability = website.handle.registerCapability({ capabilityId: 'website-report', title: '官网报告',
    description: '整理官网流量与转化率', examples: ['生成官网报告'] })
  const salesCapability = sales.handle.registerCapability({ capabilityId: 'sales-report', title: '销售报告',
    description: '整理销售额和客户情况', examples: ['生成销售报告'] })
  const websiteId = websiteCapability.targetId
  const salesId = salesCapability.targetId
  for (const [handle, targetId] of [[website.handle, websiteId], [sales.handle, salesId]]) {
    const grant = handle.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply'] })
    runtime.decideAccess(grant.requestId, 'approved')
  }

  assert.equal(await receive('把报告整理一下', 'clarify-start'), true)
  await settle()
  assert.ok(calls[0].targets.length >= 2)
  assert.equal(await receive('2', 'numeric-not-confirmed'), false)
  await settle()
  assert.equal(await websiteCapability.inbox.claimNext(), undefined)
  assert.equal(await salesCapability.inbox.claimNext(), undefined)
  assert.ok(calls[1].clarification.options.length >= 2)

  assert.equal(await receive('销售报告', 'natural-confirm'), true)
  await settle()
  const confirmed = await salesCapability.inbox.claimNext()
  assert.ok(confirmed)
  assert.equal(confirmed.text, '把报告整理一下')
  assert.equal(await websiteCapability.inbox.claimNext(), undefined)
  await salesCapability.inbox.ack(confirmed.claimToken)

  assert.equal(await receive('把报告整理一下', 'clarify-unrelated'), true)
  await settle()
  assert.equal(await receive('生成官网报告', 'fresh-request'), true)
  await settle()
  const fresh = await websiteCapability.inbox.claimNext()
  assert.ok(fresh)
  assert.equal(fresh.text, '生成官网报告')
  await websiteCapability.inbox.ack(fresh.claimToken)

  assert.equal(await receive('把报告整理一下', 'clarify-invalid'), true)
  await settle()
  assert.equal(await receive('无效确认', 'out-of-scope-confirm'), true)
  await settle()
  assert.equal(await websiteCapability.inbox.claimNext(), undefined)
  assert.equal(await salesCapability.inbox.claimNext(), undefined)
  assert.match(sent.at(-1), /智能分派暂不可用/u)
})

test('an existing conversation can receive a reply while its inbox consumer is unloaded', async t => {
  const { runtime, receive, settle, register } = await fixture(t)
  const spec = { capabilityId: 'weekly', title: '周报', description: '整理本周进展', examples: ['准备项目周报'] }
  const { handle, fiber } = await register('weekly-offline')
  const { targetId, inbox } = handle.registerCapability(spec)
  const access = handle.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply'] })
  runtime.decideAccess(access.requestId, 'approved')
  assert.equal(await receive('准备项目周报', 'first'), true)
  const first = await inbox.claimNext()
  await first.requestReply({ taskLabel: '项目周报', text: '使用哪一周？', expectedAnswers: ['上周'],
    stateRef: 'draft-1', expiresAt: Date.now() + 60_000 })
  await inbox.ack(first.claimToken)
  await fiber.dispose()
  assert.equal(await receive('准备项目周报', 'new-while-unloaded'), false)
  assert.equal(await receive('上周', 'answer-while-unloaded'), true)
  const reloaded = await register('weekly-offline')
  const recovered = reloaded.handle.registerCapability(spec).inbox
  const answer = await recovered.claimNext()
  assert.equal(answer.conversationId, first.conversationId)
  assert.equal(answer.text, '上周')
  assert.equal(answer.stateRef, 'draft-1')
  await recovered.ack(answer.claimToken)
  await settle()
})
