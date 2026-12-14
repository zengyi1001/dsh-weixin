import { createCipheriv } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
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
  const answers = [{ qrcode: 'q', qrcode_img_content: 'https://example.org/q' }, { status: 'need_verifycode' },
    { status: 'confirmed', ilink_bot_id: 'bot', ilink_user_id: 'owner', bot_token: 'secret' }]
  t.mock.method(globalThis, 'fetch', async url => {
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
  assert.equal(answers.length, 0)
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
  const config = platform.adapterConfig(bot, {}, bot.secret)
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

test('Cordis registers the connector and routes only local Weixin commands before dispatch', async t => {
  const ctx = new Context()
  const profile = await temporary(t)
  t.after(()=>ctx.fiber.dispose())
  let platform
  ctx.provide('profileContext',{dir:profile})
  ctx.provide('imConnector',{registerPlatform(value){platform=value; return ()=>{platform=undefined}}})
  ctx.provide('credentials',{})
  ctx.provide('im',{})
  await ctx.plugin(Satori)
  const plugin = await import('../lib/im/index.js')
  await ctx.plugin(plugin).await()
  assert.equal(platform.id,'weixin')
  t.mock.method(globalThis,'fetch', async (url,opts) => {
    if (url.pathname.includes('/msg/notify')) return Response.json({})
    return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}))
  })
  await ctx.plugin(platform.adapter,platform.adapterConfig(bot,{},bot.secret)).await()
  const replies=[]
  const event = {message:{chat:{key:'weixin:bot|owner',bot:'weixin:bot',ref:{type:'direct',id:'owner'}},text:'/echo ping',time:Date.now(),
    sender:{id:'owner'},referrer:{approvalText:true}},source:{writable:true},reply:async content=>replies.push(content.toString())}
  const dispatch = ()=>ctx.waterfall('im/message',event,()=>({by:'agent'}))
  assert.equal((await dispatch()).by,'weixin-diagnostics')
  assert.match(replies[0],/ping/)
  event.message.text = '/approve 1111111111111111'
  assert.equal((await dispatch()).by,'weixin-approval')
  event.message.text = '你好'
  assert.equal((await dispatch()).by,'agent')
  event.message.chat.bot = 'qq:bot'
  event.message.text = '/echo ping'
  assert.equal((await dispatch()).by,'agent')
})

test('IM debounce defaults to 3500ms and can be disabled or overridden per bot',async t=>{
  const {Config}=await import('../lib/im/index.js')
  const dir=await temporary(t)
  const defaults=weixinPlatform(dir).adapterConfig(bot,{},bot.secret)
  assert.equal(defaults.debounceMs,3500)
  assert.equal(defaults.errorNotices,false)
  assert.deepEqual(defaults.mediaDownload,{timeoutMs:0,idleTimeoutMs:30000})
  const platform=weixinPlatform(dir,Config({debounceMs:2400,errorNotices:true}))
  assert.equal(platform.adapterConfig(bot,platform.options({}),bot.secret).debounceMs,2400)
  const configured=platform.adapterConfig(bot,platform.options({debounceMs:0,replyProgressMessages:false}),bot.secret)
  assert.equal(configured.debounceMs,0)
  assert.equal(configured.progress,false)
  assert.equal(configured.errorNotices,true)
  const botConfigured=platform.adapterConfig({...bot,options:{debounceMs:0}},platform.options({}),bot.secret)
  assert.equal(botConfigured.debounceMs,0)
  const windows = {attachmentDebounceMs:4500,voiceDebounceMs:2500,maxDebounceMs:12000}
  const custom = platform.adapterConfig(bot,platform.options(windows),bot.secret)
  for (const [name,value] of Object.entries(windows)) assert.equal(custom[name],value)
  assert.throws(()=>Config({debounceMs:-1}))
})

test('prefetch runs during a busy turn and cannot block a stop command', { timeout: 3000 }, async t => {
  const { MediaPrefetch } = await import('../lib/im/src/im/prefetch.js')
  const { Journal } = await import('../lib/im/src/im/journal.js')
  const { Delivery } = await import('../lib/im/src/im/delivery.js')
  const journal = new Journal(':memory:', 'owner', 'bot')
  const gate = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const finished = Promise.withResolvers()
  let busy = true
  let downloads = 0
  const pool = new MediaPrefetch(async m => {
    if (m.item_list[0].type === 2) {
      downloads++
      await gate.promise
    }
    return [m.message_id]
  }, new AbortController().signal)
  const delivery = new Delivery(journal, 20, {
    busy: () => busy,
    stage: () => 'idle',
    warm: messages => pool.warm(messages),
    failed: assert.fail,
    retry: assert.fail,
    deliver: async batch => {
      const result = await pool.get(batch.originals[0])
      pool.release(batch.originals)
      if (batch.control) stopped.resolve(result)
      else finished.resolve(result)
    },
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
  delivery.accept([{...image,message_id:'stop',item_list:[{type:1,text_item:{text:'/stop'}}]}])
  assert.deepEqual(await stopped.promise,['stop'])
  busy = false
  gate.resolve()
  assert.deepEqual(await finished.promise,['img'])
  assert.equal(downloads,1)
})
