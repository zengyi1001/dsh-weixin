import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MediaPrefetch } from '../lib/im/src/im/prefetch.js'

const message = (id) => ({
  message_id: String(id),
  context_token: 'token',
  item_list: [{ type: 2, image_item: {} }],
})
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('prefetch shares each message task, caps concurrency at three, and retains input order', async () => {
  const gates = []
  let active = 0
  let peak = 0
  const receiver = async (msg) => {
    active++
    peak = Math.max(peak, active)
    await new Promise((resolve) => gates.push(resolve))
    active--
    return [msg.message_id]
  }
  const prefetch = new MediaPrefetch(receiver, new AbortController().signal)
  const messages = [1, 2, 3, 4, 5].map(message)
  prefetch.warm(messages)
  const shared = prefetch.get(messages[0])
  assert.equal(prefetch.get(messages[0]), shared)
  await tick()
  assert.equal(peak, 3)
  gates.splice(0).forEach((resolve) => resolve())
  await tick()
  gates.splice(0).forEach((resolve) => resolve())
  await tick()
  gates.splice(0).forEach((resolve) => resolve())
  const results = await Promise.all(messages.map((msg) => prefetch.get(msg)))
  assert.deepEqual(results, [['1'], ['2'], ['3'], ['4'], ['5']])
  assert.equal(peak, 3)
  prefetch.release(messages)
  await prefetch.stop()
})

test('one message failure does not prevent other warmed messages from completing', async () => {
  const prefetch = new MediaPrefetch(async (msg) => {
    if (msg.message_id === 'bad') throw new Error('download failed')
    return [msg.message_id]
  }, new AbortController().signal)
  const [bad, good] = [message('bad'), message('good')]
  prefetch.warm([bad, good])
  await assert.rejects(prefetch.get(bad), /download failed/u)
  assert.deepEqual(await prefetch.get(good), ['good'])
  prefetch.release([bad, good])
  await prefetch.stop()
})

test('plain text bypasses the prefetch queue and quoted text waits for its original', async () => {
  let finishOriginal
  const calls = []
  const prefetch = new MediaPrefetch(async (msg) => {
    calls.push(msg.message_id)
    if (msg.message_id === 'original')
      await new Promise((resolve) => {
        finishOriginal = resolve
      })
    return [msg.message_id]
  }, new AbortController().signal)
  const original = message('original')
  const quotedText = { ...message('quoted'), item_list: [{ type: 1, ref_msg: { svr_id: 'original' } }] }
  prefetch.warm([original])
  const result = prefetch.get(quotedText)
  await tick()
  assert.deepEqual(calls, ['original'])
  finishOriginal()
  assert.deepEqual(await result, ['quoted'])
  prefetch.release([original])
  await prefetch.stop()
})

test('release cancels a queued message and stop aborts active receiver work', async () => {
  const seen = []
  const prefetch = new MediaPrefetch(
    (msg, signal) =>
      new Promise((resolve, reject) => {
        seen.push(msg.message_id)
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
      }),
    new AbortController().signal,
  )
  const messages = [message('a'), message('b'), message('c'), message('d')]
  prefetch.warm(messages)
  await tick()
  const queued = prefetch.get(messages[3])
  prefetch.release([messages[3]])
  await assert.rejects(queued)
  await prefetch.stop()
  await assert.rejects(prefetch.get(messages[0]))
  assert.deepEqual(seen.sort(), ['a', 'b', 'c'])
})
