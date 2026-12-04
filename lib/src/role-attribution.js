/** Format a role label for an outbound Weixin text bubble. */
export function formatRoleAttribution(name, body) {
    return `「${name}」\n\n${body}`;
}
/** Whether this role belongs to a configured role set that needs attribution. */
export function showsRoleAttribution(role, roleCount) {
    return roleCount > 1 || role.id !== 'default'
        || role.name !== '默认' || role.prompt.length > 0 || role.model !== null;
}
/** Split a role-attributed body into bubbles without losing body characters. */
export function splitRoleAttribution(name, body, limit = 2000) {
    const prefix = formatRoleAttribution(name, '');
    const characters = Array.from(body);
    const capacity = limit - Array.from(prefix).length;
    if (capacity < 1)
        throw new RangeError('Role name leaves no room for message text');
    const chunks = [];
    if (!characters.length)
        return [prefix];
    for (let start = 0; start < characters.length; start += capacity) {
        chunks.push(prefix + characters.slice(start, start + capacity).join(''));
    }
    return chunks;
}
