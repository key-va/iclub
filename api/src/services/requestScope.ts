import { AsyncLocalStorage } from "node:async_hooks";
import type { GraphRow } from "./doGuidsToPrivate";

export interface RequestScope {
    origin?: string;
    callerId?: string;
    snapshot?: GraphRow[];
}

export const requestScope = new AsyncLocalStorage<RequestScope>();

// Only called once the server has verified the device signature or bot key.
export function recordVerifiedCaller(callerId: string) {
    const current = requestScope.getStore();
    if (current) current.callerId = callerId;
}
