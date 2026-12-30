import * as THREE from 'three';
import { roadToWorld, worldToRoad } from './FarolRoad';

/**
 * Big swells that hit the cliff beside the first sea-side bend of Estrada do Farol: the edge starts to steam and
 * rumble, white water shoots up behind the sky-deck, arcs over the road, falls as mist and leaves the asphalt
 * wet for a while. Riding through the curtain pays a small bonus; it never slows anybody down.
 *
 * All motion is computed in the vertex shader from one clock. A burst costs one instanced draw plus the wet
 * patch, and nothing is drawn between bursts.
 */

export type FarolWaveBurstQuality = 'high' | 'medium' | 'low';

export interface FarolWaveBurstOptions {
  scene: THREE.Scene;
  sampleGroundY: (x: number, z: number) => number;
  quality: FarolWaveBurstQuality;
  /** The build-up begins; the wave breaks `leadSec` later. `nearness` is 0 (far away) to 1 (right there). */
  onBuildUp?: (leadSec: number, nearness: number, scale: number) => void;
  /** The skater rides through the falling water. At most once per burst. */
  onShower?: () => void;
}

export interface FarolWaveBurstUpdateOptions {
  isActive: boolean;
  isBailing: boolean;
  isNight: boolean;
  /** 0..1 from the monster swell cycle; bursts get bigger and more frequent */
  swellIntensity: number;
}

export interface FarolWaveBurstHandle {
  group: THREE.Group;
  update: (dt: number, skaterPos: THREE.Vector3, opts: FarolWaveBurstUpdateOptions) => void;
  setQuality: (quality: FarolWaveBurstQuality) => void;
  /** Starts the build-up now (tests, screenshots) */
  trigger: () => void;
  /** Seconds relative to the impact, null between bursts */
  getBurstTime: () => number | null;
  resetSession: () => void;
  dispose: () => void;
}

/** Road coordinates of the stretch that gets wet. */
export const FAROL_WAVE_ZONE = { s0: -71, s1: -58, dReach: 8 } as const;

const COUNTS: Record<FarolWaveBurstQuality, number> = { high: 760, medium: 440, low: 200 };
const MAX_COUNT = COUNTS.high;

const BUILD_SEC = 2.2;
const BURST_SEC = 4.4;
/** Water is over the road between these two moments after the impact */
const SHOWER_FROM = 0.35;
const SHOWER_TO = 2.0;
const DRY_SEC = 9;

const MIN_PAUSE = 12;
const MAX_PAUSE = 18;
const RUSH_MIN_PAUSE = 6;
const RUSH_MAX_PAUSE = 9;
/** A swell that is due waits up to MAX_PAUSE for a rider in this stretch, so he meets it on the way down */
const APPROACH_S0 = -112;
const APPROACH_S1 = -91;

const smooth = (a: number, b: number, x: number): number => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

/** Left half: ragged puff of foam. Right half: cluster of drops and short threads. White with alpha. */
function createWaterAtlas(rand: () => number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size * 2;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const blob = (x: number, y: number, r: number, a: number): void => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.5, `rgba(255,255,255,${a * 0.42})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    const c = size / 2;
    for (let i = 0; i < 90; i++) {
      const a = rand() * Math.PI * 2;
      const q = Math.pow(rand(), 0.7) * 78;
      blob(c + Math.cos(a) * q, c + Math.sin(a) * q, 14 + rand() * 30, 0.05 + rand() * 0.13);
    }
    for (let i = 0; i < 240; i++) {
      const a = rand() * Math.PI * 2;
      const q = Math.pow(rand(), 0.6) * 104;
      blob(c + Math.cos(a) * q, c + Math.sin(a) * q, 1.5 + rand() * 3.5, 0.18 + rand() * 0.35);
    }
    for (let i = 0; i < 230; i++) {
      const a = rand() * Math.PI * 2;
      const q = Math.pow(rand(), 0.85) * 112;
      const x = size + c + Math.cos(a) * q * 0.62;
      const y = c + Math.sin(a) * q;
      const r = 1.6 + Math.pow(rand(), 3) * 7;
      blob(x, y, r, 0.55 + rand() * 0.4);
      if (rand() < 0.35) for (let k = 1; k < 5; k++) blob(x + (rand() - 0.5) * 2, y + k * r * 0.8, r * (1 - k * 0.17), 0.4);
    }
    for (let i = 0; i < 26; i++) blob(size + c + (rand() - 0.5) * 70, c + (rand() - 0.5) * 130, 14 + rand() * 20, 0.12);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

const WATER_VERTEX = /* glsl */ `
  #include <fog_pars_vertex>
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute vec4 aMotion; // birth, flight time, arc height, size
  attribute vec4 aLook;   // kind (0 mist, 1 drops), seed, alpha, life after landing
  uniform float uClock;
  uniform float uScale;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vShade;
  varying float vHeight;

  vec3 path(float x) {
    float e = 1.0 - pow(max(0.0, 1.0 - x), 1.35);
    vec3 p = mix(aStart, aEnd, e);
    p.y += aMotion.z * uScale * 4.0 * e * (1.0 - e);
    return p;
  }

  void main() {
    float t = uClock - aMotion.x;
    float flight = aMotion.y * mix(1.0, sqrt(uScale), 0.8);
    float life = flight + aLook.w;
    float kind = aLook.x;
    float x = clamp(t / flight, 0.0, 1.0);
    float after = max(0.0, t - flight);
    vec3 p = path(x);

    float grow = mix(0.55 + 1.25 * smoothstep(0.0, life, t), 0.8 + 0.5 * x, kind);
    float size = aMotion.w * grow * mix(1.0, uScale, 0.5);
    p.y += after * mix(-0.35, 0.0, kind) + size * 0.22 * (1.0 - kind);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    // Drops stretch along their flight, puffs turn slowly
    vec3 vel = (modelViewMatrix * vec4(path(min(1.0, x + 0.04)) - path(max(0.0, x - 0.04)), 0.0)).xyz;
    vec2 dir = normalize(vel.xy + vec2(1e-4, 1e-4));
    float ang = aLook.y * 6.283 + (aLook.y - 0.5) * t * 0.9;
    vec2 axisY = mix(vec2(sin(ang), cos(ang)), -dir, kind);
    vec2 axisX = vec2(axisY.y, -axisY.x);
    float stretch = mix(1.0, 1.0 + min(1.6, length(vel.xy) * 0.9), kind);
    float visible = step(0.0, t) * step(t, life);
    vec2 corner = (axisX * position.x + axisY * position.y * stretch) * size * visible;
    mv.xy += corner;
    // Height of this corner above the landing spot, to fade out softly where the quad cuts the road
    vHeight = p.y + dot(vec3(viewMatrix[1]), vec3(corner, 0.0)) - aEnd.y;

    float fadeIn = smoothstep(0.0, mix(0.22, 0.06, kind), t);
    float fadeOut = 1.0 - smoothstep(mix(0.35, 0.7, kind) * life, life, t);
    // No white-out when a puff drifts through the camera
    float nearFade = smoothstep(0.8, 3.5, -mv.z);
    vAlpha = aLook.z * fadeIn * fadeOut * nearFade * visible;
    vShade = 0.80 + 0.32 * smoothstep(0.1, 0.9, fract(aLook.y * 7.31)) - 0.10 * x;
    vUv = vec2((uv.x + kind) * 0.5, uv.y);
    vec4 mvPosition = mv;
    gl_Position = projectionMatrix * mv;
    #include <fog_vertex>
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  #include <fog_pars_fragment>
  uniform sampler2D uMap;
  uniform vec3 uLight;
  uniform vec3 uDark;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vShade;
  varying float vHeight;
  void main() {
    float a = texture2D(uMap, vUv).a;
    float alpha = a * vAlpha * smoothstep(-0.05, 1.1, vHeight);
    if (alpha < 0.006) discard;
    // Dense water is bright, thin spray takes the colour of the air behind it
    vec3 col = mix(uDark, uLight, smoothstep(0.05, 0.75, a)) * vShade;
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export function createFarolWaveBurst(options: FarolWaveBurstOptions): FarolWaveBurstHandle {
  const { scene, sampleGroundY, onBuildUp, onShower } = options;
  const group = new THREE.Group();
  group.name = 'Farol_WaveBurst';
  scene.add(group);

  let seed = 4711;
  const rand = (): number => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  const range = (a: number, b: number): number => a + rand() * (b - a);

  const { s0, s1 } = FAROL_WAVE_ZONE;
  const sMid = (s0 + s1) / 2;
  const sHalf = (s1 - s0) / 2;
  const point = (s: number, d: number, lift: number, out: Float32Array, i: number): void => {
    const p = roadToWorld(s, d);
    out[i * 3] = p.x;
    out[i * 3 + 1] = sampleGroundY(p.x, p.z) + lift;
    out[i * 3 + 2] = p.z;
  };

  // --- White water ---------------------------------------------------------
  const quad = new THREE.PlaneGeometry(1, 1);
  const waterGeo = new THREE.InstancedBufferGeometry();
  waterGeo.index = quad.index;
  waterGeo.setAttribute('position', quad.attributes.position);
  waterGeo.setAttribute('uv', quad.attributes.uv);
  const starts = new Float32Array(MAX_COUNT * 3);
  const ends = new Float32Array(MAX_COUNT * 3);
  const motion = new Float32Array(MAX_COUNT * 4);
  const look = new Float32Array(MAX_COUNT * 4);
  for (let i = 0; i < MAX_COUNT; i++) {
    // Every prefix of the list has the same mix, so a lower quality just draws fewer
    const isMist = i % 5 === 0;
    const isBuildUp = i % 9 === 4;
    // Centre-heavy along the edge: a peak, not a wall
    const across = (rand() + rand() - 1) * (isBuildUp ? 0.8 : 1);
    const s = sMid + across * sHalf;
    const peak = 1 - 0.5 * Math.abs(across);
    let birth: number;
    let flight: number;
    let arc: number;
    let size: number;
    if (isBuildUp) {
      // Spray licking over the edge while the swell runs in
      birth = -range(0.1, BUILD_SEC - 0.4);
      flight = range(0.6, 0.95);
      arc = range(0.8, 2.6) * (1 + birth / (2 * BUILD_SEC));
      size = isMist ? range(1.4, 2.2) : range(0.7, 1.3);
      point(s, -12.5 + range(-0.8, 0.8), 0.2, starts, i);
      point(s + range(-0.6, 0.6), range(-11.5, -9), 0, ends, i);
    } else {
      // Two surges: the tall jet, then the body of water behind it
      const second = rand() < 0.4;
      birth = second ? range(0.3, 0.85) : range(0, 0.3);
      flight = range(1.05, 1.65);
      arc = (second ? range(3.2, 5.8) : range(4.8, 8.2)) * peak;
      size = isMist ? range(2.6, 4.4) : range(1.0, 2.3);
      point(s, -12.5 + range(-1, 1), -0.4, starts, i);
      point(s + range(-1.6, 1.6), -9 + Math.pow(rand(), 0.75) * 15.5, 0, ends, i);
    }
    motion.set([birth, flight, arc, size], i * 4);
    look.set(
      [isMist ? 0 : 1, rand(), isMist ? range(0.32, 0.55) : range(0.6, 0.95), isMist ? range(0.6, 1.5) : 0.12],
      i * 4
    );
  }
  waterGeo.setAttribute('aStart', new THREE.InstancedBufferAttribute(starts, 3));
  waterGeo.setAttribute('aEnd', new THREE.InstancedBufferAttribute(ends, 3));
  waterGeo.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motion, 4));
  waterGeo.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
  const mid = roadToWorld(sMid, -5);
  waterGeo.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(mid.x, sampleGroundY(mid.x, mid.z) + 3, mid.z),
    18
  );

  const waterTex = createWaterAtlas(rand);
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uMap: { value: null },
        uClock: { value: 0 },
        uScale: { value: 1 },
        uLight: { value: new THREE.Color() },
        uDark: { value: new THREE.Color() },
      },
    ]),
    vertexShader: WATER_VERTEX,
    fragmentShader: WATER_FRAGMENT,
  });
  waterMat.uniforms.uMap.value = waterTex;
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.renderOrder = 6;
  water.visible = false;
  group.add(water);

  // --- Wet asphalt ---------------------------------------------------------
  const wetPos: number[] = [];
  const wetUv: number[] = [];
  const wetIdx: number[] = [];
  const nS = 28;
  const nD = 16;
  for (let i = 0; i <= nS; i++) {
    for (let j = 0; j <= nD; j++) {
      const p = roadToWorld(s0 - 0.5 + ((s1 - s0 + 1) * i) / nS, -5.9 + (11.8 * j) / nD);
      wetPos.push(p.x, sampleGroundY(p.x, p.z) + 0.018, p.z);
      wetUv.push(i / nS, j / nD);
      if (i < nS && j < nD) {
        const q = i * (nD + 1) + j;
        wetIdx.push(q, q + 1, q + nD + 1, q + 1, q + nD + 2, q + nD + 1);
      }
    }
  }
  const wetGeo = new THREE.BufferGeometry();
  wetGeo.setAttribute('position', new THREE.Float32BufferAttribute(wetPos, 3));
  wetGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wetUv, 2));
  wetGeo.setIndex(wetIdx);
  const wetMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.DoubleSide,
    uniforms: { uWet: { value: 0 }, uSheen: { value: new THREE.Color() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vWorld = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWet;
      uniform vec3 uSheen;
      varying vec2 vUv;
      varying vec3 vWorld;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        float n = noise(vWorld.xz * 0.9) * 0.55 + noise(vWorld.xz * 2.7) * 0.3 + noise(vWorld.xz * 9.0) * 0.15;
        vec2 e = abs(vUv - 0.5) * 2.0;
        float edge = (1.0 - smoothstep(0.35, 1.0, e.x)) * (1.0 - smoothstep(0.8, 1.0, e.y));
        // Dries from the rim and in patches
        float wet = smoothstep(0.0, 0.28, edge * (0.45 + n) - (1.0 - uWet) * 1.2);
        if (wet < 0.01) discard;
        vec3 v = normalize(cameraPosition - vWorld);
        float glance = pow(1.0 - clamp(v.y, 0.0, 1.0), 4.0);
        gl_FragColor = vec4(mix(vec3(0.006, 0.009, 0.012), uSheen, glance * 0.55 * smoothstep(0.4, 0.75, n)), wet * 0.62);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const wetMesh = new THREE.Mesh(wetGeo, wetMat);
  wetMesh.renderOrder = 1;
  wetMesh.visible = false;
  group.add(wetMesh);

  // --- State ---------------------------------------------------------------
  let disposed = false;
  /** Seconds relative to the impact while a burst runs */
  let clock = 0;
  let bursting = false;
  let pauseTimer = MIN_PAUSE;
  let pauseLimit = MAX_PAUSE;
  let wetness = 0;
  let showered = false;
  let isNight: boolean | null = null;
  const road = { s: 0, d: 0 };

  const setQuality = (quality: FarolWaveBurstQuality): void => {
    waterGeo.instanceCount = COUNTS[quality];
  };
  setQuality(options.quality);

  const syncMood = (night: boolean): void => {
    if (night === isNight) return;
    isNight = night;
    // Moonlit foam at night: clearly brighter than the sky, far from white
    waterMat.uniforms.uLight.value.setRGB(...((night ? [0.17, 0.23, 0.33] : [0.92, 0.97, 1.0]) as [number, number, number]));
    waterMat.uniforms.uDark.value.setRGB(...((night ? [0.05, 0.08, 0.125] : [0.42, 0.5, 0.56]) as [number, number, number]));
    wetMat.uniforms.uSheen.value.setRGB(...((night ? [0.05, 0.075, 0.12] : [0.42, 0.47, 0.52]) as [number, number, number]));
  };

  const begin = (swell: number): void => {
    bursting = true;
    showered = false;
    clock = -BUILD_SEC;
    waterMat.uniforms.uScale.value = 1 + 0.35 * swell + 0.12 * (Math.random() - 0.5);
    const rush = swell > 0.5;
    pauseTimer = 0;
    pauseLimit = rush
      ? RUSH_MIN_PAUSE + Math.random() * (RUSH_MAX_PAUSE - RUSH_MIN_PAUSE)
      : MAX_PAUSE;
  };

  return {
    group,
    setQuality,
    trigger: () => {
      begin(0);
    },
    getBurstTime: () => (bursting ? clock : null),
    update: (dt, skaterPos, opts) => {
      if (disposed) return;
      syncMood(opts.isNight);
      worldToRoad(skaterPos.x, skaterPos.z, road);
      const { s, d } = road;

      if (!bursting && opts.isActive) {
        pauseTimer += dt;
        const rush = opts.swellIntensity > 0.5;
        const earliest = rush ? RUSH_MIN_PAUSE : MIN_PAUSE;
        const approaching = s > APPROACH_S0 && s < APPROACH_S1;
        // Due: wait for a rider on the top stretch to get under way, otherwise break after a random pause
        const due =
          pauseTimer >= pauseLimit ||
          (pauseTimer >= earliest && !approaching && s >= APPROACH_S1 && s < s0 - 10) ||
          (pauseTimer >= earliest && !approaching && Math.random() < dt / 4);
        if (due) {
          begin(opts.swellIntensity);
          const nearness = 1 - smooth(8, 75, Math.abs(s - sMid));
          onBuildUp?.(BUILD_SEC, nearness, waterMat.uniforms.uScale.value as number);
        }
      } else if (bursting) {
        clock += dt;
        if (
          !showered &&
          opts.isActive &&
          !opts.isBailing &&
          clock >= SHOWER_FROM &&
          clock <= SHOWER_TO &&
          s >= s0 &&
          s <= s1 &&
          Math.abs(d) <= FAROL_WAVE_ZONE.dReach
        ) {
          showered = true;
          onShower?.();
        }
        if (clock > BURST_SEC) bursting = false;
      }

      const landing = bursting ? smooth(0.7, 1.8, clock) : 0;
      wetness = Math.max(landing, wetness - dt / DRY_SEC);
      waterMat.uniforms.uClock.value = clock;
      wetMat.uniforms.uWet.value = wetness;
      water.visible = bursting;
      wetMesh.visible = wetness > 0.01;
    },
    resetSession: () => {
      bursting = false;
      wetness = 0;
      pauseTimer = MIN_PAUSE;
      pauseLimit = MAX_PAUSE;
      water.visible = false;
      wetMesh.visible = false;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      scene.remove(group);
      quad.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      waterTex.dispose();
      wetGeo.dispose();
      wetMat.dispose();
    },
  };
}
