import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installActivity } from '../lib/im/src/im/activity.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

test('activity emits bounded tool lifecycle only for claimed IM turns on its bot', async t => {
  const listeners = new Map()
  const ctx = { on(name, callback) { listeners.set(name, callback); return () => listeners.delete(name) } }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return Response.json({})
  })
  const service = installActivity(ctx, 'weixin:bot-a', {
    botId: 'bot-a', ownerId: 'owner', token: 'secret', baseUrl: 'https://ilinkai.weixin.qq.com',
  }, id => id === 'incoming-1' ? 'context-token' : undefined)
  t.after(() => service.dispose())

  const claimed = listeners.get('agent/inbox/claimed')
  const activity = listeners.get('im/activity')
  const base = {
    session: { sessionId: 'session-1' }, turn: 7, status: 'running', segments: [],
    trigger: { chat: { bot: 'weixin:bot-a', ref: { id: 'owner' } }, referrer: { messageId: 'incoming-1' } },
    startedAt: Date.now(), updatedAt: Date.now(),
  }

  claimed({ agent: { session: { id: 'session-1' } }, turn: 7, message: { source: { kind: 'desktop' } } })
  activity(base, 'start')
  activity({ ...base, segments: [{ kind: 'tool', callId: 'call-1', name: 'lookup', args: 'secret argument', status: 'running' }] }, 'tool')
  assert.equal(requests.length, 0)

  activity(base, 'end')
  base.turn = 8
  claimed({ agent: { session: { id: 'session-1' } }, turn: 8, message: { source: { kind: 'im' } } })
  activity(base, 'start')
  activity({ ...base, segments: [{ kind: 'tool', callId: 'call-1', name: 'lookup', args: 'private argument', status: 'running' }] }, 'tool')
  activity({ ...base, segments: [{ kind: 'tool', callId: 'call-1', name: 'lookup', args: 'private argument', result: 'private result', status: 'done' }] }, 'tool')
  activity({ ...base, status: 'done' }, 'end')
  await tick()
  await tick()

  assert.equal(requests.length, 2)
  const messages = requests.map(({ body }) => body.msg)
  assert.deepEqual(messages.map(message => message.item_list[0].type), [11, 12])
  assert.ok(messages[0].run_id)
  assert.equal(messages[0].run_id, messages[1].run_id)
  assert.equal(messages[0].context_token, 'context-token')
  assert.equal(messages[0].item_list[0].tool_call_start_item.tool_name, 'lookup')
  assert.equal(messages[1].item_list[0].tool_call_result_item.status, 'completed')
  const serialized = JSON.stringify(requests)
  assert.doesNotMatch(serialized, /private argument|private result|secret argument/u)
  assert.equal(service.getRunId('owner'), undefined)
})

test('activity ignores other bots and owners', async t => {
  const listeners = new Map()
  const ctx = { on(name, callback) { listeners.set(name, callback); return () => listeners.delete(name) } }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({})
  })
  const service = installActivity(ctx, 'weixin:bot-a', {
    botId: 'bot-a', ownerId: 'owner', token: 'secret', baseUrl: 'https://ilinkai.weixin.qq.com',
  }, () => 'context-token')
  t.after(() => service.dispose())
  listeners.get('agent/inbox/claimed')({ agent: { session: { id: 'session-2' } }, turn: 1, message: { source: { kind: 'im' } } })
  listeners.get('im/activity')({
    session: { sessionId: 'session-2' }, turn: 1, status: 'running',
    trigger: { chat: { bot: 'weixin:bot-b', ref: { id: 'owner' } } }, segments: [],
  }, 'start')
  listeners.get('im/activity')({
    session: { sessionId: 'session-2' }, turn: 1, status: 'running',
    trigger: { chat: { bot: 'weixin:bot-a', ref: { id: 'other' } } }, segments: [],
  }, 'start')
  await tick()
  assert.equal(requests.length, 0)
})

test('progress breaker skips a failed run backlog and resets independently on success and run boundaries', async t => {
  const hooks = {}, requests = []
  let outcome = 0
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body).msg)
    outcome++
    return outcome === 1 || outcome === 2 || outcome === 3 || outcome === 4 || outcome === 6 || outcome === 7 || outcome === 8
      ? Response.json({ ret: 1 })
      : Response.json({})
  })
  const service = installActivity({on(name, cb) { hooks[name] = cb; return () => {} }}, 'weixin:b',
    {ownerId:'u', botId:'b', token:'secret'}, ()=>'token')
  t.after(()=>service.dispose())
  const claimed = (sessionId, turn) => hooks['agent/inbox/claimed']({
    agent:{session:{id:sessionId}}, turn, message:{source:{kind:'im'}},
  })
  const start = (sessionId, turn) => hooks['im/activity']({
    session:{sessionId}, turn, trigger:{chat:{bot:'weixin:b',ref:{id:'u'}},referrer:{messageId:'1'}},
    segments:[], status:'running',
  }, 'start')
  const tool = (sessionId, turn, callId) => hooks['im/activity']({
    session:{sessionId}, turn, trigger:{chat:{bot:'weixin:b',ref:{id:'u'}},referrer:{messageId:'1'}},
    segments:[{kind:'tool',callId,name:'lookup',status:'running'}], status:'running',
  }, 'tool')
  const end = (sessionId, turn) => hooks['im/activity']({
    session:{sessionId}, turn, trigger:{chat:{bot:'weixin:b',ref:{id:'u'}}}, segments:[], status:'done',
  }, 'end')

  claimed('broken-run', 1); start('broken-run', 1)
  for (let i = 0; i < 5; i++) tool('broken-run', 1, `broken-${i}`)
  end('broken-run', 1)
  await tick(); await tick(); await tick()
  assert.equal(requests.length, 3, 'the fourth and fifth progress events are skipped')

  claimed('reset-run', 2); start('reset-run', 2)
  tool('reset-run', 2, 'fail-once')
  tool('reset-run', 2, 'success-resets')
  tool('reset-run', 2, 'fail-again-1')
  tool('reset-run', 2, 'fail-again-2')
  tool('reset-run', 2, 'fail-again-3')
  tool('reset-run', 2, 'queued-after-breaker')
  end('reset-run', 2)
  await tick(); await tick(); await tick(); await tick(); await tick()
  assert.equal(requests.length, 8, 'a successful send resets the run breaker and another run starts clear')
  assert.ok(requests.slice(3).every(message => message.run_id === requests[3].run_id))
})

test('progress breaker and abort cleanup stay scoped to each account', async t => {
  const services = []
  const calls = {bad:0, good:0}
  let pendingSignal
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const token = new Headers(options.headers).get('Authorization')
    if (token === 'Bearer pending') {
      pendingSignal = options.signal
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true}))
    }
    const account = token === 'Bearer bad' ? 'bad' : 'good'
    calls[account]++
    return account === 'bad' ? Response.json({ret:1}) : Response.json({})
  })
  const make = (ownerId, token) => {
    const hooks = {}
    const service = installActivity({on(name, cb){hooks[name] = cb; return ()=>{}}}, `weixin:${ownerId}`,
      {ownerId, token}, ()=>'ctx')
    services.push(service)
    return {hooks, service}
  }
  t.after(()=>services.forEach(service=>service.dispose()))
  const startTools = ({hooks}, ownerId) => {
    hooks['agent/inbox/claimed']({agent:{session:{id:'same-session'}},turn:1,message:{source:{kind:'im'}}})
    const activity = {session:{sessionId:'same-session'},turn:1,status:'running',segments:[],
      trigger:{chat:{bot:`weixin:${ownerId}`,ref:{id:ownerId}},referrer:{messageId:'1'}}}
    hooks['im/activity'](activity,'start')
    for (let i=0;i<5;i++) hooks['im/activity']({...activity,segments:[{kind:'tool',callId:`${ownerId}-${i}`,name:'tool',status:'running'}]},'tool')
    hooks['im/activity']({...activity,status:'done'},'end')
  }
  startTools(make('bad','bad'),'bad')
  startTools(make('good','good'),'good')
  await tick(); await tick(); await tick(); await tick()
  assert.equal(calls.bad, 3)
  assert.equal(calls.good, 5)

  const pending = make('pending','pending')
  pending.hooks['agent/inbox/claimed']({agent:{session:{id:'pending'}},turn:1,message:{source:{kind:'im'}}})
  pending.hooks['im/activity']({session:{sessionId:'pending'},turn:1,status:'running',segments:[],
    trigger:{chat:{bot:'weixin:pending',ref:{id:'pending'}},referrer:{messageId:'1'}}},'start')
  pending.hooks['im/activity']({session:{sessionId:'pending'},turn:1,status:'running',segments:[{kind:'tool',callId:'pending-1',name:'tool',status:'running'}],
    trigger:{chat:{bot:'weixin:pending',ref:{id:'pending'}},referrer:{messageId:'1'}}},'tool')
  await tick()
  assert.ok(pendingSignal)
  pending.service.dispose()
  assert.equal(pendingSignal.aborted, true)
})

test('typing is delayed, renewed, then stopped on turn end', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const hooks = {}, statuses = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/getconfig')) return Response.json({typing_ticket:'ticket'})
    statuses.push(JSON.parse(options.body).status)
    return Response.json({})
  })
  const service = installActivity({on(name, cb) {hooks[name]=cb; return ()=>{}}}, 'weixin:b',
    {ownerId:'u', botId:'b', token:'secret'}, ()=>'token')
  t.after(()=>service.dispose())
  const event = {session:{sessionId:'s'},turn:1,trigger:{chat:{bot:'weixin:b',ref:{id:'u'}},referrer:{messageId:'1'}}}
  hooks['im/activity'](event,'start')
  hooks['agent/inbox/claimed']({agent:{session:{id:'s'}},turn:1,message:{source:{kind:'im'}}})
  for (const ms of [599,1,5000]) {
    t.mock.timers.tick(ms)
    await tick()
    if (ms === 599) assert.deepEqual(statuses,[])
  }
  hooks['im/activity'](event,'end')
  t.mock.timers.tick(10000)
  await tick()
  assert.deepEqual(statuses,[1,1,2])
})

test('diagnostics stay in one private chat and do not invoke the agent', async t => {
  const hooks = {}, sent = []
  const ctx = {on(name, cb){hooks[name] = cb; return ()=>{}},im:{async send(_,content){sent.push(content.toString())}}}
  const service = installActivity(ctx,'weixin:b',{ownerId:'u',token:'x'},()=>undefined)
  t.after(()=>service.dispose())
  const chat = {bot:'weixin:b',ref:{type:'direct',id:'u'}}
  const command = (text, id='u') => hooks['im/message']({
    message:{chat,sender:{id},referrer:{approvalText:true},time:Date.now(),text},
    source:{writable:true},reply:async text=>sent.push(text.toString()),
  },()=>false)
  assert.equal(await command('/toggle-debug','stranger'),false)
  assert.equal((await command('/echo 你好')).kind,'handled')
  assert.match(sent[0],/你好/)
  await command('/toggle-debug')
  hooks['agent/inbox/claimed']({agent:{session:{id:'s'}},turn:1,message:{source:{kind:'im'}}})
  hooks['im/activity']({session:{sessionId:'s'},trigger:{chat},turn:1,startedAt:Date.now(),status:'error',error:'secret'},'end')
  assert.match(sent[2],/处理用时/)
  assert.doesNotMatch(sent[2],/secret/)
})

test('failure notices are disabled by default and opt in as the sixth setting', async t => {
  const create = () => {
    const hooks = {}, sent = []
    const ctx = {on(name, cb){hooks[name] = cb; return ()=>{}},im:{async send(_,content){sent.push(content.toString())}}}
    const service = installActivity(ctx, 'weixin:b', {ownerId:'u',token:'x'}, ()=>undefined, true, true)
    return {hooks, sent, service}
  }
  const hooks = {}, sent = []
  const ctx = {on(name, cb){hooks[name] = cb; return ()=>{}},im:{async send(_,content){sent.push(content.toString())}}}
  const defaultService = installActivity(ctx, 'weixin:b', {ownerId:'u',token:'x'}, ()=>undefined)
  t.after(()=>defaultService.dispose())
  hooks['agent/inbox/claimed']({agent:{session:{id:'s'}},turn:1,message:{source:{kind:'im'}}})
  hooks['im/activity']({session:{sessionId:'s'},trigger:{chat:{bot:'weixin:b',ref:{id:'u'}}},turn:1,startedAt:Date.now(),status:'error'},'end')
  assert.deepEqual(sent, [])

  const optedIn = create()
  t.after(()=>optedIn.service.dispose())
  optedIn.hooks['agent/inbox/claimed']({agent:{session:{id:'s'}},turn:1,message:{source:{kind:'im'}}})
  optedIn.hooks['im/activity']({session:{sessionId:'s'},trigger:{chat:{bot:'weixin:b',ref:{id:'u'}}},turn:1,startedAt:Date.now(),status:'error'},'end')
  assert.match(optedIn.sent[0], /本轮任务执行失败/u)
})
