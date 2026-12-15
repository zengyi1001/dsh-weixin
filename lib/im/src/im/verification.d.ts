/** In-memory, single-use PIN challenges for desktop clients that cannot answer connector prompts. */
export declare class PinVerification {
    private readonly challenges;
    /** Reject and remove every pending challenge when the owning plugin unloads. */
    close(): void;
    ask(signal: AbortSignal, notify: (notice: {
        url: string;
        code: string;
        message: string;
    }) => void, url: string, retry: boolean): Promise<string>;
    /** Resolve one live challenge once; malformed codes and stale ids leave it pending. */
    submit(id: unknown, code: unknown): boolean;
}
