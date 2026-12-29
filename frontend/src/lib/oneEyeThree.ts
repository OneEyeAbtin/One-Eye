/**
 * ONE-EYE 3D — Photorealistic Dark Tokyo Ghoul Kakugan Eye.
 *
 * Zero cartoony neon football outline:
 *  - Soft anatomical obsidian eyelid shadow framing the slanted almond eye
 *    (whisper-thin wet specular sheen on the upper rim only)
 *  - Jet-black velvet sclera (#020205) with delicate multi-octave FBM branching
 *    capillary veins fading organically inside the dark socket
 *  - Ultra-dense radial iris stroma (adapted from glsl-studies/animal/01_human_iris_fibres)
 *    with dark limbal ring, silky radial filaments, crypts, dilating obsidian pupil,
 *    curved wet corneal specular reflection, and soft caustic under-glow
 *  - Smooth cursor gaze tracking, natural blinking, compact ~50% stage height,
 *    and clean 64-bar Audio FFT equalizer softly glowing below.
 */
import * as THREE from 'three';
import gsap from 'gsap';
import type { AudioLevelRef } from './audioEngine';

export type OneEyeState = 'idle' | 'listening' | 'generating' | 'speaking' | 'loading' | 'fault';

export interface OneEyeFrameParams {
  dtSec: number;
  state: OneEyeState;
  genIntensity: number;
  vramRatio: number;
  dxgiRatio: number;
  hitRatio: number;
  mouseX: number;
  mouseY: number;
  audio: AudioLevelRef;
  busHex: string;
  routerHex: string;
  plasmaHex: string;
  voidHex: string;
  lightMode: boolean;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EYE_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const EYE_FRAG = `
precision highp float;
varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform float uEnergy;
uniform float uAudio;
uniform float uDilation;
uniform float uBlink;
uniform vec2 uGaze;
uniform vec3 uBusCol;
uniform vec3 uRouterCol;
uniform vec3 uPlasmaCol;
uniform vec3 uVoidCol;
uniform float uLight;

const float TAU = 6.283185307;

float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.54;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = p * 2.07 + vec2(3.1, 11.7);
    a *= 0.48;
  }
  return v;
}

float periodicNoise(float angle, float cells, float radius) {
  float u = angle * cells / TAU;
  vec2 id = vec2(mod(floor(u), cells), floor(radius));
  vec2 nextId = vec2(mod(id.x + 1.0, cells), id.y);
  vec2 f = vec2(fract(u), fract(radius));
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(id), hash21(nextId), f.x),
    mix(hash21(id + vec2(0.0, 1.0)), hash21(nextId + vec2(0.0, 1.0)), f.x),
    f.y
  );
}

float pn(float a, float n, float y) { return periodicNoise(a, n, y) - 0.5; }
float bell(float x) { return exp(-x * x); }

// Anatomical fierce slanted almond eyelid opening (soft feathered darkness, NO neon border!)
float eyeSocket(vec2 p, float blink) {
  vec2 q = p;
  q.y -= q.x * 0.085;
  float halfW = 0.92;
  float nx = q.x / halfW;
  float openAmt = max(0.04, 1.0 - blink * 0.92);
  float arch = max(0.0, 1.0 - nx * nx);
  float upper = (0.41 * pow(arch, 0.72) + 0.025 * sin(nx * 2.0)) * openAmt;
  float lower = -(0.31 * pow(arch, 0.88)) * openAmt;
  return max(max(q.y - upper, lower - q.y), abs(q.x) - halfW);
}

// Delicate branching capillaries embedded deep inside the jet-black velvet sclera
float scleraCapillaries(vec2 rel, float irisR) {
  float r = length(rel);
  float a = atan(rel.y, rel.x + 1e-7);
  float x = a * 18.0 / TAU;
  float veins = 0.0;
  for (int i = -1; i <= 1; i++) {
    float k = floor(x) + float(i);
    vec2 id = vec2(mod(k, 18.0), 43.0);
    float v = r - irisR;
    if (v < -0.02) continue;
    float f = 0.14 + 0.24 * hash21(id + 4.0);
    float z = x - k - hash21(id) - 0.72 * (hash21(id + 2.0) - 0.5) * v;
    z += 0.42 * (fbm(vec2(id.x * 2.4, r * 7.0)) - 0.5) + 0.055 * pn(a, 62.0, r * 28.0);
    float branch = z + (v - f) * mix(-1.8, 1.8, hash21(id + 3.0)) + 0.08 * min(0.0, v - f) * pn(a, 18.0, r * 10.0);
    float taper = smoothstep(0.95, irisR + 0.02, r);
    veins += (bell(z / 0.015) * smoothstep(0.0, 0.12, v)
            + 0.58 * bell(branch / 0.011) * smoothstep(0.03, f, v) * (1.0 - smoothstep(f, f + 0.03, v))) * taper;
  }
  return clamp(veins, 0.0, 1.0);
}

void main() {
  vec2 aspect = vec2(uRes.x / max(1.0, uRes.y), 1.0);
  // Compact ~50% stage height with rich dark atmospheric void
  vec2 p = (vUv - 0.5) * aspect * 3.55;
  p.y -= 0.12; // lift subtly to balance clean FFT visualizer below

  // Whisper-soft deep socket ambient glow (NO harsh neon rings or stick veins!)
  float ap = eyeSocket(p, uBlink);
  float inEye = 1.0 - smoothstep(-0.048, 0.026, ap);

  vec3 bg = uVoidCol;
  float ambientGlow = exp(-dot(p * vec2(0.85, 1.35), p * vec2(0.85, 1.35)) * 1.45);
  float underBleed = exp(-pow(p.x / 0.48, 2.0)) * exp(-pow(max(0.0, -(p.y + 0.25)) / 0.42, 1.45)) * smoothstep(0.05, -0.25, p.y);
  vec3 col = bg + uBusCol * (ambientGlow * (0.055 + uEnergy * 0.05 + uAudio * 0.04) + underBleed * (0.09 + uEnergy * 0.08 + uAudio * 0.06));

  // Subtle dark anatomical eyelid specular crease strictly on top edge (zero bright football stroke!)
  vec2 topRef = p;
  topRef.y -= topRef.x * 0.085;
  float upperCrease = bell((ap + 0.008) / 0.016) * smoothstep(-0.06, 0.24, topRef.y) * smoothstep(0.92, 0.2, abs(p.x));
  col += mix(uBusCol, vec3(0.92, 0.90, 0.94), 0.45) * upperCrease * (0.14 + uEnergy * 0.12);

  if (inEye > 0.001) {
    // 1. Deep Jet-Black Velvet Sclera (#020205) with subtle 3D eyeball curvature shading
    vec2 sNorm = p / vec2(0.92, 0.48);
    float dome = sqrt(max(0.0, 1.0 - min(1.0, dot(sNorm, sNorm) * 0.72)));
    vec3 sclera = vec3(0.007, 0.006, 0.010) * (0.65 + 0.35 * dome);

    // Subtle anatomical shadow cast by overhanging upper eyelid
    float lidShadow = smoothstep(0.0, 0.14, -ap);
    sclera *= mix(0.28, 1.0, lidShadow);

    // Parallax iris shift following user cursor
    vec2 irisC = vec2(uGaze.x * 0.14, uGaze.y * 0.06 + 0.01);
    vec2 ip = p - irisC;
    float ir = length(ip);
    float ia = atan(ip.y, ip.x + 1e-7);
    float irisR = 0.295 + uAudio * 0.012;

    // 2. Delicate Organic FBM Capillaries nested softly in black sclera
    float cap = scleraCapillaries(ip, irisR);
    float capPulse = 0.78 + 0.22 * sin(uTime * 2.1 - ir * 9.0);
    sclera += mix(uBusCol, uRouterCol, 0.18) * cap * capPulse * (0.48 + uEnergy * 0.38 + uAudio * 0.32) * lidShadow;

    // Soft ambient bounce light cast onto sclera right around the glowing iris
    sclera += uBusCol * exp(-max(0.0, ir - irisR) * 6.5) * (0.24 + uEnergy * 0.20 + uAudio * 0.18) * lidShadow;

    // 3. Photorealistic High-Density Radial Iris Stroma (adapted from glsl-studies/animal/01)
    float dilation = clamp(uDilation, 0.0, 1.0);
    float pupilR = mix(0.082, 0.142, dilation) + 0.004 * pn(ia, 16.0, 1.0 + uTime * 0.35);
    float s = clamp((ir - pupilR) / max(0.001, irisR - pupilR), 0.0, 1.0);
    float t = s - 0.32 * dilation * s * (1.0 - s);
    float driftA = ia + uTime * (0.025 + uEnergy * 0.09);
    vec2 iUv = vec2(cos(driftA), sin(driftA)) * (0.35 + 0.65 * t);

    float broad = pn(driftA, 22.0, t * 3.0);
    float grain = fbm(iUv * 68.0) - 0.5;
    float b = driftA + 0.052 * broad + 0.022 * pn(driftA, 50.0, 6.0 * t);
    float y = t + 0.044 * pn(b, 64.0, t * 8.0);
    float collar = 0.26 + 0.16 * pn(driftA, 16.0, 0.5) + 0.085 * pn(b, 43.0, 2.0);
    float h = y - collar;

    float lace = bell(h * 34.0) + 0.45 * bell((h + 0.042 + 0.065 * broad) * 56.0);
    float strand = pn(b, 175.0, t * 5.0) + 0.52 * pn(b + 0.011 * broad, 320.0, 7.5 * y);
    float silk = pn(b + 0.005 * strand, 480.0, t * 11.0);
    float crypt = smoothstep(0.22, 0.72, fbm(vec2(b * 6.5, t * 11.0)) + 0.22 * grain);
    float ridge = clamp(0.42 + 0.68 * (strand + 0.46 * silk) + 0.58 * lace, 0.0, 1.85);

    vec3 deepIris = mix(vec3(0.03, 0.006, 0.008), uBusCol * 0.24, 0.65);
    vec3 midIris = mix(uBusCol * 0.88, uRouterCol * 1.05, smoothstep(0.06, 0.58, 1.0 - t));
    vec3 hotIris = mix(uRouterCol, uPlasmaCol, 0.52 + uEnergy * 0.3);

    vec3 irisCol = mix(deepIris, midIris, smoothstep(0.14, 0.92, ridge));
    irisCol = mix(irisCol, hotIris, clamp(lace * (0.52 + uAudio * 0.48 + uEnergy * 0.36), 0.0, 1.0));
    float innerCuff = bell((ir - pupilR - 0.012) * 32.0) * (0.52 + uEnergy * 0.58 + uAudio * 0.65);
    irisCol += mix(uPlasmaCol, vec3(1.0, 0.95, 0.92), 0.4) * innerCuff * 0.72;
    irisCol *= 0.82 + 0.28 * (1.0 - crypt);
    // Natural dark limbal rim dissolving cleanly into jet-black sclera
    irisCol *= 1.0 - 0.82 * smoothstep(0.72, 1.0, t + 0.035 * pn(ia, 110.0, t * 6.0));
    // Overhanging upper eyelid casts realistic shadow over top of iris
    irisCol *= mix(0.32, 1.0, lidShadow);

    // 4. Deep Jet-Black Pupil Core
    vec3 pupilCol = vec3(0.002, 0.002, 0.003);
    float corePin = exp(-ir * ir * 2600.0) * (0.28 + uEnergy * 0.6 + uAudio * 0.7);
    pupilCol += uPlasmaCol * corePin * 0.55;

    vec3 eyeCol = mix(sclera, irisCol, 1.0 - smoothstep(irisR - 0.016, irisR + 0.018, ir));
    eyeCol = mix(eyeCol, pupilCol, 1.0 - smoothstep(pupilR - 0.009, pupilR + 0.009, ir));

    // 5. Realistic Curved Wet Corneal Specular Window Reflections
    vec2 q = ip - vec2(-0.11, 0.11);
    float ca = cos(-0.44), sa = sin(-0.44);
    vec2 w = mat2(ca, -sa, sa, ca) * q;
    w.y += 2.2 * w.x * w.x;
    float glintBox = length(max(abs(w) - vec2(0.058, 0.022), 0.0)) - 0.008;
    float glint = (1.0 - smoothstep(-0.006, 0.012, glintBox)) * (0.72 + 0.25 * uEnergy);
    float glint2 = exp(-dot(ip - vec2(0.11, -0.09), ip - vec2(0.11, -0.09)) * 420.0) * 0.48;
    eyeCol += vec3(1.0, 0.98, 0.97) * (glint * 0.85 + glint2) * lidShadow;

    col = mix(col, eyeCol, inEye);
  }

  // Light theme adaptation
  if (uLight > 0.5) {
    float lum = clamp(dot(col, vec3(0.3, 0.5, 0.2)), 0.0, 1.0);
    col = mix(uVoidCol, col, smoothstep(0.03, 0.26, lum + inEye));
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

const EMBER_VERT = `
attribute float aSeed;
attribute float aSize;
varying float vAlpha;
uniform float uTime;
uniform float uEnergy;
uniform float uAudio;
uniform float uPixelRatio;
void main() {
  vec3 pos = position;
  float r = length(pos.xy);
  float a = atan(pos.y, pos.x) + uTime * (0.03 + aSeed * 0.06) * (1.0 + uEnergy * 1.8 + uAudio * 1.2);
  pos.x = cos(a) * r;
  pos.y = sin(a) * r;
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_PointSize = clamp(aSize * (0.8 + uAudio * 0.4 + uEnergy * 0.3) * uPixelRatio * (11.0 / max(2.0, -mv.z)), 1.0, 5.0);
  vAlpha = (0.12 + 0.28 * fract(aSeed * 9.3)) * (0.5 + uEnergy * 0.45 + uAudio * 0.35);
  gl_Position = projectionMatrix * mv;
}
`;

const EMBER_FRAG = `
precision highp float;
varying float vAlpha;
uniform vec3 uBusCol;
uniform vec3 uPlasmaCol;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  gl_FragColor = vec4(mix(uBusCol, uPlasmaCol, 0.28), exp(-d * d * 5.2) * vAlpha);
}
`;

export class OneEyeThreeEngine {
  private renderer: THREE.WebGLRenderer;
  private bgScene: THREE.Scene;
  private bgCam: THREE.OrthographicCamera;
  private eyeMat: THREE.ShaderMaterial;

  private fgScene: THREE.Scene;
  private fgCam: THREE.PerspectiveCamera;
  private emberMat: THREE.ShaderMaterial;
  private fftCrown: THREE.InstancedMesh;
  private fftMat: THREE.MeshBasicMaterial;
  private fftDummy = new THREE.Object3D();
  private fftHeights = new Float32Array(64);
  private fftCol = new THREE.Color();

  private anim = { dilation: 0.22, blink: 0.0, flare: 0.0 };
  private currentState: OneEyeState = 'idle';
  private timeSec = 0;
  private blinkTimer = 4.6;
  private busColor = new THREE.Color('#ff1e38');
  private routerColor = new THREE.Color('#ff5c38');
  private plasmaColor = new THREE.Color('#ff8e62');
  private voidColor = new THREE.Color('#040406');
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x040406, 1);

    this.bgScene = new THREE.Scene();
    this.bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const bgGeo = new THREE.PlaneGeometry(2, 2);
    this.eyeMat = new THREE.ShaderMaterial({
      vertexShader: EYE_VERT,
      fragmentShader: EYE_FRAG,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uRes: { value: new THREE.Vector2(w * dpr, h * dpr) },
        uTime: { value: 0 },
        uEnergy: { value: 0.05 },
        uAudio: { value: 0 },
        uDilation: { value: 0.22 },
        uBlink: { value: 0 },
        uGaze: { value: new THREE.Vector2(0, 0) },
        uBusCol: { value: new THREE.Color('#ff1e38') },
        uRouterCol: { value: new THREE.Color('#ff5c38') },
        uPlasmaCol: { value: new THREE.Color('#ff8e62') },
        uVoidCol: { value: new THREE.Color('#040406') },
        uLight: { value: 0 },
      },
    });
    this.bgScene.add(new THREE.Mesh(bgGeo, this.eyeMat));
    this.disposables.push(bgGeo, this.eyeMat);

    this.fgScene = new THREE.Scene();
    this.fgCam = new THREE.PerspectiveCamera(38, w / h, 0.1, 40);
    this.fgCam.position.set(0, 0, 7.6);

    const E_COUNT = 900;
    const rng = mulberry32(0x1337beef);
    const ePos = new Float32Array(E_COUNT * 3);
    const eSeed = new Float32Array(E_COUNT);
    const eSize = new Float32Array(E_COUNT);
    for (let i = 0; i < E_COUNT; i++) {
      const a = rng() * Math.PI * 2;
      const r = 2.15 + rng() * 2.2;
      ePos[i * 3] = Math.cos(a) * r * 1.15;
      ePos[i * 3 + 1] = Math.sin(a) * r * 0.72;
      ePos[i * 3 + 2] = (rng() - 0.5) * 1.4;
      eSeed[i] = rng();
      eSize[i] = 0.6 + rng() * 1.1;
    }
    const eGeo = new THREE.BufferGeometry();
    eGeo.setAttribute('position', new THREE.BufferAttribute(ePos, 3));
    eGeo.setAttribute('aSeed', new THREE.BufferAttribute(eSeed, 1));
    eGeo.setAttribute('aSize', new THREE.BufferAttribute(eSize, 1));
    this.emberMat = new THREE.ShaderMaterial({
      vertexShader: EMBER_VERT,
      fragmentShader: EMBER_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 0.05 },
        uAudio: { value: 0 },
        uPixelRatio: { value: dpr },
        uBusCol: { value: new THREE.Color('#ff1e38') },
        uPlasmaCol: { value: new THREE.Color('#ff8e62') },
      },
    });
    this.fgScene.add(new THREE.Points(eGeo, this.emberMat));
    this.disposables.push(eGeo, this.emberMat);

    // Clean 64-bar Audio FFT equalizer softly glowing below the eye
    const barGeo = new THREE.BoxGeometry(0.025, 1.0, 0.02);
    barGeo.translate(0, 0.5, 0);
    this.fftMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.fftCrown = new THREE.InstancedMesh(barGeo, this.fftMat, 64);
    for (let i = 0; i < 64; i++) {
      this.fftCol.set('#ff1e38');
      this.fftCrown.setColorAt(i, this.fftCol);
    }
    this.fgScene.add(this.fftCrown);
    this.disposables.push(barGeo, this.fftMat);
  }

  resize(width: number, height: number) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.eyeMat.uniforms.uRes.value.set(w * dpr, h * dpr);
    this.fgCam.aspect = w / h;
    this.fgCam.updateProjectionMatrix();
    this.emberMat.uniforms.uPixelRatio.value = dpr;
  }

  private applyState(next: OneEyeState) {
    if (next === this.currentState) return;
    this.currentState = next;
    gsap.killTweensOf(this.anim, 'dilation,flare');
    if (next === 'generating' || next === 'loading') {
      gsap.to(this.anim, { dilation: 0.55, flare: 1.0, duration: 0.28, ease: 'power3.out' });
    } else if (next === 'speaking') {
      gsap.to(this.anim, { dilation: 0.34, flare: 0.65, duration: 0.25, ease: 'power2.out' });
    } else if (next === 'listening') {
      gsap.to(this.anim, { dilation: 0.08, flare: 0.4, duration: 0.3, ease: 'power2.out' });
    } else {
      gsap.to(this.anim, { dilation: 0.22, flare: 0.0, duration: 0.55, ease: 'power2.out' });
    }
  }

  render(p: OneEyeFrameParams) {
    this.timeSec += p.dtSec;
    this.applyState(p.state);

    this.blinkTimer -= p.dtSec;
    if (this.blinkTimer <= 0) {
      this.blinkTimer = 4.8 + (Math.sin(this.timeSec * 3.7) * 0.5 + 0.5) * 3.4;
      gsap.to(this.anim, {
        blink: 1.0,
        duration: 0.085,
        ease: 'power2.in',
        onComplete: () => {
          gsap.to(this.anim, { blink: 0.0, duration: 0.14, ease: 'power2.out' });
        },
      });
    }

    this.busColor.set(p.state === 'fault' ? '#ff2442' : p.busHex);
    this.routerColor.set(p.routerHex);
    this.plasmaColor.set(p.plasmaHex);
    this.voidColor.set(p.voidHex);

    const isListening = p.audio.activeMode === 'listening' || p.state === 'listening';
    const isSpeaking = p.audio.activeMode === 'speaking' || p.state === 'speaking';
    const audioAmp = isListening ? p.audio.listeningLevel : isSpeaking ? p.audio.speakingLevel : 0;
    const energy = Math.max(p.genIntensity, this.anim.flare * 0.72, audioAmp * 0.9);
    const dil = Math.max(
      0.04,
      Math.min(0.95, this.anim.dilation + (isSpeaking ? p.audio.speakingLevel * 0.38 : 0) + (isListening ? -p.audio.listeningLevel * 0.1 : 0)),
    );

    this.eyeMat.uniforms.uTime.value = this.timeSec;
    this.eyeMat.uniforms.uEnergy.value = energy;
    this.eyeMat.uniforms.uAudio.value = audioAmp;
    this.eyeMat.uniforms.uDilation.value = dil;
    this.eyeMat.uniforms.uBlink.value = Math.max(this.anim.blink, p.state === 'generating' ? 0.12 : 0.0);
    this.eyeMat.uniforms.uGaze.value.set(p.mouseX * 0.85, p.mouseY * 0.7);
    this.eyeMat.uniforms.uBusCol.value.copy(this.busColor);
    this.eyeMat.uniforms.uRouterCol.value.copy(this.routerColor);
    this.eyeMat.uniforms.uPlasmaCol.value.copy(this.plasmaColor);
    this.eyeMat.uniforms.uVoidCol.value.copy(this.voidColor);
    this.eyeMat.uniforms.uLight.value = p.lightMode ? 1.0 : 0.0;

    this.emberMat.uniforms.uTime.value = this.timeSec;
    this.emberMat.uniforms.uEnergy.value = energy;
    this.emberMat.uniforms.uAudio.value = audioAmp;
    this.emberMat.uniforms.uBusCol.value.copy(this.busColor);
    this.emberMat.uniforms.uPlasmaCol.value.copy(this.plasmaColor);

    const fftArr = isListening ? p.audio.micFft : p.audio.ttsFft;
    const spanW = 4.3;
    for (let i = 0; i < 64; i++) {
      const bin = i < 32 ? 31 - i : i - 32;
      const v = fftArr[bin] ?? 0;
      const idle = 0.03 + 0.015 * Math.sin(this.timeSec * 2.2 + i * 0.35);
      const genBar = p.genIntensity * (0.05 + 0.14 * Math.abs(Math.sin(this.timeSec * 7.2 + i * 0.42)));
      const h = Math.max(0.025, idle + v * 0.44 + genBar);
      this.fftHeights[i] = this.fftHeights[i] * 0.56 + h * 0.44;
      const x = ((i / 63) - 0.5) * spanW;
      const edgeTaper = 1.0 - Math.pow(Math.abs((i / 63) * 2 - 1), 2.2);
      this.fftDummy.position.set(x, -1.55, 0);
      this.fftDummy.rotation.set(0, 0, 0);
      this.fftDummy.scale.set(1, this.fftHeights[i] * (0.45 + 0.55 * edgeTaper), 1);
      this.fftDummy.updateMatrix();
      this.fftCrown.setMatrixAt(i, this.fftDummy.matrix);
      this.fftCol.copy(this.busColor).lerp(this.plasmaColor, Math.min(1, v * 1.15 + energy * 0.35));
      this.fftCrown.setColorAt(i, this.fftCol);
    }
    this.fftCrown.instanceMatrix.needsUpdate = true;
    if (this.fftCrown.instanceColor) this.fftCrown.instanceColor.needsUpdate = true;

    this.renderer.clear();
    this.renderer.render(this.bgScene, this.bgCam);
    this.renderer.clearDepth();
    this.renderer.render(this.fgScene, this.fgCam);
  }

  dispose() {
    gsap.killTweensOf(this.anim);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.renderer.dispose();
  }
}
