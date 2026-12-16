import { branding } from "./branding";
import { errorDetails } from "./diagnostics";
import type { InvocationContext } from "@azure/functions";
import { EmailClient } from "@azure/communication-email";
import { DefaultAzureCredential } from "@azure/identity";

const client = new EmailClient(
    "https://gencxcs.australia.communication.azure.com",
    new DefaultAzureCredential()
);

export function sendOtpEmail(address: string, code: string): Promise<void> {
    return sendEmail(address, `Your ${branding.name} verification code is ${code}`,
        `Your ${branding.name} verification code is ${code}. If you didn't request this code, you can ignore this email.`);
}

export async function sendAccountNotice(address: string, change: "email" | number, context: InvocationContext) {
    const subject = change === "email"
        ? `Your ${branding.name} email address was changed`
        : `${change} ${change === 1 ? "device was" : "devices were"} removed from your ${branding.name} account`;
    try {
        await sendEmail(address, subject, `${subject}. If you didn't request this, contact support by replying to this email.`);
    } catch (error: any) {
        // The account change is already committed. Never prompt a repeat mutation.
        context.error("Account notification failed", errorDetails(error));
    }
}

export async function sendEmail(address: string, subject: string, message: string): Promise<void> {
    const abortSignal = AbortSignal.timeout(25_000);
    const poller = await client.beginSend({
        senderAddress: branding.email,
        replyTo: [{ address: branding.email, displayName: `${branding.name} Bot` }],
        recipients: { to: [{ address }] },
        content: { subject, plainText: `${message}\n\nThanks,\n🤖 ${branding.name} Bot` },
        disableUserEngagementTracking: true
    }, { abortSignal, updateIntervalInMs: 1000 });
    const result = await poller.pollUntilDone({ abortSignal });
    if (result.status !== "Succeeded") throw new Error("Azure did not accept the email");
}
