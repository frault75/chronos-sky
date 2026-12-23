/** Allocation-free helpers. Every function that returns a vector or matrix writes into `out`. */

export type Vec3 = Float64Array;

/** Scratch buffers are double precision: the scene spans from 1e-5 pc to more than 1e4 pc. */
export const vec3 = (x = 0, y = 0, z = 0): Vec3 => Float64Array.of(x, y, z);

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(lo: number, hi: number, x: number): number {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Zero velocity and acceleration at both ends. */
export function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** Signed shortest rotation from angle `a` to angle `b`. */
export function angleDelta(a: number, b: number): number {
  const d = (b - a) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

/** P(t) = P0 + V t, the same formula as in the vertex shaders. */
export function positionAt(out: Vec3, p: ArrayLike<number>, v: ArrayLike<number>, t: number): void {
  out[0] = p[0]! + v[0]! * t;
  out[1] = p[1]! + v[1]! * t;
  out[2] = p[2]! + v[2]! * t;
}

/**
 * View-projection matrix (column-major) for coordinates relative to the eye.
 *
 * Leaving the eye translation out keeps float32 precision near the camera. There is no far
 * plane, and nothing uses the depth buffer. `yaw` and `pitch` are the right ascension and
 * declination of the view direction; +Z (celestial north) is up. `shift` raises the centre of the
 * picture by that fraction of half the screen height.
 */
export function viewProjection(
  out: Float32Array, yaw: number, pitch: number, tanHalfFov: number, aspect: number, near: number, shift: number,
): void {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  const kx = 1 / (tanHalfFov * aspect), ky = 1 / tanHalfFov;
  // right = (sy, -cy, 0), up = (-sp cy, -sp sy, cp), forward = (cp cy, cp sy, sp)
  out[0] = kx * sy;  out[1] = -ky * sp * cy; out[2] = cp * cy;  out[3] = cp * cy;
  out[4] = -kx * cy; out[5] = -ky * sp * sy; out[6] = cp * sy;  out[7] = cp * sy;
  out[8] = 0;        out[9] = ky * cp;       out[10] = sp;      out[11] = sp;
  out[12] = 0;       out[13] = 0;            out[14] = -2 * near; out[15] = 0;
  out[1] += shift * out[3]!;
  out[5] += shift * out[7]!;
  out[9] += shift * out[11]!;
}

/**
 * Projects an eye-relative point to CSS pixels: out = [x, y, w]. Only valid when w > 0;
 * points with w <= 0 are behind the camera.
 */
export function project(
  out: Vec3, m: Float32Array, x: number, y: number, z: number, width: number, height: number,
): void {
  const w = m[3]! * x + m[7]! * y + m[11]! * z;
  out[2] = w;
  if (w <= 0) return;
  out[0] = (0.5 + (0.5 * (m[0]! * x + m[4]! * y + m[8]! * z)) / w) * width;
  out[1] = (0.5 - (0.5 * (m[1]! * x + m[5]! * y + m[9]! * z)) / w) * height;
}

export const MAX_MYR = 65;

/**
 * Fifth-power time slider, s in [-1, 1] to Myr. Half of the track covers +-2 Myr and more than
 * a quarter covers +-100,000 years, the human scale on which the first constellations change.
 */
export const sliderToMyr = (s: number): number => (Math.abs(s) < 0.03 ? 0 : MAX_MYR * s ** 5);
export const myrToSlider = (t: number): number => Math.sign(t) * (Math.abs(t) / MAX_MYR) ** 0.2;

/** Vector length. V8 does not inline Math.hypot and boxes its arguments, which adds up per frame. */
export const length3 = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);
