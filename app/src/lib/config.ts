// The deployment prefix is the Azure resource group name (infra/main.bicep names every
// resource from it, e.g. storage account `${prefix}xsa`). The build workflow supplies it
// from the AZURE_RESOURCE_GROUP variable; locally it comes from .env.
const PREFIX: string | undefined = import.meta.env.VITE_PREFIX;

if (!PREFIX) {
	throw new Error('VITE_PREFIX is not configured (see app/.env.example).');
}

// Entity data and images require a signed URL.
export const PUBLIC_URL = `https://${PREFIX}xsa.blob.core.windows.net/public`;
export const GUIDS_URL = `${PUBLIC_URL}/guids.json`;
export const STATIC_URL = `https://${PREFIX}xsa.blob.core.windows.net/static`;
export const STRINGS_URL = `${STATIC_URL}/strings.json`;

// Function App hosting the API
export const API_URL: string = import.meta.env.VITE_API_URL ?? `https://${PREFIX}xfa.azurewebsites.net/api`;
