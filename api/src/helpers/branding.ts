// Local defaults when running without Azure Function App settings.
export const branding = {
    name: process.env.APP_NAME || "Intra Club",
    email: process.env.APP_EMAIL || "bot@intra.club",
    foreground: process.env.APP_FOREGROUND || "#FF1493",
    background: process.env.APP_BACKGROUND || "#00BFFF"
};
