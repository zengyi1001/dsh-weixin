const SETTINGS_KEY = 'dsh-weixin/channel-settings';
const MAX_PROMPT_LENGTH = 8_000;
export class SettingsError extends Error {
}
export class WeixinSettingsStore {
    ctx;
    settings = { prompt: '', model: null };
    saving = Promise.resolve();
    constructor(ctx) {
        this.ctx = ctx;
    }
    get current() {
        return this.settings;
    }
    async load() {
        const record = await this.ctx.credentials.readRecord(SETTINGS_KEY);
        if (record?.kind !== 'grant')
            return;
        try {
            this.settings = parseSettings(record.payload);
        }
        catch (error) {
            if (!(error instanceof SettingsError))
                throw error;
            this.ctx.logger.warn('dsh-weixin: saved channel settings are invalid; using defaults');
        }
    }
    async page(signal) {
        const { llm } = this.ctx;
        const providers = await Promise.allSettled(llm.listProviders().map(async (provider) => {
            const models = await llm.listModels(provider.id);
            return Promise.allSettled(models.map(async (model) => {
                const info = await llm.resolveModelInfo(provider.id, model.id, signal);
                return {
                    provider: provider.id,
                    providerLabel: provider.name,
                    model: model.id,
                    label: model.name,
                    reasoningEfforts: info.reasoning?.efforts.map(effort => ({ id: effort.id, label: effort.name })) ?? [],
                };
            }));
        }));
        signal.throwIfAborted();
        const models = providers.flatMap(provider => provider.status === 'fulfilled'
            ? provider.value.flatMap(model => model.status === 'fulfilled' ? [model.value] : [])
            : []);
        return { settings: this.current, defaultModel: this.ctx.agentDefaultModel.currentSelection(), models };
    }
    save(payload, signal) {
        const next = parseSettings(payload);
        const saving = this.saving.then(async () => {
            signal.throwIfAborted();
            if (next.model && !sameModel(next.model, this.settings.model))
                await this.validateModel(next.model, signal);
            signal.throwIfAborted();
            await this.ctx.credentials.modifyRecord(SETTINGS_KEY, async () => ({ kind: 'grant', payload: next }));
            this.settings = next;
            return next;
        });
        this.saving = saving.catch(() => { });
        return saving;
    }
    async validateModel(selection, signal) {
        const { llm } = this.ctx;
        const { provider, model, reasoningEffort } = selection;
        try {
            if (!llm.listProviders().some(item => item.id === provider)
                || !(await llm.listModels(provider)).some(item => item.id === model)) {
                throw new SettingsError('所选模型不可用，请在 DSH 中配置后重试。');
            }
            if (reasoningEffort !== undefined) {
                const info = await llm.resolveModelInfo(provider, model, signal);
                if (!info.reasoning?.efforts.some(effort => effort.id === reasoningEffort)) {
                    throw new SettingsError('所选模型不支持这个推理强度。');
                }
            }
        }
        catch (error) {
            signal.throwIfAborted();
            if (error instanceof SettingsError)
                throw error;
            throw new SettingsError('暂时无法验证所选模型，请稍后重试。');
        }
    }
}
function parseSettings(payload) {
    if (!payload || typeof payload !== 'object')
        throw new SettingsError('微信 ClawBot 设置格式无效。');
    const { prompt, model } = payload;
    if (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LENGTH) {
        throw new SettingsError('系统提示词最多 8000 个字符。');
    }
    if (model === null)
        return { prompt, model: null };
    if (!model || typeof model !== 'object')
        throw new SettingsError('请选择有效的模型。');
    const { provider, model: modelId, reasoningEffort } = model;
    if (!isModelId(provider) || !isModelId(modelId) || (reasoningEffort !== undefined && !isModelId(reasoningEffort))) {
        throw new SettingsError('请选择有效的模型和推理强度。');
    }
    const selection = { provider, model: modelId };
    if (reasoningEffort !== undefined)
        selection.reasoningEffort = reasoningEffort;
    return { prompt, model: selection };
}
function isModelId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
}
function sameModel(left, right) {
    return right !== null
        && left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort;
}
