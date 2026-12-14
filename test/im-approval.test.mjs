import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installApprovals } from '../lib/im/src/im/approval.js'

function fixture() {
  const hooks = {}, sent = []
  const agent = { session: { id: 's' } }
  const bot = { id: 'b', platform: 'weixin', satoriId: 'weixin:a', owner: 'u', enabled: true, access: { writable: true } }
  const chat = { key: 'weixin:a|u', source: 'im-connector:b', bot: bot.satoriId, ref: {type:'direct', id:'u'} }
  const source = {key:'m', chat, sender: {id:'u'}, referrer:{approvalText:true}}
  const record = {owner:'dispatcher', generation:1, sessionId:'s', bindings:[{chat: chat.key, writable:true}]}
  const tool = {kind:'tool', status:'running', name:'web_search', callId:'c', args:'{"query":"DSH"}'}
  const active = {turn:1, status:'running', trigger:source, segments:[tool], session:{...record}}
  installApprovals({
    on(name, cb) { hooks[name] = cb }, effect(cb) {cb()},
    im: { sessions:{hosted:()=>record}, activity:{current:()=>active},
      async send(_, text) {sent.push(text.toString()); return {status:'confirmed'}} },
    imConnector:{list:()=>[bot]},
  })
  const next = () => 'desktop'
  const ask = signal => hooks['approval/request']({agent, toolName:tool.name, callId:'c', signal}, next)
  const reply = (text, changes) => hooks['im/message']({message:{...source,text,...changes}},next)
  const claim = kind => hooks['agent/inbox/claimed']({agent, message:{source:{kind}}, turn:1})
  return { sent, ask, reply, claim, record, tool, bot, code:()=>sent.at(-1).match(/approve ([a-f0-9]{16})/)[1] }
}

test('only one direct plain text reply in the origin chat can approve a live IM turn', async () => {
  const f = fixture()
  assert.equal(await f.ask(), 'desktop')
  f.claim('im')
  const answer = f.ask()
  const command = '/approve '+f.code()
  await f.reply('/deny '+f.code(), {sender:{id:'other'}})
  await f.reply('/deny '+f.code(), {referrer:{approvalText:false}})
  await f.reply(command)
  assert.equal(await answer, 'allowed-once')
  const second = f.ask()
  await f.reply(command)
  await f.reply('/deny '+f.code())
  assert.equal(await second, 'rejected')
})

test('approval closes on rebind, mixed turn, abort and revoked access', async () => {
  for (const reason of ['rebind','mixed','abort','disabled']) {
    const f = fixture()
    f.claim('im')
    const controller = new AbortController()
    const answer = f.ask(controller.signal)
    if (reason === 'rebind') f.record.generation++
    if (reason === 'mixed') f.claim('desktop')
    if (reason === 'abort') controller.abort()
    if (reason === 'disabled') f.bot.enabled = false
    await f.reply('/approve '+f.code())
    assert.equal(await answer, 'cancelled')
  }
})

test('sensitive or incomplete tool arguments stay on desktop', async () => {
  const f = fixture()
  f.claim('im')
  for (const args of ['{"query":"password"}','{"query":"secret","extra":1}', '{"query":"secret']) {
    f.tool.args = args
    assert.equal(await f.ask(), 'desktop')
  }
  assert.doesNotMatch(f.sent.join(''), /secret|password|approve/)
})
