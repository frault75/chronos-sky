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

const SPECTRUM = /* glsl */ `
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
`;

export const STAR_VERT = /* glsl */ `${MOTION}
uniform float uPixelRatio;
uniform float uExposure;   // [mag], shifts the faintest visible magnitude
uniform int uClassMask;    // bit 0 = O ... bit 6 = M
out mediump vec3 vColor;
out mediump float vIntensity;
out mediump float vSharp;

${SPECTRUM}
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
  gl_PointSize = clamp(size, 1., 64. * uPixelRatio);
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
  float core = exp(-90. * r * r);
  // Four soft diffraction spikes, as in telescope pictures; only bright stars reach them.
  vec2 s = abs(q);
  float spike = (exp(-s.x * 5.) * exp(-s.y * s.y * 900.) + exp(-s.y * 5.) * exp(-s.x * s.x * 900.))
    * max(1. - r, 0.) * smoothstep(1., 2.6, vIntensity) * .55;
  float halo = max(exp(-6. * r) - .0025, 0.) * .5;
  float alpha = mix(exp(-2.5 * r * r), core + halo + spike, vSharp) * vIntensity;
  if (alpha < 0.01) discard;  // tile-based GPUs skip blending for most of the halo quad
  vec3 color = mix(vColor, vec3(1.), core * vSharp * .8);
  outColor = vec4(color * alpha, 1.);
}`;

/**
 * Motion trails, one instanced line per star from where it is to where it was. They show both
 * the passage of time and, during flights, the camera's own travel.
 */
export const TRAIL_VERT = /* glsl */ `${MOTION}
uniform float uExposure;
uniform int uClassMask;
uniform float uTrail;      // [Myr] of motion to show
uniform vec3 uEyeTravel;   // [pc] camera motion to show
uniform vec2 uViewport;    // [px]
uniform float uPixelRatio;
out mediump vec3 vColor;
${SPECTRUM}
void main() {
  gl_Position = vec4(2., 2., 2., 1.);
  vColor = vec3(0.);
  if ((uClassMask & (1 << spectralClass(aVelTemp.w))) == 0) return;
  vec3 p = relativePosition();
  float d = length(p);
  if (d < 4e-4) return;
  float m = aPosMag.w + 5. * log2(d * .1) * .30103 - uExposure;
  float intensity = min(exp2(-.5 * (m - 3.6)), 2.);
  if (intensity < .3) return;  // trails of faint stars would add up to visual noise
  vec4 head = uViewProj * vec4(p, 1.);
  vec4 tail = uViewProj * vec4(p - aVelTemp.xyz * uTrail + uEyeTravel, 1.);
  if (head.w <= 0. || tail.w <= 0.) return;
  float px = length((head.xy / head.w - tail.xy / tail.w) * uViewport * .5) / uPixelRatio;
  if (px < 1.5) return;
  gl_Position = gl_VertexID == 0 ? head : tail;
  float fade = smoothstep(1.5, 10., px) * smoothstep(.3, .8, intensity) / (1. + px * .006);
  vColor = gl_VertexID == 0 ? blackbody(aVelTemp.w) * intensity * fade * .8 : vec3(0.);
}`;

export const TRAIL_FRAG = /* glsl */ `#version 300 es
precision mediump float;
in vec3 vColor;
out vec4 outColor;
void main() {
  outColor = vec4(vColor, 1.);
}`;

/** Constellation lines: one glowing quad per edge, with both end stars as instance attributes. */
export const LINE_VERT = /* glsl */ `${MOTION}
layout(location = 2) in vec4 aPosMagB;
layout(location = 3) in vec4 aVelTempB;
uniform vec2 uViewport;
uniform float uWidth;      // half width including the glow [px]
out mediump float vAcross;
out mediump float vStress;

float angle(vec3 a, vec3 b) {
  return atan(length(cross(a, b)), dot(a, b));
}

void main() {
  vec4 a = uViewProj * vec4(relativePosition(), 1.);
  vec4 b = uViewProj * vec4((aPosMagB.xyz - uEye) + aVelTempB.xyz * uTime, 1.);
  // Clip against the camera plane by hand, because the quad is built after the division.
  float near = 1e-3 * max(abs(a.w), abs(b.w));
  gl_Position = vec4(2., 2., 2., 1.);
  vAcross = 0.;
  // How far the edge has drifted from its present-day length, as seen from the Sun.
  float now = angle(aPosMag.xyz + aVelTemp.xyz * uTime, aPosMagB.xyz + aVelTempB.xyz * uTime);
  vStress = clamp(abs(now - angle(aPosMag.xyz, aPosMagB.xyz)) * 2.6, 0., 1.);
  if (a.w < near && b.w < near) return;
  vec4 d = b - a;
  if (a.w < near) a += d * ((near - a.w) / d.w);
  else if (b.w < near) b -= d * ((b.w - near) / d.w);
  vec2 along = (b.xy / b.w - a.xy / a.w) * uViewport;
  float len = length(along);
  if (len < 1e-3) return;
  vec2 side = vec2(-along.y, along.x) / len;
  vec4 p = gl_VertexID < 2 ? a : b;
  vAcross = (gl_VertexID & 1) == 0 ? -1. : 1.;
  p.xy += side * vAcross * uWidth * 2. / uViewport * p.w;
  // w = 1 keeps the glow profile even along lines that recede into the distance.
  gl_Position = vec4(p.xy / p.w, 0., 1.);
}`;

export const LINE_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform vec4 uColor;
uniform float uHeat;  // 1: colour by deformation, 0: plain
in float vAcross;
in float vStress;
out vec4 outColor;
void main() {
  float r = abs(vAcross);
  float glow = exp(-r * r * 90.) + .16 * exp(-r * 5.) * (1. - r);
  // Blue while intact, through amber to red as it tears.
  vec3 hot = vStress < .5 ? mix(uColor.rgb, vec3(1., .62, .22), vStress * 2.)
                          : mix(vec3(1., .62, .22), vec3(1., .20, .12), vStress * 2. - 1.);
  outColor = vec4(mix(uColor.rgb, hot, uHeat) * glow * uColor.a * (1. - .35 * vStress * uHeat), 1.);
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

/**
 * Bakes the Milky Way once into a panorama in Galactic coordinates; a frame then costs a single
 * texture fetch. This is a procedural model (disc, bulge, dust), not catalogue data.
 */
export const GALAXY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

float hash(vec3 p) {
  p = fract(p * .1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float v = 0., a = .5;
  for (int i = 0; i < 6; i++) {
    v += a * noise(p);
    p = p.yzx * 2.03 + 7.1;
    a *= .52;
  }
  return v;
}

void main() {
  float l = (vUv.x - .5) * 6.2831853, b = (vUv.y - .5) * 3.14159265;
  vec3 g = vec3(cos(b) * cos(l), cos(b) * sin(l), sin(b));
  float centre = .5 + .5 * g.x;
  float warp = fbm(g * 3.) - .5;
  float z = b + warp * .10;
  float clouds = fbm(g * 6. + warp * 2.);
  float disc = exp(-abs(z) * mix(8.5, 5.5, centre)) * mix(.85, 1., centre * centre);
  disc *= .35 + 1.5 * clouds * clouds * 1.6;
  float bulge = exp(-(l * l * 3.2 + z * z * 14.));
  // Dust: ragged dark lanes along the plane, strongest towards the centre.
  float lanes = fbm(vec3(g.xy * 7., g.z * 16.) + 11.);
  float dust = smoothstep(.40, .66, lanes) * exp(-z * z * mix(160., 60., centre)) * mix(.55, .95, centre);
  vec3 c = mix(vec3(.10, .125, .20), vec3(.23, .185, .16), smoothstep(.35, 1., centre)) * disc;
  c += vec3(.42, .29, .17) * bulge * (.55 + .8 * clouds);
  c *= mix(vec3(1.), vec3(.20, .12, .08), dust);
  // Scattered pink star-forming regions close to the plane.
  float hii = smoothstep(.62, .90, fbm(g * 22. + 3.)) * exp(-z * z * 190.);
  c += vec3(.20, .06, .10) * hii * mix(.6, 1., centre);
  outColor = vec4(sqrt(clamp(c, 0., 1.)), 1.);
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
uniform sampler2D uWide;
uniform sampler2D uSky;
uniform float uGlow;
in highp vec2 vUv;
in highp vec3 vRay;
out vec4 outColor;

vec3 milkyWay(highp vec3 g) {
  highp vec2 uv = vec2(atan(g.y, g.x) * .15915494, asin(clamp(g.z, -1., 1.)) * .31830989) + .5;
  vec3 c = texture(uSky, uv).rgb;
  return c * c;  // stored as a square root, which avoids banding
}

void main() {
  vec3 c = texture(uTex, vUv).rgb + texture(uBloom, vUv).rgb * 1.1 + texture(uWide, vUv).rgb * .9;
  c = 1. - exp(-1.5 * c);
  // Barely blue night sky, dithered because 8 bits would show banding.
  highp vec2 g = gl_FragCoord.xy;
  float noise = fract(52.9829189 * fract(dot(g, vec2(.06711056, .00583715)))) - .5;
  c += (vec3(.012, .016, .032) + milkyWay(normalize(vRay)) * uGlow) * (1. - c) + noise / 255.;
  outColor = vec4(c, 1.);
}`;
