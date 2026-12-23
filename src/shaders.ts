/** GLSL ES 3.00 sources. */

/** Shared by stars and lines, so both always use the same time-evolved positions. */
const MOTION = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 aPosMag;   // xyz [pc], absolute magnitude
layout(location = 1) in vec4 aVelTemp;  // xyz [pc/Myr], temperature [K]
uniform mat4 uViewProj;  // for eye-relative coordinates
uniform vec3 uEye;       // [pc]
uniform float uTime;     // [Myr]

// P(t) = P0 + V t, relative to the eye.
vec3 relativePosition() {
  return (aPosMag.xyz - uEye) + aVelTemp.xyz * uTime;
}
`;

export const STAR_VERT = /* glsl */ `${MOTION}
uniform float uPixelRatio;
uniform float uExposure;   // [mag], shifts the faintest visible magnitude
uniform int uClassMask;    // bit 0 = O ... bit 6 = M
out mediump vec3 vColor;
out mediump float vIntensity;
out mediump float vSharp;

// Class limits match CLASS_RANGE in scripts/prepare_data.py.
int spectralClass(float t) {
  return t >= 29995. ? 0 : t >= 9995. ? 1 : t >= 7295. ? 2 : t >= 5945. ? 3
       : t >= 5245. ? 4 : t >= 3845. ? 5 : 6;
}

// Blackbody colour approximation (Tanner Helland's fit). It is constant over a star, so it
// runs once per vertex rather than once per fragment.
vec3 blackbody(float kelvin) {
  float t = clamp(kelvin, 1500., 40000.) / 100.;
  vec3 c = t <= 66.
    ? vec3(1., .39008 * log(t) - .63184, t <= 19. ? 0. : .54321 * log(t - 10.) - 1.19625)
    : vec3(1.29294 * pow(t - 60., -.13320), 1.12989 * pow(t - 60., -.07551), 1.);
  c = clamp(c, 0., 1.);
  // The true tints are pastel: exaggerate them a little so that they survive on a screen.
  return max(mix(vec3(dot(c, vec3(.3, .5, .2))), c, 1.7), 0.);
}

void main() {
  gl_Position = vec4(2., 2., 2., 1.);  // outside the clip volume: culled
  gl_PointSize = 1.;
  vColor = vec3(0.);
  vIntensity = 0.;
  vSharp = 0.;
  if ((uClassMask & (1 << spectralClass(aVelTemp.w))) == 0) return;

  vec3 p = relativePosition();
  float d = length(p);
  // The planetarium view stands next to the Sun, which must not blind it.
  float nearFade = smoothstep(6e-5, 4e-4, d);
  if (nearFade <= 0.) return;

  // Apparent magnitude from absolute magnitude and distance.
  float m = aPosMag.w + 5. * log2(d * .1) * .30103 - uExposure;
  float intensity = min(exp2(-.75 * (m - 3.4)), 3.) * nearFade;
  if (intensity < .03) return;

  gl_Position = uViewProj * vec4(p, 1.);
  float size = 40. * exp2(-.52 * m) * uPixelRatio;
  gl_PointSize = clamp(size, 1., 64.);
  // Below a few pixels the halo is undersampled and would twinkle: use a soft dot instead.
  vSharp = smoothstep(3., 9., gl_PointSize);
  vIntensity = intensity;
  vColor = blackbody(aVelTemp.w);
}`;

export const STAR_FRAG = /* glsl */ `#version 300 es
precision mediump float;
in vec3 vColor;
in float vIntensity;
in float vSharp;
out vec4 outColor;

void main() {
  vec2 q = gl_PointCoord * 2. - 1.;
  float r = length(q);
  // Tight core plus a soft exponential halo that reaches zero at the edge of the sprite.
  float core = exp(-70. * r * r);
  float halo = max(exp(-6. * r) - .0025, 0.) * .5;
  float alpha = mix(exp(-2.5 * r * r), core + halo, vSharp) * vIntensity;
  if (alpha < 0.01) discard;  // tile-based GPUs skip blending for most of the halo quad
  vec3 color = mix(vColor, vec3(1.), core * vSharp * .8);
  outColor = vec4(color * alpha, 1.);
}`;

export const LINE_VERT = /* glsl */ `${MOTION}
void main() {
  gl_Position = uViewProj * vec4(relativePosition(), 1.);
}`;

export const LINE_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() {
  outColor = vec4(uColor.rgb * uColor.a, 1.);
}`;

/** Full-screen triangle, no vertex buffer needed. */
export const QUAD_VERT = /* glsl */ `#version 300 es
out highp vec2 vUv;
void main() {
  vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(vUv * 2. - 1., 0., 1.);
}`;

/** Same triangle, plus the view ray in Galactic coordinates for the Milky Way glow. */
export const SKY_VERT = /* glsl */ `#version 300 es
uniform highp vec4 uView;   // yaw, pitch, tan(fov / 2), aspect
uniform highp float uLift;
out highp vec2 vUv;
out highp vec3 vRay;
// J2000 equatorial to Galactic (x: Galactic centre, z: north Galactic pole).
const highp mat3 GALACTIC = mat3(
  -.0548755604, .4941094279, -.8676661490,
  -.8734370902, -.4448296300, -.1980763734,
  -.4838350155, .7469822445, .4559837762);
void main() {
  vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  highp vec2 ndc = vUv * 2. - 1.;
  gl_Position = vec4(ndc, 0., 1.);
  highp float sy = sin(uView.x), cy = cos(uView.x), sp = sin(uView.y), cp = cos(uView.y);
  vRay = GALACTIC * (vec3(cp * cy, cp * sy, sp)
    + vec3(sy, -cy, 0.) * ndc.x * uView.z * uView.w
    + vec3(-sp * cy, -sp * sy, cp) * (ndc.y - uLift) * uView.z);
}`;

/** Half-resolution downsample with a soft threshold. */
export const BRIGHT_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
in highp vec2 vUv;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  float peak = max(c.r, max(c.g, c.b));
  outColor = vec4(c * smoothstep(.25, 1., peak), 1.);
}`;

/** 17-tap Gaussian in 9 fetches, using bilinear filtering between texels. */
export const BLUR_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform highp vec2 uStep;
in highp vec2 vUv;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb * .10315;
  c += (texture(uTex, vUv + uStep * 1.4766).rgb + texture(uTex, vUv - uStep * 1.4766).rgb) * .19101;
  c += (texture(uTex, vUv + uStep * 3.4455).rgb + texture(uTex, vUv - uStep * 3.4455).rgb) * .14043;
  c += (texture(uTex, vUv + uStep * 5.4149).rgb + texture(uTex, vUv - uStep * 5.4149).rgb) * .08072;
  c += (texture(uTex, vUv + uStep * 7.3849).rgb + texture(uTex, vUv - uStep * 7.3849).rgb) * .03627;
  outColor = vec4(c, 1.);
}`;

export const COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform sampler2D uBloom;
uniform float uGlow;
in highp vec2 vUv;
in highp vec3 vRay;
out vec4 outColor;

// Unresolved light of the Galactic disc. This is a smooth analytic model, not catalogue data.
vec3 milkyWay(highp vec3 g) {
  highp float wobble = sin(g.x * 7. + g.y * 4.) * .5 + sin(g.y * 13. - g.x * 9.) * .3;
  float z = abs(g.z);
  float centre = .5 + .5 * g.x;
  float disc = exp(-z * mix(9., 5., centre)) * mix(.35, 1., centre * centre) * (1. + .22 * wobble);
  float bulge = exp(-(1. - g.x) * 16.) * exp(-z * 6.);
  highp float lane = (g.z + .018 * wobble) * mix(30., 16., centre);
  float dust = 1. - .6 * centre * exp(-lane * lane);
  return (vec3(.095, .108, .150) * disc + vec3(.18, .130, .08) * bulge) * dust;
}

void main() {
  vec3 c = texture(uTex, vUv).rgb + texture(uBloom, vUv).rgb * 1.1;
  c = 1. - exp(-1.5 * c);
  // Barely blue night sky, dithered because 8 bits would show banding.
  highp vec2 g = gl_FragCoord.xy;
  float noise = fract(52.9829189 * fract(dot(g, vec2(.06711056, .00583715)))) - .5;
  c += (vec3(.012, .016, .032) + milkyWay(normalize(vRay)) * uGlow) * (1. - c) + noise / 255.;
  outColor = vec4(c, 1.);
}`;
