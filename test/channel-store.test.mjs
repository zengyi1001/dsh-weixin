import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
