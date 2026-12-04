import assert from 'node:assert/strict'
import test from 'node:test'
import { formatRoleAttribution, showsRoleAttribution, splitRoleAttribution } from '../lib/src/role-attribution.js'

test('keeps the untouched singleton default role unattributed', () => {
  assert.equal(showsRoleAttribution({ id: 'default', name: '默认', prompt: '', model: null }, 1), false)
})

test('attributes configured roles and repeats the header across complete chunks', () => {
  const role = { id: 'default', name: '助手', prompt: 'Be helpful.', model: null }
  assert.equal(showsRoleAttribution(role, 1), true)
  assert.equal(showsRoleAttribution({ ...role, prompt: '' }, 2), true)
  const body = '🙂'.repeat(2500)
  const chunks = splitRoleAttribution(role.name, body)
  assert.equal(chunks.length, 2)
  assert.ok(chunks.every(chunk => chunk.startsWith(formatRoleAttribution(role.name, ''))))
  assert.equal(chunks.map(chunk => chunk.slice(formatRoleAttribution(role.name, '').length)).join(''), body)
  assert.ok(chunks.every(chunk => Array.from(chunk).length <= 2000))
})
