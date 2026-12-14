import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Satori, { toText, h } from '@deepseek-ai/cordis-plugin-im-core'
import { weixinPlatform, registration } from '../lib/im/src/im/platform.js'

const auth = { botId: 'bot', token: 'secret', ownerId: 'owner' }
const bot = { id: 'bot-1234', platform: 'weixin', ...registration(auth) }

async function receive(t, messages, debounceMs, maxInputBytes = 262144, verify) {
  const dir = await mkdtemp(join(tmpdir(), 'wx-release-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('im', { config: { maxInputBytes }, history: { get: () => undefined } })
  await ctx.plugin(Satori)
  const received = []
  const done = Promise.withResolvers()
  ctx.on('satori/receive', (session) => {
    received.push(session.event.message)
    if (received.reduce((n, m) => n + 1 + m.aliases.length, 0) >= messages.length) done.resolve()
  })
  let first = true
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.pathname.includes('/msg/notify')) return Response.json({})
    if (url.pathname.endsWith('/sendmessage')) {
      assert.equal(JSON.parse(opts.body).msg.context_token, 'ctx-1')
      return Response.json({})
    }
    if (first) {
      first = false
      return Response.json({ msgs: messages, get_updates_buf: 'next' })
    }
    return new Promise((_, reject) =>
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true }),
    )
  })
  const platform = weixinPlatform(dir)
  await ctx.plugin(platform.adapter, platform.adapterConfig(bot, { debounceMs }, bot.secret))
  await done.promise
  if (verify) await verify(ctx.bots[0], received)
  return received
}

function textMessage(id, text, refText) {
  return {
    message_id: String(id),
    from_user_id: 'owner',
    context_token: `ctx-${id}`,
    item_list: [
      {
        type: 1,
        text_item: { text },
        ...(refText === undefined
          ? {}
          : {
              ref_msg: { svr_id: `quoted-${id}`, message_item: { type: 1, text_item: { text: refText } } },
            }),
      },
    ],
  }
}

test('a quoted /new remains separate from the following 你好 message', { timeout: 5000 }, async (t) => {
  const received = await receive(t, [textMessage(1, '/new', '引用内容'), textMessage(2, '你好')], 80)
  assert.equal(received.length, 2)
  assert.equal(toText(received[0].quote.content), '引用内容')
  assert.deepEqual(
    received.map((m) => toText(m.content)),
    ['/new', '你好'],
  )
})

test('twelve full-length quotes stay intact and separate', { timeout: 5000 }, async (t) => {
  const messages = Array.from({ length: 12 }, (_, i) => textMessage(i + 1, 'hello' + i, '文'.repeat(4000)))
  const received = await receive(t, messages, 80)
  assert.equal(received.length, 12)
  for (const [i, m] of received.entries()) {
    assert.equal(toText(m.content), 'hello' + i)
    assert.equal(toText(m.quote.content), '文'.repeat(4000))
  }
})

for (const maxInputBytes of [262144, 45000]) {
  test('split converted text at host budget ' + maxInputBytes, { timeout: 7000 }, async (t) => {
    const messages = Array.from({ length: 30 }, (_, i) =>
      textMessage(i + 1, String(i) + '微信消息'.repeat(750)),
    )
    const received = await receive(t, messages, 80, maxInputBytes)
    assert.ok(received.length > 1 && received.length < messages.length)
    assert.ok(
      received.every(
        (m) => Buffer.byteLength(JSON.stringify({ ...m, text: toText(m.content) })) + 512 <= maxInputBytes,
      ),
    )
    assert.deepEqual(
      received.flatMap((m) => toText(m.content).split('\n')),
      messages.map((m) => m.item_list[0].text_item.text),
    )
    assert.deepEqual(
      received.flatMap((m) => [...m.aliases, m.id]),
      messages.map((m) => m.message_id),
    )
  })
}

test(
  'a targeted reply after 129 messages uses the first token, never the newest',
  { timeout: 5000 },
  async (t) => {
    const messages = Array.from({ length: 129 }, (_, i) => textMessage(i + 1, 'hello'))
    await receive(t, messages, 0, 262144, async (bot, events) => {
      const { chat, referrer } = events[0]
      assert.equal(JSON.stringify(referrer).includes('ctx-'), false)
      await bot.send({ chat, referrer }, h.text('reply'))
      await assert.rejects(
        bot.sendPayload(
          { type: 'text', text: 'reply' },
          { chat, referrer: { messageId: 'missing' } },
          { options: {} },
        ),
        /原消息/,
      )
    })
  },
)

test(
  'one oversized original and its successor survive a restart with a higher host budget',
  { timeout: 5000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'wx-recovery-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const platform = weixinPlatform(dir)
    const received = []
    const paused = Promise.withResolvers()
    const completed = Promise.withResolvers()
    let first = true
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (url.pathname.includes('/msg/notify')) {
        if (!first) paused.resolve()
        return Response.json({})
      }
      if (first) {
        first = false
        return Response.json({
          msgs: [textMessage(1, '文'.repeat(4000)), textMessage(2, 'next')],
          get_updates_buf: 'next',
        })
      }
      return new Promise((_, reject) =>
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true }),
      )
    })
    async function boot(limit) {
      const ctx = new Context()
      ctx.provide('im', { config: { maxInputBytes: limit } })
      await ctx.plugin(Satori)
      ctx.on('satori/receive', (s) => {
        received.push(toText(s.event.message.content))
        if (received.length === 2) completed.resolve()
      })
      await ctx.plugin(platform.adapter, platform.adapterConfig(bot, {}, bot.secret)).await()
      return ctx
    }
    const small = await boot(8192)
    await paused.promise
    await small.fiber.dispose()
    assert.deepEqual(received, [])
    const normal = await boot(262144)
    t.after(() => normal.fiber.dispose())
    await completed.promise
    assert.deepEqual(received, ['文'.repeat(4000), 'next'])
  },
)
