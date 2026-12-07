import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { ChannelRuntime, WeixinChannelService } from '../lib/src/channel/service.js'
import { ChannelInbound } from '../lib/src/channel/inbound.js'
import { createChannelModelRouter } from '../lib/src/channel/model-router.js'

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
  const inbound = new ChannelInbound(app, runtime, modelRouter)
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
    app, runtime, sent, setSend: callback => { send = callback }, setUpload: callback => { upload = callback },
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
  const { runtime, receive, settle, sent, register } = await fixture(t)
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
  app.provide('weixinChannelRouter', { async decide(input) {
    assert.deepEqual(input.targets.map(target => target.targetId), [auto.targetId])
    assert.equal(JSON.stringify(input).includes('mock-auth'), false)
    runtime.decideAccess(automaticGrant.requestId, 'revoked')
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
  assert.equal(notified, 1)
  await invocation.requestReply({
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
  await followup.reply({ idempotencyKey: 'weekly-result', text: '上周业务周报已整理：销售增长 8%，产品活跃度稳定，官网转化率提升 3%。' })
  await inbox.ack(followup.claimToken)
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
  assert.deepEqual(observed[0], input)
  assert.deepEqual(observed[1].targets.map(item => item.targetId), ['one', 'two'])
})

test('the model router can route a follow-up into a busy inbox before a wait is registered', async t => {
  const calls = []
  const router = createChannelModelRouter({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'router' }) },
    llm: { async *stream(request) {
      const input = JSON.parse(request.messages[0].content[0].text)
      calls.push(input)
      const result = input.text === '普通聊天问题'
        ? { kind: 'default' }
        : { kind: 'continue', interactionId: input.conversations[0].interactionId }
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
  assert.equal(calls.length, 0)
  const first = await inbox.claimNext()
  assert.ok(first)

  assert.equal(await receive('刚才那份再加一段风险', 'second'), true)
  assert.deepEqual(calls[0].waits, [])
  assert.equal(calls[0].conversations[0].interactionId, first.conversationId)
  assert.equal(await inbox.claimNext(), undefined)
  assert.equal(await receive('普通聊天问题', 'plain'), false)

  await inbox.ack(first.claimToken)
  const second = await inbox.claimNext()
  assert.equal(second.conversationId, first.conversationId)
  assert.equal(second.text, '刚才那份再加一段风险')
  await inbox.ack(second.claimToken)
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
