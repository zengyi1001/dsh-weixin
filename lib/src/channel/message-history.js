import { randomUUID } from 'node:crypto';
/** Capture sends that use the transport directly instead of the delivery queue. */
export async function recordDirectSend(scope, message, send) {
    if (!scope)
        return send();
    const id = randomUUID();
    scope.store.recordMessage({ ...message, businessId: message.businessId, id, bindingEpoch: scope.bindingEpoch, direction: 'outbound', status: 'in_flight' });
    try {
        await send();
    }
    catch (error) {
        scope.store.updateMessageStatus(scope.bindingEpoch, id, 'unknown');
        throw error;
    }
    scope.store.updateMessageStatus(scope.bindingEpoch, id, 'accepted');
}
