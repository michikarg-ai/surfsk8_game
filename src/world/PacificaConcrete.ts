import * as THREE from 'three';
import { resolveAssetUrl } from '../utils/assetUrl';
import type { SurfaceDetailQuality } from './ParkSurfaceDetail';

interface Mural {
  /** Pixels in the 2048 x 1024 atlas: x, y, width, height. */
  rect: [number, number, number, number];
  /** Middle of the picture in the world. */
  centre: [number, number, number];
  /** Horizontal direction (x, z) from the rider to the wall. */
  out: [number, number];
  /** Curvature radius of the wall in plan. */
  radius: number;
  /** Mean slope of the wall in radians. */
  slope: number;
  /** Metres. The height follows from the picture's proportions. */
  width: number;
}

// Printed by scripts/generate_pacifica_concrete.py (placements)
const MURALS: Mural[] = [
  { rect: [0, 0, 1200, 400], centre: [26.64, 0.66, 3.25], out: [0.9976, 0.0698], radius: 14.99, slope: 0.643, width: 7.4 }, // wave
  { rect: [0, 404, 1000, 280], centre: [-20.94, -1.82, -1.39], out: [-0.3746, -0.9272], radius: 6.25, slope: 0.895, width: 6.6 }, // letters
  { rect: [1204, 0, 840, 420], centre: [-26.25, 0.51, -10.5], out: [-1, 0], radius: 3.44, slope: 0.621, width: 3.9 }, // sun
  { rect: [1010, 424, 1000, 290], centre: [-5.25, -1.54, 15.11], out: [-0.1219, 0.9925], radius: 5.35, slope: 0.854, width: 5.6 }, // swell
  { rect: [0, 690, 1024, 130], centre: [-7, -1.14, -57.95], out: [0, -1], radius: 403.45, slope: 0.55, width: 9.6 }, // stripes
  { rect: [1034, 730, 330, 140], centre: [9.75, -1.23, 9.01], out: [0.4695, 0.8829], radius: 5, slope: 0.831, width: 1.7 }, // tag0
  { rect: [1370, 730, 330, 140], centre: [22.77, 1.09, -32.31], out: [0.9703, 0.2419], radius: 5.95, slope: 0.925, width: 2 }, // tag1
  { rect: [1706, 730, 330, 140], centre: [12, -1.22, -57.8], out: [0, -1], radius: 403.3, slope: 0.428, width: 1.7 }, // tag2
  { rect: [4, 830, 140, 140], centre: [26.26, 1.05, 7.79], out: [0.9336, 0.3584], radius: 15.61, slope: 0.688, width: 0.42 }, // sticker0
  { rect: [734, 830, 140, 140], centre: [-22.87, 1.16, -32.5], out: [-0.9781, 0.2079], radius: 6, slope: 0.931, width: 0.5 }, // sticker5
  { rect: [150, 830, 140, 140], centre: [-25.71, -0.62, 5.53], out: [-0.9877, 0.1564], radius: 7.2, slope: 0.805, width: 0.36 }, // sticker1
  { rect: [442, 830, 140, 140], centre: [-10.88, -1.01, -10.74], out: [-0.6157, -0.788], radius: 5, slope: 0.885, width: 0.4 }, // sticker3
  { rect: [296, 830, 140, 140], centre: [23.06, 1.42, -35.04], out: [0.9781, -0.2079], radius: 6.2, slope: 0.891, width: 0.48 }, // sticker2
  { rect: [588, 830, 140, 140], centre: [-26.19, 0.93, -12.61], out: [-0.848, -0.5299], radius: 3.99, slope: 0.656, width: 0.45 }, // sticker4
];

const f = (n: number) => n.toFixed(5);
const vec = (...n: number[]) => `vec${n.length}(${n.map(f).join(', ')})`;

/** One cheap distance test per picture; only pixels on a painted wall go further. */
const MURAL_TESTS = MURALS.map(({ rect: [x, y, w, h], centre, out, radius, slope, width }) => {
  const height = (width * h) / w;
  const reach = Math.hypot(width, height) * 0.5 + 0.1;
  return `pcMural(p, ${vec(...centre, reach * reach)}, ${vec(...out)}, ${f(radius)}, ${vec(Math.cos(slope), Math.sin(slope))}, ${vec(width, height)}, ${vec(x / 2048, y / 1024, w / 2048, h / 1024)});`;
}).join('\n    ');

const VERTEX_PARS = /* glsl */ `#include <common>
  varying vec3 vPcPos;`;

const VERTEX_MAIN = /* glsl */ `#include <begin_vertex>
  vPcPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`;

const FRAGMENT_PARS = /* glsl */ `#include <common>
  varying vec3 vPcPos;
  uniform sampler2D uPcDetail;
  uniform sampler2D uPcMarks;
  uniform sampler2D uPcMurals;

  // Handed from the albedo block to the roughness and normal blocks
  vec3 pcTilt = vec3(0.0);
  float pcRough = 0.0;

  // Atlas position of the picture under this pixel; z = 1 when there is one
  vec3 pcMuralUv = vec3(0.0);
  vec4 pcMuralGrad = vec4(0.0);
  vec3 pcDx, pcDy;

  // rot = (cos, sin) turns the plane coordinates; the tilt is turned back afterwards.
  vec3 pcTap(vec2 p, vec2 rot, float freq) {
    mat2 m = mat2(rot.x, rot.y, -rot.y, rot.x);
    vec3 t = texture2D(uPcDetail, m * p * freq).rgb - 0.5;
    return vec3(t.xy * m, t.z);
  }

  // Wraps a picture around the wall: arc length across, distance along the mean slope upwards.
  void pcMural(vec3 p, vec4 centre, vec2 outward, float radius, vec2 slope, vec2 size, vec4 rect) {
    vec3 r = p - centre.xyz;
    if (dot(r, r) > centre.w) return;
    vec2 across = vec2(-outward.y, outward.x);
    vec2 a = r.xz + outward * radius;
    vec2 st = vec2(atan(dot(a, across), dot(a, outward)) * radius, (length(a) - radius) * slope.x + r.y * slope.y) / size;
    if (max(abs(st.x), abs(st.y)) > 0.5) return;
    vec2 k = vec2(rect.z, -rect.w) / size;
    pcMuralUv = vec3(rect.xy + rect.zw * vec2(st.x + 0.5, 0.5 - st.y), 1.0);
    pcMuralGrad.xy = k * vec2(dot(pcDx.xz, across), dot(pcDx.xz, outward) * slope.x + pcDx.y * slope.y);
    pcMuralGrad.zw = k * vec2(dot(pcDy.xz, across), dot(pcDy.xz, outward) * slope.x + pcDy.y * slope.y);
  }`;

const FRAGMENT_ALBEDO = /* glsl */ `
  {
    vec3 p = vPcPos;
    pcDx = dFdx(p);
    pcDy = dFdy(p);
    float dist = length(vViewPosition);
    float nearFade = 1.0 - smoothstep(7.0, 30.0, dist);
    vec3 n = inverseTransformDirection(normalize(vNormal), viewMatrix);

    // Rounded deck outline. Outside it the colour must stay exact, to meet the sand mesh.
    vec2 q = abs(p.xz + vec2(0.0, 21.0)) - vec2(28.8, 39.8);
    float deck = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 3.2;
    float inside = 1.0 - smoothstep(-0.5, 0.15, deck);

    // Linear mean of the original albedo map, which the vertex colours were balanced against
    vec3 col = vec3(0.6877, 0.6227, 0.5253) * vColor.rgb;

    vec3 marks = texture2D(uPcMarks, (p.xz + vec2(34.0, 66.0)) / vec2(68.0, 90.0)).rgb;

    // Trowel sweeps, grain and air holes near the camera.
    // The steepest wall is 54 degrees, so a flat projection stretches 1.7 times at worst. Side
    // projections cost 0.6 ms at 1536x1152 on an M4, even where their branch is not taken.
    vec3 fine = pcTap(p.xz, vec2(0.9553, 0.2955), 0.3846) * nearFade;
    pcTilt = vec3(fine.x, 0.0, fine.y) * 0.17;
    float grain = fine.z;
    // Only the fine speckle shows at full strength; the cloudy part of the tile would read as dirt
    float cloud = (texture2D(uPcDetail, mat2(0.9553, 0.2955, -0.2955, 0.9553) * p.xz * 0.3846, 4.0).b - 0.5) * nearFade;
    col *= 1.0 + ((grain - cloud) * 0.60 + cloud * 0.10) * inside;
    pcRough = -grain * 0.18;

    // Paint soaks into the grain: pores and wheel lines wear through it first
    if (abs(p.y) > 0.03) {
    ${MURAL_TESTS}
    }
    if (pcMuralUv.z > 0.0) {
      vec4 paint = textureGrad(uPcMurals, pcMuralUv.xy, pcMuralGrad.xy, pcMuralGrad.zw);
      float worn = grain * 1.5 - marks.r * 0.55;
      float hold = paint.a * mix(0.42, 0.93, smoothstep(-0.42, -0.02, worn)) * (1.0 - 0.75 * smoothstep(0.20, 0.42, worn));
      vec3 faded = mix(paint.rgb, vec3(dot(paint.rgb, vec3(0.3333))), 0.16) * 0.80 + 0.035;
      col = mix(col, faded * (1.0 + grain * 0.6), hold);
      pcRough -= 0.06 * hold;
    }

    // Saw cuts every 4 m, on the flat deck only. Box-filtered, so they fade instead of flickering.
    float flatDeck = (1.0 - smoothstep(0.018, 0.045, abs(p.y))) * smoothstep(0.985, 0.998, n.y) * (1.0 - smoothstep(-0.75, -0.45, deck));
    vec2 toJoint = (fract(p.xz * 0.25 + 0.5) - 0.5) * 4.0;
    vec2 foot = abs(pcDx.xz) + abs(pcDy.xz) + 1e-5;
    float halfCut = 0.0075 + 0.003 * clamp(-grain * 3.0, 0.0, 1.0);
    vec2 cut = clamp((halfCut + 0.5 * foot - abs(toJoint)) / foot, 0.0, 1.0) * min(vec2(1.0), 2.0 * halfCut / foot);
    float joint = max(cut.x, cut.y) * flatDeck;
    vec2 arris = exp(-pow(abs(toJoint) - 0.014, vec2(2.0)) / 0.00003) * sign(toJoint) * (1.0 - smoothstep(0.004, 0.016, foot));
    pcTilt.xz -= arris * 0.22 * flatDeck;

    // Neighbouring pours differ by a hair
    vec2 cell = floor(p.xz * 0.25);
    col *= 1.0 + (fract(sin(dot(cell, vec2(12.99, 78.23))) * 43758.547) - 0.5) * 0.03 * flatDeck;

    // A hint of urethane on the riding lines and of bare scuffs below the lips
    float rubber = 1.0 - exp(-2.6 * marks.r * clamp(1.0 + grain * 2.2, 0.2, 2.0));
    col *= 1.0 - 0.17 * rubber + 0.06 * marks.b;

    col = mix(col, vec3(0.055, 0.050, 0.045), joint * 0.80);

    // Blown sand on the rim lies in the low spots of the grain first
    float sand = clamp(marks.g * 1.15 + (abs(grain) * 1.2 - 0.12) * smoothstep(0.03, 0.4, marks.g), 0.0, 1.0) * 0.85 * inside;
    col = mix(col, vec3(0.500, 0.345, 0.185) * (1.0 + grain * 0.5), sand * 0.8);
    pcTilt *= 1.0 - 0.6 * sand;
    pcRough += 0.22 * sand;

    diffuseColor.rgb *= max(col, vec3(0.0));
  }`;

const FRAGMENT_ROUGHNESS = /* glsl */ `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor + pcRough, 0.45, 1.0);`;

const FRAGMENT_NORMAL = /* glsl */ `#include <normal_fragment_maps>
  {
    vec3 tilt = (viewMatrix * vec4(pcTilt, 0.0)).xyz;
    normal = normalize(normal + tilt - normal * dot(tilt, normal));
  }`;

const DETAIL = 0;
const MARKS = 1;
const PAINT = 2;

interface Surface {
  mat: THREE.MeshStandardMaterial;
  kind: 'concrete' | 'coping';
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  normalScale: THREE.Vector2;
  color: THREE.Color;
}

/**
 * Smooth, well-kept concrete for Pacifica Beach Bowl, computed in world space at runtime.
 *
 * The GLB maps show a strong, tiling stucco grain with the slab joints in the same normal map, so
 * 'high' and 'medium' stop using them (their GPU memory is freed) and draw joints, riding marks,
 * rim sand and murals from the textures of scripts/generate_pacifica_concrete.py. 'low' keeps the stock
 * shader with a much weaker normal map.
 */
export class PacificaConcrete {
  private surfaces: Surface[] = [];
  private textures: THREE.Texture[] = [];
  private loading = false;
  private quality: SurfaceDetailQuality = 'high';
  private token = 0;
  private maxAnisotropy = 1;
  private compact = false;
  private readonly uniforms: Array<THREE.IUniform<THREE.Texture | null>> = [0, 1, 2].map(() => ({ value: null }));

  /**
   * Takes over the concrete and coping materials found below `root`.
   * `compact` loads the half-size mural atlas (phones).
   */
  public attach(root: THREE.Object3D, quality: SurfaceDetailQuality, maxAnisotropy: number, compact: boolean): void {
    this.clear();
    this.quality = quality;
    this.maxAnisotropy = maxAnisotropy;
    this.compact = compact;
    const found = new Set<THREE.MeshStandardMaterial>();
    root.traverse((child) => {
      const material = (child as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      for (const mat of Array.isArray(material) ? material : material ? [material] : []) {
        if (/^Pacifica_(Concrete(_Slab)?|Coping)$/.test(mat.name)) found.add(mat as THREE.MeshStandardMaterial);
      }
    });
    for (const mat of found) {
      this.surfaces.push({
        mat,
        kind: mat.name === 'Pacifica_Coping' ? 'coping' : 'concrete',
        map: mat.map,
        normalMap: mat.normalMap,
        normalScale: mat.normalScale.clone(),
        color: mat.color.clone(),
      });
    }
    this.refresh();
  }

  public setQuality(quality: SurfaceDetailQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.refresh();
  }

  /** Hands the original maps back, so the park owner disposes them with the materials. */
  public clear(): void {
    for (const s of this.surfaces) {
      s.mat.map = s.map;
      s.mat.normalMap = s.normalMap;
    }
    this.surfaces = [];
    this.releaseTextures();
  }

  private releaseTextures(): void {
    this.token++;
    this.loading = false;
    for (const tex of this.textures) tex.dispose();
    this.textures = [];
    for (const u of this.uniforms) u.value = null;
  }

  private refresh(): void {
    if (this.surfaces.length === 0) return;
    if (this.quality !== 'low' && this.textures.length > 0) {
      for (const s of this.surfaces) if (s.kind === 'concrete') this.patch(s);
      return;
    }
    // 'low', and the short time until the textures arrive
    for (const s of this.surfaces) this.restore(s);
    if (this.quality === 'low') this.releaseTextures();
    else if (!this.loading) this.load();
  }

  private load(): void {
    this.loading = true;
    const token = ++this.token;
    const suffix = this.compact ? '_mobile' : '';
    const files = [
      'pacifica_concrete_detail.jpg',
      'pacifica_concrete_marks.jpg',
      `pacifica_murals${suffix}.webp`,
    ];
    const loader = new THREE.TextureLoader();
    void Promise.allSettled(files.map((file) => loader.loadAsync(resolveAssetUrl(`textures/${file}?v=1`)))).then((results) => {
      const loaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      const current = token === this.token;
      if (current) this.loading = false;
      if (!current || loaded.length < files.length) {
        // The park simply keeps its plain material
        for (const tex of loaded) tex.dispose();
        if (current) console.warn('Pacifica concrete textures unavailable', results);
        return;
      }
      loaded.forEach((tex, i) => {
        tex.wrapS = tex.wrapT = i === DETAIL ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        tex.colorSpace = i === PAINT ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.anisotropy = Math.min(4, this.maxAnisotropy);
        tex.flipY = i === DETAIL;
        this.uniforms[i].value = tex;
      });
      this.textures = loaded;
      this.refresh();
    });
  }

  private patch({ mat, normalScale, color }: Surface): void {
    mat.color.copy(color);
    mat.normalScale.copy(normalScale);
    // Frees the GPU copies; three uploads them again if 'low' needs them
    mat.map?.dispose();
    mat.normalMap?.dispose();
    mat.map = null;
    mat.normalMap = null;
    mat.customProgramCacheKey = () => 'pacifica_concrete_v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPcDetail = this.uniforms[DETAIL];
      shader.uniforms.uPcMarks = this.uniforms[MARKS];
      shader.uniforms.uPcMurals = this.uniforms[PAINT];
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', VERTEX_PARS)
        .replace('#include <begin_vertex>', VERTEX_MAIN);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', FRAGMENT_PARS)
        .replace('#include <color_fragment>', FRAGMENT_ALBEDO)
        .replace('#include <roughnessmap_fragment>', FRAGMENT_ROUGHNESS)
        .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL);
    };
    mat.needsUpdate = true;
  }

  private restore({ mat, kind, map, normalMap, normalScale, color }: Surface): void {
    mat.map = map;
    mat.normalMap = normalMap;
    // Grain and saw cuts share the normal map; the cuts stay visible through the albedo map
    mat.normalScale.copy(normalScale).multiplyScalar(kind === 'coping' ? 0.55 : 0.12);
    mat.color.copy(color);
    mat.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
    mat.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
    mat.needsUpdate = true;
  }
}
