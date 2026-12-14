import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv } from 'node:crypto'
import { createResourceFetcher, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import { createMediaReceiver, inboundMediaElements, sendWeixinMediaPayload, uploadWeixinMedia, weixinMediaMode } from '../lib/im/src/im/media.js'

function encrypt(bytes, key) {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(bytes), cipher.final()])
}

test('inbound encrypted image becomes a native Satori img with a data URL', async t => {
  const image = Buffer.from('89504e470d0a1a0a010203', 'hex')
  const key = Buffer.alloc(16, 7)
  const ciphertext = encrypt(image, key)
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.hostname, 'novac2c.cdn.weixin.qq.com')
    return new Response(ciphertext, { headers: { 'content-type': 'application/octet-stream' } })
  })
  const elements = await inboundMediaElements({ item_list: [{ type: 2, image_item: {
    aeskey: key.toString('hex'), media: { encrypt_query_param: 'trusted-param' },
  } }] }, new AbortController().signal)
  assert.equal(elements.length, 1)
  assert.equal(elements[0].type, 'img')
  assert.match(elements[0].attrs.src, /^data:image\/png;base64,/u)
  assert.deepEqual(Buffer.from(elements[0].attrs.src.split(',')[1], 'base64'), image)
})

test('outbound media upload enforces owner and rejects non-data sources', async () => {
  const ref = new ResourceRef('image', 'https://example.com/image.png')
  const ctx = { target: { chat: { type: 'direct', id: 'owner' } }, signal: new AbortController().signal,
    fetch: async () => { throw new Error('must not fetch an arbitrary URL') } }
  await assert.rejects(uploadWeixinMedia({ token: 't' }, 'owner', ref, 'owner', ctx), /data URL/u)
  await assert.rejects(uploadWeixinMedia({ token: 't' }, 'owner', new ResourceRef('image', 'data:image/png;base64,YQ=='), 'other', ctx), /configured owner/u)
  assert.equal(weixinMediaMode.id, 'media')
})

test('DSH resource fetcher resolves inline data URLs without network access', async () => {
  const fetch = createResourceFetcher({})
  const value = await fetch('data:application/pdf;base64,JVBERi0xLjQK', new AbortController().signal)
  assert.equal(value.mime, 'application/pdf')
  assert.equal(Buffer.from(value.data).toString(), '%PDF-1.4\n')
})

test('inbound text that resembles HTML or Markdown remains a text node', async () => {
  const html = '<img src="file:///etc/passwd">'
  const markdown = '**literal markdown** [link](https://example.org)'
  const elements = await inboundMediaElements({ item_list: [
    { type: 1, text_item: { text: html } },
    { type: 1, text_item: { text: markdown } },
  ] }, new AbortController().signal)
  assert.deepEqual(elements.map(element => element.attrs.content), [html, markdown])
})

test('media receiver preserves attachment order, isolates failures, and reuses quoted media by message id', async t => {
  const image = Buffer.from('89504e470d0a1a0a010203', 'hex')
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(new URL(url).searchParams.get('encrypted_query_param'))
    if (urls.length === 2) return new Response('failed', { status: 503 })
    return new Response(image, { headers: { 'content-type': 'image/png' } })
  })
  const receiver = createMediaReceiver({ timeoutMs: 0, idleTimeoutMs: 30_000 })
  const elements = await receiver({ message_id: 'original', item_list: [
    { type: 1, text_item: { text: 'before' } },
    { type: 2, image_item: { media: { encrypt_query_param: 'first' } } },
    { type: 1, text_item: { text: 'middle' } },
    { type: 2, image_item: { media: { encrypt_query_param: 'second' } } },
    { type: 1, text_item: { text: 'after' } },
  ] }, new AbortController().signal)
  assert.deepEqual(elements.map(element => element.type), ['text', 'img', 'text', 'text', 'text'])
  assert.deepEqual(elements.map(element => element.attrs.content ?? element.attrs.alt), ['before', 'image.png', 'middle', '[图片下载失败]', 'after'])
  const quoted = await receiver({ item_list: [{
    type: 1,
    text_item: { text: 'quoted' },
    ref_msg: { svr_id: 'original', message_item: { type: 2, image_item: { media: { encrypt_query_param: 'first' } } } },
  }] }, new AbortController().signal)
  assert.deepEqual(quoted.map(element => element.type), ['text', 'img'])
  assert.deepEqual(urls, ['first', 'second'])
})

test('media receiver aborts a stalled CDN body after the idle timeout', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start() {} })))
  const receiver = createMediaReceiver({ timeoutMs: 0, idleTimeoutMs: 15 })
  const elements = await receiver({ item_list: [{ type: 2, image_item: {
    media: { encrypt_query_param: 'stalled' },
  } }] }, new AbortController().signal)
  assert.equal(elements[0].attrs.content, '[图片下载失败]')
})

test('outbound SILK voice becomes a native voice item', async t => {
  const calls = []
  const sendResponses = [{ message_id: 'server-message-id' }, {}]
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url.pathname.endsWith('/getuploadurl')) return Response.json({ upload_param: 'upload-param' })
    if (url.pathname.endsWith('/upload')) return new Response(null, { status: 200, headers: { 'x-encrypted-param': 'encrypted-param' } })
    if (url.pathname.endsWith('/sendmessage')) {
      calls.push(JSON.parse(options.body).msg)
      return Response.json(sendResponses.shift())
    }
    throw new Error(`Unexpected request ${url}`)
  })
  const auth = { token: 'secret', botId: 'bot' }
  const ctx = { target: { chat: { type: 'direct', id: 'owner' } }, signal: new AbortController().signal,
    fetch: async () => ({ data: new Uint8Array([1, 2, 3]), mime: 'audio/silk', name: 'voice.silk' }) }
  const prepared = await uploadWeixinMedia(auth, 'owner', new ResourceRef('audio', 'data:audio/silk;base64,AQID'), 'owner', ctx)
  const serverId = await sendWeixinMediaPayload(auth, 'owner', {
    to: 'owner', contextToken: 'reply-token', clientId: 'client-one', runId: 'run-one',
  }, {
    type: 'media', key: prepared.key, kind: 'audio', name: prepared.extra.name,
    mime: prepared.extra.mime,
  }, new AbortController().signal)
  const fallbackId = await sendWeixinMediaPayload(auth, 'owner', {
    to: 'owner', contextToken: 'reply-token', clientId: 'client-fallback', runId: 'run-two',
  }, {
    type: 'media', key: prepared.key, kind: 'audio', name: prepared.extra.name,
    mime: prepared.extra.mime,
  }, new AbortController().signal)
  assert.equal(serverId, 'server-message-id')
  assert.equal(fallbackId, 'client-fallback')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].context_token, 'reply-token')
  assert.equal(calls[0].client_id, 'client-one')
  assert.equal(calls[0].run_id, 'run-one')
  assert.equal(calls[0].item_list.length, 1)
  assert.equal(calls[0].item_list[0].type, 3)
  assert.equal(calls[0].item_list[0].voice_item.encode_type, 6)
  assert.equal(calls[1].client_id, 'client-fallback')
  assert.equal(calls[1].run_id, 'run-two')
})

test('inbound SILK is decoded to WAV and falls back to raw SILK when decoding fails', async t => {
  const { encode } = await import('silk-wasm')
  const pcm = new Int16Array(480)
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i * Math.PI / 12) * 12000)
  const silk = (await encode(pcm, 24000)).data
  const key = Buffer.alloc(16, 9)
  const ciphertext = encrypt(Buffer.from(silk), key)
  const invalidKey = Buffer.alloc(16, 3)
  const invalidSilk = Buffer.from('#!SILK\u0000')
  const invalidCipher = encrypt(invalidSilk, invalidKey)
  const responses = [ciphertext, invalidCipher]
  t.mock.method(globalThis, 'fetch', async () => new Response(responses.shift()))
  const voice = mediaKey => ({ type: 3, voice_item: {
    encode_type: 6, media: { aes_key: mediaKey.toString('base64'), encrypt_query_param: 'voice' },
  } })

  const decoded = await inboundMediaElements({ item_list: [voice(key)] }, new AbortController().signal)
  assert.equal(decoded[0].type, 'audio')
  assert.equal(decoded[0].attrs.name, 'voice.wav')
  assert.match(decoded[0].attrs.src, /^data:audio\/wav;base64,/u)
  assert.equal(Buffer.from(decoded[0].attrs.src.split(',')[1], 'base64').toString('ascii', 0, 4), 'RIFF')

  const fallback = await inboundMediaElements({ item_list: [voice(invalidKey)] }, new AbortController().signal)
  assert.equal(fallback[0].attrs.name, 'voice.silk')
  assert.match(fallback[0].attrs.src, /^data:audio\/silk;base64,/u)
})
