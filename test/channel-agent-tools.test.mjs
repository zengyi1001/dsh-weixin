import assert from 'node:assert/strict'
import test from 'node:test'
import { ChannelAgentTools } from '../lib/src/channel/agent-tools.js'

test('configured plugin tools are visible only in authorized scopes and rechecked before execution', async () => {
  const tools = new ChannelAgentTools()
  const scope = () => {
    const installed = new Map()
    return { installed, tools: { register(tool, options) {
      installed.set(tool.name, { tool, options })
      return () => installed.delete(tool.name)
    } } }
  }
  const allowed = scope(), denied = scope()
  let enabled = true
  const first = tools.install(allowed, id => enabled && id === 'taskboard')
  const second = tools.install(denied, () => false)
  let calls = 0
  const remove = tools.register('taskboard', [{ name: 'taskboard_query', parameters: { type: 'object' },
    output: { schema: { type: 'number' }, render: () => [] }, async execute() { return ++calls } }])
  const installed = allowed.installed.get('taskboard_query')
  assert.equal(installed.options.when({}), true)
  assert.equal(denied.installed.get('taskboard_query').options.when({}), false)
  assert.equal(await installed.tool.execute({}, {}), 1)
  enabled = false
  assert.equal(first.has('taskboard_query'), false)
  await assert.rejects(installed.tool.execute({}, {}), /no longer available/)
  enabled = true
  second.dispose()
  assert.equal(denied.installed.size, 0)
  assert.equal(first.has('taskboard_query'), true)
  remove()
  assert.equal(allowed.installed.size, 0)
  await assert.rejects(installed.tool.execute({}, {}), /no longer available/)
  assert.equal(calls, 1)
  first.dispose()
})
