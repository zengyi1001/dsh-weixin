import { createHash } from 'node:crypto'
import type { InboundMessageItem } from '../ilink.js'

/** Prefer paragraph boundaries and keep surrogate pairs intact. */
export function splitText(text: string): string[] {
  const result: string[] = []
  while (text.length > 4000) {
    const breakAt = text.lastIndexOf('\n', 3999)
    let end = breakAt >= 2000 ? breakAt + 1 : 4000
    if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    result.push(text.slice(0, end))
    text = text.slice(end)
  }
  if (text) result.push(text)
  return result
}

type Reference = NonNullable<InboundMessageItem['ref_msg']>
function occurrence(text: string, marker: string, n: number, offset = 0) {
  if (!marker || !Number.isSafeInteger(n) || n < 0 || n > text.length) return -1
  for (let i = 0; i <= n; i++) {
    const index = text.indexOf(marker, offset)
    if (index < 0 || i === n) return index
    offset = index + marker.length
  }
  return -1
}

function selected(text: string, part: Reference['partial_text']) {
  if (!part) return text
  const start = occurrence(text, part.start, part.startindex)
  if (start < 0) return
  for (const offset of [0, start + part.start.length]) {
    const end = occurrence(text, part.end, part.endindex, offset)
    if (end < start) continue
    const candidate = text.slice(start, end + part.end.length)
    if (!part.quotemd5 || createHash('md5').update(candidate).digest('hex') === part.quotemd5.toLowerCase()) return candidate
  }
}

/** Resolve references only through the caller's already scoped IM history. */
export function resolveQuote(items: InboundMessageItem[], lookup: (id: string) => string | undefined) {
  const ref = items.find(item => item.ref_msg)?.ref_msg
  if (!ref) return
  const item = ref.message_item
  const id = ref.svr_id || item?.msg_id
  const text = item?.text_item?.text || item?.voice_item?.text || (id && lookup(id)) || item?.file_item?.file_name || ref.title
  const excerpt = text && selected(text, ref.partial_text)
  return { id, text: excerpt ? excerpt.slice(0, 4000) : '原引用内容不可用' }
}
