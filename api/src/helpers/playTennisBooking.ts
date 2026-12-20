import { branding } from "./branding";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const venueOrigin = "https://play.tennis.com.au";
const authOrigin = "https://auth-play.tennis.com.au";
export type VenueCourt = {
    ID: string;
    ResourceGroupID: string;
    Name: string;
    Days: { Date: string; Sessions: { ID: string; Category: number; StartTime: number; EndTime: number }[] }[];
};

function attribute(tag: string, name: string) {
    const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    const value = match?.[1] ?? match?.[2] ?? match?.[3];
    return value?.replace(/&#(x[0-9a-f]+|[0-9]+);|&(amp|quot|apos|lt|gt);/gi,
        (entity, number: string | undefined, named: string | undefined) => {
            if (number) return String.fromCodePoint(number.startsWith("x")
                ? parseInt(number.slice(1), 16) : Number(number));
            return ({ amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" })[
                named as "amp" | "quot" | "apos" | "lt" | "gt"
            ] ?? entity;
        });
}

function formFields(html: string) {
    return new URLSearchParams([...html.matchAll(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].flatMap(([input]) => {
        const type = attribute(input, "type")?.toLowerCase();
        if (/\sdisabled(?:[\s=>]|$)/i.test(input) || ["submit", "button", "reset", "file", "image"].includes(type ?? "") ||
            (["checkbox", "radio"].includes(type ?? "") && !/\schecked(?:[\s=>]|$)/i.test(input))) return [];
        const name = attribute(input, "name");
        const value = attribute(input, "value");
        return name && value !== undefined ? [[name, value]] : [];
    }));
}

type Credentials = { username: string; password: string };

export async function playTennisCredentials(clubId: string): Promise<Credentials | undefined> {
    try {
        if (!/^club_[a-z0-9_-]+$/i.test(clubId)) throw new Error("Invalid booking club");
        const token = await new DefaultAzureCredential().getToken("https://vault.azure.net/.default");
        const vault = resourceName(resourceSuffix.keyVault);
        const secret = clubId.replace(/_/g, "-");
        const response = await fetch(`https://${vault}.vault.azure.net/secrets/${secret}?api-version=7.4`, {
            headers: { Authorization: `Bearer ${token.token}` }, signal: AbortSignal.timeout(8000), redirect: "error"
        });
        if (!response.ok) throw new Error("Play Tennis credentials are unavailable");
        const { value } = await response.json() as { value?: string };
        if (typeof value !== "string") return;
        const credentials = JSON.parse(value);
        if (typeof credentials?.username !== "string" || !credentials.username.trim() ||
            typeof credentials.password !== "string" || !credentials.password.trim()) return;
        return { username: credentials.username.trim(), password: credentials.password };
    } catch {
        // Parsing errors can contain secret text. Availability remains public without credentials.
        return undefined;
    }
}

async function signInToPlayTennis({ username, password }: Credentials, venueName: string) {
    const bookingPath = `/${venueName}/Booking`;
    const bookingPage = `${bookingPath}/BookByDate`;
    const cookies = new Map<string, Map<string, string>>();
    const deadline = AbortSignal.timeout(35000);
    const allowed = (url: URL) => url.origin === venueOrigin || url.origin === authOrigin;
    async function navigate(start: URL, initialForm?: URLSearchParams, origin?: string) {
        let url = start;
        let form = initialForm;
        for (let count = 0; count < 10; count++) {
            if (!allowed(url) || /\/ConfirmBooking\/?$/i.test(url.pathname))
                throw new Error("Unexpected Play Tennis navigation");
            const jar = cookies.get(url.origin) ?? new Map<string, string>();
            cookies.set(url.origin, jar);
            const cookie = [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
            const response = await fetch(url, {
                method: form ? "POST" : "GET", body: form, redirect: "manual", signal: deadline,
                headers: {
                    ...(cookie ? { Cookie: cookie } : {}),
                    ...(form ? { Origin: origin ?? url.origin } : {})
                }
            });
            for (const entry of response.headers.getSetCookie()) {
                const pair = entry.split(";")[0];
                const equals = pair.indexOf("=");
                if (equals <= 0) continue;
                const name = pair.slice(0, equals);
                if (equals === pair.length - 1 || /;\s*max-age=0(?:;|$)/i.test(entry)) jar.delete(name);
                else jar.set(name, pair.slice(equals + 1));
            }
            const location = response.headers.get("location");
            if ([301, 302, 303, 307, 308].includes(response.status) && location) {
                await response.body?.cancel();
                url = new URL(location, url);
                if (form && [307, 308].includes(response.status))
                    throw new Error("Unexpected Play Tennis form redirect");
                form = undefined;
                continue;
            }
            return { url, status: response.status, headers: response.headers, html: await response.text() };
        }
        throw new Error("Play Tennis sent too many redirects");
    }

    const signIn = new URL(`/${venueName}/Account/SignIn`, venueOrigin);
    signIn.search = new URLSearchParams({ returnUrl: bookingPage, source: "TennisAustralia" }).toString();
    const prompt = await navigate(signIn);
    const loginForm = [...prompt.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => body.includes('name="Password"'));
    const loginAction = loginForm && attribute(loginForm[1], "action");
    if (!loginAction) throw new Error("Play Tennis sign-in could not be verified");
    const action = new URL(loginAction, prompt.url);
    if (action.origin !== authOrigin || action.pathname.toLowerCase() !== "/account/signin")
        throw new Error("Play Tennis sign-in could not be verified");
    const form = formFields(loginForm[2]);
    if (!form.get("__RequestVerificationToken"))
        throw new Error("Play Tennis sign-in could not be verified");
    form.set("EmailAddress", username);
    form.set("Password", password);
    form.set("RememberMe", "false");

    let result = await navigate(action, form, prompt.url.origin);
    const handoff = [...result.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => [...formFields(body).keys()].some(key => key.toLowerCase() === "wresult"));
    const handoffAction = handoff && attribute(handoff[1], "action");
    if (handoff && handoffAction) {
        const target = new URL(handoffAction, result.url);
        if (target.origin !== venueOrigin)
            throw new Error("Play Tennis sign-in could not be verified");
        result = await navigate(target, formFields(handoff[2]), result.url.origin);
    }
    if (result.url.origin !== venueOrigin) throw new Error("Play Tennis sign-in could not be verified");

    const venueCookie = () => [...(cookies.get(venueOrigin) ?? [])]
        .map(([key, value]) => `${key}=${value}`).join("; ");
    return { navigate, bookingPath, venueCookie };
}

export async function preparePlayTennisBooking(
    credentials: Credentials, venueName: string, date: string, start: number, court: VenueCourt, sessionId: string
) {
    const { navigate, bookingPath, venueCookie } = await signInToPlayTennis(credentials, venueName);
    const settings = await navigate(new URL(`/${venueName}/settings.js`, venueOrigin));
    const venueId = /CurrentVenueID\s*=\s*['"]([a-f0-9-]{36})['"]/i.exec(settings.html)?.[1];
    if (!venueId) throw new Error("Play Tennis venue details are unavailable");

    const profile = await navigate(new URL(`${bookingPath}/GetCurrentProfile`, venueOrigin));
    const current = await navigate(new URL("/v2/User/GetCurrentUser", venueOrigin));
    const venueContact = await navigate(new URL(
        `/v1/VenueContacts/${venueName}/GetCurrentVenueContact`, venueOrigin
    ));
    const profileData = profile.status === 200 ? JSON.parse(profile.html) : {};
    const currentData = current.status === 200 ? JSON.parse(current.html) : {};
    const contactData = venueContact.status === 200 ? JSON.parse(venueContact.html) : {};
    const firstName = profileData.FirstName || contactData?.FirstName || currentData.FirstName;
    const lastName = profileData.LastName || contactData?.LastName || currentData.LastName;
    if (typeof firstName !== "string" || typeof lastName !== "string")
        throw new Error("Play Tennis booking profile is unavailable");

    const book = new URL(`${bookingPath}/Book`, venueOrigin);
    book.search = new URLSearchParams({
        ...(typeof contactData?.ID === "string" && contactData.ID ? { "Contacts[0].VenueContactID": contactData.ID } : {}),
        "Contacts[0].VenueContactName": `${firstName} ${lastName}`.trim(),
        "Contacts[0].IsPrimary": "true",
        "Contacts[0].IsMember": "true",
        ResourceID: court.ID,
        ResourceGroupID: court.ResourceGroupID,
        VenueID: venueId,
        Date: date,
        SessionID: sessionId,
        StartTime: String(start),
        EndTime: String(start + 90),
        Category: "1000",
        SubCategory: "0"
    }).toString();
    const preview = await navigate(book);
    const confirmForm = [...preview.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, tag]) => (attribute(tag, "method") ?? "").toLowerCase() === "post" &&
            /\/ConfirmBooking(?:[/?]|$)|^ConfirmBooking$/i.test(attribute(tag, "action") ?? ""));
    const fields = formFields(confirmForm?.[2] ?? "");
    const cost = fields.get("TotalCost");
    const slotVerified = fields.get("ResourceID")?.toLowerCase() === court.ID.toLowerCase() &&
        fields.get("Date")?.slice(0, 10) === date &&
        Number(fields.get("StartTime")) === start && Number(fields.get("EndTime")) === start + 90;
    if (preview.status !== 200 || !confirmForm || !slotVerified || !fields.get("__RequestVerificationToken"))
        throw new Error("Play Tennis could not prepare this court booking");
    if (cost === null || cost.trim() === "" || Number(cost) !== 0)
        throw new Error(`Only free Play Tennis bookings can be confirmed in ${branding.name}`);
    const target = new URL(attribute(confirmForm[1], "action")!, preview.url);
    if (target.origin !== venueOrigin || target.pathname.toLowerCase() !== `${bookingPath}/ConfirmBooking`.toLowerCase())
        throw new Error("Unexpected Play Tennis confirmation address");

    // The provider POST runs once. A connection failure after submission is ambiguous.
    return async function confirm() {
        const cookie = venueCookie();
        const response = await fetch(target, {
            method: "POST", body: fields, redirect: "manual", signal: AbortSignal.timeout(12000),
            headers: { Cookie: cookie, Origin: venueOrigin, Referer: preview.url.toString() }
        });
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (![302, 303].includes(response.status) || !location) return undefined;
        const confirmation = new URL(location, target);
        if (confirmation.origin !== venueOrigin) return undefined;
        const prefix = `${bookingPath}/BookingConfirmation/`;
        if (!confirmation.pathname.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
        const reference = confirmation.pathname.slice(prefix.length);
        return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reference) ? reference : undefined;
    };
}

function pageSetting(html: string, key: string) {
    const value = new RegExp(`\\b${key}["']?\\s*[:=]\\s*["']([^"']+)["']`, "i").exec(html)?.[1];
    return value?.replace(/&amp;/g, "&");
}

export async function cancelPlayTennisBooking(clubId: string, venueName: string, reference: string) {
    const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    if (!validId.test(reference)) throw new Error("Invalid Play Tennis booking reference");
    const credentials = await playTennisCredentials(clubId);
    if (!credentials) throw new Error("Play Tennis credentials are unavailable");
    const { navigate, bookingPath, venueCookie } = await signInToPlayTennis(credentials, venueName);
    const detailsUrl = new URL(`${bookingPath}/SessionBookingDetails/${reference}`, venueOrigin);
    const details = await navigate(detailsUrl);
    const tokenEndpoint = pageSetting(details.html, "authTokenEndpointUrl");
    const clientId = pageSetting(details.html, "authClientId");
    const sessionId = pageSetting(details.html, "sessionId");
    const contactId = pageSetting(details.html, "currentVenueContactID");
    if (details.status !== 200 || details.url.origin !== venueOrigin || !tokenEndpoint || !clientId ||
        !sessionId || !validId.test(sessionId))
        throw new Error("Play Tennis booking details are unavailable");

    const tokenUrl = new URL(tokenEndpoint, details.url);
    if (tokenUrl.origin !== venueOrigin && tokenUrl.origin !== authOrigin)
        throw new Error("Unexpected Play Tennis token endpoint");
    tokenUrl.searchParams.set("clientId", clientId);
    // Let the session request select cookies for its own origin.
    const tokenResponse = await navigate(tokenUrl);
    const token = tokenResponse.headers.get("x-api-token");
    if (tokenResponse.status !== 200 || !token) throw new Error("Play Tennis could not authorize cancellation");
    const headers = { Authorization: `ClubSpark-Auth ${token}`, Cookie: venueCookie() };
    const query = contactId && validId.test(contactId) ? `?currentVenueContactID=${contactId}` : "";
    const sessionUrl = `${venueOrigin}/v0/Booking/GetUserSession/${sessionId}${query}`;
    async function getSession() {
        const response = await fetch(sessionUrl, { headers, redirect: "error", signal: AbortSignal.timeout(8000) });
        if (response.status === 404) return undefined;
        if (!response.ok) throw new Error("Play Tennis could not verify this booking");
        const body = await response.json() as { Sessions?: { ID?: string; CanCancel?: boolean; Cancelled?: boolean; IsCancelled?: boolean }[] };
        if (!Array.isArray(body.Sessions)) throw new Error("Play Tennis returned an unexpected booking status");
        return body.Sessions.find(session => session.ID?.toLowerCase() === sessionId!.toLowerCase());
    }

    const session = await getSession();
    if (session?.Cancelled === true || session?.IsCancelled === true) return;
    if (session?.CanCancel !== true) throw new Error("Play Tennis does not allow this booking to be cancelled");
    const response = await fetch(`${venueOrigin}/v0/Booking/CancelUserSession/${sessionId}${query}`, {
        headers, redirect: "error", signal: AbortSignal.timeout(8000)
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Play Tennis did not confirm cancellation");
    const remaining = await getSession();
    if (remaining && remaining.CanCancel !== false && remaining.Cancelled !== true && remaining.IsCancelled !== true)
        throw new Error("Play Tennis still shows this booking as active");
}
