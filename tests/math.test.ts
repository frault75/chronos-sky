import assert from 'node:assert/strict';
import { test } from 'node:test';
import { angleDelta, myrToSlider, project, sliderToMyr, vec3, viewProjection } from '../src/math.ts';

const near = (a: number, b: number, eps = 1e-3): void => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('time slider round trip', () => {
  for (const t of [-65, -2, -0.01, 0, 0.5, 65]) near(sliderToMyr(myrToSlider(t)), t, 1e-9);
  near((1 + myrToSlider(2)) / 2, 0.749); // tick position in style.css
});

test('angles take the short way round', () => {
  near(angleDelta(3, -3), 2 * Math.PI - 6);
  near(angleDelta(0.1, 0.1 + 4 * Math.PI), 0);
});

test('projection: sky orientation as seen from Earth', () => {
  const m = new Float32Array(16), out = vec3();
  viewProjection(m, 0, 0, 0.5, 2, 1e-6, 0); // looking at RA 0h on the equator, north up
  project(out, m, 1, 0, 0, 800, 400);
  near(out[0]!, 400);
  near(out[1]!, 200);
  project(out, m, 1, 0.1, 0, 800, 400);
  assert.ok(out[0]! < 400, 'right ascension grows to the left');
  project(out, m, 1, 0, 0.1, 800, 400);
  assert.ok(out[1]! < 200, 'north is up');
  project(out, m, -1, 0, 0, 800, 400);
  assert.ok(out[2]! < 0, 'behind the camera');
});

test('projection: lift moves the centre up', () => {
  const m = new Float32Array(16), out = vec3();
  viewProjection(m, 1.2, -0.4, 0.5, 1, 1e-6, 0.2);
  const cp = Math.cos(-0.4);
  project(out, m, cp * Math.cos(1.2), cp * Math.sin(1.2), Math.sin(-0.4), 100, 100);
  near(out[0]!, 50);
  near(out[1]!, 40);
});
