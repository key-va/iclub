import { app } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

app.http("systemCourtVaultProbe", {
    methods: ["POST"],
    route: "system/court-vault-probe",
    authLevel: "admin",
    handler: async () => {
        if (process.env.RESOURCE_GROUP_PREFIX !== "next") return { status: 404 };
        try {
            const token = await new DefaultAzureCredential().getToken("https://vault.azure.net/.default");
            const vault = resourceName(resourceSuffix.keyVault);
            const secret = "club-0000-00-00-00-00-00-bootstrap00n";
            const response = await fetch(`https://${vault}.vault.azure.net/secrets/${secret}?api-version=7.4`, {
                headers: { Authorization: `Bearer ${token.token}` },
                signal: AbortSignal.timeout(10000)
            });
            if (!response.ok) {
                await response.body?.cancel();
                return { status: 502, jsonBody: { vaultRead: false, vaultStatus: response.status } };
            }
            const result = await response.json() as { value?: string };
            const vaultRead = typeof result.value === "string" && result.value.length > 0;
            return { status: vaultRead ? 200 : 502, jsonBody: { vaultRead } };
        } catch {
            return { status: 502, jsonBody: { vaultRead: false } };
        }
    }
});
