import { createCipheriv } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import * as markdown from '@deepseek-ai/cordis-plugin-im-markdown'
import Satori, { h } from '@deepseek-ai/cordis-plugin-im-core'
import { registration, weixinPlatform } from '../lib/im/src/im/platform.js'
import { importAccounts } from '../lib/im/src/im/migrate.js'

const auth = { botId: 'bot', token: 'secret', ownerId: 'owner' }
const bot = { id: 'bot-1234', platform: 'weixin', ...registration(auth) }
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wx-im-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('native QR provisioning uses DSH notice and secret prompt', async t => {
  const qrRequests = []
  const answers = [{ qrcode: 'q', qrcode_img_content: 'https://example.org/q' }, { status: 'need_verifycode' },
    { status: 'confirmed', ilink_bot_id: 'bot', ilink_user_id: 'owner', bot_token: 'secret' }]
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (url.pathname.endsWith('/get_bot_qrcode')) qrRequests.push(JSON.parse(init.body))
    if (answers.length === 1) assert.equal(url.searchParams.get('verify_code'), '123456')
    return Response.json(answers.shift())
  })
  const result = await weixinPlatform('').provision({
    signal: new AbortController().signal,
    notify: notice => assert.equal(notice.url, 'https://example.org/q'),
    prompt: async request => { assert.equal(request.kind, 'secret'); return '123456' },
  })
  assert.equal(result.owner, 'owner')
  assert.equal(result.appId, 'bot')
  assert.equal(JSON.parse(result.secret).token, 'secret')
  assert.equal(qrRequests.length, 1)
  assert.equal(JSON.parse(Buffer.from(qrRequests[0].bot_spam_business_data, 'base64').toString()).verify_pin, 1)
  assert.equal(answers.length, 0)
})

test('client bundle registers under the plugin package module id', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /window\.__ModuleLoader__\.load\(\{\s*id: 'dsh-weixin'/u)
  assert.match(client, /name: 'dsh-weixin\/client'/u)
})

test('invalid digits, user cancellation and aborted prompts never submit verification', async t => {
  let queries = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/get_bot_qrcode')) return Response.json({qrcode:'q', qrcode_img_content:'https://example.org/q'})
    queries++
    assert.equal(url.searchParams.has('verify_code'),false)
    return Response.json({status:'need_verifycode'})
  })
  const platform = weixinPlatform('')
  const ctrl = new AbortController()
  const run = prompt => platform.provision({signal:ctrl.signal,notify(){},prompt})
  await assert.rejects(run(async()=> '12345'),/六位/)
  const cancelled = Object.assign(new Error('cancelled'),{name:'PromptRefused'})
  await assert.rejects(run(async()=>{throw cancelled}),e=>e===cancelled)
  await assert.rejects(run(async()=>{
    ctrl.abort()
    throw Object.assign(new Error('unsupported'),{name:'PromptRefused',code:'prompt'})
  }),{name:'AbortError'})
  assert.equal(queries,3)
})

test('credentials are owner-bound and the cursor survives restart', async t => {
  const platform = weixinPlatform(await temporary(t))
  assert.throws(() => platform.adapterConfig({...bot, owner: 'other'}, {}, bot.secret))
  assert.throws(() => registration({ token: 'secret' }))
  const config = platform.adapterConfig(bot, {}, bot.secret)
  await mkdir(join(config.journalPath,'..'),{recursive:true})
  await writeFile(config.journalPath.slice(0,-7),'next')
  assert.equal(platform.adapterConfig(bot, {}, bot.secret).cursor, 'next')
})

test('real Satori lifecycle, inbound deduplication and targeted reply', { timeout: 5000 }, async t => {
  const platform = weixinPlatform(await temporary(t))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Satori)
  await ctx.plugin(markdown)
  const incoming = [], sent = []
  const sample = { message_type: 1, message_id: '1', from_user_id: 'owner', context_token: 'ctx', item_list: [{type:1,text_item:{text:'你好'}}] }
  const key = Buffer.alloc(16,7)
  const bytes = Buffer.alloc(350000,9)
  const cipher = createCipheriv('aes-128-ecb',key,null)
  const encrypted = Buffer.concat([cipher.update(bytes),cipher.final()])
  const file = {...sample,message_id:'4',item_list:[{type:4,file_item:{file_name:'test.txt', media:{aes_key:key.toString('base64'),encrypt_query_param:'q'}}}]}
  const downloaded = Promise.withResolvers()
  let downloads = 0
  const done = Promise.withResolvers()
  ctx.on('satori/receive', s => { incoming.push(s.event.message); done.resolve() })
  let first = true
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.pathname.endsWith('/download')) {
      downloads++
      downloaded.resolve()
      return new Response(encrypted)
    }
    if (url.pathname.endsWith('/getuploadurl')) return Response.json({upload_param:'p'})
    if (url.pathname.endsWith('/upload')) return new Response(null,{headers:{'x-encrypted-param':'p'}})
    if (url.pathname.includes('/msg/notify')) return Response.json({})
    if (url.pathname.endsWith('/sendmessage')) {
      sent.push(JSON.parse(opts.body).msg)
      return Response.json({})
    }
    if (first) {
      first = false
      return Response.json({ msgs: [file, file, {...file, message_id:'2', group_id:'g'}, {...file, message_id:'3', from_user_id:'other'},sample], get_updates_buf:'next' })
    }
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), {once:true}))
  })
  const config = platform.adapterConfig(bot, {debounceMs: 80}, bot.secret)
  await ctx.plugin(platform.adapter, config)
  await downloaded.promise
  assert.equal(incoming.length, 0)
  await done.promise
  assert.equal(downloads, 1)
  const db = new DatabaseSync(config.journalPath, {readOnly:true})
  assert.equal(db.prepare('SELECT cursor FROM checkpoint').get().cursor,'next')
  db.close()
  assert.equal(incoming.length, 1)
  assert.deepEqual(incoming[0].aliases, ['4'])
  const src = incoming[0].content.children[0].attrs.src
  assert.match(src,/^satori:weixin\/bot\/resources\//)
  const response = await ctx.satori.handleInternalRoute(new Request(src))
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)
  assert.equal(incoming[0].content.type, 'message')
  assert.match(incoming[0].content.toString(), /你好/)
  const adapter = ctx.bots[0]
  assert.equal(adapter.id, 'weixin:bot')
  const icon = await readFile(new URL('../assets/clawbot.png', import.meta.url), 'base64')
  assert.equal(adapter.user.avatar, 'data:image/png;base64,' + icon)
  await adapter.send({chat: incoming[0].chat}, h.markdown('**测试回复**'))
  assert.equal(sent[0].to_user_id, 'owner')
  assert.equal(sent[0].context_token, 'ctx')
  assert.match(sent[0].item_list[0].text_item.text, /测试回复/)
  await assert.rejects(adapter.send({chat:{type:'direct', id:'other'}}, h.text('禁止')))
  assert.equal(sent.length, 1)
  await adapter.send({chat: incoming[0].chat}, h.text('字'.repeat(4150)), {idempotencyKey:'long'})
  assert.deepEqual(sent.slice(1).map(x=>x.item_list[0].text_item.text.length), [4000,150])
  assert.notEqual(sent[1].client_id, sent[2].client_id)
  await adapter.send({chat: incoming[0].chat}, h.markdown('[来源](https://example.org)'))
  assert.match(sent.at(-1).item_list[0].text_item.text, /https:\/\/example.org/)
  await adapter.send({chat:incoming[0].chat}, [h.text('附件说明'), h('file',{name:'test.txt',src:'data:text/plain;base64,YQ=='})])
  assert.equal(sent.at(-2).item_list[0].text_item.text,'附件说明')
  assert.equal(sent.at(-1).item_list[0].type,4)
})

test('one-time migration preserves disabled accounts and uses one owner per dispatcher', async t => {
  const profile = await temporary(t)
  const dir = join(profile, 'dsh-weixin')
  await mkdir(dir)
  const db = new DatabaseSync(join(dir, 'channel.sqlite'))
  db.exec("CREATE TABLE weixin_accounts AS SELECT 'a' account_id, '微信' label, 0 enabled, 'epoch' binding_epoch")
  db.close()
  const bots = []
  const ctx = {credentials:{readRecord: async () => ({kind:'grant',payload:{...auth,bindingEpoch:'epoch',cursor:'last'}})},
    imConnector:{list:()=>bots, create: async input => bots.push(input)}}
  const run = () => importAccounts(ctx, profile)
  await run()
  assert.equal(bots.length, 0)
  const dispatch = {agentPreset:'standard',cwd:profile,provider:'p',model:'m'}
  await writeFile(join(dir,'import-im.json'), JSON.stringify(dispatch))
  await run()
  await run()
  assert.equal(bots.length, 1)
  assert.equal(bots[0].enabled, false)
  assert.deepEqual(bots[0].access.users, ['owner'])
  assert.deepEqual(bots[0].access.dispatch, dispatch)
  assert.equal(JSON.parse(bots[0].secret).cursor,'last')
})

test('Cordis registers the connector and leaves every command to DSH', async t => {
  const ctx = new Context()
  const profile = await temporary(t)
  t.after(()=>ctx.fiber.dispose())
  let platform
  ctx.provide('profileContext',{dir:profile})
  ctx.provide('imConnector',{registerPlatform(value){platform=value; return ()=>{platform=undefined}}})
  ctx.provide('credentials',{})
  ctx.provide('im',{})
  const {default: Http}=await import('@deepseek-ai/cordis-plugin-http')
  await ctx.plugin(Http).await()
  const requests=[]
  ctx.on('http/fetch', (url,init)=>{
    requests.push(url.pathname)
    if (url.pathname.includes('/msg/notify')) return Promise.resolve(Response.json({}))
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}))
  },{global:true})
  await ctx.plugin(Satori)
  const plugin = await import('../lib/im/index.js')
  await ctx.plugin(plugin).await()
  assert.equal(platform.id,'weixin')
  await ctx.plugin(platform.adapter,platform.adapterConfig(bot,{},bot.secret)).await()
  assert.ok(requests.some(path=>path.includes('getupdates')),JSON.stringify(requests))
  const replies=[]
  const event = {message:{chat:{key:'weixin:bot|owner',bot:'weixin:bot',ref:{type:'direct',id:'owner'}},text:'/echo ping',time:Date.now(),
    sender:{id:'owner'},referrer:{plainText:true}},source:{writable:true},reply:async content=>replies.push(content.toString())}
  const dispatch = ()=>ctx.waterfall('im/message',event,()=>({by:'agent'}))
  for (const text of ['/echo ping','/toggle-debug','/approve 1111111111111111','/status','/stop','/help','/clear','/new','你好']) {
    event.message.text = text
    assert.equal((await dispatch()).by,'agent')
  }
  assert.deepEqual(replies,[])
})

test('IM debounce defaults to off and can be disabled or overridden per bot',async t=>{
  const {Config}=await import('../lib/im/index.js')
  const dir=await temporary(t)
  const defaults=weixinPlatform(dir).adapterConfig(bot,{},bot.secret)
  assert.equal(defaults.debounceMs,0)
  assert.equal('errorNotices' in defaults,false)
  assert.deepEqual(defaults.mediaDownload,{timeoutMs:0,idleTimeoutMs:30000})
  const platform=weixinPlatform(dir,Config({debounceMs:2400,errorNotices:true}))
  assert.equal(platform.adapterConfig(bot,platform.options({}),bot.secret).debounceMs,2400)
  const configured=platform.adapterConfig(bot,platform.options({debounceMs:0,replyProgressMessages:false}),bot.secret)
  assert.equal(configured.debounceMs,0)
  assert.equal('progress' in configured,false)
  assert.equal('errorNotices' in configured,false)
  const botConfigured=platform.adapterConfig({...bot,options:{debounceMs:0}},platform.options({}),bot.secret)
  assert.equal(botConfigured.debounceMs,0)
  const windows = {attachmentDebounceMs:4500,voiceDebounceMs:2500,maxDebounceMs:12000}
  const custom = platform.adapterConfig(bot,platform.options(windows),bot.secret)
  for (const [name,value] of Object.entries(windows)) assert.equal(custom[name],value)
  assert.throws(()=>Config({debounceMs:-1}))
})

test('a native status command follows a preceding media download in FIFO order', { timeout: 3000 }, async t => {
  const { MediaPrefetch } = await import('../lib/im/src/im/prefetch.js')
  const { Journal } = await import('../lib/im/src/im/journal.js')
  const { Delivery } = await import('../lib/im/src/im/delivery.js')
  const journal = new Journal(':memory:', 'owner', 'bot')
  const gate = Promise.withResolvers()
  const order = []
  const stopped = Promise.withResolvers()
  const finished = Promise.withResolvers()
  let downloads = 0
  const pool = new MediaPrefetch(async m => {
    if (m.item_list[0].type === 2) {
      downloads++
      await gate.promise
    }
    return [m.message_id]
  }, new AbortController().signal)
  const delivery = new Delivery(journal, 20, {
    warm: messages => pool.warm(messages),
    failed: assert.fail,
    retry: assert.fail,
    prepare: async batch => ({batch,send:async()=> {
      order.push(batch.id)
      const result = await pool.get(batch.originals[0])
      pool.release(batch.originals)
      if (batch.id === 'stop') stopped.resolve(result)
      else finished.resolve(result)
    }}),
  }, {attachmentDebounceMs: 20})
  t.after(async () => {
    gate.resolve()
    await delivery.stop()
    await pool.stop()
    journal.close()
  })
  const image = {message_id:'img',from_user_id:'owner',context_token:'token',item_list:[{type:2}]}
  delivery.accept([image, image, {...image, message_id:'other', from_user_id:'other'}])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(downloads,1)
  await new Promise(resolve => setTimeout(resolve,40))
  delivery.accept([{...image,message_id:'stop',item_list:[{type:1,text_item:{text:'/status'}}]}])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order,['img'])
  gate.resolve()
  assert.deepEqual(await stopped.promise,['stop'])
  assert.deepEqual(order,['img','stop'])
  assert.deepEqual(await finished.promise,['img'])
  assert.equal(downloads,1)
})

test('default Satori intake preserves slash messages and absolute paths in poll order', {timeout:3000}, async t => {
  const ctx = new Context()
  const platform = weixinPlatform(await temporary(t))
  t.after(()=>ctx.fiber.dispose())
  await ctx.plugin(Satori)
  const texts = ['A','/new','B','/tmp/report.md','C','/stop','D']
  const received = []
  const done = Promise.withResolvers()
  ctx.on('satori/receive', s=>{
    received.push(s.event.message.content.toString())
    if (received.length === texts.length) done.resolve()
  })
  let first = true
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if (url.pathname.includes('/msg/notify')) return Response.json({})
    if (first) {
      first=false
      return Response.json({msgs:texts.map((text,i)=>({
        message_id:String(i+1),from_user_id:'owner',context_token:'ctx',
        item_list:[{type:1,text_item:{text}}],
      }))})
    }
    return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}))
  })
  await ctx.plugin(platform.adapter,platform.adapterConfig(bot,{},bot.secret)).await()
  await done.promise
  assert.deepEqual(received,texts.map(text=>h('message',{},h.text(text)).toString()))
})
