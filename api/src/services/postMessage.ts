import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import type { TableClient } from "@azure/data-tables";
import { findOwningClub } from "../helpers/findOwningClub";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { doUpsertRelation } from "../helpers/doUpsertRelation";

// Records a message on a match: a `message` entity (name = text) related to the match and to its sender (role "sender"),
// which is the bot for automated messages. Does not publish or notify; the caller does both.
export async function postMessage(client: TableClient, input: { matchId: string; text: string; senderId: string }, context: InvocationContext): Promise<string> {

    const clubId = await findOwningClub(client, input.matchId);
    const messageId = doNewGuid("message");

    await doUpsertRelation(messageId, input.senderId, { role: "sender" });
    await doUpsertRelation(messageId, input.matchId);
    if (clubId) await doUpsertRelation(messageId, clubId);
    await doUpsertEntity("message", messageId, { name: input.text });

    await emitEvent(context, { action: postMessage.name, subject: messageId, target: input.matchId });
    return messageId;
}
