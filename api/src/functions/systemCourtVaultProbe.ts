import { app } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const venueOrigin = "https://play.tennis.com.au";
const authOrigin = "https://auth-play.tennis.com.au";
const bookingPage = "/HurlinghamParkTennisClub/Booking/BookByDate";

function attribute(tag: string, name: string) {
    const value = new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1];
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
    return new URLSearchParams([...html.matchAll(/<input\b[^>]*>/gi)].flatMap(([input]) => {
        const name = attribute(input, "name");
        const value = attribute(input, "value");
        return name && value !== undefined ? [[name, value]] : [];
    }));
}

async function checkLogin(email: string, password: string) {
    const cookies = new Map<string, Map<string, string>>();
    const deadline = AbortSignal.timeout(25000);
    const allowed = (url: URL) => url.origin === venueOrigin || url.origin === authOrigin;
    async function navigate(start: URL, initialForm?: URLSearchParams) {
        let url = start;
        let form = initialForm;
        for (let count = 0; count < 10; count++) {
            if (!allowed(url)) throw new Error("Unexpected Play Tennis sign-in host");
            const jar = cookies.get(url.origin) ?? new Map<string, string>();
            cookies.set(url.origin, jar);
            const cookie = [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
            const response = await fetch(url, {
                method: form ? "POST" : "GET", body: form, redirect: "manual", signal: deadline,
                headers: {
                    ...(cookie ? { Cookie: cookie } : {}),
                    ...(form ? { Origin: url.origin } : {})
                }
            });
            for (const entry of response.headers.getSetCookie()) {
                const pair = entry.split(";")[0];
                const equals = pair.indexOf("=");
                if (equals > 0) jar.set(pair.slice(0, equals), pair.slice(equals + 1));
            }
            const location = response.headers.get("location");
            if ([301, 302, 303, 307, 308].includes(response.status) && location) {
                await response.body?.cancel();
                url = new URL(location, url);
                if (form && [307, 308].includes(response.status))
                    throw new Error("Unexpected redirect after form submission");
                form = undefined;
                continue;
            }
            return { url, status: response.status, html: await response.text() };
        }
        throw new Error("Play Tennis sent too many redirects");
    }

    const signIn = new URL("/HurlinghamParkTennisClub/Account/SignIn", venueOrigin);
    signIn.search = new URLSearchParams({ returnUrl: bookingPage, source: "TennisAustralia" }).toString();
    const prompt = await navigate(signIn);
    const loginForm = [...prompt.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => body.includes('name="Password"'));
    const loginAction = loginForm && attribute(loginForm[1], "action");
    if (!loginAction) return { signedIn: false, stage: "login-form", providerStatus: prompt.status };
    const action = new URL(loginAction, prompt.url);
    if (action.origin !== authOrigin || action.pathname.toLowerCase() !== "/account/signin")
        return { signedIn: false, stage: "login-form", providerStatus: prompt.status };
    const form = formFields(loginForm[2]);
    if (!form.get("__RequestVerificationToken"))
        return { signedIn: false, stage: "login-token", providerStatus: prompt.status };
    form.set("EmailAddress", email);
    form.set("Password", password);
    form.set("RememberMe", "false");

    let result = await navigate(action, form);
    const handoff = [...result.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => body.includes('name="wresult"'));
    const handoffAction = handoff && attribute(handoff[1], "action");
    if (handoff && handoffAction) {
        const target = new URL(handoffAction, result.url);
        if (target.origin !== venueOrigin)
            return { signedIn: false, stage: "sign-in-handoff", providerStatus: result.status };
        result = await navigate(target, formFields(handoff[2]));
    }
    if (result.url.origin !== venueOrigin)
        return { signedIn: false, stage: "sign-in", providerStatus: result.status };

    const review = await navigate(new URL(bookingPage, venueOrigin));
    const guestNavigation = /data-testid="sign-in-link"|href="[^"]*\/Account\/SignIn\b/i.test(review.html);
    const accountNavigation = /(?:sign[ -]?out|log[ -]?out|my account|my bookings)/i.test(
        review.html.match(/<div id="account-bar"[\s\S]*?<nav id="account-menu-mobile"[\s\S]*?<\/nav>/i)?.[0] ?? ""
    );
    const signedIn = review.status === 200 && review.url.origin === venueOrigin && !guestNavigation && accountNavigation;
    return { signedIn, guestNavigation, accountNavigation, stage: "booking-page", providerStatus: review.status };
}

app.http("systemCourtVaultProbe", {
    methods: ["POST"],
    route: "system/court-vault-probe",
    authLevel: "admin",
    handler: async () => {
        if (process.env.RESOURCE_GROUP_PREFIX !== "next") return { status: 404 };
        const email = process.env.PLAY_TENNIS_PROBE_EMAIL?.trim();
        if (!email) return { status: 502, jsonBody: { vaultRead: false, stage: "account-email-setting" } };
        let vaultRead = false;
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
            if (!result.value) return { status: 502, jsonBody: { vaultRead, stage: "vault" } };
            vaultRead = true;
            return { status: 200, jsonBody: { vaultRead, ...(await checkLogin(email, result.value)) } };
        } catch {
            return { status: 502, jsonBody: { vaultRead, stage: vaultRead ? "provider-request" : "vault-request" } };
        }
    }
});
