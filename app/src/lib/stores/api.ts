import { get } from 'svelte/store';
import { local } from '#lib/stores/local.ts';
import { API_URL } from '#lib/config.ts';
import { signRequest, invalidateSession, revokedMessage } from '#lib/stores/auth.ts';

// Every endpoint answers with this shape.
export interface ApiResponse<T = unknown> {
	success: boolean;
	message: string;
	subject: string;
	invocation_id: string;
	action: string;
	target: string | null;
	data: { pk: string; rk: string; [key: string]: unknown }[];
	result?: T;
}

export class ApiError extends Error {
	constructor(message: string, public readonly code?: string) {
		super(message);
	}
}

const timeoutMessage = 'The request timed out. Please check whether your changes were saved.';

export async function fetchResponse(url: string, options: RequestInit): Promise<Response> {
	try {
		const response = await fetch(url, { ...options, signal: AbortSignal.timeout(60_000) });
		if (response.status === 408 || response.status === 504) throw new ApiError(timeoutMessage, 'TIMEOUT');
		if (response.status >= 500 && options.method !== 'POST') throw new ApiError('Something went wrong. Please try again later.', 'SERVER_ERROR');
		return response;
	} catch (error) {
		if (error instanceof ApiError) throw error;
		if (error instanceof Error && error.name === 'TimeoutError') throw new ApiError(timeoutMessage, 'TIMEOUT');
		if (typeof navigator !== 'undefined' && navigator.onLine === false)
			throw new ApiError('You appear to be offline.', 'OFFLINE');
		throw new ApiError('Unable to connect to the server. Please try again.', 'NETWORK_ERROR');
	}
}

// POST to an endpoint (e.g. "user/abc/update"). Signed calls identify the caller; pre-auth
// calls (otp, login, create) pass `signed: false` and carry everything in `data`.
export async function callApi<T = unknown>(
	endpoint: string,
	data: Record<string, unknown> = {},
	signed = true
): Promise<ApiResponse<T>> {
	const identity = signed ? get(local) : null;
	const path = `/api/${endpoint.replace(/^\/+/, '')}`;
	const body: Record<string, unknown> = { data };

	if (signed) {
		// Snapshot the wire payload before awaiting Web Crypto.
		const payload = JSON.parse(JSON.stringify(data));
		Object.assign(body, { data: payload }, await signRequest(path, payload));
	}

	const response = await fetchResponse(`${API_URL}/${endpoint.replace(/^\/+/, '')}`, {
		method: 'POST',
		cache: 'no-store',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});

	const result = (await response
		.json()
		.catch((error) => {
			if (error?.name === 'TimeoutError') throw new ApiError(timeoutMessage, 'TIMEOUT');
			return null;
		})) as ApiResponse<T> | null;

	if (!response.ok || !result?.success) {
		const code = result?.success === false ? result.subject : undefined;
		if (response.status >= 500)
			throw new ApiError('Something went wrong. Please try again later.', code || 'SERVER_ERROR');
		if (identity && response.status === 401 && code === 'DEVICE_REVOKED') {
			await invalidateSession(identity);
			throw new ApiError(revokedMessage, code);
		}
		if (code === 'REQUEST_EXPIRED')
			throw new ApiError('Request expired. Please check your device clock and try again.', code);
		if (code === 'INVALID_SIGNATURE')
			throw new ApiError('Unable to verify this request. Please try again.', code);
		throw new ApiError(result?.message || 'The request could not be completed.', code);
	}

	return result;
}
