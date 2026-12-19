const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

test('only functions orchestrate services and only services import emitEvent', () => {
    const root = path.resolve(__dirname, '../src');
    const allowed = {
        functions: ['functions', 'helpers', 'services', 'stores'],
        services: ['helpers', 'stores'],
        helpers: ['helpers', 'stores'],
        stores: ['stores'],
        'index.ts': ['functions', 'helpers', 'stores']
    };
    for (const file of fs.readdirSync(root, {recursive: true}).filter(f => f.endsWith('.ts'))) {
        const layer = file.split(path.sep)[0];
        const full = path.join(root, file);
        const { importedFiles } = ts.preProcessFile(fs.readFileSync(full, 'utf8'), true, true);
        let emits = false;
        for (const {fileName} of importedFiles) {
            if (!fileName.startsWith('.')) continue;
            const target = path.relative(root, path.resolve(path.dirname(full), fileName));
            const dependency = target.split(path.sep)[0];
            assert.ok(allowed[layer]?.includes(dependency), file + ' imports ' + target);
            if (path.parse(target).name === 'emitEvent') {
                assert.equal(layer, 'services', file);
                emits = true;
            }
        }
        if (layer === 'services') assert.ok(emits, file + ' must emit a business outcome');
    }
});
