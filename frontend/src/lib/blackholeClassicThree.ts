/**
 * BLACKHOLE CLASSIC — Fiery Interstellar Event Horizon & Machined Arc Reactor Coils.
 *
 * Restored Sprint 9 fan-favorite silhouette with proper framing (zero white-out,
 * zero clipping, true obsidian void around the reactor).
 */
import * as THREE from 'three';
import gsap from 'gsap';
import type { AudioLevelRef } from './audioEngine';
import type { OneEyeState } from './oneEyeThree';

export interface BlackholeArcParams {
  dtSec: number;
  state: OneEyeState;
  genIntensity: number;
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

const HORIZON_VERT = `
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mv.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}
`;

const HORIZON_FRAG = `
precision highp float;
varying vec3 vNormalView;
varying vec3 vViewPos;
uniform float uTime;
uniform float uEnergy;
uniform float uAudio;
uniform vec3 uBusCol;
uniform vec3 uPlasmaCol;
void main() {
  vec3 V = normalize(vViewPos);
  float ndv = clamp(dot(normalize(vNormalView), V), 0.0, 1.0);
  float photonRing = exp(-pow((ndv - 0.11) / 0.055, 2.0));
  float outerRim = pow(1.0 - ndv, 4.6);
  float doppler = 0.72 + 0.52 * smoothstep(-0.85, 0.85, -vNormalView.x);
  vec3 ringCol = mix(uBusCol, uPlasmaCol, smoothstep(0.08, 0.75, outerRim));
  ringCol = mix(ringCol, vec3(1.0, 0.96, 0.90), photonRing * 0.55);
  vec3 col = ringCol * (photonRing * 1.15 + outerRim * 0.62) * doppler * (0.9 + uEnergy * 0.55 + uAudio * 0.45);
  col *= smoothstep(0.32, 0.04, ndv);
  gl_FragColor = vec4(col, 1.0);
}
`;

const DISC_VERT = `
varying vec2 vLocal;
void main() {
  vLocal = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const DISC_FRAG = `
precision highp float;
varying vec2 vLocal;
uniform float uTime;
uniform float uEnergy;
uniform float uAudio;
uniform vec3 uBusCol;
uniform vec3 uRouterCol;
uniform vec3 uPlasmaCol;
float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 41.7);
  return fract(p.x * p.y);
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
void main() {
  float r = length(vLocal);
  float a = atan(vLocal.y, vLocal.x);
  if (r < 1.05 || r > 2.85) discard;
  float omega = (1.6 + uEnergy * 3.2 + uAudio * 1.8) / pow(r, 1.32);
  float shearA = a + uTime * omega + r * 3.1;
  float band = 0.5 + 0.5 * sin(r * 16.0 + shearA * 2.0);
  float turb = noise2(vec2(shearA * 3.5, r * 10.0 - uTime * 1.4));
  float inner = exp(-pow((r - 1.14) / 0.14, 2.0));
  float fade = smoothstep(1.05, 1.18, r) * smoothstep(2.85, 1.9, r);
  float doppler = 0.58 + 0.72 * smoothstep(-2.4, 2.4, -vLocal.x);
  vec3 c = mix(uBusCol * 0.58, uRouterCol * 1.1, clamp(turb * 0.8 + inner * 0.5, 0.0, 1.0));
  c = mix(c, uPlasmaCol, smoothstep(0.45, 0.95, inner + turb * 0.25));
  c = mix(c, vec3(1.0, 0.95, 0.88), inner * 0.45);
  float alpha = clamp((0.3 + 0.6 * band * turb + inner * 0.85) * fade * (0.62 + uEnergy * 0.35 + uAudio * 0.25), 0.0, 0.9);
  gl_FragColor = vec4(c * doppler, alpha);
}
`;

const PART_VERT = `
attribute float aRadius;
attribute float aAngle;
attribute float aHeight;
attribute float aSpeed;
attribute float aSize;
varying float vHeat;
varying float vAlpha;
uniform float uTime;
uniform float uEnergy;
uniform float uAudio;
uniform float uPixelRatio;
void main() {
  float omega = aSpeed * (1.0 + uEnergy * 2.8 + uAudio * 1.8) / pow(max(1.08, aRadius), 1.32);
  float ang = aAngle + uTime * omega;
  vec3 pos = vec3(cos(ang) * aRadius, sin(ang) * aRadius, aHeight * (1.0 + uAudio * 0.5));
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_PointSize = clamp(aSize * (0.9 + uAudio * 0.55) * uPixelRatio * (14.0 / max(1.8, -mv.z)), 1.0, 9.0);
  vHeat = clamp(1.0 - (aRadius - 1.1) / 2.2, 0.0, 1.0);
  vAlpha = 0.3 + 0.52 * vHeat;
  gl_Position = projectionMatrix * mv;
}
`;

const PART_FRAG = `
precision highp float;
varying float vHeat;
varying float vAlpha;
uniform vec3 uBusCol;
uniform vec3 uPlasmaCol;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  gl_FragColor = vec4(mix(uBusCol, uPlasmaCol, vHeat), exp(-d * d * 4.5) * vAlpha);
}
`;

export class BlackholeClassicEngine {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private rootGroup: THREE.Group;
  private discGroup: THREE.Group;
  private coilGroup: THREE.Group;
  private horizonMat: THREE.ShaderMaterial;
  private discMat: THREE.ShaderMaterial;
  private partMat: THREE.ShaderMaterial;
  private coilEdgeMat: THREE.LineBasicMaterial;
  private coilGlowMats: THREE.MeshBasicMaterial[] = [];
  private fftRing: THREE.InstancedMesh;
  private fftDummy = new THREE.Object3D();
  private fftHeights = new Float32Array(64);
  private fftCol = new THREE.Color();
  private anim = { camZ: 8.6, speedMult: 1.0, flare: 0.0 };
  private currentState: OneEyeState = 'idle';
  private timeSec = 0;
  private spin = 0;
  private busColor = new THREE.Color('#ff1e38');
  private routerColor = new THREE.Color('#ff5c38');
  private plasmaColor = new THREE.Color('#ff8e62');
  private voidColor = new THREE.Color('#040406');
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.renderer.setClearColor(0x040406, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, Math.max(1, width) / Math.max(1, height), 0.1, 60);
    this.camera.position.set(0, 0.1, 8.6);
    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    const amb = new THREE.AmbientLight(0x181922, 1.0);
    const rim = new THREE.DirectionalLight(0xd4dae4, 0.85);
    rim.position.set(-2.5, 3.0, 4.0);
    this.scene.add(amb, rim);

    const hGeo = new THREE.SphereGeometry(0.95, 52, 52);
    this.horizonMat = new THREE.ShaderMaterial({
      vertexShader: HORIZON_VERT,
      fragmentShader: HORIZON_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 0.08 },
        uAudio: { value: 0 },
        uBusCol: { value: new THREE.Color('#ff1e38') },
        uPlasmaCol: { value: new THREE.Color('#ff8e62') },
      },
    });
    this.rootGroup.add(new THREE.Mesh(hGeo, this.horizonMat));
    this.disposables.push(hGeo, this.horizonMat);

    this.discGroup = new THREE.Group();
    this.discGroup.rotation.set(1.18, 0, -0.18);
    this.rootGroup.add(this.discGroup);

    const dGeo = new THREE.RingGeometry(1.05, 2.85, 96, 16);
    this.discMat = new THREE.ShaderMaterial({
      vertexShader: DISC_VERT,
      fragmentShader: DISC_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 0.08 },
        uAudio: { value: 0 },
        uBusCol: { value: new THREE.Color('#ff1e38') },
        uRouterCol: { value: new THREE.Color('#ff5c38') },
        uPlasmaCol: { value: new THREE.Color('#ff8e62') },
      },
    });
    this.discGroup.add(new THREE.Mesh(dGeo, this.discMat));
    this.disposables.push(dGeo, this.discMat);

    const P_COUNT = 5200;
    const rng = mulberry32(0x9b1ac401);
    const pDummy = new Float32Array(P_COUNT * 3);
    const pRad = new Float32Array(P_COUNT);
    const pAng = new Float32Array(P_COUNT);
    const pH = new Float32Array(P_COUNT);
    const pSpd = new Float32Array(P_COUNT);
    const pSz = new Float32Array(P_COUNT);
    for (let i = 0; i < P_COUNT; i++) {
      pRad[i] = 1.12 + Math.pow(rng(), 1.35) * 2.15;
      pAng[i] = rng() * Math.PI * 2;
      pH[i] = (rng() - 0.5) * 0.14;
      pSpd[i] = 0.72 + rng() * 0.65;
      pSz[i] = 0.75 + rng() * 1.45;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pDummy, 3));
    pGeo.setAttribute('aRadius', new THREE.BufferAttribute(pRad, 1));
    pGeo.setAttribute('aAngle', new THREE.BufferAttribute(pAng, 1));
    pGeo.setAttribute('aHeight', new THREE.BufferAttribute(pH, 1));
    pGeo.setAttribute('aSpeed', new THREE.BufferAttribute(pSpd, 1));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSz, 1));
    this.partMat = new THREE.ShaderMaterial({
      vertexShader: PART_VERT,
      fragmentShader: PART_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 0.08 },
        uAudio: { value: 0 },
        uPixelRatio: { value: dpr },
        uBusCol: { value: new THREE.Color('#ff1e38') },
        uPlasmaCol: { value: new THREE.Color('#ff8e62') },
      },
    });
    this.discGroup.add(new THREE.Points(pGeo, this.partMat));
    this.disposables.push(pGeo, this.partMat);

    // 12 Machined Obsidian-Titanium Arc Reactor Toroidal Coils
    this.coilGroup = new THREE.Group();
    this.coilGroup.rotation.x = 0.24;
    const coilGeo = new THREE.BoxGeometry(0.18, 0.36, 0.12);
    const edgeGeo = new THREE.EdgesGeometry(coilGeo);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0b0c12, metalness: 0.92, roughness: 0.28 });
    this.coilEdgeMat = new THREE.LineBasicMaterial({ color: 0xff1e38, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
    const stripGeo = new THREE.BoxGeometry(0.045, 0.28, 0.13);
    this.disposables.push(coilGeo, edgeGeo, bodyMat, this.coilEdgeMat, stripGeo);
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const g = new THREE.Group();
      g.position.set(Math.cos(ang) * 2.15, Math.sin(ang) * 2.15, 0);
      g.rotation.z = ang + Math.PI / 2;
      const gMat = new THREE.MeshBasicMaterial({ color: 0xff5c38, transparent: true, opacity: 0.65 });
      this.coilGlowMats.push(gMat);
      this.disposables.push(gMat);
      g.add(new THREE.Mesh(coilGeo, bodyMat), new THREE.LineSegments(edgeGeo, this.coilEdgeMat), new THREE.Mesh(stripGeo, gMat));
      this.coilGroup.add(g);
    }
    this.rootGroup.add(this.coilGroup);

    const barGeo = new THREE.BoxGeometry(0.026, 1.0, 0.028);
    barGeo.translate(0, 0.5, 0);
    const fMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.82, blending: THREE.AdditiveBlending, depthWrite: false });
    this.fftRing = new THREE.InstancedMesh(barGeo, fMat, 64);
    for (let i = 0; i < 64; i++) {
      this.fftCol.set('#ff1e38');
      this.fftRing.setColorAt(i, this.fftCol);
    }
    this.rootGroup.add(this.fftRing);
    this.disposables.push(barGeo, fMat);
  }

  resize(width: number, height: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.camera.aspect = Math.max(1, width) / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.partMat.uniforms.uPixelRatio.value = dpr;
  }

  private applyState(next: OneEyeState) {
    if (next === this.currentState) return;
    this.currentState = next;
    gsap.killTweensOf(this.anim);
    if (next === 'generating' || next === 'loading') gsap.to(this.anim, { camZ: 7.7, speedMult: 3.0, flare: 1.0, duration: 0.4 });
    else if (next === 'speaking') gsap.to(this.anim, { camZ: 8.1, speedMult: 2.0, flare: 0.65, duration: 0.35 });
    else if (next === 'listening') gsap.to(this.anim, { camZ: 8.2, speedMult: 1.5, flare: 0.4, duration: 0.35 });
    else gsap.to(this.anim, { camZ: 8.6, speedMult: 1.0, flare: 0.0, duration: 0.6 });
  }

  render(p: BlackholeArcParams) {
    this.timeSec += p.dtSec;
    this.applyState(p.state);
    this.busColor.set(p.state === 'fault' ? '#ff2442' : p.busHex);
    this.routerColor.set(p.routerHex);
    this.plasmaColor.set(p.plasmaHex);
    this.voidColor.set(p.voidHex);
    this.renderer.setClearColor(this.voidColor, 1);

    const isListening = p.audio.activeMode === 'listening' || p.state === 'listening';
    const isSpeaking = p.audio.activeMode === 'speaking' || p.state === 'speaking';
    const audioAmp = isListening ? p.audio.listeningLevel : isSpeaking ? p.audio.speakingLevel : 0;
    const energy = Math.max(p.genIntensity, this.anim.flare * 0.72, audioAmp * 0.9);
    this.spin += p.dtSec * (0.16 + energy * 0.8) * this.anim.speedMult;

    for (const m of [this.horizonMat, this.discMat, this.partMat]) {
      m.uniforms.uTime.value = this.timeSec;
      m.uniforms.uEnergy.value = energy;
      m.uniforms.uAudio.value = audioAmp;
      m.uniforms.uBusCol.value.copy(this.busColor);
      m.uniforms.uPlasmaCol.value.copy(this.plasmaColor);
    }
    this.discMat.uniforms.uRouterCol.value.copy(this.routerColor);

    this.coilGroup.rotation.z = -this.spin * 0.35;
    this.coilEdgeMat.color.copy(this.busColor);
    for (let i = 0; i < this.coilGlowMats.length; i++) {
      const wave = 0.45 + 0.55 * Math.sin(this.timeSec * (2.2 + energy * 4.5) - i * 0.52);
      this.coilGlowMats[i].color.copy(wave > 0.76 ? this.plasmaColor : this.routerColor);
      this.coilGlowMats[i].opacity = 0.3 + wave * (0.38 + energy * 0.28);
    }

    const fftArr = isListening ? p.audio.micFft : p.audio.ttsFft;
    for (let i = 0; i < 64; i++) {
      const bin = i < 32 ? i : 63 - i;
      const v = fftArr[bin] ?? 0;
      const h = Math.max(0.035, 0.04 + v * 0.58 + p.genIntensity * 0.14 * Math.abs(Math.sin(this.timeSec * 6.5 + i * 0.5)));
      this.fftHeights[i] = this.fftHeights[i] * 0.56 + h * 0.44;
      const ang = (i / 64) * Math.PI * 2 + this.spin * 0.14;
      this.fftDummy.position.set(Math.cos(ang) * 2.52, Math.sin(ang) * 2.52, 0);
      this.fftDummy.rotation.set(0, 0, ang - Math.PI / 2);
      this.fftDummy.scale.set(1, this.fftHeights[i], 1);
      this.fftDummy.updateMatrix();
      this.fftRing.setMatrixAt(i, this.fftDummy.matrix);
      this.fftCol.copy(this.busColor).lerp(this.plasmaColor, Math.min(1, v * 1.15 + energy * 0.35));
      this.fftRing.setColorAt(i, this.fftCol);
    }
    this.fftRing.instanceMatrix.needsUpdate = true;
    if (this.fftRing.instanceColor) this.fftRing.instanceColor.needsUpdate = true;

    this.rootGroup.rotation.y += (p.mouseX * 0.32 - this.rootGroup.rotation.y) * Math.min(1, p.dtSec * 5);
    this.rootGroup.rotation.x += (-p.mouseY * 0.2 - this.rootGroup.rotation.x) * Math.min(1, p.dtSec * 5);
    this.camera.position.z += (this.anim.camZ - this.camera.position.z) * Math.min(1, p.dtSec * 4);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    gsap.killTweensOf(this.anim);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.renderer.dispose();
  }
}
