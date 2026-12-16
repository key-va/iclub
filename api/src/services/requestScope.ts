import { AsyncLocalStorage } from "node:async_hooks";
import type { GraphRow } from "./doGuidsToPrivate";

export interface RequestScope {
    origin?: string;
    callerId?: string;
    target?: string;
    snapshot?: GraphRow[];
}

export const requestScope = new AsyncLocalStorage<RequestScope>();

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
