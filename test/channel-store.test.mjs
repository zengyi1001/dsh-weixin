import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SqliteChannelStore } from '../lib/src/channel/store.js'

const target = {
  targetId: 'weekly-report', title: 'Weekly report', description: 'Build a report',
  examples: ['Create the weekly report'], accepts: ['text'], repliesWith: ['text', 'file'],
  ref: { kind: 'plugin-capability', consumerId: 'reports', capabilityId: 'weekly' },
}

test('inbox restores unconfirmed messages and lets another conversation progress while one is leased', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'weixin-inbox-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const database = join(directory, 'channel.sqlite')
  const scope = { bindingEpoch: 'binding', peerId: 'owner', targetId: target.targetId }
  const time = 1000
  let store = await SqliteChannelStore.open(database)
  try {
    const enqueue = (interactionId, requestId, payload = {}) => store.enqueueInbound({ ...scope, interactionId,
      requestId, messageId: requestId, payload, receivePermission: 'inbound.explicit', receivedAt: time })
    assert.ok(enqueue('site', 'site-1').accepted)
    assert.ok(enqueue('site', 'site-2').accepted)
    assert.ok(enqueue('sales', 'sales-1').accepted)
    assert.ok(enqueue('private-auto', 'auto-1', { requireAuto: true }).accepted)
    const claim = (workerId, at) => store.claimInbox({ ...scope, workerId, at, leaseMs: 10,
      permissions: ['inbound.explicit'] })
    const site = claim('first', time)
    assert.equal(site.requestId, 'site-1')
    const sales = claim('other', time)
    assert.equal(sales.requestId, 'sales-1')
    assert.ok(store.ackInbox({ inboxId: sales.inboxId, workerId: 'other', at: time }))
    assert.equal(claim('third', time), undefined)
    store.close()
    store = await SqliteChannelStore.open(database)
    assert.equal(store.ackInbox({ inboxId: site.inboxId, workerId: 'first', at: time + 10 }), false)
    assert.equal(claim('resume', time + 10).requestId, site.requestId)
    assert.ok(store.ackInbox({ inboxId: site.inboxId, workerId: 'resume', at: time + 10 }))
    assert.equal(claim('next', time + 10).requestId, 'site-2')
  } finally { store.close() }
})

test('SQLite channel store persists targets, scopes approvals and revokes only the request', async () => {
  const store = await SqliteChannelStore.open(':memory:')
  try {
    store.putConsumer({ consumerId: 'reports', title: 'Reports', version: '1' })
    store.putTarget(target, 'reports')
    assert.deepEqual(store.getTarget(target.targetId), target)
    const spec = { permissions: ['send.text'], targetId: target.targetId, bindingEpoch: 'binding-A', version: '1' }
    const first = store.createAccessRequest({ requestId: 'request-1', consumerId: 'reports', targetId: target.targetId, spec })
    const duplicate = store.createAccessRequest({ requestId: 'request-2', consumerId: 'reports', targetId: target.targetId, spec })
    assert.equal(duplicate.requestId, first.requestId)
    store.decideAccessRequest({ requestId: first.requestId, status: 'approved' })
    assert.equal(store.hasGrant({ consumerId: 'reports', targetId: target.targetId, bindingEpoch: 'binding-A', permission: 'send.text' }), true)
    assert.equal(store.hasGrant({ consumerId: 'reports', targetId: target.targetId, bindingEpoch: 'binding-B', permission: 'send.text' }), false)
    store.createAccessRequest({ requestId: 'request-3', consumerId: 'reports', targetId: target.targetId, spec: { ...spec, version: '2' } })
    store.decideAccessRequest({ requestId: 'request-3', status: 'approved' })
    const revoked = store.decideAccessRequest({ requestId: first.requestId, status: 'revoked' })
    assert.equal(revoked.status, 'revoked')
    assert.equal(store.hasGrant({ consumerId: 'reports', targetId: target.targetId, bindingEpoch: 'binding-A', permission: 'send.text' }), true)
    assert.equal(store.createAccessRequest({ requestId: 'request-4', consumerId: 'reports', targetId: target.targetId, spec }).requestId, first.requestId)
    assert.equal(store.decideAccessRequest({ requestId: first.requestId, status: 'approved' }).status, 'approved')
    store.decideAccessRequest({ requestId: first.requestId, status: 'revoked' })
    const denied = store.createAccessRequest({ requestId: 'request-denied', consumerId: 'reports', targetId: target.targetId, spec: { ...spec, version: '3' } })
    store.decideAccessRequest({ requestId: denied.requestId, status: 'denied' })
    assert.equal(store.decideAccessRequest({ requestId: denied.requestId, status: 'approved' }).status, 'approved')
  } finally { store.close() }
})

test('inbound dedupe and reply wait claim are atomic; outbound idempotency detects changed content', async () => {
  const store = await SqliteChannelStore.open(':memory:')
  try {
    store.createInteraction({ interactionId: 'i1', bindingEpoch: 'binding-A', peerId: 'owner', targetId: target.targetId, destinationRef: 'owner-ref' })
    store.createReplyWait({ waitId: 'w1', interactionId: 'i1', bindingEpoch: 'binding-A', peerId: 'owner', targetId: target.targetId, prompt: { taskLabel: 'Report', text: 'Which week?', expiresAt: Date.now() + 10_000 }, expiresAt: Date.now() + 10_000 })
    const claim = { bindingEpoch: 'binding-A', peerId: 'owner', messageId: 'm1', requestId: 'r1', waitId: 'w1' }
    assert.equal(store.claimInbound(claim), true)
    assert.equal(store.hasInbound({ bindingEpoch: 'binding-A', peerId: 'owner', messageId: 'm1' }), true)
    assert.equal(store.claimInbound({ ...claim, messageId: 'm1-again', requestId: 'r2' }), false)
    assert.equal(store.listOpenWaits('binding-A', 'owner').length, 0)
    const outbound = { deliveryId: 'd1', bindingEpoch: 'binding-A', consumerId: 'reports', peerId: 'owner', idempotencyKey: 'key-1', contentHash: 'abc', partCount: 2 }
    assert.equal(store.createOutbound(outbound).kind, 'created')
    assert.equal(store.createOutbound({ ...outbound, deliveryId: 'd2' }).kind, 'existing')
    assert.equal(store.createOutbound({ ...outbound, deliveryId: 'd3', contentHash: 'different' }).kind, 'conflict')
    store.updateOutboundPart('d1', 0, 'accepted')
    const receipt = store.updateOutboundPart('d1', 1, 'accepted')
    assert.equal(receipt.status, 'accepted')
    assert.equal(receipt.acceptedParts, 2)

    const interrupted = { ...outbound, deliveryId: 'd4', idempotencyKey: 'key-4', partCount: 2 }
    store.createOutbound(interrupted)
    store.updateOutboundPart('d4', 0, 'accepted')
    store.updateOutboundPart('d4', 1, 'in_flight')
    store.recoverOutboundAfterRestart()
    const recovered = store.getOutbound('d4')
    assert.equal(recovered.status, 'unknown')
    assert.equal(recovered.acceptedParts, 1)
  } finally { store.close() }
})

test('routing traces are scoped, idempotent, and receive accepted inbox/reply metadata', async () => {
  const store = await SqliteChannelStore.open(':memory:')
  try {
    const key = { bindingEpoch: 'epoch-a', peerId: 'owner', messageId: 'm1' }
    store.putRoute({ ...key, requestId: 'r1', userText: 'make a report', decision: 'default', strategy: 'exact', outcome: 'selected', accessVersion: 'v1' })
    store.putRoute({ ...key, userText: 'changed text', decision: 'invoke', strategy: 'model', outcome: 'changed' })
    store.noteRouteReply('epoch-a', 'owner', 'r1', 'done', false)
    store.noteRouteReply('epoch-a', 'owner', 'r1', 'duplicate', true)
    let rows = store.listRoutes('epoch-a', 'owner')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].userText, 'make a report')
    assert.equal(rows[0].replyText, 'done')
    assert.equal(rows[0].hasFile, true)
    assert.equal(rows[0].accessVersion, 'v1')
    assert.equal(store.listRoutes('epoch-b', 'owner').length, 0)

    store.enqueueInbound({ bindingEpoch: 'epoch-a', peerId: 'owner', messageId: 'm2', requestId: 'r2',
      targetId: target.targetId, interactionId: 'i2', accessVersion: 'v2', payload: {},
      routeTrace: { userText: 'build weekly report', decision: 'invoke', strategy: 'model', outcome: 'accepted' } })
    rows = store.listRoutes('epoch-a', 'owner')
    assert.equal(rows[1].requestId, 'r2')
    assert.equal(rows[1].outcome, 'accepted')

    store.putRoute({ bindingEpoch: 'epoch-a', peerId: 'owner', messageId: 'm3', userText: 'continue', decision: 'default', strategy: 'exact', outcome: 'selected' })
    store.linkClawbotRoute('epoch-a', 'owner', 'm3', 'r3', 'i3', 'queued')
    assert.equal(store.listRoutes('epoch-a', 'owner')[2].interactionId, 'i3')
    assert.equal(store.listRoutes('epoch-a', 'owner')[2].outcome, 'queued')

    store.writeRoutingClarification('epoch-a', 'owner', { text: 'Which one?', choices: [] }, Date.now() + 10_000)
    assert.deepEqual(store.readRoutingClarification('epoch-a', 'owner'), { text: 'Which one?', choices: [] })
    store.clearRoutingClarification('epoch-a', 'owner')
    assert.equal(store.readRoutingClarification('epoch-a', 'owner'), undefined)
  } finally { store.close() }
})

test('message history is scoped, paginated and linked to the exact routed reply', async () => {
  const store = await SqliteChannelStore.open(':memory:')
  try {
    store.putTarget(target)
    const input = { bindingEpoch: 'binding-a', peerId: 'owner-private-id', id: 'transport-1',
      direction: 'inbound', source: 'Owner', status: 'received', createdAt: Date.now() }
    store.recordMessage({ ...input, text: '/approve 0123456789abcdef' })
    store.recordMessage({ ...input, peerId: 'other-private-id', text: 'Different chat' })
    store.recordMessage({ ...input, bindingEpoch: 'binding-b', text: 'Different binding' })
    store.putRoute({ bindingEpoch: input.bindingEpoch, peerId: input.peerId, messageId: input.id, requestId: 'request-1',
      targetId: target.targetId, interactionId: 'conversation-1', userText: '', decision: 'continue', strategy: 'model', outcome: 'queued' })
    store.recordMessage({ ...input, id: 'outbound-1', direction: 'outbound', source: 'Reports',
      requestId: 'request-1', status: 'queued', attachments: ['report.md'] })
    store.updateMessageStatus(input.bindingEpoch, 'outbound-1', 'accepted')

    const first = store.listMessages(input.bindingEpoch, { limit: 2 })
    assert.ok(first.nextCursor)
    const second = store.listMessages(input.bindingEpoch, { before: first.nextCursor })
    const rows = [...first.items, ...second.items]
    assert.equal(new Set(rows.map(item => item.id)).size, 3)
    assert.equal(new Set(rows.map(item => item.peer)).size, 2)
    const routed = rows.find(item => item.route?.decision === 'continue')
    assert.ok(routed)
    assert.equal(routed.route.capability, 'Weekly report')
    assert.ok(!routed.text.includes('0123456789abcdef'))
    assert.ok(rows.every(item => !item.peer.includes('private-id')))
    assert.equal(store.messageDetails('binding-b', routed.id), undefined)
    const reply = store.messageDetails('binding-a', routed.id)?.related[0]
    assert.deepEqual([reply.source, reply.status, reply.attachments[0]], ['Reports', 'accepted', 'report.md'])
  } finally { store.close() }
})

test('business history groups routed replies and proactive messages without joining unrelated chats', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'weixin-business-history-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'channel.sqlite')
  let store = await SqliteChannelStore.open(filename)
  try {
    const epoch = 'binding-a'
    const peerId = 'owner'
    const time = Date.now()
    const record = (id, fields = {}) => store.recordMessage({
      bindingEpoch: epoch, peerId, id, direction: 'outbound', source: 'Same title',
      status: 'accepted', createdAt: time, text: id, ...fields,
    })
    store.putConsumer({ consumerId: 'reports', title: 'Same title', version: '1' })
    store.putConsumer({ consumerId: 'other', title: 'Same title', version: '1' })
    store.putTarget(target, 'reports')
    record('report-question', { direction: 'inbound', status: 'received' })
    store.putRoute({
      bindingEpoch: epoch, peerId, messageId: 'report-question', targetId: target.targetId,
      requestId: 'shared-request', interactionId: 'report-conversation', userText: 'report-question',
      decision: 'continue', strategy: 'model', outcome: 'queued',
    })
    record('report-reply', { requestId: 'shared-request', businessId: 'reports', createdAt: time + 1 })
    record('scheduled-result', { businessId: 'reports', createdAt: time + 2 })
    record('unrelated-peer', { peerId: 'other-peer', businessId: 'reports', requestId: 'shared-request' })
    record('old-binding', { bindingEpoch: 'binding-b', businessId: 'reports', requestId: 'shared-request' })
    record('other-business', { businessId: 'other', requestId: 'shared-request' })
    record('legacy-message')
    store.close()
    store = await SqliteChannelStore.open(filename)
    store.putConsumer({ consumerId: 'reports', title: 'Renamed reports', version: '2' })

    const businesses = store.listMessageBusinesses(epoch).items
    assert.equal(businesses.find(item => item.id === 'plugin:reports')?.name, 'Renamed reports')
    assert.equal(businesses.find(item => item.id === 'plugin:other')?.name, 'Same title')
    assert.equal(businesses.find(item => item.id === 'system:unattributed')?.name, '归属未知')
    assert.equal(businesses.length, 3)
    const groups = store.listMessageGroups(epoch, { businessId: 'plugin:reports' }).items
    const conversation = groups.find(group => group.kind === 'conversation')
    const push = groups.find(group => group.kind === 'push')
    assert.ok(conversation)
    assert.ok(push)
    const messages = (businessId, groupId) => store.listGroupMessages(epoch, { businessId, groupId }).items
    const thread = messages('plugin:reports', conversation.id)
    assert.deepEqual(thread.map(item => item.text), ['report-reply', 'report-question'])
    assert.deepEqual(store.messageDetails(epoch, thread[1].id).related.map(item => item.text), ['report-reply'])
    assert.deepEqual(messages('plugin:reports', push.id).map(item => item.text), ['scheduled-result'])
    assert.deepEqual(messages('plugin:other', conversation.id), [])
    assert.equal(store.listGroupMessages('binding-b', { businessId: 'plugin:reports', groupId: conversation.id }).items.length, 0)
  } finally { store.close() }
})

test('business history searches older messages and preserves pagination with identical timestamps', async () => {
  const store = await SqliteChannelStore.open(':memory:')
  try {
    const bindingEpoch = 'binding'
    const peerId = 'owner'
    const time = Date.now()
    const consumerId = 'reports'
    const businessId = 'plugin:reports'
    store.putConsumer({ consumerId, title: 'Reports', version: '1' })
    store.putTarget(target, consumerId)
    for (const [interactionId, messageText, replyText] of [
      ['older', '旧问题', '归档 MiXeD 50%_'],
      ['newer', '新问题', '归档 mixed 50AB'],
    ]) {
      const requestId = `request-${interactionId}`
      const messageId = `message-${interactionId}`
      store.recordMessage({
        id: messageId, bindingEpoch, peerId, text: messageText,
        direction: 'inbound', source: 'Owner', status: 'received', createdAt: time - 1,
      })
      store.putRoute({
        bindingEpoch, peerId, messageId, requestId, interactionId, userText: messageText,
        targetId: target.targetId, decision: 'continue', strategy: 'model', outcome: 'queued',
      })
      store.recordMessage({
        id: `reply-${interactionId}`, bindingEpoch, peerId, requestId, businessId: consumerId, text: replyText,
        direction: 'outbound', source: 'Reports', status: 'accepted', createdAt: time,
      })
    }
    store.recordMessage({
      id: 'older-followup', bindingEpoch, peerId, text: '补充说明',
      direction: 'inbound', source: 'Owner', status: 'received', createdAt: time + 1,
    })
    store.putRoute({
      bindingEpoch, peerId, messageId: 'older-followup', requestId: 'new-request-for-older',
      interactionId: 'older', userText: '补充说明', targetId: target.targetId, decision: 'continue', strategy: 'model', outcome: 'queued',
    })
    store.recordMessage({
      id: 'newer-followup', bindingEpoch, peerId, text: '新会话继续',
      direction: 'inbound', source: 'Owner', status: 'received', createdAt: time + 1,
    })
    store.putRoute({
      bindingEpoch, peerId, messageId: 'newer-followup', requestId: 'new-request-for-newer',
      interactionId: 'newer', userText: '新会话继续', targetId: target.targetId, decision: 'continue', strategy: 'model', outcome: 'queued',
    })
    const first = store.listMessageGroups(bindingEpoch, { businessId, limit: 1 })
    assert.equal(first.items.length, 1)
    assert.ok(first.nextCursor)
    const second = store.listMessageGroups(bindingEpoch, { businessId, limit: 1, before: first.nextCursor })
    assert.equal(second.items.length, 1)
    assert.notEqual(second.items[0].id, first.items[0].id)
    assert.equal(second.nextCursor, undefined)

    const search = store.listMessageGroups(bindingEpoch, { businessId, search: '归档 mixed 50%_', limit: 1 })
    assert.equal(search.items.length, 1)
    const groupId = search.items[0].id
    const matching = store.listGroupMessages(bindingEpoch, { businessId, groupId, search: '归档 mixed 50%_', limit: 1 })
    assert.deepEqual(matching.items.map(item => item.text), ['归档 MiXeD 50%_'])
    assert.equal(matching.nextCursor, undefined)
    const response = store.listGroupMessages(bindingEpoch, { businessId, groupId, limit: 1 })
    assert.equal(response.items[0].text, '补充说明')
    assert.ok(response.nextCursor)
    const previous = store.listGroupMessages(bindingEpoch, { businessId, groupId, before: response.nextCursor })
    assert.deepEqual(previous.items.map(item => item.text), ['归档 MiXeD 50%_', '旧问题'])
  } finally { store.close() }
})

test('business history upgrades v4 records without rewriting saved routes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'weixin-history-migration-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'channel.sqlite')
  const bindingEpoch = 'binding'
  const peerId = 'owner'
  const businessId = 'plugin:reports'
  let store = await SqliteChannelStore.open(filename)
  try {
    store.putConsumer({ consumerId: 'reports', title: 'Reports', version: '1' })
    store.putTarget(target, 'reports')
    const request = { bindingEpoch, peerId, requestId: 'question' }
    store.recordMessage({
      ...request, id: 'question', direction: 'inbound', status: 'received', source: 'Owner', text: '旧消息',
    })
    store.putRoute({
      ...request, messageId: 'question', targetId: target.targetId, interactionId: 'history',
      userText: '旧消息', decision: 'invoke', strategy: 'model', outcome: 'queued',
    })
    store.createOutbound({
      deliveryId: 'reply', bindingEpoch, peerId, consumerId: 'reply:reports', idempotencyKey: 'reply',
      contentHash: 'reply', partCount: 1,
    })
    store.recordMessage({ ...request, id: 'reply', direction: 'outbound', status: 'accepted', source: 'Reports', text: '旧回复' })
    store.recordMessage({ ...request, id: 'scheduled', direction: 'outbound', status: 'accepted', source: 'ClawBot',
      businessId: 'dsh-weixin/push', text: '计划任务结果' })
    const clawbot = { businessId: 'builtin:clawbot' }
    const [push] = store.listMessageGroups(bindingEpoch, clawbot).items
    assert.equal(push.kind, 'push')
    store.putTarget({ ...target, title: 'Renamed capability' }, 'reports')
    const publicIds = store.listMessages(bindingEpoch).items.map(message => message.id)
    store.close()

    const legacy = new DatabaseSync(filename)
    try {
      legacy.exec(`ALTER TABLE message_ledger DROP COLUMN business_id;
        UPDATE message_ledger SET route_json=json_remove(route_json,'$.businessId') WHERE direction='inbound';
        UPDATE route_records SET created_at=1;`)
    } finally { legacy.close() }

    store = await SqliteChannelStore.open(filename)
    assert.deepEqual(store.listMessages(bindingEpoch).items.map(message => message.id), publicIds)
    assert.deepEqual(store.listRoutes(bindingEpoch, peerId), [])
    const [group] = store.listMessageGroups(bindingEpoch, { businessId }).items
    assert.equal(group.kind, 'conversation')
    const rows = store.listGroupMessages(bindingEpoch, { businessId, groupId: group.id }).items
    assert.deepEqual(new Set(rows.map(item => item.text)), new Set(['旧消息', '旧回复']))
    assert.equal(rows.find(item => item.direction === 'inbound').route.capability, 'Weekly report')
    store.close()
    store = await SqliteChannelStore.open(filename)
    assert.equal(store.listMessageGroups(bindingEpoch, { businessId }).items[0].id, group.id)
  } finally { store.close() }
})

test('exclusive access migrates legacy grants without selecting an owner and survives reopening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'weixin-exclusive-migration-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'channel.sqlite')
  const bindingEpoch = 'existing-binding'
  const consumerId = 'reports'
  const requestId = 'legacy-grant'
  let store = await SqliteChannelStore.open(filename)
  store.putConsumer({ consumerId, title: 'Reports', version: '1' })
  store.putTarget(target, consumerId)
  store.createAccessRequest({ requestId, consumerId, targetId: target.targetId, spec: {
    bindingEpoch, targetId: target.targetId, version: '1', permissions: ['inbound.auto', 'interaction.reply'],
  } })
  store.decideAccessRequest({ requestId, status: 'approved' })
  store.close()
  const legacy = new DatabaseSync(filename)
  legacy.exec('DROP TABLE exclusive_access; PRAGMA user_version = 4')
  legacy.close()

  store = await SqliteChannelStore.open(filename)
  assert.equal(store.exclusiveAccess(bindingEpoch), undefined)
  assert.equal(store.listAccessRequests({ bindingEpoch })[0].status, 'revoked')
  assert.deepEqual(store.getAccess({ consumerId, bindingEpoch, targetId: target.targetId }), [])
  store.decideAccessRequest({ requestId, status: 'approved',
    exclusive: { expectedRequestId: null, conversationId: 'exclusive-conversation', revision: 'revision' } })
  store.close()

  const earlyExclusive = new DatabaseSync(filename)
  earlyExclusive.exec('ALTER TABLE exclusive_access DROP COLUMN revision; PRAGMA user_version = 5')
  earlyExclusive.close()
  store = await SqliteChannelStore.open(filename)
  try {
    assert.equal(store.exclusiveAccess(bindingEpoch).conversationId, 'exclusive-conversation')
    assert.match(store.exclusiveAccess(bindingEpoch).revision, /^[0-9a-f]{32}$/)
    assert.equal(store.exclusiveAccess(bindingEpoch).request.status, 'approved')
    assert.equal(store.exclusiveAccess('another-binding'), undefined)
  } finally { store.close() }
})
