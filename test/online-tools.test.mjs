import assert from 'node:assert/strict'
import test from 'node:test'
import { registerWeixinTools } from '../lib/src/tools.js'

function fixture({ outcome = 'allowed-once', disableOnApproval = false } = {}) {
  const definitions = new Map()
  const approvals = []
  const searches = []
  const agent = {}
  const auth = { ownerId: 'verified-owner' }
  let activePeer = auth.ownerId
  let enabled = true
  const searchService = { async search(query) {
    searches.push(query)
    return { sources: [{ title: 'Fixture result', url: 'https://example.com/result', snippet: 'Search preview' }] }
  } }
  const ctx = {
    tools: { register: (def, options) => definitions.set(def.name, { def, options }), restrict() {}, guard() {} },
    get(name) {
      if (name === 'web') return searchService
      if (name === 'approval') return { async request(request) {
        approvals.push(request)
        if (disableOnApproval) enabled = false
        return outcome
      } }
    },
  }
  const signal = new AbortController().signal
  registerWeixinTools(ctx, agent, auth, () => ({ to: activePeer, contextToken: 'fixture-token' }), signal,
    false, undefined, false, undefined, undefined, { enabled: () => enabled, modelProvider: () => 'fixture' })
  return {
    agent, definitions, approvals, searches, setPeer: peer => { activePeer = peer }, setEnabled: value => { enabled = value },
    run: (name, args) => definitions.get(name).def.execute(args, { agent, callId: 'fixture-call', signal, name }),
  }
}

test('role tool availability follows current role settings and the bound owner, without workspace tools', async () => {
  const f = fixture()
  const search = f.definitions.get('weixin_web_search')
  assert.equal(search.options.when({ agent: f.agent }), true)
  assert.equal(search.options.when({ agent: {} }), false)
  assert.equal(f.definitions.has('weixin_read_workspace_text'), false)
  assert.equal(f.definitions.has('weixin_ask_owner'), false)
  f.setEnabled(false)
  assert.equal(search.options.when({ agent: f.agent }), false)
  f.setEnabled(true)
  f.setPeer('contact')
  assert.equal(search.options.when({ agent: f.agent }), false)
  await assert.rejects(f.run('weixin_web_search', { query: 'test query' }), /会话已结束/u)
  assert.equal(f.approvals.length, 0)
  assert.equal(f.searches.length, 0)
})

test('search sends only the exact approved query to the configured DSH provider', async () => {
  const f = fixture()
  const result = await f.run('weixin_web_search', { query: 'test query' })
  assert.match(f.approvals[0].reason, /test query/u)
  assert.deepEqual(f.searches, [{ query: 'test query', maxResults: 5, llmProvider: 'fixture' }])
  assert.match(result, /https:\/\/example\.com\/result/u)
})

test('role tool stops before network dispatch on rejection or disabling during approval', async () => {
  for (const config of [{ outcome: 'rejected' }, { disableOnApproval: true }]) {
    const f = fixture(config)
    await assert.rejects(f.run('weixin_web_search', { query: 'test query' }))
    assert.equal(f.approvals.length, 1)
    assert.equal(f.searches.length, 0)
  }
})

test('weather uses the approved place and returns the source and local timestamp', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (calls.length === 1) return Response.json({
      results: [{ name: '上海', country: '中国', latitude: 31.2, longitude: 121.5, timezone: 'Asia/Shanghai' }],
    })
    return Response.json({
      current: { time: '2026-12-08T15:30', temperature_2m: 12, weather_code: 2 },
      daily: { temperature_2m_min: [4], temperature_2m_max: [12], weather_code: [2] },
    })
  })
  const f = fixture()
  const result = await f.run('weixin_weather', { location: '上海市' })
  assert.match(f.approvals[0].reason, /上海市/u)
  assert.equal(calls[0].hostname, 'geocoding-api.open-meteo.com')
  assert.equal(calls[0].searchParams.get('name'), '上海')
  assert.equal(calls[1].hostname, 'api.open-meteo.com')
  assert.equal(calls[1].searchParams.get('timezone'), 'Asia/Shanghai')
  assert.match(result, /2026-12-08T15:30/u)
  assert.match(result, /Open-Meteo/u)
})
