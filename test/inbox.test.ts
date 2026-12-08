import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { applyScheduleWeixin } from '../lib/src/plugin.js'
import { ScheduleOperations } from '../lib/src/operations.js'

type Prompt = { text: string; stateRef: string; expectedAnswers: string[] }
type Input = { requestId: string; text: string; conversationId?: string; waitId?: string; stateRef?: string }

async function until<T>(check: () => T | undefined): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = check()
    if (value !== undefined) return value
    await wait(10)
  }
  throw new Error('Timed out waiting for inbox')
}

function fixture(profileDir: string) {
  const queue = []
  const prompts = new Map<string, Prompt>()
  const messages = new Map<string, string>()
  const acked = new Set<string>()
  const modelInputs = []
  let writeCount = 0
  let current = true
  let nativeGuard = false
  let wake = () => {}
  let stop: (() => Promise<void>) | undefined
  const services = {
    profileContext: { dir: profileDir },
    agentDefaultModel: { currentSelection: () => ({ provider: 'test', model: 'test' }) },
    schedule: {
      create: async (request, _, signal) => {
        if (nativeGuard) {
          current = false
          signal.throwIfAborted()
        }
        writeCount++
        return { title: request.title, status: 'active' }
      },
    },
    llm: { async *stream({ messages }) {
      const body = JSON.parse(messages[0].content[0].text)
      modelInputs.push(body)
      if (body.text === '创建测试定时任务') {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'proposal-test', name: 'create_schedule',
          arguments: JSON.stringify({ title: '测试定时任务', prompt: '保存检查结果', timing: { kind: 'after', after_seconds: 3600 } }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify({ kind: 'reply', text: '定时任务测试回复' }) } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    } },
    weixinChannel: { registerConsumer: () => ({
      requestAccess() { return { requestId: 'test-grant' } },
      getAccess() { return [] },
      registerCapability: ({ capabilityId }) => {
        assert.equal(capabilityId, 'schedule-read')
        return { targetId: 'schedule-target', inbox: {
          onAvailable(listener) { wake = listener; return () => {} },
          claimNext: async () => queue.shift(),
          ack: async id => { acked.add(id) },
          release: async () => {},
        } }
      },
    }) },
  }
  applyScheduleWeixin({ get: name => services[name], logger: { warn() {} }, on: () => () => {}, effect: install => { stop = install() } })
  return {
    add(input: Input) {
      queue.push({ conversationId: 'schedule-conversation', ...input, claimToken: input.requestId,
        assertCurrent() { if (!current) throw new Error('Grant was revoked') },
        requestReply: async prompt => { prompts.set(input.requestId, prompt); return { waitId: input.requestId + ':wait', status: 'waiting' } },
        reply: async ({ text }) => { messages.set(input.requestId, text); return { status: 'accepted' } },
      })
      wake()
    },
    async propose(requestId: string) {
      this.add({ requestId, text: '创建测试定时任务' })
      return until(() => prompts.get(requestId))
    },
    message: (requestId: string) => until(() => messages.get(requestId)),
    acked: (requestId: string) => until(() => acked.has(requestId) || undefined),
    modelInputs,
    writes: () => writeCount,
    revokeInsideNativeWrite: () => { nativeGuard = true },
    close: async () => stop?.(),
  }
}

test('only a matching confirmation can write, and the same inbound request never writes twice', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'schedule-inbox-'))
  const harness = fixture(dir)
  t.after(async () => { await harness.close(); await rm(dir, { recursive: true, force: true }) })
  const prompt = await harness.propose('original')
  assert.equal(harness.writes(), 0)
  const [accept] = prompt.expectedAnswers
  harness.add({ requestId: 'other-session', text: accept, conversationId: 'different', stateRef: prompt.stateRef, waitId: 'original:wait' })
  assert.match(await harness.message('other-session'), /失效/u)
  harness.add({ requestId: 'wrong-wait', text: accept, stateRef: prompt.stateRef, waitId: 'stale:wait' })
  assert.match(await harness.message('wrong-wait'), /失效/u)
  harness.add({ requestId: 'without-wait', text: accept })
  assert.match(await harness.message('without-wait'), /测试回复/u)
  assert.equal(harness.writes(), 0)
  const input = { requestId: 'approved', text: accept, waitId: 'original:wait', stateRef: prompt.stateRef }
  harness.add(input)
  await harness.acked(input.requestId)
  assert.match(await harness.message(input.requestId), /已创建/u)
  assert.equal(harness.writes(), 1)
  harness.add(input)
  harness.add({ requestId: 'history-check', text: '它是什么时候运行的' })
  await harness.acked('history-check')
  assert.equal(harness.writes(), 1)
  assert.match(JSON.stringify(harness.modelInputs.at(-1).recent), /已创建/u)
})

test('the native queue rechecks authorization and uncertain writes stay blocked after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'schedule-inbox-restart-'))
  const harness = fixture(dir)
  t.after(async () => { await rm(dir, { recursive: true, force: true }) })
  const prompt = await harness.propose('original')
  harness.revokeInsideNativeWrite()
  const input = { requestId: 'confirmed', text: prompt.expectedAnswers[0], waitId: 'original:wait', stateRef: prompt.stateRef }
  harness.add(input)
  assert.match(await harness.message(input.requestId), /尚未确认/u)
  assert.equal(harness.writes(), 0)
  await harness.close()
  const restarted = fixture(dir)
  t.after(async () => restarted.close())
  restarted.add(input)
  assert.match(await restarted.message(input.requestId), /尚未确认/u)
  assert.equal(restarted.writes(), 0)
})

test('durable operation reservation is unique across connections', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'schedule-journal-'))
  const first = new ScheduleOperations(dir)
  const second = new ScheduleOperations(dir)
  t.after(async () => { first.close(); second.close(); await rm(dir, { recursive: true, force: true }) })
  assert.equal(first.start('same-request'), true)
  assert.equal(second.start('same-request'), false)
  assert.deepEqual(second.read('same-request'), { kind: 'started' })
  first.complete('same-request', '已提交')
  assert.deepEqual(second.read('same-request'), { kind: 'completed', text: '已提交' })
})
