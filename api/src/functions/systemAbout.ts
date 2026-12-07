import { app, HttpResponseInit } from "@azure/functions";
import { doWebPushConfig } from "../services/doWebPushConfig";

export function systemAbout(): HttpResponseInit {
    return {
        status: 200,
        jsonBody: {
            success: true,
            message: "Okay, Intra Club is up and running",
            data: {
                version: "261125",
                WEB_PUSH_PUBLIC_KEY: doWebPushConfig()?.publicKey ?? null
            }
        }
    };
}

app.http('systemAbout', {
    methods: ['GET', 'POST'],
    route: "system/about",
    authLevel: 'anonymous',
    handler: systemAbout
});
