/** Read-only public online lookups used by the Weixin tools. */
/** Query Open-Meteo's public geocoder and forecast APIs for a place name. */
export declare function queryWeather(location: string, signal: AbortSignal): Promise<string>;
type WebService = {
    search(input: {
        query: string;
        maxResults: number;
        llmProvider?: string;
    }, signal: AbortSignal): Promise<unknown>;
};
type WebContext = {
    get(name: 'web'): WebService | undefined;
};
/** Search through the host DSH web service; never falls back to another provider. */
export declare function searchWeb(ctx: WebContext, query: string, provider: string | undefined, signal: AbortSignal): Promise<string>;
export {};
