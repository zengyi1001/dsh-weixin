import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-weekly-report-example'
export const inject = ['weixinChannel']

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
  const report = reportData[week]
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

  const markdown = reportMarkdown(week, claim.requestId)
  const fileName = `weekly-report-${safeFilePart(claim.requestId)}.md`
  await mkdir(artifactDirectory, { recursive: true })
  const filePath = join(artifactDirectory, fileName)
  // The request ID determines both the file and its contents, so reclaiming a
  // message after a restart recreates the same artifact.
  await writeFile(filePath, markdown, 'utf8')
  await claim.reply({
    text: `已生成${week}周报，数据为演示示例。`,
    file: { name: fileName, bytes: Buffer.from(markdown, 'utf8') },
    idempotencyKey: `weekly-report:${claim.requestId}:report:${week}`,
  })
}

export function apply(ctx) {
  const logger = ctx.logger('dsh-weekly-report-example')
  const consumer = ctx.weixinChannel.registerConsumer({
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
