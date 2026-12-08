import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ParkSurface } from '../physics/ParkSurface';
import { ManeuverEvent } from '../physics/SurfskateController';
import { resolveAssetUrl } from '../utils/assetUrl';

export type TacoQuestPhase = 'available' | 'briefing' | 'active' | 'completed' | 'failed' | 'cooldown';

export type TacoObjectiveKind =
  | 'snap_or_carve'
  | 'pool_transfer_or_air'
  | 'air_or_ollie'
  | 'tile_slash_or_lip'
  | 'score_pts'
  | 'pump'
  | 'any_trick';

export interface TacoObjectiveView {
  id: string;
  label: string;
  current: number;
  target: number;
  completed: boolean;
  justCompleted: boolean;
}

export interface TacoQuestHUDState {
  visible: boolean;
  isBriefingOpen: boolean;
  briefingQuote: string;
  phase: TacoQuestPhase;
  challengeName: string;
  timeRemainingSec: number;
  durationSec: number;
  objectives: TacoObjectiveView[];
  rewardPts: number;
  flowBoost: number;
}

export interface TacoQuestFrameEvents {
  justOpenedBriefing: boolean;
  justStarted: boolean;
  startedChallengeName: string;
  startedSummary: string;
  justCompletedObjective: boolean;
  justCompletedQuest: boolean;
  justExpired: boolean;
  rewardPts: number;
  flowBoost: number;
}

interface TacoObjectiveDef {
  id: string;
  kind: TacoObjectiveKind;
  label: string;
  target: number;
}

interface TacoChallengeDef {
  id: string;
  name: string;
  bannerSummary: string;
  briefingQuote: string;
  objectives: TacoObjectiveDef[];
}

interface ObjectiveRuntime {
  def: TacoObjectiveDef;
  current: number;
  completed: boolean;
  flashTimer: number;
}

const CHALLENGES: TacoChallengeDef[] = [
  {
    id: 'bowl_classic',
    name: 'BOWL CLASSIC',
    bannerSummary: 'SNAP + POOL TRANSFER (30s)',
    briefingQuote:
      "Yo Shredder! Land 1× Snap / Carve & 1× Pool Transfer / Air in 30 seconds and I'll hook you up with +2,500 PTS & a Flow Boost!",
    objectives: [
      { id: 'snap1', kind: 'snap_or_carve', label: '1× Snap / Carve', target: 1 },
      { id: 'xfer1', kind: 'pool_transfer_or_air', label: '1× Pool Transfer / Air', target: 1 },
    ],
  },
  {
    id: 'spicy_flow',
    name: 'SPICY FLOW ORDER',
    bannerSummary: '2× SNAPS + AIR (30s)',
    briefingQuote:
      'Spicy order up! Pull off 2× Snaps / Carves & 1× Air / Ollie in 30 seconds and claim +2,500 PTS & a Flow Boost!',
    objectives: [
      { id: 'snap2', kind: 'snap_or_carve', label: '2× Snaps / Carves', target: 2 },
      { id: 'air1', kind: 'air_or_ollie', label: '1× Air / Ollie', target: 1 },
    ],
  },
  {
    id: 'house_special',
    name: 'PACIFICA HOUSE SPECIAL',
    bannerSummary: 'TILE SLASH + 1,000 PTS (30s)',
    briefingQuote:
      'House Special time! Hit 1× Tile Slash / Lip Trick & score 1,000+ PTS in 30 seconds to earn +2,500 PTS & a Flow Boost!',
    objectives: [
      { id: 'tile1', kind: 'tile_slash_or_lip', label: '1× Tile Slash / Lip Trick', target: 1 },
      { id: 'pts1k', kind: 'score_pts', label: 'Score 1,000+ PTS', target: 1000 },
    ],
  },
  {
    id: 'sunset_carne',
    name: 'SUNSET CARNE ASADA',
    bannerSummary: '2× PUMPS + SURF TRICK (30s)',
    briefingQuote:
      'Fresh off the grill! Chain 2× Bowl Pumps & 1× Any Surf Trick in 30 seconds and I’ll serve you +2,500 PTS & a Flow Boost!',
    objectives: [
      { id: 'pump2', kind: 'pump', label: '2× Bowl Pumps', target: 2 },
      { id: 'trick1', kind: 'any_trick', label: '1× Any Surf Trick', target: 1 },
    ],
  },
];

const QUEST_DURATION_SEC = 30.0;
const QUEST_REWARD_PTS = 2500;
const QUEST_FLOW_BOOST = 35;
const QUEST_COOLDOWN_SEC = 15.0;
const COMPLETE_HOLD_SEC = 3.2;
const FAILED_HOLD_SEC = 2.2;

// Exact Vintage Taco Truck placement from scripts/generate_pacifica_bowl.py
const TRUCK_X = 37.8;
const TRUCK_Z = -24.5;
const TRUCK_ROT_Y = THREE.MathUtils.degToRad(-82.0);
const TRUCK_COS = Math.cos(TRUCK_ROT_Y);
const TRUCK_SIN = Math.sin(TRUCK_ROT_Y);

// Serving window local center: lx = -0.55, lz = 1.08
// Ground trigger ring center in truck-local space (on skateable East Plaza apron):
const TRIGGER_LOCAL_X = -0.55;
const TRIGGER_LOCAL_Z = 4.35;
const TRIGGER_RADIUS = 5.8;

const CONFETTI_COUNT = 78;

// MakeHuman (`models/skater.glb`) bind-pose metrics & upright standing neutral offsets
const MH_BASE_SOLE_Y = 0.162;
const MH_BASE_HEIGHT_M = 1.8009;
const CHEF_TARGET_HEIGHT_M = 1.66;
const CHEF_BASE_POS_X = -0.55;
const CHEF_BASE_POS_Y = 0.21;
const CHEF_BASE_POS_Z = 0.78;
const MH_BASE_SKIN_HEX = 0xcf8e64;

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

interface MakeHumanBoneCtrl {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  ax: THREE.Vector3;
  ay: THREE.Vector3;
  az: THREE.Vector3;
}

interface ChefSkeletonRig {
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
}

interface ChefFingerBone {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  isThumb: boolean;
}

function truckLocalToWorld(lx: number, ly: number, lz: number, baseY: number, out: THREE.Vector3): THREE.Vector3 {
  out.set(
    TRUCK_X + lx * TRUCK_COS + lz * TRUCK_SIN,
    baseY + ly,
    TRUCK_Z - lx * TRUCK_SIN + lz * TRUCK_COS
  );
  return out;
}

/**
 * PacificTacoChefQuest
 *
 * Exclusive `pacifica_bowl` interactive NPC & Live Trick Quest:
 * - Animated 3D Taco Chef ("Chef Mateo") standing inside the open serving window
 *   of the Vintage Taco Truck (`Pacifica_TacoTruck`) with warm interior lighting.
 * - Diegetic pulsing golden quest beacon above the truck window + subtle glowing
 *   trigger zone ring on the East Plaza apron directly in front of the window.
 * - Live 30-second rotating "CHEF'S SPECIAL" trick quest (+2,500 PTS & +35% Flow)
 *   with celebratory two-arm chef cheer & fiesta confetti burst.
 */
export class PacificTacoChefQuest {
  private readonly root: THREE.Group;
  private readonly truckAnchor: THREE.Group;
  private readonly chefGroup: THREE.Group;
  private readonly interiorLight: THREE.PointLight;

  // Lazy-loaded MakeHuman 3D rig state for Chef Mateo
  private chefModelHolder: THREE.Group | null = null;
  private chefSkeleton: ChefSkeletonRig | null = null;
  private chefLeftFingers: ChefFingerBone[] = [];
  private spatulaGroup: THREE.Group | null = null;
  private chefClonedSkins: THREE.Skeleton[] = [];
  private chefModelLoading = false;
  private chefModelLoaded = false;
  private chefLoadToken = 0;

  // Smooth animation blend states
  private headYawCurrent = 0;
  private waveBlend = 0;
  private cheerBlend = 0;

  private readonly beaconSprite: THREE.Sprite;
  private readonly beaconTexAvailable: THREE.CanvasTexture;
  private readonly beaconTexActive: THREE.CanvasTexture;
  private readonly beaconTexComplete: THREE.CanvasTexture;
  private readonly beaconMat: THREE.SpriteMaterial;

  private readonly triggerRingGroup: THREE.Group;
  private readonly outerRingMat: THREE.MeshBasicMaterial;
  private readonly innerRingMat: THREE.MeshBasicMaterial;
  private readonly triggerFillMat: THREE.MeshBasicMaterial;

  private readonly confettiMesh: THREE.InstancedMesh;
  private readonly confettiPos: Float32Array;
  private readonly confettiVel: Float32Array;
  private readonly confettiRot: Float32Array;
  private readonly confettiRotSpeed: Float32Array;
  private readonly confettiLife: Float32Array;
  private confettiActive = false;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  private enabled = false;
  private disposed = false;
  private truckBaseY = 0;
  private truckSyncedFromMesh = false;

  private phase: TacoQuestPhase = 'available';
  private challengeIdx = 0;
  private timeRemaining = QUEST_DURATION_SEC;
  private phaseTimer = 0;
  private cheerTimer = 0;
  private animTime = 0;
  private questStartScore = 0;
  private latestTotalScore = 0;
  private objectives: ObjectiveRuntime[] = [];
  private pendingObjectiveComplete = false;
  private pendingQuestComplete = false;

  // Reused scratch objects (zero per-frame heap allocations)
  private readonly triggerWorldPos = new THREE.Vector3();
  private readonly windowWorldPos = new THREE.Vector3();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpLocalX = new THREE.Vector3(1, 0, 0);
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  private readonly frameEvents: TacoQuestFrameEvents = {
    justOpenedBriefing: false,
    justStarted: false,
    startedChallengeName: '',
    startedSummary: '',
    justCompletedObjective: false,
    justCompletedQuest: false,
    justExpired: false,
    rewardPts: QUEST_REWARD_PTS,
    flowBoost: QUEST_FLOW_BOOST,
  };

  constructor(private scene: THREE.Scene, private parkSurface: ParkSurface) {
    this.root = new THREE.Group();
    this.root.name = 'Pacifica_TacoChefQuest_Root';
    this.root.visible = false;

    this.truckAnchor = new THREE.Group();
    this.truckAnchor.name = 'Pacifica_TacoTruck_ChefAnchor';
    this.truckAnchor.position.set(TRUCK_X, this.truckBaseY, TRUCK_Z);
    this.truckAnchor.rotation.y = TRUCK_ROT_Y;
    this.root.add(this.truckAnchor);

    // 1. Warm interior window light so MakeHuman Chef Mateo is naturally & invitingly lit
    this.interiorLight = new THREE.PointLight(0xffe6b8, 2.7, 6.5, 1.4);
    this.interiorLight.position.set(-0.55, 2.04, 1.34);
    this.truckAnchor.add(this.interiorLight);

    // 2. Anchor group for the lazy-loaded MakeHuman 3D Chef Mateo inside the open serving window
    this.chefGroup = new THREE.Group();
    this.chefGroup.name = 'Chef_Mateo';
    // Counter top ly = 1.41, top window jamb ly = 2.22, awning valance lip ly = 1.92 @ z = 2.00
    // Standing at ly = 0.28 with 1.75m human height frames his apron bib, chest, arms, head & chef toque cleanly!
    this.chefGroup.position.set(CHEF_BASE_POS_X, CHEF_BASE_POS_Y, CHEF_BASE_POS_Z);
    this.truckAnchor.add(this.chefGroup);

    // 3. Diegetic floating quest beacon above the Taco Truck serving window
    this.beaconTexAvailable = this.createBeaconTexture('available');
    this.beaconTexActive = this.createBeaconTexture('active');
    this.beaconTexComplete = this.createBeaconTexture('complete');
    this.ownedTextures.push(this.beaconTexAvailable, this.beaconTexActive, this.beaconTexComplete);

    this.beaconMat = new THREE.SpriteMaterial({
      map: this.beaconTexAvailable,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.ownedMaterials.push(this.beaconMat);
    this.beaconSprite = new THREE.Sprite(this.beaconMat);
    this.beaconSprite.position.set(-0.55, 3.92, 0.72);
    this.beaconSprite.scale.set(1.32, 1.32, 1.0);
    this.truckAnchor.add(this.beaconSprite);

    // 4. Subtle glowing ground trigger zone ring in front of the serving window
    const ringParts = this.buildTriggerRing();
    this.triggerRingGroup = ringParts.group;
    this.outerRingMat = ringParts.outerMat;
    this.innerRingMat = ringParts.innerMat;
    this.triggerFillMat = ringParts.fillMat;
    this.root.add(this.triggerRingGroup);

    // 5. Festive fiesta confetti burst (InstancedMesh)
    const confettiGeo = new THREE.PlaneGeometry(0.11, 0.065);
    const confettiMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    this.ownedGeometries.push(confettiGeo);
    this.ownedMaterials.push(confettiMat);

    this.confettiMesh = new THREE.InstancedMesh(confettiGeo, confettiMat, CONFETTI_COUNT);
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.visible = false;
    const fiestaPalette = [
      new THREE.Color(0xfacc15), // Fiesta Gold
      new THREE.Color(0xf97316), // Salsa Orange
      new THREE.Color(0xef4444), // Chili Red
      new THREE.Color(0x22c55e), // Lime Green
      new THREE.Color(0x06b6d4), // Pacifica Turquoise
      new THREE.Color(0xf472b6), // Bougainvillea Pink
    ];
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      this.confettiMesh.setColorAt(i, fiestaPalette[i % fiestaPalette.length]);
    }
    if (this.confettiMesh.instanceColor) {
      this.confettiMesh.instanceColor.needsUpdate = true;
    }
    this.root.add(this.confettiMesh);

    this.confettiPos = new Float32Array(CONFETTI_COUNT * 3);
    this.confettiVel = new Float32Array(CONFETTI_COUNT * 3);
    this.confettiRot = new Float32Array(CONFETTI_COUNT * 3);
    this.confettiRotSpeed = new Float32Array(CONFETTI_COUNT * 3);
    this.confettiLife = new Float32Array(CONFETTI_COUNT);

    this.syncAnchorPositions();
    this.scene.add(this.root);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  public isChefModelLoaded(): boolean {
    return this.chefModelLoaded;
  }

  private async loadMakeHumanChef(): Promise<void> {
    if (this.chefModelLoaded || this.chefModelLoading || this.disposed) return;
    const token = ++this.chefLoadToken;
    this.chefModelLoading = true;

    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(resolveAssetUrl('models/skater.glb'));

      if (this.disposed || token !== this.chefLoadToken) {
        this.disposeObjectHierarchy(gltf.scene);
        return;
      }

      const baseScene = gltf.scene;
      baseScene.position.set(0, 0, 0);
      baseScene.rotation.set(0, 0, 0);
      baseScene.scale.set(1, 1, 1);

      // Strip skateboard meshes immediately from the loaded GLB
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
      this.instantiateMakeHumanChef(baseScene);

      // Dispose the temporary uncloned baseScene hierarchy (cloned model owns its own materials & skeleton)
      this.disposeObjectHierarchy(baseScene);

      this.chefModelLoaded = true;
      // Apply initial standing chef pose immediately
      this.updateChefAnimation(0.016, this.triggerWorldPos);
    } catch (err) {
      console.warn('[PacificTacoChefQuest] Failed to load MakeHuman Chef GLB:', err);
    } finally {
      if (token === this.chefLoadToken) {
        this.chefModelLoading = false;
      }
    }
  }

  private instantiateMakeHumanChef(baseScene: THREE.Object3D): void {
    const modelRoot = SkeletonUtils.clone(baseScene);
    const heightScale = CHEF_TARGET_HEIGHT_M / MH_BASE_HEIGHT_M;

    // Build in a detached identity holder so precomputed bone axes & prop mounts
    // are strictly in chef-local space (+X left, +Y up, +Z forward out the window).
    const holder = new THREE.Group();
    holder.name = 'Chef_Mateo_MakeHuman';

    // Bind-pose MakeHuman faces -X with soles at y = 0.162; rotate +PI/2 so he faces +Z
    modelRoot.rotation.set(0, Math.PI / 2, 0);
    modelRoot.scale.setScalar(heightScale);
    modelRoot.position.set(0, -MH_BASE_SOLE_Y * heightScale, 0);
    holder.add(modelRoot);

    const bonesByName: Record<string, THREE.Bone> = {};
    modelRoot.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
          const skinned = mesh as THREE.SkinnedMesh;
          skinned.frustumCulled = false;
          if (skinned.skeleton) {
            this.chefClonedSkins.push(skinned.skeleton);
          }
        }
        this.customizeChefMesh(mesh);
      } else if ((child as THREE.Bone).isBone) {
        const bone = child as THREE.Bone;
        bonesByName[bone.name] = bone;
      }
    });

    holder.updateMatrixWorld(true);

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
    const handL = makeCtrl('hand_l');
    const upperarmR = makeCtrl('upperarm_r');
    const lowerarmR = makeCtrl('lowerarm_r');
    const handR = makeCtrl('hand_r');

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

      this.chefSkeleton = {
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
      };

      // Attach sculpted taqueria chef accessories cleanly to the MakeHuman skeleton bones
      this.attachChefHeadAccessories(head.bone);
      if (handR) {
        this.attachChefSpatula(handR.bone, bonesByName);
      }

      // Collect left-hand fingers for open wave / fist-pump cheer
      this.chefLeftFingers = [];
      if (handL) {
        handL.bone.traverse((child) => {
          if (child === handL.bone || !(child as THREE.Bone).isBone) return;
          const n = child.name;
          if (
            n.startsWith('thumb_') ||
            n.startsWith('index_') ||
            n.startsWith('middle_') ||
            n.startsWith('ring_') ||
            n.startsWith('pinky_')
          ) {
            this.chefLeftFingers.push({
              bone: child as THREE.Bone,
              restQuat: child.quaternion.clone(),
              isThumb: n.startsWith('thumb_'),
            });
          }
        });
      }
    }

    this.chefModelHolder = holder;
    this.chefGroup.add(holder);
  }

  private customizeChefMesh(mesh: THREE.Mesh): void {
    // Hide winter beanie, skate hoodie collar, and shoes (lower body stands behind solid truck wall)
    if (
      mesh.name === 'SkaterBeanie' ||
      mesh.name === 'SkaterBeanieCuff' ||
      mesh.name === 'SkaterHood' ||
      mesh.name.toLowerCase().includes('shoe')
    ) {
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }

    if (
      mesh.name === 'Skater_eyebrow001' ||
      mesh.name === 'Skater_eyelashes01' ||
      mesh.name === 'Skater_low-poly'
    ) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }

    mesh.castShadow = false;
    mesh.receiveShadow = false;

    if (!mesh.material) return;
    const isArray = Array.isArray(mesh.material);
    const srcMats: THREE.Material[] = isArray
      ? (mesh.material as THREE.Material[])
      : [mesh.material as THREE.Material];
    const clonedMats = srcMats.map((m) => {
      const c = m.clone();
      this.ownedMaterials.push(c);
      return c;
    });
    mesh.material = isArray ? clonedMats : clonedMats[0];

    const chefSkinTint = 0xe8bfa0;

    for (const rawMat of clonedMats) {
      const mat = rawMat as THREE.MeshStandardMaterial;
      if (!mat) continue;

      if (mat.name === 'Human.body') {
        mat.color.setHex(chefSkinTint);
        mat.roughness = 0.68;
        mat.metalness = 0.02;
        mat.emissive.setHex(0x28160b);
        mat.emissiveIntensity = 0.14;
        // Clip lower legs/feet inside solid truck wall so ankles never peek beneath the chassis
        mat.customProgramCacheKey = () => 'PacificTacoChefBodyClip_v1';
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\nvarying float vChefBodyRestY;\n`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>\nvChefBodyRestY = position.y;\n`);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\nvarying float vChefBodyRestY;\n`)
            .replace('#include <map_fragment>', `#include <map_fragment>\nif (vChefBodyRestY < 0.88) discard;\n`);
        };
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.male_casualsuit02') {
        this.applyChefOutfitShader(mat, chefSkinTint);
        mat.roughness = 0.80;
        mat.metalness = 0.02;
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.shoes06') {
        mat.color.setHex(0x1f2329);
        mat.roughness = 0.76;
        mat.needsUpdate = true;
      } else if (mat.name === 'SkaterShoeSole' || mat.name === 'SkaterShoeFoxing') {
        mat.color.setHex(0x2c3038);
        mat.roughness = 0.8;
        mat.needsUpdate = true;
      }
    }
  }

  private applyChefOutfitShader(mat: THREE.MeshStandardMaterial, skinTintHex: number): void {
    const shirtCol = new THREE.Color(0x1f252f); // Crisp charcoal taqueria chef tee
    const apronCol = new THREE.Color(0xf6f3ea); // Crisp white taqueria apron bib
    const trimCol = new THREE.Color(0xdc2626); // Chili-red taqueria pocket & cuff accent
    const goldCol = new THREE.Color(0xf59e0b); // Fiesta gold piping
    const skinCol = new THREE.Color(MH_BASE_SKIN_HEX).multiply(new THREE.Color(skinTintHex));

    mat.customProgramCacheKey = () => 'PacificTacoChefOutfit_v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uShirtColor = { value: shirtCol };
      shader.uniforms.uApronColor = { value: apronCol };
      shader.uniforms.uTrimColor = { value: trimCol };
      shader.uniforms.uGoldColor = { value: goldCol };
      shader.uniforms.uSkinColor = { value: skinCol };

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vChefRestPos;\n`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvChefRestPos = position;\n`);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vChefRestPos;
uniform vec3 uShirtColor;
uniform vec3 uApronColor;
uniform vec3 uTrimColor;
uniform vec3 uGoldColor;
uniform vec3 uSkinColor;
`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
// Clip lower legs inside solid truck wall so pants/ankles never peek beneath the chassis
if (vChefRestPos.y < 0.88) discard;

float fabricLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
// Suppress source Munich chest emblem while keeping natural cloth fold shading
float chestLogoDist = length(vec2(vChefRestPos.z, vChefRestPos.y - 1.38));
float inChestLogo = step(vChefRestPos.x, -0.04) * (1.0 - smoothstep(0.09, 0.14, chestLogoDist));
float cleanLuma = mix(min(fabricLuma, 0.21), 0.165, inChestLogo);
float fabricShade = clamp(0.86 + (cleanLuma - 0.15) * 0.95, 0.76, 1.06);
float skinShade = mix(1.0, fabricShade, 0.10);

vec3 clothCol = uShirtColor;

// Short-sleeve chef tee exposing MakeHuman forearms + subtle red sleeve hem
float sleeveCutoff = 0.285;
float isArmSkin = step(1.24, vChefRestPos.y) * smoothstep(sleeveCutoff - 0.012, sleeveCutoff + 0.012, abs(vChefRestPos.z));
float sleeveHem = step(1.24, vChefRestPos.y) * (1.0 - smoothstep(0.007, 0.018, abs(abs(vChefRestPos.z) - (sleeveCutoff - 0.014))));
clothCol = mix(clothCol, uTrimColor, sleeveHem * 0.78);

// Crisp White Taqueria Apron Bib + Shoulder Straps + Red Chest Pocket (bind-pose front is -X!)
float isFront = smoothstep(0.02, -0.03, vChefRestPos.x);
float bibWidth = mix(0.155, 0.125, smoothstep(1.18, 1.53, vChefRestPos.y));
float inBib = isFront
  * (1.0 - smoothstep(bibWidth - 0.008, bibWidth + 0.008, abs(vChefRestPos.z)))
  * (1.0 - smoothstep(1.52, 1.535, vChefRestPos.y))
  * smoothstep(0.95, 0.98, vChefRestPos.y);
// Twin white apron straps going up to the collar
float inStrap = isFront
  * smoothstep(1.51, 1.525, vChefRestPos.y)
  * (1.0 - smoothstep(1.63, 1.65, vChefRestPos.y))
  * (1.0 - smoothstep(0.014, 0.022, abs(abs(vChefRestPos.z) - 0.095)));
float apronMask = clamp(max(inBib, inStrap), 0.0, 1.0);
clothCol = mix(clothCol, uApronColor, apronMask);

// Red taqueria bib top border & chest pocket with fiesta gold trim
float bibTopEdge = inBib * (1.0 - smoothstep(0.008, 0.016, abs(vChefRestPos.y - 1.515)));
float inPocket = inBib
  * (1.0 - smoothstep(0.062, 0.070, abs(vChefRestPos.z)))
  * smoothstep(1.31, 1.32, vChefRestPos.y)
  * (1.0 - smoothstep(1.385, 1.395, vChefRestPos.y));
float pocketTop = inBib
  * (1.0 - smoothstep(0.062, 0.070, abs(vChefRestPos.z)))
  * (1.0 - smoothstep(0.006, 0.012, abs(vChefRestPos.y - 1.390)));
clothCol = mix(clothCol, uTrimColor, clamp(max(bibTopEdge * 0.85, inPocket), 0.0, 1.0));
clothCol = mix(clothCol, uGoldColor, pocketTop * 0.92);

// Clean crew-neck opening matching natural MakeHuman skin tone
float neckDist = length(vec2(vChefRestPos.z / 0.078, (vChefRestPos.y - 1.645) / 0.062));
float isNeckSkin = (1.0 - smoothstep(0.76, 0.94, neckDist)) * smoothstep(0.01, -0.04, vChefRestPos.x);
float skinMask = clamp(max(isArmSkin, isNeckSkin), 0.0, 1.0);

vec3 finalFabric = clothCol * fabricShade;
vec3 finalSkin = uSkinColor * skinShade;
diffuseColor.rgb = mix(finalFabric, finalSkin, skinMask);
`
        );
    };
  }

  private attachChefHeadAccessories(headBone: THREE.Bone): void {
    const hairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e1510,
        roughness: 0.78,
        metalness: 0.02,
      })
    );
    const bandanaMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        roughness: 0.58,
        metalness: 0.03,
      })
    );
    const chefHatMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfbfaf6,
        roughness: 0.64,
        metalness: 0.02,
      })
    );
    const shadesLensMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0a0e16,
        roughness: 0.12,
        metalness: 0.78,
      })
    );
    const shadesFrameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd97706,
        roughness: 0.28,
        metalness: 0.76,
      })
    );

    // 1. Short dark hair snugly hugging temples/nape underneath the bandana (no bald scalp, no puffy sides)
    const hairCrown = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.108, 16, 12)),
      hairMat
    );
    hairCrown.position.set(0, 0.056, -0.018);
    hairCrown.scale.set(0.84, 0.84, 0.94);
    headBone.add(hairCrown);

    // 2. Cool retro aviator/wayfarer sunglasses tightly fitted to MakeHuman eyes (y=0.026, z=0.107)
    const glassesGroup = new THREE.Group();
    glassesGroup.position.set(0, 0.026, 0.107);
    headBone.add(glassesGroup);

    const lensGeo = this.trackGeo(new THREE.BoxGeometry(0.044, 0.025, 0.007));
    const rimGeo = this.trackGeo(new THREE.BoxGeometry(0.049, 0.030, 0.005));
    const bridgeGeo = this.trackGeo(new THREE.BoxGeometry(0.020, 0.006, 0.007));
    const armGeo = this.trackGeo(new THREE.BoxGeometry(0.005, 0.005, 0.090));

    for (const side of [-1, 1]) {
      const lens = new THREE.Mesh(lensGeo, shadesLensMat);
      lens.position.set(side * 0.027, 0, 0.0015);
      glassesGroup.add(lens);

      const rim = new THREE.Mesh(rimGeo, shadesFrameMat);
      rim.position.set(side * 0.027, 0, -0.0005);
      glassesGroup.add(rim);

      const arm = new THREE.Mesh(armGeo, shadesFrameMat);
      arm.position.set(side * 0.052, 0.006, -0.045);
      glassesGroup.add(arm);
    }
    const bridge = new THREE.Mesh(bridgeGeo, shadesFrameMat);
    bridge.position.set(0, 0.007, 0.001);
    glassesGroup.add(bridge);

    // 3. Classic sculpted handlebar mustache aligned tightly to the MakeHuman upper lip
    const stacheCenter = new THREE.Mesh(
      this.trackGeo(new THREE.CapsuleGeometry(0.0065, 0.016, 6, 8)),
      hairMat
    );
    stacheCenter.position.set(0, -0.018, 0.111);
    stacheCenter.rotation.z = Math.PI * 0.5;
    headBone.add(stacheCenter);

    const stacheGeo = this.trackGeo(new THREE.CapsuleGeometry(0.0065, 0.022, 6, 10));
    for (const side of [-1, 1]) {
      const stache = new THREE.Mesh(stacheGeo, hairMat);
      stache.position.set(side * 0.016, -0.021, 0.109);
      stache.rotation.z = side * -1.32;
      stache.rotation.y = side * -0.22;
      headBone.add(stache);
    }

    // 4. Red Bandana Headband wrapping firmly OVER the upper forehead (front Z ~ +0.125 > forehead +0.114)
    const bandanaBand = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.114, 0.112, 0.044, 24)),
      bandanaMat
    );
    bandanaBand.position.set(0, 0.082, 0.004);
    bandanaBand.scale.set(0.95, 1.0, 1.08);
    bandanaBand.rotation.x = -0.04;
    headBone.add(bandanaBand);

    const knot = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.018, 8, 8)),
      bandanaMat
    );
    knot.position.set(0, 0.076, -0.118);
    headBone.add(knot);

    const tailGeo = this.trackGeo(new THREE.ConeGeometry(0.015, 0.075, 8));
    for (const side of [-1, 1]) {
      const tail = new THREE.Mesh(tailGeo, bandanaMat);
      tail.position.set(side * 0.022, 0.046, -0.126);
      tail.rotation.x = -2.55;
      tail.rotation.z = side * 0.34;
      headBone.add(tail);
    }

    // 5. Crisp White Pleated Chef Toque rising cleanly ABOVE the red bandana (zero forehead clipping)
    const toqueGroup = new THREE.Group();
    toqueGroup.position.set(0, 0.098, 0.003);
    toqueGroup.rotation.x = -0.04;
    headBone.add(toqueGroup);

    const hatBand = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.110, 0.108, 0.048, 24)),
      chefHatMat
    );
    hatBand.position.set(0, 0.024, 0);
    hatBand.scale.set(0.94, 1.0, 1.07);
    toqueGroup.add(hatBand);

    const hatCrownCore = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.108, 18, 14)),
      chefHatMat
    );
    hatCrownCore.position.set(0, 0.078, 0);
    hatCrownCore.scale.set(1.06, 0.68, 1.08);
    toqueGroup.add(hatCrownCore);

    const pleatGeo = this.trackGeo(new THREE.SphereGeometry(0.058, 12, 10));
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + 0.25;
      const puff = new THREE.Mesh(pleatGeo, chefHatMat);
      puff.position.set(Math.cos(ang) * 0.066, 0.070, Math.sin(ang) * 0.068);
      puff.scale.set(1.0, 0.85, 1.0);
      toqueGroup.add(puff);
    }
  }

  private attachChefSpatula(handRBone: THREE.Bone, bonesByName: Record<string, THREE.Bone>): void {
    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.22,
        metalness: 0.88,
      })
    );
    const woodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x7c3f18,
        roughness: 0.72,
        metalness: 0.05,
      })
    );
    const tacoShellMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf2b949,
        roughness: 0.60,
        metalness: 0.02,
      })
    );
    const tacoLettuceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3eb449,
        roughness: 0.68,
      })
    );
    const tacoSalsaMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        roughness: 0.52,
      })
    );

    // Compute exact palm center in hand_r local space from wrist -> middle knuckle
    const wristWorld = new THREE.Vector3();
    const knuckleWorld = new THREE.Vector3();
    handRBone.getWorldPosition(wristWorld);
    const middleKnuckle = bonesByName['middle_01_r'];
    let palmLocal = new THREE.Vector3(0, 0.06, 0);
    if (middleKnuckle) {
      middleKnuckle.getWorldPosition(knuckleWorld);
      const palmWorld = wristWorld.clone().lerp(knuckleWorld, 0.72);
      palmLocal = handRBone.worldToLocal(palmWorld);
    }

    // Align mount upright in chef local space at bind pose, then move cleanly with hand_r
    handRBone.getWorldQuaternion(this.tmpQuatA);
    const handMount = new THREE.Group();
    handMount.name = 'Chef_SpatulaHandMount';
    handMount.position.copy(palmLocal);
    handMount.quaternion.copy(this.tmpQuatA).invert();
    handRBone.add(handMount);

    const spatulaGroup = new THREE.Group();
    spatulaGroup.name = 'Chef_SpatulaGroup';
    handMount.add(spatulaGroup);
    this.spatulaGroup = spatulaGroup;

    // Wooden handle gripped in palm
    const handle = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.013, 0.015, 0.13, 10)),
      woodMat
    );
    handle.rotation.x = Math.PI * 0.5;
    handle.position.set(0, 0, 0.03);
    spatulaGroup.add(handle);

    // Sleek stainless steel shaft & offset slotted turner blade
    const shaft = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.016, 0.006, 0.13)),
      steelMat
    );
    shaft.position.set(0, 0.008, 0.145);
    shaft.rotation.x = -0.10;
    spatulaGroup.add(shaft);

    const blade = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.095, 0.006, 0.135)),
      steelMat
    );
    blade.position.set(0, 0.016, 0.255);
    spatulaGroup.add(blade);

    // Crispy golden street taco resting cleanly on the spatula blade
    const miniTaco = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.048, 0.048, 0.034, 14, 1, false, 0, Math.PI)),
      tacoShellMat
    );
    miniTaco.rotation.z = Math.PI * 0.5;
    miniTaco.rotation.y = Math.PI * 0.5;
    miniTaco.position.set(0, 0.032, 0.262);
    spatulaGroup.add(miniTaco);

    const miniLettuce = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.072, 0.018, 0.024)),
      tacoLettuceMat
    );
    miniLettuce.position.set(0, 0.062, 0.262);
    spatulaGroup.add(miniLettuce);

    const miniSalsa = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.013, 8, 8)),
      tacoSalsaMat
    );
    miniSalsa.position.set(0.012, 0.072, 0.265);
    miniSalsa.scale.set(1.5, 0.65, 0.9);
    spatulaGroup.add(miniSalsa);

    // Curl right-hand fingers cleanly around the wooden spatula handle
    handRBone.traverse((f) => {
      if (f !== handRBone && (f as THREE.Bone).isBone) {
        const isThumb = f.name.startsWith('thumb_');
        f.rotateX(isThumb ? 0.35 : 0.72);
      }
    });
  }

  private applyBoneAngles(ctrl: MakeHumanBoneCtrl, rx: number, ry: number, rz: number): void {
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

  private createBeaconTexture(mode: 'available' | 'active' | 'complete'): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;

    // Outer soft radial glow
    const glow = ctx.createRadialGradient(cx, cy, 42, cx, cy, 122);
    if (mode === 'complete') {
      glow.addColorStop(0, 'rgba(34, 197, 94, 0.85)');
      glow.addColorStop(0.65, 'rgba(34, 197, 94, 0.28)');
      glow.addColorStop(1, 'rgba(34, 197, 94, 0.0)');
    } else if (mode === 'active') {
      glow.addColorStop(0, 'rgba(249, 115, 22, 0.78)');
      glow.addColorStop(0.65, 'rgba(251, 191, 36, 0.24)');
      glow.addColorStop(1, 'rgba(251, 191, 36, 0.0)');
    } else {
      glow.addColorStop(0, 'rgba(250, 204, 21, 0.92)');
      glow.addColorStop(0.62, 'rgba(245, 158, 11, 0.32)');
      glow.addColorStop(1, 'rgba(245, 158, 11, 0.0)');
    }
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, 122, 0, Math.PI * 2);
    ctx.fill();

    // Inner dark badge circle with crisp border
    ctx.fillStyle = mode === 'complete' ? 'rgba(6, 78, 59, 0.94)' : 'rgba(18, 16, 14, 0.92)';
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 9;
    ctx.strokeStyle = mode === 'complete' ? '#4ade80' : mode === 'active' ? '#fb923c' : '#facc15';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (mode === 'complete') {
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 104px system-ui, -apple-system, sans-serif';
      ctx.fillText('✓', cx, cy + 5);
    } else if (mode === 'active') {
      ctx.font = '88px system-ui, -apple-system, sans-serif';
      ctx.fillText('🌮', cx, cy + 4);
    } else {
      ctx.font = '76px system-ui, -apple-system, sans-serif';
      ctx.fillText('🌮', cx - 18, cy + 4);
      ctx.fillStyle = '#facc15';
      ctx.font = '900 84px system-ui, -apple-system, sans-serif';
      ctx.fillText('!', cx + 44, cy + 6);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private buildTriggerRing(): {
    group: THREE.Group;
    outerMat: THREE.MeshBasicMaterial;
    innerMat: THREE.MeshBasicMaterial;
    fillMat: THREE.MeshBasicMaterial;
  } {
    const group = new THREE.Group();
    group.name = 'Pacifica_TacoTriggerZone';

    const outerGeo = this.trackGeo(new THREE.RingGeometry(2.15, 2.42, 48));
    outerGeo.rotateX(-Math.PI * 0.5);
    const outerMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const outerMesh = new THREE.Mesh(outerGeo, outerMat);
    group.add(outerMesh);

    const innerGeo = this.trackGeo(new THREE.RingGeometry(1.55, 1.72, 48));
    innerGeo.rotateX(-Math.PI * 0.5);
    const innerMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0.52,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const innerMesh = new THREE.Mesh(innerGeo, innerMat);
    innerMesh.position.y = 0.005;
    group.add(innerMesh);

    const fillGeo = this.trackGeo(new THREE.CircleGeometry(2.15, 48));
    fillGeo.rotateX(-Math.PI * 0.5);
    const fillMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    fillMesh.position.y = -0.004;
    group.add(fillMesh);

    return { group, outerMat, innerMat, fillMat };
  }

  private syncAnchorPositions(): void {
    this.truckAnchor.position.set(TRUCK_X, this.truckBaseY, TRUCK_Z);
    truckLocalToWorld(-0.55, 1.72, 1.15, this.truckBaseY, this.windowWorldPos);
    truckLocalToWorld(TRIGGER_LOCAL_X, 0, TRIGGER_LOCAL_Z, this.truckBaseY, this.triggerWorldPos);
    const groundY = this.parkSurface.evaluateHeight(this.triggerWorldPos.x, this.triggerWorldPos.z);
    // Sample slight slope across ring diameter so the 360-degree ring sits cleanly above the apron/sand transition
    const hLeft = this.parkSurface.evaluateHeight(this.triggerWorldPos.x - 2.0, this.triggerWorldPos.z);
    const hRight = this.parkSurface.evaluateHeight(this.triggerWorldPos.x + 2.0, this.triggerWorldPos.z);
    const hBack = this.parkSurface.evaluateHeight(this.triggerWorldPos.x, this.triggerWorldPos.z - 2.0);
    const hFwd = this.parkSurface.evaluateHeight(this.triggerWorldPos.x, this.triggerWorldPos.z + 2.0);
    const maxCornerY = Math.max(groundY, 0.5 * (hLeft + hRight), 0.5 * (hBack + hFwd));
    this.triggerWorldPos.y = groundY;
    this.triggerRingGroup.position.set(this.triggerWorldPos.x, maxCornerY + 0.11, this.triggerWorldPos.z);
    this.triggerRingGroup.rotation.z = Math.atan2(hRight - hLeft, 4.0);
    this.triggerRingGroup.rotation.x = -Math.atan2(hFwd - hBack, 4.0);
  }

  private trySyncTruckHeightFromScene(): void {
    if (this.truckSyncedFromMesh) return;
    const truckObj = this.scene.getObjectByName('Pacifica_TacoTruck');
    if (!truckObj) return;
    const box = new THREE.Box3().setFromObject(truckObj);
    if (!box.isEmpty() && Number.isFinite(box.min.y)) {
      // Tires sit at truck-local ly = 0.00 (base_y in generate_pacifica_bowl.py)
      this.truckBaseY = box.min.y + 0.025;
      this.truckSyncedFromMesh = true;
      this.syncAnchorPositions();
    }
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.root.visible = enabled;
    this.interiorLight.visible = enabled;
    if (!enabled) {
      this.resetInternalState(false);
    } else {
      this.truckSyncedFromMesh = false;
      this.trySyncTruckHeightFromScene();
      this.syncAnchorPositions();
      this.resetInternalState(false);
      if (!this.chefModelLoaded && !this.chefModelLoading) {
        void this.loadMakeHumanChef();
      }
    }
  }

  public resetSession(): void {
    if (this.disposed) return;
    this.resetInternalState(false);
  }

  private resetInternalState(advanceChallenge: boolean): void {
    this.phase = 'available';
    this.timeRemaining = QUEST_DURATION_SEC;
    this.phaseTimer = 0;
    this.cheerTimer = 0;
    this.objectives = [];
    this.pendingObjectiveComplete = false;
    this.pendingQuestComplete = false;
    this.confettiActive = false;
    this.confettiMesh.visible = false;
    if (advanceChallenge) {
      this.challengeIdx = (this.challengeIdx + 1) % CHALLENGES.length;
    }
    this.beaconMat.map = this.beaconTexAvailable;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
  }

  public openBriefing(currentTotalScore: number): void {
    const def = CHALLENGES[this.challengeIdx % CHALLENGES.length];
    this.phase = 'briefing';
    this.timeRemaining = QUEST_DURATION_SEC;
    this.phaseTimer = 0;
    this.questStartScore = currentTotalScore;
    this.latestTotalScore = currentTotalScore;
    this.objectives = def.objectives.map((o) => ({
      def: o,
      current: 0,
      completed: false,
      flashTimer: 0,
    }));
    this.beaconMat.map = this.beaconTexAvailable;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
  }

  public isBriefingActive(): boolean {
    return this.enabled && this.phase === 'briefing';
  }

  /** Accepts Chef Mateo's speech-bubble briefing and starts the live 30s countdown. */
  public acceptBriefing(currentTotalScore: number): boolean {
    if (!this.enabled || this.phase !== 'briefing') return false;
    this.startChallenge(currentTotalScore);
    return true;
  }

  public startChallenge(currentTotalScore: number): void {
    const def = CHALLENGES[this.challengeIdx % CHALLENGES.length];
    this.phase = 'active';
    this.timeRemaining = QUEST_DURATION_SEC;
    this.phaseTimer = 0;
    this.questStartScore = currentTotalScore;
    this.latestTotalScore = currentTotalScore;
    this.objectives = def.objectives.map((o) => ({
      def: o,
      current: 0,
      completed: false,
      flashTimer: 0,
    }));
    this.beaconMat.map = this.beaconTexActive;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
  }

  /** Programmatic briefing helper (useful for QA / debug hooks). */
  public forceOpenBriefingForTest(currentTotalScore: number): void {
    if (!this.enabled) return;
    this.openBriefing(currentTotalScore);
  }

  /** Programmatic trigger helper (useful for QA / debug hooks). */
  public forceStartForTest(currentTotalScore: number): void {
    if (!this.enabled) return;
    this.startChallenge(currentTotalScore);
  }

  /** Programmatic completion helper (useful for QA / debug hooks). */
  public forceCompleteForTest(): void {
    if (!this.enabled || this.phase !== 'active') return;
    for (const obj of this.objectives) {
      obj.current = obj.def.target;
      obj.completed = true;
      obj.flashTimer = 0.65;
    }
    this.enterCompletedState();
  }

  private enterCompletedState(): void {
    this.phase = 'completed';
    this.phaseTimer = COMPLETE_HOLD_SEC;
    this.cheerTimer = 4.6;
    this.beaconMat.map = this.beaconTexComplete;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
    this.spawnConfettiBurst();
    this.pendingQuestComplete = true;
  }

  private spawnConfettiBurst(): void {
    this.confettiActive = true;
    this.confettiMesh.visible = true;
    truckLocalToWorld(-0.55, 2.02, 1.32, this.truckBaseY, this.tmpVec);
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const i3 = i * 3;
      this.confettiPos[i3] = this.tmpVec.x + (Math.random() - 0.5) * 1.6;
      this.confettiPos[i3 + 1] = this.tmpVec.y + (Math.random() - 0.3) * 0.5;
      this.confettiPos[i3 + 2] = this.tmpVec.z + (Math.random() - 0.5) * 1.2;

      // Burst outward toward the skatepark (-X) and upward (+Y)
      const spreadAngle = (Math.random() - 0.5) * Math.PI * 1.15;
      const outSpeed = 2.2 + Math.random() * 4.0;
      this.confettiVel[i3] = Math.sin(TRUCK_ROT_Y + spreadAngle) * outSpeed;
      this.confettiVel[i3 + 1] = 2.8 + Math.random() * 3.8;
      this.confettiVel[i3 + 2] = Math.cos(TRUCK_ROT_Y + spreadAngle) * outSpeed;

      this.confettiRot[i3] = Math.random() * Math.PI * 2;
      this.confettiRot[i3 + 1] = Math.random() * Math.PI * 2;
      this.confettiRot[i3 + 2] = Math.random() * Math.PI * 2;

      this.confettiRotSpeed[i3] = (Math.random() - 0.5) * 9;
      this.confettiRotSpeed[i3 + 1] = (Math.random() - 0.5) * 9;
      this.confettiRotSpeed[i3 + 2] = (Math.random() - 0.5) * 9;

      this.confettiLife[i] = 2.4 + Math.random() * 1.6;
    }
  }

  private incrementObjective(kind: TacoObjectiveKind, amount = 1): void {
    if (!this.enabled || this.phase !== 'active') return;
    let newlyDone = false;
    for (const obj of this.objectives) {
      if (obj.completed || obj.def.kind !== kind) continue;
      obj.current = Math.min(obj.def.target, obj.current + amount);
      if (obj.current >= obj.def.target) {
        obj.completed = true;
        obj.flashTimer = 0.75;
        newlyDone = true;
      }
    }
    if (newlyDone) {
      this.pendingObjectiveComplete = true;
      if (this.objectives.every((o) => o.completed)) {
        this.enterCompletedState();
      }
    }
  }

  public notifyManeuver(ev: ManeuverEvent): void {
    if (!this.enabled || this.phase !== 'active') return;
    const isSnapOrCarve =
      ev.trick === 'SNAP' ||
      ev.trick === 'LAYBACK' ||
      ev.trick === 'BERTSLIDE' ||
      ev.trick === 'REVERSE360';
    const isAir =
      ev.trick === 'INDYGRAB' || /\b(air|ollie|indy)\b/i.test(ev.name);

    if (ev.trick) {
      this.incrementObjective('any_trick', 1);
    }
    if (isSnapOrCarve) {
      this.incrementObjective('snap_or_carve', 1);
      this.incrementObjective('tile_slash_or_lip', 1);
    }
    if (isAir) {
      this.incrementObjective('air_or_ollie', 1);
      this.incrementObjective('pool_transfer_or_air', 1);
    }
  }

  public notifyPoolTransfer(): void {
    this.incrementObjective('pool_transfer_or_air', 1);
  }

  public notifyTileSlash(): void {
    this.incrementObjective('tile_slash_or_lip', 1);
  }

  public notifyAirLanding(airTimeSec: number): void {
    if (airTimeSec >= 0.25) {
      this.incrementObjective('air_or_ollie', 1);
      this.incrementObjective('pool_transfer_or_air', 1);
    }
  }

  public notifyPump(): void {
    this.incrementObjective('pump', 1);
  }

  public updateScoreProgress(currentTotalScore: number): void {
    this.latestTotalScore = currentTotalScore;
    if (!this.enabled || this.phase !== 'active') return;
    const gained = Math.max(0, currentTotalScore - this.questStartScore);
    let newlyDone = false;
    for (const obj of this.objectives) {
      if (obj.completed || obj.def.kind !== 'score_pts') continue;
      obj.current = Math.min(obj.def.target, gained);
      if (obj.current >= obj.def.target) {
        obj.completed = true;
        obj.flashTimer = 0.75;
        newlyDone = true;
      }
    }
    if (newlyDone) {
      this.pendingObjectiveComplete = true;
      if (this.objectives.every((o) => o.completed)) {
        this.enterCompletedState();
      }
    }
  }

  public update(
    dt: number,
    skaterPos: THREE.Vector3,
    isGameplayActive: boolean,
    isBailing: boolean,
    currentTotalScore: number
  ): TacoQuestFrameEvents {
    // Reset per-frame event flags
    this.frameEvents.justOpenedBriefing = false;
    this.frameEvents.justStarted = false;
    this.frameEvents.startedChallengeName = '';
    this.frameEvents.startedSummary = '';
    this.frameEvents.justCompletedObjective = false;
    this.frameEvents.justCompletedQuest = false;
    this.frameEvents.justExpired = false;

    if (!this.enabled || this.disposed) {
      return this.frameEvents;
    }

    this.trySyncTruckHeightFromScene();
    this.animTime += dt;
    this.latestTotalScore = currentTotalScore;

    // 1. Quest State Machine
    if (isGameplayActive) {
      const distToTrigger = Math.hypot(
        skaterPos.x - this.triggerWorldPos.x,
        skaterPos.z - this.triggerWorldPos.z
      );

      if (this.phase === 'available') {
        if (!isBailing && distToTrigger <= TRIGGER_RADIUS) {
          this.openBriefing(currentTotalScore);
          const def = CHALLENGES[this.challengeIdx % CHALLENGES.length];
          this.frameEvents.justOpenedBriefing = true;
          this.frameEvents.startedChallengeName = def.name;
          this.frameEvents.startedSummary = def.bannerSummary;
        }
      } else if (this.phase === 'briefing') {
        // Hold the 30.0s countdown paused while the player reads Chef Mateo's speech bubble!
        this.timeRemaining = QUEST_DURATION_SEC;
      } else if (this.phase === 'active') {
        this.timeRemaining = Math.max(0, this.timeRemaining - dt);
        for (const obj of this.objectives) {
          if (obj.flashTimer > 0) {
            obj.flashTimer = Math.max(0, obj.flashTimer - dt);
          }
        }
        this.updateScoreProgress(currentTotalScore);
        if (this.phase === 'active' && this.timeRemaining <= 0) {
          this.phase = 'failed';
          this.phaseTimer = FAILED_HOLD_SEC;
          this.frameEvents.justExpired = true;
          this.beaconSprite.visible = false;
        }
      } else if (this.phase === 'completed' || this.phase === 'failed') {
        this.phaseTimer -= dt;
        if (this.phaseTimer <= 0) {
          this.phase = 'cooldown';
          this.phaseTimer = QUEST_COOLDOWN_SEC;
          this.beaconSprite.visible = false;
        }
      } else if (this.phase === 'cooldown') {
        this.phaseTimer -= dt;
        if (this.phaseTimer <= 0) {
          this.resetInternalState(true);
        }
      }
    }

    // 2. Chef Mateo Animation (Idle / Approach Wave / Active / Cheer)
    this.updateChefAnimation(dt, skaterPos);

    // 3. Beacon & Trigger Ring Visuals
    this.updateBeaconAndRing();

    // 4. Fiesta Confetti Particle Update
    if (this.confettiActive) {
      this.updateConfetti(dt);
    }

    // Drain any events latched by notify*() or updateScoreProgress() during this frame
    if (this.pendingObjectiveComplete) {
      this.frameEvents.justCompletedObjective = true;
      this.pendingObjectiveComplete = false;
    }
    if (this.pendingQuestComplete) {
      this.frameEvents.justCompletedQuest = true;
      this.pendingQuestComplete = false;
    }

    return this.frameEvents;
  }

  private updateChefAnimation(dt: number, skaterPos: THREE.Vector3): void {
    const sk = this.chefSkeleton;
    if (!sk) return;

    const t = this.animTime;
    const dx = skaterPos.x - this.windowWorldPos.x;
    const dz = skaterPos.z - this.windowWorldPos.z;
    const dist = Math.hypot(dx, dz);

    // 1. Smoothly blend cheer & approach-wave states
    const isCheering = this.cheerTimer > 0;
    if (isCheering) {
      this.cheerTimer = Math.max(0, this.cheerTimer - dt);
    }
    const targetCheer = isCheering ? 1 : 0;
    this.cheerBlend += (targetCheer - this.cheerBlend) * Math.min(1, dt * 8.0);

    const wantsWave = !isCheering && dist < 17 && (this.phase === 'available' || this.phase === 'briefing');
    const targetWave = wantsWave ? 1 : 0;
    this.waveBlend += (targetWave - this.waveBlend) * Math.min(1, dt * 6.0);

    const cheer = this.cheerBlend;
    const wave = this.waveBlend * (1 - cheer);

    // 2. Natural upright standing legs behind the serving counter
    this.applyBoneAngles(sk.thighL, LEG_REST_THIGH_RX, 0, -LEG_REST_THIGH_RZ - 0.02);
    this.applyBoneAngles(sk.calfL, LEG_REST_CALF_RX, 0, -LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footL, LEG_REST_FOOT_RX, 0, LEG_REST_FOOT_RZ);
    this.applyBoneAngles(sk.thighR, LEG_REST_THIGH_RX, 0, LEG_REST_THIGH_RZ + 0.02);
    this.applyBoneAngles(sk.calfR, LEG_REST_CALF_RX, 0, LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footR, LEG_REST_FOOT_RX, 0, -LEG_REST_FOOT_RZ);

    // 3. Breathing / energetic torso sway & upbeat cheer bounce
    const energy = this.phase === 'active' ? 1.35 : 1.0;
    const breath = Math.sin(t * 2.4 * energy);
    const sway = Math.sin(t * 1.3 * energy);
    const cheerBounce = Math.abs(Math.sin(t * 8.5));

    const pelvisBob = breath * 0.008 * (1 - cheer) + cheerBounce * 0.045 * cheer;
    sk.pelvis.bone.position
      .copy(sk.pelvisRestPos)
      .addScaledVector(sk.pelvisUpLocal, pelvisBob);
    this.applyBoneAngles(
      sk.pelvis,
      0,
      sway * 0.025 * (1 - cheer) + Math.sin(t * 4.25) * 0.05 * cheer,
      sway * 0.018 * (1 - cheer) + Math.sin(t * 8.5) * 0.03 * cheer
    );

    const torsoRx = THREE.MathUtils.lerp(
      0.03 + 0.015 * breath,
      -0.05 + Math.sin(t * 8.5) * 0.04,
      cheer
    );
    const torsoRy = THREE.MathUtils.lerp(sway * 0.035, Math.sin(t * 4.25) * 0.06, cheer);
    const torsoRz = THREE.MathUtils.lerp(sway * 0.02, Math.sin(t * 8.5) * 0.04, cheer);
    this.applyBoneAngles(sk.spine1, torsoRx * 0.55, torsoRy * 0.5, torsoRz * 0.55);
    this.applyBoneAngles(sk.spine2, torsoRx * 0.45, torsoRy * 0.5, torsoRz * 0.45);

    // 4. Head & neck smoothly track skater within +-42 deg
    let targetHeadYaw = 0;
    if (dist < 28) {
      const worldAngleToSkater = Math.atan2(dx, dz);
      let relAngle = worldAngleToSkater - TRUCK_ROT_Y;
      while (relAngle > Math.PI) relAngle -= Math.PI * 2;
      while (relAngle < -Math.PI) relAngle += Math.PI * 2;
      targetHeadYaw = THREE.MathUtils.clamp(relAngle, -0.72, 0.72);
    }
    this.headYawCurrent += (targetHeadYaw - this.headYawCurrent) * Math.min(1, dt * 6.0);
    const headPitch = THREE.MathUtils.lerp(
      0.04 + Math.sin(t * 1.9) * 0.025,
      -0.06 + Math.sin(t * 11.0) * 0.05,
      cheer
    );
    this.applyBoneAngles(sk.neck, headPitch * 0.4, this.headYawCurrent * 0.4, 0);
    this.applyBoneAngles(sk.head, headPitch * 0.6, this.headYawCurrent * 0.6, 0);

    // 5. Right Arm (holds metallic spatula + golden taco proudly above stainless serving counter; pumps on cheer)
    const flipWave = Math.sin(t * 3.2 * energy);
    const idleUpperRRx = -0.82 + flipWave * 0.06;
    const idleUpperRRy = -0.18;
    const idleUpperRRz = 0.14;
    const idleLowerRRx = -0.92 - flipWave * 0.10;
    const idleLowerRRy = -0.32;
    const idleLowerRRz = -0.22;

    const cheerPumpR = 0.5 + 0.5 * Math.cos(t * 10.5 + 0.45);
    const cheerUpperRRx = -0.32;
    const cheerUpperRRy = 0.22;
    const cheerUpperRRz = -THREE.MathUtils.lerp(0.42, 0.82, cheerPumpR);
    const cheerLowerRRx = THREE.MathUtils.lerp(-0.96, -0.52, cheerPumpR);
    const cheerLowerRRy = -ARM_REST_LOWER_RY * 0.5;
    const cheerLowerRRz = -ARM_REST_LOWER_RZ * 0.4;

    this.applyBoneAngles(
      sk.upperarmR,
      THREE.MathUtils.lerp(idleUpperRRx, cheerUpperRRx, cheer),
      THREE.MathUtils.lerp(idleUpperRRy, cheerUpperRRy, cheer),
      THREE.MathUtils.lerp(idleUpperRRz, cheerUpperRRz, cheer)
    );
    this.applyBoneAngles(
      sk.lowerarmR,
      THREE.MathUtils.lerp(idleLowerRRx, cheerLowerRRx, cheer),
      THREE.MathUtils.lerp(idleLowerRRy, cheerLowerRRy, cheer),
      THREE.MathUtils.lerp(idleLowerRRz, cheerLowerRRz, cheer)
    );
    if (sk.handR) {
      this.applyBoneAngles(
        sk.handR,
        THREE.MathUtils.lerp(0.24 + Math.max(0, flipWave) * 0.12, Math.sin(t * 12) * 0.18, cheer),
        0,
        THREE.MathUtils.lerp(-0.55, 0, cheer)
      );
    }

    // 6. Left Arm (relaxed above-counter stance -> friendly high wave when skater approaches -> fist-pump on cheer)
    const activeBounce = this.phase === 'active' ? Math.sin(t * 4.2) * 0.10 : Math.sin(t * 2.0) * 0.03;
    const idleUpperLRx = -0.68 + activeBounce;
    const idleUpperLRy = 0.16;
    const idleUpperLRz = -0.22;
    const idleLowerLRx = -0.82 + activeBounce * 0.6;
    const idleLowerLRy = ARM_REST_LOWER_RY * 0.6;
    const idleLowerLRz = ARM_REST_LOWER_RZ * 0.7;

    const waveOsc = Math.sin(t * 7.2);
    const waveUpperLRx = -0.42;
    const waveUpperLRy = -0.18;
    const waveUpperLRz = 0.52 + waveOsc * 0.08;
    const waveLowerLRx = -0.92;
    const waveLowerLRy = 0.15;
    const waveLowerLRz = 0.22 + waveOsc * 0.34;

    const cheerPumpL = 0.5 + 0.5 * Math.cos(t * 10.5);
    const cheerUpperLRx = -0.32;
    const cheerUpperLRy = -0.22;
    const cheerUpperLRz = THREE.MathUtils.lerp(0.42, 0.82, cheerPumpL);
    const cheerLowerLRx = THREE.MathUtils.lerp(-0.96, -0.52, cheerPumpL);
    const cheerLowerLRy = ARM_REST_LOWER_RY * 0.5;
    const cheerLowerLRz = ARM_REST_LOWER_RZ * 0.4;

    const baseUpperLRx = THREE.MathUtils.lerp(idleUpperLRx, waveUpperLRx, wave);
    const baseUpperLRy = THREE.MathUtils.lerp(idleUpperLRy, waveUpperLRy, wave);
    const baseUpperLRz = THREE.MathUtils.lerp(idleUpperLRz, waveUpperLRz, wave);
    const baseLowerLRx = THREE.MathUtils.lerp(idleLowerLRx, waveLowerLRx, wave);
    const baseLowerLRy = THREE.MathUtils.lerp(idleLowerLRy, waveLowerLRy, wave);
    const baseLowerLRz = THREE.MathUtils.lerp(idleLowerLRz, waveLowerLRz, wave);

    this.applyBoneAngles(
      sk.upperarmL,
      THREE.MathUtils.lerp(baseUpperLRx, cheerUpperLRx, cheer),
      THREE.MathUtils.lerp(baseUpperLRy, cheerUpperLRy, cheer),
      THREE.MathUtils.lerp(baseUpperLRz, cheerUpperLRz, cheer)
    );
    this.applyBoneAngles(
      sk.lowerarmL,
      THREE.MathUtils.lerp(baseLowerLRx, cheerLowerLRx, cheer),
      THREE.MathUtils.lerp(baseLowerLRy, cheerLowerLRy, cheer),
      THREE.MathUtils.lerp(baseLowerLRz, cheerLowerLRz, cheer)
    );

    // Left hand fingers: open friendly palm during wave, pumped fist during cheer
    if (this.chefLeftFingers.length > 0) {
      for (let i = 0; i < this.chefLeftFingers.length; i++) {
        const fb = this.chefLeftFingers[i];
        const idleCurl = fb.isThumb ? 0.12 : 0.22;
        const waveCurl = fb.isThumb ? -0.05 : -0.06;
        const cheerCurl = fb.isThumb ? 0.45 : 0.85;
        const baseCurl = THREE.MathUtils.lerp(idleCurl, waveCurl, wave);
        const angle = THREE.MathUtils.lerp(baseCurl, cheerCurl, cheer);
        fb.bone.quaternion.copy(fb.restQuat);
        this.tmpQuatB.setFromAxisAngle(this.tmpLocalX, angle);
        fb.bone.quaternion.multiply(this.tmpQuatB);
      }
    }

    // Subtle secondary taco-sizzle wobble on spatula blade
    if (this.spatulaGroup) {
      this.spatulaGroup.rotation.set(
        THREE.MathUtils.lerp(0.08 + Math.max(0, flipWave) * 0.14, Math.sin(t * 14) * 0.16, cheer),
        0,
        Math.sin(t * 2.4) * 0.05
      );
    }
  }

  private updateBeaconAndRing(): void {
    const t = this.animTime;
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.8);

    if (this.beaconSprite.visible) {
      this.beaconSprite.position.y = 3.92 + Math.sin(t * 2.6) * 0.14;
      const scale = this.phase === 'available' ? 1.24 + pulse * 0.16 : 1.12 + pulse * 0.08;
      this.beaconSprite.scale.set(scale, scale, 1.0);
    }

    if (this.phase === 'available' || this.phase === 'briefing') {
      this.triggerRingGroup.visible = true;
      const ringScale = 0.96 + pulse * 0.08;
      this.triggerRingGroup.scale.set(ringScale, 1, ringScale);
      this.outerRingMat.opacity = 0.48 + pulse * 0.34;
      this.innerRingMat.opacity = 0.34 + pulse * 0.24;
      this.triggerFillMat.opacity = 0.08 + pulse * 0.07;
    } else if (this.phase === 'active' || this.phase === 'completed') {
      this.triggerRingGroup.visible = true;
      this.triggerRingGroup.scale.set(1, 1, 1);
      this.outerRingMat.opacity = 0.18;
      this.innerRingMat.opacity = 0.12;
      this.triggerFillMat.opacity = 0.03;
    } else {
      this.triggerRingGroup.visible = false;
    }
  }

  private updateConfetti(dt: number): void {
    let anyAlive = false;
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      this.confettiLife[i] -= dt;
      if (this.confettiLife[i] <= 0) {
        this.tmpScale.set(0, 0, 0);
        this.tmpMatrix.compose(this.tmpVec.set(0, -100, 0), this.tmpQuat, this.tmpScale);
        this.confettiMesh.setMatrixAt(i, this.tmpMatrix);
        continue;
      }
      anyAlive = true;
      const i3 = i * 3;
      // Gravity + gentle air drag
      this.confettiVel[i3] *= Math.max(0, 1 - dt * 1.15);
      this.confettiVel[i3 + 2] *= Math.max(0, 1 - dt * 1.15);
      this.confettiVel[i3 + 1] -= 4.8 * dt;

      this.confettiPos[i3] += this.confettiVel[i3] * dt;
      this.confettiPos[i3 + 1] += this.confettiVel[i3 + 1] * dt;
      this.confettiPos[i3 + 2] += this.confettiVel[i3 + 2] * dt;

      this.confettiRot[i3] += this.confettiRotSpeed[i3] * dt;
      this.confettiRot[i3 + 1] += this.confettiRotSpeed[i3 + 1] * dt;
      this.confettiRot[i3 + 2] += this.confettiRotSpeed[i3 + 2] * dt;

      this.tmpVec.set(this.confettiPos[i3], this.confettiPos[i3 + 1], this.confettiPos[i3 + 2]);
      this.tmpEuler.set(this.confettiRot[i3], this.confettiRot[i3 + 1], this.confettiRot[i3 + 2]);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      const fadeScale = Math.min(1, this.confettiLife[i] * 1.4);
      this.tmpScale.set(fadeScale, fadeScale, fadeScale);
      this.tmpMatrix.compose(this.tmpVec, this.tmpQuat, this.tmpScale);
      this.confettiMesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    if (!anyAlive) {
      this.confettiActive = false;
      this.confettiMesh.visible = false;
    }
  }

  public getHUDState(): TacoQuestHUDState {
    const def = CHALLENGES[this.challengeIdx % CHALLENGES.length];
    const visible =
      this.enabled &&
      (this.phase === 'active' || this.phase === 'completed' || this.phase === 'failed');
    const isBriefingOpen = this.enabled && this.phase === 'briefing';

    return {
      visible,
      isBriefingOpen,
      briefingQuote: def.briefingQuote,
      phase: this.phase,
      challengeName: def.name,
      timeRemainingSec: this.timeRemaining,
      durationSec: QUEST_DURATION_SEC,
      objectives: this.objectives.map((o) => ({
        id: o.def.id,
        label: o.def.label,
        current: o.current,
        target: o.def.target,
        completed: o.completed,
        justCompleted: o.flashTimer > 0,
      })),
      rewardPts: QUEST_REWARD_PTS,
      flowBoost: QUEST_FLOW_BOOST,
    };
  }

  public getTriggerWorldPosition(): THREE.Vector3 {
    return this.triggerWorldPos.clone();
  }

  public getWindowWorldPosition(): THREE.Vector3 {
    return this.windowWorldPos.clone();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.chefLoadToken++;
    this.scene.remove(this.root);

    for (const skin of this.chefClonedSkins) {
      skin.dispose();
    }
    this.chefClonedSkins.length = 0;

    if (this.chefModelHolder) {
      this.chefModelHolder.removeFromParent();
      this.disposeObjectHierarchy(this.chefModelHolder);
      this.chefModelHolder = null;
    }
    this.chefSkeleton = null;
    this.chefLeftFingers = [];
    this.spatulaGroup = null;

    for (const geo of this.ownedGeometries) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
