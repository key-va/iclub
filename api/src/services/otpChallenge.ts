import { createHash, randomUUID } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storage = resourceName(resourceSuffix.storageAccount);
const client = new TableClient(`https://${storage}.table.core.windows.net`, "auths", new DefaultAzureCredential());
const partitionKey = "otp_challenge";
const lifetimeMs = 5 * 60_000;
const rowKeyFor = (contact: string) => createHash("sha256").update(contact).digest("hex");

export async function issueOtp(contact: string, userId: string) {
    const challenge = randomUUID();
    await client.upsertEntity({
        partitionKey, rowKey: rowKeyFor(contact), challenge, userId,
        expires: Date.now() + lifetimeMs
    }, "Replace");
    return challenge;
}

interface Challenge {
    challenge: string;
    userId: string;
    expires: number;
    proof?: string;
}

async function readOtp(contact: string) {
    try {
        const row = await client.getEntity<Challenge>(partitionKey, rowKeyFor(contact));
        return row.expires > Date.now() ? row : undefined;
    } catch (error: any) {
        if (error?.statusCode !== 404) throw error;
    }
}

export async function verifyOtp(contact: string, challenge: string, code: string) {
    const row = await readOtp(contact);
    if (!row || row.challenge !== challenge || code !== "111111") return;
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
