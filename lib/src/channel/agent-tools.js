import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools';
/** Lifecycle bridge for tools explicitly contributed by identity-proven consumers. */
export class ChannelAgentTools {
    consumers = new Map();
    names = new Map();
    installations = new Set();
    register(consumerId, definitions) {
        if (!consumerId.trim())
            throw new TypeError('consumerId must be non-empty');
        const incoming = new Set();
        for (const definition of definitions) {
            const name = definition?.name;
            if (typeof name !== 'string' || !name.trim())
                throw new TypeError('consumer tool name must be non-empty');
            if (name === 'run_code' || name.startsWith('weixin_')) {
                throw new Error(`tool name "${name}" is reserved`);
            }
            if (incoming.has(name) || this.names.has(name))
                throw new Error(`consumer tool "${name}" is already registered`);
            if (typeof definition.execute !== 'function' || typeof definition.output?.render !== 'function') {
                throw new TypeError(`consumer tool "${name}" must declare execution and output rendering`);
            }
            assertSupportedJsonSchema(definition.parameters);
            assertSupportedJsonSchema(definition.output.schema);
            incoming.add(name);
        }
        const entries = new Set();
        for (const definition of definitions) {
            const entry = { consumerId, definition, active: true, installations: new Map() };
            entries.add(entry);
            this.names.set(definition.name, entry);
        }
        try {
            for (const installation of this.installations) {
                for (const entry of entries)
                    this.registerInScope(entry, installation);
            }
        }
        catch (error) {
            for (const entry of entries) {
                entry.active = false;
                for (const dispose of entry.installations.values())
                    dispose();
                entry.installations.clear();
                this.names.delete(entry.definition.name);
            }
            throw error;
        }
        if (entries.size) {
            let current = this.consumers.get(consumerId);
            if (!current)
                this.consumers.set(consumerId, current = new Set());
            for (const entry of entries)
                current.add(entry);
        }
        let disposed = false;
        return () => {
            if (disposed)
                return;
            disposed = true;
            for (const entry of entries) {
                entry.active = false;
                for (const dispose of entry.installations.values())
                    dispose();
                entry.installations.clear();
                this.names.delete(entry.definition.name);
                this.consumers.get(consumerId)?.delete(entry);
            }
            if (!this.consumers.get(consumerId)?.size)
                this.consumers.delete(consumerId);
        };
    }
    has(consumerId) {
        return Boolean(this.consumers.get(consumerId)?.size);
    }
    install(ctx, canUse) {
        const installation = { ctx, canUse };
        this.installations.add(installation);
        try {
            for (const entry of this.names.values())
                this.registerInScope(entry, installation);
        }
        catch (error) {
            for (const entry of this.names.values()) {
                const dispose = entry.installations.get(installation);
                dispose?.();
                entry.installations.delete(installation);
            }
            this.installations.delete(installation);
            throw error;
        }
        let disposed = false;
        return {
            has: name => {
                const entry = this.names.get(name);
                return Boolean(entry?.active && entry.installations.has(installation) && this.allowed(entry, installation));
            },
            dispose: () => {
                if (disposed)
                    return;
                disposed = true;
                if (!this.installations.has(installation))
                    return;
                for (const entry of this.names.values()) {
                    const dispose = entry.installations.get(installation);
                    dispose?.();
                    entry.installations.delete(installation);
                }
                this.installations.delete(installation);
            },
        };
    }
    allowed(entry, installation) {
        try {
            return entry.active && Boolean(installation.canUse(entry.consumerId));
        }
        catch {
            return false;
        }
    }
    registerInScope(entry, installation) {
        if (entry.installations.has(installation) || !entry.active)
            return;
        const definition = entry.definition;
        const guarded = {
            ...definition,
            async execute(args, exec) {
                let current = false;
                try {
                    current = entry.active && installation.canUse(entry.consumerId);
                }
                catch { /* deny */ }
                if (!current)
                    throw new Error(`consumer tool "${definition.name}" is no longer available`);
                return definition.execute(args, exec);
            },
        };
        const dispose = installation.ctx.tools.register(guarded, {
            when: (_context) => this.allowed(entry, installation),
        });
        entry.installations.set(installation, dispose);
    }
}
