import { removeLegacyGuards } from "../services/operationGuard";
import { logScheduled } from "../services/logResponse";
import { errorDetails } from "../services/diagnostics";
import { recoverLeagueRounds } from "./league";
import { app, InvocationContext, Timer } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

// The invocation hook runs graph repairs and flushes pending publications and notifications.
export async function batchHourly(_timer: Timer, context: InvocationContext): Promise<void> {
    try {
        await recoverLeagueRounds(context);
        await removeLegacyGuards(guidsClient).catch(error => context.warn("Legacy guard cleanup failed", errorDetails(error)));
    } catch (error) {
        await logScheduled(context, { action: "batch/hourly", success: false, message: "Hourly processing interrupted" });
        context.error("Hourly processing failed", errorDetails(error));
        throw error;
    }
}

app.timer("batchHourly", {
    schedule: "0 0 * * * *",
    handler: batchHourly
});
