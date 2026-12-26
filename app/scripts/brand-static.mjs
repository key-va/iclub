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

// Set the palette before the SPA mounts. Club-specific colours can override these defaults.
const palette = {
    '--brand-background': process.env.VITE_BACKGROUND || '#00BFFF',
    '--brand-foreground': process.env.VITE_FOREGROUND || '#FF1493',
    '--brand-background-text': process.env.VITE_BACKGROUND_TEXT || '#FFFFFF',
    '--brand-foreground-text': process.env.VITE_FOREGROUND_TEXT || '#FFFFFF'
};
const variables = Object.entries(palette).map(([key, value]) => {
    if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Invalid colour for ${key}`);
    return `${key}: ${value};`;
}).join(' ');
const index = 'build/index.html';
const html = readFileSync(index, 'utf8');
if (!html.includes('</head>')) throw new Error('Missing HTML head');
const style = `<style>:root { ${variables} }</style>`;
writeFileSync(index, html.replace('</head>', style + '</head>'));
