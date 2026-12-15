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
    sends?: string;
    failures?: string;
    lockedUntil?: number;
}

async function getOtp(contact: string) {
    try {
        return await client.getEntity<Challenge>(partitionKey, rowKeyFor(contact));
    } catch (error: any) {
        if (error?.statusCode !== 404) throw error;
    }
}

const attemptWindow = 15 * 60_000;
const sendWindow = 60 * 60_000;

// Azure Tables stores the two bounded timestamp lists as strings.
function recent(value: string | undefined, since: number): number[] {
    return value ? value.split(",").map(Number).filter(time => time > since) : [];
}

export class OtpLimit extends Error {
    retryAfter: number;

    constructor(message: string, delay: number) {
        const seconds = Math.max(1, Math.ceil(delay / 1000));
        const minutes = Math.ceil(seconds / 60);
        super(`${message} Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`);
        this.retryAfter = seconds;
    }
}

function checkLock(until: number, now: number) {
    if (until > now) throw new OtpLimit("Too many incorrect attempts.", until - now);
}

type Row = NonNullable<Awaited<ReturnType<typeof getOtp>>>;

// Replace strips the old code and proof. Preserve the limits after successful use.
async function clearChallenge(row: Row, cancelled = false) {
    const sends = recent(row.sends, Date.now() - sendWindow);
    if (cancelled) sends.pop();
    await client.updateEntity({
        partitionKey, rowKey: row.rowKey, expires: 0,
        sends: sends.join(","), failures: row.failures ?? "", lockedUntil: row.lockedUntil ?? 0
    }, "Replace", { etag: row.etag });
}

export async function issueOtp(contact: string, userId: string) {
    const previous = await getOtp(contact);
    const now = Date.now();
    checkLock(previous?.lockedUntil ?? 0, now);
    const sends = recent(previous?.sends, now - sendWindow);
    // Include a challenge created before the limits were deployed.
    if (previous && previous.sends === undefined && previous.expires - lifetimeMs > now - sendWindow)
        sends.push(previous.expires - lifetimeMs);
    if (sends.length >= 10) throw new OtpLimit("Too many verification emails.", sends[0] + sendWindow - now);
    if (sends.length && sends[sends.length - 1] + resendDelayMs > now) return;

    const challenge = randomUUID();
    const code = String(randomInt(100_000, 1_000_000));
    const row = {
        partitionKey, rowKey: rowKeyFor(contact), challenge, code, userId, expires: now + lifetimeMs,
        sends: [...sends, now].join(","),
        failures: recent(previous?.failures, now - attemptWindow).join(",")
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
        await clearChallenge(row, true);
    } catch (error: any) {
        if (![404, 412].includes(error?.statusCode)) throw error;
    }
}

export async function verifyOtp(contact: string, challenge: string, code: string, subject?: string) {
    // Re-read on ETag conflicts so simultaneous wrong guesses count separately.
    for (let attempt = 0; attempt < 6; attempt++) {
        const row = await getOtp(contact);
        const now = Date.now();
        if (!row || row.challenge !== challenge) return;
        if (subject ? row.userId !== subject : row.userId.startsWith("confirm:")) return;
        checkLock(row.lockedUntil ?? 0, now);
        if (row.expires <= now) return;

        const failures = recent(row.failures, now - attemptWindow);
        const valid = code === row.code;
        if (!valid) failures.push(now);
        const lockedUntil = failures.length >= 5 ? now + attemptWindow : 0;
        const proof = valid ? row.proof ?? randomUUID() : undefined;
        try {
            await client.updateEntity({
                partitionKey, rowKey: row.rowKey, failures: failures.join(","), lockedUntil,
                ...(proof ? { proof } : {})
            }, "Merge", { etag: row.etag });
            checkLock(lockedUntil, now);
            return proof;
        } catch (error: any) {
            if (error?.statusCode !== 412) throw error;
        }
    }
}

export async function consumeOtp(contact: string, proof: string, userId: string) {
    const row = await getOtp(contact);
    if (!row || row.expires <= Date.now() || !row.proof || row.proof !== proof || row.userId !== userId) return false;
    try {
        await clearChallenge(row);
        return true;
    } catch (error: any) {
        if (![404, 412].includes(error?.statusCode)) throw error;
        return false;
    }
}

export type Confirmation = "delete-account" | "revoke-devices" | "change-email";

export async function confirmationFor(user: string, device: string, operation: Confirmation, target = "") {
    const account = await client.getEntity<{ email?: string }>("user", user);
    const mailbox = account.email?.trim().toLowerCase();
    if (!mailbox) return;
    const subject = "confirm:" + JSON.stringify([user, device, operation, target]);
    return { mailbox, subject };
}

export async function consumeConfirmation(user: string, device: string | undefined,
    operation: Confirmation, proof: unknown, target = "") {
    if (!user.startsWith("user_") || !device || typeof proof !== "string" || !proof) return false;
    const confirmation = await confirmationFor(user, device, operation, target);
    return !!confirmation && consumeOtp(confirmation.mailbox, proof, confirmation.subject);
}
