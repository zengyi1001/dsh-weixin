import assert from 'node:assert/strict'
import test from 'node:test'
import { polishPrompt } from '../lib/src/prompt-polish.js'

const defaultModel = { provider: 'default-provider', model: 'default-model' }

function fixture(stream) {
  const calls = []
  const ctx = {
    agentDefaultModel: { currentSelection: () => defaultModel },
    llm: { stream: options => { calls.push(options); return stream(options) } },
  }
  return { ctx, calls }
}

test('uses selected model in a one-shot request with no history or tools', async () => {
  const { ctx, calls } = fixture(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Rewritten role prompt.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const result = await polishPrompt(ctx, {
    name: 'Editor', prompt: 'Edit the text.', model: { provider: 'chosen', model: 'writer' },
  }, new AbortController().signal)
  assert.deepEqual(result, { prompt: 'Rewritten role prompt.' })
  assert.equal(calls[0].provider, 'chosen')
  assert.equal(calls[0].model, 'writer')
  assert.deepEqual(calls[0].messages.map(message => message.role), ['user'])
  assert.deepEqual(calls[0].tools, [])
  assert.match(calls[0].system, /Never add permissions/)
})

test('uses DSH default model when draft has no selection', async () => {
  const { ctx, calls } = fixture(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Draft' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  await polishPrompt(ctx, { name: 'Writer', prompt: 'Write.', model: null }, new AbortController().signal)
  assert.equal(calls[0].provider, defaultModel.provider)
  assert.equal(calls[0].model, defaultModel.model)
})

test('rejects blank input and empty or incomplete output with local errors', async () => {
  const empty = fixture(async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })
  await assert.rejects(polishPrompt(empty.ctx, { name: 'Role', prompt: '  ', model: null }, new AbortController().signal),
    error => error.code === 'prompt-empty')
  await assert.rejects(polishPrompt(empty.ctx, { name: 'Role', prompt: 'Source', model: null }, new AbortController().signal),
    error => error.code === 'polish-empty')
  const incomplete = fixture(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Partial' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })
  await assert.rejects(polishPrompt(incomplete.ctx, { name: 'Role', prompt: 'Source', model: null }, new AbortController().signal),
    error => error.code === 'polish-empty')
})

test('does not expose provider errors', async () => {
  const { ctx } = fixture(async function* () { throw new Error('secret prompt text in provider error') })
  await assert.rejects(polishPrompt(ctx, { name: 'Role', prompt: 'Source', model: null }, new AbortController().signal),
    error => error.code === 'polish-failed' && !error.message.includes('secret'))
})
