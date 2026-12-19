import type { InvocationContext } from "@azure/functions";
import type { TableClient } from "@azure/data-tables";
import { emitEvent } from "../helpers/emitEvent";
import { recordVerifiedCaller } from "../helpers/requestScope";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { doUpsertAuth } from "../helpers/doUpsertAuth";
import { doEnsureClubMember } from "../helpers/doEnsureClubMember";
import { doAssetToPublic } from "../helpers/doAssetToPublic";
import { sendAccountNotice } from "../helpers/sendOtpEmail";

export async function createUser(userId: string, name: string, email: string, phone: string | undefined,
    club: {clubId: string} | null, context: InvocationContext) {
    await doUpsertAuth("user", userId, { name, email, ...(phone ? { phone } : {}) });
    await doUpsertEntity("user", userId, { name });
    if (club) await doEnsureClubMember(club.clubId, userId);

    // Random placeholder avatar user-01 to user-25 (00 and 99 are reserved)
    const avatar = String(Math.floor(Math.random() * 25) + 1).padStart(2, "0");
    await doAssetToPublic(`user-${avatar}.jpg`, `${userId}.jpg`);

    recordVerifiedCaller(userId);
    await emitEvent(context, { action: createUser.name, subject: userId });
}

export async function registerDevice(userId: string, key: string, context: InvocationContext) {
    const deviceId = doNewGuid("device");
    await doUpsertAuth(userId, deviceId, { key });
    recordVerifiedCaller(userId);
    await emitEvent(context, { action: registerDevice.name, subject: deviceId, target: userId });
    return deviceId;
}

export async function revokeDevices(auths: TableClient, caller: string, current: string | undefined,
    devices: string[], context: InvocationContext) {
    const account = await auths.getEntity<{ email?: string }>("user", caller);
    let removed = 0;
    try {
        for (const id of devices) {
            if (id === current) continue;
            await auths.deleteEntity(caller, id);
            removed++;
        }
    } finally {
        if (removed) await emitEvent(context, { action: revokeDevices.name, subject: caller });
        if (removed && account.email) await sendAccountNotice(account.email, removed, context);
    }
    return removed;
}
