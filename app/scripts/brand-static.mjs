import { readFileSync, writeFileSync } from 'node:fs';

// Vite copies static assets verbatim. Apply the deployment defaults to the copies.
const { VITE_NAME, VITE_BACKGROUND } = process.env;
const path = 'build/manifest.webmanifest';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
if (VITE_NAME) {
    manifest.name = manifest.short_name = VITE_NAME;
    const worker = 'build/service.js';
    const source = readFileSync(worker, 'utf8');
    if (!source.startsWith('const appName = ')) throw new Error('Missing service worker name');
    writeFileSync(worker, source.replace(/^const appName = .*;/, () => `const appName = ${JSON.stringify(VITE_NAME)};`));
}
if (VITE_BACKGROUND) manifest.background_color = manifest.theme_color = VITE_BACKGROUND;
writeFileSync(path, JSON.stringify(manifest, null, 2));
