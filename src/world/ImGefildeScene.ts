import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ParkSurface } from '../physics/ParkSurface';
import { resolveAssetUrl } from '../utils/assetUrl';
import { DogtownYardLife } from './DogtownYardLife';
import { ParkSurfaceDetail } from './ParkSurfaceDetail';
import { PacificaConcrete } from './PacificaConcrete';
import { SunLensFlare } from './SunLensFlare';
import { SunShadows } from '../render/SunShadows';
import { ParkDetail } from '../render/ParkDetail';
import { mergeRigid } from '../render/mergeRigid';
import { IS_PHONE } from '../utils/device';
import { bakeSkyGlow, createSkyGlow } from '../render/skyGlow';

export type AtmosphereMode = 'night' | 'golden_hour';

/**
 * Moonlight has little red and the sunset-toned Pacifica sand little blue, so only green survived
 * and the beach turned olive. This lifts the blue of the albedo to a grey-blue beige at night.
 */
const PACIFICA_NIGHT_SAND_TINT = new THREE.Color(0.97, 1.07, 1.5);
const NEUTRAL_TINT = new THREE.Color(1, 1, 1);

/** Undoes the neutral mean (linear 0.22) of the stone / soil detail textures, see generate_nazare_farol.py. */
const HEADLAND_TEX_GAIN = 1 / 0.22;

const HEADLAND_FRAG_PARS = /* glsl */ `
  uniform sampler2D uRockMap;
  uniform sampler2D uRockNrm;
  uniform sampler2D uSoilMap;
  uniform sampler2D uSoilNrm;
  varying vec3 vHlPos;
  varying vec3 vHlNrm;
  float hlSoil;
  vec3 hlNormal;
  vec3 hlDx;
  vec3 hlDy;
  // Images are upright in the glTF convention (v runs down), so world up is -v.
  // Explicit gradients allow skipping the projections that do not contribute (mostly one of three does).
  vec3 hlSide(sampler2D tex, vec3 p, float k) {
    return textureGrad(tex, vec2(p.z, -p.y), vec2(hlDx.z, -hlDx.y) * k, vec2(hlDy.z, -hlDy.y) * k).rgb;
  }
  vec3 hlTop(sampler2D tex, vec3 p, float k) {
    return textureGrad(tex, p.xz, hlDx.xz * k, hlDy.xz * k).rgb;
  }
  vec3 hlFront(sampler2D tex, vec3 p, float k) {
    return textureGrad(tex, vec2(p.x, -p.y), vec2(hlDx.x, -hlDx.y) * k, vec2(hlDy.x, -hlDy.y) * k).rgb;
  }
`;

const HEADLAND_FRAG_COLOR = /* glsl */ `
  vec3 hlN = normalize(vHlNrm);
  vec3 hlW = max(pow(abs(hlN), vec3(6.0)) - 0.03, 0.0);
  hlW /= hlW.x + hlW.y + hlW.z;
  hlDx = dFdx(vHlPos);
  hlDy = dFdy(vHlPos);
  vec3 hlRock = vec3(0.22);
  vec3 hlGround = vec3(0.22);
  vec3 hlBump = vec3(0.0);
  vec3 hlG = vec3(0.0);
  if (vColor.a < 0.97) {
    vec3 p = vHlPos * 0.27;
    hlRock = vec3(0.0);
    if (hlW.x > 0.0) hlRock += hlSide(uRockMap, p, 0.27) * hlW.x;
    if (hlW.y > 0.0) hlRock += hlTop(uRockMap, p, 0.27) * hlW.y;
    if (hlW.z > 0.0) hlRock += hlFront(uRockMap, p, 0.27) * hlW.z;
    #ifdef HEADLAND_NORMALS
      if (hlW.x > 0.0) { vec3 t = hlSide(uRockNrm, p, 0.27) * 2.0 - 1.0; hlBump += vec3(0.0, t.y, t.x) * hlW.x; }
      if (hlW.y > 0.0) { vec3 t = hlTop(uRockNrm, p, 0.27) * 2.0 - 1.0; hlBump += vec3(t.x, 0.0, -t.y) * hlW.y; }
      if (hlW.z > 0.0) { vec3 t = hlFront(uRockNrm, p, 0.27) * 2.0 - 1.0; hlBump += vec3(t.xy, 0.0) * hlW.z; }
    #endif
    #ifdef HEADLAND_FINE
      // The same stone once more at another scale hides the repeat
      vec3 q = vHlPos * 0.071 + 0.37;
      vec3 wide = hlW.x > hlW.z ? hlSide(uRockMap, q, 0.071) : hlFront(uRockMap, q, 0.071);
      hlRock *= mix(vec3(1.0), wide * ${HEADLAND_TEX_GAIN.toFixed(3)}, 0.55);
    #endif
  }
  if (vColor.a > 0.03) {
    vec3 p = vHlPos * 0.46;
    hlGround = hlTop(uSoilMap, p, 0.46);
    #ifdef HEADLAND_FINE
      hlGround *= mix(1.0, hlTop(uSoilMap, vHlPos * 0.113 + 0.21, 0.113).g * ${HEADLAND_TEX_GAIN.toFixed(3)}, 0.5);
    #endif
    #ifdef HEADLAND_NORMALS
      hlG = hlTop(uSoilNrm, p, 0.46) * 2.0 - 1.0;
    #endif
    // The beach is smooth sand
    hlGround = mix(hlGround, vec3(0.22), 0.85 * smoothstep(-10.5, -13.0, vHlPos.y));
  }
  // Soil fills the dark joints of the stone first
  hlSoil = smoothstep(0.32, 0.68, vColor.a + (0.22 - hlRock.g) * 1.3 * (1.0 - abs(vColor.a * 2.0 - 1.0)));
  diffuseColor.rgb = mix(hlRock, hlGround, hlSoil) * ${HEADLAND_TEX_GAIN.toFixed(3)};
  hlNormal = normalize(hlN + mix(hlBump * 1.25, vec3(hlG.x, 0.0, -hlG.y) * 0.9, hlSoil));
`;

/** Painted leaf clusters: one row per plant kind (see P_* in generate_nazare_farol.py), three variants each. */
const PLANT_CELL = 128;
const PLANT_KINDS = 6;
const PLANT_VARIANTS = 3;

/**
 * Nazaré headland: blends stone, ochre soil and plant cover in one world-projected material and grows the
 * coastal plants (instanced leaf clusters) from the marker triangles in the GLB.
 */
class FarolHeadland {
  private materials: THREE.MeshStandardMaterial[] = [];
  private plants: { mesh: THREE.InstancedMesh; count: number; centre: THREE.Vector3 }[] = [];
  private plantShare = 1;

  attach(root: THREE.Object3D, quality: 'high' | 'medium' | 'low', maxAniso: number, isMobile: boolean): void {
    const mats = new Map<string, THREE.MeshStandardMaterial>();
    let markers: THREE.Mesh | null = null;
    let carrier: THREE.Object3D | null = null;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (mat.name) mats.set(mat.name, mat);
      if (mesh.name === 'Nazare_Plant_Points') markers = mesh;
      if (mesh.name === 'Nazare_Ground_Textures') carrier = mesh;
    });
    const rock = mats.get('Nazare_Cliff_Mat');
    const soil = mats.get('Nazare_CoastalGrass_Mat');
    if (rock?.map && rock.normalMap && soil?.map && soil.normalMap) {
      this.patchGround(rock, soil, Math.min(maxAniso, isMobile ? 2 : 4));
    }
    (carrier as THREE.Object3D | null)?.removeFromParent();
    if (markers) this.growPlants(markers);
    this.setQuality(quality);
  }

  setQuality(quality: 'high' | 'medium' | 'low'): void {
    for (const mat of this.materials) {
      const defines = (mat.defines ??= {});
      delete defines.HEADLAND_FINE;
      delete defines.HEADLAND_NORMALS;
      if (quality === 'high') defines.HEADLAND_FINE = '';
      if (quality !== 'low') defines.HEADLAND_NORMALS = '';
      mat.needsUpdate = true;
    }
    this.plantShare = quality === 'high' ? 1 : quality === 'medium' ? 0.75 : 0.4;
    for (const p of this.plants) p.mesh.count = Math.ceil(p.count * this.plantShare);
  }

  /** Far away a third of the plants gives the same green; their order is random, so the slope thins out evenly. */
  updatePlants(camera: THREE.Vector3): void {
    const [near, far] = IS_PHONE ? [15, 55] : [45, 150];
    for (const p of this.plants) {
      const distance = Math.max(0, camera.distanceTo(p.centre) - p.mesh.boundingSphere!.radius);
      const share = this.plantShare * (1 - 0.67 * THREE.MathUtils.smoothstep(distance, near, far));
      p.mesh.count = Math.ceil(p.count * share);
    }
  }

  clear(): void {
    this.materials = [];
    this.plants = [];
  }

  private patchGround(rock: THREE.MeshStandardMaterial, soil: THREE.MeshStandardMaterial, aniso: number): void {
    const textures = [rock.map!, rock.normalMap!, soil.map!, soil.normalMap!];
    for (const t of textures) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = aniso;
    }
    rock.map = rock.normalMap = soil.map = soil.normalMap = null;
    rock.addEventListener('dispose', () => textures.forEach((t) => t.dispose()));
    rock.onBeforeCompile = (shader) => {
      const [uRockMap, uRockNrm, uSoilMap, uSoilNrm] = textures.map((value) => ({ value }));
      Object.assign(shader.uniforms, { uRockMap, uRockNrm, uSoilMap, uSoilNrm });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vHlPos;\nvarying vec3 vHlNrm;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vHlPos = (modelMatrix * vec4(position, 1.0)).xyz;
          vHlNrm = mat3(modelMatrix) * normal;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${HEADLAND_FRAG_PARS}`)
        .replace('#include <map_fragment>', HEADLAND_FRAG_COLOR)
        .replace(
          '#include <roughnessmap_fragment>',
          // Spray keeps the lowest rocks wet
          'float roughnessFactor = mix(roughness, 0.38, (1.0 - hlSoil) * smoothstep(-13.0, -16.5, vHlPos.y));'
        )
        .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(hlNormal, 0.0)).xyz);');
    };
    rock.customProgramCacheKey = () => 'farol-headland';
    this.materials.push(rock);
  }

  private growPlants(markers: THREE.Mesh): void {
    const pos = markers.geometry.getAttribute('position');
    const col = markers.geometry.getAttribute('color');
    const parent = markers.parent!;
    markers.removeFromParent();
    markers.geometry.dispose();
    (markers.material as THREE.Material).dispose();

    // Chunks along the hill, so that plants behind the camera are skipped
    const chunks = new Map<number, number[]>();
    for (let i = 0; i < pos.count; i += 3) {
      const key = Math.floor((pos.getZ(i) + 140) / 34);
      const list = chunks.get(key);
      if (list) list.push(i);
      else chunks.set(key, [i]);
    }
    const map = FarolHeadland.paintLeafAtlas();
    const material = new THREE.MeshStandardMaterial({ map, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.88 });
    material.name = 'Nazare_CoastalFoliage_Mat';
    material.envMapIntensity = 0.5;
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aCell;')
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          float plantVariant = mod(uv.x < 0.0 ? 0.0 : floor(uv.x) + mod(aCell * 7.0, ${PLANT_VARIANTS}.0), ${PLANT_VARIANTS}.0);
          vMapUv = vec2((plantVariant + 0.02 + 0.96 * fract(uv.x)) / ${PLANT_VARIANTS}.0, (floor(aCell) + uv.y) / ${PLANT_KINDS}.0);`
        );
      // The atlas is dark grey-green on average: bring the tint back to the brightness of the ground
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 petal = diffuseColor.rgb;
        float isPetal = max(step(petal.b, petal.r * 0.24), step(petal.g, petal.r * 0.5));
        diffuseColor.rgb *= 2.9;`
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, petal * 0.8, isPetal);'
      );
      // Leaves are lit like the ground they cover: no flipped normals on the back of a card
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;'
      );
    };
    material.customProgramCacheKey = () => 'farol-plants';

    const shape = FarolHeadland.plantShape();
    const o = new THREE.Vector3();
    const up = new THREE.Vector3();
    const side = new THREE.Vector3();
    const fwd = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (const list of chunks.values()) {
      const geo = shape.clone();
      const mesh = new THREE.InstancedMesh(geo, material, list.length);
      const cells = new Float32Array(list.length);
      list.forEach((i, n) => {
        o.fromBufferAttribute(pos, i);
        up.fromBufferAttribute(pos, i + 1).sub(o);
        side.fromBufferAttribute(pos, i + 2).sub(o);
        fwd.crossVectors(side, up).normalize().multiplyScalar(side.length());
        m.makeBasis(side, up, fwd).setPosition(o);
        mesh.setMatrixAt(n, m);
        mesh.setColorAt(n, c.setRGB(col.getX(i), col.getY(i), col.getZ(i)));
        cells[n] = Math.floor(col.getW(i) * 8) + ((n * 0.6180339) % 1) * 0.98;
      });
      geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 1));
      mesh.name = 'Nazare_Plants';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      parent.add(mesh);
      parent.updateWorldMatrix(true, false);
      const centre = mesh.boundingSphere!.center.clone().applyMatrix4(parent.matrixWorld);
      this.plants.push({ mesh, count: list.length, centre });
    }
    shape.dispose();
  }

  /** Three upright cards through the middle, leaning outwards a little; unit half width and unit height. */
  private static plantShape(): THREE.BufferGeometry {
    const p: number[] = [];
    const n: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = (k * Math.PI) / 3 + 0.2;
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const lean = 0.34 * (k % 2 ? -1 : 1);
      const base = p.length / 3;
      for (const [u, v] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
        const off = lean * (v - 0.35);
        p.push(cx * u - cz * off, v, cz * u + cx * off);
        const q = new THREE.Vector3(cx * u * 0.5 - cz * off, 1.0, cz * u * 0.5 + cx * off).normalize();
        n.push(q.x, q.y, q.z);
        uv.push(k + (u > 0 ? 0.999 : 0.001), 0.01 + v * 0.98);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  /**
   * Leaf atlas, painted once per park load. Light grey-green leaves (tinted per plant) that get darker towards
   * the ground. Colour is painted on a solid leaf-coloured ground and alpha apart, so mip levels get no dark rims.
   */
  private static paintLeafAtlas(): THREE.Texture {
    const w = PLANT_CELL * 2 * PLANT_VARIANTS;
    const h = PLANT_CELL * PLANT_KINDS;
    const make = (fill: string): CanvasRenderingContext2D => {
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      ctx.lineCap = 'round';
      return ctx;
    };
    const rgb = make('rgb(120,124,104)');
    const alpha = make('#000');
    let seed = 7;
    const rnd = (a = 0, b = 1): number => {
      seed = (seed * 16807) % 2147483647;
      return a + ((b - a) * seed) / 2147483647;
    };
    const leaf = (x0: number, y0: number, x1: number, y1: number, width: number, taper: boolean, color: string): void => {
      for (const ctx of [rgb, alpha]) {
        ctx.strokeStyle = ctx.fillStyle = ctx === alpha ? '#fff' : color;
        const [dx, dy] = [x1 - x0, y1 - y0];
        const len = Math.hypot(dx, dy) || 1;
        const [nx, ny] = [(-dy / len) * width * 0.5, (dx / len) * width * 0.5];
        ctx.beginPath();
        if (taper) {
          ctx.moveTo(x0 + nx * 0.7, y0 + ny * 0.7);
          ctx.quadraticCurveTo(x0 + dx * 0.55 + nx * 1.4, y0 + dy * 0.55 + ny * 1.4, x1, y1);
          ctx.quadraticCurveTo(x0 + dx * 0.55 - nx * 1.4, y0 + dy * 0.55 - ny * 1.4, x0 - nx * 0.7, y0 - ny * 0.7);
          ctx.fill();
        } else {
          ctx.lineWidth = width;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      }
    };
    const tone = (v: number, warm: number): string =>
      `rgb(${Math.round(255 * Math.min(1, v * (1 + warm)))},${Math.round(255 * Math.min(1, v))},${Math.round(255 * Math.min(1, v * (0.82 - warm)))})`;

    for (let kind = 0; kind < PLANT_KINDS; kind++) {
      for (let k = 0; k < PLANT_VARIANTS; k++) {
        const cx = (k + 0.5) * PLANT_CELL * 2;
        const y0 = kind * PLANT_CELL; // texture row 0 = v 0 = ground (flipY off)
        const W = PLANT_CELL * 0.94;
        const H = PLANT_CELL * 0.94;
        for (const ctx of [rgb, alpha]) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cx - PLANT_CELL + 1, y0 + 1, PLANT_CELL * 2 - 2, PLANT_CELL - 2);
          ctx.clip();
        }
        const dome = (t: number): number => H * Math.sqrt(Math.max(0, 1 - t * t)) * (0.80 + 0.2 * Math.sin(t * 7 + k * 2 + kind));
        const layers = 6;
        if (kind >= 4) {
          // Grass: fans of thin blades
          const blades = kind === 4 ? 90 : 70;
          for (let i = 0; i < blades; i++) {
            const v = i / blades;
            const x = cx + rnd(-0.42, 0.42) * W;
            const ang = (x - cx) / W + rnd(-0.35, 0.35);
            const len = H * rnd(0.45, 1.0) * (1 - 0.3 * Math.abs((x - cx) / W));
            leaf(x, y0, x + Math.sin(ang) * len, y0 + Math.cos(ang) * len, rnd(3, 5.5), true, tone(0.42 + 0.45 * v, 0.06));
          }
        } else {
          for (let l = 0; l < layers; l++) {
            const f = (l + 1) / layers; // back / deep first, tips of the front last
            const n = kind < 2 ? 34 : kind === 2 ? 60 : 85;
            for (let i = 0; i < n; i++) {
              const t = rnd(-1, 1) * 0.97;
              const top = dome(t);
              const y = rnd(0, 1) * top * (1.0 - 0.12 * f);
              const x = cx + t * W * (0.98 - 0.08 * (y / H));
              const light = 0.34 + 0.40 * (y / H) + 0.22 * f * rnd(0.5, 1.2);
              const out = Math.atan2(t * 1.1, 0.35 + y / H) + rnd(-0.55, 0.55);
              if (kind < 2) {
                // Ice plant: fat upright fingers in pairs
                const len = rnd(17, 27);
                for (const q of [-0.32, 0.32]) {
                  const [ex, ey] = [x + Math.sin(out + q) * len, y0 + y + Math.cos(out + q) * len];
                  leaf(x, y0 + y - 4, ex, ey, 8.5, true, tone(light * 0.82, rnd(0, 0.12)));
                  leaf(x + 1.5, y0 + y, ex, ey - 2, 2.6, true, tone(Math.min(1, light * 1.18), 0.02));
                }
              } else {
                const len = kind === 2 ? rnd(12, 21) : rnd(8, 16);
                leaf(x, y0 + y, x + Math.sin(out) * len, y0 + y + Math.cos(out) * len, kind === 2 ? rnd(6, 9.5) : rnd(3, 5), true, tone(light, rnd(-0.03, 0.1)));
              }
            }
          }
          if (kind === 1) {
            // Yellow and pink flowers of the ice plant
            for (let i = 0; i < 9; i++) {
              const t = rnd(-0.8, 0.8);
              const [x, y] = [cx + t * W * 0.95, y0 + dome(t) * rnd(0.5, 0.96)];
              const petal = k === 1 ? 'rgb(238,120,190)' : 'rgb(255,226,92)';
              for (let b = 0; b < 14; b++) {
                const a = (b / 14) * Math.PI * 2;
                leaf(x, y, x + Math.cos(a) * 11, y + Math.sin(a) * 8, 3.4, false, petal);
              }
              leaf(x - 1, y, x + 1, y, 6, false, 'rgb(255,240,170)');
            }
          }
        }
        for (const ctx of [rgb, alpha]) ctx.restore();
      }
    }
    const img = rgb.getImageData(0, 0, w, h);
    const a = alpha.getImageData(0, 0, w, h).data;
    for (let i = 0; i < a.length; i += 4) img.data[i + 3] = a[i];
    const tex = new THREE.DataTexture(new Uint8Array(img.data.buffer), w, h, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }
}

const PACIFICA_SKY_SAMPLE_GLSL = /* glsl */ `
  vec2 pacificaEquirectUv(vec3 dir) {
    float u = atan(dir.z, dir.x) * 0.15915494 + 0.5;
    float v = asin(clamp(dir.y, -1.0, 1.0)) * 0.31830989 + 0.5;
    return vec2(u, v);
  }

  vec3 sampleSeamlessEquirect(sampler2D tex, float u, float v) {
    // Exact C1-continuous periodic wrap across the u=0 / u=1 seam using a 9% overlap fade band:
    // - u01 shifts by -W * 0.5 so the sun & LA skyline stay aligned at their original azimuth.
    // - uMain maps [0, 1] -> [W, 1.0], so at u01 = 0 it samples tex(W, v).
    // - On the blend zone u01 in [1.0 - W, 1.0], t goes 0 -> 1, sampling uWrap = t * W (0 -> W).
    // - At u01 = 1.0 - W (t=0): smoothstep=0 -> tex(uMain, v) (C1 continuous).
    // - At u01 = 1.0 (t=1):     smoothstep=1 -> tex(W, v) == sample at u01 = 0.0 (100% seamless!).
    const float W = 0.09;
    float u01 = fract(u - W * 0.5);
    float uMain = W + u01 * (1.0 - W);
    vec3 colMain = texture2D(tex, vec2(uMain, v)).rgb;
    if (u01 > 1.0 - W) {
      float t = (u01 - (1.0 - W)) / W;
      float blend = smoothstep(0.0, 1.0, t);
      vec3 colWrap = texture2D(tex, vec2(t * W, v)).rgb;
      return mix(colMain, colWrap, blend);
    }
    return colMain;
  }

  vec3 gradePacificaGoldenHour(vec3 goldenCol) {
    // Cinematic Golden Hour contrast & slight darkening for richer sunset clouds & LA skyline
    float goldenLum = dot(goldenCol, vec3(0.2126, 0.7152, 0.0722));
    vec3 goldenGraded = pow(max(goldenCol, vec3(0.0)), vec3(1.08)) * 0.84;
    return mix(goldenGraded, goldenCol * 0.94, smoothstep(0.65, 1.0, goldenLum) * 0.65);
  }

  vec3 samplePacificaSky(sampler2D skyTex, vec3 dir, float nightFactor, vec3 moonDir, float includeStars) {
    vec3 d = normalize(dir);
    vec2 uv = pacificaEquirectUv(d);
    vec2 horUv = vec2(uv.x, max(uv.y, 0.501));
    vec3 goldenCol = sampleSeamlessEquirect(skyTex, uv.x, uv.y);
    if (d.y < -0.002) {
      vec3 horCol = sampleSeamlessEquirect(skyTex, horUv.x, horUv.y);
      goldenCol = mix(goldenCol, horCol * 0.90, smoothstep(-0.002, -0.06, d.y));
    }
    goldenCol = gradePacificaGoldenHour(goldenCol);
    if (nightFactor <= 0.001) {
      return goldenCol;
    }

    vec3 skySample = sampleSeamlessEquirect(skyTex, horUv.x, horUv.y);
    float lum = dot(skySample, vec3(0.2126, 0.7152, 0.0722));
    // Grounded silhouette detection: above d.y=0.28 is always pure sky; below, dark terrain/buildings/palms silhouette cleanly
    float rawSkyMask = smoothstep(0.16, 0.32, lum);
    float skyMask = mix(rawSkyMask, 1.0, smoothstep(0.16, 0.28, d.y));

    float elev = max(0.0, d.y);
    vec3 nightZenith = vec3(0.006, 0.014, 0.038);
    vec3 nightHorizon = vec3(0.022, 0.042, 0.088);
    vec3 nightSky = mix(nightHorizon, nightZenith, pow(elev, 0.52));

    float moonGlow = pow(max(0.0, dot(d, moonDir)), 14.0) * 0.10
                   + pow(max(0.0, dot(d, moonDir)), 180.0) * 0.50;
    nightSky += vec3(0.55, 0.72, 1.0) * moonGlow;

    float inlandMask = smoothstep(0.12, -0.30, d.z);
    vec3 silCol = skySample * 0.045 * vec3(0.45, 0.58, 0.95);
    float cityGlow = exp(-elev * 58.0) * inlandMask * (1.0 - skyMask * 0.65);
    silCol += vec3(0.22, 0.12, 0.045) * cityGlow;

    if (includeStars > 0.5 && inlandMask > 0.05 && d.y > 0.001 && d.y < 0.032 && skyMask < 0.65) {
      // Isotropic angular window grid (~0.15 deg x 0.08 deg) for crisp distant LA city lights
      vec2 cityGrid = floor(vec2(uv.x * 2400.0, asin(clamp(d.y, 0.0, 1.0)) * 760.0));
      float ch = fract(sin(dot(cityGrid, vec2(127.1, 311.7))) * 43758.5453);
      float windowLight = smoothstep(0.90, 0.995, ch) * (1.0 - skyMask) * inlandMask;
      silCol += vec3(1.0, 0.72, 0.34) * windowLight * 0.32;
    }

    vec3 nightCol = mix(silCol, nightSky, skyMask);

    if (includeStars > 0.5 && d.y > 0.07 && skyMask > 0.6) {
      vec2 starCell = floor(vec2(uv.x * 480.0, d.y * 240.0));
      vec2 starLocal = fract(vec2(uv.x * 480.0, d.y * 240.0)) - 0.5;
      float sh = fract(sin(dot(starCell, vec2(41.3, 289.1))) * 43758.5453);
      if (sh > 0.986) {
        float r = length(starLocal);
        float star = smoothstep(0.32, 0.04, r) * (sh - 0.986) * 70.0;
        nightCol += vec3(0.75, 0.85, 1.0) * star * skyMask * smoothstep(0.07, 0.25, d.y);
      }
    }

    return mix(goldenCol, nightCol, nightFactor);
  }
`;

export class ImGefildeScene {
  // Exact world direction of the visible sunset sun in `textures/airport_golden_hour_bg.jpg`
  // (inverse-mapped from skyDome shader: az ≈ 0.8074, elev ≈ 5.9° above horizon)
  private static readonly GOLDEN_SKY_SUN_DIR = new THREE.Vector3(-0.35069, 0.10367, 0.93065).normalize();
  private static readonly NAZARE_DAY_SUN_DIR = new THREE.Vector3(-0.46, 0.56, 0.68).normalize();
  private static readonly PACIFICA_MOON_DIR = new THREE.Vector3(0.42, 0.32, 0.85).normalize();
  private static readonly SKY_DOME_SUN_DIST = 148;

  public mode: AtmosphereMode = 'night';
  public parkRoot = new THREE.Group();
  private activeParkGroup = new THREE.Group();
  private parkLoadToken = 0;
  private activeParkMaterials: THREE.MeshStandardMaterial[] = [];
  private pacificaParkMaterials: Array<{
    mat: THREE.MeshStandardMaterial;
    kind: 'glossy' | 'wet_asphalt' | 'palm_fronds' | 'palm_thatch' | 'default';
  }> = [];
  /** Vertices of the Pacifica concrete whose baked colour is blown sand, with their original colours. */
  private pacificaRimSand: Array<{ attr: THREE.BufferAttribute; index: Uint32Array; day: Float32Array }> = [];
  private pacificaRimSandAtNight = false;
  private activeOuterGroundMat: THREE.MeshStandardMaterial | null = null;
  public currentParkId: string = 'im_gefilde';
  private currentQuality: 'high' | 'medium' | 'low' = 'high';
  private readonly parkSurfaceDetail = new ParkSurfaceDetail();
  private readonly farolHeadland = new FarolHeadland();
  /** Moving things, people, painted fence art and night glow of Dogtown Backyard */
  public readonly dogtownYardLife = new DogtownYardLife();
  private readonly pacificaConcrete = new PacificaConcrete();

  private sunLight: THREE.DirectionalLight;
  public readonly sunShadows: SunShadows;
  public readonly parkDetail = new ParkDetail();
  private fillLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private floodLights: THREE.SpotLight[] = [];
  private skyDome: THREE.Mesh;
  private pacificaSkyDome: THREE.Mesh;
  private nazareSkyDome: THREE.Mesh;
  private nightCityBackdrop: THREE.Mesh;
  private sunLensFlare: SunLensFlare;
  private skyUniforms: {
    uMode: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
  };
  private pacificaSkyUniforms: {
    uPacificaSkyTex: { value: THREE.Texture | null };
    uSkyTexelSize: { value: THREE.Vector2 };
    uNightFactor: { value: number };
    uTime: { value: number };
    uMoonDir: { value: THREE.Vector3 };
  };
  private nazareSkyUniforms: {
    uNazareSkyTex: { value: THREE.Texture | null };
    uNightFactor: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uMoonDir: { value: THREE.Vector3 };
  };
  private pacificaTimeUniform = { value: 0.0 };
  private pacificaSunDirUniform = { value: ImGefildeScene.GOLDEN_SKY_SUN_DIR.clone() };
  private pacificaNightFactorUniform = { value: 0.0 };
  private pacificaBigSwellUniform = { value: 0.0 };
  private pacificaOceanWaveTime = 0.0;
  private pacificaLastUpdateTimeSec: number | null = null;
  private pacificaOceanMat: THREE.ShaderMaterial | null = null;

  private nightEnvMap: THREE.Texture | null = null;
  private goldenEnvMap: THREE.Texture | null = null;
  private nazareDayEnvMap: THREE.Texture | null = null;
  private pacificaSkyTex: THREE.Texture | null = null;
  private pacificaGoldenEnvRT: THREE.WebGLRenderTarget | null = null;
  private pacificaNightEnvRT: THREE.WebGLRenderTarget | null = null;
  private nazareSkyTex: THREE.Texture | null = null;
  private nazareDayEnvRT: THREE.WebGLRenderTarget | null = null;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer) {
    this.activeParkGroup.name = 'activeParkGroup';
    this.parkRoot.add(this.activeParkGroup);
    this.scene.add(this.parkRoot);

    const onIOS = this.isIOS();
    if (onIOS) {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    }

    // 1. Nighttime Stadium Floodlight + Moon/Sky Bounce + Fill Lighting
    this.hemiLight = new THREE.HemisphereLight(0x213e69, 0x121720, 0.72);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xeef6ff, 1.75);
    this.sunLight.position.set(14, 22, -10);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 85;
    const d = 26;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.015;
    this.scene.add(this.sunLight);
    this.sunShadows = new SunShadows(renderer, this.sunLight);
    this.sunShadows.setSize(2048);
    this.sunShadows.reach = IS_PHONE ? 32 : 55;

    // Subtle cool night bounce fill from opposite azimuth so shadows have realistic ambient detail
    this.fillLight = new THREE.DirectionalLight(0x5278b8, 0.32);
    this.fillLight.position.set(-20, 15, 16);
    this.scene.add(this.fillLight);

    // 2. Night Sky Dome mapped with the alpine night photo (`textures/night_sky_alps.jpg`)
    const texLoader = new THREE.TextureLoader();
    const nightSkyTex = texLoader.load(resolveAssetUrl('textures/night_sky_alps.jpg?v=2'));
    nightSkyTex.colorSpace = THREE.SRGBColorSpace;
    nightSkyTex.wrapS = THREE.MirroredRepeatWrapping;
    nightSkyTex.wrapT = THREE.MirroredRepeatWrapping;
    nightSkyTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    nightSkyTex.generateMipmaps = false;
    nightSkyTex.minFilter = THREE.LinearFilter;
    nightSkyTex.magFilter = THREE.LinearFilter;

    const skyGlow = IS_PHONE ? createSkyGlow() : null;
    const goldenSkyTex = texLoader.load(resolveAssetUrl('textures/airport_golden_hour_bg.jpg?v=1'), (tex) => {
      if (skyGlow) bakeSkyGlow(skyGlow, tex.image);
    });
    goldenSkyTex.colorSpace = THREE.SRGBColorSpace;
    goldenSkyTex.wrapS = THREE.RepeatWrapping;
    goldenSkyTex.wrapT = THREE.ClampToEdgeWrapping;
    goldenSkyTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    goldenSkyTex.generateMipmaps = false;
    goldenSkyTex.minFilter = THREE.LinearFilter;
    goldenSkyTex.magFilter = THREE.LinearFilter;

    this.skyUniforms = {
      uMode: { value: 1.0 },
      uSunDir: { value: this.sunLight.position.clone().normalize() },
      uTime: { value: 0.0 },
    };

    const skyGeo = new THREE.SphereGeometry(150, 48, 32);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        ...this.skyUniforms,
        uSkyTex: { value: nightSkyTex },
        uGoldenSkyTex: { value: goldenSkyTex },
        uSkyGlow: { value: skyGlow },
      },
      defines: IS_PHONE ? { SKY_GLOW: '0.7' } : {},
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uMode;
        uniform sampler2D uSkyTex;
        uniform sampler2D uGoldenSkyTex;
        uniform sampler2D uSkyGlow;
        varying vec3 vWorldPos;
        varying vec2 vUv;

        void main() {
          vec3 dir = normalize(vWorldPos);
          float az = atan(dir.z, dir.x) / (2.0 * 3.14159265) + 0.5;

          if (uMode < 0.5) {
            // Golden Hour 360 equirectangular upper-hemisphere sky + distant tree line
            float elevNorm = clamp(asin(clamp(dir.y, -0.02, 1.0)) / (0.5 * 3.14159265), 0.0, 1.0);
            vec2 skyUv = vec2(az, clamp(0.015 + elevNorm * 0.98, 0.005, 0.995));
            vec3 texCol = texture2D(uGoldenSkyTex, skyUv).rgb;
            #ifdef SKY_GLOW
              texCol = 1.0 - (1.0 - texCol) * (1.0 - texture2D(uSkyGlow, skyUv).rgb * SKY_GLOW);
            #endif
            vec3 goldenGround = vec3(0.055, 0.042, 0.036);
            float horizonBlend = smoothstep(-0.04, 0.02, dir.y);
            vec3 col = mix(goldenGround, texCol, horizonBlend);
            gl_FragColor = vec4(col, 1.0);
            return;
          }

          float elev = max(0.0, dir.y);
          // Sample the portrait night photo around the dome: 4 mirrored copies (90 deg each) keep its
          // proportions; the image bottom (mountains & fir trees) sits right on the horizon.
          vec2 skyUv = vec2(az * 4.0, clamp(elev * 1.15 + 0.02, 0.01, 0.99));
          vec3 texCol = texture2D(uSkyTex, skyUv).rgb * 1.2;

          vec3 nightGround = vec3(0.004, 0.008, 0.014);
          float horizonBlend = smoothstep(-0.04, 0.06, dir.y);
          vec3 col = mix(nightGround, texCol, horizonBlend);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyDome);

    // 2b. Dedicated 360 California Coastal & LA Sky Dome for `pacifica_bowl` ONLY
    this.pacificaSkyUniforms = {
      uPacificaSkyTex: { value: null },
      uSkyTexelSize: { value: new THREE.Vector2(1 / 2912, 1 / 1440) },
      uNightFactor: { value: 0.0 },
      uTime: { value: 0.0 },
      uMoonDir: { value: ImGefildeScene.PACIFICA_MOON_DIR.clone() },
    };
    const pacificaSkyGeo = new THREE.SphereGeometry(950, 64, 32);
    const pacificaSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        ...this.pacificaSkyUniforms,
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uPacificaSkyTex;
        uniform vec2 uSkyTexelSize;
        uniform float uNightFactor;
        uniform vec3 uMoonDir;
        varying vec3 vWorldPos;
        ${PACIFICA_SKY_SAMPLE_GLSL}

        vec3 sampleSeamlessEquirectCAS(sampler2D tex, float u, float v, vec2 texelSize) {
          vec3 c = sampleSeamlessEquirect(tex, u, v);
          vec3 n = sampleSeamlessEquirect(tex, u, clamp(v + texelSize.y, 0.001, 0.999));
          vec3 s = sampleSeamlessEquirect(tex, u, clamp(v - texelSize.y, 0.001, 0.999));
          vec3 e = sampleSeamlessEquirect(tex, u + texelSize.x, v);
          vec3 w = sampleSeamlessEquirect(tex, u - texelSize.x, v);

          vec3 mn = min(c, min(min(n, s), min(e, w)));
          vec3 mx = max(c, max(max(n, s), max(e, w)));
          vec3 avg = 0.25 * (n + s + e + w);
          // Adaptive sharpening strength (stronger on gentle edges, softer on extreme contrast to prevent halos)
          float localContrast = max(max(mx.r - mn.r, mx.g - mn.g), mx.b - mn.b);
          float sharpAmount = mix(0.85, 0.35, smoothstep(0.08, 0.45, localContrast));
          vec3 sharpened = c + (c - avg) * sharpAmount;
          // Clamp to slightly expanded neighbor envelope to prevent ringing/halos
          return clamp(sharpened, mn * 0.96, mx * 1.04);
        }

        void main() {
          vec3 dir = normalize(vWorldPos);
          vec3 col;
          if (uNightFactor < 0.99) {
            vec2 uv = pacificaEquirectUv(dir);
            vec3 goldenCol = sampleSeamlessEquirectCAS(uPacificaSkyTex, uv.x, uv.y, uSkyTexelSize);
            if (dir.y < -0.002) {
              vec2 horUv = vec2(uv.x, max(uv.y, 0.501));
              vec3 horCol = sampleSeamlessEquirectCAS(uPacificaSkyTex, horUv.x, horUv.y, uSkyTexelSize);
              goldenCol = mix(goldenCol, horCol * 0.90, smoothstep(-0.002, -0.06, dir.y));
            }
            goldenCol = gradePacificaGoldenHour(goldenCol);
            if (uNightFactor <= 0.001) {
              col = goldenCol;
            } else {
              vec3 nightCol = samplePacificaSky(uPacificaSkyTex, dir, 1.0, uMoonDir, 1.0);
              col = mix(goldenCol, nightCol, uNightFactor);
            }
          } else {
            col = samplePacificaSky(uPacificaSkyTex, dir, uNightFactor, uMoonDir, 1.0);
          }
          // Eliminate vertical UV-clamped/horizon-stretched stripes in the lower hemisphere
          if (dir.y < -0.01) {
            float lowerBlend = smoothstep(-0.01, -0.14, dir.y);
            vec3 goldenOceanMist = vec3(0.055, 0.075, 0.098);
            vec3 nightDeepNavy = vec3(0.006, 0.014, 0.032);
            vec3 lowerCol = mix(goldenOceanMist, nightDeepNavy, uNightFactor);
            col = mix(col, lowerCol, lowerBlend);
          }
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.pacificaSkyDome = new THREE.Mesh(pacificaSkyGeo, pacificaSkyMat);
    this.pacificaSkyDome.name = 'Pacifica_SkyDome_360';
    this.pacificaSkyDome.renderOrder = -100;
    this.pacificaSkyDome.visible = false;
    this.scene.add(this.pacificaSkyDome);

    // 2c. Dedicated 360° Photographic Atlantic Storm Sky Dome for `nazare_farol`
    this.nazareSkyUniforms = {
      uNazareSkyTex: { value: null },
      uNightFactor: { value: 0.0 },
      uSunDir: { value: ImGefildeScene.NAZARE_DAY_SUN_DIR.clone() },
      uMoonDir: { value: ImGefildeScene.PACIFICA_MOON_DIR.clone() },
    };
    const nazareSkyGeo = new THREE.SphereGeometry(950, 64, 32);
    const nazareSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.nazareSkyUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNazareSkyTex;
        uniform float uNightFactor;
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        varying vec3 vWorldPos;

        vec2 nazareEquirectUv(vec3 dir) {
          float u = atan(dir.z, dir.x) * 0.15915494 + 0.5;
          float v = asin(clamp(dir.y, -1.0, 1.0)) * 0.31830989 + 0.5;
          return vec2(u, v);
        }

        void main() {
          vec3 d = normalize(vWorldPos);
          vec2 uv = nazareEquirectUv(d);
          vec3 stormCol = texture2D(uNazareSkyTex, uv).rgb;

          // Subtle moody contrast polish so dramatic Atlantic storm clouds read crisply
          stormCol = pow(max(stormCol, vec3(0.0)), vec3(1.04)) * 0.98;

          // Keep lower hemisphere aligned with stormy slate-teal Atlantic ocean below horizon
          if (d.y < -0.02) {
            vec3 deepSea = vec3(0.055, 0.105, 0.125);
            stormCol = mix(stormCol, deepSea, smoothstep(-0.02, -0.35, d.y) * 0.55);
          }

          // Dramatic moonlit Atlantic storm night mode
          float elev = max(0.0, d.y);
          vec3 nightTint = stormCol * vec3(0.11, 0.17, 0.28);
          vec3 nightZenith = vec3(0.008, 0.018, 0.044);
          vec3 nightCol = mix(nightTint, nightZenith, pow(elev, 0.72) * 0.48);
          float moonDot = max(0.0, dot(d, normalize(uMoonDir)));
          nightCol += vec3(0.55, 0.74, 1.0) * (pow(moonDot, 16.0) * 0.12 + pow(moonDot, 200.0) * 0.55);
          if (d.y < 0.0) {
            nightCol = mix(nightCol, vec3(0.008, 0.018, 0.032), smoothstep(0.0, -0.18, d.y));
          }

          vec3 col = mix(stormCol, nightCol, uNightFactor);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.nazareSkyDome = new THREE.Mesh(nazareSkyGeo, nazareSkyMat);
    this.nazareSkyDome.name = 'Nazare_Atlantic_SkyDome';
    this.nazareSkyDome.renderOrder = -100;
    this.nazareSkyDome.visible = false;
    this.scene.add(this.nazareSkyDome);

    // Keep a dummy hidden mesh reference for compatibility
    this.nightCityBackdrop = new THREE.Mesh();
    this.nightCityBackdrop.visible = false;

    // 3. Perimeter Floodlights illuminating the skatepark concrete (no visible sky glow sprites or stars)
    const poleCoords: [number, number, number, number][] = [
      [-12.5, -19.5, -2.0, -12.0],
      [8.5, -20.5, 1.5, -13.0],
      [13.8, -6.5, 2.5, -2.0],
      [13.2, 9.5, 2.0, 5.0],
      [-13.2, 6.5, -2.5, 3.0],
      [-10.5, 18.5, -2.2, 13.8],
    ];

    poleCoords.forEach(([px, pz, tx, tz]) => {
      const spot = new THREE.SpotLight(0xffe8cc, 16.5, 58, Math.PI * 0.42, 0.65, 1.5);
      spot.position.set(px, 13.5, pz);
      spot.target.position.set(tx, 0.4, tz);
      spot.castShadow = false;
      spot.visible = true;
      this.scene.add(spot);
      this.scene.add(spot.target);
      this.floodLights.push(spot);
    });

    this.withPMREM((pmrem) => {
      this.nightEnvMap = this.buildNightIBL(pmrem);
      this.goldenEnvMap = this.buildGoldenIBL(pmrem);
      this.nazareDayEnvMap = this.buildNazareDayIBL(pmrem);
    });

    this.sunLensFlare = new SunLensFlare(this.scene);
    this.sunLensFlare.setSunWorldPosition(
      ImGefildeScene.GOLDEN_SKY_SUN_DIR.clone().multiplyScalar(ImGefildeScene.SKY_DOME_SUN_DIST)
    );

    this.setAtmosphereMode('night');
  }

  private isIOS(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return (
      /iPad|iPhone|iPod|CriOS|FxiOS|EdgiOS/i.test(ua) ||
      (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
    );
  }

  private isIOSOrMobile(): boolean {
    return IS_PHONE || this.renderer.capabilities.maxTextureSize < 8192;
  }

  private withPMREM<T>(fn: (pmrem: THREE.PMREMGenerator) => T): T {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    try {
      return fn(pmrem);
    } finally {
      pmrem.dispose();
    }
  }

  private buildNightIBL(pmrem: THREE.PMREMGenerator): THREE.Texture {
    const envScene = new THREE.Scene();
    const geo = new THREE.SphereGeometry(20, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vec3 sky = mix(vec3(0.08, 0.14, 0.25), vec3(0.01, 0.02, 0.05), max(0.0, vDir.y));
          vec3 ground = vec3(0.12, 0.14, 0.18);
          vec3 col = vDir.y >= 0.0 ? sky : ground;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(geo, mat));
    const rt = pmrem.fromScene(envScene, 0.03);
    geo.dispose();
    mat.dispose();
    return rt.texture;
  }

  private buildNazareDayIBL(pmrem: THREE.PMREMGenerator): THREE.Texture {
    const envScene = new THREE.Scene();
    const geo = new THREE.SphereGeometry(20, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          // Crisp sunny Portuguese Atlantic sky + sunlit limestone ground bounce
          vec3 sky = mix(vec3(0.72, 0.85, 0.95), vec3(0.16, 0.44, 0.78), pow(max(0.0, vDir.y), 0.65));
          vec3 ground = vec3(0.34, 0.31, 0.27);
          vec3 col = vDir.y >= 0.0 ? sky : ground;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(geo, mat));
    const rt = pmrem.fromScene(envScene, 0.03);
    geo.dispose();
    mat.dispose();
    return rt.texture;
  }

  private buildGoldenIBL(pmrem: THREE.PMREMGenerator): THREE.Texture {
    const envScene = new THREE.Scene();
    const geo = new THREE.SphereGeometry(20, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          // Rich warm sunset horizon fading into deep twilight zenith & shadow ground for contrasty IBL
          vec3 sky = mix(vec3(0.46, 0.24, 0.11), vec3(0.08, 0.13, 0.26), pow(max(0.0, vDir.y), 0.75));
          vec3 ground = vec3(0.06, 0.06, 0.09);
          vec3 col = vDir.y >= 0.0 ? sky : ground;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(geo, mat));
    const rt = pmrem.fromScene(envScene, 0.03);
    geo.dispose();
    mat.dispose();
    return rt.texture;
  }

  private bakeEquirectPMREMDownscaled(
    pmrem: THREE.PMREMGenerator,
    tex: THREE.Texture
  ): THREE.WebGLRenderTarget {
    // Downscale 8K/2.5K equirectangular skybox onto a small canvas before PMREM
    // baking so Three.js never allocates 800MB+ of HalfFloat cubeUV staging targets.
    // 1024 wide gives the size of the maps baked with fromScene(): shaders depend on it, so day and night share them.
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    let tempCanvasTex: THREE.CanvasTexture | null = null;
    try {
      const ctx = canvas.getContext('2d');
      if (ctx && tex.image) {
        ctx.drawImage(tex.image as CanvasImageSource, 0, 0, 1024, 512);
        tempCanvasTex = new THREE.CanvasTexture(canvas);
        tempCanvasTex.colorSpace = THREE.SRGBColorSpace;
        tempCanvasTex.mapping = THREE.EquirectangularReflectionMapping;
        tempCanvasTex.generateMipmaps = false;
        tempCanvasTex.minFilter = THREE.LinearFilter;
        tempCanvasTex.magFilter = THREE.LinearFilter;
        tempCanvasTex.needsUpdate = true;
        return pmrem.fromEquirectangular(tempCanvasTex);
      }
      return pmrem.fromEquirectangular(tex);
    } finally {
      tempCanvasTex?.dispose();
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  private ensurePacificaSkyAssets(tex: THREE.Texture): void {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    this.pacificaSkyTex = tex;
    this.pacificaSkyUniforms.uPacificaSkyTex.value = tex;
    const img = tex.image as { width?: number; height?: number } | undefined;
    if (img && img.width && img.height) {
      this.pacificaSkyUniforms.uSkyTexelSize.value.set(1 / img.width, 1 / img.height);
    }

    if (!this.pacificaGoldenEnvRT || !this.pacificaNightEnvRT) {
      this.withPMREM((pmrem) => {
        if (!this.pacificaGoldenEnvRT) {
          this.pacificaGoldenEnvRT = this.bakeEquirectPMREMDownscaled(pmrem, tex);
        }
        if (!this.pacificaNightEnvRT) {
          this.pacificaNightEnvRT = this.buildPacificaNightIBL(pmrem);
        }
      });
    }
  }

  private ensureNazareSkyAssets(tex: THREE.Texture): void {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    this.nazareSkyTex = tex;
    this.nazareSkyUniforms.uNazareSkyTex.value = tex;

    if (!this.nazareDayEnvRT) {
      this.withPMREM((pmrem) => {
        if (!this.nazareDayEnvRT) {
          this.nazareDayEnvRT = this.bakeEquirectPMREMDownscaled(pmrem, tex);
        }
      });
    }
  }

  private buildPacificaNightIBL(pmrem: THREE.PMREMGenerator): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    const geo = new THREE.SphereGeometry(20, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vec3 sky = mix(vec3(0.06, 0.11, 0.22), vec3(0.01, 0.02, 0.05), max(0.0, vDir.y));
          float inland = smoothstep(0.15, -0.35, vDir.z) * exp(-abs(vDir.y) * 5.0);
          sky += vec3(0.18, 0.09, 0.04) * inland;
          vec3 oceanGround = mix(vec3(0.03, 0.06, 0.10), vec3(0.07, 0.08, 0.11), smoothstep(0.2, -0.4, vDir.z));
          vec3 col = vDir.y >= 0.0 ? sky : oceanGround;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(geo, mat));
    const rt = pmrem.fromScene(envScene, 0.03);
    geo.dispose();
    mat.dispose();
    return rt;
  }

  private createPacificaOceanMaterial(options?: {
    waterY?: number;
    swellScale?: number;
    isNazare?: boolean;
  }): THREE.ShaderMaterial {
    const isNight = this.mode === 'night';
    const waterY = options?.waterY ?? -0.46;
    const swellScale = options?.swellScale ?? 1.0;
    const isNazare = options?.isNazare ? 1.0 : 0.0;
    return new THREE.ShaderMaterial({
      side: THREE.FrontSide,
      transparent: true,
      depthWrite: !options?.isNazare,
      fog: false,
      uniforms: {
        uTime: { value: this.pacificaTimeUniform.value },
        uWaveTime: { value: this.pacificaOceanWaveTime },
        uBigSwellFactor: this.pacificaBigSwellUniform,
        uWaterY: { value: waterY },
        uSwellScale: { value: swellScale },
        uIsNazare: { value: isNazare },
        uSunDir: {
          value: (isNight
            ? ImGefildeScene.PACIFICA_MOON_DIR
            : ImGefildeScene.GOLDEN_SKY_SUN_DIR
          ).clone(),
        },
        uMoonDir: { value: ImGefildeScene.PACIFICA_MOON_DIR.clone() },
        uSunColor: { value: new THREE.Color(isNight ? 0x8ab8f0 : 0xffb874) },
        uSkyHorizonColor: { value: new THREE.Color(isNight ? 0x081122 : 0xb4704c) },
        uShallowColor: { value: new THREE.Color(isNight ? 0x072638 : isNazare > 0.5 ? 0x117a82 : 0x168d89) },
        uDeepColor: { value: new THREE.Color(isNight ? 0x030e1c : isNazare > 0.5 ? 0x062742 : 0x0a3952) },
        uNightFactor: { value: isNight ? 1.0 : 0.0 },
        uSkyTex: { value: isNazare > 0.5 ? this.nazareSkyTex : this.pacificaSkyTex },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uWaveTime;
        uniform float uBigSwellFactor;
        uniform float uWaterY;
        uniform float uSwellScale;
        uniform float uIsNazare;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vWaveCrest;
        varying float vWaveHeight;

        void addGerstnerWave(
          vec2 xz,
          vec2 dir,
          float wavelength,
          float steepness,
          float amp,
          float speed,
          float ampScale,
          float steepScale,
          inout vec3 disp,
          inout vec3 dPdx,
          inout vec3 dPdz
        ) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.81 / k) * speed;
          vec2 d = normalize(dir);
          float f = k * (dot(d, xz) - c * uWaveTime);
          float a = amp * ampScale;
          float q = steepness * steepScale;

          float cosF = cos(f);
          float sinF = sin(f);

          disp.x += d.x * (q * a * cosF);
          disp.y += a * sinF;
          disp.z += d.y * (q * a * cosF);

          float ka = k * a;
          float qka = q * ka;
          dPdx += vec3(-d.x * d.x * qka * sinF, d.x * ka * cosF, -d.x * d.y * qka * sinF);
          dPdz += vec3(-d.x * d.y * qka * sinF, d.y * ka * cosF, -d.y * d.y * qka * sinF);
        }

        void main() {
          vec2 xz = position.xz;
          // Pacifica locks z <= 29.15m cleanly under wet-sand shoreline; Nazaré rolls big Atlantic swells offshore
          float pacificaShoreRamp = smoothstep(29.15, 37.0, xz.y);
          float pacificaFarTaper = 1.0 - smoothstep(210.0, 415.0, xz.y);
          float pacificaLatTaper = 1.0 - smoothstep(420.0, 620.0, abs(xz.x));
          float pacificaMask = pacificaShoreRamp * pacificaFarTaper * pacificaLatTaper;

          float nazareDist = length(xz - vec2(0.0, 40.0));
          float nazareMask = 1.0 - smoothstep(180.0, 360.0, nazareDist);
          float baseMask = mix(pacificaMask, nazareMask, uIsNazare);

          float swellAmpMul = (1.0 + uBigSwellFactor * 1.45) * uSwellScale;
          float swellSteepMul = (1.0 + uBigSwellFactor * 0.65) * mix(1.0, 1.35, uIsNazare);
          float ampScale = baseMask * swellAmpMul;
          float steepScale = baseMask * swellSteepMul;

          float swashPulse = 0.5 + 0.5 * sin(xz.x * 0.11 + uWaveTime * 1.35 + 0.75 * sin(xz.x * 0.047 - uWaveTime * 0.42));
          float swashLift = (1.0 - uIsNazare) * smoothstep(28.68, 29.32, xz.y)
                          * (1.0 - smoothstep(30.0, 34.5, xz.y))
                          * 0.048 * swashPulse * swellAmpMul;

          vec3 disp = vec3(0.0);
          vec3 dPdx = vec3(1.0, 0.0, 0.0);
          vec3 dPdz = vec3(0.0, 0.0, 1.0);

          // 4 directional coastal Gerstner wave trains rolling shoreward
          addGerstnerWave(xz, mix(vec2(0.14, -0.99), vec2(0.86, -0.51), uIsNazare),  mix(24.0, 44.0, uIsNazare), 0.28, 0.22,  0.92, ampScale, steepScale, disp, dPdx, dPdz);
          addGerstnerWave(xz, mix(vec2(-0.26, -0.965), vec2(0.72, -0.69), uIsNazare), mix(15.0, 29.0, uIsNazare), 0.25, 0.13,  1.05, ampScale, steepScale, disp, dPdx, dPdz);
          addGerstnerWave(xz, mix(vec2(0.36, -0.933), vec2(0.92, -0.38), uIsNazare),  mix(9.8, 18.0, uIsNazare), 0.22, 0.075, 1.18, ampScale, steepScale, disp, dPdx, dPdz);
          addGerstnerWave(xz, mix(vec2(-0.12, -0.993), vec2(0.54, -0.84), uIsNazare), mix(6.8, 12.0, uIsNazare), 0.18, 0.045, 1.32, ampScale, steepScale, disp, dPdx, dPdz);

          float waveHeight = swashLift + disp.y;
          vec3 finalPos = vec3(xz.x + disp.x, uWaterY + waveHeight, xz.y + disp.z);
          vec3 waveNormal = normalize(cross(dPdz, dPdx));

          vec4 wp = modelMatrix * vec4(finalPos, 1.0);
          vWorldPos = wp.xyz;
          vNormal = normalize(mat3(modelMatrix) * waveNormal);
          vWaveCrest = disp.y;
          vWaveHeight = waveHeight;

          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uWaveTime;
        uniform float uBigSwellFactor;
        uniform float uIsNazare;
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyHorizonColor;
        uniform vec3 uShallowColor;
        uniform vec3 uDeepColor;
        uniform float uNightFactor;
        uniform sampler2D uSkyTex;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vWaveCrest;
        varying float vWaveHeight;

        ${PACIFICA_SKY_SAMPLE_GLSL}

        float oceanHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        // C2-smooth quintic value noise with exact analytic spatial gradient (val, d/dx, d/dz)
        vec3 oceanNoiseD(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

          float a = oceanHash(i);
          float b = oceanHash(i + vec2(1.0, 0.0));
          float c = oceanHash(i + vec2(0.0, 1.0));
          float d = oceanHash(i + vec2(1.0, 1.0));

          float k0 = a;
          float k1 = b - a;
          float k2 = c - a;
          float k3 = a - b - c + d;

          float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
          vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
          return vec3(val, grad);
        }

        float oceanNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = oceanHash(i);
          float b = oceanHash(i + vec2(1.0, 0.0));
          float c = oceanHash(i + vec2(0.0, 1.0));
          float d = oceanHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float oceanFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += a * oceanNoise(p);
            p = rot * p * 2.04 + vec2(17.3, 9.2);
            a *= 0.5;
          }
          return v;
        }

        // 4-octave rotated/domain-warped capillary wave height & exact gradient (dH/dx, dH/dz)
        // across two opposing Pacific wind/swell travel directions (0.25m -> 4.5m scales)
        vec3 evalCapillaryWaveNormals(vec2 xz, float dist, float t, float wt, float swellFactor) {
          vec3 wLow = oceanNoiseD(xz * 0.19 + vec2(0.0, wt * 0.18));
          vec3 wMid = oceanNoiseD(xz * 0.54 + vec2(-t * 0.09, wt * 0.27));
          vec3 wHigh = oceanNoiseD(xz * 1.48 + vec2(t * 0.13, wt * 0.36));
          vec2 warpPos = xz + vec2(wLow.x - 0.5, wMid.x - 0.5) * 1.85;

          float distAtten = 1.0 / (1.0 + dist * 0.012);
          float h = 0.0;
          vec2 grad = vec2(0.0);

          // Octave wavelengths: 4.50m, 1.85m, 0.72m, 0.26m
          vec2 dirA = normalize(vec2(0.18, -0.984));
          vec2 dirB = normalize(vec2(-0.64, 0.768));
          mat2 octRot = mat2(0.766, -0.643, 0.643, 0.766);

          float k = 1.396;
          float amp = 0.056;
          float spd = 1.65;

          for (int i = 0; i < 4; i++) {
            float nyquist = 1.0 / (1.0 + pow(dist * k * 0.0011, 2.0));
            float phaseWarp = 3.1 * wLow.x + 1.75 * wMid.x + 0.55 * wHigh.x;

            float ph1 = dot(dirA, warpPos) * k - spd * t + phaseWarp;
            float w1 = exp(sin(ph1) - 1.0);
            vec2 dw1 = (w1 * cos(ph1) * k) * dirA;

            float kOpp = k * 1.17;
            float ph2 = dot(dirB, warpPos) * kOpp + spd * 0.86 * t - phaseWarp * 0.78;
            float w2 = exp(sin(ph2) - 1.0);
            vec2 dw2 = (w2 * cos(ph2) * kOpp) * dirB;

            // Wind-gust packet modulation breaks regular corduroy lines into organic 3D wave facets
            float packetA = 0.45 + 0.85 * wMid.x;
            float packetB = 0.45 + 0.85 * wHigh.x;
            float octW = amp * nyquist;
            h += octW * (w1 * packetA + 0.78 * w2 * packetB);
            grad += octW * (dw1 * packetA + 0.78 * dw2 * packetB);

            dirA = normalize(octRot * dirA);
            dirB = normalize(octRot * dirB);
            k *= 2.58;
            amp *= 0.46;
            spd *= 1.38;
          }

          // Add organic C2 noise gradient so ripples never show regular geometric patterns
          float nyqMid = 1.0 / (1.0 + pow(dist * 0.0045, 2.0));
          float nyqHigh = 1.0 / (1.0 + pow(dist * 0.011, 2.0));
          grad += wLow.yz * 0.075 + wMid.yz * 0.115 * nyqMid + wHigh.yz * 0.095 * nyqHigh;
          grad *= 1.52 * distAtten * (1.0 + swellFactor * 0.32);

          return vec3(h, grad);
        }

        float ggxD(float NdotH, float alpha) {
          float a2 = alpha * alpha;
          float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
          return a2 / (3.14159265 * denom * denom + 1e-5);
        }

        float ggxG(float NdotV, float NdotL, float alpha) {
          float k = alpha * 0.5;
          float gV = NdotV / (NdotV * (1.0 - k) + k + 1e-4);
          float gL = NdotL / (NdotL * (1.0 - k) + k + 1e-4);
          return gV * gL;
        }

        void main() {
          vec3 toCam = cameraPosition - vWorldPos;
          float dist = length(toCam);
          vec3 V = toCam / max(dist, 0.001);

          // Exact physical shoreline at z = 28.98m (OCEAN_WATERLINE_Z) + gentle organic swash curve
          float shoreLineZ = 28.98 + 0.25 * sin(0.13 * vWorldPos.x + 0.4) + 0.12 * cos(0.29 * vWorldPos.x - 0.7);
          float shoreDist = vWorldPos.z - shoreLineZ;
          float waterDepth = mix(max(0.0, shoreDist * 0.145 + vWaveHeight * 0.65), 18.0, uIsNazare);

          // 1. Multi-octave animated capillary wave normals
          vec3 cap = evalCapillaryWaveNormals(vWorldPos.xz, dist, uTime, uWaveTime, uBigSwellFactor);
          float rippleHeight = cap.x;
          float shallowNormalDamp = 0.52 + 0.48 * smoothstep(0.0, 0.25, waterDepth);
          vec3 N = normalize(vec3(
            vNormal.x - cap.y * shallowNormalDamp,
            max(vNormal.y, 0.14),
            vNormal.z - cap.z * shallowNormalDamp
          ));

          // 2. Beer-Lambert optical depth absorption, submerged sand & shallow animated caustics
          vec3 transmittance = exp(-waterDepth * vec3(0.46, 0.16, 0.09));

          vec3 L = normalize(uSunDir);
          float sunWrap = max(0.0, dot(N, L) * 0.60 + 0.40);

          vec2 bedPos = vWorldPos.xz - N.xz * min(waterDepth, 0.55) * 0.36;
          float sandGrain = oceanNoise(bedPos * vec2(1.5, 2.4)) * 0.14 + oceanNoise(bedPos * 6.5) * 0.06;
          vec3 sandDay = vec3(0.42, 0.31, 0.19) * (0.90 + sandGrain) * mix(0.62, 0.94, sunWrap);
          vec3 sandNight = vec3(0.024, 0.030, 0.046) * (0.90 + sandGrain);
          vec3 sandCol = mix(sandDay, sandNight, uNightFactor);

          float causticMask = smoothstep(0.015, 0.13, waterDepth) * (1.0 - smoothstep(0.45, 1.18, waterDepth));
          float caustics = 0.0;
          if (causticMask > 0.001) {
            vec2 cPos = bedPos + vec2(rippleHeight * 0.48, -rippleHeight * 0.40);
            vec2 cUv1 = mat2(0.84, -0.54, 0.54, 0.84) * (cPos * 2.15) + vec2(uTime * 0.24, -uTime * 0.18);
            vec2 cUv2 = mat2(0.72, 0.69, -0.69, 0.72) * (cPos * 3.15) + vec2(-uTime * 0.21, uTime * 0.29);
            float c1 = pow(clamp(1.0 - abs(2.0 * oceanNoise(cUv1) - 1.0), 0.0, 1.0), 5.0);
            float c2 = pow(clamp(1.0 - abs(2.0 * oceanNoise(cUv2) - 1.0), 0.0, 1.0), 5.0);
            caustics = (c1 * 0.40 + c2 * 0.38 + c1 * c2 * 1.85) * causticMask;
          }
          vec3 causticTint = mix(vec3(1.0, 0.86, 0.62) * 0.36, vec3(0.32, 0.48, 0.72) * 0.025, uNightFactor);
          vec3 seaFloorCol = sandCol + causticTint * caustics;

          // Sea-glass turquoise/emerald shallows -> deep Pacific cobalt-indigo offshore
          vec3 shallowTint = mix(uShallowColor, vec3(0.025, 0.34, 0.31), 0.35 * (1.0 - uNightFactor));
          vec3 deepCobalt = mix(vec3(0.004, 0.026, 0.072), vec3(0.003, 0.011, 0.034), uNightFactor);
          vec3 deepTint = mix(uDeepColor, deepCobalt, smoothstep(5.0, 26.0, waterDepth));
          float deepT = 1.0 - exp(-max(0.0, waterDepth - 0.30) * 0.16);
          vec3 volumeScatter = mix(shallowTint, deepTint, deepT) * mix(0.86, 1.14, sunWrap);

          vec3 waterBody = seaFloorCol * transmittance + volumeScatter * (vec3(1.0) - transmittance);

          // 3. Backlit sea-glass emerald-jade subsurface scattering (SSS) through rising waves
          float backLight = pow(max(0.0, dot(V, -L)), mix(2.8, 1.85, uBigSwellFactor));
          float crestGlow = smoothstep(0.015, mix(0.24, 0.46, uBigSwellFactor), vWaveCrest);
          float thinSlope = smoothstep(0.08, 0.48, 1.0 - vNormal.y);
          float sssFactor = (backLight * 0.85 + thinSlope * 0.45 * (0.4 + 0.6 * backLight)) * crestGlow;
          vec3 sssDay = mix(vec3(0.04, 0.44, 0.36), vec3(0.05, 0.56, 0.44), uBigSwellFactor);
          vec3 sssNight = vec3(0.014, 0.055, 0.11);
          vec3 sssTint = mix(sssDay, sssNight, uNightFactor);
          float sssStrength = (1.0 + uBigSwellFactor * 1.55) * mix(1.0, 0.32, uNightFactor);
          waterBody += sssTint * sssFactor * sssStrength * smoothstep(0.20, 1.25, waterDepth);

          // 4. Schlick Fresnel (F0 = 0.02) + distorted 360 California sky reflection
          float cosTheta = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
          vec3 reflDir = reflect(-V, N);
          if (reflDir.y < 0.005) {
            reflDir = normalize(vec3(reflDir.x, 0.005 + abs(reflDir.y) * 0.12, reflDir.z));
          }
          vec3 pacificaSkyRefl = samplePacificaSky(uSkyTex, reflDir, uNightFactor, uMoonDir, 0.0);
          vec2 nazareReflUv = pacificaEquirectUv(reflDir);
          vec3 nazareDaySkyRefl = pow(max(texture2D(uSkyTex, nazareReflUv).rgb, vec3(0.0)), vec3(1.04)) * 0.98;
          vec3 nazareNightSkyRefl = nazareDaySkyRefl * vec3(0.11, 0.17, 0.28);
          vec3 nazareSkyRefl = mix(nazareDaySkyRefl, nazareNightSkyRefl, uNightFactor);
          vec3 skyRefl = mix(pacificaSkyRefl, nazareSkyRefl, uIsNazare);

          vec3 col = mix(waterBody, skyRefl, clamp(fresnel, 0.02, 0.96));

          // 5. Dual-lobe GGX microfacet specular (tight diamond glints alpha=0.028 + warm sunset sheen alpha=0.16)
          vec3 H = normalize(L + V);
          float NdotV = max(dot(N, V), 0.001);
          float NdotL = max(dot(N, L), 0.0);
          float NdotH = max(dot(N, H), 0.0);
          float VdotH = clamp(dot(V, H), 0.0, 1.0);

          float farRoughBoost = smoothstep(55.0, 320.0, dist) * 0.022;
          float alphaGlint = 0.028 + farRoughBoost;
          float alphaSheen = 0.16 + farRoughBoost * 1.35;

          float D1 = ggxD(NdotH, alphaGlint);
          float G1 = ggxG(NdotV, NdotL, alphaGlint);
          float D2 = ggxD(NdotH, alphaSheen);
          float G2 = ggxG(NdotV, NdotL, alphaSheen);
          float Fspec = 0.02 + 0.98 * pow(1.0 - VdotH, 5.0);

          float glintSpec = (D1 * G1 * Fspec) / (4.0 * NdotV);
          float sheenSpec = (D2 * G2 * Fspec) / (4.0 * NdotV);
          float sunRadiance = mix(0.088, 0.032, uNightFactor);
          float sheenWeight = mix(0.45, 0.34, uNightFactor);
          col += uSunColor * (glintSpec * sunRadiance + sheenSpec * sunRadiance * sheenWeight);

          // 6. Multi-scale domain-warped organic lacy seafoam & undertow webbing (zero uniform parallel stripes)
          vec2 foamP = vWorldPos.xz;
          float fWarp1 = oceanFbm(foamP * 0.075 + vec2(uTime * 0.025, uWaveTime * 0.11));
          float fWarp2 = oceanFbm(foamP * 0.23 + vec2(-uTime * 0.04, uWaveTime * 0.19) + fWarp1 * 1.5);
          vec2 warpedFoamP = foamP + vec2((fWarp1 - 0.5) * 9.0 + (fWarp2 - 0.5) * 3.2, (fWarp2 - 0.5) * 4.8);

          float laceMid = oceanFbm(warpedFoamP * 0.58 + vec2(uTime * 0.08, uWaveTime * 0.26));
          float laceFine = oceanFbm(foamP * 2.25 + vec2(laceMid * 2.1 - uTime * 0.11, uWaveTime * 0.42));
          float laceMicro = oceanNoise(foamP * 7.2 + vec2(laceFine * 1.6, -uTime * 0.24));
          float cellularWeb = pow(clamp(1.0 - abs(2.0 * laceMid - 1.0), 0.0, 1.0), 2.35);
          float bubbleTexture = smoothstep(0.32, 0.80, laceFine * 0.72 + laceMicro * 0.28);
          float foamLace = clamp(cellularWeb * 0.72 + bubbleTexture * 0.45 - 0.16, 0.0, 1.0);

          float breakerReach = mix(22.0, 44.0, uBigSwellFactor);
          float longshoreSection = smoothstep(0.28, 0.76, oceanFbm(vec2(foamP.x * 0.048 + 3.1, uWaveTime * 0.04)));
          float warpedShoreDist = shoreDist
                                + (fWarp1 - 0.5) * 8.2
                                + (fWarp2 - 0.5) * 3.4
                                + 2.4 * sin(foamP.x * 0.042 + fWarp1 * 3.1);
          float surfPhase = fract(warpedShoreDist * mix(0.052, 0.040, uBigSwellFactor) + uWaveTime * 0.16);
          float breakerFront = smoothstep(0.03, 0.13, surfPhase) * (1.0 - smoothstep(0.13, 0.29, surfPhase));
          float undertowTail = smoothstep(0.10, 0.24, surfPhase) * (1.0 - smoothstep(0.24, 0.88, surfPhase));

          float surfZoneMask = smoothstep(breakerReach, 2.2, shoreDist) * smoothstep(0.25, 2.1, shoreDist);
          float sectionMod = mix(0.18, 1.15, longshoreSection);
          float crestLace = smoothstep(0.18, 0.72, bubbleTexture * 0.65 + cellularWeb * 0.45);
          float breakingCrestFoam = smoothstep(
            mix(0.44, 0.34, uBigSwellFactor),
            mix(0.80, 0.68, uBigSwellFactor),
            breakerFront * sectionMod * (0.32 + 0.92 * bubbleTexture) * (1.0 + uBigSwellFactor * 0.28)
          ) * surfZoneMask * mix(1.0, crestLace, 0.65);

          float undertowWebFoam = smoothstep(
            mix(0.56, 0.46, uBigSwellFactor),
            mix(0.88, 0.78, uBigSwellFactor),
            undertowTail * (0.28 + 0.78 * sectionMod) * foamLace * (0.85 + uBigSwellFactor * 0.25)
          ) * surfZoneMask * 0.58;

          float swashCurve = 0.5 + 0.5 * sin(uWaveTime * 1.38 + foamP.x * 0.065 + fWarp1 * 4.5);
          float swashReach = mix(1.8, 3.2, uBigSwellFactor) * (0.52 + 0.65 * swashCurve) + (fWarp2 - 0.5) * 1.3;
          float swashLip = smoothstep(0.55, 0.06, shoreDist) * smoothstep(-0.26, 0.16, shoreDist);
          float swashTail = smoothstep(swashReach, 0.12, shoreDist) * smoothstep(-0.18, 0.35, shoreDist);
          float swashFoam = max(
            swashLip * smoothstep(0.26, 0.70, bubbleTexture * 0.72 + cellularWeb * 0.38) * 0.86,
            swashTail * smoothstep(
              mix(0.48, 0.40, uBigSwellFactor),
              mix(0.84, 0.74, uBigSwellFactor),
              foamLace * (0.88 + uBigSwellFactor * 0.16)
            ) * 0.72
          );

          float crestThreshold = mix(0.16, 0.14, uBigSwellFactor);
          float crestPeak = smoothstep(crestThreshold, mix(0.32, 0.52, uBigSwellFactor), vWaveCrest);
          float steepPeak = smoothstep(0.035, mix(0.14, 0.22, uBigSwellFactor), 1.0 - vNormal.y);
          float whitecaps = (crestPeak * 0.76 + crestPeak * steepPeak * 0.65)
                          * smoothstep(mix(0.44, 0.28, uBigSwellFactor), mix(0.80, 0.66, uBigSwellFactor), laceFine * 0.72 + laceMicro * 0.28)
                          * (1.0 - smoothstep(mix(105.0, 175.0, uBigSwellFactor), mix(240.0, 340.0, uBigSwellFactor), dist));

          float foamMask = clamp(
            max(max(breakingCrestFoam, swashFoam), undertowWebFoam) + whitecaps * mix(0.66, 0.95, uBigSwellFactor),
            0.0,
            mix(0.90, 0.96, uBigSwellFactor)
          );

          float foamSunLit = clamp(dot(N, L) * 1.15 + 0.32 + (laceFine - 0.5) * 0.65 + vWaveCrest * 1.35, 0.0, 1.0);
          vec3 foamShadow = mix(vec3(0.58, 0.68, 0.78), vec3(0.68, 0.78, 0.88), uIsNazare) * mix(0.60, 0.80, bubbleTexture);
          vec3 foamDayCol = mix(foamShadow, mix(vec3(1.0, 0.94, 0.86), vec3(0.98, 0.99, 1.0), uIsNazare), foamSunLit) * (0.84 + 0.16 * laceMicro);
          vec3 foamNightCol = mix(vec3(0.05, 0.09, 0.17), vec3(0.24, 0.34, 0.50) * (1.0 + uBigSwellFactor * 0.22), foamSunLit);
          vec3 foamCol = mix(foamDayCol, foamNightCol, uNightFactor);
          col = mix(col, foamCol, foamMask * mix(0.82, 0.92, uBigSwellFactor));

          // 7. Seamless far-horizon atmospheric mist matching the 360 skybox behind the ocean
          float horizonMist = smoothstep(mix(205.0, 115.0, uIsNazare), mix(420.0, 325.0, uIsNazare), dist);
          if (horizonMist > 0.001) {
            vec3 horSampleDir = normalize(vec3(vWorldPos.x - cameraPosition.x, 0.002, vWorldPos.z - cameraPosition.z));
            vec3 pacificaHorCol = mix(
              samplePacificaSky(uSkyTex, horSampleDir, uNightFactor, uMoonDir, 0.0),
              uSkyHorizonColor,
              0.12
            );

            // For Nazaré, sample the exact skybox viewing ray directly behind this ocean fragment
            // using the identical grading + lower-hemisphere deepSea blend as Nazare_Atlantic_SkyDome
            vec3 nazareRayDir = normalize(vWorldPos - cameraPosition);
            vec2 nazareRayUv = pacificaEquirectUv(nazareRayDir);
            vec3 nazareSkyDay = pow(max(texture2D(uSkyTex, nazareRayUv).rgb, vec3(0.0)), vec3(1.04)) * 0.98;
            if (nazareRayDir.y < -0.02) {
              vec3 deepSea = vec3(0.055, 0.105, 0.125);
              nazareSkyDay = mix(nazareSkyDay, deepSea, smoothstep(-0.02, -0.35, nazareRayDir.y) * 0.55);
            }
            vec3 nazareSkyNight = nazareSkyDay * vec3(0.11, 0.17, 0.28);
            if (nazareRayDir.y < 0.0) {
              nazareSkyNight = mix(nazareSkyNight, vec3(0.008, 0.018, 0.032), smoothstep(0.0, -0.18, nazareRayDir.y));
            }
            vec3 nazareHorCol = mix(nazareSkyDay, nazareSkyNight, uNightFactor);

            vec3 horizonSkyCol = mix(pacificaHorCol, nazareHorCol, uIsNazare);
            col = mix(col, horizonSkyCol, horizonMist);
          }

          // 8. Feather leading waterline edge (Pacifica) or wide radial + bounds alpha fade (Nazaré)
          float sandT = clamp((vWorldPos.z - 22.5) / 14.5, 0.0, 1.0);
          float sandSmooth = sandT * sandT * sandT * (10.0 - 15.0 * sandT + 6.0 * sandT * sandT);
          float sandY = -0.09 - 0.92 * sandSmooth;
          float waterClearance = max(0.0, vWorldPos.y - sandY);
          float nearShoreZone = 1.0 - smoothstep(29.8, 31.5, vWorldPos.z);
          float clearanceAlpha = mix(1.0, smoothstep(0.0, 0.032, waterClearance), nearShoreZone);
          float pacificaEdgeAlpha = smoothstep(-0.35, 0.45, shoreDist) * clearanceAlpha;

          // Nazaré: dissolve smoothly to 0.0 well before the [-460..460] x [-260..460] ocean mesh edge
          float nazareRadialDist = length(vWorldPos.xz - vec2(0.0, 40.0));
          float nazareRadialFade = 1.0 - smoothstep(145.0, 355.0, nazareRadialDist);
          float nazareCamFade = 1.0 - smoothstep(160.0, 365.0, dist);
          float nazareBoundsFade =
            (1.0 - smoothstep(180.0, 400.0, abs(vWorldPos.x))) *
            (1.0 - smoothstep(190.0, 400.0, vWorldPos.z)) *
            (1.0 - smoothstep(100.0, 225.0, -vWorldPos.z));
          float nazareEdgeAlpha = nazareRadialFade * nazareCamFade * nazareBoundsFade;

          float edgeAlpha = mix(pacificaEdgeAlpha, nazareEdgeAlpha, uIsNazare);
          if (edgeAlpha <= 0.004) {
            discard;
          }

          gl_FragColor = vec4(col, edgeAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
  }

  private applyPacificaPalmWind(mat: THREE.Material): void {
    const std = mat as THREE.MeshStandardMaterial;
    std.customProgramCacheKey = () => 'pacifica_palm_wind_sss_v3';
    std.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = this.pacificaTimeUniform;
      shader.uniforms.uSunDir = this.pacificaSunDirUniform;
      shader.uniforms.uNightFactor = this.pacificaNightFactorUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uWindTime;
           varying vec2 vPalmUv;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vPalmUv = uv;
           {
             // glTF TEXCOORD_0.y is 1.0 at trunk petiole -> 0.72 at hastula -> 0.0 at forward tip.
             // Keep petiole firmly anchored at trunk while the 260-deg fan blade flexes radially in sea breeze.
             float stemWeight = clamp(1.0 - uv.y, 0.0, 1.0);
             float fanRad = length(vec2((uv.x - 0.5) * 1.45, max(0.0, 0.72 - uv.y) + max(0.0, uv.y - 0.72) * 1.4));
             float bladeMask = clamp(step(0.055, abs(uv.x - 0.5)) + step(uv.y, 0.715), 0.0, 1.0);
             float tipWeight = mix(stemWeight, clamp(0.28 + fanRad * 1.05, 0.28, 1.0), bladeMask);
             float bend = tipWeight * tipWeight;
             vec3 worldApprox = (modelMatrix * vec4(transformed, 1.0)).xyz;
             float treePhase = dot(worldApprox.xz, vec2(0.37, 0.53));
             float gust = sin(uWindTime * 1.35 + treePhase) * 0.65
                        + sin(uWindTime * 2.65 + treePhase * 1.9 + worldApprox.y * 0.4) * 0.35;
             float flutter = sin(uWindTime * 4.4 + worldApprox.x * 1.3 + worldApprox.z * 1.1) * 0.25;
             transformed.x += bend * (0.22 * gust + 0.045 * flutter);
             transformed.z += bend * (-0.26 * gust - 0.055);
             transformed.y += bend * (-0.09 * abs(gust) + 0.035 * flutter);
           }`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uSunDir;
           uniform float uNightFactor;
           varying vec2 vPalmUv;`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
             // Golden-Hour subsurface backlight translucency (subtle deep olive-amber rim glow when backlit by Pacific sun)
             vec3 sunViewDir = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
             vec3 viewForward = normalize(-vViewPosition);
             float backLit = pow(clamp(dot(viewForward, sunViewDir), 0.0, 1.0), 3.5);
             float wrapSun = max(0.0, dot(normal, sunViewDir) * 0.5 + 0.5);
             float transWrap = max(wrapSun, clamp(abs(dot(normal, sunViewDir)) * 0.55 + 0.45, 0.0, 1.0));
             float sssTerm = (backLit * 1.45 + 0.14 * max(0.0, dot(viewForward, sunViewDir))) * transWrap;
             float bladeSssMask = 1.0 - smoothstep(0.70, 0.76, vPalmUv.y) * (1.0 - smoothstep(0.035, 0.08, abs(vPalmUv.x - 0.5)));
             outgoingLight += vec3(0.14, 0.12, 0.035) * diffuseColor.rgb * sssTerm * bladeSssMask * (1.0 - uNightFactor);
           }
           #include <opaque_fragment>`
        );
    };
    std.needsUpdate = true;
  }

  private disposeMaterialTextures(mat: THREE.Material): void {
    const record = mat as unknown as Record<string, unknown>;
    const textureKeys = [
      'map',
      'normalMap',
      'roughnessMap',
      'metalnessMap',
      'aoMap',
      'emissiveMap',
      'alphaMap',
      'lightMap',
      'bumpMap',
      'displacementMap',
      'specularMap',
      'clearcoatMap',
      'clearcoatRoughnessMap',
      'clearcoatNormalMap',
      'sheenColorMap',
      'sheenRoughnessMap',
      'transmissionMap',
      'thicknessMap',
    ] as const;
    for (const key of textureKeys) {
      const tex = record[key];
      if (tex && (tex as THREE.Texture).isTexture) {
        (tex as THREE.Texture).dispose();
        record[key] = null;
      }
    }
  }

  private disposeObjectTree(root: THREE.Object3D): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();

    root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) geos.add(mesh.geometry);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        (mesh as THREE.SkinnedMesh).skeleton?.dispose();
      }
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
        (mesh as THREE.InstancedMesh).dispose();
      }
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) {
          if (m) mats.add(m);
        }
      } else if (mesh.material) {
        mats.add(mesh.material);
      }
    });

    for (const geo of geos) geo.dispose();
    for (const m of mats) {
      this.disposeMaterialTextures(m);
      m.dispose();
    }
  }

  private disposePacificaSkyResources(): void {
    this.pacificaSkyUniforms.uPacificaSkyTex.value = null;
    this.pacificaSkyDome.visible = false;
    this.skyDome.visible = true;

    if (this.pacificaGoldenEnvRT && this.scene.environment === this.pacificaGoldenEnvRT.texture) {
      this.scene.environment = this.goldenEnvMap;
    }
    if (this.pacificaNightEnvRT && this.scene.environment === this.pacificaNightEnvRT.texture) {
      this.scene.environment = this.nightEnvMap;
    }

    if (this.pacificaSkyTex) {
      this.pacificaSkyTex.dispose();
      this.pacificaSkyTex = null;
    }
    if (this.pacificaGoldenEnvRT) {
      this.pacificaGoldenEnvRT.dispose();
      this.pacificaGoldenEnvRT = null;
    }
    if (this.pacificaNightEnvRT) {
      this.pacificaNightEnvRT.dispose();
      this.pacificaNightEnvRT = null;
    }
  }

  private disposeNazareSkyResources(): void {
    this.nazareSkyUniforms.uNazareSkyTex.value = null;
    this.nazareSkyDome.visible = false;

    if (this.nazareDayEnvRT && this.scene.environment === this.nazareDayEnvRT.texture) {
      this.scene.environment = this.nazareDayEnvMap ?? this.goldenEnvMap;
    }

    if (this.nazareSkyTex) {
      this.nazareSkyTex.dispose();
      this.nazareSkyTex = null;
    }
    if (this.nazareDayEnvRT) {
      this.nazareDayEnvRT.dispose();
      this.nazareDayEnvRT = null;
    }
  }

  private clearActivePark(nextParkId?: string): void {
    this.parkSurfaceDetail.clear();
    this.pacificaConcrete.clear();
    this.farolHeadland.clear();
    this.parkDetail.clear();
    this.dogtownYardLife.clear();
    this.activeParkMaterials = [];
    this.pacificaParkMaterials = [];
    this.pacificaRimSand = [];
    this.pacificaRimSandAtNight = false;
    this.activeOuterGroundMat = null;
    this.pacificaOceanMat = null;
    this.pacificaBigSwellUniform.value = 0.0;
    this.pacificaLastUpdateTimeSec = null;

    while (this.activeParkGroup.children.length > 0) {
      const child = this.activeParkGroup.children[0];
      this.activeParkGroup.remove(child);
      this.disposeObjectTree(child);
    }

    // Defensive cleanup in case any non-activeParkGroup children were ever attached to parkRoot
    for (let i = this.parkRoot.children.length - 1; i >= 0; i--) {
      const child = this.parkRoot.children[i];
      if (child !== this.activeParkGroup) {
        this.parkRoot.remove(child);
        this.disposeObjectTree(child);
      }
    }

    if (
      nextParkId !== undefined &&
      nextParkId !== 'pacifica_bowl' &&
      nextParkId !== 'dogtown_pool' &&
      this.isIOSOrMobile()
    ) {
      this.disposePacificaSkyResources();
    }
    if (nextParkId !== undefined && nextParkId !== 'nazare_farol') {
      // Always dispose Nazaré PMREM IBL & sky resources cleanly on park switch
      this.disposeNazareSkyResources();
    }

    this.renderer.renderLists.dispose();
  }

  public async load(parkId: string = 'im_gefilde'): Promise<boolean> {
    const token = ++this.parkLoadToken;
    const loader = new GLTFLoader();
    const texLoader = new THREE.TextureLoader();
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const detailLevels = this.parkDetail.load(parkId);

    // Immediately clear & dispose outgoing park VRAM (plus Pacifica skybox on iOS/mobile when switching away)
    // BEFORE starting async network fetches & texture decoding for the next park.
    this.clearActivePark(parkId);

    const parkMaterials: THREE.MeshStandardMaterial[] = [];
    const pendingPacificaMaterials = new Map<
      THREE.MeshStandardMaterial,
      { mat: THREE.MeshStandardMaterial; kind: 'glossy' | 'wet_asphalt' | 'palm_fronds' | 'palm_thatch' | 'default' }
    >();
    let loadedParkScene: THREE.Object3D;
    let pendingPacificaOceanMat: THREE.ShaderMaterial | null = null;

    if (parkId === 'aschheim') {
      // pumptrack_aschheim.glb belongs strictly to 'aschheim' and is guarded by parkLoadToken
      const aschheimGltf = await loader.loadAsync(resolveAssetUrl('models/pumptrack_aschheim.glb?v=1'));
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(aschheimGltf.scene);
        return false;
      }
      aschheimGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
        }
      });
      loadedParkScene = aschheimGltf.scene;
    } else if (parkId === 'pacifica_bowl') {
      // Load Pacifica Beach Bowl + dedicated 360 California Coastal & LA Skybox
      // (2560x1280 mobile-safe skybox on iOS/mobile to stay well under WKWebView Jetsam limits)
      const skyPath = this.isIOSOrMobile()
        ? 'textures/pacifica_skybox_360_mobile.jpeg?v=1'
        : 'textures/pacifica_skybox_360.jpeg?v=5';
      const skyPromise = this.pacificaSkyTex
        ? Promise.resolve(this.pacificaSkyTex)
        : texLoader.loadAsync(resolveAssetUrl(skyPath));

      const [pacificaGltf, loadedSkyTex] = await Promise.all([
        loader.loadAsync(resolveAssetUrl('models/pacifica_bowl_game.glb?v=1')),
        skyPromise,
      ]);
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(pacificaGltf.scene);
        if (loadedSkyTex !== this.pacificaSkyTex) {
          loadedSkyTex.dispose();
        }
        return false;
      }

      this.ensurePacificaSkyAssets(loadedSkyTex);

      pacificaGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (mesh.name === 'Pacifica_Ocean_Water') {
            if (Array.isArray(mesh.material)) {
              for (const m of mesh.material) {
                this.disposeMaterialTextures(m);
                m.dispose();
              }
            } else if (mesh.material) {
              this.disposeMaterialTextures(mesh.material);
              mesh.material.dispose();
            }
            const oceanMat = this.createPacificaOceanMaterial();
            mesh.material = oceanMat;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.renderOrder = -10;
            mesh.geometry.computeBoundingBox();
            mesh.geometry.boundingBox?.expandByScalar(2.2);
            pendingPacificaOceanMat = oceanMat;
            return;
          }

          // Cast real bowl-lip, coping, palm & tower shadows across the 64m x 44m Pacifica bowl (tiles stay non-casting)
          mesh.castShadow = mesh.name !== 'Pacifica_Pool_Tiles';
          mesh.receiveShadow = true;

          const collectPacificaMat = (mat: THREE.Material) => {
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              if (!pendingPacificaMaterials.has(std)) {
                let kind: 'glossy' | 'palm_fronds' | 'palm_thatch' | 'default' = 'default';
                if (mesh.name === 'Pacifica_Palm_Fronds' || std.name === 'Pacifica_Palm_Fronds_Mat') {
                  std.color.setHex(0x4b5944);
                  kind = 'palm_fronds';
                } else if (mesh.name === 'Pacifica_Palm_Thatch' || std.name === 'Palm_Thatch_Mat') {
                  std.color.multiplyScalar(0.75);
                  kind = 'palm_thatch';
                } else if (
                  std.name === 'Pacifica_Pool_Tiles' ||
                  std.name === 'Tower_Window_Mat' ||
                  std.name === 'Pacifica_Surfboards_Mat'
                ) {
                  kind = 'glossy';
                }
                pendingPacificaMaterials.set(std, { mat: std, kind });
              }
            }
          };
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach(collectPacificaMat);
          } else if (mesh.material) {
            collectPacificaMat(mesh.material);
          }

          if (mesh.name === 'Pacifica_Palm_Fronds') {
            if (Array.isArray(mesh.material)) {
              for (const m of mesh.material) {
                this.applyPacificaPalmWind(m);
              }
            } else if (mesh.material) {
              this.applyPacificaPalmWind(mesh.material);
            }
          }
        }
      });
      loadedParkScene = pacificaGltf.scene;
    } else if (parkId === 'dogtown_pool') {
      // Dogtown Backyard (1975 Golden Hour Kidney Pool) — reuses the California 360 skybox (zero extra skybox bloat!)
      const skyPath = this.isIOSOrMobile()
        ? 'textures/pacifica_skybox_360_mobile.jpeg?v=1'
        : 'textures/pacifica_skybox_360.jpeg?v=5';
      const skyPromise = this.pacificaSkyTex
        ? Promise.resolve(this.pacificaSkyTex)
        : texLoader.loadAsync(resolveAssetUrl(skyPath));

      const [dogtownGltf, loadedSkyTex] = await Promise.all([
        loader.loadAsync(resolveAssetUrl('models/dogtown_pool_game.glb?v=2')),
        skyPromise,
      ]);
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(dogtownGltf.scene);
        if (loadedSkyTex !== this.pacificaSkyTex) {
          loadedSkyTex.dispose();
        }
        return false;
      }

      this.ensurePacificaSkyAssets(loadedSkyTex);

      dogtownGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          mesh.castShadow = DogtownYardLife.castsShadow(mesh);
          mesh.receiveShadow = true;

          const collectDogtownMat = (mat: THREE.Material) => {
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              if (!pendingPacificaMaterials.has(std)) {
                let kind: 'glossy' | 'palm_fronds' | 'palm_thatch' | 'default' = 'default';
                if (mesh.name === 'Dogtown_Palm_Fronds' || std.name === 'Dogtown_Palm_Fronds_Mat') {
                  kind = 'palm_fronds';
                } else if (
                  std.name === 'Dogtown_Pool_Tiles_Mat' ||
                  std.name === 'Dogtown_PoolPlaster_Mat' ||
                  std.name === 'Dogtown_Gloss_Mat' ||
                  std.name === 'Dogtown_Metal_Mat' ||
                  std.name === 'Dogtown_Window_Mat' ||
                  std.name === 'Dogtown_Glass_Mat'
                ) {
                  kind = 'glossy';
                }
                pendingPacificaMaterials.set(std, { mat: std, kind });
              }
            }
          };
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach(collectDogtownMat);
          } else if (mesh.material) {
            collectDogtownMat(mesh.material);
          }

          if (mesh.name === 'Dogtown_Palm_Fronds') {
            if (Array.isArray(mesh.material)) {
              for (const m of mesh.material) {
                this.applyPacificaPalmWind(m);
              }
            } else if (mesh.material) {
              this.applyPacificaPalmWind(mesh.material);
            }
          }
        }
      });
      loadedParkScene = dogtownGltf.scene;
    } else if (parkId === 'nazare_farol') {
      // Nazaré Farol (Estrada do Farol downhill -> Forte de São Miguel Arcanjo & Atlantic Ocean)
      // Dedicated 360° Photographic Atlantic Storm Skybox (2048x1024 on iOS/mobile, 4096x2048 desktop)
      const skyPath = this.isIOSOrMobile()
        ? 'textures/nazare_skybox_360_mobile.jpeg?v=1'
        : 'textures/nazare_skybox_360.jpeg?v=1';
      const skyPromise = this.nazareSkyTex
        ? Promise.resolve(this.nazareSkyTex)
        : texLoader.loadAsync(resolveAssetUrl(skyPath));

      const [nazareGltf, loadedSkyTex] = await Promise.all([
        loader.loadAsync(resolveAssetUrl('models/nazare_farol_game.glb?v=17')),
        skyPromise,
      ]);
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(nazareGltf.scene);
        if (loadedSkyTex !== this.nazareSkyTex) {
          loadedSkyTex.dispose();
        }
        return false;
      }

      this.ensureNazareSkyAssets(loadedSkyTex);

      nazareGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (mesh.name === 'Nazare_Ocean_Water') {
            if (Array.isArray(mesh.material)) {
              for (const m of mesh.material) {
                this.disposeMaterialTextures(m);
                m.dispose();
              }
            } else if (mesh.material) {
              this.disposeMaterialTextures(mesh.material);
              mesh.material.dispose();
            }
            const oceanMat = this.createPacificaOceanMaterial({
              waterY: -18.0,
              swellScale: 4.2,
              isNazare: true,
            });
            mesh.material = oceanMat;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.renderOrder = -10;
            mesh.geometry.computeBoundingBox();
            mesh.geometry.boundingBox?.expandByScalar(6.5);
            pendingPacificaOceanMat = oceanMat;
            return;
          }

          mesh.castShadow = mesh.name !== 'Nazare_Cliffs_And_Beach';
          mesh.receiveShadow = true;

          const collectNazareMat = (mat: THREE.Material) => {
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              if (!pendingPacificaMaterials.has(std)) {
                let kind: 'glossy' | 'wet_asphalt' | 'palm_fronds' | 'palm_thatch' | 'default' = 'default';
                if (
                  std.name === 'Nazare_Asphalt_Mat' ||
                  std.name === 'Nazare_PlazaAsphalt_Mat'
                ) {
                  // Wet Atlantic spray asphalt puddles (low roughness 0.08-0.16) mirror the PMREM stormy skybox!
                  kind = 'wet_asphalt';
                } else if (
                  std.name === 'Nazare_Chrome_Mat' ||
                  std.name === 'Nazare_VanGlass_Mat' ||
                  std.name === 'Nazare_Steel_Mat' ||
                  std.name === 'Nazare_GalvMetal_Mat' ||
                  std.name === 'Nazare_Iron_Mat' ||
                  std.name === 'Nazare_FarolRed_Mat' ||
                  std.name === 'Nazare_AzulejoBlue_Mat' ||
                  std.name.startsWith('Nazare_Van') ||
                  std.name.startsWith('Nazare_Pickup') ||
                  std.name.includes('Surfboard')
                ) {
                  kind = 'glossy';
                }
                pendingPacificaMaterials.set(std, { mat: std, kind });
              }
            }
          };
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach(collectNazareMat);
          } else if (mesh.material) {
            collectNazareMat(mesh.material);
          }
        }
      });
      loadedParkScene = nazareGltf.scene;
    } else if (parkId === 'airport_skatepark') {
      const [airportGltf, airportColorTex] = await Promise.all([
        loader.loadAsync(resolveAssetUrl('models/airport_skatepark_game.glb?v=3')),
        texLoader.loadAsync(resolveAssetUrl('textures/airport_skatepark_tex0.jpg?v=3')),
      ]);
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(airportGltf.scene);
        airportColorTex.dispose();
        return false;
      }

      airportColorTex.flipY = false;
      airportColorTex.colorSpace = THREE.SRGBColorSpace;
      airportColorTex.anisotropy = maxAniso;
      airportColorTex.needsUpdate = true;

      const replacedMats = new Set<THREE.Material>();
      airportGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (Array.isArray(mesh.material)) {
            for (const m of mesh.material) {
              if (m) replacedMats.add(m);
            }
          } else if (mesh.material) {
            replacedMats.add(mesh.material);
          }
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          const mat = new THREE.MeshStandardMaterial({
            map: airportColorTex,
            color: 0xffffff,
            roughness: 0.78,
            metalness: 0.02,
            envMapIntensity: 0.85,
            side: THREE.FrontSide,
          });
          mesh.material = mat;
          parkMaterials.push(mat);
        }
      });
      for (const oldMat of replacedMats) {
        this.disposeMaterialTextures(oldMat);
        oldMat.dispose();
      }
      loadedParkScene = airportGltf.scene;
    } else {
      // Load the floor-flattened, wall-preserving Multi-Video 3D Gaussian Splatting model (`models/skatepark_multi.glb`)
      // AND explicitly load the extracted 4K color texture (`textures/skatepark_multi_tex0.jpg`) so it is
      // 100% guaranteed to bind even after rapid hot-reloads!
      const [multiGltf, parkColorTex] = await Promise.all([
        loader.loadAsync(resolveAssetUrl('models/skatepark_multi.glb?v=4')),
        texLoader.loadAsync(resolveAssetUrl('textures/skatepark_multi_tex0.jpg?v=2')),
      ]);
      if (token !== this.parkLoadToken) {
        this.disposeObjectTree(multiGltf.scene);
        parkColorTex.dispose();
        return false;
      }

      parkColorTex.flipY = false; // glTF UV convention
      parkColorTex.colorSpace = THREE.SRGBColorSpace;
      parkColorTex.anisotropy = maxAniso;
      parkColorTex.needsUpdate = true;

      // Exact real-world Procrustes alignment matching `im_gefilde_lidar.json`:
      const S = 23.1442;
      multiGltf.scene.scale.set(S, S, S);
      multiGltf.scene.rotation.set(0, 2.7887, 0);
      multiGltf.scene.position.set(2.548, -1.007, 0.437);

      const replacedMats = new Set<THREE.Material>();
      multiGltf.scene.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (Array.isArray(mesh.material)) {
            for (const m of mesh.material) {
              if (m) replacedMats.add(m);
            }
          } else if (mesh.material) {
            replacedMats.add(mesh.material);
          }
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          const mat = new THREE.MeshStandardMaterial({
            map: parkColorTex,
            color: 0xffffff,
            roughness: 0.78,
            metalness: 0.02,
            envMapIntensity: 0.85,
            side: THREE.FrontSide,
          });
          mesh.material = mat;
          parkMaterials.push(mat);
        }
      });
      for (const oldMat of replacedMats) {
        this.disposeMaterialTextures(oldMat);
        oldMat.dispose();
      }
      loadedParkScene = multiGltf.scene;
    }

    const lodFile = await detailLevels;
    if (token !== this.parkLoadToken) {
      this.disposeObjectTree(loadedParkScene);
      return false;
    }

    // Ensure activeParkGroup is strictly empty before attaching the new park
    this.clearActivePark(parkId);
    this.currentParkId = parkId;
    this.activeParkMaterials = parkMaterials;
    this.pacificaParkMaterials = Array.from(pendingPacificaMaterials.values());
    this.pacificaOceanMat = pendingPacificaOceanMat;
    this.activeParkGroup.add(loadedParkScene);
    this.sunShadows.invalidate(true);
    // Only the photo-scanned parks (airport_skatepark, im_gefilde) fill `parkMaterials`
    this.parkSurfaceDetail.attach(parkMaterials, this.currentQuality, maxAniso);
    if (parkId === 'nazare_farol') {
      this.farolHeadland.attach(loadedParkScene, this.currentQuality, maxAniso, this.isIOSOrMobile());
    }
    if (parkId === 'pacifica_bowl') {
      this.pacificaConcrete.attach(loadedParkScene, this.currentQuality, maxAniso, this.isIOSOrMobile());
      this.collectPacificaRimSand(loadedParkScene);
    }
    if (parkId === 'dogtown_pool') {
      this.dogtownYardLife.attach(this.activeParkGroup, this.currentQuality, maxAniso, this.pacificaSunDirUniform);
    }
    if (parkId === 'nazare_farol') {
      // Vans, fort, fences: dozens of small painted parts. Windows glow at night and big meshes get detail levels.
      for (const child of [...loadedParkScene.children]) {
        mergeRigid(child, [], (mesh) => {
          const material = mesh.material as THREE.MeshStandardMaterial;
          return material.name === 'Nazare_VillageWindow_Mat' || (mesh.geometry.index?.count ?? 0) > 15000;
        });
      }
    }
    this.parkDetail.attach(loadedParkScene, lodFile);

    const isGolden =
      parkId === 'airport_skatepark' ||
      parkId === 'pacifica_bowl' ||
      parkId === 'dogtown_pool' ||
      parkId === 'nazare_farol';

    // Pacifica Beach Bowl, Dogtown Backyard & Nazaré Farol ship their own horizon ground/ocean skirts
    if (parkId !== 'pacifica_bowl' && parkId !== 'dogtown_pool' && parkId !== 'nazare_farol') {
      // Subtle ground plane well beneath the scan perimeter (-1.5m) so it never overlaps low pockets
      const outerGroundGeo = new THREE.CircleGeometry(90, 64);
      outerGroundGeo.rotateX(-Math.PI / 2);
      const outerGroundMat = new THREE.MeshStandardMaterial({
        color: isGolden ? 0x16120e : 0x0c1018,
        roughness: 0.96,
        metalness: 0.02,
      });
      const outerGround = new THREE.Mesh(outerGroundGeo, outerGroundMat);
      outerGround.position.set(0, -1.5, 0);
      outerGround.receiveShadow = true;
      this.activeOuterGroundMat = outerGroundMat;
      this.activeParkGroup.add(outerGround);
    }

    this.setAtmosphereMode(isGolden ? 'golden_hour' : 'night');
    return true;
  }

  /**
   * Sets the Pacifica Ocean Big Swell surge factor (clamped 0..1).
   * Safe no-op when not in `pacifica_bowl`.
   */
  public setPacificaBigSwell(factor: number): void {
    if (this.currentParkId !== 'pacifica_bowl' || !this.pacificaOceanMat) {
      return;
    }
    const clamped = Number.isFinite(factor) ? THREE.MathUtils.clamp(factor, 0, 1) : 0;
    this.pacificaBigSwellUniform.value = clamped;
  }

  /**
   * Modulates exponential Atlantic coastal salt-haze fog slightly during Nazaré Monster Swell Rush.
   * Safe no-op when not in `nazare_farol`.
   */
  public setNazareSwellFog(swellIntensity: number): void {
    if (this.currentParkId !== 'nazare_farol') return;
    const fog = this.scene.fog;
    if (fog instanceof THREE.FogExp2) {
      const clamped = Number.isFinite(swellIntensity) ? THREE.MathUtils.clamp(swellIntensity, 0, 1) : 0;
      const baseDensity = this.mode === 'golden_hour' ? 0.00265 : 0.0029;
      fog.density = baseDensity + clamped * 0.00085;
    }
  }

  public update(timeSec: number): void {
    if (this.pacificaLastUpdateTimeSec === null || timeSec < this.pacificaLastUpdateTimeSec - 1.0) {
      this.pacificaLastUpdateTimeSec = timeSec;
      this.pacificaOceanWaveTime = timeSec;
    } else {
      const dt = Math.max(0, Math.min(0.25, timeSec - this.pacificaLastUpdateTimeSec));
      this.pacificaLastUpdateTimeSec = timeSec;
      // Smoothly accelerate incoming swell phase during Big Swell without phase jumps on ramp-in/out
      const swellSpeedBoost = 1.0 + this.pacificaBigSwellUniform.value * 0.28;
      this.pacificaOceanWaveTime += dt * swellSpeedBoost;
    }

    this.skyUniforms.uTime.value = timeSec;
    this.pacificaTimeUniform.value = timeSec;
    this.dogtownYardLife.update(timeSec);
    this.pacificaSkyUniforms.uTime.value = timeSec;
    if (this.pacificaOceanMat) {
      this.pacificaOceanMat.uniforms.uTime.value = timeSec;
      this.pacificaOceanMat.uniforms.uWaveTime.value = this.pacificaOceanWaveTime;
    }
  }

  public updateLensFlare(
    camera: THREE.Camera,
    dt: number,
    timeSec: number,
    parkSurface?: ParkSurface
  ): void {
    this.dogtownYardLife.setCamera(camera);
    this.sunLensFlare.update(camera, dt, timeSec, parkSurface);
  }

  public toggleAtmosphere(): AtmosphereMode {
    this.setAtmosphereMode(this.mode === 'night' ? 'golden_hour' : 'night');
    return this.mode;
  }

  private collectPacificaRimSand(root: THREE.Object3D): void {
    root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      const mat = mesh.material as THREE.Material | undefined;
      const attr = mesh.geometry?.attributes.color as THREE.BufferAttribute | undefined;
      if (!attr || !mat || !/^Pacifica_Concrete(_Slab)?$/.test(mat.name)) return;
      const index: number[] = [];
      const day: number[] = [];
      for (let i = 0; i < attr.count; i++) {
        if (attr.getZ(i) >= attr.getX(i) * 0.9) continue;
        index.push(i);
        day.push(attr.getX(i), attr.getY(i), attr.getZ(i));
      }
      this.pacificaRimSand.push({ attr, index: Uint32Array.from(index), day: Float32Array.from(day) });
    });
  }

  /** The sand baked into the concrete rim has to follow the tint of the beach it runs into. */
  private applyPacificaRimSandMood(isNight: boolean): void {
    if (isNight === this.pacificaRimSandAtNight) return;
    this.pacificaRimSandAtNight = isNight;
    const tint = PACIFICA_NIGHT_SAND_TINT;
    for (const { attr, index, day } of this.pacificaRimSand) {
      index.forEach((vertex, i) => {
        const [r, g, b] = [day[i * 3], day[i * 3 + 1], day[i * 3 + 2]];
        // Blue to red is 0.96 on bare concrete and 0.3 on pure sand
        const amount = isNight ? THREE.MathUtils.clamp((0.9 - b / r) / 0.55, 0, 1) : 0;
        attr.setXYZ(
          vertex,
          r * (1 + (tint.r - 1) * amount),
          g * (1 + (tint.g - 1) * amount),
          b * (1 + (tint.b - 1) * amount)
        );
      });
      attr.needsUpdate = true;
    }
  }

  private applyParkMaterialMood(isGolden: boolean): void {
    this.applyPacificaRimSandMood(!isGolden && this.currentParkId === 'pacifica_bowl');
    this.dogtownYardLife.setNight(!isGolden);
    for (const mat of this.activeParkMaterials) {
      if (isGolden) {
        mat.color.setHex(0xf4ebe2);
        mat.roughness = 0.84;
        mat.envMapIntensity = 0.84;
      } else {
        mat.color.setHex(0xffffff);
        mat.roughness = 0.72;
        mat.envMapIntensity = 0.72;
      }
    }
    const isNazarePark = this.currentParkId === 'nazare_farol';
    for (const { mat, kind } of this.pacificaParkMaterials) {
      if (kind === 'palm_fronds') {
        mat.envMapIntensity = isGolden ? 0.24 : 0.45;
      } else if (kind === 'palm_thatch') {
        mat.envMapIntensity = isGolden ? 0.28 : 0.55;
      } else if (kind === 'wet_asphalt') {
        // High IBL response so low-roughness (0.08-0.16) wet Atlantic spray puddles crisply reflect the PMREM storm skybox
        mat.envMapIntensity = isGolden ? 1.38 : 1.15;
      } else if (kind === 'glossy') {
        mat.envMapIntensity = isGolden ? (isNazarePark ? 1.15 : 0.80) : 0.92;
      } else {
        // Controlled skybox reflection fill on limestone cliffs, wet rocks & Fort masonry for crisp shadows + subtle wet gleam
        mat.envMapIntensity = isGolden ? (isNazarePark ? 0.46 : 0.42) : 0.82;
      }
      // Farol village: the houses switch their lamps on at night
      if (mat.name === 'Nazare_VillageWindow_Mat') mat.emissiveIntensity = isGolden ? 0 : 1.1;
      if (mat.name === 'Pacifica_Beach_Sand') {
        const tint = isGolden ? NEUTRAL_TINT : PACIFICA_NIGHT_SAND_TINT;
        const dayColor = (mat.userData.dayColor ??= mat.color.clone()) as THREE.Color;
        mat.color.copy(dayColor).multiply(tint);
        // PacificaDressing reads this for the drifts and tracks that lie on the sand
        mat.userData.moodTint = tint;
      }
    }
    if (this.activeOuterGroundMat) {
      this.activeOuterGroundMat.color.setHex(isGolden ? 0x16120e : 0x0c1018);
    }
  }

  private applyLightingForCurrentState(): void {
    const isGolden = this.mode === 'golden_hour';
    const isPacifica = this.currentParkId === 'pacifica_bowl';
    const isDogtown = this.currentParkId === 'dogtown_pool';
    const isNazare = this.currentParkId === 'nazare_farol';
    const usesCalSky = isPacifica || isDogtown || isNazare;
    const q = this.currentQuality;
    const onIOS = this.isIOS();

    if (onIOS && this.renderer.getPixelRatio() > 1.5) {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    }

    // Expand directional shadow frustum for Pacifica (42m), Dogtown (30m), and extended 160m Nazaré Farol (96m)
    const shadowHalfExtent = isNazare ? 96 : isPacifica ? 42 : isDogtown ? 30 : 26;
    const shadowCam = this.sunLight.shadow.camera;
    shadowCam.left = -shadowHalfExtent;
    shadowCam.right = shadowHalfExtent;
    shadowCam.top = shadowHalfExtent;
    shadowCam.bottom = -shadowHalfExtent;
    shadowCam.far = isNazare ? 240 : isPacifica ? 120 : isDogtown ? 95 : 85;
    shadowCam.updateProjectionMatrix();
    this.sunLight.shadow.bias = usesCalSky ? -0.0005 : -0.0004;
    this.sunLight.shadow.normalBias = isNazare ? 0.048 : isPacifica ? 0.042 : isDogtown ? 0.028 : 0.015;

    // The light count stays the same at any quality and time of day, so no shader is ever recompiled for it.
    // Shaders skip lamps with zero intensity, and the kept shadow map costs next to nothing (SunShadows.ts).
    this.sunShadows.setSize(!onIOS && (q === 'high' || IS_PHONE) ? 2048 : 1024);
    this.sunShadows.invalidate();
    if (q === 'high') {
      this.hemiLight.intensity = isGolden ? 0.86 : 0.62;
      this.sunLight.intensity = isGolden ? 2.95 : 1.75;
      this.fillLight.intensity = isGolden ? 0.56 : 0.46;
      this.floodLights.forEach((spot) => {
        spot.intensity = isGolden ? 0.0 : 16.5;
      });
    } else if (q === 'medium') {
      this.hemiLight.intensity = isGolden ? 0.90 : 0.72;
      this.sunLight.intensity = isGolden ? 3.0 : 1.85;
      this.fillLight.intensity = isGolden ? 0.58 : 0.5;
      this.floodLights.forEach((spot, idx) => {
        spot.intensity = !isGolden && (idx === 0 || idx === 2) ? 19.5 : 0;
      });
    } else {
      // 'low' (Performance mode: heavy spotlights off, boost ambient fill)
      this.hemiLight.intensity = isGolden ? 1.05 : 0.95;
      this.sunLight.intensity = isGolden ? 2.95 : 2.0;
      this.fillLight.intensity = isGolden ? 0.66 : 0.62;
      this.floodLights.forEach((spot) => {
        spot.intensity = 0;
      });
    }

    this.floodLights.forEach((spot) => spot.color.setHex(isDogtown ? 0xffd07a : 0xffe8cc));

    if (isGolden && isNazare) {
      // Dramatic backlit silver-gold cloudbreak piercing through dark Atlantic storm clouds
      this.sunLight.intensity *= 0.84;
      this.hemiLight.intensity *= 0.74;
      this.fillLight.intensity *= 0.62;
    } else if (isGolden && usesCalSky) {
      // Cinematic 1975 SoCal Golden Hour contrast: deeper pool shadows + punchy warm sunset key
      this.sunLight.intensity *= isDogtown ? 1.22 : 1.08;
      this.hemiLight.intensity *= isDogtown ? 1.55 : 0.72;
      this.fillLight.intensity *= isDogtown ? 1.5 : 0.68;
    } else if (!isGolden && usesCalSky) {
      // Keep distant moonlight key gentle while floodlights illuminate the pool
      this.sunLight.intensity *= 0.42;
      this.hemiLight.intensity *= 0.70;
      // String lights, not stadium lights
      if (isDogtown) this.floodLights.forEach((spot) => (spot.intensity *= 1.05));
    }
  }

  public setAtmosphereMode(mode: AtmosphereMode = 'night'): void {
    this.mode = mode;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const isPacifica = this.currentParkId === 'pacifica_bowl';
    const isDogtown = this.currentParkId === 'dogtown_pool';
    const isNazare = this.currentParkId === 'nazare_farol';
    const usesCalSky = isPacifica || isDogtown;

    this.skyDome.visible = !usesCalSky && !isNazare;
    this.pacificaSkyDome.visible = usesCalSky;
    this.nazareSkyDome.visible = isNazare;

    if (mode === 'golden_hour') {
      if (isNazare) {
        // Wave 1 Photorealism: Dramatic silver-gold backlit sun through Atlantic storm clouds + real PMREM skybox IBL + salt-haze FogExp2
        this.renderer.toneMappingExposure = 0.85;
        this.nazareSkyUniforms.uNightFactor.value = 0.0;
        this.pacificaNightFactorUniform.value = 0.0;
        this.pacificaSunDirUniform.value.copy(ImGefildeScene.NAZARE_DAY_SUN_DIR);
        this.scene.environment = this.nazareDayEnvRT
          ? this.nazareDayEnvRT.texture
          : (this.nazareDayEnvMap ?? this.goldenEnvMap);
        this.scene.environmentIntensity = 1.05;
        // Exponential Atlantic coastal salt-haze fog for crisp aerial depth from foreground road to Fort & Ocean
        this.scene.fog = new THREE.FogExp2(0x708493, 0.00265);
        // Cool Atlantic storm sky bounce + dark wet coastal basalt/asphalt ground bounce
        this.hemiLight.color.setHex(0x88a4ba);
        this.hemiLight.groundColor.setHex(0x232930);
        // Silver-gold backlit sun grazing obliquely across wet puddles, limewash stucco Fort & craggy stratified cliffs
        this.sunLight.color.setHex(0xffe6c4);
        this.sunLight.position.set(-50.0, 26.5, 46.0);
        // Subtle cool Atlantic marine bounce fill from inland cliff side
        this.fillLight.color.setHex(0x617d96);
        this.fillLight.position.set(24, 18, -28);
        if (this.pacificaOceanMat) {
          const u = this.pacificaOceanMat.uniforms;
          u.uNightFactor.value = 0.0;
          u.uSunDir.value.copy(ImGefildeScene.NAZARE_DAY_SUN_DIR);
          u.uSunColor.value.setHex(0xffe2be);
          u.uSkyHorizonColor.value.setHex(0x708493);
          u.uShallowColor.value.setHex(0x1d424b);
          u.uDeepColor.value.setHex(0x0d202a);
        }
        this.nightCityBackdrop.visible = false;
        this.sunLensFlare.setEnabled(false);
        this.applyParkMaterialMood(true);
        this.applyLightingForCurrentState();
        return;
      }

      // Warm, well-readable Golden Hour exposure tailored per park while preserving contrast
      this.renderer.toneMappingExposure =
        this.currentParkId === 'airport_skatepark'
          ? 1.16
          : this.currentParkId === 'im_gefilde'
            ? 1.12
            : isPacifica
              ? 0.95
              : isDogtown
                ? 0.96
                : 1.14;
      this.skyUniforms.uMode.value = 0.0;
      this.pacificaSkyUniforms.uNightFactor.value = 0.0;
      this.pacificaNightFactorUniform.value = 0.0;
      this.pacificaSunDirUniform.value.copy(ImGefildeScene.GOLDEN_SKY_SUN_DIR);
      this.scene.environment =
        usesCalSky && this.pacificaGoldenEnvRT
          ? this.pacificaGoldenEnvRT.texture
          : this.goldenEnvMap;
      this.scene.environmentIntensity = isPacifica ? 0.85 : isDogtown ? 1.0 : 1.0;
      // Warm sunset horizon haze blending with Golden Hour sky & lens flare
      this.scene.fog = usesCalSky
        ? new THREE.FogExp2(isDogtown ? 0xc99a78 : 0xb4704c, isDogtown ? 0.0036 : 0.0032)
        : new THREE.FogExp2(0xb87648, 0.0022);
      // Deep cool dusk sky/ground shadow fill for rich pool transition contrast
      // (the walled-in Dogtown yard gets a clearer blue sky and light thrown back by its pale concrete)
      this.hemiLight.color.setHex(isDogtown ? 0x8c9dbe : usesCalSky ? 0x2e416a : 0x3a4d78);
      this.hemiLight.groundColor.setHex(isDogtown ? 0x5a4a42 : usesCalSky ? 0x13192c : 0x1d2236);
      // Warm low-angle sunset key light aligned with Golden Hour sun azimuth
      this.sunLight.color.setHex(isDogtown ? 0xffbe84 : usesCalSky ? 0xff9442 : 0xff9c4a);
      if (isPacifica) {
        this.sunLight.position.set(-18.2, 11.4, 48.3);
      } else if (isDogtown) {
        this.sunLight.position.set(-20.0, 17.5, 40.0);
      } else {
        this.sunLight.position.set(-11.5, 9.2, 30.5);
      }
      this.fillLight.color.setHex(isDogtown ? 0x3c4a6c : usesCalSky ? 0x202c48 : 0x2a3552);
      this.fillLight.position.set(12, 8, -22);
      if (this.pacificaOceanMat) {
        const u = this.pacificaOceanMat.uniforms;
        u.uNightFactor.value = 0.0;
        u.uSunDir.value.copy(ImGefildeScene.GOLDEN_SKY_SUN_DIR);
        u.uSunColor.value.setHex(0xffb874);
        u.uSkyHorizonColor.value.setHex(0xb4704c);
        u.uShallowColor.value.setHex(0x168d89);
        u.uDeepColor.value.setHex(0x0a3952);
      }
      this.nightCityBackdrop.visible = false;
      this.sunLensFlare.setEnabled(true);
      // No lens ghosts drifting over the yard: only the sun itself (first four elements) glares
      this.sunLensFlare.group.children.forEach((el, i) => el.layers.set(isDogtown && i > 3 ? 31 : 0));
      this.applyParkMaterialMood(true);
      this.applyLightingForCurrentState();
      return;
    }

    // Night mode: cinematic warm-floodlight vs cool-moonlight contrast with clean ACESFilmic depth
    this.renderer.toneMappingExposure = usesCalSky || isNazare ? 0.94 : 0.98;
    this.skyUniforms.uMode.value = 1.0;
    this.pacificaSkyUniforms.uNightFactor.value = 1.0;
    this.nazareSkyUniforms.uNightFactor.value = 1.0;
    this.pacificaNightFactorUniform.value = 1.0;
    this.scene.environment =
      usesCalSky && this.pacificaNightEnvRT
        ? this.pacificaNightEnvRT.texture
        : this.nightEnvMap;
    this.scene.environmentIntensity = 1.0;
    this.scene.fog = usesCalSky
      ? new THREE.FogExp2(0x081122, 0.0046)
      : new THREE.FogExp2(0x0b1428, 0.0026);
    this.hemiLight.color.setHex(0x223b6c);
    this.hemiLight.groundColor.setHex(0x0e1424);
    // Crisp warm-white floodlight shadow key (softer cool moonlight key on huge Pacifica beach expanse)
    this.sunLight.color.setHex(usesCalSky ? 0x8bb6f2 : 0xffe2bd);
    this.sunLight.position.set(14, 22, -10);
    // Cool electric-blue moonlight rim from opposite azimuth
    this.fillLight.color.setHex(0x4ea8ff);
    this.fillLight.position.set(-20, 15, 16);
    if (this.pacificaOceanMat) {
      const u = this.pacificaOceanMat.uniforms;
      u.uNightFactor.value = 1.0;
      u.uSunDir.value.copy(ImGefildeScene.PACIFICA_MOON_DIR);
      u.uSunColor.value.setHex(0x8ab8f0);
      u.uSkyHorizonColor.value.setHex(0x081122);
      u.uShallowColor.value.setHex(0x072638);
      u.uDeepColor.value.setHex(0x030e1c);
    }
    this.nightCityBackdrop.visible = false;
    this.sunLensFlare.setEnabled(false);
    this.applyParkMaterialMood(false);
    this.applyLightingForCurrentState();
  }

  public dispose(): void {
    this.clearActivePark();
    this.disposePacificaSkyResources();
    this.disposeNazareSkyResources();
    this.skyDome.geometry.dispose();
    const skyMat = this.skyDome.material as THREE.ShaderMaterial;
    (skyMat.uniforms?.uSkyTex?.value as THREE.Texture | undefined)?.dispose();
    (skyMat.uniforms?.uGoldenSkyTex?.value as THREE.Texture | undefined)?.dispose();
    skyMat.dispose();
    this.pacificaSkyDome.geometry.dispose();
    (this.pacificaSkyDome.material as THREE.Material).dispose();
    this.nazareSkyDome.geometry.dispose();
    (this.nazareSkyDome.material as THREE.Material).dispose();
    this.nightEnvMap?.dispose();
    this.goldenEnvMap?.dispose();
    this.nazareDayEnvMap?.dispose();
    this.sunLensFlare.dispose();
    this.renderer.renderLists.dispose();
  }

  /** Level of detail for this frame's camera. */
  public updateDetail(camera: THREE.PerspectiveCamera, bufferHeight: number): void {
    this.parkDetail.update(camera, bufferHeight);
    this.farolHeadland.updatePlants(camera.position);
  }

  public setQuality(quality: 'high' | 'medium' | 'low'): void {
    this.currentQuality = quality;
    this.parkSurfaceDetail.setQuality(quality);
    this.pacificaConcrete.setQuality(quality);
    this.farolHeadland.setQuality(quality);
    this.dogtownYardLife.setQuality(quality);
    this.applyLightingForCurrentState();
  }
}
