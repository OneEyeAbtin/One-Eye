/**
 * True Real-Time WebGL2 GLSL Volumetric 3D Reactor + Sobel Edge-Detected ASCII Shader.
 *
 * - Pass 1 (SCENE_FRAG -> sceneTex): Volumetric 3D FBM plasma core + 7 analytical 3D
 *   counter-rotating rings (Tokamak coils, 8 hydraulic clamps, R3 VRAM/DDR5 arc + DXGI cliff,
 *   R2 256-MoE router + crackling arcs, 3 tilted 3D gyroscopic orbital rings with beacons),
 *   3D warp particles, expanding shockwaves, mouse parallax, ignition flash & recoil.
 * - Pass 2 (BLOOM_FRAG -> half-res bloomTex): Fast HDR threshold radial glow bloom.
 * - Pass 3A (COMPOSITE_FRAG -> screen): ACES filmic tone-mapped Holographic 3D output.
 * - Pass 3B (ASCII_FRAG -> screen): Ultra-dense (~156x58) real-time GLSL Sobel edge-detected
 *   ASCII post-processor selecting directional | - / \ glyphs on ring edges and a 16-char
 *   luminance ramp across volumetric plasma & bloom, colored by live HDR shader output.
 *
 * Total GPU footprint: ~10–14 MiB VRAM (DPR <= 1.25). Zero ctx.shadowBlur.
 */

export interface WebGLReactorUniforms {
  time: number;
  angle: number;
  gyroAngle: number;
  gen: number;          // 0..1 live generation overdrive intensity
  clamp: number;        // 0 = clenched, 1 = retracted
  coilProgress: number; // 0..12 sequential coil charge during ignite (12 = all charged)
  coilLevel: number;    // 0..1 steady coil glow
  vram: number;         // 0..1
  ram: number;          // 0..1
  dxgi: number;         // 0..1 cliff ratio
  hit: number;          // 0..1 expert hit ratio
  mtp: number;          // 0..1 mtp accept ratio
  flash: number;        // 0..1 plasma flash
  vortex: number;       // 0..1 inward pull during ignite charge
  cooldown: number;     // 0..1 amber venting tint
  fault: number;        // 0 or 1
  mouseX: number;       // -1..1
  mouseY: number;       // -1..1
  shock1: number;       // 0..1 expansion phase
  shock2: number;       // 0..1 expansion phase
  shock3: number;       // 0..1 expansion phase
  lightMode: number;    // 0 dark, 1 Paper Daylight
  busCol: [number, number, number];
  routerCol: [number, number, number];
  plasmaCol: [number, number, number];
  voidCol: [number, number, number];
  styleMode: number;    // 0 = Toroidal Field (Instagram reel style), 1 = Tokamak 3D
  asciiMode: boolean;
}

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const SCENE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uAngle;
uniform float uGyro;
uniform float uGen;
uniform float uClamp;
uniform float uCoilProg;
uniform float uCoilLevel;
uniform float uVram;
uniform float uRam;
uniform float uDxgi;
uniform float uHit;
uniform float uMtp;
uniform float uFlash;
uniform float uVortex;
uniform float uCooldown;
uniform float uFault;
uniform vec2 uMouse;
uniform vec3 uShocks;
uniform float uLight;
uniform vec3 uBusCol;
uniform vec3 uRouterCol;
uniform vec3 uPlasmaCol;
uniform vec3 uVoidCol;
uniform float uStyle;

#define PI 3.14159265359
#define TAU 6.28318530718

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.08 + vec3(1.7, 9.2, 4.1);
    a *= 0.5;
  }
  return v;
}

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

// Analytical ray-plane intersection returning local 2D disk coords + hit depth
bool intersectRingPlane(vec3 ro, vec3 rd, vec3 n, out vec2 uvPlane, out float tHit) {
  float denom = dot(rd, n);
  if (abs(denom) < 0.002) {
    uvPlane = vec2(0.0);
    tHit = 1e6;
    return false;
  }
  tHit = -dot(ro, n) / denom;
  if (tHit <= 0.0) {
    uvPlane = vec2(0.0);
    tHit = 1e6;
    return false;
  }
  vec3 hitP = ro + rd * tHit;
  vec3 up = abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 uAxis = normalize(cross(up, n));
  vec3 vAxis = cross(n, uAxis);
  uvPlane = vec2(dot(hitP, uAxis), dot(hitP, vAxis));
  return true;
}

// Crisp glowing ring band in analytical plane space
vec3 evalGyroRing(vec3 ro, vec3 rd, vec3 normal, float radius, float thickness, float spin, vec3 col, float dashed, float beaconSpeed) {
  vec2 p;
  float t;
  if (!intersectRingPlane(ro, rd, normal, p, t)) return vec3(0.0);
  float r = length(p);
  float d = abs(r - radius);
  float coreLine = exp(-pow(d / thickness, 2.0));
  float halo = exp(-d / (thickness * 5.2)) * 0.42;

  float a = atan(p.y, p.x) + spin;
  float segMask = 1.0;
  if (dashed > 0.5) {
    segMask = smoothstep(0.18, 0.35, sin(a * 16.0)) * 0.85 + 0.15;
  }
  float tickMask = smoothstep(0.92, 0.985, cos(a * 36.0)) * smoothstep(thickness * 4.5, thickness * 1.2, abs(r - radius)) * 0.7;

  // 2 orbiting bright beacon nodes with trailing plasma comet arc
  float b1 = exp(-pow(abs(mod(a + beaconSpeed, TAU) - PI) * 4.5, 2.0));
  float b2 = exp(-pow(abs(mod(a + beaconSpeed + PI, TAU) - PI) * 4.5, 2.0));
  float beacons = (b1 + b2) * exp(-pow(d / (thickness * 3.8), 2.0));
  float depthFade = clamp(1.28 - (t - 2.6) * 0.14, 0.42, 1.35);

  return col * (coreLine * segMask * 1.45 + halo * segMask + tickMask + beacons * 3.2) * depthFade;
}

// Volumetric procedural lightning arc inside the main reactor plane
float evalLightning(vec2 p, float rMin, float rMax, float seed, float freq) {
  float r = length(p);
  if (r < rMin || r > rMax) return 0.0;
  float a = atan(p.y, p.x);
  float n = fbm(vec3(a * freq, r * 4.2, seed));
  float dist = abs(sin(a * (3.0 + floor(mod(seed, 4.0))) + n * 4.6));
  float bolt = exp(-dist * 26.0) * smoothstep(rMin, rMin + 0.08, r) * smoothstep(rMax, rMax - 0.12, r);
  return bolt;
}

// Distance from 2D point p to segment ab (for razor-thin 3D constellation mesh)
float sdSegment2D(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

// Instagram-inspired Holographic Toroidal Field + Singularity Flare + 1px Graduated Orbital Dials + 3D MoE Constellation
vec3 renderToroidalField(
  vec2 uv,
  vec3 ro,
  vec3 rd,
  vec3 bus,
  vec3 router,
  vec3 plasma
) {
  vec3 col = vec3(0.0);
  // Warm champagne-gold & ember palette blended with active theme bus/router accents
  vec3 goldCore = mix(vec3(1.0, 0.96, 0.84), vec3(1.0), 0.35);
  vec3 goldRing = mix(vec3(0.92, 0.72, 0.36), bus, 0.42);
  vec3 fieldCol = mix(router, vec3(0.95, 0.56, 0.28), 0.35 + uGen * 0.25);
  if (uFault > 0.5) {
    goldRing = vec3(1.0, 0.22, 0.28);
    fieldCol = vec3(1.0, 0.14, 0.22);
  }

  // 1. Deep-field warm bokeh particle cloud along lower horizon (like Playlist Memory Graph)
  for (int i = 0; i < 24; i++) {
    float fi = float(i);
    float s1 = hash21(vec2(fi * 4.13, 1.77));
    float s2 = hash21(vec2(fi * 8.91, 5.23));
    float s3 = hash21(vec2(fi * 2.37, 9.41));
    float px = (s1 - 0.5) * 3.1 + sin(uTime * (0.15 + s2 * 0.2) + fi) * 0.12;
    float py = -0.38 - s2 * 0.72 + cos(uTime * 0.18 + fi * 1.3) * 0.05;
    float d = length(uv - vec2(px, py));
    float rad = mix(0.014, 0.048, s3);
    float bokeh = exp(-pow(d / rad, 2.0)) * (0.28 + 0.35 * (1.0 - s3));
    vec3 bCol = mix(vec3(0.82, 0.46, 0.16), goldRing, s1);
    col += bCol * bokeh * (0.55 + uGen * 0.45);
  }

  // 2. Sweeping 3D Toroidal Magnetic-Field Filaments pinching through the center (Inbox War Room / Singularity)
  vec2 tp;
  float tPlane;
  if (intersectRingPlane(ro, rd, normalize(vec3(0.08 * sin(uTime * 0.25), 0.32, 0.94)), tp, tPlane)) {
    float r = length(tp);
    float a = atan(tp.y, tp.x);
    float spin = uAngle * (0.35 + uGen * 1.9);

    // 14 delicate sweeping dipole/toroidal flux loops curving out & pinching back into the core
    float fluxAcc = 0.0;
    for (int f = 0; f < 14; f++) {
      float ff = float(f);
      float phi = (ff / 14.0) * TAU + spin * (mod(ff, 2.0) < 0.5 ? 0.45 : -0.35);
      float lobe = abs(sin(a - phi));
      float rTarget = (0.38 + 0.88 * pow(lobe, 0.72)) * (1.0 + uGen * 0.12 + 0.05 * sin(uTime * 1.4 + ff));
      float dLoop = abs(r - rTarget);
      float silk = exp(-pow(dLoop / (0.0085 + 0.004 * lobe), 2.0));
      float pinchBoost = smoothstep(1.38, 0.25, r);
      fluxAcc += silk * pinchBoost * (0.22 + 0.18 * sin(a * 2.0 + uTime * (1.2 + uGen * 3.0) + ff));
    }
    col += fieldCol * fluxAcc * (0.62 + uGen * 0.75);

    // Subtle concentric faint outer ripples fading into black
    float outerRipple = smoothstep(0.992, 0.999, cos(r * 24.0 - uTime * (0.6 + uGen * 2.5))) * smoothstep(2.1, 1.15, r) * smoothstep(0.95, 1.25, r);
    col += goldRing * outerRipple * 0.18;
  }

  // 3. 4 Razor-Thin 1px Graduated Orbital Dial Rings (Playlist Memory Graph aesthetic — spin up on generation!)
  vec2 fp;
  float tf;
  if (intersectRingPlane(ro, rd, vec3(0.0, 0.0, 1.0), fp, tf)) {
    float r = length(fp);
    float a = atan(fp.y, fp.x);
    float normAng = fract((a + PI * 0.75) / TAU);

    // Ring 1: Tight inner hairline surrounding core flare
    float r1 = exp(-pow((r - 0.52) / 0.006, 2.0));
    // Ring 2: Fine perimeter radial tick dial (accelerates strongly on generation!)
    float a2 = a + uAngle * (0.45 + uGen * 2.4);
    float ticks2 = smoothstep(0.84, 0.98, cos(a2 * 72.0)) * smoothstep(0.055, 0.008, abs(r - 0.78));
    float r2 = exp(-pow((r - 0.78) / 0.0055, 2.0));
    // Ring 3: Graduated VRAM + DDR5 telemetry arc dial + hash marks + DXGI cliff tick
    float a3 = a - uAngle * (0.28 + uGen * 1.75);
    float ticks3 = smoothstep(0.90, 0.99, cos(a3 * 96.0)) * smoothstep(0.048, 0.006, abs(r - 1.12));
    float vramArc = smoothstep(uVram + 0.006, uVram - 0.006, normAng);
    float r3 = exp(-pow((r - 1.12) / 0.0075, 2.0)) * (0.24 + 0.95 * vramArc);
    float dxgiDiff = min(abs(normAng - clamp(uDxgi, 0.1, 0.98)), 1.0 - abs(normAng - clamp(uDxgi, 0.1, 0.98)));
    float dxgiTick = smoothstep(0.008, 0.0015, dxgiDiff) * smoothstep(1.04, 1.08, r) * smoothstep(1.24, 1.18, r);
    // Ring 4: Wide outer orbital hairline + sparse degree ticks
    float a4 = a + uAngle * (0.14 + uGen * 0.95);
    float ticks4 = smoothstep(0.95, 0.996, cos(a4 * 36.0)) * smoothstep(0.06, 0.01, abs(r - 1.48));
    float r4 = exp(-pow((r - 1.48) / 0.0048, 2.0)) * 0.55;

    col += goldRing * (r1 * 0.95 + r2 * 0.85 + ticks2 * 0.65 + r3 * 1.25 + ticks3 * 0.55 + r4 + ticks4 * 0.5) * (0.85 + uGen * 0.65);
    col += vec3(1.0, 0.22, 0.26) * dxgiTick * 2.2;

    // 4. 3D Glowing MoE Node-and-Edge Constellation Mesh (upper-right quadrant, Playlist Memory Graph vibe!)
    vec2 nodes[10];
    for (int i = 0; i < 10; i++) {
      float fi = float(i);
      float na = 0.05 + fi * 0.22 + sin(uTime * (0.25 + fi * 0.03) + fi * 2.1) * 0.14;
      float nr = 0.62 + mod(fi * 0.37, 0.88) + cos(uTime * 0.32 + fi) * 0.06;
      nodes[i] = vec2(cos(na), sin(na)) * nr + vec2(0.18, 0.14);
    }
    for (int i = 0; i < 10; i++) {
      float dn = length(fp - nodes[i]);
      float nDot = exp(-pow(dn / 0.018, 2.0)) * 1.4 + exp(-dn * 18.0) * 0.32;
      col += mix(goldCore, bus, mod(float(i), 3.0) * 0.3) * nDot * (0.75 + uHit * 0.5 + uGen * 0.7);
      int j1 = (i + 1) % 10;
      int j2 = (i + 3) % 10;
      float e1 = exp(-pow(sdSegment2D(fp, nodes[i], nodes[j1]) / 0.0045, 2.0));
      float e2 = exp(-pow(sdSegment2D(fp, nodes[i], nodes[j2]) / 0.0038, 2.0));
      col += goldRing * (e1 * 0.42 + e2 * 0.24) * (0.7 + uGen * 0.8);
    }

    // Expanding subtle plasma shockwaves on ignite & live token pulses
    for (int s = 0; s < 3; s++) {
      float sp = s == 0 ? uShocks.x : (s == 1 ? uShocks.y : uShocks.z);
      if (sp > 0.001 && sp < 0.999) {
        float sr = 0.28 + sp * 1.85;
        float sw = exp(-pow((r - sr) / (0.025 + sp * 0.025), 2.0)) * (1.0 - sp);
        col += mix(goldCore, bus, float(s) * 0.4) * sw * 1.85;
      }
    }
  }

  // 5. Tilted razor-thin 3D gyroscopic orbital rings accelerating on generation
  float flare = uGen * 0.35;
  vec3 n1 = normalize(vec3(sin(uGyro * 0.32) * 0.28, 0.86, 0.45 - flare * 0.14));
  vec3 n2 = normalize(vec3(0.68, -0.58, 0.42 + cos(uGyro * 0.27) * 0.24));
  col += evalGyroRing(ro, rd, n1, 1.24 + uGen * 0.08, 0.0075, uGyro * (0.9 + uGen * 2.4), goldRing, 0.0, uGyro * 1.2) * 0.75;
  col += evalGyroRing(ro, rd, n2, 0.96 + uGen * 0.05, 0.0065, -uGyro * (1.3 + uGen * 2.8), fieldCol, 1.0, -uGyro * 1.6) * 0.65;

  // 6. Blinding Pinpoint Radial Singularity Core + Horizontal Anamorphic Lens Streak
  float d2 = length(uv);
  float streak = exp(-abs(uv.y) * (58.0 - uGen * 16.0)) * exp(-abs(uv.x) * (1.55 - uGen * 0.35));
  float vStreak = exp(-abs(uv.x) * 44.0) * exp(-abs(uv.y) * 3.8) * 0.35;
  col += goldCore * (streak * (0.72 + uGen * 0.65 + uFlash * 1.4) + vStreak * (0.4 + uGen * 0.4));
  col += goldRing * exp(-d2 * 2.8) * (0.48 + uGen * 0.45);
  col += goldCore * exp(-d2 * 9.5) * (0.95 + uGen * 0.55 + uFlash * 2.0);

  // Recessed dark glass HUD contrast backing directly behind the center readout
  float hudWell = smoothstep(0.46, 0.22, d2);
  col *= (1.0 - hudWell * 0.68);
  col += mix(vec3(1.0), goldCore, 0.4) * exp(-d2 * 1.5) * uFlash * 1.75;
  return col;
}

void main() {
  vec2 aspect = vec2(uRes.x / max(1.0, uRes.y), 1.0);
  // Reactor focal center slightly right on wide desktop to keep left HUD clean
  vec2 centerOff = vec2(uRes.x > 700.0 ? 0.12 : 0.04, 0.0);
  vec2 uv = (vUv - 0.5 - centerOff) * aspect * 2.0;

  // Subtle recoil jitter on plasma ignition flash
  vec2 recoil = uFlash * 0.03 * vec2(sin(uTime * 87.0), cos(uTime * 73.0));
  uv += recoil;

  // Perspective camera with smooth mouse parallax + subtle generation zoom-in
  float camDist = 4.65 - uGen * 0.32 - uFlash * 0.25;
  vec3 ro = vec3(0.0, 0.0, camDist);
  vec3 rd = normalize(vec3(uv * 1.15, -1.85));

  // Mouse + subtle idle camera tilt
  float yaw = uMouse.x * 0.36 + sin(uTime * 0.35) * 0.06;
  float pitch = uMouse.y * 0.26 + cos(uTime * 0.28) * 0.05;
  ro.xz = rot2(yaw) * ro.xz;
  rd.xz = rot2(yaw) * rd.xz;
  ro.yz = rot2(pitch) * ro.yz;
  rd.yz = rot2(pitch) * rd.yz;

  vec3 bus = uFault > 0.5 ? vec3(1.0, 0.16, 0.24) : uBusCol;
  vec3 router = uFault > 0.5 ? vec3(0.95, 0.22, 0.35) : uRouterCol;
  vec3 plasma = mix(uPlasmaCol, vec3(1.0, 0.62, 0.12), uCooldown * 0.85);
  if (uFault > 0.5) plasma = vec3(1.0, 0.14, 0.18);

  vec3 col = vec3(0.0);

  if (uStyle < 0.5) {
    col = renderToroidalField(uv, ro, rd, bus, router, plasma);
    fragColor = vec4(max(col, vec3(0.0)), 1.0);
    return;
  }

  // --- Clean Deep-Void Concentric Range Arcs (ZERO rigid radial spoke lines!) ---
  vec2 bgP = (vUv - 0.5 - centerOff) * aspect;
  float bgR = length(bgP);
  float ringGrid = smoothstep(0.986, 0.998, cos(bgR * 36.0)) * smoothstep(0.86, 0.30, bgR);
  col += bus * ringGrid * 0.035;

  // --- Sparse Organic 3D Drifting Micro-Motes (Zero Rigid Radial Spokes!) ---
  for (int i = 0; i < 18; i++) {
    float fi = float(i);
    float seedA = hash21(vec2(fi * 3.17, 7.91));
    float seedB = hash21(vec2(fi * 9.43, 2.31));
    float seedC = hash21(vec2(fi * 5.71, 11.13));
    float life = fract(seedC + uTime * (0.045 + seedB * 0.055) * (0.8 + uGen * 1.6));
    float dirR = uVortex > 0.5 ? (1.0 - life) : life;
    float baseAng = seedA * TAU + sin(uTime * (0.28 + seedB * 0.35) + fi * 1.9) * 0.55;
    if (uVortex > 0.5) baseAng += (1.0 - life) * 2.2;
    float rad = mix(0.24, 1.05, dirR) + sin(uTime * 0.4 + fi * 2.7) * 0.045;
    vec2 motePos = vec2(cos(baseAng), sin(baseAng)) * rad;
    float md = length(bgP - motePos);
    float moteSize = mix(0.006, 0.015, seedB);
    float bokeh = exp(-pow(md / moteSize, 2.0));
    float fade = smoothstep(0.0, 0.22, life) * smoothstep(1.0, 0.62, life);
    vec3 mCol = (seedB > 0.78) ? plasma : (seedA > 0.45 ? bus : router);
    col += mCol * bokeh * fade * (0.42 + uGen * 0.95);
  }

  // --- Main Front-Plane Analytical Turbine Assembly (z = 0 in camera-aligned plane) ---
  vec2 tp;
  float tPlane;
  if (intersectRingPlane(ro, rd, vec3(0.0, 0.0, 1.0), tp, tPlane)) {
    float r = length(tp);
    float a = atan(tp.y, tp.x);

    // 1. 8 Sculpted Hydraulic Containment Clamp Jaws (physically clench inward!)
    float clampTravel = uClamp * 0.22;
    float jawR0 = 1.62 + clampTravel;
    float jawR1 = 2.02 + clampTravel;
    float jawAng = mod(a + PI / 8.0, TAU / 8.0) - PI / 8.0;
    float jawShape = smoothstep(jawR0 - 0.015, jawR0 + 0.015, r) * smoothstep(jawR1 + 0.015, jawR1 - 0.015, r)
                   * smoothstep(0.165, 0.14, abs(jawAng));
    float jawEdge = smoothstep(0.024, 0.004, abs(r - jawR0)) * smoothstep(0.16, 0.11, abs(jawAng));
    float jawSeam = smoothstep(0.012, 0.002, abs(jawAng)) * smoothstep(jawR0, jawR0 + 0.05, r) * smoothstep(jawR1, jawR1 - 0.05, r);
    col += vec3(0.14, 0.20, 0.29) * jawShape * 0.9;
    col += mix(vec3(1.0, 0.72, 0.18), bus, uCoilLevel) * (jawEdge * 1.15 + jawSeam * 0.85);

    // 2. 12-Sector Toroidal Electromagnetic Coil Ring (sequential charge 1 -> 12!)
    float coilIdx = mod(floor(((a + PI * 0.5) / TAU) * 12.0 + 12.0), 12.0);
    float coilLit = clamp(uCoilProg - coilIdx, 0.0, 1.0) * max(uCoilLevel, uGen);
    float coilAng = mod(a + TAU / 24.0, TAU / 12.0) - TAU / 24.0;
    float coilMask = smoothstep(1.36, 1.385, r) * smoothstep(1.61, 1.585, r) * smoothstep(0.175, 0.145, abs(coilAng));
    float windings = 0.55 + 0.45 * smoothstep(0.1, 0.85, cos(r * 135.0));
    float coilGlow = exp(-abs(r - 1.485) * 16.0) * smoothstep(0.19, 0.10, abs(coilAng));
    col += mix(vec3(0.28, 0.34, 0.44), bus * 1.45, coilLit) * coilMask * windings;
    col += bus * coilGlow * coilLit * (0.55 + uGen * 0.7);

    // Slotted outer turbine stator blades
    float blades = smoothstep(0.55, 0.92, cos((a + uAngle * 0.18) * 60.0));
    float bladeRing = smoothstep(1.58, 1.60, r) * smoothstep(1.71, 1.69, r);
    col += vec3(0.45, 0.62, 0.82) * blades * bladeRing * 0.42;

    // 3. R3 Dual-Rail VRAM + DDR5 Live Arc Gauge + Crimson WDDM DXGI Cliff Gate
    float normAng = fract((a + PI * 0.75) / TAU);
    float vramFill = smoothstep(uVram + 0.008, uVram - 0.008, normAng);
    float ramFill = smoothstep(uRam + 0.008, uRam - 0.008, normAng);
    float vramSegs = smoothstep(0.1, 0.6, sin((a - uAngle * 0.12) * 48.0)) * 0.65 + 0.35;
    float vramRing = exp(-pow((r - 1.28) / 0.032, 2.0));
    float ramRing = exp(-pow((r - 1.19) / 0.020, 2.0));
    col += bus * vramRing * (0.20 + 1.15 * vramFill) * vramSegs * (0.85 + uGen * 0.65);
    col += router * ramRing * (0.14 + 0.95 * ramFill) * (0.8 + uGen * 0.4);

    // WDDM DXGI Cliff Marker Notch
    float dxgiDiff = abs(normAng - clamp(uDxgi, 0.1, 0.98));
    dxgiDiff = min(dxgiDiff, 1.0 - dxgiDiff);
    float dxgiNotch = smoothstep(0.011, 0.002, dxgiDiff) * smoothstep(1.12, 1.16, r) * smoothstep(1.72, 1.66, r);
    col += vec3(1.0, 0.18, 0.24) * dxgiNotch * 2.4;

    // 4. R2 256-MoE Router Switchboard Ring (spins aggressively during generation!)
    float routerSpin = a - uAngle * (0.55 + uGen * 2.1);
    float routerStr = mix(0.28, 1.0, clamp(uHit * 1.25, 0.0, 1.0));
    float routerSpokes = smoothstep(0.62, 0.96, cos(routerSpin * 32.0));
    float routerBand = smoothstep(0.92, 0.96, r) * smoothstep(1.12, 1.08, r);
    float routerLine = exp(-pow((r - 1.06) / 0.016, 2.0));
    col += router * (routerSpokes * routerBand * (0.35 + routerStr * 1.25) + routerLine * (0.85 + uGen * 1.1));

    // Precision concentric segmented optical containment aperture (replaces overlapping pentagram triangles)
    float apSpin1 = a + uAngle * (0.72 + uGen * 1.6);
    float apSeg1 = smoothstep(0.08, 0.38, sin(apSpin1 * 6.0));
    float apRing1 = exp(-pow((r - 0.68) / 0.015, 2.0)) * (0.25 + 0.75 * apSeg1);
    float apSpin2 = -a + uAngle * (0.55 + uGen * 1.3);
    float apSeg2 = smoothstep(-0.1, 0.32, cos(apSpin2 * 12.0));
    float apRing2 = exp(-pow((r - 0.55) / 0.011, 2.0)) * (0.2 + 0.8 * apSeg2);
    col += bus * apRing1 * (0.65 + uGen * 0.85);
    col += router * apRing2 * (0.45 + uGen * 0.65);

    // 5. Procedural Crackling Lightning Arcs (surges dramatically when generating!)
    float boltSpeed = floor(uTime * (10.0 + uGen * 18.0));
    float b1 = evalLightning(tp, 0.56, 1.48, boltSpeed * 1.7, 3.8);
    float b2 = evalLightning(tp, 0.48, 1.26, boltSpeed * 2.3 + 9.0, 5.2);
    float b3 = evalLightning(tp, 0.82, 1.60, boltSpeed * 1.3 + 21.0, 6.4);
    float boltGain = 0.25 + uGen * 1.35 + uFlash * 1.5;
    col += mix(bus, vec3(1.0), 0.55) * b1 * boltGain;
    col += mix(router, vec3(1.0), 0.45) * b2 * boltGain * 0.85;
    col += mix(plasma, vec3(1.0), 0.4) * b3 * boltGain * (uGen > 0.2 ? 0.95 : 0.25);

    // Expanding concentric shockwave ripples (ignite & live token pulses!)
    for (int s = 0; s < 3; s++) {
      float sp = s == 0 ? uShocks.x : (s == 1 ? uShocks.y : uShocks.z);
      if (sp > 0.001 && sp < 0.999) {
        float sr = 0.35 + sp * 2.05;
        float sw = exp(-pow((r - sr) / (0.045 + sp * 0.04), 2.0)) * (1.0 - sp);
        vec3 sCol = s == 0 ? plasma : (s == 1 ? bus : router);
        col += sCol * sw * 2.1;
      }
    }
  }

  // --- 3 Tilted True 3D Counter-Rotating Gyroscopic Orbital Rings (Flare outward on generation!) ---
  float flare = uGen * 0.42;
  vec3 nA = normalize(vec3(sin(uGyro * 0.42) * 0.35, 0.82 + flare * 0.2, 0.56 - flare * 0.15));
  vec3 nB = normalize(vec3(0.76 - flare * 0.15, -0.52, 0.38 + cos(uGyro * 0.36) * 0.32));
  vec3 nC = normalize(vec3(-0.62, 0.36 + flare * 0.25, 0.69));

  col += evalGyroRing(ro, rd, nA, 1.38 + uGen * 0.12, 0.018, uGyro * (1.1 + uGen * 2.2), bus, 0.0, uGyro * 1.4);
  col += evalGyroRing(ro, rd, nB, 1.16 + uGen * 0.09, 0.015, -uGyro * (1.5 + uGen * 2.8), router, 1.0, -uGyro * 1.8);
  col += evalGyroRing(ro, rd, nC, 0.90 + uGen * 0.06, 0.014, uGyro * (2.1 + uGen * 3.2), plasma, 0.0, uGyro * 2.3);

  // --- Raymarched Volumetric 3D FBM Plasma Core (Sphere r = 0.72) ---
  float bDot = dot(ro, rd);
  float cDot = dot(ro, ro) - 0.72 * 0.72;
  float disc = bDot * bDot - cDot;
  if (disc > 0.0) {
    float sq = sqrt(disc);
    float t0 = max(0.0, -bDot - sq);
    float t1 = -bDot + sq;
    float stepLen = (t1 - t0) / 14.0;
    vec3 coreAcc = vec3(0.0);
    float densityAcc = 0.0;
    for (int i = 0; i < 14; i++) {
      float tm = t0 + (float(i) + 0.5) * stepLen;
      vec3 sp = ro + rd * tm;
      float sr = length(sp);
      vec3 warped = sp * (2.5 + uGen * 0.9);
      warped.xz = rot2(uAngle * (0.9 + uGen * 1.6)) * warped.xz;
      warped.yz = rot2(-uGyro * 0.65) * warped.yz;
      float f = fbm(warped + vec3(0.0, uTime * (0.8 + uGen * 2.4), uTime * 0.5));
      float filament = pow(smoothstep(0.32, 0.88, f), 1.8);
      float shell = smoothstep(0.72, 0.14, sr);
      float fresnel = smoothstep(0.32, 0.72, sr);
      vec3 cSample = mix(plasma, mix(bus, vec3(1.0, 0.98, 0.95), filament * 0.72), fresnel * 0.65);
      float dens = (filament * 0.75 + fresnel * 0.25) * shell * stepLen * (1.25 + uGen * 1.4 + uFlash * 2.2);
      coreAcc += cSample * dens * (1.0 - densityAcc * 0.45);
      densityAcc = min(1.0, densityAcc + dens * 0.8);
    }
    col += coreAcc * (1.35 + uMtp * 0.35 + uFlash * 1.8);
  }

  // Hot Fresnel central containment halo + Recessed Dark Glass Aperture Backing for crisp center HUD
  float coreDist2D = length(uv);
  col += plasma * exp(-coreDist2D * 3.2) * (0.20 + uGen * 0.24);
  col += bus * exp(-coreDist2D * 1.85) * 0.12;
  float hudWell = smoothstep(0.56, 0.26, coreDist2D);
  col *= (1.0 - hudWell * 0.72);
  col += mix(vec3(1.0), bus, 0.32) * exp(-coreDist2D * 1.6) * uFlash * 1.65;

  // Store soft luminance/HDR in RGB
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

const BLOOM_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uScene;
uniform vec2 uTexel;

void main() {
  vec3 acc = vec3(0.0);
  float wSum = 0.0;
  for (int x = -3; x <= 3; x++) {
    for (int y = -3; y <= 3; y++) {
      vec2 off = vec2(float(x), float(y)) * uTexel * 2.4;
      vec3 s = texture(uScene, vUv + off).rgb;
      float lum = dot(s, vec3(0.299, 0.587, 0.114));
      float w = exp(-dot(vec2(x, y), vec2(x, y)) * 0.16);
      acc += s * smoothstep(0.22, 0.95, lum) * w;
      wSum += w;
    }
  }
  fragColor = vec4(acc / max(wSum, 0.001), 1.0);
}
`;

const COMPOSITE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uLight;
uniform float uFlash;
uniform vec3 uVoidCol;
uniform vec3 uBusCol;
uniform vec3 uPlasmaCol;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  // Tiny chromatic split strictly on ignition flash burst
  vec2 ca = (vUv - 0.5) * uFlash * 0.012;
  vec3 sR = texture(uScene, vUv + ca).rgb;
  vec3 sG = texture(uScene, vUv).rgb;
  vec3 sB = texture(uScene, vUv - ca).rgb;
  vec3 scene = vec3(sR.r, sG.g, sB.b);
  vec3 bloom = texture(uBloom, vUv).rgb;

  vec3 hdr = scene + bloom * 0.88;
  vec3 mapped = aces(hdr);

  float vig = smoothstep(1.18, 0.35, length((vUv - 0.5) * vec2(1.18, 1.08)));

  if (uLight > 0.5) {
    // High-contrast Swiss Aerospace CAD Blueprint light mode
    float energy = clamp(dot(mapped, vec3(0.32, 0.42, 0.26)) * 1.4, 0.0, 1.0);
    vec3 tint = normalize(mapped + vec3(0.08));
    vec3 ink = mix(uBusCol * 0.65, uPlasmaCol * 0.92, clamp(tint.r - tint.b + 0.35, 0.0, 1.0));
    vec3 outCol = mix(uVoidCol, ink, smoothstep(0.08, 0.92, energy) * 0.88);
    fragColor = vec4(outCol, 1.0);
  } else {
    vec3 outCol = mix(uVoidCol, uVoidCol + mapped, vig);
    fragColor = vec4(outCol, 1.0);
  }
}
`;

const ASCII_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uAtlas;
uniform vec2 uRes;
uniform float uLight;
uniform vec3 uVoidCol;
uniform vec3 uBusCol;
uniform vec3 uPlasmaCol;
uniform float uTime;

// Atlas layout: 20 tiles horizontally (0..15 luminance ramp, 16..19 Sobel edges)
const float NUM_TILES = 20.0;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  // Bold legible Sobel ASCII matrix (9x13px cells -> ~119x45 razor-sharp glyphs at 1440px)
  vec2 cellPx = uRes.x >= 780.0 ? vec2(9.0, 13.0) : vec2(8.5, 12.0);
  vec2 grid = floor(uRes / cellPx);
  vec2 cellCoord = floor(vUv * grid);
  vec2 localUv = fract(vUv * grid);
  vec2 sampleUv = (cellCoord + 0.5) / grid;

  vec3 sC = texture(uScene, sampleUv).rgb + texture(uBloom, sampleUv).rgb * 0.62;
  float lum = clamp(luma(sC), 0.0, 1.0);

  // Sobel 3x3 edge detection across cell neighborhood for razor-sharp 3D ring contours
  vec2 stepUv = 1.0 / grid;
  float tl = luma(texture(uScene, sampleUv + stepUv * vec2(-1.0,  1.0)).rgb);
  float tc = luma(texture(uScene, sampleUv + stepUv * vec2( 0.0,  1.0)).rgb);
  float tr = luma(texture(uScene, sampleUv + stepUv * vec2( 1.0,  1.0)).rgb);
  float ml = luma(texture(uScene, sampleUv + stepUv * vec2(-1.0,  0.0)).rgb);
  float mr = luma(texture(uScene, sampleUv + stepUv * vec2( 1.0,  0.0)).rgb);
  float bl = luma(texture(uScene, sampleUv + stepUv * vec2(-1.0, -1.0)).rgb);
  float bc = luma(texture(uScene, sampleUv + stepUv * vec2( 0.0, -1.0)).rgb);
  float br = luma(texture(uScene, sampleUv + stepUv * vec2( 1.0, -1.0)).rgb);

  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  float edgeMag = sqrt(gx * gx + gy * gy);

  float tileIdx = 0.0;
  if (edgeMag > 0.20 && lum > 0.06) {
    // Pick exact tangent Sobel glyph: 16=vert, 17=horiz, 18=slash, 19=backslash
    float ang = atan(gy, gx);
    float absA = abs(ang);
    if (absA < 0.42 || absA > 2.72) {
      tileIdx = 16.0;
    } else if (absA > 1.15 && absA < 1.99) {
      tileIdx = 17.0;
    } else if (gx * gy > 0.0) {
      tileIdx = 18.0;
    } else {
      tileIdx = 19.0;
    }
  } else {
    float normL = clamp(pow(lum, 0.62) * 1.32, 0.0, 1.0);
    tileIdx = floor(normL * 15.99);
  }

  // Crisp dark gutter inside each character cell so glyphs never mush together
  vec2 innerUv = (localUv - 0.5) * 1.12 + 0.5;
  float inBounds = step(0.0, innerUv.x) * step(innerUv.x, 1.0) * step(0.0, innerUv.y) * step(innerUv.y, 1.0);
  vec2 atlasUv = vec2((tileIdx + clamp(innerUv.x, 0.0, 1.0)) / NUM_TILES, 1.0 - clamp(innerUv.y, 0.0, 1.0));
  float mask = smoothstep(0.18, 0.58, texture(uAtlas, atlasUv).r) * inBounds;

  float scan = 0.92 + 0.08 * sin(vUv.y * uRes.y * 1.35 + uTime * 1.8);

  if (uLight > 0.5) {
    vec3 glyphCol = mix(uBusCol * 0.72, uPlasmaCol * 0.98, smoothstep(0.35, 0.88, lum));
    vec3 outCol = mix(uVoidCol, glyphCol, mask * smoothstep(0.02, 0.36, lum + edgeMag * 0.65));
    fragColor = vec4(outCol, 1.0);
  } else {
    vec3 boosted = sC / (sC + vec3(0.34));
    vec3 glow = boosted * (1.58 + edgeMag * 0.65) * scan;
    vec3 crispEdgeTint = mix(glow, uBusCol * 1.35, clamp(edgeMag * 0.45, 0.0, 0.45));
    vec3 bg = uVoidCol * 0.95 + sC * 0.04;
    vec3 outCol = mix(bg, max(crispEdgeTint, uBusCol * 0.24 * lum), mask);
    fragColor = vec4(outCol, 1.0);
  }
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('createShader failed');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'unknown shader error';
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('createProgram failed');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

function buildAsciiAtlasTexture(gl: WebGL2RenderingContext): WebGLTexture {
  // 20 crisp glyphs: 16 luminance ramp + 4 directional Sobel edge chars (| - / \)
  const glyphs = [
    ' ', '.', ':', ';', 'i', '1', 't', 'f', 'L', 'C', 'G', '0', '8', '#', '@', '█',
    '|', '-', '/', '\\',
  ];
  const tileW = 32;
  const tileH = 44;
  const canvas = document.createElement('canvas');
  canvas.width = tileW * glyphs.length;
  canvas.height = tileH;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 38px "JetBrains Mono", "Consolas", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#ffffff';

  for (let i = 0; i < glyphs.length; i++) {
    const cx = i * tileW + tileW / 2;
    const cy = tileH / 2 + 2;
    ctx.strokeText(glyphs[i], cx, cy);
    ctx.fillText(glyphs[i], cx, cy);
  }

  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function createFbo(gl: WebGL2RenderingContext, w: number, h: number) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h };
}

export class WebGLReactorEngine {
  private gl: WebGL2RenderingContext;
  private vao: WebGLVertexArrayObject;
  private progScene: WebGLProgram;
  private progBloom: WebGLProgram;
  private progComp: WebGLProgram;
  private progAscii: WebGLProgram;
  private atlasTex: WebGLTexture;
  private sceneFbo: { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };
  private bloomFbo: { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };

  private uSceneLocs: Record<string, WebGLUniformLocation | null>;
  private uBloomLocs: Record<string, WebGLUniformLocation | null>;
  private uCompLocs: Record<string, WebGLUniformLocation | null>;
  private uAsciiLocs: Record<string, WebGLUniformLocation | null>;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    this.vao = gl.createVertexArray()!;
    this.progScene = linkProgram(gl, SCENE_FRAG);
    this.progBloom = linkProgram(gl, BLOOM_FRAG);
    this.progComp = linkProgram(gl, COMPOSITE_FRAG);
    this.progAscii = linkProgram(gl, ASCII_FRAG);
    this.atlasTex = buildAsciiAtlasTexture(gl);

    const w = Math.max(256, canvas.width || 800);
    const h = Math.max(160, canvas.height || 470);
    this.sceneFbo = createFbo(gl, w, h);
    this.bloomFbo = createFbo(gl, Math.max(128, Math.floor(w / 2)), Math.max(80, Math.floor(h / 2)));

    const grab = (prog: WebGLProgram, names: string[]) => {
      const m: Record<string, WebGLUniformLocation | null> = {};
      for (const n of names) m[n] = gl.getUniformLocation(prog, n);
      return m;
    };

    this.uSceneLocs = grab(this.progScene, [
      'uRes', 'uTime', 'uAngle', 'uGyro', 'uGen', 'uClamp', 'uCoilProg', 'uCoilLevel',
      'uVram', 'uRam', 'uDxgi', 'uHit', 'uMtp', 'uFlash', 'uVortex', 'uCooldown',
      'uFault', 'uMouse', 'uShocks', 'uLight', 'uBusCol', 'uRouterCol', 'uPlasmaCol', 'uVoidCol', 'uStyle',
    ]);
    this.uBloomLocs = grab(this.progBloom, ['uScene', 'uTexel']);
    this.uCompLocs = grab(this.progComp, ['uScene', 'uBloom', 'uLight', 'uFlash', 'uVoidCol', 'uBusCol', 'uPlasmaCol']);
    this.uAsciiLocs = grab(this.progAscii, ['uScene', 'uBloom', 'uAtlas', 'uRes', 'uLight', 'uVoidCol', 'uBusCol', 'uPlasmaCol', 'uTime']);
  }

  resize(widthPx: number, heightPx: number): void {
    const gl = this.gl;
    const w = Math.max(256, Math.round(widthPx));
    const h = Math.max(160, Math.round(heightPx));
    if (this.sceneFbo.w === w && this.sceneFbo.h === h) return;

    gl.deleteFramebuffer(this.sceneFbo.fbo);
    gl.deleteTexture(this.sceneFbo.tex);
    gl.deleteFramebuffer(this.bloomFbo.fbo);
    gl.deleteTexture(this.bloomFbo.tex);

    this.sceneFbo = createFbo(gl, w, h);
    this.bloomFbo = createFbo(gl, Math.max(128, Math.floor(w / 2)), Math.max(80, Math.floor(h / 2)));
  }

  render(u: WebGLReactorUniforms): void {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);

    // Pass 1: Render 3D volumetric reactor to offscreen scene FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo.fbo);
    gl.viewport(0, 0, this.sceneFbo.w, this.sceneFbo.h);
    gl.useProgram(this.progScene);
    const s = this.uSceneLocs;
    gl.uniform2f(s.uRes, this.sceneFbo.w, this.sceneFbo.h);
    gl.uniform1f(s.uTime, u.time);
    gl.uniform1f(s.uAngle, u.angle);
    gl.uniform1f(s.uGyro, u.gyroAngle);
    gl.uniform1f(s.uGen, u.gen);
    gl.uniform1f(s.uClamp, u.clamp);
    gl.uniform1f(s.uCoilProg, u.coilProgress);
    gl.uniform1f(s.uCoilLevel, u.coilLevel);
    gl.uniform1f(s.uVram, u.vram);
    gl.uniform1f(s.uRam, u.ram);
    gl.uniform1f(s.uDxgi, u.dxgi);
    gl.uniform1f(s.uHit, u.hit);
    gl.uniform1f(s.uMtp, u.mtp);
    gl.uniform1f(s.uFlash, u.flash);
    gl.uniform1f(s.uVortex, u.vortex);
    gl.uniform1f(s.uCooldown, u.cooldown);
    gl.uniform1f(s.uFault, u.fault);
    gl.uniform2f(s.uMouse, u.mouseX, u.mouseY);
    gl.uniform3f(s.uShocks, u.shock1, u.shock2, u.shock3);
    gl.uniform1f(s.uLight, u.lightMode);
    gl.uniform3f(s.uBusCol, u.busCol[0], u.busCol[1], u.busCol[2]);
    gl.uniform3f(s.uRouterCol, u.routerCol[0], u.routerCol[1], u.routerCol[2]);
    gl.uniform3f(s.uPlasmaCol, u.plasmaCol[0], u.plasmaCol[1], u.plasmaCol[2]);
    gl.uniform3f(s.uVoidCol, u.voidCol[0], u.voidCol[1], u.voidCol[2]);
    gl.uniform1f(s.uStyle, u.styleMode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Fast half-res threshold bloom
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFbo.fbo);
    gl.viewport(0, 0, this.bloomFbo.w, this.bloomFbo.h);
    gl.useProgram(this.progBloom);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.tex);
    gl.uniform1i(this.uBloomLocs.uScene, 0);
    gl.uniform2f(this.uBloomLocs.uTexel, 1 / this.sceneFbo.w, 1 / this.sceneFbo.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 3: Screen composite OR ultra-dense Sobel ASCII Shader
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.sceneFbo.w, this.sceneFbo.h);

    if (u.asciiMode) {
      gl.useProgram(this.progAscii);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.tex);
      gl.uniform1i(this.uAsciiLocs.uScene, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomFbo.tex);
      gl.uniform1i(this.uAsciiLocs.uBloom, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1i(this.uAsciiLocs.uAtlas, 2);
      gl.uniform2f(this.uAsciiLocs.uRes, this.sceneFbo.w, this.sceneFbo.h);
      gl.uniform1f(this.uAsciiLocs.uLight, u.lightMode);
      gl.uniform3f(this.uAsciiLocs.uVoidCol, u.voidCol[0], u.voidCol[1], u.voidCol[2]);
      gl.uniform3f(this.uAsciiLocs.uBusCol, u.busCol[0], u.busCol[1], u.busCol[2]);
      gl.uniform3f(this.uAsciiLocs.uPlasmaCol, u.plasmaCol[0], u.plasmaCol[1], u.plasmaCol[2]);
      gl.uniform1f(this.uAsciiLocs.uTime, u.time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      gl.useProgram(this.progComp);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.tex);
      gl.uniform1i(this.uCompLocs.uScene, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomFbo.tex);
      gl.uniform1i(this.uCompLocs.uBloom, 1);
      gl.uniform1f(this.uCompLocs.uLight, u.lightMode);
      gl.uniform1f(this.uCompLocs.uFlash, u.flash);
      gl.uniform3f(this.uCompLocs.uVoidCol, u.voidCol[0], u.voidCol[1], u.voidCol[2]);
      gl.uniform3f(this.uCompLocs.uBusCol, u.busCol[0], u.busCol[1], u.busCol[2]);
      gl.uniform3f(this.uCompLocs.uPlasmaCol, u.plasmaCol[0], u.plasmaCol[1], u.plasmaCol[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteFramebuffer(this.sceneFbo.fbo);
    gl.deleteTexture(this.sceneFbo.tex);
    gl.deleteFramebuffer(this.bloomFbo.fbo);
    gl.deleteTexture(this.bloomFbo.tex);
    gl.deleteTexture(this.atlasTex);
    gl.deleteProgram(this.progScene);
    gl.deleteProgram(this.progBloom);
    gl.deleteProgram(this.progComp);
    gl.deleteProgram(this.progAscii);
    gl.deleteVertexArray(this.vao);
  }
}

export function hexToRgbVec3(hex: string, fallback: [number, number, number]): [number, number, number] {
  const c = hex.trim().replace('#', '');
  if (c.length === 6) {
    const r = parseInt(c.slice(0, 2), 16) / 255;
    const g = parseInt(c.slice(2, 4), 16) / 255;
    const b = parseInt(c.slice(4, 6), 16) / 255;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return fallback;
}
