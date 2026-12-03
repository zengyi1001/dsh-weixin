import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment/types'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { InboundMessage } from './ilink.js'
import { downloadItem } from './media.js'

const IMAGE_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MEDIA_BUDGET = 24 * 1024 * 1024
const MAX_ITEMS = 8

type Block = UserMessage['content'][number]

export async function admitWeixinMessage(ctx: Context, message: InboundMessage, signal: AbortSignal): Promise<Block[]> {
  const result: Block[] = []
  const attachments = ctx.get('attachments')
  let remaining = MEDIA_BUDGET
  let imageCount = 0
  let imageBytes = 0
  let mediaCount = 0
  for (const item of message.item_list ?? []) {
    signal.throwIfAborted()
    if (item.type === 1) {
      if (item.text_item?.text?.trim()) result.push({ type: 'text', text: item.text_item.text.trim() })
      continue
    }
    if (!item.type || ![2, 3, 4, 5].includes(item.type) || ++mediaCount > MAX_ITEMS) continue
    const transcript = item.voice_item?.text?.trim()
    if (transcript) result.push({ type: 'text', text: `微信语音转写：${transcript}` })
    if (!attachments) continue
    try {
      const { bytes, name, mime } = await downloadItem(item, signal, remaining)
      if (bytes.length > remaining) throw new Error('Weixin message exceeds media budget')
      remaining -= bytes.length
      if (IMAGE_TYPES.has(mime)
        && imageCount < attachments.imageLimits.maxImagesPerMessage
        && imageBytes + bytes.length <= attachments.imageLimits.maxMessageImageBytes) {
        const attachment = await attachments.saveImage({ data: bytes, name, mediaType: mime as ImageMediaType })
        imageCount++
        imageBytes += bytes.length
        result.push({ type: 'image', attachment })
      } else {
        const attachment = await attachments.saveFile({ data: bytes, name })
        result.push({ type: 'file', attachment })
        // The provider consumes text directly. Other formats remain durable DSH attachments.
        if (/\.(?:txt|md|csv|json|yaml|yml|xml|log)$/iu.test(name) && bytes.length <= 64 * 1024) {
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
            result.push({ type: 'text', text: `微信附件「${attachment.name}」的内容：\n${text}` })
          } catch { /* Preserve binary uploads without guessing their text encoding. */ }
        }
      }
    } catch {
      signal.throwIfAborted()
      if (!transcript) result.push({ type: 'text', text: '收到一份微信附件，但暂时无法读取。' })
    }
  }
  return result
}
