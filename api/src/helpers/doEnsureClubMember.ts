import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const account = resourceName(resourceSuffix.storageAccount);
const client = new TableClient(`https://${account}.table.core.windows.net`, "guids", new DefaultAzureCredential());

export async function doEnsureClubMember(clubId: string, userId: string): Promise<boolean> {
    let changed = false;
    for (const [partitionKey, rowKey] of [[clubId, userId], [userId, clubId]]) {
        try {
            await client.createEntity({ partitionKey, rowKey, is_member: true });
            changed = true;
        } catch (error: any) {
            // An existing link can already carry the club administrator role.
            if (error?.statusCode !== 409) throw error;
        }
    }
    return changed;
}
