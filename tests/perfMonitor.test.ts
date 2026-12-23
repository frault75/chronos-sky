import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerfMonitor } from '../src/perfMonitor.ts';

/** Run for `seconds`; `fpsOf` maps the current quality to a frame rate. Returns the number of changes. */
function run(m: PerfMonitor, seconds: number, fpsOf: (quality: number) => number): number {
  let changes = 0;
  for (let t = 0; t < seconds * 1000;) {
    const dt = 1000 / fpsOf(m.quality);
    t += dt;
    if (m.frame(dt)) changes++;
  }
  return changes;
}

test('a fast device stays at full quality', () => {
  const m = new PerfMonitor();
  assert.equal(run(m, 30, () => 60), 0);
  assert.equal(m.starFraction, 1);
  assert.equal(m.resolutionScale, 1);
});

test('a slow device settles at a quality that reaches 52 fps', () => {
  const m = new PerfMonitor();
  const fps = (q: number): number => Math.min(60, 75 - 40 * q);
  run(m, 60, fps);
  assert.ok(fps(m.quality) >= 52, `quality ${m.quality}`);
  assert.ok(m.quality > 0);
});

test('a borderline device does not keep oscillating', () => {
  const m = new PerfMonitor();
  const fps = (q: number): number => (q > 0.75 ? 45 : 60);
  run(m, 300, fps);
  const late = run(m, 60, fps);
  assert.ok(late <= 4, `${late} changes in one late minute`);
});

test('an external 30 fps cap restores full quality', () => {
  const m = new PerfMonitor();
  run(m, 30, () => 30);
  assert.equal(m.quality, 1);
  assert.equal(run(m, 30, () => 30), 0, 'and it stays there');
});

test('quality recovers after a temporary slowdown', () => {
  const m = new PerfMonitor();
  run(m, 4, (q) => 48 - 10 * q);
  assert.ok(m.quality < 1);
  run(m, 120, () => 60);
  assert.equal(m.quality, 1);
});

test('limits match the specification', () => {
  const m = new PerfMonitor();
  m.quality = 0;
  assert.equal(m.resolutionScale, 0.75);
  assert.equal(m.starFraction, 0.25);
});

test('a hidden tab does not count as a slow frame', () => {
  const m = new PerfMonitor();
  run(m, 5, () => 60);
  assert.equal(m.frame(60_000), false);
  assert.equal(run(m, 5, () => 60), 0);
});
