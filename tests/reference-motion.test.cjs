const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('../reference-motion.js');

test('a patch that fell from above is matched independently of a fixed anchor', () => {
  const w = 80,
    h = 54,
    prior = new Uint8Array(w * h),
    last = new Uint8Array(w * h);
  for (let y = 0; y < 9; y++)
    for (let x = 0; x < 10; x++) {
      const v = (17 * x + 77 * y + 9 * x * y) % 250;
      last[(32 + y) * w + 38 + x] = prior[(11 + y) * w + 40 + x] = v;
    }
  const rect = [38 / w, 32 / h, 10 / w, 9 / h];
  const m = CutReferenceMotion.matchPatch(last, prior, w, h, rect);
  assert.equal(m.dx, 2);
  assert.equal(m.dy, -21);
  assert.ok(m.confidence > 0.99);
  assert.equal(CutReferenceMotion.matchPatch(last, new Uint8Array(w * h), w, h, rect), null);
});

test('coarse analysis identifies a moving detail even when most of the frame brightens', () => {
  const a = new Uint8ClampedArray(24 * 16 * 4),
    b = new Uint8ClampedArray(a.length).fill(18);
  for (let y = 8; y < 12; y++)
    for (let x = 18; x < 24; x++) for (let k = 0; k < 3; k++) b[(24 * y + x) * 4 + k] = 180;
  const hit = CutReferenceMotion.localChange(a, b, 24, 16);
  assert.ok(hit.score >= 150);
  assert.ok(hit.region[0] >= 0.5 && hit.region[1] >= 0.125);
  assert.equal(CutReferenceMotion.localChange(a, a, 24, 16).score, 0);
});
