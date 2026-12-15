import type { Journal } from './journal.js';
import { type Element } from '@deepseek-ai/satori-element';
import type { Bot } from '@deepseek-ai/cordis-plugin-im-core';
export type ResourceRewriter = ((elements: Element[]) => Promise<Element[]>) & {
    dispose(): void;
};
/** Keep large inline media out of IM's bounded message records by serving it from a bot-scoped internal route. */
export declare function installResources(bot: Bot, dir: string, journal?: Journal): ResourceRewriter;
