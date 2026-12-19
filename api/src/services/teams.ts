import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import { doCreateManualRounds, doSyncTeam } from "../helpers/doSyncTeam";

export async function syncTeam(context: InvocationContext, ...args: Parameters<typeof doSyncTeam>) {
    const summary = await doSyncTeam(...args);
    if (summary.created || summary.updated)
        await emitEvent(context, { action: syncTeam.name, subject: args[0] });
    return summary;
}

export async function createManualRounds(context: InvocationContext, ...args: Parameters<typeof doCreateManualRounds>) {
    const summary = await doCreateManualRounds(...args);
    await emitEvent(context, { action: createManualRounds.name, subject: args[0] });
    return summary;
}
