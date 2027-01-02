import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const web = join(import.meta.dirname, '..', 'web');
const source = readFileSync(join(web, 'logos.tsx'), 'utf8');

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

test("opencode's ring is its light form, seen on a dark theme and inked on a light one", () => {
  const file = /\bopencode: '([^']+)'/.exec(source)![1]!;
  const ring = [...readFileSync(join(web, 'public', file), 'utf8').matchAll(/<path d="[^"]*ZM[^"]*" fill="(#[0-9A-Fa-f]{6})"/g)][0]![1]!;
  const contrast = (luminance(ring) + 0.05) / (luminance('#191a25') + 0.05);
  assert.ok(contrast >= 3, `${ring} on ah dark is ${contrast.toFixed(2)}`);
  assert.match(source, /const WHITE = new Set\(\[[^\]]*'opencode'/);
});
