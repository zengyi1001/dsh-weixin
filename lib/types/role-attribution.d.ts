/** Format a role label for an outbound Weixin text bubble. */
export declare function formatRoleAttribution(name: string, body: string): string;
/** Whether this role belongs to a configured role set that needs attribution. */
export declare function showsRoleAttribution(role: {
    id: string;
    name: string;
    prompt: string;
    model: unknown;
}, roleCount: number): boolean;
/** Split a role-attributed body into bubbles without losing body characters. */
export declare function splitRoleAttribution(name: string, body: string, limit?: number): string[];
