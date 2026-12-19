import { AsyncLocalStorage } from "node:async_hooks";
import type { GraphRow } from "./doGuidsToPrivate";

export interface RequestScope {
    deliveries?: Array<() => Promise<void>>;
    verifiedBot?: boolean;
    origin?: string;
    callerId?: string;
    target?: string;
    snapshot?: GraphRow[];
}

export const requestScope = new AsyncLocalStorage<RequestScope>();

export const botId = "bot_0000-00-00_00-00-00_bootstrap00b";

export function isSystemAdmin(): boolean {
    return requestScope.getStore()?.verifiedBot === true;
}

// Only called once the server has verified the device signature or bot key.
export function recordVerifiedCaller(callerId: string) {
    const current = requestScope.getStore();
    if (current) current.callerId = callerId;
}

// Only record a known entity ID, never a request body or a contact detail.
export function recordTarget(id: string) {
    const current = requestScope.getStore();
    if (current && /^[a-z]+_[a-zA-Z0-9_-]{1,250}$/.test(id)) current.target = id;
}

// Deliver committed outcomes even if a later operation fails. HTTP callbacks
// must run outside the storage lock so integrations can call back into the API.
export async function runInvocation<T>(scope: RequestScope, work: () => Promise<T>): Promise<T> {
    return requestScope.run(scope, async () => {
        try { return await work(); }
        finally {
            for (const deliver of scope.deliveries ?? []) await deliver();
        }
    });
}
