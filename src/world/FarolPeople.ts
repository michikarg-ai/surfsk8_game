import * as THREE from 'three';
import { registerDetailLevels } from '../render/prewarm';
import { IS_PHONE } from '../utils/device';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { resolveAssetUrl } from '../utils/assetUrl';

/**
 * People of Farol Gigante: visitors and photographers built from the two MakeHuman skater models.
 *
 * - Both models are loaded once and shared by everybody (`acquireFarolPeopleModels`). The clothes of a model are
 *   merged into one skinned mesh, all meshes of a person share one skeleton.
 * - A person is posed from scratch every update: footsteps are planned in the world and stay planted until the
 *   next step, legs and arms are solved by two-bone IK. Feet therefore never slide, whatever the slope, and
 *   hands really hold phone, camera or tripod head.
 *
 * All pose maths happens in the person's own frame: +Z ahead, +Y up, +X to the left, origin on the ground.
 */

export type FarolPersonSex = 'male' | 'female';
export type FarolPersonHat = 'none' | 'beanie' | 'cap';
export type FarolPersonProp = 'none' | 'phone' | 'camera';

export interface FarolPersonLook {
  sex: FarolPersonSex;
  /** Metres, crown to sole */
  height: number;
  /** Bigger head for children */
  headScale?: number;
  top: number;
  /** Yoke, collar and hood; same as `top` for a plain jacket */
  topAccent: number;
  pants: number;
  shoes: number;
  skin: number;
  hair: number;
  /** 0 = tight sweater, 1 = padded storm jacket */
  padding: number;
  hat: FarolPersonHat;
  hatColor?: number;
  hood?: boolean;
  shortHair?: boolean;
  backpack?: number;
  prop: FarolPersonProp;
}

// ---------------------------------------------------------------------------------------------------------------
// Skeleton layout
// ---------------------------------------------------------------------------------------------------------------

const JOINTS = [
  ['pelvis', -1],
  ['spine_01', 0],
  ['spine_02', 1],
  ['spine_03', 2],
  ['neck_01', 3],
  ['head', 4],
  ['clavicle_l', 3],
  ['upperarm_l', 6],
  ['lowerarm_l', 7],
  ['hand_l', 8],
  ['clavicle_r', 3],
  ['upperarm_r', 10],
  ['lowerarm_r', 11],
  ['hand_r', 12],
  ['thigh_l', 0],
  ['calf_l', 14],
  ['foot_l', 15],
  ['ball_l', 16],
  ['thigh_r', 0],
  ['calf_r', 18],
  ['foot_r', 19],
  ['ball_r', 20],
] as const;

const PELVIS = 0;
const SPINE1 = 1;
const SPINE2 = 2;
const SPINE3 = 3;
const NECK = 4;
const HEAD = 5;
const CLAVICLE = [6, 10];
const ARM = [7, 11];
const FOREARM = [8, 12];
const HAND = [9, 13];
const THIGH = [14, 18];
const CALF = [15, 19];
const FOOT = [16, 20];
const BALL = [17, 21];
/** Left, right: sign of the X axis */
const SIDE = [1, -1];

const FINGERS = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const;

/** Sole height of the bind pose above the model origin */
const SOLE_Y = 0.162;
const ANKLE_H = 0.076;
const BALL_LEN = 0.131;
const HEEL_LEN = 0.05;

const NEAR_LOD = IS_PHONE ? 6 : 13;
const MID_LOD = IS_PHONE ? 20 : 32;
/** One more step on phones: a person is less than 25 pixels high there */
const FAR_LOD = IS_PHONE ? 50 : Infinity;
/** Clothes of people further away than this cast no shadow-map shadow (the contact shadow stays) */
const SHADOW_DISTANCE = 45;

// ---------------------------------------------------------------------------------------------------------------
// Shared models
// ---------------------------------------------------------------------------------------------------------------

const PART = { top: 0, pants: 1, shoe: 2, sole: 3, hat: 4, hatTrim: 5, hood: 6 } as const;

interface JointRest {
  ref: THREE.Vector3; // position, model scale 1, person frame
  world: THREE.Quaternion;
  parentInv: THREE.Quaternion;
}

interface FingerRest {
  name: string;
  side: number;
  thumb: boolean;
  index: boolean;
  knuckle: number;
  local: THREE.Quaternion;
  axis: THREE.Vector3;
}

interface PersonModel {
  sex: FarolPersonSex;
  armature: THREE.Object3D;
  boneNames: string[];
  boneInverses: THREE.Matrix4[];
  rest: JointRest[];
  fingers: FingerRest[];
  handBasisInv: THREE.Quaternion[]; // left, right
  pelvisParentInv: THREE.Matrix4;
  height: number;
  eye: THREE.Vector3; // relative to the head joint
  skin: THREE.BufferGeometry[]; // per level of detail
  hair: THREE.BufferGeometry[] | null;
  face: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
  hatSources: Partial<Record<'beanie' | 'cap', HatSource>>;
  wearSources: WearSource[];
  wear: Map<string, THREE.BufferGeometry[]>;
  skinMap: THREE.Texture | null;
  wearMap: THREE.Texture | null;
  wearNormalMap: THREE.Texture | null;
  hairMap: THREE.Texture | null;
}

interface WearSource {
  geometry: THREE.BufferGeometry;
  part: number;
  kind: 'base' | 'beanie' | 'cap' | 'hood';
}

interface HatSource {
  parts: { geometry: THREE.BufferGeometry; part: number }[];
  /** Head joint to crown */
  headHeight: number;
  head: THREE.Vector3;
}

export interface FarolPeopleModels {
  male: PersonModel;
  female: PersonModel;
}

interface ModelCache {
  users: number;
  ready: Promise<FarolPeopleModels | null>;
  disposables: Set<{ dispose: () => void }>;
}

let modelCache: ModelCache | null = null;

/** Loads both models, or hands out the ones already loaded. Call `release` once when done. */
export function acquireFarolPeopleModels(): { ready: Promise<FarolPeopleModels | null>; release: () => void } {
  if (!modelCache) {
    const disposables = new Set<{ dispose: () => void }>();
    const loader = new GLTFLoader();
    const load = (url: string): Promise<THREE.Object3D> =>
      loader.loadAsync(resolveAssetUrl(url)).then((gltf) => gltf.scene);
    const ready = Promise.all([load('models/skater.glb'), load('models/skater_female.glb')])
      .then(([maleScene, femaleScene]) => {
        const male = prepareModel(maleScene, 'male', disposables);
        const female = prepareModel(femaleScene, 'female', disposables);
        shareHats(male, female);
        return { male, female };
      })
      .catch((err) => {
        console.warn('[FarolPeople] Could not load the people models:', err);
        return null;
      });
    modelCache = { users: 0, ready, disposables };
  }
  const cache = modelCache;
  cache.users++;
  let released = false;
  return {
    ready: cache.ready,
    release: () => {
      if (released) return;
      released = true;
      if (--cache.users > 0) return;
      if (modelCache === cache) modelCache = null;
      void cache.ready.then(() => {
        for (const d of cache.disposables) d.dispose();
        cache.disposables.clear();
      });
    },
  };
}

function materialOf(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
  return (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
}

function prepareModel(
  scene: THREE.Object3D,
  sex: FarolPersonSex,
  disposables: Set<{ dispose: () => void }>
): PersonModel {
  // The model faces -X; turned by +90 degrees it faces +Z
  scene.rotation.set(0, Math.PI / 2, 0);
  scene.position.set(0, -SOLE_Y, 0);
  scene.updateMatrixWorld(true);

  const skinned: THREE.SkinnedMesh[] = [];
  const allMeshes: THREE.Mesh[] = [];
  const bones = new Map<string, THREE.Bone>();
  scene.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(child as THREE.SkinnedMesh);
    if ((child as THREE.Mesh).isMesh) allMeshes.push(child as THREE.Mesh);
    if ((child as THREE.Bone).isBone) bones.set(child.name, child as THREE.Bone);
  });
  for (const mesh of allMeshes) {
    const mat = materialOf(mesh);
    disposables.add(mesh.geometry);
    disposables.add(mat);
    for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) if (tex) disposables.add(tex);
  }

  const skeleton = skinned[0].skeleton;
  disposables.add(skeleton);
  const rest: JointRest[] = JOINTS.map(([name]) => {
    const bone = bones.get(name);
    if (!bone || !bone.parent) throw new Error(`bone ${name} missing`);
    return {
      ref: bone.getWorldPosition(new THREE.Vector3()),
      world: bone.getWorldQuaternion(new THREE.Quaternion()),
      parentInv: bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert(),
    };
  });

  const posOf = (name: string): THREE.Vector3 => bones.get(name)!.getWorldPosition(new THREE.Vector3());
  const handBasisInv = ['l', 'r'].map((s, side) => {
    const wrist = posOf(`hand_${s}`);
    const fingers = posOf(`middle_01_${s}`).sub(wrist);
    const across = posOf(`index_01_${s}`).sub(posOf(`pinky_01_${s}`));
    const palm = new THREE.Vector3().crossVectors(fingers, across).multiplyScalar(SIDE[side]);
    return frameQuat(new THREE.Quaternion(), fingers, palm).invert();
  });

  const fingers: FingerRest[] = [];
  ['l', 'r'].forEach((s, side) => {
    const palm = new THREE.Vector3(0, 0, 1).applyQuaternion(handBasisInv[side].clone().invert());
    const across = posOf(`index_01_${s}`).sub(posOf(`pinky_01_${s}`)).normalize();
    for (const finger of FINGERS) {
      for (let k = 1; k <= 3; k++) {
        const name = `${finger}_0${k}_${s}`;
        const bone = bones.get(name);
        if (!bone) continue;
        const thumb = finger === 'thumb';
        const base = posOf(`${finger}_01_${s}`);
        const dir = posOf(`${finger}_03_${s}`).sub(base).normalize();
        // Curl about the axis that takes the finger towards the palm (the thumb: across it)
        const towards = thumb ? palm.clone().addScaledVector(across, -0.8).normalize() : palm;
        const axis = new THREE.Vector3().crossVectors(dir, towards).normalize();
        axis.applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()).invert());
        fingers.push({
          name,
          side,
          thumb,
          index: finger === 'index',
          knuckle: k - 1,
          local: bone.quaternion.clone(),
          axis,
        });
      }
    }
  });

  const byMaterial = (test: RegExp): THREE.SkinnedMesh | undefined =>
    skinned.find((m) => test.test(materialOf(m).name));
  const body = byMaterial(/^Human\.body$/)!;
  const suit = byMaterial(/casualsuit/)!;
  const hairMesh = byMaterial(/long\d/);
  const eyes = byMaterial(/low-poly/)!;
  const brows = byMaterial(/eyebrow/);

  body.geometry.computeBoundingBox();
  eyes.geometry.computeBoundingBox();
  const height = body.geometry.boundingBox!.max.y - SOLE_Y;
  const c = eyes.geometry.boundingBox!.getCenter(new THREE.Vector3());
  const eye = new THREE.Vector3(c.z, c.y - SOLE_Y, -c.x).sub(rest[HEAD].ref);

  const own = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.add(g);
    return g;
  };

  const face: PersonModel['face'] = [];
  for (const mesh of [eyes, brows]) {
    if (!mesh) continue;
    const mat = materialOf(mesh);
    if (mesh === brows) {
      mat.transparent = false;
      mat.alphaTest = 0.35;
      mat.depthWrite = true;
    }
    mat.roughness = mesh === eyes ? 0.25 : 0.9;
    face.push({ geometry: mesh.geometry, material: mat });
  }

  const wearSources: WearSource[] = [];
  const addWear = (mesh: THREE.SkinnedMesh | undefined, part: number, kind: WearSource['kind']): void => {
    if (mesh) wearSources.push({ geometry: mesh.geometry, part, kind });
  };
  addWear(suit, PART.top, 'base');
  addWear(byMaterial(/shoes/), PART.shoe, 'base');
  addWear(byMaterial(/ShoeSole/), PART.sole, 'base');
  addWear(byMaterial(/ShoeFoxing/), PART.sole, 'base');
  addWear(byMaterial(/SkaterHood/), PART.hood, 'hood');

  const headHeight = body.geometry.boundingBox!.max.y - SOLE_Y - rest[HEAD].ref.y;
  const hatSources: PersonModel['hatSources'] = {};
  const beanie = byMaterial(/^SkaterBeanie$/);
  const cuff = byMaterial(/BeanieCuff/);
  const cap = byMaterial(/Basecap/);
  if (beanie && cuff) {
    hatSources.beanie = {
      parts: [
        { geometry: beanie.geometry, part: PART.hat },
        { geometry: cuff.geometry, part: PART.hatTrim },
      ],
      headHeight,
      head: rest[HEAD].ref,
    };
  }
  if (cap) hatSources.cap = { parts: [{ geometry: cap.geometry, part: PART.hat }], headHeight, head: rest[HEAD].ref };

  // Hands and head only: whatever the clothes hide is dropped
  const skinGeo = own(dropTriangles(body.geometry, (y) => y > SOLE_Y + height * 0.42));

  const armature = scene;
  for (const mesh of allMeshes) mesh.removeFromParent();
  const strip: THREE.Object3D[] = [];
  armature.traverse((o) => {
    if (o.children.length === 0 && !(o as THREE.Bone).isBone) strip.push(o);
  });
  for (const o of strip) o.removeFromParent();

  return {
    sex,
    armature,
    boneNames: skeleton.bones.map((b) => b.name),
    boneInverses: skeleton.boneInverses,
    rest,
    fingers,
    handBasisInv,
    pelvisParentInv: bones.get('pelvis')!.parent!.matrixWorld.clone().invert(),
    height,
    eye,
    skin: levels(skinGeo, own),
    hair: hairMesh ? [hairMesh.geometry] : null,
    face,
    hatSources,
    wearSources,
    wear: new Map(),
    skinMap: materialOf(body).map,
    wearMap: materialOf(suit).map,
    wearNormalMap: materialOf(suit).normalMap,
    hairMap: hairMesh ? materialOf(hairMesh).map : null,
  };
}

function shareHats(a: PersonModel, b: PersonModel): void {
  for (const kind of ['beanie', 'cap'] as const) {
    a.hatSources[kind] ??= b.hatSources[kind];
    b.hatSources[kind] ??= a.hatSources[kind];
  }
}

function dropTriangles(source: THREE.BufferGeometry, keepY: (y: number) => boolean): THREE.BufferGeometry {
  const geo = shareAttributes(source);
  const pos = source.attributes.position;
  const index = source.index!;
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    const b = index.getX(i + 1);
    const c = index.getX(i + 2);
    if (keepY(pos.getY(a)) && keepY(pos.getY(b)) && keepY(pos.getY(c))) kept.push(a, b, c);
  }
  geo.setIndex(kept);
  return geo;
}

function shareAttributes(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(source.attributes)) geo.setAttribute(name, attr);
  return geo;
}

/** Full mesh plus coarser index buffers over the same vertices. */
function levels(
  geo: THREE.BufferGeometry,
  own: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.BufferGeometry[] {
  return [geo, own(clusterVertices(geo, 0.016)), own(clusterVertices(geo, 0.034)), ...(IS_PHONE ? [own(clusterVertices(geo, 0.06))] : [])];
}

/** Collapses all vertices of a grid cell (same part, same bone, same paint) onto one of them. */
export function clusterVertices(source: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const geo = shareAttributes(source);
  const pos = source.attributes.position;
  const part = source.attributes.aPart;
  const skin = source.attributes.skinIndex;
  const paint = skin ? undefined : source.attributes.color;
  const chosen = new Map<string, number>();
  const target = new Uint32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) / cell)},${Math.round(pos.getY(i) / cell)},${Math.round(pos.getZ(i) / cell)},${
      part ? part.getX(i) : 0
    },${skin ? skin.getX(i) : paint ? `${paint.getX(i).toFixed(1)}${paint.getY(i).toFixed(1)}` : 0}`;
    let rep = chosen.get(key);
    if (rep === undefined) {
      rep = i;
      chosen.set(key, i);
    }
    target[i] = rep;
  }
  const index = source.index!;
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = target[index.getX(i)];
    const b = target[index.getX(i + 1)];
    const c = target[index.getX(i + 2)];
    if (a !== b && b !== c && a !== c) kept.push(a, b, c);
  }
  geo.setIndex(kept);
  return geo;
}

/** One skinned geometry with everything a person wears; people with the same hat and hood share it. */
function wearGeometry(model: PersonModel, hat: FarolPersonHat, hood: boolean): THREE.BufferGeometry[] {
  const key = `${hat}|${hood}`;
  const known = model.wear.get(key);
  if (known) return known;

  const sources: { geometry: THREE.BufferGeometry; part: number; hat?: HatSource }[] = model.wearSources.filter(
    (w) => w.kind === 'base' || (w.kind === 'hood' && hood)
  );
  if (hat !== 'none') {
    const source = model.hatSources[hat];
    if (source) for (const p of source.parts) sources.push({ ...p, hat: source });
  }

  let vertices = 0;
  for (const s of sources) vertices += s.geometry.attributes.position.count;
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const skinIndex = new Uint8Array(vertices * 4);
  const skinWeight = new Float32Array(vertices * 4);
  const partOf = new Float32Array(vertices);
  const index: number[] = [];
  const headBone = model.boneNames.indexOf('head');
  const headRef = model.rest[HEAD].ref;
  const headHeight = model.height - headRef.y;
  let base = 0;
  for (const s of sources) {
    const g = s.geometry;
    const n = g.attributes.position.count;
    position.set(g.attributes.position.array as Float32Array, base * 3);
    normal.set(g.attributes.normal.array as Float32Array, base * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array as Float32Array, base * 2);
    if (s.hat) {
      // Fitted to this head (the hats come from either model), rigid on the head bone
      const k = headHeight / s.hat.headHeight;
      for (let i = 0; i < n; i++) {
        const o = (base + i) * 3;
        position[o] = (position[o] + s.hat.head.z) * k - headRef.z;
        position[o + 1] = (position[o + 1] - SOLE_Y - s.hat.head.y) * k + headRef.y + SOLE_Y;
        position[o + 2] *= k;
        skinIndex[(base + i) * 4] = headBone;
        skinWeight[(base + i) * 4] = 1;
      }
    } else {
      skinIndex.set(g.attributes.skinIndex.array as Uint8Array, base * 4);
      skinWeight.set(g.attributes.skinWeight.array as Float32Array, base * 4);
    }
    if (s.part === PART.top) markIslands(g, partOf, base, model.height);
    else partOf.fill(s.part, base, base + n);
    for (let i = 0; i < g.index!.count; i++) index.push(g.index!.getX(i) + base);
    base += n;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  geo.setAttribute('aPart', new THREE.BufferAttribute(partOf, 1));
  geo.setIndex(index);
  const own = <T extends THREE.BufferGeometry>(g: T): T => {
    modelCache?.disposables.add(g);
    return g;
  };
  // The hats are modelled very finely; 5 mm is enough even close up
  const fine = own(clusterVertices(geo, 0.0048));
  const result = [fine, own(clusterVertices(geo, 0.02)), own(clusterVertices(geo, 0.04)), ...(IS_PHONE ? [own(clusterVertices(geo, 0.07))] : [])];
  model.wear.set(key, result);
  return result;
}

/** Shirt and trousers are separate shells of one mesh: tell them apart by their centre height. */
function markIslands(geo: THREE.BufferGeometry, out: Float32Array, base: number, height: number): void {
  const pos = geo.attributes.position;
  const parent = new Int32Array(pos.count).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const seen = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    const twin = seen.get(key);
    if (twin === undefined) seen.set(key, i);
    else parent[find(i)] = find(twin);
  }
  const index = geo.index!;
  for (let i = 0; i < index.count; i += 3) {
    parent[find(index.getX(i))] = find(index.getX(i + 1));
    parent[find(index.getX(i + 1))] = find(index.getX(i + 2));
  }
  const top = new Map<number, number>();
  for (let i = 0; i < pos.count; i++) {
    const r = find(i);
    top.set(r, Math.max(top.get(r) ?? -Infinity, pos.getY(i)));
  }
  for (let i = 0; i < pos.count; i++) {
    out[base + i] = top.get(find(i))! > SOLE_Y + height * 0.66 ? PART.top : PART.pants;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Materials: one program for all clothes, one for all skin, colours are uniforms
// ---------------------------------------------------------------------------------------------------------------

const REST_VARYING = /* glsl */ `
varying vec3 vRest;
`;

function wearMaterial(model: PersonModel, look: FarolPersonLook): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: model.wearMap,
    normalMap: model.wearNormalMap,
    roughness: 0.82,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const linear = (hex: number): THREE.Color => new THREE.Color(hex);
  const colors = [
    linear(look.top),
    linear(look.pants),
    linear(look.shoes),
    linear(0xd8d5cc),
    linear(look.hatColor ?? 0x22262b),
    linear(look.hatColor ?? 0x22262b).multiplyScalar(0.72),
    linear(look.topAccent),
  ];
  mat.customProgramCacheKey = () => 'FarolPersonWear';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uColors = { value: colors };
    shader.uniforms.uTall = { value: model.height };
    shader.uniforms.uPad = { value: look.padding };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${REST_VARYING}
attribute float aPart;
varying float vPart;
uniform float uTall;
uniform float uPad;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vRest = vec3(position.z, position.y - ${SOLE_Y.toFixed(3)}, -position.x) / uTall;
vPart = aPart;
if (aPart < 0.5) {
  // Padded jacket: wider body, looser hem, quilted into bands
  float torso = 1.0 - smoothstep(0.10, 0.16, abs(vRest.x));
  float hem = 1.0 - smoothstep(0.52, 0.60, vRest.y);
  float quilt = abs(sin(vRest.y * 88.0));
  float neck = 1.0 - smoothstep(0.80, 0.835, vRest.y);
  transformed += normal * uPad * neck * (0.012 + 0.012 * torso + 0.012 * hem * torso + 0.005 * quilt * torso);
} else if (aPart < 1.5) {
  transformed += normal * 0.004 * (1.0 - smoothstep(0.05, 0.10, vRest.y));
} else if (aPart < 2.5) {
  transformed -= normal * 0.012 * smoothstep(0.042, 0.055, vRest.y); // shoe collar stays inside the trouser leg
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${REST_VARYING}
varying float vPart;
uniform vec3 uColors[7];
uniform float uPad;`
      )
      .replace(
        '#include <map_fragment>',
        `
float luma = dot(texture2D(map, vMapUv).rgb, vec3(0.3, 0.59, 0.11));
vec3 cloth = uColors[int(vPart + 0.5)];
if (vPart < 0.5) {
  float yoke = smoothstep(0.735, 0.738, vRest.y);
  cloth = mix(cloth, uColors[6], yoke);
  float front = step(0.0, vRest.z);
  float zip = front * (1.0 - smoothstep(0.0030, 0.0042, abs(vRest.x))) * step(0.3, uPad);
  float seam = 1.0 - 0.28 * uPad * (1.0 - smoothstep(0.0, 0.16, abs(sin(vRest.y * 88.0)))) * (1.0 - smoothstep(0.10, 0.13, abs(vRest.x)));
  float pocket = front * step(0.3, uPad) * (1.0 - smoothstep(0.0, 0.0022, abs(abs(vRest.x) - 0.062 - (0.60 - vRest.y) * 0.35))) * step(0.565, vRest.y) * step(vRest.y, 0.625);
  cloth *= seam * (1.0 - 0.6 * max(zip, pocket));
} else if (vPart < 1.5) {
  cloth *= clamp(0.72 + luma * 0.9, 0.7, 1.25);
}
diffuseColor.rgb = cloth;
`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `if (vPart < 1.5) {
#include <normal_fragment_maps>
}`
      );
  };
  return mat;
}

function skinMaterial(model: PersonModel, look: FarolPersonLook): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ map: model.skinMap, color: look.skin, roughness: 0.62, metalness: 0 });
  const wrist = model.rest[HAND[0]].ref;
  const elbow = model.rest[FOREARM[0]].ref;
  const cuff = new THREE.Vector4(); // plane across the wrist: everything above it is sleeve
  cuff.set(elbow.x - wrist.x, elbow.y - wrist.y, elbow.z - wrist.z, 0);
  cuff.w = cuff.x * wrist.x + cuff.y * wrist.y + cuff.z * wrist.z;
  const cuffLen = Math.hypot(cuff.x, cuff.y, cuff.z);
  cuff.divideScalar(cuffLen);
  cuff.w += 0.012;
  const head = model.rest[HEAD].ref;
  const uniforms = {
    uCuff: { value: cuff },
    uArmX: { value: model.rest[ARM[0]].ref.x * 0.55 },
    uSleeve: { value: new THREE.Color(look.top) },
    uYoke: { value: new THREE.Color(look.topAccent) },
    uYokeY: { value: model.height * 0.7365 },
    uHair: { value: new THREE.Color(look.hair) },
    uScalp: { value: new THREE.Vector3(head.y, head.z, (model.height - head.y) / 0.15) },
    uPad: { value: look.padding },
  };
  mat.customProgramCacheKey = () => 'FarolPersonSkin';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${REST_VARYING}
uniform vec4 uCuff;
uniform float uArmX;
uniform float uPad;
uniform vec3 uScalp;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vRest = vec3(position.z, position.y - ${SOLE_Y.toFixed(3)}, -position.x);
{
  float above = dot(vec3(abs(vRest.x), vRest.yz), uCuff.xyz) - uCuff.w;
  transformed += normal * smoothstep(0.0, 0.01, above) * step(uArmX, abs(vRest.x)) * (0.010 + 0.008 * uPad);
  // The base of the neck stays under the collar
  transformed -= normal * 0.022 * (1.0 - step(uArmX, abs(vRest.x))) * (1.0 - smoothstep(-0.07, -0.045, (vRest.y - uScalp.x) / uScalp.z));
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${REST_VARYING}
uniform vec4 uCuff;
uniform float uArmX;
uniform vec3 uSleeve;
uniform vec3 uYoke;
uniform float uYokeY;
uniform vec3 uHair;
uniform vec3 uScalp;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  // The source texture is a deep tan; visitors in the Atlantic wind are paler
  float tone = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(tone * 1.12, tone * 0.98, tone * 0.9), 0.4) * 1.3;
  float sleeve = step(uArmX, abs(vRest.x)) * step(uCuff.w, dot(vec3(abs(vRest.x), vRest.yz), uCuff.xyz));
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(uSleeve, uYoke, step(uYokeY, vRest.y)), sleeve);
  // Cropped hair: hairline over the forehead, down behind the ears to the nape
  vec3 h = vec3(vRest.x, vRest.y - uScalp.x, vRest.z - uScalp.y) / uScalp.z;
  float line = mix(-0.022, 0.092, smoothstep(-0.035, 0.055, h.z));
  float grain = fract(sin(dot(floor(vRest.xy * 900.0), vec2(12.99, 78.23))) * 43758.5);
  float cropped = smoothstep(line - 0.004, line + 0.006, h.y + (grain - 0.5) * 0.006);
  diffuseColor.rgb = mix(diffuseColor.rgb, uHair * (0.8 + 0.4 * grain), cropped * 0.94);
}`
      );
  };
  return mat;
}

function hairMaterial(model: PersonModel, look: FarolPersonLook): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: model.hairMap,
    roughness: 0.6,
    metalness: 0,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  const uniforms = {
    uHair: { value: new THREE.Color(look.hair) },
    uCut: { value: model.height * (look.shortHair ? 0.845 : 0.0) },
  };
  mat.customProgramCacheKey = () => 'FarolPersonHair';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>${REST_VARYING}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vRest = vec3(position.z, position.y - ${SOLE_Y.toFixed(3)}, -position.x);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${REST_VARYING}\nuniform vec3 uHair;\nuniform float uCut;`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
if (vRest.y < uCut + 0.012 * sin(vRest.x * 130.0) * sin(vRest.z * 90.0)) discard;
diffuseColor.rgb = uHair * (0.45 + 1.1 * dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)));`
      );
  };
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------------------------------------------

/** Small boxes and cylinders merged into one geometry with vertex colours. */
class PropBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];

  add(geo: THREE.BufferGeometry, color: number, matrix?: THREE.Matrix4): this {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (matrix) g.applyMatrix4(matrix);
    const c = new THREE.Color(color);
    this.pos.push(...(g.attributes.position.array as Float32Array));
    this.nor.push(...(g.attributes.normal.array as Float32Array));
    for (let i = 0; i < g.attributes.position.count; i++) this.col.push(c.r, c.g, c.b);
    g.dispose();
    geo.dispose();
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.Matrix4 =>
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);

/** Rounded box: a box whose corners are pulled in. */
function softBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 4, 6, 4);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    c.set(
      THREE.MathUtils.clamp(v.x, -w / 2 + r, w / 2 - r),
      THREE.MathUtils.clamp(v.y, -h / 2 + r, h / 2 - r),
      THREE.MathUtils.clamp(v.z, -d / 2 + r, d / 2 - r)
    );
    v.sub(c);
    if (v.lengthSq() > 1e-9) v.normalize().multiplyScalar(r);
    v.add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Long side along X, the screen looks to -Z (at the person holding it). */
function phoneGeometry(): THREE.BufferGeometry {
  return new PropBuilder()
    .add(softBox(0.158, 0.077, 0.01, 0.004), 0x15181c)
    .add(new THREE.BoxGeometry(0.146, 0.069, 0.001), 0x5d86a4, at(0, 0, -0.0054))
    .add(new THREE.BoxGeometry(0.03, 0.026, 0.004), 0x2b3036, at(-0.055, 0.019, 0.006))
    .build();
}

/** Lens to +Z. */
function cameraGeometry(): THREE.BufferGeometry {
  return new PropBuilder()
    .add(softBox(0.135, 0.085, 0.055, 0.014), 0x1d2024)
    .add(softBox(0.05, 0.034, 0.05, 0.01), 0x1d2024, at(0, 0.052, 0.002))
    .add(softBox(0.036, 0.08, 0.034, 0.012), 0x121417, at(-0.055, -0.002, 0.03))
    .add(new THREE.CylinderGeometry(0.036, 0.036, 0.075, 16), 0x17191c, at(0.012, -0.003, 0.062, Math.PI / 2))
    .add(new THREE.CylinderGeometry(0.0375, 0.0375, 0.014, 16), 0x4a4f55, at(0.012, -0.003, 0.074, Math.PI / 2))
    .add(new THREE.CylinderGeometry(0.03, 0.03, 0.002, 16), 0x35506b, at(0.012, -0.003, 0.1, Math.PI / 2))
    .build();
}

function backpackGeometry(color: number): THREE.BufferGeometry {
  const dark = new THREE.Color(color).multiplyScalar(0.55).getHex();
  const b = new PropBuilder()
    .add(softBox(0.27, 0.4, 0.15, 0.055), color, at(0, 0, -0.075))
    .add(softBox(0.21, 0.17, 0.06, 0.028), dark, at(0, -0.075, -0.16))
    .add(softBox(0.1, 0.025, 0.03, 0.01), dark, at(0, 0.2, -0.05));
  // Straps over the shoulders and back under the arms
  for (const side of SIDE) {
    const pts = [
      [0.075, 0.17, -0.02], [0.09, 0.235, 0.05], [0.098, 0.215, 0.13], [0.105, 0.12, 0.178],
      [0.118, 0.0, 0.172], [0.145, -0.085, 0.12], [0.15, -0.12, 0.03], [0.12, -0.14, -0.04],
    ];
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x * side, y, z)));
    b.add(new THREE.TubeGeometry(curve, 18, 0.013, 5), dark);
  }
  return b.build();
}

// ---------------------------------------------------------------------------------------------------------------
// Pose helpers (module scratch, nothing is allocated per frame)
// ---------------------------------------------------------------------------------------------------------------

const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _look = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _eye = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** Rotation taking +Y to `dir` and +Z to the part of `pole` square to it. */
function frameQuat(out: THREE.Quaternion, dir: THREE.Vector3, pole: THREE.Vector3): THREE.Quaternion {
  _y.copy(dir).normalize();
  _z.copy(pole).addScaledVector(_y, -pole.dot(_y));
  if (_z.lengthSq() < 1e-8) _z.set(_y.y, -_y.x, 0.001);
  _z.normalize();
  _x.crossVectors(_y, _z);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

const clamp = THREE.MathUtils.clamp;
const mix = THREE.MathUtils.lerp;
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function angleDelta(from: number, to: number): number {
  const d = (to - from) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
}

/** Where a wrist goes and how the hand is held. `curl` 0 = flat hand, 1 = fist. */
class HandPose {
  readonly pos = new THREE.Vector3();
  readonly fingers = new THREE.Vector3(0, -1, 0);
  readonly palm = new THREE.Vector3(1, 0, 0);
  readonly elbow = new THREE.Vector3(0, 0, -1);
  curl = 0.3;
  indexCurl = 0.3;
  thumb = 0.2;

  blend(to: HandPose, w: number): void {
    if (w <= 0) return;
    this.pos.lerp(to.pos, w);
    this.fingers.lerp(to.fingers, w).normalize();
    this.palm.lerp(to.palm, w).normalize();
    this.elbow.lerp(to.elbow, w).normalize();
    this.curl = mix(this.curl, to.curl, w);
    this.indexCurl = mix(this.indexCurl, to.indexCurl, w);
    this.thumb = mix(this.thumb, to.thumb, w);
  }
}

const _pose = new HandPose();
const _final = new HandPose();

interface FootState {
  /** Ankle over this ground point (world) */
  x: number;
  z: number;
  y: number;
  yaw: number;
  nx: number;
  ny: number;
  nz: number;
  /** Step in progress 0..1, negative = planted */
  swing: number;
  duration: number;
  fromX: number;
  fromZ: number;
  fromY: number;
  fromYaw: number;
  fromHeel: number;
  toX: number;
  toZ: number;
  /** Seconds since touching down */
  landed: number;
  /** Heel lifted (+) or toes lifted (-), radians */
  heel: number;
  lag: number;
  lift: number;
}

const newFoot = (): FootState => ({
  x: 0, z: 0, y: 0, yaw: 0, nx: 0, ny: 1, nz: 0, swing: -1, duration: 0.4, fromX: 0, fromZ: 0, fromY: 0, fromYaw: 0,
  fromHeel: 0, toX: 0, toZ: 0, landed: 1, heel: 0, lag: 0, lift: 0,
});

interface Grip {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

/** A tripod camera both hands work on; positions in the person's frame. */
export interface TripodGrip {
  right: THREE.Vector3;
  left: THREE.Vector3;
}

export class FarolPerson {
  readonly root = new THREE.Group();

  // Where the body is and wants to go; set by the owner
  x = 0;
  z = 0;
  vx = 0;
  vz = 0;
  yaw = 0;
  /** World direction of the eyes */
  lookYaw = 0;
  lookPitch = 0;
  /** How far the chest turns after the eyes, 0..1 */
  chestFollow = 0.35;
  /** 0..1 each, already blended by the owner */
  point = 0;
  pointYaw = 0;
  pointPitch = 0;
  shoot = 0;
  startle = 0;
  tripod: TripodGrip | null = null;
  /** Holding somebody's hand (world position), one per side */
  readonly holdPos = [new THREE.Vector3(), new THREE.Vector3()];
  readonly hold = [0, 0];
  lean = 0;

  groundY = 0;
  readonly k: number;
  readonly feet = [newFoot(), newFoot()];

  private readonly model: PersonModel;
  private readonly look: FarolPersonLook;
  private readonly rig = new THREE.Group();
  private readonly bones: THREE.Bone[];
  private readonly fingerBones: { bone: THREE.Bone; rest: FingerRest }[] = [];
  private readonly fingerState = [
    [-1, -1, -1],
    [-1, -1, -1],
  ];
  private readonly skeleton: THREE.Skeleton;
  private readonly P: THREE.Vector3[];
  private readonly D: THREE.Quaternion[];
  private readonly ref: THREE.Vector3[];
  private readonly limbInv: THREE.Quaternion[][]; // [thighL, calfL, thighR, calfR], [armL, foreL, armR, foreR]
  private readonly eyeOffset: THREE.Vector3;
  private readonly pelvisParentInv: THREE.Matrix4;
  private readonly skinMesh: THREE.SkinnedMesh;
  private readonly wearMesh: THREE.SkinnedMesh;
  private readonly wearLevels: THREE.BufferGeometry[];
  private readonly faceMeshes: THREE.SkinnedMesh[] = [];
  private readonly owned: { dispose: () => void }[] = [];
  private phone: { mesh: THREE.Mesh; aim: Grip; carry: Grip } | null = null;
  private camera: THREE.Mesh | null = null;
  private strap: THREE.Mesh[] = [];
  private pelvisY = 0;
  private bodySway = 0;
  private time = Math.random() * 50;
  private chestYaw = 0;
  private headYaw = 0;
  private headPitch = 0;
  private lod = -1;

  constructor(models: FarolPeopleModels, look: FarolPersonLook, name: string) {
    const model = models[look.sex];
    this.model = model;
    this.look = look;
    const scale = look.height / model.height;
    this.k = look.height / 1.8;
    this.root.name = name;
    this.root.add(this.rig);

    const armature = model.armature.clone(true);
    armature.scale.setScalar(scale);
    armature.position.y = -SOLE_Y * scale;
    this.rig.add(armature);
    const byName = new Map<string, THREE.Bone>();
    armature.traverse((o) => {
      if ((o as THREE.Bone).isBone) byName.set(o.name, o as THREE.Bone);
    });
    this.bones = JOINTS.map(([n]) => byName.get(n)!);
    for (const rest of model.fingers) this.fingerBones.push({ bone: byName.get(rest.name)!, rest });
    this.skeleton = new THREE.Skeleton(
      model.boneNames.map((n) => byName.get(n)!),
      model.boneInverses
    );
    this.ref = model.rest.map((r) => r.ref.clone().multiplyScalar(scale));
    this.P = this.ref.map((r) => r.clone());
    this.D = this.ref.map(() => new THREE.Quaternion());
    const headScale = look.headScale ?? 1;
    this.bones[HEAD].scale.setScalar(headScale);
    this.eyeOffset = model.eye.clone().multiplyScalar(scale * headScale);
    this.pelvisParentInv = model.pelvisParentInv.clone().scale(new THREE.Vector3().setScalar(1 / scale));

    const limb = (root: number, mid: number, end: number, pole: THREE.Vector3 | null): THREE.Quaternion[] => {
      const bend = pole ?? _d.copy(this.ref[mid]).sub(this.ref[root]);
      if (!pole) {
        _c.copy(this.ref[end]).sub(this.ref[root]).normalize();
        bend.addScaledVector(_c, -bend.dot(_c));
      }
      const p = bend.clone();
      return [
        frameQuat(new THREE.Quaternion(), _a.copy(this.ref[mid]).sub(this.ref[root]), p).invert(),
        frameQuat(new THREE.Quaternion(), _a.copy(this.ref[end]).sub(this.ref[mid]), p).invert(),
      ];
    };
    const ahead = new THREE.Vector3(0, 0, 1);
    this.limbInv = [
      [...limb(THIGH[0], CALF[0], FOOT[0], ahead), ...limb(THIGH[1], CALF[1], FOOT[1], ahead)],
      [...limb(ARM[0], FOREARM[0], HAND[0], null), ...limb(ARM[1], FOREARM[1], HAND[1], null)],
    ];

    const bounds = new THREE.Sphere(new THREE.Vector3(0, look.height * 0.5, 0), look.height * 0.8);
    const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.SkinnedMesh => {
      const mesh = new THREE.SkinnedMesh(geo, mat);
      mesh.bind(this.skeleton, new THREE.Matrix4());
      mesh.boundingSphere = bounds; // fixed: recomputing it from the bones would cost more than drawing
      this.rig.add(mesh);
      return mesh;
    };
    const own = <T extends { dispose: () => void }>(o: T): T => {
      this.owned.push(o);
      return o;
    };
    this.skinMesh = addMesh(model.skin[0], own(skinMaterial(model, look)));
    this.wearLevels = wearGeometry(model, look.hat, look.hood ?? false);
    this.wearMesh = addMesh(this.wearLevels[0], own(wearMaterial(model, look)));
    if (model.hair) addMesh(model.hair[0], own(hairMaterial(model, look)));
    registerDetailLevels(this.skinMesh, model.skin);
    registerDetailLevels(this.wearMesh, this.wearLevels);
    for (const f of model.face) this.faceMeshes.push(addMesh(f.geometry, f.material));

    if (look.prop !== 'none' || look.backpack !== undefined) {
      const propMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1 }));
      if (look.backpack !== undefined) {
        const pack = new THREE.Mesh(own(backpackGeometry(look.backpack)), propMat);
        pack.castShadow = true;
        // Fixed to the chest: from person space at rest into the bone
        const female = look.sex === 'female';
        const m = at(0, this.ref[SPINE3].y + (female ? 0.12 : 0.115) * this.k, (female ? -0.095 : -0.115) * this.k);
        m.scale(new THREE.Vector3(this.k, this.k, this.k * (female ? 0.86 : 1)));
        this.attach(pack, SPINE3, m);
      }
      if (look.prop === 'phone') {
        const phone = new THREE.Mesh(own(phoneGeometry()), propMat);
        // Work out the grip once, looking straight ahead, and leave it in the hand
        _eye.set(0, 0, 0);
        _look.set(0, 0, 1);
        _up.set(0, 1, 0);
        _right.set(-1, 0, 0);
        this.phonePose(1, _pose);
        frameQuat(_q, _pose.fingers, _pose.palm).multiply(model.handBasisInv[1]);
        this.phoneCentre(_a).sub(_pose.pos);
        const inv = _q.invert();
        _a.applyQuaternion(inv).add(this.ref[HAND[1]]);
        this.attach(phone, HAND[1], new THREE.Matrix4().makeRotationFromQuaternion(inv).setPosition(_a));
        const aim = { pos: phone.position.clone(), quat: phone.quaternion.clone() };
        // Carried: lying along the fingers in the palm
        const hold = model.handBasisInv[1].clone().invert();
        _a.set(0, 0.085 * this.k, 0.024).applyQuaternion(hold).add(this.ref[HAND[1]]);
        hold.multiply(_q.setFromAxisAngle(_b.set(0, 0, 1), Math.PI / 2));
        this.attach(phone, HAND[1], new THREE.Matrix4().makeRotationFromQuaternion(hold).setPosition(_a));
        this.phone = { mesh: phone, aim, carry: { pos: phone.position.clone(), quat: phone.quaternion.clone() } };
      } else if (look.prop === 'camera') {
        this.camera = new THREE.Mesh(own(cameraGeometry()), propMat);
        this.camera.castShadow = false;
        this.rig.add(this.camera);
        const strapGeo = own(new THREE.CylinderGeometry(0.006, 0.006, 1, 5));
        const strapMat = own(new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.9 }));
        this.strap = [0, 1].map(() => {
          const s = new THREE.Mesh(strapGeo, strapMat);
          this.rig.add(s);
          return s;
        });
      }
    }
    this.setLod(0);
  }

  /** Hangs an object on a joint; `m` is its place in the person's rest pose. */
  private attach(obj: THREE.Object3D, joint: number, m: THREE.Matrix4): void {
    const bone = this.bones[joint];
    this.rig.updateWorldMatrix(true, true);
    const toBone = bone.matrixWorld.clone().invert().multiply(this.rig.matrixWorld).multiply(m);
    toBone.decompose(obj.position, obj.quaternion, obj.scale);
    bone.add(obj);
  }

  /** Puts the person somewhere at once, standing still. */
  place(x: number, z: number, yaw: number, ground: (x: number, z: number) => number): void {
    this.x = x;
    this.z = z;
    this.vx = this.vz = 0;
    this.yaw = this.lookYaw = yaw;
    this.chestYaw = this.headYaw = this.headPitch = 0;
    this.point = this.shoot = this.startle = 0;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const off = SIDE[i] * this.stanceHalf(0);
      f.x = f.toX = x + Math.cos(yaw) * off;
      f.z = f.toZ = z - Math.sin(yaw) * off;
      f.yaw = yaw + SIDE[i] * 0.14;
      f.swing = -1;
      f.heel = f.lift = 0;
      f.landed = 1;
      this.plantOnGround(f, ground);
    }
    this.pelvisY = 0;
  }

  private stanceHalf(walk: number): number {
    return this.k * mix(0.125, 0.075, walk);
  }

  private plantOnGround(f: FootState, ground: (x: number, z: number) => number): void {
    const r = 0.07 * this.k;
    f.y = ground(f.x, f.z);
    const gx = (ground(f.x + r, f.z) - ground(f.x - r, f.z)) / (2 * r);
    const gz = (ground(f.x, f.z + r) - ground(f.x, f.z - r)) / (2 * r);
    const l = 1 / Math.hypot(gx, 1, gz);
    f.nx = -gx * l;
    f.ny = l;
    f.nz = -gz * l;
  }

  private setLod(level: number): void {
    if (level === this.lod) return;
    this.lod = level;
    this.skinMesh.geometry = this.model.skin[level];
    this.wearMesh.geometry = this.wearLevels[level];
    for (const m of this.faceMeshes) m.visible = level === 0;
  }

  /** Chooses mesh detail and shadow by the distance to the camera. */
  setDistance(metres: number, shadows: boolean): void {
    const slack = this.lod === 0 ? 1.5 : 0;
    this.setLod(
      metres < NEAR_LOD + slack ? 0 : metres < MID_LOD + (this.lod === 1 ? 2 : 0) ? 1 : metres < FAR_LOD + (this.lod === 2 ? 3 : 0) ? 2 : 3
    );
    this.wearMesh.castShadow = shadows && metres < SHADOW_DISTANCE;
  }

  /** Advances steps and pose. `ground` is the height of the world surface. */
  update(dt: number, ground: (x: number, z: number) => number): void {
    this.time += dt;
    this.groundY = ground(this.x, this.z);
    this.root.position.set(this.x, this.groundY, this.z);
    this.root.rotation.y = this.yaw;
    this.stepFeet(dt, ground);
    this.solve(dt);
  }

  // --- Footsteps -----------------------------------------------------------------------------------------------

  private stepFeet(dt: number, ground: (x: number, z: number) => number): void {
    const speed = Math.hypot(this.vx, this.vz);
    const moving = speed > 0.07;
    const walk = smooth(0.1, 0.8, speed);
    const stride = this.k * (0.62 + 0.52 * speed); // two steps
    const mx = moving ? this.vx / speed : 0;
    const mz = moving ? this.vz / speed : 0;
    const half = this.stanceHalf(walk);
    const lx = Math.cos(this.yaw);
    const lz = -Math.sin(this.yaw);

    let busy = false;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const homeX = this.x + lx * SIDE[i] * half;
      const homeZ = this.z + lz * SIDE[i] * half;
      if (f.swing >= 0) {
        f.swing = Math.min(1, f.swing + dt / f.duration);
        const left = (1 - f.swing) * f.duration;
        const reach = moving ? 0.3 * stride : 0;
        f.toX = homeX + this.vx * left + mx * reach;
        f.toZ = homeZ + this.vz * left + mz * reach;
        const e = f.swing * f.swing * (3 - 2 * f.swing);
        f.x = mix(f.fromX, f.toX, e);
        f.z = mix(f.fromZ, f.toZ, e);
        f.yaw = f.fromYaw + angleDelta(f.fromYaw, this.yaw + SIDE[i] * mix(0.16, 0.09, walk)) * e;
        this.plantOnGround(f, ground);
        const arc = Math.sin(Math.PI * f.swing);
        f.lift = this.k * arc * mix(0.035, 0.062, walk);
        const toeUp = -0.3 * walk * smooth(0.4, 0.95, f.swing);
        f.heel = f.fromHeel * (1 - smooth(0, 0.6, f.swing)) + 0.2 * arc * (1 - f.swing) + toeUp;
        if (f.swing >= 1) {
          f.swing = -1;
          f.landed = 0;
          f.lift = 0;
        } else {
          busy = true;
        }
      } else {
        f.landed += dt;
      }
      f.lag = (homeX - f.x) * mx + (homeZ - f.z) * mz;
      if (f.swing < 0) {
        const late = clamp((f.lag / (0.3 * stride) - 0.2) / 0.9, 0, 1.15);
        const push = moving ? late * late * 0.62 * walk : 0;
        const slap = f.heel < 0 ? Math.min(0, f.heel + dt * 3.2) : 0;
        f.heel = slap < 0 ? slap : f.heel + (push - f.heel) * Math.min(1, dt * 18);
        if (f.heel < 0.002 && f.heel > 0) f.heel = 0;
      }
    }
    if (busy) return;

    // Both feet stand: does one have to go?
    let next = -1;
    if (moving) {
      const i = this.feet[0].lag > this.feet[1].lag ? 0 : 1;
      const lag = this.feet[i].lag;
      const other = this.feet[1 - i].lag;
      if (lag >= 0.3 * stride || (lag > 0.03 && other > -0.12 * stride)) next = i;
    } else {
      let worst = 0;
      for (let i = 0; i < 2; i++) {
        const f = this.feet[i];
        const off = Math.hypot(
          this.x + lx * SIDE[i] * half - f.x,
          this.z + lz * SIDE[i] * half - f.z
        );
        const twist = Math.abs(angleDelta(f.yaw, this.yaw + SIDE[i] * 0.16));
        const need = off / (0.09 * this.k) + twist / 0.5;
        if (need > 1 && need > worst) {
          worst = need;
          next = i;
        }
      }
    }
    if (next < 0) return;
    const f = this.feet[next];
    f.swing = 0;
    f.duration = moving ? clamp((0.4 * stride) / Math.max(0.4, speed), 0.24, 0.55) : 0.42;
    f.fromX = f.x;
    f.fromZ = f.z;
    f.fromY = f.y;
    f.fromYaw = f.yaw;
    f.fromHeel = f.heel;
  }

  // --- Pose ----------------------------------------------------------------------------------------------------

  private place3(i: number): THREE.Vector3 {
    const a = JOINTS[i][1];
    return this.P[i].copy(this.ref[i]).sub(this.ref[a]).applyQuaternion(this.D[a]).add(this.P[a]);
  }

  private write(i: number): void {
    const a = JOINTS[i][1];
    const rest = this.model.rest[i];
    const q = this.bones[i].quaternion.copy(rest.parentInv);
    if (a >= 0) q.multiply(_q.copy(this.D[a]).invert());
    q.multiply(this.D[i]).multiply(rest.world);
  }

  private turn(i: number, yaw: number, pitch: number, roll: number): void {
    this.D[i].setFromEuler(_e.set(pitch, yaw, roll));
  }

  private solve(dt: number): void {
    const k = this.k;
    const speed = Math.hypot(this.vx, this.vz);
    const walk = smooth(0.1, 0.8, speed);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const ease = (rate: number): number => 1 - Math.exp(-dt * rate);

    // Ankles in the person's frame
    let zGap = 0;
    let stance = 0;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const n = _c.set(f.nx * cos - f.nz * sin, f.ny, f.nx * sin + f.nz * cos);
      const rel = angleDelta(this.yaw, f.yaw);
      const fwd = _d.set(Math.sin(rel), 0, Math.cos(rel));
      fwd.addScaledVector(n, -fwd.dot(n)).normalize();
      const dx = f.x - this.x;
      const dz = f.z - this.z;
      const P = this.P[FOOT[i]].set(dx * cos - dz * sin, f.y - this.groundY + f.lift, dx * sin + dz * cos);
      zGap += SIDE[i] * P.z;
      const ah = ANKLE_H * k;
      const c = Math.cos(f.heel);
      const s = Math.sin(f.heel);
      if (f.heel >= 0) {
        const bl = BALL_LEN * k;
        P.addScaledVector(fwd, bl - bl * c + ah * s).addScaledVector(n, ah * c + bl * s);
      } else {
        const hl = HEEL_LEN * k;
        P.addScaledVector(fwd, -hl + hl * c + ah * s).addScaledVector(n, ah * c - hl * s);
      }
      // +Z ahead along the sole, +Y out of the ground, then the roll over ball or heel
      _x.crossVectors(n, fwd);
      this.D[BALL[i]].setFromRotationMatrix(_m.makeBasis(_x, n, fwd));
      this.D[FOOT[i]].copy(this.D[BALL[i]]).multiply(_q.setFromAxisAngle(_a.set(1, 0, 0), f.heel));
      if (f.heel <= 0) this.D[BALL[i]].copy(this.D[FOOT[i]]);
      stance += f.swing < 0 ? SIDE[i] : -SIDE[i];
    }
    const gait = clamp(zGap / (0.6 * k), -1.2, 1.2); // +1: left foot in front
    this.bodySway += (stance * 0.5 * walk - this.bodySway) * ease(9);
    const idle = 1 - walk;
    const weight = Math.sin(this.time * 0.31) * Math.sin(this.time * 0.13 + 1) * idle; // shifts from leg to leg

    // Eyes, chest and hips share the turn
    const want = clamp(angleDelta(this.yaw, this.lookYaw), -1.75, 1.75);
    const chestWant = clamp(want * mix(this.chestFollow, 0.75, Math.max(this.shoot, this.point * 0.6)), -0.85, 0.85);
    this.chestYaw += (chestWant - this.chestYaw) * ease(4.5);
    this.headYaw += (clamp(want, this.chestYaw - 1.15, this.chestYaw + 1.15) - this.headYaw) * ease(7);
    this.headPitch += (this.lookPitch - this.headPitch) * ease(7);
    const breath = Math.sin(this.time * 1.7) * 0.012;
    const flinch = this.startle;

    const hipYaw = -gait * 0.1 * walk + this.chestYaw * 0.2;
    const hipRoll = this.bodySway * 0.045 + weight * 0.05;
    const leanAll = this.lean + 0.02 + 0.03 * walk - flinch * 0.12 + (this.tripod ? 0.1 : 0);
    this.turn(PELVIS, hipYaw, leanAll * 0.4, hipRoll);

    // Hips as high as the standing leg allows
    const hip = this.P[PELVIS];
    hip.x = this.bodySway * 0.022 * k + weight * 0.028 * k;
    hip.z = this.ref[PELVIS].z + leanAll * -0.1 * k + 0.01 * walk;
    const legLen =
      this.ref[THIGH[0]].distanceTo(this.ref[CALF[0]]) + this.ref[CALF[0]].distanceTo(this.ref[FOOT[0]]);
    let highest = Infinity;
    let limit = Infinity;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const a = this.P[FOOT[i]];
      _a.copy(this.ref[THIGH[i]]).sub(this.ref[PELVIS]).applyQuaternion(this.D[PELVIS]);
      const dx = a.x - hip.x - _a.x;
      const dz = a.z - hip.z - _a.z;
      const flat = dx * dx + dz * dz;
      const easy = legLen * mix(0.988, 0.982, walk);
      const reach = a.y + Math.sqrt(Math.max(0.01, easy * easy - flat)) - _a.y;
      const hard = a.y + Math.sqrt(Math.max(0.01, legLen * legLen * 0.998 - flat)) - _a.y;
      if (f.swing < 0) {
        highest = Math.min(highest, reach);
        limit = Math.min(limit, hard);
      } else {
        highest = Math.min(highest, reach + 0.12 * k * (1 - smooth(0.55, 1, f.swing)));
        limit = Math.min(limit, hard + 0.25 * k * (1 - smooth(0.7, 1, f.swing)));
      }
    }
    highest -= flinch * 0.05 * k;
    this.pelvisY = this.pelvisY === 0 ? highest : this.pelvisY + (highest - this.pelvisY) * ease(16);
    this.pelvisY = Math.min(this.pelvisY, limit);
    hip.y = this.pelvisY;

    const up = _a.copy(hip).applyMatrix4(this.pelvisParentInv);
    this.bones[PELVIS].position.copy(up);
    this.write(PELVIS);

    const counter = gait * 0.12 * walk;
    this.turn(SPINE1, mix(hipYaw, this.chestYaw + counter, 0.35), leanAll * 0.7, hipRoll * 0.3);
    this.turn(SPINE2, mix(hipYaw, this.chestYaw + counter, 0.7), leanAll * 0.95 + breath * 0.5, -hipRoll * 0.4);
    this.turn(SPINE3, this.chestYaw + counter, leanAll + breath, -hipRoll * 0.6);
    this.turn(NECK, mix(this.chestYaw, this.headYaw, 0.45), 0.06 + this.headPitch * 0.4, 0);
    this.turn(HEAD, this.headYaw, this.headPitch, -hipRoll * 0.2);
    for (const j of [SPINE1, SPINE2, SPINE3, NECK, HEAD]) {
      this.place3(j);
      this.write(j);
    }

    for (let i = 0; i < 2; i++) {
      this.place3(THIGH[i]);
      _b.set(SIDE[i] * 0.1, 0, 1).applyQuaternion(this.D[BALL[i]]);
      _b.y = 0;
      _b.x = _b.x * 0.5 + hipYaw * 0.3;
      _b.z = Math.max(0.3, _b.z);
      this.limb(0, i, THIGH[i], CALF[i], FOOT[i], this.P[FOOT[i]], _b.normalize());
      this.write(THIGH[i]);
      this.write(CALF[i]);
      this.write(FOOT[i]);
      this.write(BALL[i]);
    }

    this.solveArms(gait, walk);
  }

  /** Two-bone IK from joint `r` over `m` to the target of `e`. */
  private limb(set: number, side: number, r: number, m: number, e: number, target: THREE.Vector3, pole: THREE.Vector3): void {
    const l1 = this.ref[r].distanceTo(this.ref[m]);
    const l2 = this.ref[m].distanceTo(this.ref[e]);
    const R = this.P[r];
    const dir = _a.copy(target).sub(R);
    const len = clamp(dir.length(), Math.abs(l1 - l2) + 0.02, (l1 + l2) * 0.9995);
    dir.normalize();
    const along = (l1 * l1 - l2 * l2 + len * len) / (2 * len);
    const off = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    const bend = _d.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
    this.P[m].copy(R).addScaledVector(dir, along).addScaledVector(bend, off);
    this.P[e].copy(R).addScaledVector(dir, len);
    const inv = this.limbInv[set];
    _c.copy(this.P[m]).sub(R);
    frameQuat(this.D[r], _c, bend).multiply(inv[side * 2]);
    _c.copy(this.P[e]).sub(this.P[m]);
    frameQuat(this.D[m], _c, bend).multiply(inv[side * 2 + 1]);
  }

  private phoneCentre(out: THREE.Vector3): THREE.Vector3 {
    const k = this.k;
    return out.copy(_eye).addScaledVector(_look, 0.37 * k).addScaledVector(_up, -0.035 * k);
  }

  /** Hands on the short sides of the phone, fingers behind it, thumbs in front. Uses _eye, _look, _up, _right. */
  private phonePose(side: number, out: HandPose): void {
    const out1 = side === 1 ? 1 : -1; // along _right
    const k = this.k;
    this.phoneCentre(out.pos)
      .addScaledVector(_right, out1 * (0.079 + 0.03 * k))
      .addScaledVector(_up, -0.075 * k)
      .addScaledVector(_look, -0.012 * k);
    out.fingers.copy(_up).multiplyScalar(0.82).addScaledVector(_right, -out1 * 0.32).addScaledVector(_look, 0.42).normalize();
    out.palm.copy(_right).multiplyScalar(-out1).addScaledVector(_look, -0.35).normalize();
    out.elbow.set(-out1 * 0.75, -1, -0.15).normalize();
    out.curl = 0.42;
    out.indexCurl = 0.34;
    out.thumb = 0.35;
  }

  private solveArms(gait: number, walk: number): void {
    const k = this.k;
    _eye.copy(this.eyeOffset).applyQuaternion(this.D[HEAD]).add(this.P[HEAD]);
    _look.set(0, 0, 1).applyQuaternion(this.D[HEAD]);
    _right.crossVectors(_look, UP).normalize();
    _up.crossVectors(_right, _look);
    const chest = this.D[SPINE3];
    const shoot = smooth(0, 1, this.shoot);
    const point = smooth(0, 1, this.point) * (1 - shoot);
    // Phone hand is busy: point with the left. Otherwise with the arm on that side.
    const rel = angleDelta(this.yaw, this.pointYaw);
    const pointSide = this.look.prop === 'phone' ? 0 : rel > 0.15 ? 0 : 1;

    if (this.phone) {
      const { mesh, aim, carry } = this.phone;
      const turned = smooth(0.1, 0.8, this.shoot);
      mesh.position.lerpVectors(carry.pos, aim.pos, turned);
      mesh.quaternion.slerpQuaternions(carry.quat, aim.quat, turned);
    }

    // The camera hangs on the chest until both hands lift it to the eye
    let lift = 0;
    if (this.camera) {
      lift = smooth(0.35, 1, this.shoot);
      const cam = this.camera;
      cam.position.set(0, -0.1 * k, 0.185 * k + 0.02 * this.look.padding).applyQuaternion(chest).add(this.P[SPINE3]);
      cam.position.y += 0.08 * k;
      frameQuat(cam.quaternion, _a.set(0, 0.96, 0.28).applyQuaternion(chest), _b.set(0, -0.28, 0.96).applyQuaternion(chest));
      _a.copy(_eye).addScaledVector(_look, 0.075 * k).addScaledVector(_up, -0.045).addScaledVector(_right, -0.004);
      cam.position.lerp(_a, lift);
      cam.quaternion.slerp(frameQuat(_q, _up, _look), lift);
      cam.scale.setScalar(Math.max(0.8, k));
      for (let i = 0; i < 2; i++) {
        const s = this.strap[i];
        _a.set(SIDE[i] * 0.068, 0.02, 0).multiplyScalar(cam.scale.x).applyQuaternion(cam.quaternion).add(cam.position);
        _b.set(SIDE[i] * 0.062 * k, 0.3 * k, 0.045 * k).applyQuaternion(chest).add(this.P[SPINE3]);
        _c.copy(_b).sub(_a);
        s.scale.y = _c.length();
        s.position.copy(_a).addScaledVector(_c, 0.5);
        s.quaternion.setFromUnitVectors(UP, _c.normalize());
      }
    }

    for (let i = 0; i < 2; i++) {
      const side = SIDE[i];
      const pointing = i === pointSide ? point : 0;
      // Shoulder comes along when the arm goes up
      _e.set(0, 0, side * (0.16 * pointing + 0.1 * shoot + (i === 0 ? 0.22 : 0.05) * this.startle));
      this.D[CLAVICLE[i]].copy(chest).multiply(_q2.setFromEuler(_e));
      this.place3(CLAVICLE[i]);
      this.write(CLAVICLE[i]);
      const shoulder = this.place3(ARM[i]);
      const armLen =
        this.ref[ARM[i]].distanceTo(this.ref[FOREARM[i]]) + this.ref[FOREARM[i]].distanceTo(this.ref[HAND[i]]);

      // Arm hanging, swinging against the legs
      const swing = -side * gait * 0.42 * walk + 0.05 + Math.sin(this.time * 0.8 + i * 2) * 0.012;
      const drop = armLen * (0.965 - 0.05 * Math.max(0, swing));
      const h = _final;
      h.pos.set(side * (0.055 + 0.03 * this.look.padding) * k, -Math.cos(swing) * drop, Math.sin(swing) * drop + 0.03 * k);
      h.pos.applyAxisAngle(UP, this.chestYaw * 0.6).add(shoulder);
      h.fingers.set(side * -0.04, -1, 0.12 + swing * 0.9).normalize();
      h.palm.set(-side, 0, -0.35).normalize();
      h.elbow.set(side * 0.45, 0, -1).normalize();
      h.curl = 0.42;
      h.indexCurl = 0.3;
      h.thumb = 0.25;
      if (i === 1 && this.look.prop === 'phone') {
        h.curl = 0.42;
        h.indexCurl = 0.34;
        h.thumb = 0.35;
      }

      if (this.hold[i] > 0.001) {
        _pose.pos.copy(this.holdPos[i]).sub(this.root.position).applyAxisAngle(UP, -this.yaw);
        const up = _pose.pos.y > shoulder.y - armLen * 0.45;
        _pose.fingers.copy(_pose.pos).sub(shoulder).normalize();
        _pose.palm.set(-side * 0.3, up ? 0.2 : -0.2, up ? 1 : -1).normalize();
        _pose.elbow.set(side * 0.6, -0.4, -0.7).normalize();
        _pose.pos.addScaledVector(_pose.fingers, -0.07 * k);
        _pose.curl = 0.62;
        _pose.indexCurl = 0.6;
        _pose.thumb = 0.5;
        h.blend(_pose, smooth(0, 1, this.hold[i]));
      }

      if (pointing > 0) {
        const p = clamp(rel, -1.9, 1.9);
        const c = Math.cos(this.pointPitch);
        _pose.fingers.set(Math.sin(p) * c, -Math.sin(this.pointPitch), Math.cos(p) * c);
        const stab = 1 - 0.018 * (1 + Math.sin(this.time * 3.1));
        _pose.pos.copy(shoulder).addScaledVector(_pose.fingers, armLen * 0.985 * stab);
        _pose.palm.set(-side * 0.55, -0.85, 0).normalize();
        _pose.elbow.set(side * 0.8, -0.8, -0.2).normalize();
        _pose.curl = 0.95;
        _pose.indexCurl = 0;
        _pose.thumb = 0.8;
        h.blend(_pose, pointing);
      }

      if (this.look.prop === 'phone' && shoot > 0) {
        this.phonePose(i, _pose);
        // The left hand comes in a little later than the phone
        h.blend(_pose, i === 1 ? shoot : smooth(0.25, 1, this.shoot));
      } else if (this.camera && this.shoot > 0) {
        const cam = this.camera;
        const s = cam.scale.x;
        const across = _a.set(1, 0, 0).applyQuaternion(cam.quaternion);
        const cu = _b.set(0, 1, 0).applyQuaternion(cam.quaternion);
        const ca = _c.set(0, 0, 1).applyQuaternion(cam.quaternion);
        _pose.pos.copy(cam.position);
        if (i === 1) {
          _pose.pos.addScaledVector(across, -0.095 * s).addScaledVector(cu, -0.07 * s).addScaledVector(ca, -0.035 * s);
          _pose.fingers.copy(cu).multiplyScalar(0.62).addScaledVector(ca, 0.62).addScaledVector(across, 0.25).normalize();
          _pose.palm.copy(across).addScaledVector(ca, 0.1).normalize();
          _pose.elbow.set(-0.5, -1, 0.1).normalize();
          _pose.curl = 0.62;
          _pose.indexCurl = 0.4;
        } else {
          _pose.pos.addScaledVector(across, 0.045 * s).addScaledVector(cu, -0.095 * s).addScaledVector(ca, -0.03 * s);
          _pose.fingers.copy(ca).multiplyScalar(0.85).addScaledVector(cu, 0.35).addScaledVector(across, -0.35).normalize();
          _pose.palm.copy(cu).addScaledVector(ca, -0.2).normalize();
          _pose.elbow.set(0.3, -1, 0.15).normalize();
          _pose.curl = 0.5;
          _pose.indexCurl = 0.45;
        }
        _pose.thumb = 0.35;
        h.blend(_pose, smooth(0, 0.45, this.shoot));
      } else if (this.tripod) {
        const t = this.tripod;
        _pose.pos.copy(i === 1 ? t.right : t.left);
        if (i === 1) {
          _pose.fingers.set(0.25, 0.35, 0.9).normalize();
          _pose.palm.set(1, 0, 0.1).normalize();
          _pose.elbow.set(-0.8, -1, -0.1).normalize();
        } else {
          _pose.fingers.set(-0.25, 0.25, 0.95).normalize();
          _pose.palm.set(-0.35, 1, 0).normalize();
          _pose.elbow.set(0.6, -1, 0).normalize();
        }
        _pose.curl = 0.55;
        _pose.indexCurl = 0.4;
        _pose.thumb = 0.4;
        h.blend(_pose, 1);
      }

      if (this.startle > 0 && i === 0) {
        // "Whoa": free hand up, palm out
        _pose.pos.set(0.12 * k, -0.02 * k, 0.34 * k).add(shoulder);
        _pose.fingers.set(0.15, 1, 0.12).normalize();
        _pose.palm.set(0.1, 0, 1).normalize();
        _pose.elbow.set(0.9, -0.7, 0).normalize();
        _pose.curl = 0.08;
        _pose.indexCurl = 0.05;
        _pose.thumb = 0;
        h.blend(_pose, smooth(0, 1, this.startle));
      }

      this.limb(1, i, ARM[i], FOREARM[i], HAND[i], h.pos, h.elbow);
      frameQuat(this.D[HAND[i]], h.fingers, h.palm).multiply(this.model.handBasisInv[i]);
      this.shareTwist(FOREARM[i], HAND[i]);
      this.write(ARM[i]);
      this.write(FOREARM[i]);
      this.write(HAND[i]);
      this.poseFingers(i, h);
    }
  }

  /** Half of the wrist's twist goes into the forearm, so the sleeve does not wring at the cuff. */
  private shareTwist(fore: number, hand: number): void {
    const axis = _a.copy(this.P[hand]).sub(this.P[fore]).normalize();
    _q.copy(this.D[hand]).multiply(_q2.copy(this.D[fore]).invert());
    if (_q.w < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w);
    const twist = 2 * Math.atan2(_q.x * axis.x + _q.y * axis.y + _q.z * axis.z, _q.w);
    this.D[fore].premultiply(_q2.setFromAxisAngle(axis, clamp(twist, -2, 2) * 0.55));
  }

  private poseFingers(side: number, h: HandPose): void {
    const state = this.fingerState[side];
    if (
      Math.abs(state[0] - h.curl) < 0.01 &&
      Math.abs(state[1] - h.indexCurl) < 0.01 &&
      Math.abs(state[2] - h.thumb) < 0.01
    ) {
      return;
    }
    state[0] = h.curl;
    state[1] = h.indexCurl;
    state[2] = h.thumb;
    for (const { bone, rest } of this.fingerBones) {
      if (rest.side !== side) continue;
      const curl = rest.thumb ? h.thumb * 0.7 : (rest.index ? h.indexCurl : h.curl) * (rest.knuckle === 1 ? 1.55 : 1.2);
      bone.quaternion.copy(rest.local).multiply(_q.setFromAxisAngle(rest.axis, curl));
    }
  }

  /** Distance between the sole's contact edge and the ground, for tests. */
  soleGap(i: number, ground: (x: number, z: number) => number): number {
    const f = this.feet[i];
    if (f.swing >= 0) return 0;
    this.root.updateWorldMatrix(true, true);
    const e = this.bones[f.heel > 0 ? BALL[i] : FOOT[i]].matrixWorld.elements;
    const joint = f.heel > 0 ? this.ref[BALL[i]].y : ANKLE_H * this.k;
    return e[13] - joint * f.ny - ground(e[12], e[14]);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.skeleton.dispose();
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Contact shadows: one instanced draw for a whole group of people
// ---------------------------------------------------------------------------------------------------------------

export class FarolContactShadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly texture: THREE.CanvasTexture;
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();

  constructor(capacity: number) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(6, 10, 16, 0.56)');
    grad.addColorStop(0.36, 'rgba(6, 10, 16, 0.40)');
    grad.addColorStop(0.68, 'rgba(6, 10, 16, 0.15)');
    grad.addColorStop(1.0, 'rgba(6, 10, 16, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    this.texture = new THREE.CanvasTexture(canvas);
    const geo = new THREE.CircleGeometry(0.56, 24);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.name = 'Farol_PeopleContactShadows';
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  begin(): void {
    this.mesh.count = 0;
  }

  /** Lies on the slope the two feet stand on. */
  add(p: FarolPerson): void {
    const [a, b] = p.feet;
    this.normal.set(a.nx + b.nx, a.ny + b.ny, a.nz + b.nz).normalize();
    this.pos.set(p.x, (a.y + b.y) * 0.5 + 0.018, p.z);
    this.scale.setScalar(p.k * 1.02);
    _q.setFromUnitVectors(UP, this.normal);
    this.mesh.setMatrixAt(this.mesh.count++, _m.compose(this.pos, _q, this.scale));
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
    this.texture.dispose();
  }
}
