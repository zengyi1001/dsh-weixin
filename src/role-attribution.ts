/** Format a role label for an outbound Weixin text bubble. */
export function formatRoleAttribution(name: string, body: string): string {
  return `「${name}」\n\n${body}`
}

/** Whether this role belongs to a configured role set that needs attribution. */
export function showsRoleAttribution(
  role: { id: string; name: string; prompt: string; model: unknown }, roleCount: number,
): boolean {
  return roleCount > 1 || role.id !== 'default'
    || role.name !== '默认' || role.prompt.length > 0 || role.model !== null
}

/** Split a role-attributed body into bubbles without losing body characters. */
export function splitRoleAttribution(name: string, body: string, limit = 2000): string[] {
  const prefix = formatRoleAttribution(name, '')
  const characters = Array.from(body)
  const capacity = limit - Array.from(prefix).length
  if (capacity < 1) throw new RangeError('Role name leaves no room for message text')
  const chunks: string[] = []
  if (!characters.length) return [prefix]
  for (let start = 0; start < characters.length; start += capacity) {
    chunks.push(prefix + characters.slice(start, start + capacity).join(''))
  }
  return chunks
}
