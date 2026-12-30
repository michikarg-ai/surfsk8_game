import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { resolveAssetUrl } from '../utils/assetUrl';

/**
 * Loads the generated dog and garden props (`scripts/generate_dogtown_critters.py`). Every model is folded into
 * one geometry with one material, so each thing in the yard costs one draw call. What differed between the
 * original materials travels along as the vertex attribute `aSurf` = roughness, metalness, fur.
 */

const SURF_VERTEX = `
attribute vec3 aSurf;
varying vec3 vSurf;
varying vec3 vRest;
`;

/** Short coat: streaks along the hair, a little relief and soft light at grazing angles. */
const FUR_GLSL = `
float dtHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float dtNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(dtHash(i), dtHash(i + vec3(1,0,0)), f.x), mix(dtHash(i + vec3(0,1,0)), dtHash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(dtHash(i + vec3(0,0,1)), dtHash(i + vec3(1,0,1)), f.x), mix(dtHash(i + vec3(0,1,1)), dtHash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
float dtFur(vec3 p) {
  float leg = smoothstep(0.24, 0.16, p.y);
  float body = dtNoise(p * vec3(430.0, 430.0, 70.0)) * 0.6 + dtNoise(p * vec3(210.0, 210.0, 34.0) + 7.0) * 0.4;
  float limb = dtNoise(p * vec3(430.0, 70.0, 430.0)) * 0.6 + dtNoise(p * vec3(210.0, 34.0, 210.0) + 7.0) * 0.4;
  return mix(body, limb, leg);
}
`;

export function createSurfaceMaterial(withFur: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 });
  mat.name = withFur ? 'Dogtown_Dog' : 'Dogtown_Props';
  mat.customProgramCacheKey = () => `dogtown-surface-${withFur}`;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SURF_VERTEX}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = aSurf;\nvRest = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vSurf;\nvarying vec3 vRest;\n${withFur ? FUR_GLSL : ''}`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.y;');
    if (!withFur) return;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float furFade = vSurf.z * clamp(1.6 - length(fwidth(vRest)) * 260.0, 0.0, 1.0);
        float furH = furFade > 0.0 ? dtFur(vRest) : 0.5;
        diffuseColor.rgb *= mix(1.0, 0.74 + 0.52 * furH, furFade);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (furFade > 0.0) {
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1);
          vec3 grad = sign(det) * (dFdx(furH) * r1 + dFdy(furH) * r2) * 0.0011 * furFade;
          normal = normalize(abs(det) * normal - grad);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `float furRim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
        outgoingLight += vSurf.z * furRim * 0.35 * (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse);
        #include <opaque_fragment>`
      );
  };
  return mat;
}

function withSurface(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.BufferGeometry {
  const std = material as THREE.MeshStandardMaterial;
  const count = geometry.getAttribute('position').count;
  const surf = new Float32Array(count * 3);
  const fur = std.name === 'Dog_Fur' ? 1 : 0;
  for (let i = 0; i < count; i++) surf.set([std.roughness, std.metalness, fur], i * 3);
  geometry.setAttribute('aSurf', new THREE.BufferAttribute(surf, 3));
  const color = geometry.getAttribute('color');
  if (color && (color.itemSize !== 3 || !(color.array instanceof Float32Array))) {
    const rgb = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) rgb.set([color.getX(i), color.getY(i), color.getZ(i)], i * 3);
    geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  }
  for (const name of Object.keys(geometry.attributes)) {
    if (!['position', 'normal', 'color', 'aSurf', 'skinIndex', 'skinWeight'].includes(name)) geometry.deleteAttribute(name);
  }
  return geometry;
}

function mergeMeshes(meshes: THREE.Mesh[]): THREE.BufferGeometry {
  const parts = meshes.map((m) => withSurface(m.geometry, m.material as THREE.Material));
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error('Dogtown model parts do not match');
  for (const m of meshes) {
    m.geometry.dispose();
    (m.material as THREE.Material).dispose();
  }
  return merged;
}

function meshesUnder(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

export async function loadDogtownProps(): Promise<Map<string, THREE.BufferGeometry>> {
  const gltf = await new GLTFLoader().loadAsync(resolveAssetUrl('models/dogtown_props.glb'));
  const out = new Map<string, THREE.BufferGeometry>();
  for (const child of gltf.scene.children) out.set(child.name, mergeMeshes(meshesUnder(child)));
  return out;
}

export interface DogModel {
  geometry: THREE.BufferGeometry;
  /** Bone names and rest positions in model space; all rest rotations are identity */
  bones: Array<{ name: string; parent: number; rest: THREE.Vector3 }>;
}

export async function loadDogtownDog(): Promise<DogModel> {
  const gltf = await new GLTFLoader().loadAsync(resolveAssetUrl('models/dogtown_dog.glb'));
  const meshes = meshesUnder(gltf.scene) as THREE.SkinnedMesh[];
  const { skeleton } = meshes[0];
  const index = new Map(skeleton.bones.map((b, i) => [b as THREE.Object3D, i]));
  const bones = skeleton.bones.map((b, i) => ({
    name: b.name,
    parent: b.parent ? (index.get(b.parent) ?? -1) : -1,
    rest: new THREE.Vector3().setFromMatrixPosition(skeleton.boneInverses[i].clone().invert()),
  }));
  const geometry = mergeMeshes(meshes);
  skeleton.dispose();
  return { geometry, bones };
}
