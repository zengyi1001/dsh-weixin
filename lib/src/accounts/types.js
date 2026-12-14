export function defaultAccountRouting() {
    return {
        mode: 'auto',
        allowPinnedSession: false,
        onPinnedUnavailable: 'reject',
    };
}
export function normalizeAccountRouting(input) {
    const mode = input?.mode === 'pinned' || input?.mode === 'inbox' ? input.mode : 'auto';
    const allowPinnedSession = input?.allowPinnedSession === true;
    const pinnedSessionId = typeof input?.pinnedSessionId === 'string' && input.pinnedSessionId.trim()
        ? input.pinnedSessionId.trim()
        : undefined;
    const pinnedSessionTitle = typeof input?.pinnedSessionTitle === 'string' && input.pinnedSessionTitle.trim()
        ? input.pinnedSessionTitle.trim().slice(0, 160)
        : undefined;
    const onPinnedUnavailable = input?.onPinnedUnavailable === 'fallback_auto'
        ? 'fallback_auto'
        : 'reject';
    return {
        mode,
        allowPinnedSession,
        ...(pinnedSessionId ? { pinnedSessionId } : {}),
        ...(pinnedSessionTitle ? { pinnedSessionTitle } : {}),
        ...(mode === 'inbox' && typeof input?.inboxTargetId === 'string' && input.inboxTargetId.trim() && input.inboxTargetId.length <= 200 ? { inboxTargetId: input.inboxTargetId.trim() } : {}),
        ...(mode === 'inbox' && typeof input?.inboxGrantId === 'string' ? { inboxGrantId: input.inboxGrantId } : {}),
        onPinnedUnavailable,
    };
}
