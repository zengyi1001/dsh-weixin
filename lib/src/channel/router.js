function normalized(text) {
    return text.normalize('NFKC').trim().toLocaleLowerCase().replace(/[。.!！?？]+$/u, '');
}
export function exactRoute({ text, targets, waits }) {
    const key = normalized(text);
    if (!key)
        return undefined;
    const explicit = targets.filter(target => target.canOpen !== false && target.explicit && [target.title, target.alias && `/${target.alias}`]
        .some(label => label && normalized(label) === key));
    const examples = targets.filter(target => target.canOpen !== false && target.auto && target.examples.some(example => normalized(example) === key));
    const matchingTargets = explicit.length > 0 ? explicit : examples;
    if (matchingTargets.length === 1) {
        return { decision: { kind: 'invoke', targetId: matchingTargets[0].targetId }, requireAuto: explicit.length === 0 };
    }
    if (matchingTargets.length > 1) {
        return { decision: { kind: 'clarify', candidateIds: matchingTargets.map(({ targetId }) => targetId) }, requireAuto: explicit.length === 0 };
    }
    const matchingWaits = waits.filter(wait => wait.expectedAnswers?.some(answer => normalized(answer) === key));
    if (matchingWaits.length === 1) {
        const { interactionId, waitId } = matchingWaits[0];
        return { decision: { kind: 'continue', interactionId, waitId }, requireAuto: false };
    }
    if (matchingWaits.length > 1) {
        return { decision: { kind: 'clarify', candidateIds: matchingWaits.map(({ waitId }) => waitId) }, requireAuto: false };
    }
    return undefined;
}
export function validateRoute(value, input) {
    if (!value || typeof value !== 'object')
        return undefined;
    const decision = value;
    const ids = new Set(input.targets.filter(target => target.auto && target.canOpen !== false).map(({ targetId }) => targetId));
    switch (decision.kind) {
        case 'default':
            return { kind: 'default' };
        case 'invoke':
            if (typeof decision.targetId === 'string' && ids.has(decision.targetId)) {
                return { kind: 'invoke', targetId: decision.targetId };
            }
            break;
        case 'continue': {
            const matching = input.waits.filter(wait => wait.interactionId === decision.interactionId
                && (decision.waitId === undefined || wait.waitId === decision.waitId));
            if (matching.length === 1) {
                const { interactionId, waitId } = matching[0];
                return { kind: 'continue', interactionId, waitId };
            }
            if (matching.length === 0 && decision.waitId === undefined && typeof decision.interactionId === 'string'
                && input.conversations?.some(item => item.interactionId === decision.interactionId)) {
                return { kind: 'continue', interactionId: decision.interactionId };
            }
            break;
        }
        case 'clarify': {
            for (const wait of input.waits)
                ids.add(wait.waitId);
            for (const item of input.conversations ?? [])
                ids.add(item.interactionId);
            if (!Array.isArray(decision.candidateIds))
                break;
            const candidateIds = [...new Set(decision.candidateIds)];
            if (candidateIds.length >= 2 && candidateIds.length <= 8
                && candidateIds.every((id) => typeof id === 'string' && ids.has(id))) {
                return { kind: 'clarify', candidateIds };
            }
            break;
        }
    }
    return undefined;
}
