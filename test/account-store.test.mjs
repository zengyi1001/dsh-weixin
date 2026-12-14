import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SqliteChannelStore } from '../lib/src/channel/store.js'
import { AccountConfigStore } from '../lib/src/accounts/store.js'

test('AccountConfigStore persists multi-user configs with safe defaults and optimistic concurrency', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-weixin-accounts-'))
  const dbPath = join(dir, 'channel.sqlite')
  try {
    const store1 = await SqliteChannelStore.open(dbPath)
    const accounts1 = new AccountConfigStore(store1.database())

    const first = accounts1.create({
      accountId: 'acc-1',
      bindingEpoch: 'epoch-1',
      label: '工作微信',
      allowPush: true,
    })
    assert.equal(first.enabled, true)
    assert.equal(first.allowPush, true)
    assert.equal(first.routing.mode, 'auto')
    assert.equal(first.routing.allowPinnedSession, false)
    assert.equal(first.routing.onPinnedUnavailable, 'reject')
    assert.equal(first.revision, 1)

    const updated = accounts1.update('acc-1', {
      expectedRevision: 1,
      label: '主号',
      allowPush: false,
      routing: {
        mode: 'pinned',
        allowPinnedSession: true,
        pinnedSessionId: 'session-abc',
        pinnedSessionTitle: '项目开发会话',
        onPinnedUnavailable: 'fallback_auto',
      },
      inboundPlugins: ['plugin-a', 'plugin-a'],
    })
    assert.equal(updated.revision, 2)
    assert.equal(updated.label, '主号')
    assert.equal(updated.allowPush, false)
    assert.equal(updated.routing.mode, 'pinned')
    assert.equal(updated.routing.allowPinnedSession, true)
    assert.equal(updated.routing.pinnedSessionId, 'session-abc')
    assert.deepEqual(updated.inboundPlugins, ['plugin-a'])

    assert.throws(() => accounts1.update('acc-1', { expectedRevision: 1, label: '过期版本' }), /已被其他窗口更新/)
    assert.throws(() => accounts1.update('acc-1', {
      expectedRevision: 2,
      routing: { mode: 'pinned', allowPinnedSession: true, onPinnedUnavailable: 'reject' },
    }), /请选择要投递的目标/)

    accounts1.create({
      accountId: 'acc-2',
      bindingEpoch: 'epoch-2',
      label: '副号',
      routing: {
        mode: 'pinned',
        allowPinnedSession: true,
        pinnedSessionId: 'session-abc',
        onPinnedUnavailable: 'reject',
      },
    })
    assert.equal(accounts1.countAccountsPinnedTo('session-abc'), 2)
    store1.close()

    const store2 = await SqliteChannelStore.open(dbPath)
    const accounts2 = new AccountConfigStore(store2.database())
    assert.equal(accounts2.list().length, 2)
    assert.equal(accounts2.get('acc-1')?.routing.pinnedSessionId, 'session-abc')
    assert.equal(accounts2.delete('acc-2'), true)
    assert.equal(accounts2.list().length, 1)
    store2.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
