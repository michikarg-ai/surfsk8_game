import * as THREE from 'three';

/**
 * Procedural surface response for the playable skater:
 *  - `SkaterSurfaceDetail` layers tiling micro detail, fabric sheen and a warm skin wrap term onto
 *    the existing MeshStandardMaterials via `onBeforeCompile` (composing with hooks already there).
 *  - `SkaterContactShadow` draws the analytic contact shadow that hugs the ride surface.
 */

// ---------------------------------------------------------------------------
// Shared tiling detail textures (RG = tangent normal, B = roughness, A = albedo; 0.5 = neutral)
// ---------------------------------------------------------------------------

type DetailTextureId = 'twill' | 'jersey' | 'rib' | 'fold' | 'skin' | 'grain' | 'strand';

const TEX_SIZE = 256;
const TAU = Math.PI * 2;

/** Deterministic lattice hash in 0..1. */
function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise over the unit square that tiles exactly (px * py lattice cells per tile). */
function tileNoise(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ix % px;
  const x1 = (ix + 1) % px;
  const y0 = iy % py;
  const y1 = (iy + 1) % py;
  const a = hash(x0, y0, seed) * (1 - sx) + hash(x1, y0, seed) * sx;
  const b = hash(x0, y1, seed) * (1 - sx) + hash(x1, y1, seed) * sx;
  return a * (1 - sy) + b * sy;
}

/** Distance (in cells) to the nearest jittered feature point of a tiling cellular pattern. */
function tileCells(u: number, v: number, n: number, seed: number): number {
  const x = u * n;
  const y = v * n;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = 4;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = (ix + dx + n) % n;
      const cy = (iy + dy + n) % n;
      const ox = ix + dx + 0.15 + 0.7 * hash(cx, cy, seed) - x;
      const oy = iy + dy + 0.15 + 0.7 * hash(cx, cy, seed + 1) - y;
      best = Math.min(best, ox * ox + oy * oy);
    }
  }
  return Math.sqrt(best);
}

/** V-shaped knit stitches: `cols` stitch columns and `rows` courses per tile. */
function knitStitch(u: number, v: number, cols: number, rows: number): number {
  const c = Math.abs(((u * cols) % 1) - 0.5) * 2; // 0 at the column centre, 1 in the valley
  const course = 0.5 + 0.5 * Math.cos(TAU * (v * rows + c * 0.55));
  return course * (1 - c * c * 0.75);
}

interface DetailSample {
  height: number;
  rough: number;
  albedo: number;
}

/**
 * Every pattern mixes a fine weave (seen in the garage and close-ups) with soft features of a few
 * centimetres, because at the chase-camera distance one pixel already covers several millimetres.
 */
const DETAIL_PATTERNS: Record<
  DetailTextureId,
  { slope: number; sample: (u: number, v: number) => DetailSample }
> = {
  twill: {
    slope: 2.2,
    sample: (u, v) => {
      const rib = 0.5 + 0.5 * Math.cos(TAU * 48 * (u + v));
      const slub = tileNoise(u, v, 96, 5, 11);
      const crumple = tileNoise(u, v, 6, 6, 12) * 0.65 + tileNoise(u, v, 13, 13, 13) * 0.35;
      return {
        height: rib * 0.3 + slub * 0.22 + crumple * 1.9,
        rough: 0.5 + (0.5 - rib) * 0.3 + (crumple - 0.5) * 0.4,
        albedo: 0.5 + (slub - 0.5) * 0.6 + (rib - 0.5) * 0.28 + (crumple - 0.5) * 0.35,
      };
    },
  },
  jersey: {
    slope: 2.0,
    sample: (u, v) => {
      const stitch = knitStitch(u, v, 40, 48);
      const fuzz = tileNoise(u, v, 84, 84, 21);
      const soft = tileNoise(u, v, 5, 5, 22) * 0.6 + tileNoise(u, v, 11, 11, 23) * 0.4;
      return {
        height: stitch * 0.34 + fuzz * 0.16 + soft * 1.5,
        rough: 0.5 + (0.5 - stitch) * 0.25 + (fuzz - 0.5) * 0.25,
        albedo: 0.5 + (stitch - 0.5) * 0.35 + (soft - 0.5) * 0.4,
      };
    },
  },
  rib: {
    slope: 3.0,
    sample: (u, v) => {
      const wale = Math.pow(Math.abs(Math.sin(Math.PI * u * 12)), 0.7);
      const stitch = knitStitch(u, v, 24, 26);
      const fuzz = tileNoise(u, v, 72, 72, 31);
      return {
        height: wale * 2.6 + stitch * 0.8 + fuzz * 0.25,
        rough: 0.5 + (0.5 - stitch) * 0.2 + (fuzz - 0.5) * 0.2,
        albedo: 0.18 + wale * 0.36 + stitch * 0.16 + (fuzz - 0.5) * 0.12,
      };
    },
  },
  fold: {
    slope: 5.0,
    sample: (u, v) => {
      // Cosine-ridged, warped noise: rounded drape creases without the hard seams of abs() ridges
      const wu = (u + 0.05 * Math.sin(TAU * v) + 1) % 1;
      const wv = (v + 0.06 * Math.sin(TAU * u) + 1) % 1;
      const a = 0.5 - 0.5 * Math.cos(TAU * tileNoise(wu, wv, 3, 6, 41));
      const b = 0.5 - 0.5 * Math.cos(TAU * tileNoise(wv, wu, 5, 7, 42));
      const h = a * 0.6 + b * 0.4;
      return { height: h * 3.6, rough: 0.5, albedo: 0.32 + h * 0.4 };
    },
  },
  skin: {
    slope: 1.5,
    sample: (u, v) => {
      const pore = Math.min(1, tileCells(u, v, 40, 51) * 1.7);
      const crease = Math.min(1, tileCells(u, v, 22, 53) * 1.25);
      const mottle = tileNoise(u, v, 6, 6, 55) * 0.6 + tileNoise(u, v, 14, 14, 56) * 0.4;
      return {
        height: pore * 0.6 + crease * 0.5 + mottle * 0.6,
        rough: 0.5 + (0.6 - pore) * 0.3 + (mottle - 0.5) * 0.7,
        albedo: 0.5 + (pore - 0.75) * 0.16 + (mottle - 0.5) * 0.3,
      };
    },
  },
  grain: {
    slope: 1.8,
    sample: (u, v) => {
      const fine = tileNoise(u, v, 110, 110, 61);
      const mid = tileNoise(u, v, 34, 34, 62);
      const wear = tileNoise(u, v, 4, 4, 63) * 0.5 + tileNoise(u, v, 9, 9, 64) * 0.5;
      return {
        height: fine * 0.75 + mid * 0.6,
        rough: 0.5 + (wear - 0.5) * 1.1 + (fine - 0.5) * 0.3,
        albedo: 0.5 + (fine - 0.5) * 0.4 + (wear - 0.5) * 0.5,
      };
    },
  },
  strand: {
    slope: 1.6,
    sample: (u, v) => {
      const s = tileNoise(u, v, 90, 3, 71) * 0.6 + tileNoise(u, v, 34, 2, 72) * 0.4;
      return { height: s * 1.8, rough: 0.5 + (0.5 - s) * 0.7, albedo: 0.5 + (s - 0.5) * 0.7 };
    },
  },
};

function createDetailTexture(id: DetailTextureId): THREE.DataTexture {
  const { slope, sample } = DETAIL_PATTERNS[id];
  const n = TEX_SIZE;
  const height = new Float32Array(n * n);
  const data = new Uint8Array(n * n * 4);
  const toByte = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)));

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const s = sample(x / n, y / n);
      const i = y * n + x;
      height[i] = s.height;
      data[i * 4 + 2] = toByte(s.rough);
      data[i * 4 + 3] = toByte(s.albedo);
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = height[y * n + ((x + 1) % n)] - height[y * n + ((x + n - 1) % n)];
      const dy = height[((y + 1) % n) * n + x] - height[((y + n - 1) % n) * n + x];
      const nx = -dx * slope;
      const ny = -dy * slope;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const i = (y * n + x) * 4;
      data[i] = toByte(nx * inv * 0.5 + 0.5);
      data[i + 1] = toByte(ny * inv * 0.5 + 0.5);
    }
  }

  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.name = `SkaterDetail_${id}`;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** One texture per pattern, reference-counted across skater instances (game + garage renderer). */
const sharedTextures = new Map<DetailTextureId, { tex: THREE.DataTexture; refs: number }>();

function acquireTexture(id: DetailTextureId): THREE.DataTexture {
  let entry = sharedTextures.get(id);
  if (!entry) {
    entry = { tex: createDetailTexture(id), refs: 0 };
    sharedTextures.set(id, entry);
  }
  entry.refs++;
  return entry.tex;
}

function releaseTexture(id: DetailTextureId): void {
  const entry = sharedTextures.get(id);
  if (!entry || --entry.refs > 0) return;
  entry.tex.dispose();
  sharedTextures.delete(id);
}

// ---------------------------------------------------------------------------
// Surface profiles by material name
// ---------------------------------------------------------------------------

type SurfaceKind = 'generic' | 'suit' | 'velvetSuit' | 'skin' | 'deck';

interface SurfaceProfile {
  kind: SurfaceKind;
  /** Base roughness, applied at every quality level; omitted = keep the authored value. */
  roughness?: number;
  textures: DetailTextureId[];
  /** Detail tiles per UV unit. */
  repeat: [number, number];
  normal: number;
  rough: number;
  albedo: number;
  /** Retro-reflective fibre sheen: reflectance at grazing angles and falloff exponent. */
  sheen?: [number, number, number];
  sheenPower?: number;
  /** Suits only: trousers occupy u < x, v > y of the atlas (glTF UVs, v pointing down). */
  trousers?: [number, number];
}

const generic = (
  tex: DetailTextureId,
  repeat: [number, number],
  normal: number,
  rough: number,
  albedo: number,
  extra: Partial<SurfaceProfile> = {}
): SurfaceProfile => ({ kind: 'generic', textures: [tex], repeat, normal, rough, albedo, ...extra });

const SUIT_BASE = {
  textures: ['jersey', 'twill', 'fold'] as DetailTextureId[],
  repeat: [11, 11] as [number, number],
  normal: 0.55,
  rough: 0.3,
  albedo: 0.4,
  roughness: 0.88,
  sheenPower: 3.0,
};

const PROFILES: Record<string, SurfaceProfile> = {
  'Human.body': {
    kind: 'skin', roughness: 0.52, textures: ['skin'], repeat: [16, 16],
    normal: 0.15, rough: 0.28, albedo: 0.18,
  },
  'Human.male_casualsuit02': {
    ...SUIT_BASE, kind: 'suit', trousers: [0.78, 0.41], sheen: [0.05, 0.053, 0.062],
  },
  'Human.female_casualsuit01': {
    ...SUIT_BASE, kind: 'suit', trousers: [0.755, 0.435], sheen: [0.05, 0.05, 0.054],
  },
  SantaSuit: { ...SUIT_BASE, kind: 'velvetSuit', normal: 0.2, albedo: 0.2, roughness: 0.8, sheen: [0.14, 0.02, 0.02], sheenPower: 2.4 },
  SantaVelvet: generic('jersey', [3, 3], 0.2, 0.2, 0.2, { sheen: [0.14, 0.02, 0.02], sheenPower: 2.4 }),
  SkaterBeanie: generic('rib', [4, 2], 0.8, 0.2, 0.7, { roughness: 0.94, sheen: [0.05, 0.13, 0.13], sheenPower: 2.6 }),
  SkaterBeanieCuff: generic('rib', [4, 1], 0.8, 0.2, 0.7, { roughness: 0.95, sheen: [0.05, 0.13, 0.13], sheenPower: 2.6 }),
  SkaterHood: generic('jersey', [6, 3], 0.55, 0.3, 0.4, { roughness: 0.9, sheen: [0.05, 0.053, 0.062], sheenPower: 3 }),
  SkaterBasecap: generic('twill', [4, 4], 0.4, 0.3, 0.4, { roughness: 0.86, sheen: [0.04, 0.04, 0.045], sheenPower: 3 }),
  'Human.long01': generic('strand', [3, 1.5], 0.35, 0.35, 0.25, { roughness: 0.46 }),
  'Human.shoes06': generic('jersey', [5, 5], 0.35, 0.35, 0.3, { roughness: 0.84, sheen: [0.03, 0.03, 0.032], sheenPower: 3 }),
  SkaterShoeSole: generic('grain', [3, 3], 0.14, 0.3, 0.3, { roughness: 0.7 }),
  SkaterShoeFoxing: generic('grain', [3, 3], 0.2, 0.3, 0.25, { roughness: 0.52 }),
  UrethaneWheel_Mat: generic('grain', [3, 1.5], 0.12, 0.4, 0.3),
  SkaterTruck_Alu: generic('grain', [1.5, 1.5], 0.16, 0.36, 0.2, { roughness: 0.36 }),
  SkaterTruck_Steel: generic('grain', [1, 1], 0.08, 0.3, 0.15, { roughness: 0.32 }),
  SkaterTruck_Polished: generic('grain', [1, 1], 0.03, 0.18, 0.08, { roughness: 0.16 }),
  SkaterTruck_Rubber: generic('grain', [1.5, 1.5], 0.3, 0.2, 0.25, { roughness: 0.9 }),
  SkaterTruck_Bushing: generic('grain', [1, 1], 0.08, 0.25, 0.15, { roughness: 0.42 }),
  SkaterDeck: {
    kind: 'deck', textures: ['grain'], repeat: [6, 8], normal: 0.75, rough: 0.35, albedo: 0.35,
  },
};

/** Roughness-only tweaks that need no shader work: wet eyes. */
const ROUGHNESS_ONLY: Record<string, number> = { 'Human.low-poly': 0.14 };

const PARS_VERTEX = `#include <uv_pars_vertex>
varying vec2 vSkUv;`;

const MAIN_VERTEX = `#include <uv_vertex>
vSkUv = uv;`;

function parsFragment(profile: SurfaceProfile): string {
  const suit = profile.kind === 'suit' || profile.kind === 'velvetSuit';
  return `#include <common>
varying vec2 vSkUv;
uniform sampler2D uSkTex0;
${suit ? 'uniform sampler2D uSkTex1;\nuniform sampler2D uSkTex2;\nuniform vec2 uSkTrousers;' : ''}
uniform vec2 uSkRepeat;
uniform vec3 uSkAmount; // normal, roughness, albedo
uniform vec4 uSkSheen;  // rgb reflectance, falloff exponent
// Tangent frame from screen-space derivatives (same construction as three's getTangentFrame)
vec3 skPerturb(vec3 eyePos, vec3 n, vec2 uvs, vec2 slope, float face) {
  vec3 q0 = dFdx(eyePos);
  vec3 q1 = dFdy(eyePos);
  vec2 st0 = dFdx(uvs);
  vec2 st1 = dFdy(uvs);
  vec3 q1p = cross(q1, n);
  vec3 q0p = cross(n, q0);
  vec3 t = q1p * st0.x + q0p * st1.x;
  vec3 b = q1p * st0.y + q0p * st1.y;
  float det = max(dot(t, t), dot(b, b));
  float s = det == 0.0 ? 0.0 : inversesqrt(det) * face;
  return normalize(n + (t * slope.x + b * slope.y) * s);
}`;
}

/** Computes `skSlope`, `skCloth` and `skSkin`, and applies the roughness / albedo detail. */
function surfaceFragment(profile: SurfaceProfile): string {
  const head = '#include <roughnessmap_fragment>\n';
  if (profile.kind === 'suit' || profile.kind === 'velvetSuit') {
    // The suit atlas holds top and trousers. Inside the trouser block, blue-dominant texels are
    // denim; the remainder there is the skin printed into the knee rips, which gets no weave.
    const masks =
      profile.kind === 'suit'
        ? `float skLeg = step(vSkUv.x, uSkTrousers.x) * step(uSkTrousers.y, vSkUv.y);
           float skDenim = skLeg * smoothstep(0.008, 0.04, diffuseColor.b - diffuseColor.r);
           float skCotton = 1.0 - skLeg;`
        : 'float skDenim = 0.0;\nfloat skCotton = 1.0;';
    return `${head}${masks}
      vec4 skJersey = texture2D(uSkTex0, vSkUv * uSkRepeat) - 0.5;
      vec4 skTwill = texture2D(uSkTex1, vSkUv * uSkRepeat) - 0.5;
      vec4 skFold = texture2D(uSkTex2, vSkUv * 2.7) - 0.5;
      vec4 skD = skJersey * skCotton + skTwill * skDenim;
      float skCloth = skCotton + skDenim * 0.45;
      vec2 skSlope = skD.xy * 2.0 * uSkAmount.x + skFold.xy * ${profile.kind === 'suit' ? '0.8' : '0.5'} * skCotton;
      roughnessFactor = clamp(roughnessFactor + skD.z * uSkAmount.y - 0.08 * skDenim, 0.05, 1.0);
      diffuseColor.rgb *= 1.0 + skD.w * uSkAmount.z + skFold.w * 0.12 * skCotton;`;
  }
  if (profile.kind === 'skin') {
    // Santa's painted white gloves and hairline are unsaturated and must not glow like skin
    return `${head}
      vec4 skD = texture2D(uSkTex0, vSkUv * uSkRepeat) - 0.5;
      skSkin = smoothstep(0.1, 0.35, (diffuseColor.r - diffuseColor.b) / max(diffuseColor.r, 0.01));
      float skCloth = 0.0;
      vec2 skSlope = skD.xy * 2.0 * uSkAmount.x;
      roughnessFactor = clamp(mix(0.85, roughnessFactor, skSkin) + skD.z * uSkAmount.y, 0.05, 1.0);
      diffuseColor.rgb *= 1.0 + skD.w * uSkAmount.z;`;
  }
  if (profile.kind === 'deck') {
    // Deck UVs: u < 0.47 = gritty grip side, rail strip around 0.5, u > 0.53 = lacquered graphic
    return `${head}
      vec4 skD = texture2D(uSkTex0, vSkUv * uSkRepeat) - 0.5;
      float skGrip = 1.0 - smoothstep(0.468, 0.476, vSkUv.x);
      float skCloth = 0.0;
      vec2 skSlope = skD.xy * 2.0 * uSkAmount.x * mix(0.06, 1.0, skGrip);
      roughnessFactor = clamp(roughnessFactor * mix(0.62, 1.5, skGrip)
        + skD.z * uSkAmount.y * mix(1.0, 0.45, skGrip), 0.05, 1.0);
      diffuseColor.rgb *= 1.0 + skD.w * uSkAmount.z * mix(0.25, 1.0, skGrip);`;
  }
  return `${head}
    vec4 skD = texture2D(uSkTex0, vSkUv * uSkRepeat) - 0.5;
    float skCloth = 1.0;
    vec2 skSlope = skD.xy * 2.0 * uSkAmount.x;
    roughnessFactor = clamp(roughnessFactor + skD.z * uSkAmount.y, 0.05, 1.0);
    diffuseColor.rgb *= 1.0 + skD.w * uSkAmount.z;`;
}

// Extra diffuse just past the terminator, red reaching furthest. Uses the shadowed light colour, so
// it never leaks light through cast shadows.
const SKIN_WRAP_PARS = `#include <lights_physical_pars_fragment>
float skSkin = 0.0;
void RE_Direct_SkaterSkin(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  float nl = dot(geometryNormal, directLight.direction);
  const vec3 w = vec3(0.34, 0.13, 0.07);
  vec3 wrapped = max((vec3(nl) + w) / (1.0 + w), 0.0) - saturate(nl);
  reflectedLight.directDiffuse += max(wrapped, 0.0) * skSkin * directLight.color * BRDF_Lambert(material.diffuseColor);
}
#undef RE_Direct
#define RE_Direct RE_Direct_SkaterSkin`;

function lightsFragment(profile: SurfaceProfile, trimMask: string): string {
  return `
    #if !defined(USE_ENVMAP) && defined(RE_IndirectSpecular) && NUM_HEMI_LIGHTS > 0
      // No image-based light (garage scene): mirror the hemisphere light so metal is not black
      radiance += getHemisphereLightIrradiance(hemisphereLights[0], reflect(-geometryViewDir, geometryNormal)) * RECIPROCAL_PI;
    #endif
    #include <lights_fragment_end>
    ${
      profile.sheen
        ? `{
      vec3 skLight = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(material.diffuseColor, vec3(0.002));
      float skRim = pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), uSkSheen.w);
      reflectedLight.directDiffuse += skLight * uSkSheen.rgb * skRim * skCloth * ${trimMask};
    }`
        : ''
    }`;
}

interface DetailedMaterial {
  profile: SurfaceProfile;
  uniforms: Record<string, THREE.IUniform>;
}

/** Owns the detail hooks of one skater instance. */
export class SkaterSurfaceDetail {
  private materials = new Map<THREE.MeshStandardMaterial, DetailedMaterial>();
  private heldTextures = new Map<DetailTextureId, THREE.DataTexture>();
  private enabled = true;

  /** Applies the profile registered for the material's name; unknown or repeated materials are ignored. */
  public apply(material: THREE.Material): void {
    const mat = material as THREE.MeshStandardMaterial;
    if (!mat.isMeshStandardMaterial || this.materials.has(mat)) return;
    if (mat.name in ROUGHNESS_ONLY) mat.roughness = ROUGHNESS_ONLY[mat.name];
    const profile = PROFILES[mat.name];
    if (!profile) return;
    if (profile.roughness !== undefined) mat.roughness = profile.roughness;

    const uniforms: Record<string, THREE.IUniform> = {
      uSkRepeat: { value: new THREE.Vector2(...profile.repeat) },
      uSkAmount: { value: new THREE.Vector3(profile.normal, profile.rough, profile.albedo) },
      uSkSheen: { value: new THREE.Vector4(...(profile.sheen ?? [0, 0, 0]), profile.sheenPower ?? 3) },
      uSkTrousers: { value: new THREE.Vector2(...(profile.trousers ?? [0, 0])) },
    };
    // Compiled materials hold on to these exact objects, so toggling must only swap `.value`
    profile.textures.forEach((_, i) => (uniforms[`uSkTex${i}`] = { value: null }));
    this.materials.set(mat, { profile, uniforms });
    if (this.enabled) this.bindTextures(profile, uniforms);

    // Compose with whatever hook is already installed (hair wind, Santa plump shader, ...).
    // three's default cache key stringifies `onBeforeCompile`, so resolve it before replacing that.
    const previousCompile = mat.onBeforeCompile;
    const previousKey = mat.customProgramCacheKey.call(mat);
    const trimMask = profile.kind === 'velvetSuit' ? '(1.0 - sBeltMask) * (1.0 - 0.7 * sFurMask)' : '1.0';
    const detailKey = `SkaterDetail_${profile.kind}_${profile.sheen ? 'sheen' : 'plain'}`;

    mat.customProgramCacheKey = () => (this.enabled ? `${previousKey}|${detailKey}` : previousKey);
    mat.onBeforeCompile = (shader, renderer) => {
      previousCompile.call(mat, shader, renderer);
      // Also on the plain variant: three keeps one uniform set per material (from its latest compile)
      // and reuses it when switching back to an already compiled program.
      Object.assign(shader.uniforms, uniforms);
      if (!this.enabled) return;
      shader.vertexShader = shader.vertexShader
        .replace('#include <uv_pars_vertex>', PARS_VERTEX)
        .replace('#include <uv_vertex>', MAIN_VERTEX);
      let fragment = shader.fragmentShader
        .replace('#include <common>', parsFragment(profile))
        .replace('#include <roughnessmap_fragment>', surfaceFragment(profile))
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          normal = skPerturb(-vViewPosition, normal, vSkUv, skSlope * ${trimMask}, faceDirection);`
        )
        .replace('#include <lights_fragment_end>', lightsFragment(profile, trimMask));
      if (profile.kind === 'skin') {
        fragment = fragment.replace('#include <lights_physical_pars_fragment>', SKIN_WRAP_PARS);
      }
      shader.fragmentShader = fragment;
    };
    mat.needsUpdate = true;
  }

  /** Toggling recompiles once; disabled materials run exactly their original programs. */
  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    for (const [mat, { profile, uniforms }] of this.materials) {
      if (enabled) this.bindTextures(profile, uniforms);
      mat.needsUpdate = true;
    }
    if (!enabled) this.releaseTextures();
  }

  /** Forget materials the skater no longer uses (model swap). Textures stay for the next model. */
  public forgetExcept(keep: ReadonlySet<THREE.Material>): void {
    for (const mat of this.materials.keys()) {
      if (!keep.has(mat)) this.materials.delete(mat);
    }
  }

  public dispose(): void {
    this.materials.clear();
    this.releaseTextures();
  }

  private bindTextures(profile: SurfaceProfile, uniforms: Record<string, THREE.IUniform>): void {
    profile.textures.forEach((id, i) => {
      let tex = this.heldTextures.get(id);
      if (!tex) {
        tex = acquireTexture(id);
        this.heldTextures.set(id, tex);
      }
      uniforms[`uSkTex${i}`].value = tex;
    });
  }

  private releaseTextures(): void {
    for (const id of this.heldTextures.keys()) releaseTexture(id);
    this.heldTextures.clear();
  }
}

// ---------------------------------------------------------------------------
// Contact shadow
// ---------------------------------------------------------------------------

export interface ContactShadowState {
  /** World position of the board (wheel contact level). */
  position: THREE.Vector3;
  /** Height, normal of the ride surface directly below. */
  surfaceHeight: number;
  surfaceNormal: THREE.Vector3;
  /** Horizontal travel direction of the nose. */
  forward: THREE.Vector3;
  /** Ride-surface height lookup, or null for a flat floor. */
  heightAt: ((x: number, z: number) => number) | null;
  /** Board displacement from the skater during a bail (x = right, y = forward). */
  boardOffsetX: number;
  boardOffsetForward: number;
  /** Axle positions along the board, front and rear. */
  frontAxle: number;
  rearAxle: number;
}

const GRID_X = 8;
const GRID_Z = 12;
const SURFACE_LIFT = 0.012;

/**
 * Analytic contact shadow on a small grid draped over the ride surface: dark cores under the four
 * wheels, a soft board shape and a wide faint penumbra. All three spread and fade with air height.
 */
export class SkaterContactShadow {
  public readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly positions: THREE.BufferAttribute;
  private readonly fades: THREE.BufferAttribute;
  private height = 0;
  private readonly normal = new THREE.Vector3();
  private readonly along = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly vertex = new THREE.Vector3();
  private readonly invQuat = new THREE.Quaternion();

  constructor() {
    const count = (GRID_X + 1) * (GRID_Z + 1);
    const grid = new Float32Array(count * 2);
    const indices: number[] = [];
    for (let j = 0; j <= GRID_Z; j++) {
      for (let i = 0; i <= GRID_X; i++) {
        const k = j * (GRID_X + 1) + i;
        grid[k * 2] = (i / GRID_X) * 2 - 1;
        grid[k * 2 + 1] = (j / GRID_Z) * 2 - 1;
        if (i < GRID_X && j < GRID_Z) {
          const n = k + GRID_X + 1;
          indices.push(k, k + 1, n, k + 1, n + 1, n);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    this.positions = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.fades = new THREE.BufferAttribute(new Float32Array(count), 1);
    this.positions.setUsage(THREE.DynamicDrawUsage);
    this.fades.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.positions);
    geo.setAttribute('aFade', this.fades);
    geo.setAttribute('aGrid', new THREE.BufferAttribute(grid, 2));
    geo.setIndex(indices);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uExtent: { value: new THREE.Vector2(1, 1) },
        uBoard: { value: new THREE.Vector2() },
        uAxles: { value: new THREE.Vector2(0.22, -0.25) },
        uHeight: { value: 0 },
        uStrength: { value: 1 },
      },
      vertexShader: `
        attribute float aFade;
        attribute vec2 aGrid;
        uniform vec2 uExtent;
        varying vec2 vGrid;
        varying vec2 vLocal;
        varying float vFade;
        void main() {
          vGrid = aGrid;
          vLocal = aGrid * uExtent;
          vFade = aFade;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec2 uBoard;
        uniform vec2 uAxles;
        uniform float uHeight;
        uniform float uStrength;
        varying vec2 vGrid;
        varying vec2 vLocal;
        varying float vFade;
        void main() {
          vec2 p = vLocal - uBoard;

          // Wheel contact patches (track +-0.09 m)
          float wx = (abs(p.x) - 0.09) / 0.034;
          float front = (p.y - uAxles.x) / 0.036;
          float rear = (p.y - uAxles.y) / 0.036;
          float core = (exp(-wx * wx - front * front) + exp(-wx * wx - rear * rear))
            * 0.85 * exp(-uHeight * 16.0);

          // Deck occlusion: rounded box whose edge softens with height
          vec2 q = abs(p) - vec2(0.075, 0.34);
          float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
          float soft = 0.085 + uHeight * 0.45;
          float deck = (1.0 - smoothstep(-soft * 0.6, soft, d)) * 0.56 * exp(-uHeight * 2.2);

          // Wide ambient penumbra; stays with the rider's body when the board shoots away in a bail
          vec2 w = (vLocal + uBoard) / (vec2(0.23, 0.34) + uHeight * 0.22);
          float wide = 0.3 * exp(-dot(w, w)) * exp(-uHeight * 1.1);

          float a = 1.0 - (1.0 - min(core, 0.9)) * (1.0 - deck) * (1.0 - wide);
          vec2 edge = 1.0 - smoothstep(0.65, 1.0, abs(vGrid));
          a *= edge.x * edge.y * vFade * uStrength;
          // Break up 8-bit banding in the wide falloff
          a += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
          if (a < 0.003) discard;
          gl_FragColor = vec4(0.010, 0.009, 0.012, min(a, 0.94));
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'SkaterContactShadow';
    this.mesh.frustumCulled = false;
  }

  /** Without real-time shadows (low quality) this is the only grounding cue, so push it slightly. */
  public setRealtimeShadows(available: boolean): void {
    this.mesh.material.uniforms.uStrength.value = available ? 1 : 1.12;
  }

  /** `parent` must already hold this frame's position and rotation (unit scale). */
  public update(dt: number, state: ContactShadowState, parent: THREE.Object3D): void {
    // The surface below can jump (coping to bowl floor), so ease the height instead of following it
    const target = Math.max(0, state.position.y - state.surfaceHeight);
    this.height += (target - this.height) * (1 - Math.exp(-dt * (target < this.height ? 30 : 16)));
    this.mesh.visible = this.height < 2.6;
    if (!this.mesh.visible) return;

    const n = this.normal.copy(state.surfaceNormal);
    const along = this.along.copy(state.forward).addScaledVector(n, -state.forward.dot(n)).normalize();
    const across = this.across.crossVectors(along, n);
    const bx = state.boardOffsetX;
    const bz = state.boardOffsetForward;
    const spread = 1 + this.height * 0.75;
    const ex = 0.6 * spread + Math.abs(bx) * 0.5;
    const ez = 0.86 * spread + Math.abs(bz) * 0.5;
    const c = this.center
      .set(state.position.x, state.surfaceHeight, state.position.z)
      .addScaledVector(across, bx * 0.5)
      .addScaledVector(along, bz * 0.5);

    this.invQuat.copy(parent.quaternion).invert();
    const grid = this.mesh.geometry.getAttribute('aGrid');
    const v = this.vertex;
    for (let i = 0; i < grid.count; i++) {
      v.copy(c)
        .addScaledVector(across, grid.getX(i) * ex)
        .addScaledVector(along, grid.getY(i) * ez);
      let fade = 1;
      if (state.heightAt) {
        const h = state.heightAt(v.x, v.z);
        // Distance off the tangent plane: follow curved transitions, but fade out over sharp drops
        fade = 1 - THREE.MathUtils.smoothstep(Math.abs(h - v.y) * n.y, 0.16, 0.42);
        v.y = h;
      }
      v.addScaledVector(n, SURFACE_LIFT).sub(parent.position).applyQuaternion(this.invQuat);
      this.positions.setXYZ(i, v.x, v.y, v.z);
      this.fades.setX(i, fade);
    }
    this.positions.needsUpdate = true;
    this.fades.needsUpdate = true;

    const u = this.mesh.material.uniforms;
    u.uExtent.value.set(ex, ez);
    u.uBoard.value.set(bx * 0.5, bz * 0.5);
    u.uAxles.value.set(state.frontAxle, state.rearAxle);
    u.uHeight.value = this.height;
  }

  public dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
