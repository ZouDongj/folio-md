'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Ajv2020 = require('ajv/dist/2020').default;
const { validateThemeManifest } = require('../electron/themeStore.cjs');

const root = path.join(__dirname, '..');
const schema = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'folio-theme.schema.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
const validate = ajv.compile(schema);
const minimal = {
  $schema: 'folio-theme/v1',
  name: 'Test paper',
  mode: 'light',
  colors: { bgCanvas: '#F3F6F0', textPrimary: '#243026', accent: '#3E7A52' }
};

function validBoth(value) {
  assert.ok(validate(value), ajv.errorsText(validate.errors));
  const result = validateThemeManifest(value);
  assert.ok(result.ok, result.error);
}

test('minimal theme and all bundled theme manifests match the schema and runtime', () => {
  validBoth(minimal);
  const starters = path.join(root, 'electron', 'starter-themes');
  const names = fs.readdirSync(starters, { withFileTypes: true }).filter(e => e.isDirectory());
  assert.ok(names.length >= 4);
  for (const entry of names) {
    validBoth(JSON.parse(fs.readFileSync(path.join(starters, entry.name, 'theme.json'), 'utf8')));
  }
});

test('documented manifest examples match the schema and runtime', () => {
  const spec = fs.readFileSync(path.join(root, 'docs', 'THEME-SPEC.md'), 'utf8');
  const examples = [...spec.matchAll(/```json\s*([\s\S]*?)```/g)]
    .map(match => JSON.parse(match[1])).filter(value => value.$schema === 'folio-theme/v1');
  assert.ok(examples.length >= 3, 'expected documented theme examples');
  for (const example of examples) validBoth(example);
});

test('color formats, boundary values and portable asset paths', () => {
  for (const color of ['#123', '#1234', '#aBcDeF', '#11223344', 'RGB(12, 34, 56)', 'rgba(12,34,56,0.4)', 'hsl(120, 30%, 40%)']) {
    validBoth({ ...minimal, colors: { ...minimal.colors, accent: color } });
  }
  for (const background of [
    { type: 'aurora', opacity: 1, veilOpacity: 0.2, speed: 2, colors: ['#fff', '#1234'] },
    { type: 'image', asset: 'assets/background.JPG' },
    { type: 'video', asset: 'assets/loop.webm' },
    { type: 'leaves', asset: 'assets/backdrop.webp', position: 'top-right' },
    { type: 'image', asset: 'data:image/png;base64,AA==' }
  ]) validBoth({ ...minimal, background });
});

test('reject invalid required fields, injection and unsafe asset paths', () => {
  for (const invalid of [
    { ...minimal, name: '' },
    { ...minimal, mode: 'sepia' },
    { ...minimal, colors: { bgCanvas: '#fff', textPrimary: '#222' } },
    { ...minimal, colors: { ...minimal.colors, accent: 'red; background: url(evil)' } },
    { ...minimal, background: { type: 'image' } },
    { ...minimal, background: { type: 'image', asset: '../secret.png' } },
    { ...minimal, background: { type: 'image', asset: 'assets/../secret.png' } },
    { ...minimal, background: { type: 'image', asset: '/secret.png' } },
    { ...minimal, background: { type: 'image', asset: 'C:/secret.png' } },
    { ...minimal, background: { type: 'image', asset: 'https://example.com/a.png' } },
    { ...minimal, background: { type: 'video', asset: 'assets/still.png' } },
    { ...minimal, background: { type: 'image', asset: 'assets/loop.mp4' } }
  ]) assert.equal(validate(invalid), false, JSON.stringify(invalid));
});

test('authoring schema catches typos and values the legacy runtime may normalize', () => {
  for (const invalid of [
    { ...minimal, $schema: 'folio-theme/v2' },
    { ...minimal, colors: { ...minimal.colors, textPrimay: '#fff' } },
    { ...minimal, background: { type: 'rain', opacity: 1.1 } },
    { ...minimal, background: { type: 'rain', veilOpacity: 0.1 } },
    { ...minimal, background: { type: 'rain', colors: ['#fff', '#fff', '#fff', '#fff', '#fff'] } }
  ]) assert.equal(validate(invalid), false, JSON.stringify(invalid));
});
