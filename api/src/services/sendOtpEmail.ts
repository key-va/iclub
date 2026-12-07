import { EmailClient } from "@azure/communication-email";
import { DefaultAzureCredential } from "@azure/identity";
import { otpCode } from "./otpChallenge";

const client = new EmailClient(
    "https://gencxcs.australia.communication.azure.com",
    new DefaultAzureCredential()
);

export async function sendOtpEmail(address: string): Promise<void> {
    const abortSignal = AbortSignal.timeout(25_000);
    const poller = await client.beginSend({
        senderAddress: "bot@intra.club",
        replyTo: [{ address: "bot@intra.club", displayName: "Intra Club Bot" }],
        recipients: { to: [{ address }] },
        content: {
            subject: "Your Intra Club verification code",
            plainText: `Your Intra Club verification code is ${otpCode}. It expires in 5 minutes. If you didn't request this code, you can ignore this email.`
        },
        disableUserEngagementTracking: true
    }, { abortSignal, updateIntervalInMs: 1000 });
    const result = await poller.pollUntilDone({ abortSignal });
    if (result.status !== "Succeeded") throw new Error("Azure did not accept the OTP email");
}
