import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './src/plugin.js';
export declare const name = "dsh-weixin";
export declare const inject: string[];
export declare function apply(ctx: Context, config?: Config): void;
