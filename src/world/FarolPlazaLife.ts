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
  tripodShadow: THREE.Mesh;
  tripodWorldX: number;
  tripodWorldZ: number;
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
  root: THREE.Group; // midway between the axles, yaw only
  body: THREE.Group; // sprung body: leans and dives, wheels stay on the ground
  steer: THREE.Group[]; // FL, FR, RL, RR: steer pivots, parents of the spinning wheels
  wheels: (THREE.Object3D | null)[];
  steeringWheel: THREE.Object3D | null;
  driverHead: THREE.Object3D | null;
  brakeMat: THREE.MeshStandardMaterial | null;
  indicatorLeftMat: THREE.MeshStandardMaterial | null;
  indicatorRightMat: THREE.MeshStandardMaterial | null;
  s: number; // distance of the rear axle along the route
  speed: number;
  parkTimer: number; // > 0 while parked
  waitTimer: number; // how long the driver has been held up by the skater
  brakeHold: number;
  roll: number;
  rollVel: number;
  pitch: number;
  pitchVel: number;
  headYaw: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  yaw: number;
}

/** Closed route of the rear axle, sampled every CAR_ROUTE_STEP metres. */
interface CarRoute {
  count: number;
  step: number;
  length: number;
  parkS: number;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array; // unwrapped
  curvature: Float32Array; // d(yaw)/ds, positive = turning left
  speed: Float32Array; // comfortable speed, already braking for bends and the parking spot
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

// Vintage wagon: keep in step with scripts/generate_farol_vintage_car.py
const CAR_HALF_WIDTH = 0.86;
const CAR_HALF_LENGTH = 2.02;
const SKATER_COLLISION_MARGIN = 0.45;
const CAR_WHEEL_RADIUS = 0.31;
const CAR_WHEELBASE_HALF = 1.24;
const CAR_TRACK_HALF = 0.69;
const CAR_BODY_PIVOT_Y = 0.35;
const CAR_WHEEL_NAMES = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'];
// The car faces +Z, so its left side is +X
const CAR_WHEEL_X = [CAR_TRACK_HALF, -CAR_TRACK_HALF, CAR_TRACK_HALF, -CAR_TRACK_HALF];
const CAR_WHEEL_Z = [CAR_WHEELBASE_HALF, CAR_WHEELBASE_HALF, -CAR_WHEELBASE_HALF, -CAR_WHEELBASE_HALF];

// Rear axle route relative to the plaza centre: one lap of the roundabout (counter-clockwise, as in Portugal),
// then a second one that pulls over at the west edge, between shuttle pad and photographer, facing the gate wall.
const CAR_ROUTE_KNOTS: readonly (readonly [number, number])[] = [
  [5.99, -0.62], [5.04, -3.49], [2.71, -5.41], [-1.55, -5.5], [-4.84, -2.5], [-5.46, 0.8], [-4.58, 3.45], [-2.29, 5.6],
  [2.44, 5.94], [5.35, 3.57], [6.2, 0.44], [5.36, -2.71], [2.79, -5.21], [-1.37, -5.69], [-3.78, -4.19], [-6.82, -0.47],
  [-7.0, 1.2], [-6.9, 2.94], [-6.36, 4.29], [-3.65, 6.29], [0.68, 6.25], [2.93, 5.18], [5.15, 2.81],
];
const CAR_PARK_KNOT = 16;
const CAR_ROUTE_STEP = 0.1;
const CAR_PARK_SECONDS = 24;
const CAR_CRUISE_SPEED = 3.4;
const CAR_COMFORT_LATERAL = 1.6; // m/s^2 through bends
const CAR_COMFORT_BRAKE = 0.9;
const CAR_ACCEL = 0.95;
const CAR_HARD_BRAKE = 4.5;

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
  humanShadowGeo: THREE.BufferGeometry,
  humanShadowMat: THREE.Material,
  tripodShadowGeo: THREE.BufferGeometry,
  tripodShadowMat: THREE.Material,
  tracker: ReturnType<typeof buildResourceTracker>,
): PhotographerInstance {
  const root = new THREE.Group();
  const x = center.x + spec.offsetX;
  const z = center.z + spec.offsetZ;
  root.position.set(x, 0, z);
  root.rotation.y = spec.baseYaw;

  // Soft radial ground contact shadow directly under MakeHuman photographer (y = groundY + 0.015)
  const photographerShadow = new THREE.Mesh(humanShadowGeo, humanShadowMat);
  photographerShadow.name = 'Farol_PhotographerContactShadow';
  photographerShadow.position.set(0, 0.015, 0);
  root.add(photographerShadow);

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
  const tripodWorldX = x + Math.sin(spec.baseYaw) * tripodZ;
  const tripodWorldZ = z + Math.cos(spec.baseYaw) * tripodZ;

  // Soft radial ground contact shadow directly under the 3-legged camera tripod (y = groundY + 0.015)
  const tripodShadow = new THREE.Mesh(tripodShadowGeo, tripodShadowMat);
  tripodShadow.name = 'Farol_TripodContactShadow';
  tripodShadow.position.set(0, 0.015, tripodZ);
  root.add(tripodShadow);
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
    tripodShadow,
    tripodWorldX,
    tripodWorldZ,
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

function createSoftRadialContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(6, 10, 16, 0.56)');
  grad.addColorStop(0.36, 'rgba(6, 10, 16, 0.40)');
  grad.addColorStop(0.68, 'rgba(6, 10, 16, 0.15)');
  grad.addColorStop(1.0, 'rgba(6, 10, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.58)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.34)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Periodic cubic spline through the knots (continuous curvature = no jumps in the steering), sampled by arc length. */
function buildCarRoute(center: Vec2): CarRoute {
  const n = CAR_ROUTE_KNOTS.length;
  const h: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = CAR_ROUTE_KNOTS[i];
    const q = CAR_ROUTE_KNOTS[(i + 1) % n];
    h.push(Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  const second = [0, 1].map((c) => {
    const m = new Array<number>(n).fill(0);
    for (let it = 0; it < 60; it++) {
      for (let i = 0; i < n; i++) {
        const a = (i + n - 1) % n;
        const b = (i + 1) % n;
        const slopeB = (CAR_ROUTE_KNOTS[b][c] - CAR_ROUTE_KNOTS[i][c]) / h[i];
        const slopeA = (CAR_ROUTE_KNOTS[i][c] - CAR_ROUTE_KNOTS[a][c]) / h[a];
        m[i] = (6 * (slopeB - slopeA) - h[a] * m[a] - h[i] * m[b]) / (2 * (h[a] + h[i]));
      }
    }
    return m;
  });
  // value, first and second derivative of one coordinate on segment i
  const evalAxis = (c: number, i: number, u: number): [number, number, number] => {
    const b = (i + 1) % n;
    const H = h[i];
    const w = H - u;
    const m0 = second[c][i];
    const m1 = second[c][b];
    const p0 = CAR_ROUTE_KNOTS[i][c];
    const p1 = CAR_ROUTE_KNOTS[b][c];
    return [
      (m0 * w * w * w + m1 * u * u * u) / (6 * H) + (p0 / H - (m0 * H) / 6) * w + (p1 / H - (m1 * H) / 6) * u,
      (-m0 * w * w + m1 * u * u) / (2 * H) + (p1 - p0) / H - ((m1 - m0) * H) / 6,
      (m0 * w + m1 * u) / H,
    ];
  };

  // Arc length table
  const FINE = 200;
  const cum = new Float64Array(n * FINE + 1);
  for (let k = 0; k < n * FINE; k++) {
    const i = Math.floor(k / FINE);
    const u = ((k % FINE) + 0.5) * (h[i] / FINE);
    cum[k + 1] = cum[k] + (Math.hypot(evalAxis(0, i, u)[1], evalAxis(1, i, u)[1]) * h[i]) / FINE;
  }
  const length = cum[n * FINE];
  const count = Math.round(length / CAR_ROUTE_STEP);
  const step = length / count;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const yaw = new Float32Array(count);
  const curvature = new Float32Array(count);
  const speed = new Float32Array(count);
  let k = 0;
  let prevYaw = 0;
  for (let j = 0; j < count; j++) {
    const target = j * step;
    while (cum[k + 1] < target) k++;
    const i = Math.floor(k / FINE);
    const u = ((k % FINE) + (target - cum[k]) / (cum[k + 1] - cum[k])) * (h[i] / FINE);
    const [px, dx, ddx] = evalAxis(0, i, u);
    const [pz, dz, ddz] = evalAxis(1, i, u);
    const v = Math.hypot(dx, dz);
    x[j] = center.x + px;
    z[j] = center.z + pz;
    const a = Math.atan2(dx, dz);
    prevYaw = j === 0 ? a : prevYaw + shortestAngleDelta(prevYaw, a);
    yaw[j] = prevYaw;
    curvature[j] = (dz * ddx - dx * ddz) / (v * v * v);
    speed[j] = Math.min(CAR_CRUISE_SPEED, Math.sqrt(CAR_COMFORT_LATERAL / Math.max(0.05, Math.abs(curvature[j]))));
  }
  const parkS = cum[CAR_PARK_KNOT * FINE];

  // Ease off early enough for every bend and for the parking spot
  for (let pass = 0; pass < 2; pass++) {
    for (let j = count - 1; j >= 0; j--) {
      const next = speed[(j + 1) % count];
      speed[j] = Math.min(speed[j], Math.sqrt(next * next + 2 * CAR_COMFORT_BRAKE * step));
    }
  }
  for (let j = 0; j < count; j++) {
    const toPark = parkS - j * step;
    if (toPark >= 0) speed[j] = Math.min(speed[j], Math.sqrt(2 * CAR_COMFORT_BRAKE * toPark));
  }
  return { count, step, length, parkS, x, z, yaw, curvature, speed };
}

function sampleCarRoute(route: CarRoute, table: Float32Array, s: number): number {
  const f = (((s % route.length) + route.length) % route.length) / route.step;
  const i = Math.floor(f) % route.count;
  const a = table[i];
  if (i + 1 < route.count) return a + (table[i + 1] - a) * (f - i);
  // Seam: the yaw table is unwrapped, so close it by the shortest way
  const b = table === route.yaw ? a + shortestAngleDelta(a, table[0]) : table[0];
  return a + (b - a) * (f - i);
}

function createVintageCar(
  route: CarRoute,
  tracker: ReturnType<typeof buildResourceTracker>,
  headlightGlowTex: THREE.Texture,
): CarInstance {
  const root = new THREE.Group();
  root.name = 'FarolVintageCar';
  const body = new THREE.Group();
  body.name = 'FarolVintageCarBody';
  body.position.y = CAR_BODY_PIVOT_Y;
  root.add(body);

  const steer = CAR_WHEEL_NAMES.map((name, i) => {
    const pivot = new THREE.Group();
    pivot.name = `Steer_${name}`;
    pivot.position.set(CAR_WHEEL_X[i], CAR_WHEEL_RADIUS, CAR_WHEEL_Z[i]);
    root.add(pivot);
    return pivot;
  });

  // Soft contact shadow under the floor pan
  const shadowTex = tracker.trackTex(createContactShadowTexture());
  const shadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const shadowPlane = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(2.05, 4.5)), shadowMat);
  shadowPlane.rotation.x = -Math.PI * 0.5;
  shadowPlane.position.y = 0.02;
  root.add(shadowPlane);

  // Dipped headlights: small glow on each lamp and a faint pool of light on the ground ahead
  const glowMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: headlightGlowTex,
      color: 0xffe6a8,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  for (const sx of [-0.525, 0.525]) {
    const glow = new THREE.Sprite(glowMat);
    glow.position.set(sx, 0.645 - CAR_BODY_PIVOT_Y, 2.05);
    glow.scale.set(0.62, 0.62, 1.0);
    body.add(glow);
  }
  const poolMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: headlightGlowTex,
      color: 0xffe2a6,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  const pool = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(2.9, 4.6)), poolMat);
  pool.rotation.x = -Math.PI * 0.5;
  pool.position.set(0, 0.03, 4.5);
  root.add(pool);

  return {
    root,
    body,
    steer,
    wheels: [null, null, null, null],
    steeringWheel: null,
    driverHead: null,
    brakeMat: null,
    indicatorLeftMat: null,
    indicatorRightMat: null,
    s: 0,
    speed: route.speed[0],
    parkTimer: 0,
    waitTimer: 0,
    brakeHold: 0,
    roll: 0,
    rollVel: 0,
    pitch: 0,
    pitchVel: 0,
    headYaw: 0,
    worldX: route.x[0],
    worldY: 0,
    worldZ: route.z[0],
    yaw: route.yaw[0],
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

  // Shared soft radial ground contact shadow assets for all MakeHuman surfers, photographers & tripods
  const softShadowTex = tracker.trackTex(createSoftRadialContactShadowTexture());
  const humanShadowGeo = tracker.trackGeo(new THREE.CircleGeometry(0.56, 24));
  humanShadowGeo.rotateX(-Math.PI * 0.5);
  const tripodShadowGeo = tracker.trackGeo(new THREE.CircleGeometry(0.62, 24));
  tripodShadowGeo.rotateX(-Math.PI * 0.5);
  const humanShadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: softShadowTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const tripodShadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: softShadowTex,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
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
        // and clear of the wagon pulling out of its parking spot
        { x: plazaCenter.x - 8.6, z: plazaCenter.z + 7.9 },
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
        { x: plazaCenter.x + 8.7, z: plazaCenter.z - 2.5 },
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

    // Soft radial ground contact shadow disc anchoring walking surfer cleanly to the asphalt (y = groundY + 0.015)
    const surferShadow = new THREE.Mesh(humanShadowGeo, humanShadowMat);
    surferShadow.name = 'Farol_SurferContactShadow';
    surferShadow.position.set(0, 0.015, 0);
    surferShadow.scale.set(1.06, 1.0, 1.18);
    root.add(surferShadow);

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
      humanShadowGeo,
      humanShadowMat,
      tripodShadowGeo,
      tripodShadowMat,
      tracker,
    );
    const gy = sampleGroundY(inst.x, inst.z);
    const baseY = Number.isFinite(gy) ? gy : 0;
    inst.root.position.y = baseY;
    const tripodGy = sampleGroundY(inst.tripodWorldX, inst.tripodWorldZ);
    inst.tripodShadow.position.y = (Number.isFinite(tripodGy) ? tripodGy - baseY : 0) + 0.015;
    group.add(inst.root);
    return inst;
  });

  // --- 3. One Vintage Coastal Wagon: laps the roundabout, pulls over, parks for a while, drives on ---
  const carRoute = buildCarRoute(plazaCenter);
  const car = createVintageCar(carRoute, tracker, headlightGlowTex);
  group.add(car.root);

  // --- 4. Load Sculpted Vintage Coastal Car GLB + Real MakeHuman Rigged GLBs asynchronously ---
  const loader = new GLTFLoader();
  const loadGlb = (url: string): Promise<THREE.Object3D | null> =>
    loader
      .loadAsync(resolveAssetUrl(url))
      .then((gltf) => gltf.scene)
      .catch((err) => {
        console.warn(`[FarolPlazaLife] Could not load GLB ${url}:`, err);
        return null;
      });

  void loadGlb('models/farol_vintage_car.glb?v=2').then((carScene) => {
    if (disposed || !carScene) return;
    carScene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      tracker.trackGeo(mesh.geometry);
      tracker.trackMat(mat);
      const isGlass = mat.name === 'Car_Glass_Mat';
      mesh.castShadow = !isGlass;
      mesh.receiveShadow = !isGlass;
      if (isGlass) mat.depthWrite = false;
      else if (mat.name === 'Car_BrakeLens_Mat') car.brakeMat = mat;
      else if (mat.name === 'Car_IndicatorL_Mat') car.indicatorLeftMat = mat;
      else if (mat.name === 'Car_IndicatorR_Mat') car.indicatorRightMat = mat;
    });
    CAR_WHEEL_NAMES.forEach((name, i) => {
      const wheel = carScene.getObjectByName(name);
      if (!wheel) return;
      wheel.position.set(0, 0, 0);
      car.steer[i].add(wheel);
      car.wheels[i] = wheel;
    });
    car.steeringWheel = carScene.getObjectByName('Steering_Wheel') ?? null;
    car.driverHead = carScene.getObjectByName('Driver_Head') ?? null;
    carScene.position.y = -CAR_BODY_PIVOT_Y;
    car.body.add(carScene);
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

  // Skater motion as the driver sees it (for looking half a second ahead)
  let skaterSeen = false;
  let skaterLastX = 0;
  let skaterLastZ = 0;
  let skaterVelX = 0;
  let skaterVelZ = 0;

  /** Highest speed that still lets the car stop short of the skater on its own route. */
  const speedLimitForSkater = (dt: number, skaterPos?: THREE.Vector3): number => {
    if (!skaterPos || Math.abs(skaterPos.y - car.worldY) > 3.0) {
      skaterSeen = false;
      return Infinity;
    }
    if (dt > 0) {
      const vx = skaterSeen ? (skaterPos.x - skaterLastX) / dt : 0;
      const vz = skaterSeen ? (skaterPos.z - skaterLastZ) / dt : 0;
      const jumped = vx * vx + vz * vz > 400; // respawn or shuttle
      skaterVelX = jumped ? 0 : vx;
      skaterVelZ = jumped ? 0 : vz;
      skaterLastX = skaterPos.x;
      skaterLastZ = skaterPos.z;
      skaterSeen = true;
    }
    const ddx = skaterPos.x - car.worldX;
    const ddz = skaterPos.z - car.worldZ;
    if (ddx * ddx + ddz * ddz > 196) return Infinity;

    // Held up for a while: accept a tighter gap, as long as the body clears the skater
    const margin = car.waitTimer > 4 ? SKATER_COLLISION_MARGIN - 0.01 : 0.8;
    const limX = CAR_HALF_WIDTH + margin;
    const limZ = CAR_HALF_LENGTH + margin;
    for (let j = 0; j <= 10; j++) {
      const ahead = j * 0.5;
      const yaw = sampleCarRoute(carRoute, carRoute.yaw, car.s + ahead);
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const cx = sampleCarRoute(carRoute, carRoute.x, car.s + ahead) + fx * CAR_WHEELBASE_HALF;
      const cz = sampleCarRoute(carRoute, carRoute.z, car.s + ahead) + fz * CAR_WHEELBASE_HALF;
      for (let t = 0; t < 2; t++) {
        const dx = skaterPos.x + skaterVelX * t * 0.5 - cx;
        const dz = skaterPos.z + skaterVelZ * t * 0.5 - cz;
        const side = dx * fz - dz * fx;
        const along = dx * fx + dz * fz;
        if (Math.abs(side) < limX && along < limZ && along > -CAR_WHEELBASE_HALF) {
          return Math.sqrt(2 * 2.0 * Math.max(0, ahead - 0.4));
        }
      }
    }
    return Infinity;
  };

  const updateCar = (elapsed: number, dt: number, skaterPos?: THREE.Vector3): void => {
    // --- Driver: pick a speed
    const limit = speedLimitForSkater(dt, skaterPos);
    const heldUp = limit < 0.2;
    let accel = 0;
    let parked = car.parkTimer > 0;
    const prevS = car.s;
    if (parked) {
      car.speed = 0;
      if (car.parkTimer > dt || !heldUp) car.parkTimer = Math.max(0, car.parkTimer - dt);
      if (car.parkTimer === 0) {
        parked = false;
        car.s = carRoute.parkS + 0.001; // past the stop line of the speed table
      }
    } else if (dt > 0) {
      const beforePark = carRoute.parkS - car.s;
      const pastStop = beforePark < 0 && beforePark > -carRoute.step * 1.5;
      let wanted = pastStop
        ? CAR_CRUISE_SPEED // moving off again
        : sampleCarRoute(carRoute, carRoute.speed, car.s);
      if (beforePark > 0) {
        // exact near the stop line, where the sampled table is too coarse; never quite zero so it gets there
        wanted = Math.max(0.1, Math.min(wanted, Math.sqrt(2 * CAR_COMFORT_BRAKE * beforePark)));
      }
      wanted = Math.min(wanted, limit);
      const before = car.speed;
      if (wanted < before) {
        const brake = limit < before ? CAR_HARD_BRAKE : CAR_COMFORT_BRAKE * 2;
        car.speed = Math.max(wanted, before - brake * dt);
      } else {
        car.speed = Math.min(wanted, before + CAR_ACCEL * dt);
      }
      accel = (car.speed - before) / dt;
      car.s += car.speed * dt;
      if (beforePark > 0 && car.s >= carRoute.parkS) {
        car.s = carRoute.parkS;
        car.speed = 0;
        car.parkTimer = CAR_PARK_SECONDS;
        parked = true;
      }
    }
    const ds = car.s - prevS;
    if (car.s >= carRoute.length) car.s -= carRoute.length;
    // After 4 s of waiting the tighter gap stays accepted for a few seconds, so the car does not stutter
    if (heldUp && !parked) car.waitTimer = car.waitTimer > 4 ? 10 : car.waitTimer + dt;
    else car.waitTimer = Math.max(0, car.waitTimer - dt);

    // --- Chassis: rear axle on the route, body along its tangent
    const yaw = sampleCarRoute(carRoute, carRoute.yaw, car.s);
    const curvature = sampleCarRoute(carRoute, carRoute.curvature, car.s);
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    car.yaw = yaw;
    car.worldX = sampleCarRoute(carRoute, carRoute.x, car.s) + fwdX * CAR_WHEELBASE_HALF;
    car.worldZ = sampleCarRoute(carRoute, carRoute.z, car.s) + fwdZ * CAR_WHEELBASE_HALF;

    // --- Wheels: each one stands on its own patch of ground, steers around the common
    //     turning centre and rolls exactly its own distance
    const wheelbase = CAR_WHEELBASE_HALF * 2;
    let hFront = 0;
    let hRear = 0;
    let hLeft = 0;
    let hRight = 0;
    for (let i = 0; i < 4; i++) {
      const lx = CAR_WHEEL_X[i];
      const lz = CAR_WHEEL_Z[i];
      const front = i < 2;
      const g = sampleGroundY(car.worldX + lx * fwdZ + lz * fwdX, car.worldZ - lx * fwdX + lz * fwdZ);
      const y = Number.isFinite(g) ? g : car.worldY;
      if (front) hFront += y * 0.5;
      else hRear += y * 0.5;
      if (lx > 0) hLeft += y * 0.5;
      else hRight += y * 0.5;
      car.steer[i].position.y = y + CAR_WHEEL_RADIUS; // made relative to the root below
      const inner = 1 - curvature * lx;
      const lead = front ? curvature * wheelbase : 0;
      if (front) car.steer[i].rotation.y = Math.atan2(lead, inner);
      const wheel = car.wheels[i];
      if (wheel) wheel.rotation.x = (wheel.rotation.x + (ds * Math.hypot(inner, lead)) / CAR_WHEEL_RADIUS) % (Math.PI * 2);
    }
    car.worldY = (hFront + hRear) * 0.5;
    for (let i = 0; i < 4; i++) car.steer[i].position.y -= car.worldY;
    car.root.position.set(car.worldX, car.worldY, car.worldZ);
    car.root.rotation.y = yaw;

    // --- Sprung body: leans out of the bend, dives under braking, rocks back when it stops
    const rollTarget = car.speed * car.speed * curvature * 0.017;
    const pitchTarget = THREE.MathUtils.clamp(-accel * 0.011, -0.03, 0.035);
    const sub = dt * 0.25;
    for (let i = 0; i < 4; i++) {
      car.rollVel += ((rollTarget - car.roll) * 70 - car.rollVel * 7) * sub;
      car.roll += car.rollVel * sub;
      car.pitchVel += ((pitchTarget - car.pitch) * 80 - car.pitchVel * 6.5) * sub;
      car.pitch += car.pitchVel * sub;
    }
    const idle = car.speed < 0.05 ? Math.sin(elapsed * 41) * 0.0007 : 0; // engine ticking over
    car.body.rotation.set(
      car.pitch - Math.atan2(hFront - hRear, wheelbase),
      0,
      car.roll + idle + Math.atan2(hLeft - hRight, CAR_TRACK_HALF * 2),
    );

    // --- Driver, lamps
    if (car.steeringWheel) car.steeringWheel.rotation.z = -Math.atan(curvature * wheelbase) * 2.6;
    let look = curvature * 2.4; // into the bend
    if (parked) look = -0.75 + Math.sin(elapsed * 0.45) * 0.4; // watching the waves on his right
    else if (heldUp && skaterPos) {
      look = shortestAngleDelta(yaw, Math.atan2(skaterPos.x - car.worldX, skaterPos.z - car.worldZ));
    }
    look = THREE.MathUtils.clamp(look, -1.15, 1.15);
    car.headYaw += (look - car.headYaw) * Math.min(1, dt * 4);
    if (car.driverHead) car.driverHead.rotation.y = car.headYaw;

    const braking = accel < -0.3 || (!parked && car.speed < 0.05 && dt > 0);
    car.brakeHold = braking ? 0.2 : Math.max(0, car.brakeHold - dt);
    if (car.brakeMat) car.brakeMat.emissiveIntensity = car.brakeHold > 0 ? 2.4 : 0.35;
    const toPark = carRoute.parkS - car.s;
    const blinkOn = (elapsed * 1.4) % 1 < 0.5;
    const pullingOver = !parked && toPark > 0 && toPark < 8;
    const movingOff = parked ? car.parkTimer < 3 : toPark <= 0 && toPark > -3.5;
    if (car.indicatorRightMat) car.indicatorRightMat.emissiveIntensity = pullingOver && blinkOn ? 2.2 : 0.02;
    if (car.indicatorLeftMat) car.indicatorLeftMat.emissiveIntensity = movingOff && blinkOn ? 2.2 : 0.02;
  };

  const update = (elapsed: number, rawDt: number, skaterPos?: THREE.Vector3): void => {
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
        const tripodGy = sampleGroundY(p.tripodWorldX, p.tripodWorldZ);
        p.tripodShadow.position.y = (Number.isFinite(tripodGy) ? tripodGy - gy : 0) + 0.015;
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

    // 3. Drive the vintage wagon
    updateCar(elapsed, Math.min(dt, 0.1), skaterPos);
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
