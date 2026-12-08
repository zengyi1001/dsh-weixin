import { validateRoute } from './router.js';
export class WeixinSuperAgent {
    model;
    constructor(model) {
        this.model = model;
    }
    async decide(input, signal) {
        if (!this.model)
            return undefined;
        const response = await this.model.decide(structuredClone(input), signal);
        signal.throwIfAborted();
        return validateRoute(response, input);
    }
}
