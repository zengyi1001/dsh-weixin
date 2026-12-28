#!/usr/bin/env node
// Offline migration for the DSH JSON backend. No plugin, network or SDK required.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

function check(ok, message) {
  if (!ok) throw new Error(message)
}
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = v => typeof v === 'string'
const id = v => text(v) && v.trim().length > 0
const count = v => Number.isSafeInteger(v) && v >= 0
const optional = (v, test) => v === undefined || test(v)
const strings = v => Array.isArray(v) && v.every(text)

function validSession(key, s) {
  if (!record(s) || !record(s.composition)) return false
  const c = s.composition
  return s.key === key && id(key) && id(s.sessionId) && id(s.owner) && count(s.generation)
    && Number.isFinite(s.createdAt) && Number.isFinite(s.lastActiveAt)
    && [c.agentPreset, c.cwd, c.provider, c.model].every(text)
    && optional(c.restrict, r => record(r) && optional(r.allow, strings) && optional(r.deny, strings))
    && optional(s.output, text) && optional(s.parent, text) && optional(s.meta, record)
    && optional(s.ephemeral, x => typeof x === 'boolean')
}

function validDelivery(row) {
  if (!record(row) || !record(row.delivery)) return false
  const d = row.delivery
  return id(row.session) && Number.isFinite(row.createdAt) && typeof row.admitted === 'boolean'
    && text(d.id) && ['steer', 'followup', 'inject'].includes(d.mode) && Array.isArray(d.content)
    && optional(d.header, text) && optional(d.media, x => typeof x === 'boolean')
    && optional(d.trigger, t => record(t) && text(t.key) && Number.isFinite(t.seq) && text(t.text)
      && record(t.chat) && text(t.chat.key) && record(t.sender) && t.content !== undefined)
}

function convert(bytes) {
  let data
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('无法读取 UTF-8 JSON，请检查文件是否损坏。')
  }
  check(data?.unit?.name === 'im_sessions' && record(data.tables), '不是 DSH 的 IM 会话文件。')
  const { unit, tables } = data
  check(unit.version === 1 || unit.version === 2, '不支持该存储版本，脚本只处理 v1 → v2。')
  check(['sessions', 'deliveries', 'resets'].every(k => optional(tables[k], record)), '会话表格式错误。')
  const { sessions = {}, deliveries = {}, resets = {} } = tables
  check(Object.values(deliveries).every(validDelivery), '投递记录格式异常，请人工检查。')
  check(Object.values(resets).every(r => record(r) && text(r.replaced)
    && count(r.fromGeneration) && Number.isFinite(r.createdAt)), '会话重置记录格式异常。')
  let index = 0
  for (const [key, s] of Object.entries(sessions)) {
    index++
    check(validSession(key, s), `第 ${index} 个会话格式异常。`)
    if (unit.version === 2) {
      check(!('bindings' in s) && optional(s.chat, id), 'v2 文件存在异常绑定，不能自动处理。')
      continue
    }
    const b = s.bindings?.[0]
    check(!('chat' in s) && Array.isArray(s.bindings) && s.bindings.length === 1 && record(b)
      && id(b.chat) && b.home === true && b.writable === true
      && Object.keys(b).every(k => ['chat', 'home', 'writable'].includes(k)),
    `第 ${index} 个会话无法安全转换。仅支持有一个可写主聊天、无额外绑定字段的会话，请人工检查。`)
    s.chat = b.chat
    delete s.bindings
  }
  if (unit.version === 2) return
  unit.version = 2
  console.log(`待迁移 ${index} 个会话，保留 ${Object.keys(deliveries).length} 条投递记录、${Object.keys(resets).length} 条重置记录。`)
  return Buffer.from(JSON.stringify(data) + '\n')
}

function saveNew(path, bytes) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  check(readFileSync(path).equals(bytes), '写入校验失败。')
}

async function main() {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, apply: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  if (values.help) {
    console.log('node migrate-im-sessions.mjs [--home DSH数据目录] [--apply]\n默认只检查。实际迁移前请完全退出所有使用该目录的 DSH 实例。')
    return
  }
  const home = values.home ?? (process.env.DSH_HOME || join(homedir(), '.dsh'))
  check(home.trim(), '数据目录不能为空。')
  const file = resolve(home, 'storages', 'im_sessions.json')
  console.log('检查', file)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return console.log('未找到会话文件。请确认数据目录，首次使用无需迁移。')
  check(stat.isFile() && stat.nlink === 1, '仅支持普通文件，不处理符号链接或硬链接。')
  const original = readFileSync(file)
  const output = convert(original)
  if (!output) return console.log('已是 v2，无需迁移。')
  if (!values.apply) return console.log('仅检查，未写入。使用 --apply 执行迁移。')

  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  let answer
  try {
    answer = await prompt.question('请确认目标为 DSH 0.4.0-rc.1，已完全退出桌面版、Web 和后台服务。输入 YES 备份并迁移所有平台的 IM 会话：')
  } finally {
    prompt.close()
  }
  if (answer.trim() !== 'YES') return console.log('已取消。')

  const lock = file + '.migration.lock'
  const backup = file + '.' + randomUUID() + '.v1.bak'
  const temp = backup + '.tmp'
  const unchanged = () => {
    const now = lstatSync(file)
    check(now.isFile() && now.nlink === 1 && now.dev === stat.dev && now.ino === stat.ino
      && readFileSync(file).equals(original), '原文件已变化，请退出 DSH 后重新检查。')
  }
  const fd = openSync(lock, 'wx', 0o600)
  try {
    unchanged()
    saveNew(backup, original)
    console.log('原文件备份', backup)
    saveNew(temp, output)
    convert(readFileSync(temp))
    unchanged()
    renameSync(temp, file)
    console.log('迁移完成。请启动 DSH 0.4 并检查「机器人」页面。')
  } finally {
    closeSync(fd)
    unlinkSync(lock)
    try { unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
}

main().catch(error => {
  console.error('迁移停止。', error.code === 'EEXIST' ? '文件已存在，请检查是否有其他迁移正在运行或遗留迁移锁。' : error.message)
  process.exitCode = 1
})
