import type { InboundMessageItem } from '../ilink.js';
/** Prefer paragraph boundaries and keep surrogate pairs intact. */
export declare function splitText(text: string): string[];
/** Resolve references only through the caller's already scoped IM history. */
export declare function resolveQuote(items: InboundMessageItem[], lookup: (id: string) => string | undefined): {
    id: string | undefined;
    text: string;
} | undefined;
