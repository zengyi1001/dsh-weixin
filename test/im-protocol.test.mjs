import {test} from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {bind, sendText, getUpdates} from '../lib/im/src/ilink.js'
import {resolveQuote, splitText} from '../lib/im/src/im/text.js'

test('64-bit identifiers survive both receive and send', async t => {
  const id = '9223372036854775788'
  const auth = {token:'t'}, signal = new AbortController().signal
  t.mock.method(globalThis,'fetch', async url => new Response(url.pathname.endsWith('getupdates')
    ? '{"msgs":[{"message_id":'+id+'}]}' : '{"message_id":'+id+'}'))
  assert.equal((await getUpdates(auth,'',1000,signal)).msgs[0].message_id,id)
  assert.equal(await sendText(auth,'owner','test','ctx',signal),id)
})

test('partial quote uses exact selection or reports unavailable on mismatch', () => {
  const partial_text = {start:'甲',end:'乙',startindex:1,endindex:0,quotemd5:createHash('md5').update('甲二乙').digest('hex')}
  const items = [{ref_msg:{svr_id:'123',partial_text}}]
  assert.equal(resolveQuote(items,id=>id==='123'?'甲一乙甲二乙':undefined).text,'甲二乙')
  assert.equal(resolveQuote(items,()=> '甲一乙甲三乙').text,'原引用内容不可用')
  const body = 'a'.repeat(3999)+'🐳'
  assert.deepEqual(splitText(body),['a'.repeat(3999),'🐳'])
})

test('expired QR refreshes with a new code',async t=>{
  const responses = [{qrcode:'a',qrcode_img_content:'a'},{status:'expired'},
    {qrcode:'b',qrcode_img_content:'b'},{status:'confirmed',bot_token:'token',ilink_bot_id:'bot',ilink_user_id:'u'}]
  t.mock.method(globalThis,'fetch',async()=>Response.json(responses.shift()))
  const seen = []
  await bind({showQr:async code=>seen.push(code)},new AbortController().signal)
  assert.deepEqual(seen,['a','b'])
})

test('verify PIN is opt in and survives QR refreshes', async t => {
  const payloads = []
  const responses = [
    {qrcode:'a',qrcode_img_content:'a'}, {status:'expired'},
    {qrcode:'b',qrcode_img_content:'b'}, {status:'confirmed',bot_token:'token'},
    {qrcode:'c',qrcode_img_content:'c'}, {status:'expired'},
    {qrcode:'d',qrcode_img_content:'d'}, {status:'confirmed',bot_token:'token'},
  ]
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url.pathname.endsWith('get_bot_qrcode')) payloads.push(JSON.parse(options.body))
    return Response.json(responses.shift())
  })
  const callbacks = {showQr: async () => {}}
  await bind(callbacks, new AbortController().signal)
  await bind(callbacks, new AbortController().signal, true)
  assert.equal(payloads.length, 4)
  assert.equal(payloads[0].bot_spam_business_data, undefined)
  assert.equal(payloads[1].bot_spam_business_data, undefined)
  assert.equal(JSON.parse(Buffer.from(payloads[2].bot_spam_business_data, 'base64').toString()).verify_pin, 1)
  assert.equal(JSON.parse(Buffer.from(payloads[3].bot_spam_business_data, 'base64').toString()).verify_pin, 1)
})

test('empty sendmessage HTTP 200 is an error while a JSON empty object remains success', async t => {
  const responses = [new Response(null, {status:200}), Response.json({})]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const signal = new AbortController().signal
  await assert.rejects(sendText({token:'t'}, 'owner', 'text', 'ctx', signal), /empty response body/u)
  assert.match(await sendText({token:'t'}, 'owner', 'text', 'ctx', signal), /^dsh-/u)
})
