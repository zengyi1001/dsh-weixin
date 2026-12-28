import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { installResources } from '../lib/im/src/im/resources.js'

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wx-resources-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('large data URLs are rewritten to bounded bot-scoped resources', async t => {
  const dir = await temporary(t)
  let handler
  const bot = {
    defineInternalRoute(path, callback) { assert.equal(path, '/resources/:id'); handler = callback; return () => { handler = undefined } },
    getInternalUrl(path) { return `satori:weixin:bot${path}` },
  }
  const rewrite = installResources(bot, dir)
  t.after(() => rewrite.dispose())
  const bytes = Buffer.alloc(350_000, 0x7a)
  const src = `data:image/png;base64,${bytes.toString('base64')}`
  const tree = [h('message', {}, h('img', { src, alt: 'sample' }))]
  const [result] = await rewrite(tree)
  const image = result.children[0]
  assert.equal(image.type, 'img')
  assert.match(image.attrs.src, /^satori:weixin:bot\/resources\/[a-f0-9]{32}$/u)
  assert.equal(image.attrs.alt, 'sample')
  assert.equal(image.children.length, 0)

  const entries = await (await import('node:fs/promises')).readdir(dir)
  assert.equal(entries.length, 1)
  const file = join(dir, entries[0])
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await readFile(file), bytes)

  const id = entries[0].slice(0, -4)
  const response = await handler({ params: { id } })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  assert.equal((await rewrite(tree))[0].children[0].attrs.src, image.attrs.src)
})

test('invalid or uncacheable data URLs become safe text fallbacks', async t => {
  const dir = await temporary(t)
  let handler
  const bot = {
    defineInternalRoute(_path, callback) { handler = callback; return () => { handler = undefined } },
    getInternalUrl(path) { return `satori:weixin:bot${path}` },
  }
  const rewrite = installResources(bot, dir)
  t.after(() => rewrite.dispose())
  const input = [
    h('message', {}, h('img', { src: 'data:image/png;base64,not valid!' }), h('file', { src: `data:application/octet-stream;base64,${Buffer.alloc(17 * 1024 * 1024).toString('base64')}` })),
  ]
  const [result] = await rewrite(input)
  assert.deepEqual(result.children.map(element => element.type), ['text', 'text'])
  assert.deepEqual(result.children.map(element => element.attrs.content), ['[图片不可用]', '[文件不可用]'])
  assert.equal(await handler({ params: { id: '../../outside' } }).then(response => response.status), 404)
})

test('pending media remains readable after restart and expires on schedule',async t=>{
  const {Journal} = await import('../lib/im/src/im/journal.js')
  const dir = await temporary(t)
  const path = join(dir,'owner.sqlite')
  let handler
  const bot = {defineInternalRoute(_,cb){handler=cb;return ()=>{handler=undefined}},getInternalUrl:path=>path}
  let db=new Journal(path,'owner','bot')
  let rewrite=installResources(bot,dir,db)
  const [item]=await rewrite([h('file',{src:'data:text/plain;base64,YQ=='})])
  const id=item.attrs.src.split('/').at(-1)
  rewrite.dispose()
  db.close()
  db=new Journal(path,'owner','bot')
  rewrite=installResources(bot,dir,db)
  try {
    assert.equal(await (await handler({params:{id}})).text(),'a')
    const expired=Date.now()+3600001
    t.mock.method(Date,'now',()=>expired)
    assert.equal((await handler({params:{id}})).status,404)
  } finally {rewrite.dispose();db.close()}
})
