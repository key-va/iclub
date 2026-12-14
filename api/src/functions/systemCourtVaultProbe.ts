import { app } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const venueOrigin = "https://play.tennis.com.au";
const authOrigin = "https://auth-play.tennis.com.au";
const venueName = "HurlinghamParkTennisClub";
const bookingPath = `/${venueName}/Booking`;
const bookingPage = `${bookingPath}/BookByDate`;
const reviewDate = "2026-12-19";
const reviewStart = 1080;
const reviewEnd = 1170;

type VenueCourt = {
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
        const name = attribute(input, "name");
        const value = attribute(input, "value");
        return name && value !== undefined ? [[name, value]] : [];
    }));
}

async function checkLogin(email: string, password: string) {
    const cookies = new Map<string, Map<string, string>>();
    const trace: {
        phase: string; host: string; status: number; method: string;
        sentCookies: number; setCookies: number;
    }[] = [];
    const report = <T extends object>(result: T) => ({ ...result, trace });
    const deadline = AbortSignal.timeout(35000);
    const allowed = (url: URL) => url.origin === venueOrigin || url.origin === authOrigin;
    async function navigate(phase: string, start: URL, initialForm?: URLSearchParams, origin?: string) {
        let url = start;
        let form = initialForm;
        for (let count = 0; count < 10; count++) {
            if (!allowed(url) || /\/ConfirmBooking\/?$/i.test(url.pathname))
                throw new Error("Unexpected Play Tennis diagnostic navigation");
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
            const setCookies = response.headers.getSetCookie();
            trace.push({ phase, host: url.hostname, method: form ? "POST" : "GET",
                status: response.status, sentCookies: jar.size, setCookies: setCookies.length });
            for (const entry of setCookies) {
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
    const prompt = await navigate("login-page", signIn);
    const loginForm = [...prompt.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => body.includes('name="Password"'));
    const loginAction = loginForm && attribute(loginForm[1], "action");
    if (!loginAction) return report({ signedIn: false, stage: "login-form", providerStatus: prompt.status });
    const action = new URL(loginAction, prompt.url);
    if (action.origin !== authOrigin || action.pathname.toLowerCase() !== "/account/signin")
        return report({ signedIn: false, stage: "login-form", providerStatus: prompt.status });
    const form = formFields(loginForm[2]);
    if (!form.get("__RequestVerificationToken"))
        return report({ signedIn: false, stage: "login-token", providerStatus: prompt.status });
    form.set("EmailAddress", email);
    form.set("Password", password);
    form.set("RememberMe", "false");

    let result = await navigate("login-form", action, form, prompt.url.origin);
    const handoff = [...result.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, , body]) => [...formFields(body).keys()].some(key => key.toLowerCase() === "wresult"));
    const handoffAction = handoff && attribute(handoff[1], "action");
    if (handoff && handoffAction) {
        const target = new URL(handoffAction, result.url);
        if (target.origin !== venueOrigin)
            return report({ signedIn: false, stage: "sign-in-handoff", providerStatus: result.status });
        result = await navigate("venue-handoff", target, formFields(handoff[2]), result.url.origin);
    }
    if (result.url.origin !== venueOrigin)
        return report({ signedIn: false, stage: "sign-in", providerStatus: result.status,
            handoffForm: Boolean(handoff), handoffAction: Boolean(handoffAction),
            loginFormReturned: /name=["']Password["']/i.test(result.html) });

    const review = await navigate("booking-page", new URL(bookingPage, venueOrigin));
    const guestNavigation = /data-testid="sign-in-link"|href="[^"]*\/Account\/SignIn\b/i.test(review.html);
    const accountNavigation = /(?:sign[ -]?out|log[ -]?out|my account|my bookings)/i.test(
        review.html.match(/<div id="account-bar"[\s\S]*?<nav id="account-menu-mobile"[\s\S]*?<\/nav>/i)?.[0] ?? ""
    );
    const signedIn = review.status === 200 && review.url.origin === venueOrigin && !guestNavigation && accountNavigation;
    if (!signedIn)
        return report({ signedIn, guestNavigation, accountNavigation, stage: "booking-page", providerStatus: review.status });

    const scheduleUrl = new URL(`/v0/VenueBooking/${venueName}/GetVenueSessions`, venueOrigin);
    scheduleUrl.search = new URLSearchParams({
        resourceID: "", startDate: reviewDate, endDate: reviewDate, roleId: "", _: String(Date.now())
    }).toString();
    const schedule = await navigate("schedule", scheduleUrl);
    const scheduleData = schedule.status === 200 ? JSON.parse(schedule.html) as { Resources: VenueCourt[] } : undefined;
    const courts = (scheduleData?.Resources ?? []).filter(court => /^Court [1-6]$/i.test(court.Name));
    const selected = courts.flatMap(court => {
        const session = court.Days.find(day => day.Date.slice(0, 10) === reviewDate)?.Sessions.find(
            slot => slot.Category === 0 && slot.StartTime <= reviewStart && slot.EndTime >= reviewEnd
        );
        return session ? [{ court, session }] : [];
    })[0];
    if (!selected)
        return report({ signedIn, stage: "schedule", providerStatus: schedule.status, slotFound: false });

    const profile = await navigate("profile", new URL(`${bookingPath}/GetCurrentProfile`, venueOrigin));
    const current = await navigate("account", new URL("/v2/User/GetCurrentUser", venueOrigin));
    const venueContact = await navigate("venue-contact", new URL(
        `/v1/VenueContacts/${venueName}/GetCurrentVenueContact`, venueOrigin
    ));
    const profileData = profile.status === 200 ? JSON.parse(profile.html) : {};
    const currentData = current.status === 200 ? JSON.parse(current.html) : {};
    const contactData = venueContact.status === 200 ? JSON.parse(venueContact.html) : {};
    const firstName = profileData.FirstName || contactData?.FirstName || currentData.FirstName;
    const lastName = profileData.LastName || contactData?.LastName || currentData.LastName;
    if (typeof firstName !== "string" || typeof lastName !== "string")
        return report({ signedIn, stage: "profile", providerStatus: profile.status, profileResolved: false });

    const { court, session } = selected;
    const book = new URL(`${bookingPath}/Book`, venueOrigin);
    book.search = new URLSearchParams({
        ...(typeof contactData?.ID === "string" && contactData.ID ? { "Contacts[0].VenueContactID": contactData.ID } : {}),
        "Contacts[0].VenueContactName": `${firstName} ${lastName}`.trim(),
        "Contacts[0].IsPrimary": "true",
        "Contacts[0].IsMember": "true",
        ResourceID: court.ID,
        ResourceGroupID: court.ResourceGroupID,
        VenueID: "c310a650-faf0-4995-9577-0e37c2b92e7c",
        Date: reviewDate,
        SessionID: session.ID,
        StartTime: String(reviewStart),
        EndTime: String(reviewEnd),
        Category: "1000",
        SubCategory: "0"
    }).toString();
    const preview = await navigate("review", book);
    const confirmForm = [...preview.html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
        .find(([, tag]) => (attribute(tag, "method") ?? "").toLowerCase() === "post" &&
            /\/ConfirmBooking(?:[/?]|$)|^ConfirmBooking$/i.test(attribute(tag, "action") ?? ""));
    const fields = formFields(confirmForm?.[2] ?? "");
    const cost = fields.get("TotalCost");
    const slotVerified = fields.get("ResourceID")?.toLowerCase() === court.ID.toLowerCase() &&
        fields.get("Date")?.slice(0, 10) === reviewDate &&
        Number(fields.get("StartTime")) === reviewStart && Number(fields.get("EndTime")) === reviewEnd;
    return report({
        signedIn, stage: "review", providerStatus: preview.status,
        reviewLanding: preview.url.origin === venueOrigin &&
            [`${bookingPath}/Book`, bookingPage, bookingPath].includes(preview.url.pathname)
            ? preview.url.pathname.split("/").at(-1) : "other",
        court: court.Name, date: reviewDate, start: reviewStart, end: reviewEnd,
        confirmationForm: Boolean(confirmForm), slotVerified,
        tokenPresent: Boolean(fields.get("__RequestVerificationToken")),
        contactPresent: Boolean(fields.get("Contacts[0].VenueContactID")),
        totalCost: cost !== null && cost.trim() !== "" && Number.isFinite(Number(cost)) ? Number(cost) : null
    });
}

app.http("systemCourtVaultProbe", {
    methods: ["POST"],
    route: "system/court-saturday-review-probe",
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
