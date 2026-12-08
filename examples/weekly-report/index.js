import { constants } from 'node:fs'
import { link, mkdir, open, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-weekly-report-example'
const artifactDirectory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'weekly-report-demo')
const reportData = {
  本周: {
    period: '本周（演示）',
    sales: '订单 128 笔，较上周增长 8%',
    product: '周活跃用户 2,410，主要功能使用率稳定',
    website: '访问 18,200 次，转化率 3.6%，较上周提升 0.2 个百分点',
    next: '继续观察新用户首周留存，并检查结账页面的移动端体验。',
  },
  上周: {
    period: '上周（演示）',
    sales: '订单 119 笔，较前一周增长 4%',
    product: '周活跃用户 2,395，主要功能使用率稳定',
    website: '访问 17,600 次，转化率 3.4%，较前一周提升 0.1 个百分点',
    next: '整理用户反馈，并为下周的结账流程优化准备方案。',
  },
}

function reportMarkdown(week, requestId) {
  const data = reportData[week]
  return [
    '# 每周业务报告',
    '',
    `> **演示数据：以下数字为虚构示例，不代表真实业务情况。**`,
    '',
    `- 报告周期：${data.period}`,
    `- 请求编号：${requestId}`,
    '',
    '## 销售',
    '',
    data.sales,
    '',
    '## 产品',
    '',
    data.product,
    '',
    '## 官网',
    '',
    data.website,
    '',
    '## 下周建议',
    '',
    data.next,
    '',
  ].join('\n')
}

function safeFilePart(value) {
  return value.replace(/[^a-zA-Z0-9_-]/gu, '_').slice(0, 80) || 'request'
}

const reportFileName = id => `weekly-report-${id}.md`
const MAX_REPORT_BYTES = 64 * 1024
const REPORT_FILE = /^weekly-report-([a-zA-Z0-9_-]{1,80})\.md$/u
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/u.test(value)
const validPeriod = value => value === '本周' || value === '上周'
function reportIdFromRpc(rpcId) {
  const hex = createHash('sha256').update(`weekly-report:${rpcId}`).digest('hex').slice(0, 32).split('')
  hex[12] = '5'
  hex[16] = (parseInt(hex[16], 16) & 0x3 | 0x8).toString(16)
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`
}

function metadata(id, markdown, createdAt) {
  const match = /^- 报告周期：(本周|上周)(?:（演示）)?$/mu.exec(markdown)
  if (!match) return null
  return { id, period: match[1], createdAt, fileName: reportFileName(id) }
}

async function readReport(id) {
  if (!validId(id)) return null
  let file
  try {
    // The validated ID names one regular file inside the managed directory.
    file = await open(join(artifactDirectory, reportFileName(id)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_REPORT_BYTES) return null
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead !== info.size) return null
    const markdown = buffer.toString('utf8', 0, bytesRead)
    const report = metadata(id, markdown, info.mtimeMs)
    return report ? { report, markdown } : null
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error?.code)) return null
    throw error
  } finally {
    await file?.close()
  }
}

async function listReports() {
  await mkdir(artifactDirectory, { recursive: true })
  const names = await readdir(artifactDirectory)
  const reports = []
  for (const name of names) {
    const match = REPORT_FILE.exec(name)
    if (!match) continue
    const result = await readReport(match[1])
    if (result) reports.push(result.report)
  }
  reports.sort((a, b) => b.createdAt - a.createdAt || a.fileName.localeCompare(b.fileName))
  return { reports: reports.slice(0, 100) }
}

async function createReport(period, id, requestId = id) {
  const markdown = reportMarkdown(period, requestId)
  await mkdir(artifactDirectory, { recursive: true, mode: 0o700 })
  const path = join(artifactDirectory, reportFileName(id))
  const temporary = join(artifactDirectory, `.weekly-report-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, markdown, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await link(temporary, path)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  } finally {
    await rm(temporary, { force: true })
  }
  const result = await readReport(id)
  if (result?.markdown !== markdown) throw new Error('Weekly report storage conflict')
  return result
}

function registerWebRpc(ctx) {
  ctx.inject(['connection'], scope => {
    for (const action of ['list', 'create', 'read']) {
      const method = `dsh-weekly-report-example/${action}`
      scope.connection.fetch.register({
        path: `/api/${method}`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async request => {
          const headers = { 'Cache-Control': 'no-store' }
          let incoming
          try { incoming = await request.json() } catch { return new Response(null, { status: 400, headers }) }
          if (incoming?.type !== 'client-request' || typeof incoming.rpcId !== 'string' || !incoming.rpcId || incoming.rpcId.length > 128 || incoming.method !== method)
            return new Response(null, { status: 400, headers })
          let value
          try {
            if (action === 'list') {
              if (!incoming.payload || typeof incoming.payload !== 'object' || Array.isArray(incoming.payload) || Object.keys(incoming.payload).length)
                throw new TypeError('Invalid payload')
              value = await listReports()
            } else if (action === 'create') {
              const period = incoming.payload?.period
              if (!incoming.payload || typeof incoming.payload !== 'object' || Array.isArray(incoming.payload) || !validPeriod(period))
                throw new TypeError('Invalid payload')
              value = await createReport(period, reportIdFromRpc(incoming.rpcId))
            } else {
              const id = incoming.payload?.id
              if (!incoming.payload || typeof incoming.payload !== 'object' || Array.isArray(incoming.payload) || !validId(id))
                throw new TypeError('Invalid payload')
              value = await readReport(id)
              if (!value) return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result: { ok: false, error: { code: 'dsh-weekly-report-example/not-found', message: '未找到这份周报。', details: {} } } }, { headers })
            }
            return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result: { ok: true, value } }, { headers })
          } catch (error) {
            const invalid = error instanceof TypeError
            return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result: { ok: false, error: { code: invalid ? 'dsh-weekly-report-example/invalid-request' : 'dsh-weekly-report-example/operation-failed', message: invalid ? '请求参数无效。' : '周报操作失败，请重试。', details: {} } } }, { headers })
          }
        },
      })
    }
  })
}

async function handleClaim(claim) {
  if (claim.stateRef !== 'weekly-report:choose-week') {
    await claim.requestReply({
      taskLabel: '每周业务报告',
      text: '请回复“本周”或“上周”，我会生成一份带演示数据标记的 Markdown 周报。',
      expectedAnswers: ['本周', '上周'],
      stateRef: 'weekly-report:choose-week',
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    })
    return
  }

  const week = claim.text.trim()
  if (!Object.hasOwn(reportData, week)) {
    await claim.requestReply({
      taskLabel: '选择周报周期',
      text: '我还需要确认周期，请回复“本周”或“上周”。',
      expectedAnswers: ['本周', '上周'],
      stateRef: 'weekly-report:choose-week',
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    })
    return
  }

  const { report, markdown } = await createReport(week, safeFilePart(claim.requestId), claim.requestId)
  await claim.reply({
    text: `已生成${week}周报，数据为演示示例。`,
    file: { name: report.fileName, bytes: Buffer.from(markdown, 'utf8') },
    idempotencyKey: `weekly-report:${claim.requestId}:report:${week}`,
  })
}

export function apply(ctx) {
  const logger = ctx.logger('dsh-weekly-report-example')
  registerWebRpc(ctx)
  // The Weixin capability is optional: this plugin's Web API works even in a
  // profile that does not install or enable the Weixin channel plugin.
  ctx.inject(['weixinChannel'], scope => registerWeixin(ctx, scope.weixinChannel, logger))
}

function registerWeixin(ctx, weixinChannel, logger) {
  const consumer = weixinChannel.registerConsumer({
    title: '每周业务报告示例',
    version: '1.0.0',
    description: '通过微信收件箱询问周期，并生成带虚构数据标记的 Markdown 周报。',
  })
  const { targetId, inbox } = consumer.registerCapability({
    capabilityId: 'weekly-report',
    title: '生成每周业务报告',
    description: '询问本周或上周，并生成包含销售、产品和官网演示数据的 Markdown 周报。',
    examples: ['生成一份每周业务报告', '帮我整理一下周报'],
    repliesWith: ['text', 'file'],
  })

  let accessRetry
  function requestAccess() {
    try {
      consumer.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply'] })
    } catch (error) {
      if (error?.code !== 'owner_unbound') {
        logger.warn('周报示例无法申请微信通道权限。', error)
        return
      }
      // Only wait for the initial binding. Inbox messages use notifications.
      accessRetry = setTimeout(requestAccess, 2000)
      accessRetry.unref()
    }
  }
  requestAccess()

  let draining = false
  let active = true
  const drain = async () => {
    if (draining || !active) return
    draining = true
    try {
      while (active) {
        const claim = await inbox.claimNext()
        if (!claim) break
        try {
          await handleClaim(claim)
          await inbox.ack(claim.claimToken)
        } catch (error) {
          await inbox.release(claim.claimToken)
          logger.warn('处理周报请求失败，将等待后续重试。', error)
          break
        }
      }
    } finally {
      draining = false
    }
  }

  const scheduleDrain = () => {
    void drain().catch(error => logger.warn('读取周报收件箱失败。', error))
  }
  const unsubscribe = inbox.onAvailable(scheduleDrain)
  scheduleDrain()
  ctx.effect(() => () => {
    active = false
    clearTimeout(accessRetry)
    unsubscribe()
  }, 'weekly-report inbox subscription')
}
