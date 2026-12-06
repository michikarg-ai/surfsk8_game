import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { resolveAssetUrl } from '../utils/assetUrl';

const BEACH_DECK_CENTER_Z = -21.0;
const BEACH_SAND_BOUND_X = 32.0;
const BEACH_SAND_BOUND_Z = 43.0;
const BEACH_DECK_CORNER_R = 3.2;

function isIOSOrMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod|CriOS|FxiOS|EdgiOS|Android/i.test(ua)) {
    return true;
  }
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1) {
    return true;
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
    return true;
  }
  return false;
}

function smoothstep5(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * c * (10 - 15 * c + 6 * c * c);
}

/**
 * Exact TypeScript replica of `rounded_box_sdf(x, z + 21.0, 32.0, 43.0, 3.2)` from
 * `scripts/generate_pacifica_bowl.py` (`[-32, 32] x [-64, 22]`).
 * Returns `< 0` inside the concrete skatepark deck, `> 0` on the surrounding beach sand.
 */
export function evaluatePacificaDeckSdf(x: number, z: number): number {
  const qx = Math.abs(x) - (BEACH_SAND_BOUND_X - BEACH_DECK_CORNER_R);
  const qz = Math.abs(z - BEACH_DECK_CENTER_Z) - (BEACH_SAND_BOUND_Z - BEACH_DECK_CORNER_R);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const inside = Math.min(Math.max(qx, qz), 0);
  return outside + inside - BEACH_DECK_CORNER_R;
}

/**
 * Exact TypeScript replica of the analytical beach sand elevation formula from
 * `scripts/generate_pacifica_bowl.py` (`evaluate_surface_details`) outside the
 * `[-32, 32] x [-64, 22]` concrete deck, including the shoreline slope down to
 * `ocean_y = -0.46m` at `z = 28.98m` and East/West coastal dunes.
 */
export function samplePacificaBeachY(x: number, z: number): number {
  const dDeck = evaluatePacificaDeckSdf(x, z);
  const concreteMask = 1 - smoothstep5(dDeck / 0.55);

  const sandDunes =
    0.22 * Math.sin(x * 0.13 + 0.5) * Math.cos(z * 0.15 - 0.3) +
    0.14 * Math.cos((x + z) * 0.19) +
    0.32 * smoothstep5(Math.max(Math.abs(x) - 35.0, -z - 67.0) / 8.0);

  const duneWeight =
    smoothstep5((dDeck - 2.2) / 5.0) * (1 - smoothstep5((z - 20.0) / 6.0));
  const farFade = 1 - smoothstep5((Math.hypot(x, z + 21.0) - 78.0) / 30.0);
  const oceanSlope = -0.92 * smoothstep5((z - 22.5) / 14.5);

  const sandBase =
    -0.09 * smoothstep5(dDeck / 0.9) + oceanSlope + duneWeight * farFade * sandDunes;

  return concreteMask > 0 ? sandBase * (1 - concreteMask) : sandBase;
}

type HeadgearStyle = 'short_hair' | 'ponytail' | 'cap' | 'sunhat';
type SurfboardLivery = 'turquoise_stripe' | 'sunset_orange' | 'yellow_red_longboard';
type OutfitStyle = 'casual' | 'wetsuit' | 'soccer' | 'sundress';

interface FigureAppearance {
  targetHeightM: number;
  skinTintHex: number;
  topHex: number;
  bottomHex: number;
  hairHex: number;
  shoeHex: number;
  soleHex: number;
  accentHex: number;
  sleeveCutoffZ: number;
  shortsCutoffY: number;
  neckOpen: boolean;
  outfitStyle: OutfitStyle;
  headgear: HeadgearStyle;
  sunglasses?: boolean;
  surfboard?: SurfboardLivery;
}

interface MakeHumanBoneCtrl {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  ax: THREE.Vector3;
  ay: THREE.Vector3;
  az: THREE.Vector3;
}

interface MakeHumanSkeletonRig {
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
  upperarmR: MakeHumanBoneCtrl;
  lowerarmR: MakeHumanBoneCtrl;
  pelvisRestPos: THREE.Vector3;
  pelvisUpLocal: THREE.Vector3;
}

interface SpectatorFingerBone {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  isShakaExt: boolean;
  isThumb: boolean;
}

interface BeachPersonRig {
  root: THREE.Group;
  contactShadow: THREE.Mesh;
  bodyShadow: THREE.Mesh;
  appearance: FigureAppearance;
  heightScale: number;
  hasSurfboard: boolean;
  isSpectator: boolean;
  skeleton: MakeHumanSkeletonRig | null;
  ponytailMount: THREE.Group | null;
  spectatorFingers: SpectatorFingerBone[] | null;
  worldX: number;
  worldZ: number;
  yaw: number;
  hopOffset: number;
  separationX: number;
  separationZ: number;
  seed: number;
}

interface StrollerAgent {
  rigs: BeachPersonRig[];
  sideOffsets: number[];
  curve: THREE.CatmullRomCurve3;
  curveLen: number;
  progress: number;
  speed: number;
  isJogger: boolean;
  stridePhase: number;
}

interface SurferAgent {
  rig: BeachPersonRig;
  curve: THREE.CatmullRomCurve3;
  curveLen: number;
  progress: number;
  speed: number;
  pauseU: number;
  pauseDuration: number;
  pauseTimer: number;
  isPaused: boolean;
  gazeYaw: number;
  gazeBlend: number;
  stridePhase: number;
}

interface SoccerPlayer {
  rig: BeachPersonRig;
  anchorX: number;
  anchorZ: number;
  posX: number;
  posZ: number;
  kickTimer: number;
  idlePhase: number;
}

type SpectatorIdleStyle = 'one_hand_hip' | 'hands_on_hips' | 'relaxed';
type SpectatorCheerStyle = 'high_v_shaka' | 'double_fist_pump' | 'high_wave_pump';

interface SpectatorAgent {
  rig: BeachPersonRig;
  x: number;
  z: number;
  baseYaw: number;
  idleStyle: SpectatorIdleStyle;
  cheerStyle: SpectatorCheerStyle;
  idlePhase: number;
  staggerDelay: number;
  cheerPendingDelay: number;
  cheerRemaining: number;
  cheerFadeOutSec: number;
  cheerAnimTime: number;
  cheerBlend: number;
}

interface LoftStation {
  y: number;
  rx: number;
  rz: number;
  cz?: number;
}

// Measured MakeHuman (`models/skater.glb`) metrics in bind pose
const BASE_MODEL_SOLE_Y = 0.162;
const BASE_MODEL_HEIGHT_M = 1.8009;
const MH_THIGH_LEN = 0.451;
const MH_CALF_LEN = 0.449;
const MH_NEUTRAL_LEG_SPAN = MH_THIGH_LEN + MH_CALF_LEN;
const FOOT_HEEL_Z = -0.06;
const FOOT_TOE_Z = 0.16;

// Neutral pose offsets from MakeHuman skate-stance rest pose to natural upright standing
const LEG_REST_THIGH_RX = 0.06;
const LEG_REST_THIGH_RZ = 0.10; // L = -0.10, R = +0.10
const LEG_REST_CALF_RX = -0.08;
const LEG_REST_CALF_RZ = 0.04; // L = -0.04, R = +0.04
const LEG_REST_FOOT_RX = 0.02;
const LEG_REST_FOOT_RZ = 0.14; // L = +0.14, R = -0.14

const ARM_REST_UPPER_RX = 0.04;
const ARM_REST_UPPER_RZ = 0.64; // L = -0.64, R = +0.64 (lowers from A-pose to sides)
const ARM_REST_LOWER_RX = 0.34;
const ARM_REST_LOWER_RY = 0.44; // L = +0.44, R = -0.44
const ARM_REST_LOWER_RZ = 0.20; // L = +0.20, R = -0.20

// Average lit skin base matching `young_lightskinned_male_diffuse_Bronze` in `models/skater.glb`
const BASE_SKIN_HEX = 0xcf8e64;

const SOCCER_BALL_RADIUS = 0.14;
const SOCCER_CENTER_X = 52.0;
const SOCCER_CENTER_Z = 15.5;
const SOCCER_RING_RADIUS = 3.2;

// Golden-Hour sunLight.position for pacifica_bowl is (-18.2, 11.4, 48.3) -> shadows stretch along (+18.2, 0, -48.3)
const SUN_SHADOW_VEC_LEN = Math.hypot(18.2, -48.3);
const SUN_SHADOW_DIR_X = 18.2 / SUN_SHADOW_VEC_LEN; // ≈ +0.353
const SUN_SHADOW_DIR_Z = -48.3 / SUN_SHADOW_VEC_LEN; // ≈ -0.936
const SHADOW_GROUND_OFFSET_Y = 0.025;

const SKATEBOARD_NODE_NAMES = new Set([
  'BoardGroup',
  'DeckMesh',
  'FrontTruckPivot',
  'RearTruckPivot',
  'FrontAxle',
  'RearAxle',
  'FrontBushing',
  'FrontSurfAdapterArm',
]);

function isSkateboardNode(name: string): boolean {
  return (
    SKATEBOARD_NODE_NAMES.has(name) ||
    name.startsWith('FrontWheel_') ||
    name.startsWith('RearWheel_')
  );
}

function computeFootMinRelY(hipRx: number, kneeRx: number, footDeltaRx = 0): number {
  const footAngle = hipRx + kneeRx + footDeltaRx;
  const sinA = Math.sin(footAngle);
  const ankleY = -(MH_THIGH_LEN * Math.cos(hipRx) + MH_CALF_LEN * Math.cos(hipRx + kneeRx));
  return Math.min(ankleY - FOOT_HEEL_Z * sinA, ankleY - FOOT_TOE_Z * sinA);
}

function createLoftedGeometry(
  stations: readonly LoftStation[],
  radialSegs: number,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const cz = st.cz ?? 0;
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      positions.push(st.rx * Math.cos(theta), st.y, cz + st.rz * Math.sin(theta));
    }
  }

  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * (radialSegs + 1) + j;
      const b = (i + 1) * (radialSegs + 1) + j;
      const c = (i + 1) * (radialSegs + 1) + (j + 1);
      const d = i * (radialSegs + 1) + (j + 1);
      indices.push(a, b, c);
      indices.push(a, c, d);
    }
  }

  if (capBottom && stations.length > 0) {
    const st = stations[0];
    const centerIdx = positions.length / 3;
    positions.push(0, st.y, st.cz ?? 0);
    for (let j = 0; j < radialSegs; j++) {
      indices.push(centerIdx, j, j + 1);
    }
  }

  if (capTop && stations.length > 0) {
    const lastRing = (stations.length - 1) * (radialSegs + 1);
    const st = stations[stations.length - 1];
    const centerIdx = positions.length / 3;
    positions.push(0, st.y, st.cz ?? 0);
    for (let j = 0; j < radialSegs; j++) {
      indices.push(centerIdx, lastRing + j + 1, lastRing + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createSurfboardGeometry(
  livery: SurfboardLivery
): THREE.BufferGeometry {
  const isLongboard = livery === 'yellow_red_longboard';
  const length = isLongboard ? 2.28 : livery === 'sunset_orange' ? 2.14 : 2.04;
  const halfLen = length * 0.5;
  const halfW = isLongboard ? 0.285 : 0.255;
  const halfThick = isLongboard ? 0.036 : 0.031;

  // Longitudinal stations from tail (-halfLen) to nose (+halfLen)
  const zFracs = [0.0, 0.05, 0.16, 0.34, 0.54, 0.74, 0.89, 0.965, 1.0];
  const widthProfile = isLongboard
    ? [0.36, 0.62, 0.84, 0.97, 1.0, 0.94, 0.74, 0.44, 0.08]
    : [0.22, 0.54, 0.80, 0.96, 1.0, 0.90, 0.62, 0.30, 0.05];
  const thickProfile = [0.32, 0.58, 0.82, 0.96, 1.0, 0.94, 0.72, 0.44, 0.16];
  const rockerProfile = [0.025, 0.012, 0.002, 0.0, 0.0, 0.008, 0.032, 0.068, 0.105];

  const radialSegs = 12;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const colDeckBase = new THREE.Color(
    livery === 'turquoise_stripe'
      ? 0xf4f0e4
      : livery === 'sunset_orange'
        ? 0xf46d32
        : 0xf4c438
  );
  const colStripeA = new THREE.Color(
    livery === 'turquoise_stripe'
      ? 0x189ca8
      : livery === 'sunset_orange'
        ? 0xf8ebd4
        : 0xc93b2b
  );
  const colStripeB = new THREE.Color(
    livery === 'turquoise_stripe'
      ? 0x0d5c6b
      : livery === 'sunset_orange'
        ? 0xe8a440
        : 0x6f2d1e
  );
  const colBottom = new THREE.Color(0xf6f2e8);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < zFracs.length; i++) {
    const t = zFracs[i];
    const z = -halfLen + t * length;
    const rx = Math.max(0.008, halfW * widthProfile[i]);
    const ry = Math.max(0.004, halfThick * thickProfile[i]);
    const cy = rockerProfile[i];

    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Slightly flatter hull bottom, subtly crowned deck
      const yLocal = sinT >= 0 ? ry * sinT * 1.08 : ry * sinT * 0.72;
      positions.push(rx * cosT, cy + yLocal, z);

      if (sinT < -0.15) {
        if (Math.abs(cosT) < 0.16) {
          tmpCol.copy(colStripeA);
        } else {
          tmpCol.copy(colBottom);
        }
      } else if (livery === 'turquoise_stripe') {
        const absRail = Math.abs(cosT);
        if (absRail < 0.22) {
          tmpCol.copy(colStripeA);
        } else if (absRail < 0.34) {
          tmpCol.copy(colStripeB);
        } else {
          tmpCol.copy(colDeckBase);
        }
      } else if (livery === 'sunset_orange') {
        if (t > 0.62 && t < 0.78) {
          tmpCol.copy(colStripeA);
        } else if (t >= 0.78 && t < 0.84) {
          tmpCol.copy(colStripeB);
        } else {
          tmpCol.copy(colDeckBase);
        }
      } else {
        // Classic yellow-red California longboard: wood stringer + red tail block
        if (t < 0.14) {
          tmpCol.copy(colStripeA);
        } else if (Math.abs(cosT) < 0.12) {
          tmpCol.copy(colStripeB);
        } else {
          tmpCol.copy(colDeckBase);
        }
      }
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }
  }

  for (let i = 0; i < zFracs.length - 1; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * (radialSegs + 1) + j;
      const b = (i + 1) * (radialSegs + 1) + j;
      const c = (i + 1) * (radialSegs + 1) + (j + 1);
      const d = i * (radialSegs + 1) + (j + 1);
      indices.push(a, c, b);
      indices.push(a, d, c);
    }
  }

  // Add sculpted swept center fin on hull underside near tail
  const finBaseZ = -halfLen + 0.18;
  const finTopZ = -halfLen + 0.35;
  const finDepth = -0.165;
  const finThick = 0.008;
  const finY = rockerProfile[2] - halfThick * 0.4;
  const finVerts = [
    [-finThick, finY, finBaseZ],
    [finThick, finY, finBaseZ],
    [-finThick, finY, finTopZ],
    [finThick, finY, finTopZ],
    [-finThick * 0.45, finY + finDepth, finBaseZ - 0.05],
    [finThick * 0.45, finY + finDepth, finBaseZ - 0.05],
    [-finThick * 0.45, finY + finDepth * 0.92, finBaseZ + 0.05],
    [finThick * 0.45, finY + finDepth * 0.92, finBaseZ + 0.05],
  ];
  const baseIdx = positions.length / 3;
  const finColor = new THREE.Color(livery === 'yellow_red_longboard' ? 0x9c281e : 0x1a262c);
  for (const v of finVerts) {
    positions.push(v[0], v[1], v[2]);
    colors.push(finColor.r, finColor.g, finColor.b);
  }
  const finTris = [
    [0, 6, 2],
    [0, 4, 6],
    [1, 3, 7],
    [1, 7, 5],
    [0, 5, 4],
    [0, 1, 5],
    [2, 7, 3],
    [2, 6, 7],
    [4, 7, 6],
    [4, 5, 7],
  ];
  for (const tri of finTris) {
    indices.push(baseIdx + tri[0], baseIdx + tri[1], baseIdx + tri[2]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createSoccerBallGeometry(radius: number): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(radius, 2);
  const base = raw.index ? raw.toNonIndexed() : raw;
  if (base !== raw) raw.dispose();
  const posAttr = base.getAttribute('position');
  const vertCount = posAttr.count;
  const colors = new Float32Array(vertCount * 3);

  // 12 classic icosahedron vertex directions (patch centers)
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const rawDirs = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];
  const centers = rawDirs.map((d) => new THREE.Vector3(d[0], d[1], d[2]).normalize());

  const triCenter = new THREE.Vector3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const colWhite = new THREE.Color(0xf2efe6);
  const colBlack = new THREE.Color(0x191b20);

  for (let i = 0; i < vertCount; i += 3) {
    vA.fromBufferAttribute(posAttr, i);
    vB.fromBufferAttribute(posAttr, i + 1);
    vC.fromBufferAttribute(posAttr, i + 2);
    triCenter.copy(vA).add(vB).add(vC).divideScalar(3).normalize();

    let maxDot = -1;
    for (let c = 0; c < centers.length; c++) {
      const d = triCenter.dot(centers[c]);
      if (d > maxDot) maxDot = d;
    }

    const col = maxDot > 0.905 ? colBlack : colWhite;
    for (let k = 0; k < 3; k++) {
      const idx = (i + k) * 3;
      colors[idx] = col.r;
      colors[idx + 1] = col.g;
      colors[idx + 2] = col.b;
    }
  }

  base.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  base.computeVertexNormals();
  return base;
}

/**
 * PacificBeachLife
 *
 * Brings golden-hour California beach life exclusively to `pacifica_bowl` outside
 * the `[-32, 32] x [-22, 22]` concrete deck (clear of the Lifeguard Tower and all 20 palms):
 *  - Vignette A: 5 shoreline strollers & wet-sand joggers (couple + 3 solo walkers/joggers)
 *  - Vignette B: 3 wetsuit/rashguard surfers carrying sculpted 3D surfboards down to the ocean
 *  - Vignette C: 4 beach soccer players in an animated 2-vs-2 East Beach kickabout with bouncing ball
 *  - Vignette D: 4 cheering Venice Boardwalk spectators along the North promenade (2 on mobile)
 *
 * Uses a single lazily-loaded MakeHuman character GLB (`models/skater.glb`) cloned via
 * `SkeletonUtils.clone`, customized per beachgoer, and animated at 60 FPS with zero per-frame allocations.
 * Strictly active only when `parkId === 'pacifica_bowl'`; zero load/runtime cost on Munich parks.
 */
export class PacificBeachLife {
  private readonly isMobile = isIOSOrMobileDevice();
  private readonly rootGroup = new THREE.Group();
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly rigMaterials: THREE.Material[] = [];
  private readonly materialCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly clonedSkins: THREE.Skeleton[] = [];
  private baseGltfScene: THREE.Object3D | null = null;
  private modelLoadToken = 0;

  private readonly allRigs: BeachPersonRig[] = [];
  private readonly strollers: StrollerAgent[] = [];
  private readonly surfers: SurferAgent[] = [];
  private readonly soccerPlayers: SoccerPlayer[] = [];
  private readonly spectators: SpectatorAgent[] = [];

  // Shared coastal headwear, hair & accessory geometries
  private hairCrownGeo!: THREE.BufferGeometry;
  private hairFringeGeo!: THREE.BufferGeometry;
  private ponytailGeo!: THREE.BufferGeometry;
  private capCrownGeo!: THREE.BufferGeometry;
  private capBrimGeo!: THREE.BufferGeometry;
  private sunhatCrownGeo!: THREE.BufferGeometry;
  private sunhatBrimGeo!: THREE.BufferGeometry;
  private shadesLensGeo!: THREE.BufferGeometry;
  private shadesBridgeGeo!: THREE.BufferGeometry;
  private shadesArmGeo!: THREE.BufferGeometry;

  private readonly surfboardGeos = new Map<SurfboardLivery, THREE.BufferGeometry>();
  private surfboardMat!: THREE.MeshStandardMaterial;

  // Shared sun-aligned Golden-Hour ground-shadow assets (all 12 people + soccer ball)
  private shadowPlaneGeo!: THREE.PlaneGeometry;
  private shadowTexture: THREE.CanvasTexture | null = null;
  private personShadowMat!: THREE.MeshBasicMaterial;
  private ballShadowMat!: THREE.MeshBasicMaterial;

  // Soccer ball state
  private soccerBallMesh!: THREE.Mesh;
  private soccerBallShadowMesh!: THREE.Mesh;
  private readonly ballPos = new THREE.Vector3();
  private readonly ballPrevPos = new THREE.Vector3();
  private readonly ballMoveDir = new THREE.Vector3();
  private readonly ballSpinAxis = new THREE.Vector3(1, 0, 0);
  private readonly passStart = new THREE.Vector3();
  private readonly passEnd = new THREE.Vector3();
  private passFromIdx = 0;
  private passToIdx = 2;
  private passTimer = 0;
  private passDuration = 1.25;
  private passArcPeak = 1.15;
  private passHasBounce = true;
  private passSeed = 17;

  // Lazy MakeHuman GLB state
  private baseModelLoading = false;
  private baseModelLoaded = false;

  // Reusable temporaries (zero heap allocations during update)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpQuatC = new THREE.Quaternion();
  private readonly tmpLocalX = new THREE.Vector3(1, 0, 0);
  private readonly tmpShadowNorm = new THREE.Vector3();
  private readonly tmpShadowTx = new THREE.Vector3();
  private readonly tmpShadowTz = new THREE.Vector3();
  private readonly tmpShadowMat4 = new THREE.Matrix4();

  private enabled = false;
  private disposed = false;
  private elapsedSec = 0;

  constructor(private scene: THREE.Scene) {
    this.rootGroup.name = 'PacificBeachLifeRoot';
    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);

    this.initSharedAssets();
    this.buildVignetteStrollers();
    this.buildVignetteSurfers();
    this.buildVignetteSoccer();
    this.buildVignetteSpectators();

    // Prime initial world positions & soccer pass on sand
    this.updateInternal(0.016);
  }

  /**
   * Triggers an enthusiastic group cheer from the North Boardwalk spectators
   * (e.g. on big bowl airs or trick combos), with staggered reactions and smooth
   * easing back into relaxed Venice Beach spectator idle.
   */
  public triggerSpectatorCheer(durationSec = 2.6): void {
    if (this.disposed || !Number.isFinite(durationSec) || durationSec <= 0) {
      return;
    }
    const safeDuration = Math.min(durationSec, 12.0);
    const fadeOutSec = Math.min(0.48, safeDuration * 0.32);

    for (let i = 0; i < this.spectators.length; i++) {
      const sp = this.spectators[i];
      if (sp.cheerRemaining > 0.05) {
        // Extend active cheer smoothly without snapping arm-pump rhythm
        sp.cheerRemaining = Math.max(sp.cheerRemaining, safeDuration);
        sp.cheerFadeOutSec = Math.max(sp.cheerFadeOutSec, fadeOutSec);
      } else {
        sp.cheerPendingDelay = sp.staggerDelay;
        sp.cheerRemaining = safeDuration;
        sp.cheerFadeOutSec = fadeOutSec;
        sp.cheerAnimTime = 0;
      }
    }
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled !== this.enabled) {
      this.enabled = enabled;
      this.rootGroup.visible = enabled;
    }
    if (enabled) {
      if (!this.baseModelLoaded && !this.baseModelLoading) {
        void this.loadSharedMakeHumanBase();
      }
    } else if (this.isMobile) {
      // Free cloned skeletons, bone textures, and base MakeHuman GLB VRAM when leaving Pacifica on iOS/mobile
      this.releaseMakeHumanResources();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public update(dt: number, currentParkId?: string): void {
    if (this.disposed) return;

    const parkMatches = currentParkId === undefined || currentParkId === 'pacifica_bowl';
    if (!this.enabled || !parkMatches) {
      if (this.rootGroup.visible) {
        this.rootGroup.visible = false;
      }
      return;
    }

    if (!this.rootGroup.visible) {
      this.rootGroup.visible = true;
    }

    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    if (clampedDt <= 0) return;

    this.updateInternal(clampedDt);
  }

  private releaseMakeHumanResources(): void {
    this.modelLoadToken++;
    this.baseModelLoading = false;
    this.baseModelLoaded = false;

    for (const skel of this.clonedSkins) {
      skel.dispose();
    }
    this.clonedSkins.length = 0;

    for (const rig of this.allRigs) {
      rig.root.clear();
      rig.skeleton = null;
      rig.ponytailMount = null;
      rig.spectatorFingers = null;
      rig.hopOffset = 0;
    }

    for (const mat of this.rigMaterials) {
      mat.dispose();
    }
    this.rigMaterials.length = 0;

    if (this.baseGltfScene) {
      this.disposeObjectHierarchy(this.baseGltfScene);
      this.baseGltfScene = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootGroup.visible = false;
    this.scene.remove(this.rootGroup);

    this.releaseMakeHumanResources();

    for (const geo of this.trackedGeometries) {
      geo.dispose();
    }
    this.trackedGeometries.length = 0;

    for (const mat of this.trackedMaterials) {
      mat.dispose();
    }
    this.trackedMaterials.length = 0;
    this.materialCache.clear();
    this.surfboardGeos.clear();

    if (this.shadowTexture) {
      this.shadowTexture.dispose();
      this.shadowTexture = null;
    }

    this.allRigs.length = 0;
    this.strollers.length = 0;
    this.surfers.length = 0;
    this.soccerPlayers.length = 0;
    this.spectators.length = 0;
  }

  private disposeObjectHierarchy(root: THREE.Object3D): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        if (mesh.geometry) geos.add(mesh.geometry);
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
          (mesh as THREE.SkinnedMesh).skeleton?.dispose();
        }
        const meshMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of meshMats) {
          if (!m) continue;
          mats.add(m);
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) texs.add(std.map);
          if (std.normalMap) texs.add(std.normalMap);
          if (std.roughnessMap) texs.add(std.roughnessMap);
          if (std.metalnessMap) texs.add(std.metalnessMap);
          if (std.aoMap) texs.add(std.aoMap);
          if (std.emissiveMap) texs.add(std.emissiveMap);
          if (std.alphaMap) texs.add(std.alphaMap);
          if (std.lightMap) texs.add(std.lightMap);
        }
      }
    });

    for (const geo of geos) geo.dispose();
    for (const tex of texs) tex.dispose();
    for (const mat of mats) mat.dispose();
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.trackedGeometries.push(geo);
    return geo;
  }

  private getMaterial(hex: number, roughness = 0.78, metalness = 0.03): THREE.MeshStandardMaterial {
    const key = `${hex}_${roughness.toFixed(2)}_${metalness.toFixed(2)}`;
    const existing = this.materialCache.get(key);
    if (existing) return existing;

    const mat = new THREE.MeshStandardMaterial({
      color: hex,
      roughness,
      metalness,
    });
    this.materialCache.set(key, mat);
    this.trackedMaterials.push(mat);
    return mat;
  }

  private initSharedAssets(): void {
    // Coastal hair & headwear geometries attached directly to MakeHuman `head` bone
    this.hairCrownGeo = this.trackGeo(new THREE.SphereGeometry(0.114, 16, 12));
    this.hairFringeGeo = this.trackGeo(new THREE.SphereGeometry(0.094, 14, 10));
    this.ponytailGeo = this.trackGeo(
      createLoftedGeometry(
        [
          { y: -0.15, rx: 0.022, rz: 0.022, cz: -0.028 },
          { y: -0.06, rx: 0.044, rz: 0.044, cz: -0.016 },
          { y: 0.02, rx: 0.032, rz: 0.032, cz: 0 },
        ],
        8
      )
    );

    this.capCrownGeo = this.trackGeo(
      new THREE.SphereGeometry(0.108, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.52)
    );
    this.capCrownGeo.scale(0.95, 0.94, 1.06);
    this.capBrimGeo = this.trackGeo(
      new THREE.CylinderGeometry(
        0.102,
        0.110,
        0.014,
        14,
        1,
        false,
        -Math.PI * 0.36,
        Math.PI * 0.72
      )
    );

    this.sunhatCrownGeo = this.trackGeo(new THREE.CylinderGeometry(0.092, 0.112, 0.088, 14));
    this.sunhatBrimGeo = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.255, 0.014, 18));

    this.shadesLensGeo = this.trackGeo(new THREE.BoxGeometry(0.042, 0.026, 0.008));
    this.shadesBridgeGeo = this.trackGeo(new THREE.BoxGeometry(0.022, 0.006, 0.008));
    this.shadesArmGeo = this.trackGeo(new THREE.BoxGeometry(0.005, 0.005, 0.088));

    this.surfboardMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.04,
    });
    this.trackedMaterials.push(this.surfboardMat);

    this.surfboardGeos.set(
      'turquoise_stripe',
      this.trackGeo(createSurfboardGeometry('turquoise_stripe'))
    );
    this.surfboardGeos.set(
      'sunset_orange',
      this.trackGeo(createSurfboardGeometry('sunset_orange'))
    );
    this.surfboardGeos.set(
      'yellow_red_longboard',
      this.trackGeo(createSurfboardGeometry('yellow_red_longboard'))
    );

    // Shared procedural 128x128 radial-gradient ground-shadow texture & materials
    this.shadowPlaneGeo = this.trackGeo(new THREE.PlaneGeometry(1, 1));
    this.shadowPlaneGeo.rotateX(-Math.PI / 2);

    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const ctx = shadowCanvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0.0, 'rgba(18, 22, 36, 0.56)');
      grad.addColorStop(0.38, 'rgba(18, 22, 36, 0.40)');
      grad.addColorStop(0.70, 'rgba(18, 22, 36, 0.14)');
      grad.addColorStop(1.0, 'rgba(18, 22, 36, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    this.shadowTexture = new THREE.CanvasTexture(shadowCanvas);
    this.shadowTexture.colorSpace = THREE.SRGBColorSpace;

    this.personShadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.trackedMaterials.push(this.personShadowMat);

    this.ballShadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.trackedMaterials.push(this.ballShadowMat);
  }

  private createPersonSlot(appearance: FigureAppearance, seed: number): BeachPersonRig {
    const root = new THREE.Group();
    this.rootGroup.add(root);

    const contactShadow = new THREE.Mesh(this.shadowPlaneGeo, this.personShadowMat);
    contactShadow.castShadow = false;
    contactShadow.receiveShadow = false;
    this.rootGroup.add(contactShadow);

    const bodyShadow = new THREE.Mesh(this.shadowPlaneGeo, this.personShadowMat);
    bodyShadow.castShadow = false;
    bodyShadow.receiveShadow = false;
    this.rootGroup.add(bodyShadow);

    const rig: BeachPersonRig = {
      root,
      contactShadow,
      bodyShadow,
      appearance,
      heightScale: appearance.targetHeightM / BASE_MODEL_HEIGHT_M,
      hasSurfboard: Boolean(appearance.surfboard),
      isSpectator: false,
      skeleton: null,
      ponytailMount: null,
      spectatorFingers: null,
      worldX: 0,
      worldZ: 0,
      yaw: 0,
      hopOffset: 0,
      separationX: 0,
      separationZ: 0,
      seed,
    };
    this.allRigs.push(rig);
    return rig;
  }

  private async loadSharedMakeHumanBase(): Promise<void> {
    const token = ++this.modelLoadToken;
    this.baseModelLoading = true;
    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(resolveAssetUrl('models/skater.glb'));

      if (this.disposed || token !== this.modelLoadToken) {
        this.disposeObjectHierarchy(gltf.scene);
        return;
      }

      const baseScene = gltf.scene;
      baseScene.position.set(0, 0, 0);
      baseScene.rotation.set(0, 0, 0);
      baseScene.scale.set(1, 1, 1);

      // Strip skateboard meshes once from the shared base scene and dispose them immediately
      const toRemove: THREE.Object3D[] = [];
      baseScene.traverse((child) => {
        if (isSkateboardNode(child.name)) {
          toRemove.push(child);
        }
      });
      for (const obj of toRemove) {
        obj.removeFromParent();
        this.disposeObjectHierarchy(obj);
      }

      baseScene.updateMatrixWorld(true);
      this.baseGltfScene = baseScene;

      for (let i = 0; i < this.allRigs.length; i++) {
        this.instantiateMakeHumanRig(this.allRigs[i], baseScene);
      }

      this.baseModelLoaded = true;
      this.updateInternal(0.001);
    } catch (err) {
      console.warn('[PacificBeachLife] Failed to load MakeHuman GLB:', err);
    } finally {
      if (token === this.modelLoadToken) {
        this.baseModelLoading = false;
      }
    }
  }

  private instantiateMakeHumanRig(rig: BeachPersonRig, baseScene: THREE.Object3D): void {
    const modelRoot = SkeletonUtils.clone(baseScene);
    const s = rig.heightScale;

    // Reset rig.root to identity while precomputing bone-local axes so axis vectors
    // are strictly in rig.root local space regardless of initial path yaw.
    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);

    // Bind-pose character faces -X and soles sit at y = 0.162.
    // Rotate +PI/2 around Y so character faces +Z in rig.root space, and drop soles to y = 0.
    modelRoot.rotation.set(0, Math.PI / 2, 0);
    modelRoot.scale.setScalar(s);
    modelRoot.position.set(0, -BASE_MODEL_SOLE_Y * s, 0);
    rig.root.add(modelRoot);

    const bonesByName: Record<string, THREE.Bone> = {};
    modelRoot.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
          const skinned = mesh as THREE.SkinnedMesh;
          skinned.frustumCulled = false;
          if (skinned.skeleton) {
            this.clonedSkins.push(skinned.skeleton);
          }
        }
        this.customizeBeachMesh(rig.appearance, mesh);
      } else if ((child as THREE.Bone).isBone) {
        const bone = child as THREE.Bone;
        bonesByName[bone.name] = bone;
      }
    });

    rig.root.updateMatrixWorld(true);

    const makeCtrl = (name: string): MakeHumanBoneCtrl | null => {
      const bone = bonesByName[name];
      if (!bone) return null;
      bone.getWorldQuaternion(this.tmpQuatA);
      this.tmpQuatB.copy(this.tmpQuatA).invert();
      return {
        bone,
        restQuat: bone.quaternion.clone(),
        ax: new THREE.Vector3(1, 0, 0).applyQuaternion(this.tmpQuatB).normalize(),
        ay: new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQuatB).normalize(),
        az: new THREE.Vector3(0, 0, 1).applyQuaternion(this.tmpQuatB).normalize(),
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
    const upperarmR = makeCtrl('upperarm_r');
    const lowerarmR = makeCtrl('lowerarm_r');

    if (
      pelvis &&
      spine1 &&
      spine2 &&
      neck &&
      head &&
      thighL &&
      calfL &&
      footL &&
      thighR &&
      calfR &&
      footR &&
      upperarmL &&
      lowerarmL &&
      upperarmR &&
      lowerarmR
    ) {
      const pelvisUpLocal = new THREE.Vector3(0, 1, 0);
      if (pelvis.bone.parent) {
        pelvis.bone.parent.getWorldQuaternion(this.tmpQuatA);
        this.tmpQuatA.invert();
        pelvisUpLocal.applyQuaternion(this.tmpQuatA).normalize();
      }

      rig.skeleton = {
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
        upperarmR,
        lowerarmR,
        pelvisRestPos: pelvis.bone.position.clone(),
        pelvisUpLocal,
      };

      this.attachHeadgearAndHair(rig, head.bone);

      if (rig.appearance.surfboard) {
        this.attachSurfboardMount(rig, spine2.bone);
        // Gently curl right-hand fingers around surfboard rail once at setup
        const handR = bonesByName['hand_r'];
        if (handR) {
          handR.traverse((f) => {
            if (f !== handR && (f as THREE.Bone).isBone) {
              f.rotateX(0.32);
            }
          });
        }
      }

      if (rig.isSpectator) {
        const fingers: SpectatorFingerBone[] = [];
        const collectHandFingers = (handBone: THREE.Bone | undefined) => {
          if (!handBone) return;
          handBone.traverse((child) => {
            if (child === handBone || !(child as THREE.Bone).isBone) return;
            const name = child.name;
            const isThumb = name.startsWith('thumb_');
            const isPinky = name.startsWith('pinky_');
            if (
              isThumb ||
              isPinky ||
              name.startsWith('index_') ||
              name.startsWith('middle_') ||
              name.startsWith('ring_')
            ) {
              fingers.push({
                bone: child as THREE.Bone,
                restQuat: child.quaternion.clone(),
                isShakaExt: isThumb || isPinky,
                isThumb,
              });
            }
          });
        };
        collectHandFingers(bonesByName['hand_l']);
        collectHandFingers(bonesByName['hand_r']);
        rig.spectatorFingers = fingers;
      }
    }
  }

  private customizeBeachMesh(appearance: FigureAppearance, mesh: THREE.Mesh): void {
    // Hide winter beanie and heavy skate hoodie collar across all sunny California beachgoers
    if (
      mesh.name === 'SkaterBeanie' ||
      mesh.name === 'SkaterBeanieCuff' ||
      mesh.name === 'SkaterHood'
    ) {
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }

    // Small facial details (eyes, eyebrows, eyelashes) skip shadow pass for rock-solid 60 FPS
    if (
      mesh.name === 'Skater_eyebrow001' ||
      mesh.name === 'Skater_eyelashes01' ||
      mesh.name === 'Skater_low-poly'
    ) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }

    // All 12 distant beach-life MakeHuman meshes use sun-aligned procedural ground shadows
    // (zero double shadows inside ±42m and saves 12 skinned-mesh shadow-pass draw calls)
    mesh.castShadow = false;
    mesh.receiveShadow = false;

    if (!mesh.material) return;
    const isArray = Array.isArray(mesh.material);
    const srcMats: THREE.Material[] = isArray
      ? (mesh.material as THREE.Material[])
      : [mesh.material as THREE.Material];
    const clonedMats = srcMats.map((m) => {
      const c = m.clone();
      this.rigMaterials.push(c);
      return c;
    });
    mesh.material = isArray ? clonedMats : clonedMats[0];

    for (const rawMat of clonedMats) {
      const mat = rawMat as THREE.MeshStandardMaterial;
      if (!mat) continue;

      if (mat.name === 'Human.body') {
        mat.color.setHex(appearance.skinTintHex);
        mat.roughness = 0.72;
        mat.metalness = 0.02;
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.male_casualsuit02') {
        this.applyBeachOutfitShader(mat, appearance);
        mat.roughness = appearance.outfitStyle === 'wetsuit' ? 0.56 : 0.82;
        mat.metalness = appearance.outfitStyle === 'wetsuit' ? 0.06 : 0.02;
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.shoes06') {
        mat.color.setHex(appearance.shoeHex);
        mat.roughness = appearance.outfitStyle === 'wetsuit' ? 0.64 : 0.74;
        mat.needsUpdate = true;
      } else if (mat.name === 'SkaterShoeSole') {
        mat.color.setHex(appearance.soleHex);
        mat.roughness = 0.78;
        mat.needsUpdate = true;
      } else if (mat.name === 'SkaterShoeFoxing') {
        mat.color.setHex(
          appearance.outfitStyle === 'wetsuit' ? appearance.shoeHex : appearance.soleHex
        );
        mat.roughness = 0.72;
        mat.needsUpdate = true;
      }
    }
  }

  /**
   * Customizes `Human.male_casualsuit02` in bind-pose space into varied summer California beachwear
   * (tank tops, t-shirts, boardshorts, sundress, 2-vs-2 soccer kits, and wetsuits) with exposed
   * forearms, calves, and open scoop necklines seamlessly matching the character's exact skin tone.
   *
   * All 12 clones share ONE compiled WebGLProgram (`PacificBeachOutfit_v1`) via `customProgramCacheKey`.
   */
  private applyBeachOutfitShader(
    mat: THREE.MeshStandardMaterial,
    appearance: FigureAppearance
  ): void {
    const topCol = new THREE.Color(appearance.topHex);
    const bottomCol = new THREE.Color(appearance.bottomHex);
    const accentCol = new THREE.Color(appearance.accentHex);
    const skinCol = new THREE.Color(BASE_SKIN_HEX).multiply(new THREE.Color(appearance.skinTintHex));
    const styleCode =
      appearance.outfitStyle === 'wetsuit'
        ? 1.0
        : appearance.outfitStyle === 'soccer'
          ? 2.0
          : appearance.outfitStyle === 'sundress'
            ? 3.0
            : 0.0;

    mat.customProgramCacheKey = () => 'PacificBeachOutfit_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTopColor = { value: topCol };
      shader.uniforms.uBottomColor = { value: bottomCol };
      shader.uniforms.uAccentColor = { value: accentCol };
      shader.uniforms.uSkinColor = { value: skinCol };
      shader.uniforms.uSleeveCutoffZ = { value: appearance.sleeveCutoffZ };
      shader.uniforms.uShortsCutoffY = { value: appearance.shortsCutoffY };
      shader.uniforms.uNeckOpen = { value: appearance.neckOpen ? 1.0 : 0.0 };
      shader.uniforms.uStyleMode = { value: styleCode };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 vOutfitRestPos;\n`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\nvOutfitRestPos = position;\n`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vOutfitRestPos;
uniform vec3 uTopColor;
uniform vec3 uBottomColor;
uniform vec3 uAccentColor;
uniform vec3 uSkinColor;
uniform float uSleeveCutoffZ;
uniform float uShortsCutoffY;
uniform float uNeckOpen;
uniform float uStyleMode;
`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
float fabricLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
// Suppress the circular Munich chest emblem from the source hoodie texture while keeping natural cloth folds
float chestLogoDist = length(vec2(vOutfitRestPos.z, vOutfitRestPos.y - 1.38));
float inChestLogo = step(vOutfitRestPos.x, -0.04) * (1.0 - smoothstep(0.09, 0.14, chestLogoDist));
float cleanLuma = mix(min(fabricLuma, 0.21), 0.165, inChestLogo);
float fabricShade = clamp(0.86 + (cleanLuma - 0.15) * 0.95, 0.76, 1.05);
float skinShade = mix(1.0, fabricShade, 0.10);

float isTop = smoothstep(1.09, 1.13, vOutfitRestPos.y);
vec3 clothCol = mix(uBottomColor, uTopColor, isTop);

if (uStyleMode > 0.5 && uStyleMode < 1.5) {
  // Wetsuit / spring rashguard shoulder & chest panel + collar trim
  float yoke = smoothstep(1.48, 1.54, vOutfitRestPos.y) * smoothstep(0.08, 0.18, abs(vOutfitRestPos.z));
  float collarBand = smoothstep(1.62, 1.65, vOutfitRestPos.y);
  clothCol = mix(clothCol, uAccentColor, clamp(yoke * 0.85 + collarBand * 0.7, 0.0, 1.0));
} else if (uStyleMode >= 1.5 && uStyleMode < 2.5) {
  // 2-vs-2 Beach Soccer athletic chest band + shorts side stripe
  float chestBand = smoothstep(0.032, 0.01, abs(vOutfitRestPos.y - 1.38)) * step(1.22, vOutfitRestPos.y);
  float shortSide = (1.0 - isTop) * (1.0 - smoothstep(0.015, 0.035, abs(vOutfitRestPos.x + 0.03)));
  clothCol = mix(clothCol, uAccentColor, clamp(chestBand * 0.92 + shortSide * 0.72, 0.0, 1.0));
} else if (uStyleMode >= 2.5) {
  // Coastal romper / dress top with braided waist sash
  float belt = smoothstep(0.025, 0.008, abs(vOutfitRestPos.y - 1.12));
  clothCol = mix(clothCol, uAccentColor, belt * 0.88);
} else {
  // Casual beach tee / shorts trim
  float hemLine = smoothstep(0.020, 0.005, abs(vOutfitRestPos.y - 1.13));
  clothCol = mix(clothCol, uAccentColor, hemLine * 0.55);
}

float isArmSkin = step(1.24, vOutfitRestPos.y) * smoothstep(uSleeveCutoffZ - 0.012, uSleeveCutoffZ + 0.012, abs(vOutfitRestPos.z));
float isLegSkin = step(0.02, uShortsCutoffY) * (1.0 - smoothstep(uShortsCutoffY - 0.012, uShortsCutoffY + 0.012, vOutfitRestPos.y)) * step(vOutfitRestPos.y, 1.08);
float neckDist = length(vec2(vOutfitRestPos.z / 0.105, (vOutfitRestPos.y - 1.65) / 0.12));
float isNeckSkin = step(0.5, uNeckOpen) * (1.0 - smoothstep(0.74, 0.95, neckDist)) * smoothstep(0.01, -0.05, vOutfitRestPos.x);
float skinMask = clamp(max(max(isArmSkin, isLegSkin), isNeckSkin), 0.0, 1.0);

vec3 finalFabric = clothCol * fabricShade;
vec3 finalSkin = uSkinColor * skinShade;
diffuseColor.rgb = mix(finalFabric, finalSkin, skinMask);
`
        );
    };
  }

  private attachHeadgearAndHair(rig: BeachPersonRig, headBone: THREE.Bone): void {
    const app = rig.appearance;
    const hairMat = this.getMaterial(app.hairHex, 0.82, 0.02);

    // Sculpted natural hair covering crown, temples & hairline (no exposed bald scalp)
    const hair = new THREE.Mesh(this.hairCrownGeo, hairMat);
    hair.position.set(0, 0.062, -0.010);
    hair.scale.set(0.96, 0.96, 1.01);
    hair.castShadow = false;
    hair.receiveShadow = false;
    headBone.add(hair);

    if (app.headgear === 'short_hair' || app.headgear === 'ponytail') {
      const fringe = new THREE.Mesh(this.hairFringeGeo, hairMat);
      fringe.position.set(0, 0.098, 0.022);
      fringe.scale.set(0.95, 0.54, 0.88);
      fringe.rotation.x = 0.16;
      fringe.castShadow = false;
      fringe.receiveShadow = false;
      headBone.add(fringe);
    }

    if (app.headgear === 'ponytail') {
      const mount = new THREE.Group();
      mount.position.set(0, 0.05, -0.105);
      mount.rotation.x = 0.28;
      headBone.add(mount);

      const tail = new THREE.Mesh(this.ponytailGeo, hairMat);
      tail.castShadow = false;
      tail.receiveShadow = false;
      mount.add(tail);
      rig.ponytailMount = mount;
    } else if (app.headgear === 'cap') {
      const capMat = this.getMaterial(app.accentHex, 0.78, 0.03);
      const crown = new THREE.Mesh(this.capCrownGeo, capMat);
      crown.position.set(0, 0.072, -0.004);
      crown.castShadow = false;
      crown.receiveShadow = false;

      const brim = new THREE.Mesh(this.capBrimGeo, capMat);
      brim.position.set(0, 0.078, 0.068);
      brim.rotation.x = 0.14;
      brim.castShadow = false;
      brim.receiveShadow = false;
      headBone.add(crown, brim);
    } else if (app.headgear === 'sunhat') {
      const strawMat = this.getMaterial(0xd9be8a, 0.86, 0.01);
      const ribbonMat = this.getMaterial(app.accentHex, 0.76, 0.02);

      const crown = new THREE.Mesh(this.sunhatCrownGeo, strawMat);
      crown.position.set(0, 0.132, -0.006);
      crown.castShadow = false;
      crown.receiveShadow = false;

      const ribbon = new THREE.Mesh(this.sunhatCrownGeo, ribbonMat);
      ribbon.scale.set(1.04, 0.24, 1.04);
      ribbon.position.set(0, 0.102, -0.006);
      ribbon.castShadow = false;
      ribbon.receiveShadow = false;

      const brim = new THREE.Mesh(this.sunhatBrimGeo, strawMat);
      brim.position.set(0, 0.094, -0.004);
      brim.rotation.x = -0.06;
      brim.castShadow = false;
      brim.receiveShadow = false;

      headBone.add(crown, ribbon, brim);
    }

    if (app.sunglasses) {
      const frameMat = this.getMaterial(0x181c22, 0.35, 0.35);
      const lensMat = this.getMaterial(0x090d14, 0.12, 0.75);

      const glassesGroup = new THREE.Group();
      glassesGroup.position.set(0, 0.026, 0.104);
      headBone.add(glassesGroup);

      const lensL = new THREE.Mesh(this.shadesLensGeo, lensMat);
      lensL.position.set(0.027, 0, 0);
      const lensR = new THREE.Mesh(this.shadesLensGeo, lensMat);
      lensR.position.set(-0.027, 0, 0);
      const bridge = new THREE.Mesh(this.shadesBridgeGeo, frameMat);
      bridge.position.set(0, 0.008, 0);
      const armL = new THREE.Mesh(this.shadesArmGeo, frameMat);
      armL.position.set(0.052, 0.006, -0.044);
      const armR = new THREE.Mesh(this.shadesArmGeo, frameMat);
      armR.position.set(-0.052, 0.006, -0.044);

      glassesGroup.add(lensL, lensR, bridge, armL, armR);
    }
  }

  private attachSurfboardMount(rig: BeachPersonRig, spine2Bone: THREE.Bone): void {
    const livery = rig.appearance.surfboard;
    if (!livery) return;
    const boardGeo = this.surfboardGeos.get(livery);
    if (!boardGeo) return;

    // Align boardMount upright with rig.root (+X, +Y, +Z) inside spine_02
    spine2Bone.getWorldQuaternion(this.tmpQuatA);
    const boardMount = new THREE.Group();
    boardMount.quaternion.copy(this.tmpQuatA).invert();
    spine2Bone.add(boardMount);

    const boardMesh = new THREE.Mesh(boardGeo, this.surfboardMat);
    // Tucked snugly between right ribcage (-0.18) and cradled right forearm/hand (-0.29..-0.31)
    boardMesh.position.set(-0.264, -0.015, 0.14);
    boardMesh.rotation.order = 'YXZ';
    boardMesh.rotation.z = -Math.PI * 0.45;
    boardMesh.rotation.x = -0.15;
    boardMesh.rotation.y = 0.04;
    boardMesh.castShadow = false;
    boardMesh.receiveShadow = false;
    boardMount.add(boardMesh);
  }

  private applyBoneAngles(
    ctrl: MakeHumanBoneCtrl,
    rx: number,
    ry: number,
    rz: number
  ): void {
    const q = ctrl.bone.quaternion;
    q.copy(ctrl.restQuat);
    if (rx !== 0) {
      this.tmpQuatA.setFromAxisAngle(ctrl.ax, rx);
      q.multiply(this.tmpQuatA);
    }
    if (ry !== 0) {
      this.tmpQuatA.setFromAxisAngle(ctrl.ay, ry);
      q.multiply(this.tmpQuatA);
    }
    if (rz !== 0) {
      this.tmpQuatA.setFromAxisAngle(ctrl.az, rz);
      q.multiply(this.tmpQuatA);
    }
  }

  private applyPelvisOffset(
    sk: MakeHumanSkeletonRig,
    deltaY: number,
    rx: number,
    ry: number,
    rz: number
  ): void {
    sk.pelvis.bone.position
      .copy(sk.pelvisRestPos)
      .addScaledVector(sk.pelvisUpLocal, deltaY);
    this.applyBoneAngles(sk.pelvis, rx, ry, rz);
  }

  private buildVignetteStrollers(): void {
    // 1. Strolling couple walking side-by-side along the south surf edge (z ≈ 26.3..27.15m, x ∈ [-31.0, 66.0])
    const coupleCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-29.5, 0, 27.1),
        new THREE.Vector3(-8.0, 0, 27.15),
        new THREE.Vector3(16.0, 0, 27.1),
        new THREE.Vector3(42.0, 0, 27.05),
        new THREE.Vector3(64.5, 0, 27.0),
        new THREE.Vector3(66.0, 0, 26.65),
        new THREE.Vector3(64.5, 0, 26.3),
        new THREE.Vector3(42.0, 0, 26.35),
        new THREE.Vector3(16.0, 0, 26.4),
        new THREE.Vector3(-8.0, 0, 26.4),
        new THREE.Vector3(-29.5, 0, 26.35),
        new THREE.Vector3(-31.0, 0, 26.72),
      ],
      true,
      'centripetal'
    );

    const partnerA = this.createPersonSlot(
      {
        targetHeightM: 1.82,
        skinTintHex: 0xf4dcc8,
        topHex: 0xf4f1e8,
        bottomHex: 0x1d405c,
        hairHex: 0x2e2119,
        shoeHex: 0xc8a472,
        soleHex: 0xf2efe6,
        accentHex: 0x1f7f8c,
        sleeveCutoffZ: 0.31,
        shortsCutoffY: 0.74,
        neckOpen: true,
        outfitStyle: 'casual',
        headgear: 'cap',
        sunglasses: true,
      },
      1.1
    );
    const partnerB = this.createPersonSlot(
      {
        targetHeightM: 1.69,
        skinTintHex: 0xffe6d2,
        topHex: 0xe66f58,
        bottomHex: 0xf4efe4,
        hairHex: 0x5c371f,
        shoeHex: 0xd9be8a,
        soleHex: 0xe8dcc2,
        accentHex: 0x1f7f8c,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.78,
        neckOpen: true,
        outfitStyle: 'sundress',
        headgear: 'sunhat',
        sunglasses: true,
      },
      2.3
    );

    this.strollers.push({
      rigs: [partnerA, partnerB],
      sideOffsets: [-0.41, 0.41],
      curve: coupleCurve,
      curveLen: coupleCurve.getLength(),
      progress: 0.22,
      speed: 1.15,
      isJogger: false,
      stridePhase: 0.4,
    });

    if (this.isMobile) return;

    // 2. Solo Beachcomber along lower surf-edge sand lane (z ≈ 25.95..26.6m, x ∈ [-30.0, 63.0])
    const walkerCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-28.5, 0, 26.5),
        new THREE.Vector3(-6.0, 0, 26.6),
        new THREE.Vector3(18.0, 0, 26.55),
        new THREE.Vector3(44.0, 0, 26.45),
        new THREE.Vector3(62.5, 0, 26.35),
        new THREE.Vector3(63.0, 0, 25.95),
        new THREE.Vector3(40.0, 0, 25.95),
        new THREE.Vector3(14.0, 0, 26.0),
        new THREE.Vector3(-12.0, 0, 26.0),
        new THREE.Vector3(-30.0, 0, 26.15),
      ],
      true,
      'centripetal'
    );
    const walkerRig = this.createPersonSlot(
      {
        targetHeightM: 1.77,
        skinTintHex: 0x9b6446,
        topHex: 0xf2c852,
        bottomHex: 0x207b88,
        hairHex: 0x191514,
        shoeHex: 0x3b3d44,
        soleHex: 0xe8e4da,
        accentHex: 0x164e63,
        sleeveCutoffZ: 0.31,
        shortsCutoffY: 0.74,
        neckOpen: true,
        outfitStyle: 'casual',
        headgear: 'short_hair',
      },
      3.7
    );
    this.strollers.push({
      rigs: [walkerRig],
      sideOffsets: [0],
      curve: walkerCurve,
      curveLen: walkerCurve.getLength(),
      progress: 0.08,
      speed: 1.28,
      isJogger: false,
      stridePhase: 1.6,
    });

    // 3. Wet-Sand Shoreline Jogger right along the shimmering surf wash (z ≈ 27.3..27.8m, x ∈ [-31.5, 68.0])
    const joggerCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(66.5, 0, 27.75),
        new THREE.Vector3(40.0, 0, 27.75),
        new THREE.Vector3(12.0, 0, 27.8),
        new THREE.Vector3(-16.0, 0, 27.75),
        new THREE.Vector3(-30.8, 0, 27.65),
        new THREE.Vector3(-31.5, 0, 27.35),
        new THREE.Vector3(-16.0, 0, 27.3),
        new THREE.Vector3(12.0, 0, 27.35),
        new THREE.Vector3(42.0, 0, 27.35),
        new THREE.Vector3(68.0, 0, 27.55),
      ],
      true,
      'centripetal'
    );
    const joggerRig = this.createPersonSlot(
      {
        targetHeightM: 1.72,
        skinTintHex: 0xffebd8,
        topHex: 0x1a7f8c,
        bottomHex: 0x232a36,
        hairHex: 0x422a19,
        shoeHex: 0xf2f0ea,
        soleHex: 0x22d3ee,
        accentHex: 0x38bdf8,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.80,
        neckOpen: true,
        outfitStyle: 'casual',
        headgear: 'ponytail',
      },
      5.1
    );
    this.strollers.push({
      rigs: [joggerRig],
      sideOffsets: [0],
      curve: joggerCurve,
      curveLen: joggerCurve.getLength(),
      progress: 0.18,
      speed: 2.65,
      isJogger: true,
      stridePhase: 0.9,
    });

    // 4. Full-Beach Stroller spanning far West to East surf edge (z ≈ 26.05..27.0m, x ∈ [-68.0, 60.0]),
    // curving cleanly behind the Lifeguard Tower (-36.8, 26.5) & SW palms
    const westEastCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-68.0, 0, 27.0),
        new THREE.Vector3(-56.0, 0, 26.9),
        new THREE.Vector3(-47.5, 0, 26.1),
        new THREE.Vector3(-44.8, 0, 22.6),
        new THREE.Vector3(-36.8, 0, 21.3),
        new THREE.Vector3(-31.2, 0, 24.8),
        new THREE.Vector3(-18.0, 0, 26.8),
        new THREE.Vector3(10.0, 0, 26.9),
        new THREE.Vector3(38.0, 0, 26.8),
        new THREE.Vector3(59.5, 0, 26.75),
        new THREE.Vector3(60.0, 0, 26.15),
        new THREE.Vector3(38.0, 0, 26.05),
        new THREE.Vector3(10.0, 0, 26.15),
        new THREE.Vector3(-18.0, 0, 26.05),
        new THREE.Vector3(-31.5, 0, 24.4),
        new THREE.Vector3(-36.8, 0, 21.1),
        new THREE.Vector3(-45.0, 0, 22.4),
        new THREE.Vector3(-47.8, 0, 25.8),
        new THREE.Vector3(-57.0, 0, 26.2),
        new THREE.Vector3(-68.0, 0, 26.35),
      ],
      true,
      'centripetal'
    );
    const westWalkerRig = this.createPersonSlot(
      {
        targetHeightM: 1.79,
        skinTintHex: 0xd9ad8a,
        topHex: 0x203b58,
        bottomHex: 0xe8d9b8,
        hairHex: 0x221b17,
        shoeHex: 0x997950,
        soleHex: 0xf0ece0,
        accentHex: 0xe66f58,
        sleeveCutoffZ: 0.31,
        shortsCutoffY: 0.75,
        neckOpen: true,
        outfitStyle: 'casual',
        headgear: 'cap',
        sunglasses: true,
      },
      6.4
    );
    this.strollers.push({
      rigs: [westWalkerRig],
      sideOffsets: [0],
      curve: westEastCurve,
      curveLen: westEastCurve.getLength(),
      progress: 0.34,
      speed: 1.32,
      isJogger: false,
      stridePhase: 2.2,
    });
  }

  private buildVignetteSurfers(): void {
    // Surfer 1: Wide East Beach Flank (x ∈ [45.5, 47.5], z ∈ [11.5, 27.6], clear of palms & soccer circle at 52.0, 15.5)
    const eastCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(47.2, 0, 11.5),
        new THREE.Vector3(47.5, 0, 20.0),
        new THREE.Vector3(46.8, 0, 27.6), // Ocean shoreline gaze stop
        new THREE.Vector3(45.5, 0, 22.8),
        new THREE.Vector3(46.0, 0, 14.8),
      ],
      true,
      'centripetal'
    );
    const surfer1 = this.createPersonSlot(
      {
        targetHeightM: 1.84,
        skinTintHex: 0xf5d6bc,
        topHex: 0x242832,
        bottomHex: 0x1b7f8d,
        hairHex: 0x6a4728,
        shoeHex: 0x1c2028,
        soleHex: 0x11151b,
        accentHex: 0x23a2b0,
        sleeveCutoffZ: 1.0,
        shortsCutoffY: 0.74,
        neckOpen: false,
        outfitStyle: 'wetsuit',
        headgear: 'short_hair',
        surfboard: 'turquoise_stripe',
      },
      8.1
    );
    this.surfers.push({
      rig: surfer1,
      curve: eastCurve,
      curveLen: eastCurve.getLength(),
      progress: 0.24,
      speed: 1.18,
      pauseU: 0.44,
      pauseDuration: 4.5,
      pauseTimer: 0,
      isPaused: false,
      gazeYaw: 0.12,
      gazeBlend: 0,
      stridePhase: 0.3,
    });

    if (this.isMobile) return;

    // Surfer 2: Far West Beach Flank (x ∈ [-54.5, -52.5], z ∈ [12.5, 27.5], well clear west of Lifeguard Tower & SW palms)
    const westCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-52.8, 0, 12.5),
        new THREE.Vector3(-52.5, 0, 20.6),
        new THREE.Vector3(-53.2, 0, 27.5), // Ocean shoreline gaze stop
        new THREE.Vector3(-54.5, 0, 22.4),
        new THREE.Vector3(-54.0, 0, 15.0),
      ],
      true,
      'centripetal'
    );
    const surfer2 = this.createPersonSlot(
      {
        targetHeightM: 1.80,
        skinTintHex: 0xa16747,
        topHex: 0x1e242d,
        bottomHex: 0xe6be4a,
        hairHex: 0x181515,
        shoeHex: 0x1e232b,
        soleHex: 0x12151a,
        accentHex: 0xd9563b,
        sleeveCutoffZ: 0.34,
        shortsCutoffY: 0.73,
        neckOpen: false,
        outfitStyle: 'wetsuit',
        headgear: 'short_hair',
        sunglasses: true,
        surfboard: 'yellow_red_longboard',
      },
      9.4
    );
    this.surfers.push({
      rig: surfer2,
      curve: westCurve,
      curveLen: westCurve.getLength(),
      progress: 0.32,
      speed: 1.1,
      pauseU: 0.45,
      pauseDuration: 5.0,
      pauseTimer: 0,
      isPaused: false,
      gazeYaw: -0.1,
      gazeBlend: 0,
      stridePhase: 1.4,
    });

    // Surfer 3: Far East-South Flank (x ∈ [40.5, 43.0], z ∈ [18.5, 27.7], clear of concrete deck corner & palms)
    const seCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(42.8, 0, 18.5),
        new THREE.Vector3(41.9, 0, 23.4),
        new THREE.Vector3(41.4, 0, 27.7), // Ocean shoreline gaze stop
        new THREE.Vector3(40.5, 0, 24.0),
        new THREE.Vector3(41.2, 0, 19.2),
      ],
      true,
      'centripetal'
    );
    const surfer3 = this.createPersonSlot(
      {
        targetHeightM: 1.71,
        skinTintHex: 0xffebd6,
        topHex: 0x1c536d,
        bottomHex: 0xea6d49,
        hairHex: 0x452b19,
        shoeHex: 0x1c222a,
        soleHex: 0xf4f0e4,
        accentHex: 0xf4f0e4,
        sleeveCutoffZ: 1.0,
        shortsCutoffY: 0.76,
        neckOpen: false,
        outfitStyle: 'wetsuit',
        headgear: 'ponytail',
        surfboard: 'sunset_orange',
      },
      10.8
    );
    this.surfers.push({
      rig: surfer3,
      curve: seCurve,
      curveLen: seCurve.getLength(),
      progress: 0.14,
      speed: 1.08,
      pauseU: 0.46,
      pauseDuration: 4.2,
      pauseTimer: 0,
      isPaused: false,
      gazeYaw: 0.05,
      gazeBlend: 0,
      stridePhase: 2.1,
    });
  }

  private buildVignetteSoccer(): void {
    // Contrasting 2-vs-2 summer beach-soccer kits:
    // Team Coral-Orange (players 0 & 2) vs Team Turquoise-Blue (players 1 & 3)
    const playerAppearances: FigureAppearance[] = [
      {
        targetHeightM: 1.81,
        skinTintHex: 0xf4d3b6,
        topHex: 0xf05d3b,
        bottomHex: 0x1c2d42,
        hairHex: 0x261a14,
        shoeHex: 0xf2efe8,
        soleHex: 0xf05d3b,
        accentHex: 0xfaf6ec,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.78,
        neckOpen: true,
        outfitStyle: 'soccer',
        headgear: 'short_hair',
      },
      {
        targetHeightM: 1.76,
        skinTintHex: 0x9c6244,
        topHex: 0x1394a3,
        bottomHex: 0x1e242d,
        hairHex: 0x161414,
        shoeHex: 0x1e2025,
        soleHex: 0x1394a3,
        accentHex: 0xfaf6ec,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.78,
        neckOpen: true,
        outfitStyle: 'soccer',
        headgear: 'cap',
      },
      {
        targetHeightM: 1.78,
        skinTintHex: 0xffe7d2,
        topHex: 0xf05d3b,
        bottomHex: 0x1c2d42,
        hairHex: 0x704b27,
        shoeHex: 0xf2efe8,
        soleHex: 0x1c2d42,
        accentHex: 0xfaf6ec,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.78,
        neckOpen: true,
        outfitStyle: 'soccer',
        headgear: 'short_hair',
      },
      {
        targetHeightM: 1.70,
        skinTintHex: 0xd49d78,
        topHex: 0x1394a3,
        bottomHex: 0x1e242d,
        hairHex: 0x231915,
        shoeHex: 0xeae6dc,
        soleHex: 0x1394a3,
        accentHex: 0xfaf6ec,
        sleeveCutoffZ: 0.215,
        shortsCutoffY: 0.78,
        neckOpen: true,
        outfitStyle: 'soccer',
        headgear: 'ponytail',
      },
    ];

    const activeAppearances = this.isMobile
      ? [playerAppearances[0], playerAppearances[1], playerAppearances[3]]
      : playerAppearances;
    const playerCount = activeAppearances.length;

    for (let i = 0; i < playerCount; i++) {
      const ang = (i / playerCount) * Math.PI * 2 + 0.18;
      const ax = SOCCER_CENTER_X + Math.cos(ang) * SOCCER_RING_RADIUS;
      const az = SOCCER_CENTER_Z + Math.sin(ang) * SOCCER_RING_RADIUS;
      const rig = this.createPersonSlot(activeAppearances[i], 12 + i * 1.7);
      this.soccerPlayers.push({
        rig,
        anchorX: ax,
        anchorZ: az,
        posX: ax,
        posZ: az,
        kickTimer: 0,
        idlePhase: i * 1.5,
      });
    }

    const ballGeo = this.trackGeo(createSoccerBallGeometry(SOCCER_BALL_RADIUS));
    const ballMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.04,
    });
    this.trackedMaterials.push(ballMat);

    this.soccerBallMesh = new THREE.Mesh(ballGeo, ballMat);
    this.soccerBallMesh.castShadow = false;
    this.soccerBallMesh.receiveShadow = false;
    this.rootGroup.add(this.soccerBallMesh);

    this.soccerBallShadowMesh = new THREE.Mesh(this.shadowPlaneGeo, this.ballShadowMat);
    this.soccerBallShadowMesh.castShadow = false;
    this.soccerBallShadowMesh.receiveShadow = false;
    this.rootGroup.add(this.soccerBallShadowMesh);

    this.passFromIdx = 0;
    this.passToIdx = playerCount > 2 ? 2 : 1;
    this.beginNextSoccerPass();
  }

  private buildVignetteSpectators(): void {
    const spectatorSpecs: Array<{
      x: number;
      z: number;
      lookX: number;
      lookZ: number;
      idleStyle: SpectatorIdleStyle;
      cheerStyle: SpectatorCheerStyle;
      staggerDelay: number;
      appearance: FigureAppearance;
    }> = [
      {
        // Spectator 1: West Plaza Edge watching Deep End & NW Wave
        x: -33.8,
        z: -12.0,
        lookX: -18.0,
        lookZ: 2.0,
        idleStyle: 'one_hand_hip',
        cheerStyle: 'high_v_shaka',
        staggerDelay: 0.0,
        appearance: {
          targetHeightM: 1.81,
          skinTintHex: 0xf1d1b5,
          topHex: 0xef6c48,
          bottomHex: 0x22384f,
          hairHex: 0x2e2018,
          shoeHex: 0x1e222a,
          soleHex: 0xf2efe8,
          accentHex: 0x1993a0,
          sleeveCutoffZ: 0.24,
          shortsCutoffY: 0.74,
          neckOpen: true,
          outfitStyle: 'casual',
          headgear: 'cap',
          sunglasses: true,
        },
      },
      {
        // Spectator 2: West Plaza Edge watching West Pumptrack Berm & Rollers
        x: -33.8,
        z: -33.5,
        lookX: -16.0,
        lookZ: -33.75,
        idleStyle: 'hands_on_hips',
        cheerStyle: 'high_wave_pump',
        staggerDelay: 0.08,
        appearance: {
          targetHeightM: 1.68,
          skinTintHex: 0xffe4cc,
          topHex: 0x1aa0ad,
          bottomHex: 0xe6d4b5,
          hairHex: 0x6b4122,
          shoeHex: 0xf4f0e6,
          soleHex: 0xd99b66,
          accentHex: 0xf06543,
          sleeveCutoffZ: 0.205,
          shortsCutoffY: 0.79,
          neckOpen: true,
          outfitStyle: 'casual',
          headgear: 'sunhat',
          sunglasses: true,
        },
      },
      {
        // Spectator 3 (Desktop): East Plaza Edge near Taco Truck watching East Pumptrack Berm
        x: 33.9,
        z: -31.2,
        lookX: 20.0,
        lookZ: -33.75,
        idleStyle: 'relaxed',
        cheerStyle: 'high_v_shaka',
        staggerDelay: 0.15,
        appearance: {
          targetHeightM: 1.73,
          skinTintHex: 0xb67954,
          topHex: 0xf4c443,
          bottomHex: 0x1e2a38,
          hairHex: 0x1c1614,
          shoeHex: 0x267988,
          soleHex: 0xf3f0e8,
          accentHex: 0xe85a3c,
          sleeveCutoffZ: 0.21,
          shortsCutoffY: 0.77,
          neckOpen: true,
          outfitStyle: 'casual',
          headgear: 'ponytail',
          sunglasses: true,
        },
      },
      {
        // Spectator 4 (Desktop): East Plaza Edge watching Pumptrack North Straight & Berm
        x: 33.9,
        z: -34.0,
        lookX: 14.0,
        lookZ: -38.5,
        idleStyle: 'hands_on_hips',
        cheerStyle: 'double_fist_pump',
        staggerDelay: 0.05,
        appearance: {
          targetHeightM: 1.83,
          skinTintHex: 0xdfb28e,
          topHex: 0x52c4a8,
          bottomHex: 0x8c3b32,
          hairHex: 0x3f2c1d,
          shoeHex: 0xebdec9,
          soleHex: 0x232a32,
          accentHex: 0xf2b840,
          sleeveCutoffZ: 0.30,
          shortsCutoffY: 0.73,
          neckOpen: true,
          outfitStyle: 'casual',
          headgear: 'cap',
          sunglasses: true,
        },
      },
    ];

    const count = this.isMobile ? 2 : spectatorSpecs.length;
    for (let i = 0; i < count; i++) {
      const spec = spectatorSpecs[i];
      const rig = this.createPersonSlot(spec.appearance, 20.5 + i * 2.3);
      rig.isSpectator = true;

      const baseYaw = Math.atan2(spec.lookX - spec.x, spec.lookZ - spec.z);
      rig.worldX = spec.x;
      rig.worldZ = spec.z;
      rig.yaw = baseYaw;

      this.spectators.push({
        rig,
        x: spec.x,
        z: spec.z,
        baseYaw,
        idleStyle: spec.idleStyle,
        cheerStyle: spec.cheerStyle,
        idlePhase: i * 1.45,
        staggerDelay: spec.staggerDelay,
        cheerPendingDelay: 0,
        cheerRemaining: 0,
        cheerFadeOutSec: 0.45,
        cheerAnimTime: 0,
        cheerBlend: 0,
      });
    }
  }

  private beginNextSoccerPass(): void {
    const pFrom = this.soccerPlayers[this.passFromIdx];
    const pTo = this.soccerPlayers[this.passToIdx];

    this.passSeed = (this.passSeed * 1664525 + 1013904223) >>> 0;
    const r1 = (this.passSeed & 0xffff) / 0xffff;
    const r2 = ((this.passSeed >>> 16) & 0xffff) / 0xffff;

    const jitterX = (r1 - 0.5) * 0.42;
    const jitterZ = (r2 - 0.5) * 0.42;

    this.passStart.set(
      pFrom.posX,
      samplePacificaBeachY(pFrom.posX, pFrom.posZ) + SOCCER_BALL_RADIUS,
      pFrom.posZ
    );
    const destX = pTo.anchorX + jitterX;
    const destZ = pTo.anchorZ + jitterZ;
    this.passEnd.set(
      destX,
      samplePacificaBeachY(destX, destZ) + SOCCER_BALL_RADIUS,
      destZ
    );

    const dist = Math.hypot(destX - pFrom.posX, destZ - pFrom.posZ);
    this.passHasBounce = r1 > 0.34;
    this.passArcPeak = this.passHasBounce ? 0.95 + r2 * 0.42 : 1.45 + r2 * 0.55;
    this.passDuration = THREE.MathUtils.clamp(dist / (this.passHasBounce ? 4.4 : 3.9), 1.05, 1.55);
    this.passTimer = 0;
  }

  private updateInternal(dt: number): void {
    this.elapsedSec += dt;

    this.updateStrollers(dt);
    this.updateSurfers(dt);
    this.updateSoccer(dt);
    this.updateSpectators(dt);
    this.applyFigureSeparationAndGround(dt);
  }

  private updateStrollers(dt: number): void {
    for (let s = 0; s < this.strollers.length; s++) {
      const agent = this.strollers[s];
      agent.progress = (agent.progress + (agent.speed * dt) / agent.curveLen) % 1;
      agent.curve.getPointAt(agent.progress, this.tmpPos);
      agent.curve.getTangentAt(agent.progress, this.tmpTan);

      // Right normal in XZ (+Z forward -> right is (-tan.z, 0, tan.x))
      this.tmpSide.set(-this.tmpTan.z, 0, this.tmpTan.x).normalize();

      const strideFreq = agent.isJogger ? 9.4 : 4.7 * (agent.speed / 1.18);
      agent.stridePhase += dt * strideFreq;

      const yaw = Math.atan2(this.tmpTan.x, this.tmpTan.z);

      for (let i = 0; i < agent.rigs.length; i++) {
        const rig = agent.rigs[i];
        const offset = agent.sideOffsets[i];
        rig.worldX = this.tmpPos.x + this.tmpSide.x * offset;
        rig.worldZ = this.tmpPos.z + this.tmpSide.z * offset;
        rig.yaw = yaw;

        const phase = agent.stridePhase + i * 0.45;
        const partnerGlance =
          agent.rigs.length === 2
            ? (i === 0 ? -0.14 : 0.14) + Math.sin(this.elapsedSec * 0.7 + rig.seed) * 0.16
            : 0;

        this.applyLocomotionPose(
          rig,
          phase,
          agent.isJogger ? 1.35 : 1.0,
          0,
          agent.isJogger,
          partnerGlance
        );
      }
    }
  }

  private updateSurfers(dt: number): void {
    for (let i = 0; i < this.surfers.length; i++) {
      const s = this.surfers[i];

      if (s.isPaused) {
        s.pauseTimer += dt;
        s.gazeBlend = Math.min(1, s.gazeBlend + dt * 2.2);
        if (s.pauseTimer >= s.pauseDuration) {
          s.isPaused = false;
          s.pauseTimer = 0;
        }
      } else {
        const prevU = s.progress;
        const speedFactor = 1 - 0.65 * s.gazeBlend;
        s.progress = (s.progress + (s.speed * speedFactor * dt) / s.curveLen) % 1;
        s.gazeBlend = Math.max(0, s.gazeBlend - dt * 2.4);

        const crossedPause = prevU < s.pauseU && s.progress >= s.pauseU;
        if (crossedPause) {
          s.progress = s.pauseU;
          s.isPaused = true;
          s.pauseTimer = 0;
        } else {
          s.stridePhase += dt * 4.55 * speedFactor;
        }
      }

      s.curve.getPointAt(s.progress, this.tmpPos);
      s.curve.getTangentAt(s.progress, this.tmpTan);
      const pathYaw = Math.atan2(this.tmpTan.x, this.tmpTan.z);

      // Smoothly turn toward the Pacific Ocean (+Z) while paused at the waterline
      const yawDiff = Math.atan2(Math.sin(s.gazeYaw - pathYaw), Math.cos(s.gazeYaw - pathYaw));
      const yaw = pathYaw + yawDiff * s.gazeBlend;

      s.rig.worldX = this.tmpPos.x;
      s.rig.worldZ = this.tmpPos.z;
      s.rig.yaw = yaw;

      this.applyLocomotionPose(s.rig, s.stridePhase, 1 - s.gazeBlend, s.gazeBlend, false, 0);
    }
  }

  private updateSoccer(dt: number): void {
    const playerCount = this.soccerPlayers.length;
    this.passTimer += dt;
    if (playerCount >= 2 && this.passTimer >= this.passDuration) {
      const kickerIdx = this.passToIdx % playerCount;
      this.soccerPlayers[kickerIdx].kickTimer = 0.46;

      // Pick next target player (never self; works seamlessly for 3-player triangle or 4-player 2v2)
      this.passSeed = (this.passSeed * 1664525 + 1013904223) >>> 0;
      const step = 1 + (this.passSeed % (playerCount - 1));
      this.passFromIdx = kickerIdx;
      this.passToIdx = (kickerIdx + step) % playerCount;
      this.beginNextSoccerPass();
    }

    const u = THREE.MathUtils.clamp(this.passTimer / this.passDuration, 0, 1);

    // Parabolic trajectory with optional mid-pass ground bounce
    this.ballPrevPos.copy(this.ballPos);
    const bx = THREE.MathUtils.lerp(this.passStart.x, this.passEnd.x, u);
    const bz = THREE.MathUtils.lerp(this.passStart.z, this.passEnd.z, u);
    const groundY = samplePacificaBeachY(bx, bz) + SOCCER_BALL_RADIUS;
    const baseLineY = THREE.MathUtils.lerp(this.passStart.y, this.passEnd.y, u);

    let arcOffset = 0;
    if (this.passHasBounce) {
      const split = 0.68;
      if (u < split) {
        const t1 = u / split;
        arcOffset = 4 * this.passArcPeak * t1 * (1 - t1);
      } else {
        const t2 = (u - split) / (1 - split);
        arcOffset = 4 * (this.passArcPeak * 0.38) * t2 * (1 - t2);
      }
    } else {
      arcOffset = 4 * this.passArcPeak * u * (1 - u);
    }

    const by = Math.max(groundY, baseLineY + arcOffset);
    this.ballPos.set(bx, by, bz);
    this.soccerBallMesh.position.copy(this.ballPos);

    // Height-reactive ground shadow beneath the bouncing soccer ball
    const sandBelowBallY = groundY - SOCCER_BALL_RADIUS;
    const ballHeightAboveSand = Math.max(0, by - SOCCER_BALL_RADIUS - sandBelowBallY);
    const ballShadowX = bx + SUN_SHADOW_DIR_X * ballHeightAboveSand * 0.55;
    const ballShadowZ = bz + SUN_SHADOW_DIR_Z * ballHeightAboveSand * 0.55;
    this.alignShadowToSandSlope(
      this.soccerBallShadowMesh,
      ballShadowX,
      ballShadowZ,
      SHADOW_GROUND_OFFSET_Y
    );
    const heightFactor = THREE.MathUtils.clamp(ballHeightAboveSand / 1.8, 0, 1);
    const ballShadowDiameter = 0.44 * (1 - 0.34 * heightFactor);
    this.soccerBallShadowMesh.scale.set(ballShadowDiameter, 1, ballShadowDiameter);
    this.ballShadowMat.opacity = 1.0 - 0.52 * heightFactor;

    // Ball roll & spin perpendicular to travel velocity
    this.ballMoveDir.subVectors(this.ballPos, this.ballPrevPos);
    const stepDist = this.ballMoveDir.length();
    if (stepDist > 1e-4 && stepDist < 2.0) {
      this.ballSpinAxis.set(this.ballMoveDir.z, 0, -this.ballMoveDir.x);
      if (this.ballSpinAxis.lengthSq() > 1e-6) {
        this.ballSpinAxis.normalize();
        this.soccerBallMesh.rotateOnWorldAxis(
          this.ballSpinAxis,
          (stepDist / SOCCER_BALL_RADIUS) * 0.92
        );
      }
    }

    // Update all 4 soccer players
    for (let i = 0; i < this.soccerPlayers.length; i++) {
      const p = this.soccerPlayers[i];
      p.idlePhase += dt * 4.4;
      if (p.kickTimer > 0) {
        p.kickTimer = Math.max(0, p.kickTimer - dt);
      }

      // Receiver steps gently toward landing spot as ball approaches
      let targetX = p.anchorX;
      let targetZ = p.anchorZ;
      let windUp = 0;
      if (i === this.passToIdx && u > 0.68) {
        const approach = smoothstep5((u - 0.68) / 0.32);
        targetX = THREE.MathUtils.lerp(
          p.anchorX,
          this.passEnd.x - (this.passEnd.x - SOCCER_CENTER_X) * 0.08,
          approach * 0.65
        );
        targetZ = THREE.MathUtils.lerp(
          p.anchorZ,
          this.passEnd.z - (this.passEnd.z - SOCCER_CENTER_Z) * 0.08,
          approach * 0.65
        );
        windUp = approach;
      }

      const blend = Math.min(1, dt * 5.2);
      p.posX = THREE.MathUtils.lerp(p.posX, targetX, blend);
      p.posZ = THREE.MathUtils.lerp(p.posZ, targetZ, blend);

      p.rig.worldX = p.posX;
      p.rig.worldZ = p.posZ;
      p.rig.yaw = Math.atan2(this.ballPos.x - p.posX, this.ballPos.z - p.posZ);

      this.applySoccerPose(p.rig, p.idlePhase, windUp, p.kickTimer);
    }
  }

  private updateSpectators(dt: number): void {
    for (let i = 0; i < this.spectators.length; i++) {
      const sp = this.spectators[i];
      sp.idlePhase += dt * (1.05 + (sp.rig.seed % 0.35));

      if (sp.cheerPendingDelay > 0) {
        sp.cheerPendingDelay = Math.max(0, sp.cheerPendingDelay - dt);
      } else if (sp.cheerRemaining > 0) {
        sp.cheerRemaining = Math.max(0, sp.cheerRemaining - dt);
        sp.cheerAnimTime += dt;
      }

      let targetCheer = 0;
      if (sp.cheerPendingDelay <= 0 && sp.cheerRemaining > 0) {
        const inRamp = smoothstep5(sp.cheerAnimTime / 0.16);
        const outRamp =
          sp.cheerFadeOutSec > 1e-4 ? smoothstep5(sp.cheerRemaining / sp.cheerFadeOutSec) : 1;
        targetCheer = inRamp * outRamp;
      }

      const blendRate = targetCheer > sp.cheerBlend ? 12.0 : 5.5;
      sp.cheerBlend = THREE.MathUtils.lerp(sp.cheerBlend, targetCheer, Math.min(1, dt * blendRate));
      if (targetCheer === 0 && sp.cheerBlend < 1e-4) {
        sp.cheerBlend = 0;
      }

      sp.rig.worldX = sp.x;
      sp.rig.worldZ = sp.z;
      this.applySpectatorPose(sp);
    }
  }

  private applyLocomotionPose(
    rig: BeachPersonRig,
    phase: number,
    moveBlend: number,
    gazeBlend: number,
    isJogger: boolean,
    extraHeadYaw: number
  ): void {
    const sk = rig.skeleton;
    if (!sk) return;

    const sinP = Math.sin(phase);
    const cosP = Math.cos(phase);

    const hipAmp = (isJogger ? 0.40 : 0.32) * moveBlend;
    const kneeAmp = (isJogger ? 0.56 : 0.44) * moveBlend;

    // Legs: -rx swings forward (+Z), +rx swings backward (-Z); +rx bends knee backward (-Z)
    const leftHipDelta = -hipAmp * sinP + 0.04 * gazeBlend;
    const rightHipDelta = hipAmp * sinP - 0.04 * gazeBlend;

    const leftSwing = Math.max(0, cosP);
    const rightSwing = Math.max(0, -cosP);
    const leftKneeDelta = (kneeAmp * leftSwing + 0.05 * moveBlend) * (1 - gazeBlend);
    const rightKneeDelta = (kneeAmp * rightSwing + 0.05 * moveBlend) * (1 - gazeBlend);

    // Subtle ankle roll: heel-strike dorsiflexion & push-off plantarflexion
    const leftFootDelta =
      -(leftHipDelta + leftKneeDelta) * 0.48 - 0.10 * sinP * moveBlend;
    const rightFootDelta =
      -(rightHipDelta + rightKneeDelta) * 0.48 + 0.10 * sinP * moveBlend;

    this.applyBoneAngles(
      sk.thighL,
      LEG_REST_THIGH_RX + leftHipDelta,
      0,
      -LEG_REST_THIGH_RZ + 0.03 * gazeBlend
    );
    this.applyBoneAngles(
      sk.calfL,
      LEG_REST_CALF_RX + leftKneeDelta,
      0,
      -LEG_REST_CALF_RZ
    );
    this.applyBoneAngles(
      sk.footL,
      LEG_REST_FOOT_RX + leftFootDelta,
      0,
      LEG_REST_FOOT_RZ
    );

    this.applyBoneAngles(
      sk.thighR,
      LEG_REST_THIGH_RX + rightHipDelta,
      0,
      LEG_REST_THIGH_RZ - 0.03 * gazeBlend
    );
    this.applyBoneAngles(
      sk.calfR,
      LEG_REST_CALF_RX + rightKneeDelta,
      0,
      LEG_REST_CALF_RZ
    );
    this.applyBoneAngles(
      sk.footR,
      LEG_REST_FOOT_RX + rightFootDelta,
      0,
      -LEG_REST_FOOT_RZ
    );

    // Exact planted-foot ground constraint in pelvis local space (prevents sand floating or sinking)
    const leftRelY = computeFootMinRelY(leftHipDelta, leftKneeDelta, leftFootDelta * 0.35);
    const rightRelY = computeFootMinRelY(rightHipDelta, rightKneeDelta, rightFootDelta * 0.35);
    const pelvisBob = -MH_NEUTRAL_LEG_SPAN - Math.min(leftRelY, rightRelY);

    this.applyPelvisOffset(
      sk,
      pelvisBob,
      0,
      0.06 * moveBlend * sinP,
      0.03 * moveBlend * cosP
    );

    // Spine twist & natural forward jog/walk lean
    const spineLean =
      (isJogger ? 0.07 : 0.02) * moveBlend +
      0.018 * Math.sin(this.elapsedSec * 1.4 + rig.seed) * gazeBlend;
    const spineTwist = -0.055 * moveBlend * sinP;
    const spineSway = 0.018 * moveBlend * cosP;
    this.applyBoneAngles(sk.spine1, spineLean, spineTwist, spineSway);
    this.applyBoneAngles(sk.spine2, spineLean * 0.7, spineTwist, spineSway * 0.6);

    // Head gaze & bob stabilization
    const headYaw =
      (gazeBlend > 0.1
        ? 0.28 * Math.sin(this.elapsedSec * 0.65 + rig.seed) * gazeBlend
        : 0.08 * Math.sin(this.elapsedSec * 0.9 + rig.seed) * moveBlend) + extraHeadYaw;
    const headPitch = -0.04 * gazeBlend + (isJogger ? -0.05 : 0.0);
    this.applyBoneAngles(sk.neck, headPitch * 0.4, headYaw * 0.4, 0);
    this.applyBoneAngles(sk.head, headPitch * 0.6, headYaw * 0.6, 0);

    // Dynamic ponytail sway when jogging or walking
    if (rig.ponytailMount) {
      rig.ponytailMount.rotation.x =
        0.26 + (isJogger ? 0.22 + 0.12 * Math.abs(cosP) : 0.06 * Math.abs(cosP)) * moveBlend;
      rig.ponytailMount.rotation.z = 0.08 * sinP * moveBlend;
    }

    // Arms: counter-swinging left arm & optional cradled surfboard on right arm
    const armAmp = (isJogger ? 0.60 : 0.30) * moveBlend;
    const leftElbowBend = isJogger
      ? -0.92
      : -0.14 * Math.max(0, -sinP) * moveBlend;
    this.applyBoneAngles(
      sk.upperarmL,
      ARM_REST_UPPER_RX + armAmp * sinP,
      0,
      -ARM_REST_UPPER_RZ - 0.03 * moveBlend
    );
    this.applyBoneAngles(
      sk.lowerarmL,
      ARM_REST_LOWER_RX + leftElbowBend,
      ARM_REST_LOWER_RY,
      ARM_REST_LOWER_RZ
    );

    if (rig.hasSurfboard) {
      // Right shoulder & elbow securely cradle the tucked 3D surfboard
      const carryBounce = 0.025 * cosP * moveBlend;
      this.applyBoneAngles(
        sk.upperarmR,
        0.14 + 0.04 * sinP * moveBlend,
        0,
        0.36 + carryBounce
      );
      this.applyBoneAngles(sk.lowerarmR, -0.42, 0.65, -0.35);
    } else {
      const rightElbowBend = isJogger
        ? -0.92
        : -0.14 * Math.max(0, sinP) * moveBlend;
      this.applyBoneAngles(
        sk.upperarmR,
        ARM_REST_UPPER_RX - armAmp * sinP,
        0,
        ARM_REST_UPPER_RZ + 0.03 * moveBlend
      );
      this.applyBoneAngles(
        sk.lowerarmR,
        ARM_REST_LOWER_RX + rightElbowBend,
        -ARM_REST_LOWER_RY,
        -ARM_REST_LOWER_RZ
      );
    }
  }

  private applySoccerPose(
    rig: BeachPersonRig,
    idlePhase: number,
    windUp: number,
    kickTimer: number
  ): void {
    const sk = rig.skeleton;
    if (!sk) return;

    const toeBounce = Math.sin(idlePhase);
    let rightHipDelta = -0.05 + 0.04 * toeBounce;
    let rightKneeDelta = 0.12 + 0.06 * (0.5 + 0.5 * toeBounce);
    let leftHipDelta = 0.05 - 0.03 * toeBounce;
    let leftKneeDelta = 0.10 + 0.06 * (0.5 - 0.5 * toeBounce);
    let torsoRx = 0.05;
    let torsoRy = 0.0;
    let leftArmRx = -0.22 + 0.08 * toeBounce;
    let rightArmRx = -0.18 - 0.08 * toeBounce;

    if (kickTimer > 0) {
      // Crisp kick swing & follow-through (0.46s -> 0.0s)
      const k = 1 - kickTimer / 0.46;
      const swing =
        k < 0.36
          ? Math.sin((k / 0.36) * Math.PI * 0.5)
          : Math.cos(((k - 0.36) / 0.64) * Math.PI * 0.5);
      rightHipDelta = THREE.MathUtils.lerp(rightHipDelta, -0.84, swing);
      rightKneeDelta = THREE.MathUtils.lerp(rightKneeDelta, 0.10, swing);
      leftHipDelta = 0.14 * swing;
      leftKneeDelta = 0.22 * swing;
      torsoRx = -0.08 * swing;
      torsoRy = -0.20 * swing;
      leftArmRx = -0.65 * swing;
      rightArmRx = 0.46 * swing;
    } else if (windUp > 0.01) {
      rightHipDelta = THREE.MathUtils.lerp(rightHipDelta, 0.42, windUp);
      rightKneeDelta = THREE.MathUtils.lerp(rightKneeDelta, 0.66, windUp);
      leftHipDelta = -0.12 * windUp;
      leftKneeDelta = 0.20 * windUp;
      torsoRx = 0.08 * windUp;
      leftArmRx = -0.34 * windUp;
      rightArmRx = 0.28 * windUp;
    }

    this.applyBoneAngles(sk.thighL, LEG_REST_THIGH_RX + leftHipDelta, 0, -LEG_REST_THIGH_RZ - 0.04);
    this.applyBoneAngles(sk.calfL, LEG_REST_CALF_RX + leftKneeDelta, 0, -LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footL, LEG_REST_FOOT_RX - leftHipDelta * 0.35, 0, LEG_REST_FOOT_RZ);

    this.applyBoneAngles(sk.thighR, LEG_REST_THIGH_RX + rightHipDelta, 0, LEG_REST_THIGH_RZ + 0.04);
    this.applyBoneAngles(sk.calfR, LEG_REST_CALF_RX + rightKneeDelta, 0, LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footR, LEG_REST_FOOT_RX - rightHipDelta * 0.25, 0, -LEG_REST_FOOT_RZ);

    const leftRelY = computeFootMinRelY(leftHipDelta, leftKneeDelta);
    const rightRelY = computeFootMinRelY(rightHipDelta, rightKneeDelta);
    const pelvisBob = -MH_NEUTRAL_LEG_SPAN - Math.min(leftRelY, rightRelY);

    this.applyPelvisOffset(sk, pelvisBob, 0, torsoRy * 0.4, 0);

    this.applyBoneAngles(sk.spine1, torsoRx, torsoRy * 0.5, 0);
    this.applyBoneAngles(sk.spine2, torsoRx * 0.6, torsoRy * 0.5, 0);
    this.applyBoneAngles(sk.neck, 0.04, -torsoRy * 0.4, 0);
    this.applyBoneAngles(sk.head, 0.08, -torsoRy * 0.4, 0);

    if (rig.ponytailMount) {
      rig.ponytailMount.rotation.x = 0.28 + 0.1 * Math.abs(toeBounce);
      rig.ponytailMount.rotation.z = 0;
    }

    this.applyBoneAngles(sk.upperarmL, ARM_REST_UPPER_RX + leftArmRx, 0, -ARM_REST_UPPER_RZ - 0.12);
    this.applyBoneAngles(sk.lowerarmL, ARM_REST_LOWER_RX - 0.48, ARM_REST_LOWER_RY, ARM_REST_LOWER_RZ);

    this.applyBoneAngles(sk.upperarmR, ARM_REST_UPPER_RX + rightArmRx, 0, ARM_REST_UPPER_RZ + 0.12);
    this.applyBoneAngles(sk.lowerarmR, ARM_REST_LOWER_RX - 0.44, -ARM_REST_LOWER_RY, -ARM_REST_LOWER_RZ);
  }

  private applySpectatorPose(sp: SpectatorAgent): void {
    const rig = sp.rig;
    const sk = rig.skeleton;
    if (!sk) return;

    const cheer = sp.cheerBlend;
    const idle = 1 - cheer;

    // 1. Relaxed Venice Boardwalk idle weight shift & bowl tracking
    const tIdle = sp.idlePhase;
    const sway = Math.sin(tIdle * 0.72);
    const breath = Math.sin(tIdle * 1.65);

    const idleHipL = -0.04 + 0.025 * sway;
    const idleKneeL = 0.08 + 0.04 * (0.5 + 0.5 * sway);
    const idleHipR = -0.04 - 0.025 * sway;
    const idleKneeR = 0.08 + 0.04 * (0.5 - 0.5 * sway);

    const idleHeadYaw =
      0.22 * Math.sin(tIdle * 0.48 + rig.seed) + 0.05 * Math.sin(tIdle * 1.13);
    const idleHeadPitch = 0.045 + 0.028 * Math.max(0, Math.sin(tIdle * 0.95 + 0.4));

    // 2. Excited cheer bounce / hop on toes & rhythmic arm pumps
    const cheerFreq = 8.4 + (rig.seed % 1.4);
    const pumpPhase = sp.cheerAnimTime * cheerFreq;
    const bouncePhase = sp.cheerAnimTime * (cheerFreq * 1.08);
    const pumpWave = Math.cos(pumpPhase);
    const bounceSin = Math.sin(bouncePhase);
    const crouch = Math.max(0, -bounceSin);
    const air = Math.max(0, bounceSin);

    const cheerHip = -0.18 * crouch - 0.05 * air;
    const cheerKnee = 0.36 * crouch + 0.14 * air;
    const cheerFoot = -0.18 * crouch + 0.16 * air;
    const hopHeight = 0.075 * Math.pow(air, 0.85) * cheer;
    rig.hopOffset = hopHeight;

    const leftHipDelta = THREE.MathUtils.lerp(idleHipL, cheerHip, cheer);
    const rightHipDelta = THREE.MathUtils.lerp(idleHipR, cheerHip, cheer);
    const leftKneeDelta = THREE.MathUtils.lerp(idleKneeL, cheerKnee, cheer);
    const rightKneeDelta = THREE.MathUtils.lerp(idleKneeR, cheerKnee, cheer);
    const leftFootDelta = THREE.MathUtils.lerp(-idleHipL * 0.5, cheerFoot, cheer);
    const rightFootDelta = THREE.MathUtils.lerp(-idleHipR * 0.5, cheerFoot, cheer);

    this.applyBoneAngles(
      sk.thighL,
      LEG_REST_THIGH_RX + leftHipDelta,
      0,
      -LEG_REST_THIGH_RZ - 0.02 - 0.03 * cheer
    );
    this.applyBoneAngles(sk.calfL, LEG_REST_CALF_RX + leftKneeDelta, 0, -LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footL, LEG_REST_FOOT_RX + leftFootDelta, 0, LEG_REST_FOOT_RZ);

    this.applyBoneAngles(
      sk.thighR,
      LEG_REST_THIGH_RX + rightHipDelta,
      0,
      LEG_REST_THIGH_RZ + 0.02 + 0.03 * cheer
    );
    this.applyBoneAngles(sk.calfR, LEG_REST_CALF_RX + rightKneeDelta, 0, LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footR, LEG_REST_FOOT_RX + rightFootDelta, 0, -LEG_REST_FOOT_RZ);

    const leftRelY = computeFootMinRelY(leftHipDelta, leftKneeDelta, leftFootDelta * 0.55);
    const rightRelY = computeFootMinRelY(rightHipDelta, rightKneeDelta, rightFootDelta * 0.55);
    const pelvisBob = -MH_NEUTRAL_LEG_SPAN - Math.min(leftRelY, rightRelY) + hopHeight;

    const pelvisRy = 0.03 * sway * idle + 0.05 * Math.sin(pumpPhase * 0.5) * cheer;
    const pelvisRz = 0.028 * sway * idle + 0.035 * Math.cos(pumpPhase * 0.5) * cheer;
    this.applyPelvisOffset(sk, pelvisBob, 0, pelvisRy, pelvisRz);

    // 3. Torso, neck, head & ponytail excitement
    const torsoRx = THREE.MathUtils.lerp(
      0.015 + 0.012 * breath,
      -0.075 * (0.5 + 0.5 * pumpWave) + 0.04 * crouch,
      cheer
    );
    const torsoRy = THREE.MathUtils.lerp(-0.02 * sway, 0.055 * Math.sin(pumpPhase * 0.5), cheer);
    const torsoRz = THREE.MathUtils.lerp(-0.02 * sway, 0.042 * Math.cos(pumpPhase * 0.5), cheer);
    this.applyBoneAngles(sk.spine1, torsoRx, torsoRy * 0.55, torsoRz * 0.6);
    this.applyBoneAngles(sk.spine2, torsoRx * 0.7, torsoRy * 0.55, torsoRz * 0.5);

    const headYaw = THREE.MathUtils.lerp(idleHeadYaw, 0.10 * Math.sin(pumpPhase * 0.45), cheer);
    const headPitch = THREE.MathUtils.lerp(
      idleHeadPitch,
      -0.08 * (0.5 + 0.5 * pumpWave) + 0.04 * bounceSin,
      cheer
    );
    this.applyBoneAngles(sk.neck, headPitch * 0.4, headYaw * 0.4, 0);
    this.applyBoneAngles(sk.head, headPitch * 0.6, headYaw * 0.6, 0);

    rig.yaw =
      sp.baseYaw +
      0.035 * Math.sin(tIdle * 0.42) * idle +
      0.065 * Math.sin(pumpPhase * 0.5) * cheer;

    if (rig.ponytailMount) {
      rig.ponytailMount.rotation.x = 0.26 + 0.04 * Math.abs(sway) * idle + 0.30 * air * cheer;
      rig.ponytailMount.rotation.z =
        0.03 * sway * idle + 0.14 * Math.sin(bouncePhase * 0.5) * cheer;
    }

    // 4. Arms: relaxed idle styles blended cleanly into high skyward pumps
    let idleUpperLRx = ARM_REST_UPPER_RX + 0.02 * breath;
    let idleUpperLRy = 0;
    let idleUpperLRz = -ARM_REST_UPPER_RZ - 0.03;
    let idleLowerLRx = ARM_REST_LOWER_RX - 0.14 + 0.03 * sway;
    let idleLowerLRy = ARM_REST_LOWER_RY;
    let idleLowerLRz = ARM_REST_LOWER_RZ;

    let idleUpperRRx = ARM_REST_UPPER_RX - 0.02 * breath;
    let idleUpperRRy = 0;
    let idleUpperRRz = ARM_REST_UPPER_RZ + 0.03;
    let idleLowerRRx = ARM_REST_LOWER_RX - 0.14 - 0.03 * sway;
    let idleLowerRRy = -ARM_REST_LOWER_RY;
    let idleLowerRRz = -ARM_REST_LOWER_RZ;

    if (sp.idleStyle === 'hands_on_hips' || sp.idleStyle === 'one_hand_hip') {
      idleUpperLRx = 0.45;
      idleUpperLRy = -0.30;
      idleUpperLRz = -0.15 - 0.015 * breath;
      idleLowerLRx = -0.20;
      idleLowerLRy = -0.40;
      idleLowerLRz = -0.80;

      if (sp.idleStyle === 'hands_on_hips') {
        idleUpperRRx = 0.45;
        idleUpperRRy = 0.30;
        idleUpperRRz = 0.15 + 0.015 * breath;
        idleLowerRRx = -0.20;
        idleLowerRRy = 0.40;
        idleLowerRRz = 0.80;
      }
    }

    const phaseShiftR = sp.cheerStyle === 'high_wave_pump' ? 0.55 : 0.22;
    const waveL = 0.5 + 0.5 * pumpWave;
    const waveR = 0.5 + 0.5 * Math.cos(pumpPhase + phaseShiftR);
    const minRz = sp.cheerStyle === 'high_v_shaka' ? 1.45 : 0.95;
    const maxRz = 2.08;
    const minLoRx = sp.cheerStyle === 'high_v_shaka' ? -0.35 : -0.82;
    const maxLoRx = 0.28;

    this.applyBoneAngles(
      sk.upperarmL,
      THREE.MathUtils.lerp(idleUpperLRx, 0.04 * Math.sin(pumpPhase), cheer),
      THREE.MathUtils.lerp(idleUpperLRy, -0.34 + 0.12 * waveL, cheer),
      THREE.MathUtils.lerp(idleUpperLRz, THREE.MathUtils.lerp(minRz, maxRz, waveL), cheer)
    );
    this.applyBoneAngles(
      sk.lowerarmL,
      THREE.MathUtils.lerp(idleLowerLRx, THREE.MathUtils.lerp(minLoRx, maxLoRx, waveL), cheer),
      THREE.MathUtils.lerp(idleLowerLRy, ARM_REST_LOWER_RY, cheer),
      THREE.MathUtils.lerp(idleLowerLRz, ARM_REST_LOWER_RZ, cheer)
    );

    this.applyBoneAngles(
      sk.upperarmR,
      THREE.MathUtils.lerp(idleUpperRRx, -0.04 * Math.sin(pumpPhase + phaseShiftR), cheer),
      THREE.MathUtils.lerp(idleUpperRRy, 0.34 - 0.12 * waveR, cheer),
      THREE.MathUtils.lerp(idleUpperRRz, -THREE.MathUtils.lerp(minRz, maxRz, waveR), cheer)
    );
    this.applyBoneAngles(
      sk.lowerarmR,
      THREE.MathUtils.lerp(idleLowerRRx, THREE.MathUtils.lerp(minLoRx, maxLoRx, waveR), cheer),
      THREE.MathUtils.lerp(idleLowerRRy, -ARM_REST_LOWER_RY, cheer),
      THREE.MathUtils.lerp(idleLowerRRz, -ARM_REST_LOWER_RZ, cheer)
    );

    // 5. Shaka / Fist finger curl during cheer
    if (rig.spectatorFingers) {
      const useShaka = sp.cheerStyle === 'high_v_shaka';
      for (let f = 0; f < rig.spectatorFingers.length; f++) {
        const fb = rig.spectatorFingers[f];
        const idleCurl = fb.isThumb ? 0.12 : 0.20;
        const cheerCurl = useShaka
          ? fb.isShakaExt
            ? -0.14
            : 0.85
          : fb.isThumb
            ? 0.48
            : 0.85;
        const angle = THREE.MathUtils.lerp(idleCurl, cheerCurl, cheer);
        fb.bone.quaternion.copy(fb.restQuat);
        this.tmpQuatC.setFromAxisAngle(this.tmpLocalX, angle);
        fb.bone.quaternion.multiply(this.tmpQuatC);
      }
    }
  }

  private applyFigureSeparationAndGround(dt: number): void {
    const minSep = 1.15;
    const minSepSq = minSep * minSep;

    // Decay prior separation offsets cleanly
    const decay = Math.exp(-dt * 4.5);
    for (let i = 0; i < this.allRigs.length; i++) {
      this.allRigs[i].separationX *= decay;
      this.allRigs[i].separationZ *= decay;
    }

    // Soft pairwise repulsion (skips strolling couple partners rigs[0] & rigs[1] which walk 0.82m apart)
    const coupleRigA = this.strollers[0]?.rigs[0];
    const coupleRigB = this.strollers[0]?.rigs[1];

    for (let i = 0; i < this.allRigs.length; i++) {
      const a = this.allRigs[i];
      for (let j = i + 1; j < this.allRigs.length; j++) {
        const b = this.allRigs[j];
        if ((a === coupleRigA && b === coupleRigB) || (a === coupleRigB && b === coupleRigA)) {
          continue;
        }
        const dx = a.worldX + a.separationX - (b.worldX + b.separationX);
        const dz = a.worldZ + a.separationZ - (b.worldZ + b.separationZ);
        const dSq = dx * dx + dz * dz;
        if (dSq < minSepSq && dSq > 1e-6) {
          const dist = Math.sqrt(dSq);
          const push = (minSep - dist) * 0.5;
          const nx = dx / dist;
          const nz = dz / dist;
          a.separationX = THREE.MathUtils.clamp(a.separationX + nx * push, -0.55, 0.55);
          a.separationZ = THREE.MathUtils.clamp(a.separationZ + nz * push, -0.55, 0.55);
          b.separationX = THREE.MathUtils.clamp(b.separationX - nx * push, -0.55, 0.55);
          b.separationZ = THREE.MathUtils.clamp(b.separationZ - nz * push, -0.55, 0.55);
        }
      }
    }

    // Apply final world coordinates & exact sand elevation to every figure + sun-aligned ground shadows
    for (let i = 0; i < this.allRigs.length; i++) {
      const rig = this.allRigs[i];
      const fx = rig.worldX + rig.separationX;
      const fz = THREE.MathUtils.clamp(rig.worldZ + rig.separationZ, -75, 27.85);
      const fy = this.alignShadowToSandSlope(
        rig.contactShadow,
        fx,
        fz,
        SHADOW_GROUND_OFFSET_Y - 0.001
      );

      rig.root.position.set(fx, fy, fz);
      rig.root.rotation.y = rig.yaw;

      const hop = rig.hopOffset ?? 0;
      const widthMul = rig.hasSurfboard ? 1.25 : 1.0;
      const contactDiameter = 0.96 * Math.max(0.72, 1 - hop * 1.8);
      rig.contactShadow.scale.set(
        contactDiameter * (rig.hasSurfboard ? 1.15 : 1.0),
        1,
        contactDiameter
      );

      const bodyOffset = (1.05 + hop * 0.55) * rig.heightScale;
      const bodyLen = 2.65 * rig.heightScale;
      const bodyWidth = 0.88 * widthMul;
      const bx = fx + SUN_SHADOW_DIR_X * bodyOffset;
      const bz = fz + SUN_SHADOW_DIR_Z * bodyOffset;
      this.alignShadowToSandSlope(rig.bodyShadow, bx, bz, SHADOW_GROUND_OFFSET_Y);
      rig.bodyShadow.scale.set(bodyWidth, 1, bodyLen);
    }
  }

  /**
   * Places a ground-shadow plane on the beach sand at `(x, z)` with `+0.025m` clearance,
   * orienting its `+Z` axis along the Golden-Hour sun-shadow vector projected onto the
   * local sand slope (finite-difference normal) so there is zero clipping or floating.
   */
  private alignShadowToSandSlope(
    mesh: THREE.Mesh,
    x: number,
    z: number,
    yOffset: number
  ): number {
    const eps = 0.45;
    const groundY = samplePacificaBeachY(x, z);
    const dhdx =
      (samplePacificaBeachY(x + eps, z) - samplePacificaBeachY(x - eps, z)) / (2 * eps);
    const dhdz =
      (samplePacificaBeachY(x, z + eps) - samplePacificaBeachY(x, z - eps)) / (2 * eps);

    this.tmpShadowNorm.set(-dhdx, 1, -dhdz).normalize();
    const dotN =
      SUN_SHADOW_DIR_X * this.tmpShadowNorm.x + SUN_SHADOW_DIR_Z * this.tmpShadowNorm.z;
    this.tmpShadowTz
      .set(
        SUN_SHADOW_DIR_X - this.tmpShadowNorm.x * dotN,
        -this.tmpShadowNorm.y * dotN,
        SUN_SHADOW_DIR_Z - this.tmpShadowNorm.z * dotN
      )
      .normalize();
    this.tmpShadowTx.crossVectors(this.tmpShadowNorm, this.tmpShadowTz).normalize();

    this.tmpShadowMat4.makeBasis(this.tmpShadowTx, this.tmpShadowNorm, this.tmpShadowTz);
    mesh.quaternion.setFromRotationMatrix(this.tmpShadowMat4);
    mesh.position.set(x, groundY + yOffset, z);
    return groundY;
  }
}
