/** Only offered candidates receive model-visible references. History cannot add a destination. */
export function compactRouteInput(input) {
    const targets = new Map(input.targets.map((item, index) => [item.targetId, `t${index + 1}`]));
    const interactionIds = new Set([
        ...(input.conversations ?? []).map(item => item.interactionId),
        ...input.waits.map(item => item.interactionId),
    ]);
    const conversations = new Map([...interactionIds].map((id, index) => [id, `c${index + 1}`]));
    const waits = new Map(input.waits.map((item, index) => [item.waitId, `w${index + 1}`]));
    const defaultCapability = input.defaultCapability;
    const compact = {
        ...input,
        targets: input.targets.map(item => ({ ...item, targetId: targets.get(item.targetId) })),
        conversations: input.conversations?.map(item => ({
            ...item, interactionId: conversations.get(item.interactionId), targetId: targets.get(item.targetId),
        })),
        waits: input.waits.map(item => ({
            ...item, waitId: waits.get(item.waitId), interactionId: conversations.get(item.interactionId),
            targetId: targets.get(item.targetId),
        })),
        recent: input.recent?.map(({ interactionId, targetId, ...content }) => ({
            ...content, interactionId: interactionId ? conversations.get(interactionId) : undefined,
            targetId: targetId ? targets.get(targetId) : undefined,
        })),
        clarification: input.clarification && {
            ...input.clarification,
            options: input.clarification.options.map(({ interactionId, targetId, waitId, ...option }) => ({
                ...option, targetId: targets.get(targetId),
                interactionId: interactionId ? conversations.get(interactionId) : undefined,
                waitId: waitId ? waits.get(waitId) : undefined,
            })),
        },
        defaultCapability: defaultCapability && {
            title: defaultCapability.title, description: defaultCapability.description, examples: defaultCapability.examples,
        },
    };
    const originals = new Map();
    for (const [id, reference] of [...targets, ...conversations, ...waits])
        originals.set(reference, id);
    // validateRoute has already verified that every returned reference is offered.
    const original = (reference) => originals.get(reference);
    return {
        input: compact,
        restoreDecision(decision) {
            switch (decision.kind) {
                case 'invoke': return { ...decision, targetId: original(decision.targetId) };
                case 'continue': return {
                    kind: 'continue', interactionId: original(decision.interactionId),
                    ...(decision.waitId === undefined ? {} : { waitId: original(decision.waitId) }),
                };
                case 'clarify':
                case 'clarifyNewRequest': return { ...decision, candidateIds: decision.candidateIds.map(original) };
                default: return decision;
            }
        },
    };
}
