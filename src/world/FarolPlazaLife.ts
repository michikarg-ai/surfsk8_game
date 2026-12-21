import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { resolveAssetUrl } from '../utils/assetUrl';

export interface FarolPlazaLifeOptions {
  scene: THREE.Scene;
  sampleGroundY: (x: number, z: number) => number;
  plazaCenter?: { x: number; z: number };
  shuttlePadPos?: { x: number; z: number };
  gateCorridorXHalf?: number;
}

export interface FarolPlazaLifeHandle {
  group: THREE.Group;
  update: (elapsed: number, dt: number, skaterPos?: THREE.Vector3) => void;
  resolveCarCollision?: (pos: THREE.Vector3) => void;
  dispose: () => void;
}

interface Vec2 {
  x: number;
  z: number;
}

interface MakeHumanBoneCtrl {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  ax: THREE.Vector3;
  ay: THREE.Vector3;
  az: THREE.Vector3;
}

interface MakeHumanRig {
  holder: THREE.Group;
  pelvis: MakeHumanBoneCtrl;
  spine1: MakeHumanBoneCtrl;
  spine2: MakeHumanBoneCtrl;
  neck: MakeHumanBoneCtrl;
  head: MakeHumanBoneCtrl;
  thighL: MakeHumanBoneCtrl;
  calfL: MakeHumanBoneCtrl;
  footL: MakeHumanBoneCtrl;
  thighR: MakeHumanBoneCtrl;
  calfR: MakeHumanBoneCtrl;
  footR: MakeHumanBoneCtrl;
  upperarmL: MakeHumanBoneCtrl;
  lowerarmL: MakeHumanBoneCtrl;
  handL: MakeHumanBoneCtrl | null;
  upperarmR: MakeHumanBoneCtrl;
  lowerarmR: MakeHumanBoneCtrl;
  handR: MakeHumanBoneCtrl | null;
  pelvisRestPos: THREE.Vector3;
  pelvisUpLocal: THREE.Vector3;
  skeletons: THREE.Skeleton[];
}

interface SurferSpec {
  model: 'male' | 'female';
  suitColor: number;
  pantsColor: number;
  skinTint: number;
  shoeColor: number;
  boardColor: number;
  boardStripeColor: number;
  finColor: number;
  boardSide: -1 | 1;
  hasBeanie: boolean;
  beanieColor: number;
  speed: number;
  phaseOffset: number;
  targetHeight: number;
  waypoints: Vec2[];
}

interface SurferInstance {
  root: THREE.Group;
  rig: MakeHumanRig | null;
  boardGroup: THREE.Group;
  spec: SurferSpec;
  waypoints: Vec2[];
  segLengths: number[];
  totalLength: number;
  distance: number;
  speed: number;
  phaseOffset: number;
  yaw: number;
}

interface PhotographerSpec {
  model: 'male' | 'female';
  jacketColor: number;
  pantsColor: number;
  skinTint: number;
  shoeColor: number;
  hatColor: number;
  packColor: number;
  offsetX: number;
  offsetZ: number;
  baseYaw: number;
  panAmp: number;
  panSpeed: number;
  panPhase: number;
  flashIntervalBase: number;
  firstFlashDelay: number;
  targetHeight: number;
}

interface PhotographerInstance {
  root: THREE.Group;
  rig: MakeHumanRig | null;
  headRig: THREE.Group;
  spec: PhotographerSpec;
  baseYaw: number;
  panAmp: number;
  panSpeed: number;
  panPhase: number;
  x: number;
  z: number;
  flashSprite: THREE.Sprite;
  flashMaterial: THREE.SpriteMaterial;
  flashLight: THREE.PointLight;
  flashTimer: number;
  flashLife: number;
  flashDuration: number;
  flashIntervalBase: number;
}

interface CarInstance {
  root: THREE.Group;
  bodyTilt: THREE.Group;
  wheels: THREE.Object3D[];
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  angle: number;
  speed: number;
  approxCircumference: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  yaw: number;
  lastPitch: number;
  lastRoll: number;
  currentY: number;
}

// MakeHuman (`models/skater.glb` / `models/skater_female.glb`) bind-pose metrics
const MH_BASE_SOLE_Y = 0.162;
const MH_BASE_HEIGHT_M = 1.8009;

// Upright standing neutral bone offsets (matching PacificTacoChefQuest / DogtownNeighborEvent)
const LEG_REST_THIGH_RX = 0.06;
const LEG_REST_THIGH_RZ = 0.10;
const LEG_REST_CALF_RX = -0.08;
const LEG_REST_CALF_RZ = 0.04;
const LEG_REST_FOOT_RX = 0.02;
const LEG_REST_FOOT_RZ = 0.14;

const ARM_REST_UPPER_RX = 0.04;
const ARM_REST_UPPER_RZ = 0.64;
const ARM_REST_LOWER_RX = 0.34;
const ARM_REST_LOWER_RY = 0.44;
const ARM_REST_LOWER_RZ = 0.20;

const DEFAULT_PLAZA_CENTER: Vec2 = { x: 0.0, z: 35.5 };
const DEFAULT_SHUTTLE_PAD: Vec2 = { x: -7.2, z: 31.0 };
const DEFAULT_GATE_CORRIDOR_HALF = 3.2;
const SHUTTLE_PAD_EXCLUSION_RADIUS = 2.6;

const CAR_HALF_WIDTH = 1.02;
const CAR_HALF_LENGTH = 2.08;
const SKATER_COLLISION_MARGIN = 0.45;
const CAR_WHEEL_RADIUS = 0.34;
const CAR_WHEELBASE_HALF = 1.24;
const CAR_TRACK_HALF = 0.78;
const CAR_DEFAULT_SPEED = 3.05; // m/s (slow coastal cruise)
const CAR_LOOP_RADIUS_X = 5.9;
const CAR_LOOP_RADIUS_Z = 5.4;
const CAR_LOOP_Z_OFFSET = 0.0; // centered on outer Fort Plaza roundabout (0.0, 35.5)

const SKATEBOARD_NODE_NAMES = new Set([
  'BoardGroup',
  'DeckMesh',
  'FrontTruckPivot',
  'RearTruckPivot',
  'FrontAxle',
  'RearAxle',
  'FrontBushing',
  'FrontSurfAdapterArm',
  'RearBushing',
  'Skateboard',
]);

// Reusable scratch math objects (zero per-frame GC churn)
const _tmpQuatA = new THREE.Quaternion();
const _tmpQuatB = new THREE.Quaternion();
const _tmpQuatC = new THREE.Quaternion();
const _tmpQuatD = new THREE.Quaternion();
const _tmpVec = new THREE.Vector3();

function applyBoneRot(ctrl: MakeHumanBoneCtrl, rx: number, ry: number, rz: number): void {
  _tmpQuatA.copy(ctrl.restQuat);
  if (Math.abs(ry) > 1e-4) {
    _tmpQuatB.setFromAxisAngle(ctrl.ay, ry);
    _tmpQuatA.multiply(_tmpQuatB);
  }
  if (Math.abs(rx) > 1e-4) {
    _tmpQuatC.setFromAxisAngle(ctrl.ax, rx);
    _tmpQuatA.multiply(_tmpQuatC);
  }
  if (Math.abs(rz) > 1e-4) {
    _tmpQuatD.setFromAxisAngle(ctrl.az, rz);
    _tmpQuatA.multiply(_tmpQuatD);
  }
  ctrl.bone.quaternion.copy(_tmpQuatA);
}

function createFlashTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.14, 'rgba(240, 248, 255, 0.92)');
  grad.addColorStop(0.35, 'rgba(205, 232, 255, 0.35)');
  grad.addColorStop(1.0, 'rgba(180, 220, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle crisp 4-point lens flare cross
  ctx.save();
  ctx.translate(half, half);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.beginPath();
  ctx.ellipse(0, 0, half * 0.92, 2.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, 0, 2.2, half * 0.92, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createGlowTexture(innerRgba: string, midRgba: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, innerRgba);
  grad.addColorStop(0.4, midRgba);
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function clampOutsideCorridorAndPad(
  pt: Vec2,
  center: Vec2,
  gateHalf: number,
  shuttlePad?: Vec2,
): Vec2 {
  let x = pt.x;
  let z = pt.z;

  const minAbsX = gateHalf + 0.9;
  const localX = x - center.x;
  if (Math.abs(localX) < minAbsX) {
    x = center.x + (localX >= 0 ? minAbsX : -minAbsX);
  }

  if (shuttlePad) {
    const dx = x - shuttlePad.x;
    const dz = z - shuttlePad.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < SHUTTLE_PAD_EXCLUSION_RADIUS * SHUTTLE_PAD_EXCLUSION_RADIUS) {
      const dist = Math.max(0.001, Math.sqrt(distSq));
      x = shuttlePad.x + (dx / dist) * SHUTTLE_PAD_EXCLUSION_RADIUS;
      z = shuttlePad.z + (dz / dist) * SHUTTLE_PAD_EXCLUSION_RADIUS;
    }
  }

  return { x, z };
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function buildResourceTracker() {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const skeletons: THREE.Skeleton[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };
  const trackSkeleton = (s: THREE.Skeleton): void => {
    skeletons.push(s);
  };

  const disposeAll = () => {
    for (const s of skeletons) s.dispose();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    skeletons.length = 0;
    geometries.length = 0;
    materials.length = 0;
    textures.length = 0;
  };

  return { trackGeo, trackMat, trackTex, trackSkeleton, disposeAll };
}

function applyCoastalOutfitShader(
  mat: THREE.MeshStandardMaterial,
  topColorHex: number,
  pantsColorHex: number,
  cacheTag: string,
): void {
  const topCol = new THREE.Color(topColorHex);
  const pantsCol = new THREE.Color(pantsColorHex);

  mat.customProgramCacheKey = () => `FarolCoastalOutfit_${cacheTag}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTopColor = { value: topCol };
    shader.uniforms.uPantsColor = { value: pantsCol };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vFarolRestPos;\n`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvFarolRestPos = position;\n`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFarolRestPos;
uniform vec3 uTopColor;
uniform vec3 uPantsColor;
`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float fabricLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
// Gently suppress source chest emblem while keeping natural cloth fold shading
float chestDist = length(vec2(vFarolRestPos.z, vFarolRestPos.y - 1.38));
float inEmblem = step(vFarolRestPos.x, -0.04) * (1.0 - smoothstep(0.09, 0.15, chestDist));
float cleanLuma = mix(min(fabricLuma, 0.24), 0.165, inEmblem);
float foldShade = clamp(0.84 + (cleanLuma - 0.15) * 1.15, 0.68, 1.14);
float isTop = smoothstep(0.92, 1.01, vFarolRestPos.y);
diffuseColor.rgb = mix(uPantsColor, uTopColor, isTop) * foldShade;
`,
      );
  };
  mat.needsUpdate = true;
}

function isBodyOrDetailMat(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('body') ||
    n.includes('skin') ||
    n.includes('eye') ||
    n.includes('brow') ||
    n.includes('lash') ||
    n.includes('teeth') ||
    n.includes('tongue') ||
    n.includes('hair')
  );
}

function isShoeMat(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes('shoe') || n.includes('sole') || n.includes('foxing') || n.includes('boot');
}

function instantiateMakeHumanRig(
  baseScene: THREE.Object3D,
  name: string,
  targetHeightM: number,
  outfit: {
    topColor: number;
    pantsColor: number;
    skinTint: number;
    shoeColor: number;
    cacheTag: string;
  },
  tracker: ReturnType<typeof buildResourceTracker>,
): MakeHumanRig | null {
  const modelRoot = SkeletonUtils.clone(baseScene);
  const heightScale = targetHeightM / MH_BASE_HEIGHT_M;

  const holder = new THREE.Group();
  holder.name = name;

  // Bind-pose MakeHuman faces -X with soles at y = 0.162; rotate +PI/2 so character faces +Z
  modelRoot.rotation.set(0, Math.PI / 2, 0);
  modelRoot.scale.setScalar(heightScale);
  modelRoot.position.set(0, -MH_BASE_SOLE_Y * heightScale, 0);
  holder.add(modelRoot);

  const bonesByName: Record<string, THREE.Bone> = {};
  const skeletons: THREE.Skeleton[] = [];

  modelRoot.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      if (SKATEBOARD_NODE_NAMES.has(mesh.name)) {
        mesh.visible = false;
        return;
      }

      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        const skinned = mesh as THREE.SkinnedMesh;
        skinned.frustumCulled = false;
        if (skinned.skeleton) {
          skeletons.push(skinned.skeleton);
          tracker.trackSkeleton(skinned.skeleton);
        }
      }

      mesh.castShadow = true;
      mesh.receiveShadow = false;

      if (!mesh.material) return;
      const isArray = Array.isArray(mesh.material);
      const srcMats: THREE.Material[] = isArray
        ? (mesh.material as THREE.Material[])
        : [mesh.material as THREE.Material];
      const clonedMats = srcMats.map((m) => tracker.trackMat(m.clone()));
      mesh.material = isArray ? clonedMats : clonedMats[0];

      for (const rawMat of clonedMats) {
        const mat = rawMat as THREE.MeshStandardMaterial;
        if (!mat || !mat.isMeshStandardMaterial) continue;
        const mName = mat.name || '';
        const lowerName = mName.toLowerCase();

        if (mName === 'Human.body' || lowerName.includes('skin')) {
          mat.color.setHex(outfit.skinTint);
          mat.roughness = 0.68;
          mat.metalness = 0.02;
          mat.needsUpdate = true;
        } else if (isShoeMat(mName)) {
          mat.color.setHex(outfit.shoeColor);
          mat.roughness = 0.78;
          mat.metalness = 0.04;
          mat.needsUpdate = true;
        } else if (!isBodyOrDetailMat(mName)) {
          // Clothing mesh (works for both male_casualsuit02 and female outfit materials)
          mat.roughness = 0.78;
          mat.metalness = 0.04;
          if (mName === 'Human.male_casualsuit02' || lowerName.includes('suit') || lowerName.includes('outfit')) {
            applyCoastalOutfitShader(mat, outfit.topColor, outfit.pantsColor, outfit.cacheTag);
          } else if (lowerName.includes('pant') || lowerName.includes('jean') || lowerName.includes('short') || lowerName.includes('trouser')) {
            mat.color.setHex(outfit.pantsColor);
            mat.needsUpdate = true;
          } else {
            mat.color.setHex(outfit.topColor);
            mat.needsUpdate = true;
          }
        }
      }
    } else if ((child as THREE.Bone).isBone) {
      const bone = child as THREE.Bone;
      bonesByName[bone.name] = bone;
    }
  });

  holder.updateMatrixWorld(true);

  const makeCtrl = (boneName: string): MakeHumanBoneCtrl | null => {
    const bone = bonesByName[boneName];
    if (!bone) return null;
    bone.getWorldQuaternion(_tmpQuatA);
    _tmpQuatB.copy(_tmpQuatA).invert();
    return {
      bone,
      restQuat: bone.quaternion.clone(),
      ax: new THREE.Vector3(1, 0, 0).applyQuaternion(_tmpQuatB).normalize(),
      ay: new THREE.Vector3(0, 1, 0).applyQuaternion(_tmpQuatB).normalize(),
      az: new THREE.Vector3(0, 0, 1).applyQuaternion(_tmpQuatB).normalize(),
    };
  };

  const pelvis = makeCtrl('pelvis');
  const spine1 = makeCtrl('spine_01');
  const spine2 = makeCtrl('spine_02');
  const neck = makeCtrl('neck_01');
  const head = makeCtrl('head');
  const thighL = makeCtrl('thigh_l');
  const calfL = makeCtrl('calf_l');
  const footL = makeCtrl('foot_l');
  const thighR = makeCtrl('thigh_r');
  const calfR = makeCtrl('calf_r');
  const footR = makeCtrl('foot_r');
  const upperarmL = makeCtrl('upperarm_l');
  const lowerarmL = makeCtrl('lowerarm_l');
  const handL = makeCtrl('hand_l');
  const upperarmR = makeCtrl('upperarm_r');
  const lowerarmR = makeCtrl('lowerarm_r');
  const handR = makeCtrl('hand_r');

  if (
    !pelvis ||
    !spine1 ||
    !spine2 ||
    !neck ||
    !head ||
    !thighL ||
    !calfL ||
    !footL ||
    !thighR ||
    !calfR ||
    !footR ||
    !upperarmL ||
    !lowerarmL ||
    !upperarmR ||
    !lowerarmR
  ) {
    console.warn(`[FarolPlazaLife] Missing MakeHuman skeleton bones on ${name}`);
    return null;
  }

  const pelvisUpLocal = new THREE.Vector3(0, 1, 0);
  if (pelvis.bone.parent) {
    pelvis.bone.parent.getWorldQuaternion(_tmpQuatA);
    _tmpQuatA.invert();
    pelvisUpLocal.applyQuaternion(_tmpQuatA).normalize();
  }

  return {
    holder,
    pelvis,
    spine1,
    spine2,
    neck,
    head,
    thighL,
    calfL,
    footL,
    thighR,
    calfR,
    footR,
    upperarmL,
    lowerarmL,
    handL,
    upperarmR,
    lowerarmR,
    handR,
    pelvisRestPos: pelvis.bone.position.clone(),
    pelvisUpLocal,
    skeletons,
  };
}

function attachBeanieToHead(
  headBone: THREE.Bone,
  colorHex: number,
  tracker: ReturnType<typeof buildResourceTracker>,
): void {
  const mat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.88, metalness: 0.02 }),
  );
  // Positioned in MakeHuman head bone local space (bind-pose scale accounted for automatically)
  const cap = new THREE.Mesh(tracker.trackGeo(new THREE.SphereGeometry(0.115, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56)), mat);
  cap.position.set(0, 0.095, -0.005);
  cap.scale.set(0.95, 1.08, 1.05);
  cap.castShadow = true;
  headBone.add(cap);

  const cuff = new THREE.Mesh(tracker.trackGeo(new THREE.TorusGeometry(0.106, 0.024, 8, 16)), mat);
  cuff.rotation.x = Math.PI * 0.5;
  cuff.position.set(0, 0.095, -0.005);
  cuff.scale.set(0.96, 1.04, 1.0);
  headBone.add(cuff);
}

function attachCapToHead(
  headBone: THREE.Bone,
  colorHex: number,
  tracker: ReturnType<typeof buildResourceTracker>,
): void {
  const mat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.84, metalness: 0.03 }),
  );
  const crown = new THREE.Mesh(tracker.trackGeo(new THREE.SphereGeometry(0.112, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52)), mat);
  crown.position.set(0, 0.092, -0.005);
  crown.scale.set(0.96, 0.92, 1.06);
  crown.castShadow = true;
  headBone.add(crown);

  // Brim pointing toward MakeHuman forward (-X in head bind-pose space)
  const brim = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.11, 0.015, 0.14)), mat);
  brim.position.set(-0.105, 0.085, 0.0);
  brim.rotation.z = 0.08;
  brim.castShadow = true;
  headBone.add(brim);
}

function attachBackpackToSpine(
  spineBone: THREE.Bone,
  colorHex: number,
  tracker: ReturnType<typeof buildResourceTracker>,
): void {
  const packMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.88, metalness: 0.04 }),
  );
  const strapMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.8, metalness: 0.1 }),
  );
  const pack = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.19, 0.36, 0.28)), packMat);
  // +X is the MakeHuman back in bind-pose space
  pack.position.set(0.19, 0.06, 0);
  pack.castShadow = true;
  spineBone.add(pack);

  const pocket = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.06, 0.18, 0.22)), strapMat);
  pocket.position.set(0.29, 0.0, 0);
  spineBone.add(pocket);
}

function createSurfboardMesh(
  length: number,
  width: number,
  boardColor: number,
  stripeColor: number,
  finColor: number,
  tracker: ReturnType<typeof buildResourceTracker>,
): THREE.Group {
  const boardGroup = new THREE.Group();

  const shape = new THREE.Shape();
  const halfL = length * 0.5;
  const halfW = width * 0.5;
  shape.moveTo(0, halfL);
  shape.bezierCurveTo(halfW * 0.92, halfL * 0.72, halfW * 1.05, halfL * 0.12, halfW * 0.86, -halfL * 0.55);
  shape.bezierCurveTo(halfW * 0.72, -halfL * 0.88, halfW * 0.35, -halfL, 0, -halfL);
  shape.bezierCurveTo(-halfW * 0.35, -halfL, -halfW * 0.72, -halfL * 0.88, -halfW * 0.86, -halfL * 0.55);
  shape.bezierCurveTo(-halfW * 1.05, halfL * 0.12, -halfW * 0.92, halfL * 0.72, 0, halfL);

  const deckGeo = tracker.trackGeo(
    new THREE.ExtrudeGeometry(shape, {
      depth: 0.048,
      bevelEnabled: true,
      bevelThickness: 0.014,
      bevelSize: 0.014,
      bevelSegments: 2,
      curveSegments: 10,
    }),
  );
  deckGeo.center();

  const boardMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: boardColor,
      roughness: 0.24,
      metalness: 0.06,
    }),
  );
  const deckMesh = new THREE.Mesh(deckGeo, boardMat);
  deckMesh.castShadow = true;
  deckMesh.receiveShadow = true;
  boardGroup.add(deckMesh);

  const stripeGeo = tracker.trackGeo(new THREE.BoxGeometry(width * 0.14, length * 0.88, 0.082));
  const stripeMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: stripeColor,
      roughness: 0.55,
      metalness: 0.02,
    }),
  );
  boardGroup.add(new THREE.Mesh(stripeGeo, stripeMat));

  const finGeo = tracker.trackGeo(new THREE.BoxGeometry(0.018, 0.13, 0.12));
  const finMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: finColor,
      roughness: 0.35,
      metalness: 0.1,
    }),
  );

  const centerFin = new THREE.Mesh(finGeo, finMat);
  centerFin.position.set(0, -halfL * 0.78, 0.075);
  centerFin.rotation.x = 0.22;
  boardGroup.add(centerFin);

  const leftFin = new THREE.Mesh(finGeo, finMat);
  leftFin.scale.set(0.85, 0.85, 0.85);
  leftFin.position.set(-halfW * 0.45, -halfL * 0.64, 0.068);
  leftFin.rotation.set(0.18, 0.0, 0.18);
  boardGroup.add(leftFin);

  const rightFin = new THREE.Mesh(finGeo, finMat);
  rightFin.scale.set(0.85, 0.85, 0.85);
  rightFin.position.set(halfW * 0.45, -halfL * 0.64, 0.068);
  rightFin.rotation.set(0.18, 0.0, -0.18);
  boardGroup.add(rightFin);

  return boardGroup;
}

function createPhotographerRigProp(
  spec: PhotographerSpec,
  center: Vec2,
  flashTexture: THREE.Texture,
  tracker: ReturnType<typeof buildResourceTracker>,
): PhotographerInstance {
  const root = new THREE.Group();
  const x = center.x + spec.offsetX;
  const z = center.z + spec.offsetZ;
  root.position.set(x, 0, z);
  root.rotation.y = spec.baseYaw;

  const aluMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xbac3cd, roughness: 0.34, metalness: 0.78 }),
  );
  const darkMetalMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1b2028, roughness: 0.42, metalness: 0.6 }),
  );
  const teleWhiteMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.28, metalness: 0.22 }),
  );
  const redRingMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd92525, roughness: 0.35, metalness: 0.2 }),
  );

  // 3-legged aluminum tripod slightly in front of MakeHuman photographer
  const tripodZ = 0.62;
  const tripodTopY = 1.44;
  const legTripodGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.018, 0.014, 1.54, 6));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI * 0.15;
    const footX = Math.sin(a) * 0.48;
    const footZ = tripodZ + Math.cos(a) * 0.48;
    const leg = new THREE.Mesh(legTripodGeo, aluMat);
    leg.position.set(footX * 0.5, tripodTopY * 0.5, (tripodZ + footZ) * 0.5);
    const dir = new THREE.Vector3(footX, -tripodTopY, footZ - tripodZ).normalize();
    leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
    leg.castShadow = true;
    root.add(leg);
  }

  // Central tripod column + panning camera head
  const colMesh = new THREE.Mesh(tracker.trackGeo(new THREE.CylinderGeometry(0.032, 0.038, 0.22, 8)), darkMetalMat);
  colMesh.position.set(0, tripodTopY, tripodZ);
  root.add(colMesh);

  const headRig = new THREE.Group();
  headRig.position.set(0, tripodTopY + 0.12, tripodZ);
  root.add(headRig);

  // DSLR Body
  const bodyMesh = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.18, 0.14, 0.14)), darkMetalMat);
  bodyMesh.position.set(0, 0.06, -0.04);
  bodyMesh.castShadow = true;
  headRig.add(bodyMesh);

  // Big white/black super-telephoto lens
  const lensGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.088, 0.066, 0.52, 14));
  lensGeo.rotateX(Math.PI * 0.5);
  const lensBarrel = new THREE.Mesh(lensGeo, teleWhiteMat);
  lensBarrel.position.set(0, 0.06, 0.28);
  lensBarrel.castShadow = true;
  headRig.add(lensBarrel);

  // Classic red pro ring
  const ringGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.091, 0.091, 0.025, 14));
  ringGeo.rotateX(Math.PI * 0.5);
  const redRing = new THREE.Mesh(ringGeo, redRingMat);
  redRing.position.set(0, 0.06, 0.45);
  headRig.add(redRing);

  // Black lens hood
  const hoodGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.096, 0.09, 0.14, 14));
  hoodGeo.rotateX(Math.PI * 0.5);
  const hood = new THREE.Mesh(hoodGeo, darkMetalMat);
  hood.position.set(0, 0.06, 0.58);
  headRig.add(hood);

  // Crisp flash pulse sprite + faint local point light
  const flashMaterial = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: flashTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const flashSprite = new THREE.Sprite(flashMaterial);
  flashSprite.position.set(0, 0.16, 0.48);
  flashSprite.scale.set(1.9, 1.9, 1.0);
  flashSprite.visible = false;
  headRig.add(flashSprite);

  const flashLight = new THREE.PointLight(0xeef6ff, 0, 12, 2);
  flashLight.position.set(0, 0.2, 0.62);
  headRig.add(flashLight);

  return {
    root,
    rig: null,
    headRig,
    spec,
    baseYaw: spec.baseYaw,
    panAmp: spec.panAmp,
    panSpeed: spec.panSpeed,
    panPhase: spec.panPhase,
    x,
    z,
    flashSprite,
    flashMaterial,
    flashLight,
    flashTimer: spec.firstFlashDelay,
    flashLife: 0,
    flashDuration: 0.16,
    flashIntervalBase: spec.flashIntervalBase,
  };
}

function createCirclingVintageCar(
  center: Vec2,
  tracker: ReturnType<typeof buildResourceTracker>,
  headlightGlowTex: THREE.Texture,
): CarInstance {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  const bodyMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b8f9c, // retro faded coastal teal
      roughness: 0.32,
      metalness: 0.28,
    }),
  );
  const roofMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf4ecd9, // warm vintage cream
      roughness: 0.36,
      metalness: 0.12,
    }),
  );
  const chromeMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd9e1e8,
      roughness: 0.18,
      metalness: 0.88,
    }),
  );
  const windowMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x16222c,
      roughness: 0.12,
      metalness: 0.72,
    }),
  );
  const tireMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e2024,
      roughness: 0.88,
      metalness: 0.05,
    }),
  );
  const headlightMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff5d6,
      emissive: 0xffd98a,
      emissiveIntensity: 1.6,
      roughness: 0.2,
    }),
  );
  const taillightMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd42222,
      emissive: 0xff2818,
      emissiveIntensity: 1.4,
      roughness: 0.25,
    }),
  );
  const trimMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x262a2e, roughness: 0.75, metalness: 0.15 }),
  );

  // Lower chassis / body shell (oriented facing +Z)
  const lowerBody = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(1.74, 0.62, 3.76)), bodyMat);
  lowerBody.position.set(0, 0.66, 0);
  lowerBody.castShadow = true;
  lowerBody.receiveShadow = true;
  bodyTilt.add(lowerBody);

  // Rounded retro nose
  const noseRound = new THREE.Mesh(tracker.trackGeo(new THREE.CylinderGeometry(0.28, 0.3, 1.72, 12)), bodyMat);
  noseRound.rotation.z = Math.PI * 0.5;
  noseRound.position.set(0, 0.68, 1.82);
  noseRound.castShadow = true;
  bodyTilt.add(noseRound);

  // Cabin greenhouse
  const cabinBase = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(1.52, 0.56, 2.28)), windowMat);
  cabinBase.position.set(0, 1.24, -0.18);
  cabinBase.castShadow = true;
  bodyTilt.add(cabinBase);

  const roofCap = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(1.58, 0.11, 2.34)), roofMat);
  roofCap.position.set(0, 1.54, -0.18);
  roofCap.castShadow = true;
  roofCap.receiveShadow = true;
  bodyTilt.add(roofCap);

  const pillarGeo = tracker.trackGeo(new THREE.BoxGeometry(0.08, 0.56, 0.1));
  for (const sx of [-0.74, 0.74]) {
    for (const sz of [0.88, -0.18, -1.24]) {
      const pillar = new THREE.Mesh(pillarGeo, roofMat);
      pillar.position.set(sx, 1.24, sz);
      bodyTilt.add(pillar);
    }
  }

  // Chrome front & rear bumpers
  const bumperGeo = tracker.trackGeo(new THREE.BoxGeometry(1.82, 0.15, 0.18));
  const frontBumper = new THREE.Mesh(bumperGeo, chromeMat);
  frontBumper.position.set(0, 0.42, 1.98);
  frontBumper.castShadow = true;
  bodyTilt.add(frontBumper);

  const rearBumper = new THREE.Mesh(bumperGeo, chromeMat);
  rearBumper.position.set(0, 0.42, -1.94);
  rearBumper.castShadow = true;
  bodyTilt.add(rearBumper);

  // Chrome grille + license plates
  const grille = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.92, 0.18, 0.08)), chromeMat);
  grille.position.set(0, 0.62, 1.97);
  bodyTilt.add(grille);

  const plateMat = tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xf4f4ee, roughness: 0.5 }));
  const plateGeo = tracker.trackGeo(new THREE.BoxGeometry(0.46, 0.12, 0.04));
  const frontPlate = new THREE.Mesh(plateGeo, plateMat);
  frontPlate.position.set(0, 0.42, 2.08);
  const rearPlate = new THREE.Mesh(plateGeo, plateMat);
  rearPlate.position.set(0, 0.42, -2.04);
  bodyTilt.add(frontPlate, rearPlate);

  // Round headlights + soft warm glow sprites + forward beam cones
  const lightRimGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.145, 0.145, 0.08, 14));
  lightRimGeo.rotateX(Math.PI * 0.5);
  const lightLensGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.12, 0.12, 0.09, 14));
  lightLensGeo.rotateX(Math.PI * 0.5);

  const glowMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: headlightGlowTex,
      color: 0xffe6a8,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );

  for (const sx of [-0.62, 0.62]) {
    const rim = new THREE.Mesh(lightRimGeo, chromeMat);
    rim.position.set(sx, 0.72, 1.98);
    const lens = new THREE.Mesh(lightLensGeo, headlightMat);
    lens.position.set(sx, 0.72, 2.0);
    bodyTilt.add(rim, lens);

    const glow = new THREE.Sprite(glowMat);
    glow.position.set(sx, 0.72, 2.18);
    glow.scale.set(1.05, 1.05, 1.0);
    bodyTilt.add(glow);

    const beamGeo = tracker.trackGeo(new THREE.ConeGeometry(0.85, 3.6, 12, 1, true));
    beamGeo.rotateX(-Math.PI * 0.5);
    const beamMat = tracker.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffe9b0,
        transparent: true,
        opacity: 0.018,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(sx, 0.66, 3.8);
    bodyTilt.add(beam);
  }

  // Glowing red taillights
  const tailGeo = tracker.trackGeo(new THREE.BoxGeometry(0.24, 0.16, 0.08));
  for (const sx of [-0.64, 0.64]) {
    const tail = new THREE.Mesh(tailGeo, taillightMat);
    tail.position.set(sx, 0.72, -1.89);
    bodyTilt.add(tail);
  }

  // Retro roof rack + strapped colorful surfboard
  const rackBarGeo = tracker.trackGeo(new THREE.BoxGeometry(1.38, 0.05, 0.07));
  const rackBarF = new THREE.Mesh(rackBarGeo, trimMat);
  rackBarF.position.set(0, 1.64, 0.42);
  const rackBarR = new THREE.Mesh(rackBarGeo, trimMat);
  rackBarR.position.set(0, 1.64, -0.78);
  bodyTilt.add(rackBarF, rackBarR);

  const roofBoard = createSurfboardMesh(2.85, 0.58, 0xffd046, 0xff5a3c, 0x1e2c38, tracker);
  roofBoard.position.set(0, 1.72, -0.1);
  roofBoard.rotation.set(Math.PI * 0.5, 0, 0);
  bodyTilt.add(roofBoard);

  // Side mirrors
  const mirrorGeo = tracker.trackGeo(new THREE.BoxGeometry(0.16, 0.1, 0.1));
  const mirrorL = new THREE.Mesh(mirrorGeo, chromeMat);
  mirrorL.position.set(-0.92, 1.04, 0.68);
  const mirrorR = new THREE.Mesh(mirrorGeo, chromeMat);
  mirrorR.position.set(0.92, 1.04, 0.68);
  bodyTilt.add(mirrorL, mirrorR);

  // 4 spinning wheels with chrome hubcaps
  const wheels: THREE.Object3D[] = [];
  const tireGeo = tracker.trackGeo(new THREE.CylinderGeometry(CAR_WHEEL_RADIUS, CAR_WHEEL_RADIUS, 0.24, 16));
  tireGeo.rotateZ(Math.PI * 0.5);
  const hubGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.18, 0.18, 0.26, 12));
  hubGeo.rotateZ(Math.PI * 0.5);
  const hubSpokeGeo = tracker.trackGeo(new THREE.BoxGeometry(0.28, 0.04, 0.22));

  for (const sx of [-CAR_TRACK_HALF, CAR_TRACK_HALF]) {
    for (const sz of [CAR_WHEELBASE_HALF, -CAR_WHEELBASE_HALF]) {
      const wheelPivot = new THREE.Group();
      wheelPivot.position.set(sx, CAR_WHEEL_RADIUS, sz);
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      const hub = new THREE.Mesh(hubGeo, chromeMat);
      const spoke = new THREE.Mesh(hubSpokeGeo, bodyMat);
      wheelPivot.add(tire, hub, spoke);
      bodyTilt.add(wheelPivot);
      wheels.push(wheelPivot);
    }
  }

  const a = CAR_LOOP_RADIUS_X;
  const b = CAR_LOOP_RADIUS_Z;
  const approxCircumference = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));

  return {
    root,
    bodyTilt,
    wheels,
    centerX: center.x,
    centerZ: center.z + CAR_LOOP_Z_OFFSET,
    radiusX: a,
    radiusZ: b,
    angle: 0.55,
    speed: CAR_DEFAULT_SPEED,
    approxCircumference,
    worldX: center.x + Math.cos(0.55) * a,
    worldY: 0,
    worldZ: center.z + CAR_LOOP_Z_OFFSET + Math.sin(0.55) * b,
    yaw: 0,
    lastPitch: 0,
    lastRoll: 0,
    currentY: 0,
  };
}

function poseWalkingSurfer(rig: MakeHumanRig, elapsed: number, speed: number, phaseOffset: number, boardSide: -1 | 1): void {
  const phase = elapsed * 5.2 * (speed / 1.3) + phaseOffset * Math.PI * 2;
  const swing = Math.sin(phase);
  const bob = Math.abs(Math.sin(phase)) * 0.032;

  // Pelvis gentle walk bob & subtle counter-sway
  rig.pelvis.bone.position.copy(rig.pelvisRestPos).addScaledVector(rig.pelvisUpLocal, bob);
  applyBoneRot(rig.pelvis, 0.02, -swing * 0.08, Math.sin(phase) * 0.025);
  applyBoneRot(rig.spine1, 0.02, swing * 0.06, -Math.sin(phase) * 0.015);
  applyBoneRot(rig.spine2, 0.01, swing * 0.05, 0);
  applyBoneRot(rig.neck, -0.02, -swing * 0.03, 0);
  applyBoneRot(rig.head, 0.01, Math.sin(elapsed * 0.7 + phaseOffset * 6) * 0.08, 0);

  // Legs natural stride swing (MakeHuman bind-pose RZ signs match PacificTacoChefQuest)
  const kneeL = Math.max(0, -swing) * 0.36 + 0.06;
  const kneeR = Math.max(0, swing) * 0.36 + 0.06;
  applyBoneRot(rig.thighL, LEG_REST_THIGH_RX + swing * 0.34, 0, -LEG_REST_THIGH_RZ);
  applyBoneRot(rig.calfL, LEG_REST_CALF_RX - kneeL, 0, -LEG_REST_CALF_RZ);
  applyBoneRot(rig.footL, LEG_REST_FOOT_RX + swing * 0.14, 0, LEG_REST_FOOT_RZ);

  applyBoneRot(rig.thighR, LEG_REST_THIGH_RX - swing * 0.34, 0, LEG_REST_THIGH_RZ);
  applyBoneRot(rig.calfR, LEG_REST_CALF_RX - kneeR, 0, LEG_REST_CALF_RZ);
  applyBoneRot(rig.footR, LEG_REST_FOOT_RX - swing * 0.14, 0, -LEG_REST_FOOT_RZ);

  // Free arm hangs naturally downward at side & swings opposite to legs;
  // Board arm lowers down & bends at elbow to hug surfboard cleanly against hip
  // (In MakeHuman local space: negative RZ lowers LEFT arm, positive RZ lowers RIGHT arm)
  const freeIsLeft = boardSide < 0;
  if (freeIsLeft) {
    applyBoneRot(rig.upperarmL, -0.06 - swing * 0.28, 0, -0.78);
    applyBoneRot(rig.lowerarmL, -0.22 - Math.max(0, -swing) * 0.16, 0.08, -0.08);
    applyBoneRot(rig.upperarmR, -0.18, 0.08, 0.62);
    applyBoneRot(rig.lowerarmR, -0.58 + Math.sin(phase * 2) * 0.03, -0.28, 0.18);
  } else {
    applyBoneRot(rig.upperarmR, -0.06 + swing * 0.28, 0, 0.78);
    applyBoneRot(rig.lowerarmR, -0.22 - Math.max(0, swing) * 0.16, -0.08, 0.08);
    applyBoneRot(rig.upperarmL, -0.18, -0.08, -0.62);
    applyBoneRot(rig.lowerarmL, -0.58 + Math.sin(phase * 2) * 0.03, 0.28, -0.18);
  }
}

function posePhotographer(rig: MakeHumanRig, panOffset: number, elapsed: number, panPhase: number): void {
  const breathe = Math.sin(elapsed * 1.45 + panPhase) * 0.012;
  rig.pelvis.bone.position.copy(rig.pelvisRestPos);
  applyBoneRot(rig.pelvis, 0, panOffset * 0.25, 0);
  applyBoneRot(rig.spine1, 0.08 + breathe, panOffset * 0.45, 0);
  applyBoneRot(rig.spine2, 0.06, panOffset * 0.35, 0);
  applyBoneRot(rig.neck, -0.04, panOffset * 0.15, 0);
  applyBoneRot(rig.head, -0.05 + breathe * 0.4, panOffset * 0.2, 0);

  // Sturdy planted stance (correct MakeHuman RZ signs)
  applyBoneRot(rig.thighL, LEG_REST_THIGH_RX + 0.04, 0.05, -(LEG_REST_THIGH_RZ + 0.04));
  applyBoneRot(rig.calfL, LEG_REST_CALF_RX - 0.04, 0, -LEG_REST_CALF_RZ);
  applyBoneRot(rig.footL, LEG_REST_FOOT_RX, 0, LEG_REST_FOOT_RZ);

  applyBoneRot(rig.thighR, LEG_REST_THIGH_RX - 0.04, -0.05, LEG_REST_THIGH_RZ + 0.04);
  applyBoneRot(rig.calfR, LEG_REST_CALF_RX - 0.02, 0, LEG_REST_CALF_RZ);
  applyBoneRot(rig.footR, LEG_REST_FOOT_RX, 0, -LEG_REST_FOOT_RZ);

  // Arms lowered & bent forward cleanly onto the tripod DSLR body & big telephoto lens
  applyBoneRot(rig.upperarmL, -0.58, 0.16, -0.46);
  applyBoneRot(rig.lowerarmL, -0.52, 0.22, -0.08);
  applyBoneRot(rig.upperarmR, -0.62, -0.16, 0.46);
  applyBoneRot(rig.lowerarmR, -0.56, -0.22, 0.08);
}

export function createFarolPlazaLife(options: FarolPlazaLifeOptions): FarolPlazaLifeHandle {
  const {
    scene,
    sampleGroundY,
    plazaCenter = DEFAULT_PLAZA_CENTER,
    shuttlePadPos = DEFAULT_SHUTTLE_PAD,
    gateCorridorXHalf = DEFAULT_GATE_CORRIDOR_HALF,
  } = options;

  const group = new THREE.Group();
  group.name = 'FarolPlazaLife';
  scene.add(group);

  const tracker = buildResourceTracker();
  const flashTexture = tracker.trackTex(createFlashTexture());
  const headlightGlowTex = tracker.trackTex(
    createGlowTexture('rgba(255, 245, 200, 0.95)', 'rgba(255, 220, 140, 0.35)'),
  );

  let disposed = false;

  // --- 1. Four Animated Walking Surfers (real MakeHuman rigs, strictly clear of Fort archway) ---
  // 2 on the outer Fort Plaza flanks (z ≈ 33..49.6) + 2 on the inner courtyard spectator decks beside the skate pool (z ≈ 59..72)
  const rawSurferSpecs: SurferSpec[] = [
    {
      model: 'male',
      suitColor: 0x1a7f8a, // ocean teal wetsuit/hoodie
      pantsColor: 0x1e2b38,
      skinTint: 0xe6b894,
      shoeColor: 0x1f2429,
      boardColor: 0xf4a236,
      boardStripeColor: 0xfff5e4,
      finColor: 0x1d2630,
      boardSide: 1,
      hasBeanie: false,
      beanieColor: 0x1e2b38,
      speed: 1.38,
      phaseOffset: 0.12,
      targetHeight: 1.78,
      waypoints: [
        // Outer West plaza approach flank (south of shuttle pad & outside |x| <= 3.2 corridor)
        { x: plazaCenter.x - 8.2, z: plazaCenter.z + 5.7 },
        { x: plazaCenter.x - 6.0, z: plazaCenter.z + 9.0 },
        { x: plazaCenter.x - 6.2, z: plazaCenter.z + 14.0 },
        { x: plazaCenter.x - 9.4, z: plazaCenter.z + 12.6 },
      ],
    },
    {
      model: 'female',
      suitColor: 0xd9563c, // sunset coral hoodie
      pantsColor: 0x1f2329,
      skinTint: 0xebc2a2,
      shoeColor: 0x24282e,
      boardColor: 0x2fb3c7,
      boardStripeColor: 0xf7f9fb,
      finColor: 0x192128,
      boardSide: -1,
      hasBeanie: true,
      beanieColor: 0x26323c,
      speed: 1.24,
      phaseOffset: 0.45,
      targetHeight: 1.68,
      waypoints: [
        // Outer East plaza perimeter & approach flank
        { x: plazaCenter.x + 7.6, z: plazaCenter.z - 2.5 },
        { x: plazaCenter.x + 9.2, z: plazaCenter.z + 3.8 },
        { x: plazaCenter.x + 6.4, z: plazaCenter.z + 11.2 },
        { x: plazaCenter.x + 9.0, z: plazaCenter.z + 10.2 },
      ],
    },
    {
      model: 'male',
      suitColor: 0x25303c, // charcoal storm surf suit
      pantsColor: 0x2c4b6e,
      skinTint: 0xc9926b,
      shoeColor: 0x1c1e22,
      boardColor: 0xf2f0e6,
      boardStripeColor: 0xd9483b,
      finColor: 0x252a30,
      boardSide: 1,
      hasBeanie: true,
      beanieColor: 0xc9422f,
      speed: 1.15,
      phaseOffset: 0.72,
      targetHeight: 1.81,
      waypoints: [
        // Inner Fort Courtyard East deck beside sunken skate pool (x ≈ +8.8..+10.2, z ≈ 59..72)
        { x: plazaCenter.x + 8.8, z: plazaCenter.z + 23.5 },
        { x: plazaCenter.x + 10.2, z: plazaCenter.z + 23.5 },
        { x: plazaCenter.x + 10.2, z: plazaCenter.z + 36.2 },
        { x: plazaCenter.x + 8.8, z: plazaCenter.z + 36.2 },
      ],
    },
    {
      model: 'female',
      suitColor: 0xd9a429, // mustard coastal anorak
      pantsColor: 0x1f252e,
      skinTint: 0xe2b28a,
      shoeColor: 0x2a241f,
      boardColor: 0x73c28a,
      boardStripeColor: 0x1f3629,
      finColor: 0x1c2126,
      boardSide: -1,
      hasBeanie: false,
      beanieColor: 0x1f252e,
      speed: 1.32,
      phaseOffset: 0.28,
      targetHeight: 1.66,
      waypoints: [
        // Inner Fort Courtyard West deck beside sunken skate pool (x ≈ -10.2..-8.8, z ≈ 59..72)
        { x: plazaCenter.x - 8.8, z: plazaCenter.z + 36.0 },
        { x: plazaCenter.x - 10.2, z: plazaCenter.z + 36.0 },
        { x: plazaCenter.x - 10.2, z: plazaCenter.z + 23.8 },
        { x: plazaCenter.x - 8.8, z: plazaCenter.z + 23.8 },
      ],
    },
  ];

  const surfers: SurferInstance[] = rawSurferSpecs.map((spec) => {
    const safeWaypoints = spec.waypoints.map((pt) =>
      clampOutsideCorridorAndPad(pt, plazaCenter, gateCorridorXHalf, shuttlePadPos),
    );
    const segLengths: number[] = [];
    let totalLength = 0;
    for (let i = 0; i < safeWaypoints.length; i++) {
      const a = safeWaypoints[i];
      const b = safeWaypoints[(i + 1) % safeWaypoints.length];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      segLengths.push(len);
      totalLength += len;
    }
    const root = new THREE.Group();
    const boardGroup = createSurfboardMesh(
      2.22,
      0.51,
      spec.boardColor,
      spec.boardStripeColor,
      spec.finColor,
      tracker,
    );
    // Tucked snugly under the surfer's lowered board arm
    const sideX = spec.boardSide === 1 ? -0.28 : 0.28;
    boardGroup.position.set(sideX, 0.94, 0.08);
    boardGroup.rotation.set(Math.PI * 0.5 - 0.08, Math.PI * 0.5 * (spec.boardSide === 1 ? -1 : 1), -0.06 * spec.boardSide);
    root.add(boardGroup);
    group.add(root);

    return {
      root,
      rig: null,
      boardGroup,
      spec,
      waypoints: safeWaypoints,
      segLengths,
      totalLength: Math.max(0.01, totalLength),
      distance: (spec.phaseOffset % 1) * Math.max(0.01, totalLength),
      speed: spec.speed,
      phaseOffset: spec.phaseOffset,
      yaw: 0,
    };
  });

  // --- 2. Three Animated Big-Wave Photographers (real MakeHuman rigs + tripods + telephoto lenses + flash) ---
  // 2 on the outer Fort Plaza overlooking roundabout/car/waves + 1 on inner courtyard South deck shooting skate pool
  const photographerSpecs: PhotographerSpec[] = [
    {
      model: 'male',
      jacketColor: 0xe6b422, // rescue yellow storm jacket
      pantsColor: 0x242830,
      skinTint: 0xe4b896,
      shoeColor: 0x1b1e23,
      hatColor: 0x1c242d,
      packColor: 0x343d46,
      offsetX: 9.2,
      offsetZ: 11.3, // world (+9.2, 46.8) aiming NW toward roundabout car & Fort
      baseYaw: -2.46,
      panAmp: 0.24,
      panSpeed: 0.42,
      panPhase: 0.0,
      flashIntervalBase: 5.2,
      firstFlashDelay: 1.8,
      targetHeight: 1.77,
    },
    {
      model: 'female',
      jacketColor: 0xc83e32, // Atlantic crimson storm jacket
      pantsColor: 0x1f2228,
      skinTint: 0xd49c74,
      shoeColor: 0x1f2226,
      hatColor: 0x2b3036,
      packColor: 0x272a2e,
      offsetX: -8.8,
      offsetZ: 10.7, // world (-8.8, 46.2) aiming NE toward roundabout car & archway
      baseYaw: 2.43,
      panAmp: 0.28,
      panSpeed: 0.36,
      panPhase: 2.1,
      flashIntervalBase: 6.4,
      firstFlashDelay: 3.4,
      targetHeight: 1.69,
    },
    {
      model: 'male',
      jacketColor: 0x455a4e, // olive-slate parka
      pantsColor: 0x22262c,
      skinTint: 0xebc5a8,
      shoeColor: 0x222529,
      hatColor: 0x8f2d28,
      packColor: 0x2c3034,
      offsetX: 7.8,
      offsetZ: 37.3, // world (+7.8, 72.8) on inner courtyard South deck aiming NW across pool
      baseYaw: -2.31,
      panAmp: 0.2,
      panSpeed: 0.31,
      panPhase: 4.3,
      flashIntervalBase: 7.2,
      firstFlashDelay: 5.0,
      targetHeight: 1.79,
    },
  ];

  const photographers: PhotographerInstance[] = photographerSpecs.map((spec) => {
    const safePos = clampOutsideCorridorAndPad(
      { x: plazaCenter.x + spec.offsetX, z: plazaCenter.z + spec.offsetZ },
      plazaCenter,
      gateCorridorXHalf + 1.1,
      shuttlePadPos,
    );
    const inst = createPhotographerRigProp(
      { ...spec, offsetX: safePos.x - plazaCenter.x, offsetZ: safePos.z - plazaCenter.z },
      plazaCenter,
      flashTexture,
      tracker,
    );
    const gy = sampleGroundY(inst.x, inst.z);
    inst.root.position.y = Number.isFinite(gy) ? gy : 0;
    group.add(inst.root);
    return inst;
  });

  // --- 3. One Slowly Circling Vintage Coastal Car ---
  const car = createCirclingVintageCar(plazaCenter, tracker, headlightGlowTex);
  const initialCarY = sampleGroundY(car.worldX, car.worldZ);
  car.currentY = Number.isFinite(initialCarY) ? initialCarY : 0;
  car.worldY = car.currentY;
  car.root.position.set(car.worldX, car.currentY, car.worldZ);
  group.add(car.root);

  // --- 4. Load Real MakeHuman Rigged GLBs asynchronously (zero extra asset bloat) ---
  const loader = new GLTFLoader();
  const loadGlb = (url: string): Promise<THREE.Object3D | null> =>
    loader
      .loadAsync(resolveAssetUrl(url))
      .then((gltf) => gltf.scene)
      .catch((err) => {
        console.warn(`[FarolPlazaLife] Could not load MakeHuman GLB ${url}:`, err);
        return null;
      });

  void Promise.all([loadGlb('models/skater.glb'), loadGlb('models/skater_female.glb')]).then(
    ([maleScene, femaleScene]) => {
      if (disposed) return;
      const fallbackScene = maleScene ?? femaleScene;
      if (!fallbackScene) return;

      surfers.forEach((s, idx) => {
        const src = (s.spec.model === 'female' ? femaleScene : maleScene) ?? fallbackScene;
        const rig = instantiateMakeHumanRig(
          src,
          `Farol_Surfer_${idx}`,
          s.spec.targetHeight,
          {
            topColor: s.spec.suitColor,
            pantsColor: s.spec.pantsColor,
            skinTint: s.spec.skinTint,
            shoeColor: s.spec.shoeColor,
            cacheTag: `surfer_${idx}`,
          },
          tracker,
        );
        if (!rig) return;
        if (s.spec.hasBeanie) {
          attachBeanieToHead(rig.head.bone, s.spec.beanieColor, tracker);
        }
        s.rig = rig;
        s.root.add(rig.holder);
        poseWalkingSurfer(rig, 0, s.speed, s.phaseOffset, s.spec.boardSide);
      });

      photographers.forEach((p, idx) => {
        const src = (p.spec.model === 'female' ? femaleScene : maleScene) ?? fallbackScene;
        const rig = instantiateMakeHumanRig(
          src,
          `Farol_Photographer_${idx}`,
          p.spec.targetHeight,
          {
            topColor: p.spec.jacketColor,
            pantsColor: p.spec.pantsColor,
            skinTint: p.spec.skinTint,
            shoeColor: p.spec.shoeColor,
            cacheTag: `photo_${idx}`,
          },
          tracker,
        );
        if (!rig) return;
        attachCapToHead(rig.head.bone, p.spec.hatColor, tracker);
        attachBackpackToSpine(rig.spine2.bone, p.spec.packColor, tracker);
        p.rig = rig;
        p.root.add(rig.holder);
        posePhotographer(rig, 0, 0, p.panPhase);
      });
    },
  );

  // Reusable scratch helper for deterministic pseudo-jitter on flash intervals
  let flashSeed = 17.3;
  const nextFlashInterval = (base: number): number => {
    flashSeed = (flashSeed * 1.6180339 + 3.17) % 100.0;
    const jitter = ((Math.sin(flashSeed * 12.9898) * 43758.5453) % 1 + 1) % 1;
    return base * (0.72 + jitter * 0.68);
  };

  const sampleWaypointPos = (inst: SurferInstance, dist: number): { x: number; z: number; tx: number; tz: number } => {
    let rem = ((dist % inst.totalLength) + inst.totalLength) % inst.totalLength;
    for (let i = 0; i < inst.waypoints.length; i++) {
      const segLen = Math.max(0.001, inst.segLengths[i]);
      if (rem <= segLen || i === inst.waypoints.length - 1) {
        const a = inst.waypoints[i];
        const b = inst.waypoints[(i + 1) % inst.waypoints.length];
        const t = Math.min(1, Math.max(0, rem / segLen));
        return {
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
          tx: (b.x - a.x) / segLen,
          tz: (b.z - a.z) / segLen,
        };
      }
      rem -= segLen;
    }
    const p0 = inst.waypoints[0];
    return { x: p0.x, z: p0.z, tx: 0, tz: 1 };
  };

  const update = (elapsed: number, rawDt: number, _skaterPos?: THREE.Vector3): void => {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);

    // 1. Update walking surfers (real MakeHuman rigs)
    for (let i = 0; i < surfers.length; i++) {
      const s = surfers[i];
      s.distance = (s.distance + s.speed * dt) % s.totalLength;
      const pos = sampleWaypointPos(s, s.distance);
      const gy = sampleGroundY(pos.x, pos.z);
      const targetYaw = Math.atan2(pos.tx, pos.tz);
      s.yaw += shortestAngleDelta(s.yaw, targetYaw) * Math.min(1, dt * 6.5);

      s.root.position.set(pos.x, Number.isFinite(gy) ? gy : 0, pos.z);
      s.root.rotation.y = s.yaw;

      const stridePhase = elapsed * 5.2 * (s.speed / 1.3) + s.phaseOffset * Math.PI * 2;
      s.boardGroup.position.y = 0.94 + Math.abs(Math.sin(stridePhase)) * 0.025;
      s.boardGroup.rotation.z = -0.06 * s.spec.boardSide + Math.sin(stridePhase) * 0.022;

      if (s.rig) {
        poseWalkingSurfer(s.rig, elapsed, s.speed, s.phaseOffset, s.spec.boardSide);
      }
    }

    // 2. Update photographers (panning MakeHuman rigs + tripod camera + crisp flash pulses)
    for (let i = 0; i < photographers.length; i++) {
      const p = photographers[i];
      const gy = sampleGroundY(p.x, p.z);
      if (Number.isFinite(gy)) {
        p.root.position.y = gy;
      }
      const panOffset =
        Math.sin(elapsed * p.panSpeed + p.panPhase) * p.panAmp +
        Math.sin(elapsed * p.panSpeed * 0.43 + p.panPhase * 1.7) * (p.panAmp * 0.35);
      p.headRig.rotation.y = panOffset;

      if (p.rig) {
        posePhotographer(p.rig, panOffset, elapsed, p.panPhase);
      }

      if (p.flashLife > 0) {
        p.flashLife -= dt;
        const norm = Math.max(0, p.flashLife / p.flashDuration);
        const intensity = norm * norm;
        p.flashSprite.visible = intensity > 0.01;
        p.flashMaterial.opacity = intensity * 0.95;
        const s = 1.2 + (1 - norm) * 1.35;
        p.flashSprite.scale.set(s, s, 1);
        p.flashLight.intensity = intensity * 3.8;
      } else {
        p.flashSprite.visible = false;
        p.flashLight.intensity = 0;
        p.flashTimer -= dt;
        if (p.flashTimer <= 0) {
          p.flashLife = p.flashDuration;
          p.flashTimer = nextFlashInterval(p.flashIntervalBase);
        }
      }
    }

    // 3. Update slowly circling vintage coastal car (arc-speed normalized on ellipse)
    const dxDa = -car.radiusX * Math.sin(car.angle);
    const dzDa = car.radiusZ * Math.cos(car.angle);
    const dsDa = Math.max(1.0, Math.hypot(dxDa, dzDa));
    car.angle = (car.angle + (car.speed / dsDa) * dt) % (Math.PI * 2);

    const cx = car.centerX + Math.cos(car.angle) * car.radiusX;
    const cz = car.centerZ + Math.sin(car.angle) * car.radiusZ;
    const tx = -car.radiusX * Math.sin(car.angle);
    const tz = car.radiusZ * Math.cos(car.angle);
    const carYaw = Math.atan2(tx, tz);
    const fwdX = Math.sin(carYaw);
    const fwdZ = Math.cos(carYaw);
    const rightX = Math.cos(carYaw);
    const rightZ = -Math.sin(carYaw);

    const yC = sampleGroundY(cx, cz);
    const yF = sampleGroundY(cx + fwdX * CAR_WHEELBASE_HALF, cz + fwdZ * CAR_WHEELBASE_HALF);
    const yR = sampleGroundY(cx - fwdX * CAR_WHEELBASE_HALF, cz - fwdZ * CAR_WHEELBASE_HALF);
    const yL = sampleGroundY(cx - rightX * CAR_TRACK_HALF, cz - rightZ * CAR_TRACK_HALF);
    const yRi = sampleGroundY(cx + rightX * CAR_TRACK_HALF, cz + rightZ * CAR_TRACK_HALF);

    const safeYC = Number.isFinite(yC) ? yC : car.currentY;
    const safeYF = Number.isFinite(yF) ? yF : safeYC;
    const safeYR = Number.isFinite(yR) ? yR : safeYC;
    const safeYL = Number.isFinite(yL) ? yL : safeYC;
    const safeYRi = Number.isFinite(yRi) ? yRi : safeYC;

    const targetPitch = -Math.atan2(safeYF - safeYR, CAR_WHEELBASE_HALF * 2);
    const targetRoll = Math.atan2(safeYL - safeYRi, CAR_TRACK_HALF * 2);
    const blend = Math.min(1, dt * 8.0);

    car.currentY += (safeYC - car.currentY) * blend;
    car.lastPitch += (targetPitch - car.lastPitch) * blend;
    car.lastRoll += (targetRoll - car.lastRoll) * blend;

    car.worldX = cx;
    car.worldY = car.currentY;
    car.worldZ = cz;
    car.yaw = carYaw;

    car.root.position.set(cx, car.currentY, cz);
    car.root.rotation.y = carYaw;
    car.bodyTilt.rotation.set(car.lastPitch, 0, car.lastRoll);

    const wheelDeltaAngle = (car.speed * dt) / CAR_WHEEL_RADIUS;
    for (let i = 0; i < car.wheels.length; i++) {
      car.wheels[i].rotation.x += wheelDeltaAngle;
    }
  };

  const resolveCarCollision = (pos: THREE.Vector3): void => {
    if (pos.y > car.worldY + 2.3 || pos.y + 1.8 < car.worldY) return;

    const dx = pos.x - car.worldX;
    const dz = pos.z - car.worldZ;
    const cosY = Math.cos(car.yaw);
    const sinY = Math.sin(car.yaw);

    const localX = dx * cosY - dz * sinY;
    const localZ = dx * sinY + dz * cosY;

    const limitX = CAR_HALF_WIDTH + SKATER_COLLISION_MARGIN;
    const limitZ = CAR_HALF_LENGTH + SKATER_COLLISION_MARGIN;

    if (Math.abs(localX) >= limitX || Math.abs(localZ) >= limitZ) return;

    const penX = limitX - Math.abs(localX);
    const penZ = limitZ - Math.abs(localZ);

    let pushLocalX = localX;
    let pushLocalZ = localZ;
    if (penX < penZ) {
      pushLocalX = localX >= 0 ? limitX : -limitX;
    } else {
      pushLocalZ = localZ >= 0 ? limitZ : -limitZ;
    }

    pos.x = car.worldX + pushLocalX * cosY + pushLocalZ * sinY;
    pos.z = car.worldZ - pushLocalX * sinY + pushLocalZ * cosY;
  };

  // Seed initial positions cleanly
  void _tmpVec;
  update(0, 0);

  const dispose = (): void => {
    disposed = true;
    scene.remove(group);
    tracker.disposeAll();
  };

  return {
    group,
    update,
    resolveCarCollision,
    dispose,
  };
}
