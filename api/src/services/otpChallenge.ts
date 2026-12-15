import { createHash, randomInt, randomUUID } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storage = resourceName(resourceSuffix.storageAccount);
const client = new TableClient(`https://${storage}.table.core.windows.net`, "auths", new DefaultAzureCredential());
const partitionKey = "otp_challenge";
const lifetimeMs = 5 * 60_000;
const rowKeyFor = (contact: string) => createHash("sha256").update(contact).digest("hex");

const resendDelayMs = 30_000;

// Keep email changes distinct from login (user ID) and signup (empty string).
export const emailChangeSubject = (userId: string) => `email-change:${userId}`;

interface Challenge {
    challenge: string;
    code: string;
    userId: string;
    expires: number;
    proof?: string;
}

async function getOtp(contact: string) {
    try {
        return await client.getEntity<Challenge>(partitionKey, rowKeyFor(contact));
    } catch (error: any) {
        if (error?.statusCode !== 404) throw error;
    }
}

async function readOtp(contact: string) {
    const row = await getOtp(contact);
    return row && row.expires > Date.now() ? row : undefined;
}

export async function issueOtp(contact: string, userId: string): Promise<{ challenge: string; code: string } | undefined> {
    const previous = await getOtp(contact);
    const now = Date.now();
    if (previous && previous.expires - lifetimeMs + resendDelayMs > now) return;
    const challenge = randomUUID();
    const code = String(randomInt(100_000, 1_000_000));
    const row = {
        partitionKey, rowKey: rowKeyFor(contact), challenge, code, userId, expires: now + lifetimeMs
    };
    try {
        if (previous) await client.updateEntity(row, "Replace", { etag: previous.etag });
        else await client.createEntity(row);
        return { challenge, code };
    } catch (error: any) {
        if (![404, 409, 412].includes(error?.statusCode)) throw error;
    }
}

export async function cancelOtp(contact: string, challenge: string): Promise<void> {
    const row = await getOtp(contact);
    if (row?.challenge !== challenge) return;
    try {
        await client.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
    } catch (error: any) {
        if (![404, 412].includes(error?.statusCode)) throw error;
    }
}

export async function verifyOtp(contact: string, challenge: string, code: string) {
    const row = await readOtp(contact);
    if (!row || row.challenge !== challenge || code !== row.code) return;
    if (row.proof) return row.proof;
    const proof = randomUUID();
    try {
        await client.updateEntity({ partitionKey, rowKey: row.rowKey, proof }, "Merge", { etag: row.etag });
        return proof;
    } catch (error: any) {
        if (error?.statusCode !== 404 && error?.statusCode !== 412) throw error;
    }
}

export async function consumeOtp(contact: string, proof: string, userId: string) {
    const row = await readOtp(contact);
    if (!row || !row.proof || row.proof !== proof || row.userId !== userId) return false;
    try {
        await client.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
        return true;
    } catch (error: any) {
        if (error?.statusCode !== 404 && error?.statusCode !== 412) throw error;
        return false;
    }
}
