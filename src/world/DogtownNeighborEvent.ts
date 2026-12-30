import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ParkSurface } from '../physics/ParkSurface';
import { ManeuverEvent } from '../physics/SurfskateController';
import { resolveAssetUrl } from '../utils/assetUrl';
import type { TacoQuestHUDState, TacoQuestPhase } from './PacificTacoChefQuest';

export type NeighborObjectiveKind =
  | 'snap_or_carve'
  | 'air_or_lip'
  | 'pump'
  | 'any_trick'
  | 'score_pts';

export interface NeighborFrameEvents {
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

interface NeighborObjectiveDef {
  id: string;
  kind: NeighborObjectiveKind;
  label: string;
  target: number;
}

interface NeighborChallengeDef {
  id: string;
  name: string;
  bannerSummary: string;
  briefingQuote: string;
  objectives: NeighborObjectiveDef[];
}

interface ObjectiveRuntime {
  def: NeighborObjectiveDef;
  current: number;
  completed: boolean;
  flashTimer: number;
}

const NEIGHBOR_CHALLENGES: NeighborChallengeDef[] = [
  {
    id: 'get_out_of_pool',
    name: 'GET OUT OF MY POOL!',
    bannerSummary: '2× CARVES/SNAPS + AIR/LIP (25s)',
    briefingQuote:
      'HEY!! GET OUT OF MY POOL! Land 2× Carves / Snaps & 1× Air / Pool Lip in 25 seconds before I call the cops — or scram! (+2,500 PTS „DOGTOWN LEGEND!“)',
    objectives: [
      { id: 'carve2', kind: 'snap_or_carve', label: '2× Carves / Snaps', target: 2 },
      { id: 'airlip1', kind: 'air_or_lip', label: '1× Air / Pool Lip', target: 1 },
    ],
  },
  {
    id: 'watch_azaleas',
    name: 'WATCH THE AZALEAS!',
    bannerSummary: '2× BOWL PUMPS + SURF TRICK (25s)',
    briefingQuote:
      'HEY YOU KIDS!! Pull off 2× Bowl Pumps & 1× Any Surf Trick in 25 seconds and I’ll forget I saw you — or I’m calling the cops! (+2,500 PTS „DOGTOWN LEGEND!“)',
    objectives: [
      { id: 'pump2', kind: 'pump', label: '2× Bowl Pumps', target: 2 },
      { id: 'trick1', kind: 'any_trick', label: '1× Any Surf Trick', target: 1 },
    ],
  },
  {
    id: 'trespasser_showdown',
    name: 'TRESPASSER SHOWDOWN',
    bannerSummary: 'SNAP/CARVE + 1,000 PTS (25s)',
    briefingQuote:
      'WHO DRAINED MY POOL?! Nail 1× Carve / Snap & Score 1,000+ PTS in 25 seconds to prove you’re a real Z-Boy — or beat it! (+2,500 PTS „DOGTOWN LEGEND!“)',
    objectives: [
      { id: 'snap1', kind: 'snap_or_carve', label: '1× Carve / Snap', target: 1 },
      { id: 'pts1k', kind: 'score_pts', label: 'Score 1,000+ PTS', target: 1000 },
    ],
  },
];

const QUEST_DURATION_SEC = 25.0;
const QUEST_REWARD_PTS = 2500;
const QUEST_FLOW_BOOST = 35;
const QUEST_COOLDOWN_SEC = 14.0;
const COMPLETE_HOLD_SEC = 3.4;
const FAILED_HOLD_SEC = 2.2;

// East redwood privacy fence in `dogtown_pool` is at x = 20.65, height = 2.30m.
// z = -6.8 is clear of bushes (z = -11.0, +13.5) & manual pad (z in [-4.4, 0.8])
// and directly visible from PlayerSpawn (12.6, -7.2) & the kidney pool deck!
const FENCE_ANCHOR_X = 21.08;
const FENCE_ANCHOR_Z = -6.8;
const FENCE_ANCHOR_ROT_Y = -Math.PI / 2; // +Z local faces -X world (into the backyard)

// Trigger ring sits cleanly on the flat concrete patio deck in front of the East fence
const TRIGGER_WORLD_X = 18.6;
const TRIGGER_WORLD_Z = -6.8;
const TRIGGER_RADIUS = 1.2; // 1.2m trigger radius inside 1.6m visual ring

const CONFETTI_COUNT = 72;

// MakeHuman (`models/skater.glb`) bind-pose metrics & upright standing neutral offsets
const MH_BASE_SOLE_Y = 0.162;
const MH_BASE_HEIGHT_M = 1.8009;
const NEIGHBOR_TARGET_HEIGHT_M = 1.76;
const NEIGHBOR_SOLE_Y = 1.28; // Standing on a step-stool behind the 2.30m fence -> torso, head & shaking fist cleanly above fence!
const NEIGHBOR_LOCAL_Z = 0.14;
const MH_BASE_SKIN_HEX = 0xcf8e64;

const LEG_REST_THIGH_RX = 0.06;
const LEG_REST_THIGH_RZ = 0.10;
const LEG_REST_CALF_RX = -0.08;
const LEG_REST_CALF_RZ = 0.04;
const LEG_REST_FOOT_RX = 0.02;
const LEG_REST_FOOT_RZ = 0.14;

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

interface NeighborSkeletonRig {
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

interface FingerBone {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  isThumb: boolean;
}

/**
 * DogtownNeighborEvent
 *
 * Exclusive `dogtown_pool` MakeHuman Grumpy 1970s Neighbor ("Mr. Henderson") Live Challenge:
 * - Clones the real MakeHuman 3D rig (`models/skater.glb` via `SkeletonUtils.clone`),
 *   dressed in a 1970s mustard-plaid cardigan/polo with grey hair, bushy furrowed eyebrows,
 *   horn-rimmed glasses, and mustache, leaning over the East redwood fence shaking his fist!
 * - Pulsing red/amber `!` / `🤬` alert beacon above him + compact glowing ground trigger ring
 *   (`1.2m` trigger radius inside a `1.6m` visual ring) on the patio deck.
 * - Opens a readable speech bubble briefing (pausing physics & timer), then runs a live 25-second
 *   backyard trick challenge awarding +2,500 PTS ("DOGTOWN LEGEND!") + 35% Flow & confetti burst!
 */
export class DogtownNeighborEvent {
  private readonly root: THREE.Group;
  private readonly fenceAnchor: THREE.Group;
  private readonly neighborGroup: THREE.Group;
  private readonly faceLight: THREE.PointLight;

  private modelHolder: THREE.Group | null = null;
  private skeleton: NeighborSkeletonRig | null = null;
  private rightFingers: FingerBone[] = [];
  private leftFingers: FingerBone[] = [];
  private clonedSkins: THREE.Skeleton[] = [];
  private modelLoading = false;
  private modelLoaded = false;
  private loadToken = 0;

  // Smooth animation blend states
  private headYawCurrent = 0;
  private defeatBlend = 0;
  private angerBoost = 0;
  private angryTimer = 0;
  /** Something else is going on in the yard: no new challenge now */
  private blocked = false;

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

  private phase: TacoQuestPhase = 'available';
  private challengeIdx = 0;
  private timeRemaining = QUEST_DURATION_SEC;
  private phaseTimer = 0;
  private defeatTimer = 0;
  private animTime = 0;
  private questStartScore = 0;
  private latestTotalScore = 0;
  private objectives: ObjectiveRuntime[] = [];
  private pendingObjectiveComplete = false;
  private pendingQuestComplete = false;

  // Scratch math objects (zero per-frame heap allocations)
  private readonly triggerWorldPos = new THREE.Vector3(TRIGGER_WORLD_X, 0, TRIGGER_WORLD_Z);
  private readonly neighborWorldPos = new THREE.Vector3(FENCE_ANCHOR_X, 2.75, FENCE_ANCHOR_Z);
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpLocalX = new THREE.Vector3(1, 0, 0);
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  private readonly frameEvents: NeighborFrameEvents = {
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
    this.root.name = 'Dogtown_NeighborEvent_Root';
    this.root.visible = false;

    this.fenceAnchor = new THREE.Group();
    this.fenceAnchor.name = 'Dogtown_MrHenderson_Anchor';
    this.fenceAnchor.position.set(FENCE_ANCHOR_X, 0, FENCE_ANCHOR_Z);
    this.fenceAnchor.rotation.y = FENCE_ANCHOR_ROT_Y;
    this.root.add(this.fenceAnchor);

    // Subtle warm golden-hour rim/fill light so Mr. Henderson's face & cardigan read crisply over the fence
    this.faceLight = new THREE.PointLight(0xffdfb0, 2.1, 6.0, 1.4);
    this.faceLight.position.set(0, 3.02, 0.96);
    this.fenceAnchor.add(this.faceLight);

    // Anchor group for the lazy-loaded MakeHuman 3D Grumpy Neighbor
    this.neighborGroup = new THREE.Group();
    this.neighborGroup.name = 'Mr_Henderson';
    this.neighborGroup.position.set(0, NEIGHBOR_SOLE_Y, NEIGHBOR_LOCAL_Z);
    this.fenceAnchor.add(this.neighborGroup);

    // Solid weathered redwood step-crate behind the fence so Mr. Henderson stands grounded
    const crateGeo = this.trackGeo(new THREE.BoxGeometry(0.76, NEIGHBOR_SOLE_Y, 0.56));
    const crateMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6b3e26,
        roughness: 0.88,
        metalness: 0.04,
      })
    );
    const crateMesh = new THREE.Mesh(crateGeo, crateMat);
    crateMesh.position.set(0, NEIGHBOR_SOLE_Y * 0.5, NEIGHBOR_LOCAL_Z);
    this.fenceAnchor.add(crateMesh);

    // Diegetic pulsing red/amber `!` / `🤬` alert beacon above Mr. Henderson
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
    this.beaconSprite.position.set(0, 3.68, 0.25);
    this.beaconSprite.scale.set(1.26, 1.26, 1.0);
    this.fenceAnchor.add(this.beaconSprite);

    // Compact glowing ground trigger ring (1.2m trigger radius inside 1.6m visual ring)
    const ringParts = this.buildTriggerRing();
    this.triggerRingGroup = ringParts.group;
    this.outerRingMat = ringParts.outerMat;
    this.innerRingMat = ringParts.innerMat;
    this.triggerFillMat = ringParts.fillMat;
    this.root.add(this.triggerRingGroup);

    // Retro 70s Dogtown victory confetti burst (InstancedMesh)
    const confettiGeo = this.trackGeo(new THREE.PlaneGeometry(0.11, 0.065));
    const confettiMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
      })
    );
    this.confettiMesh = new THREE.InstancedMesh(confettiGeo, confettiMat, CONFETTI_COUNT);
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.visible = false;
    const retroPalette = [
      new THREE.Color(0xef4444), // Dogtown Red
      new THREE.Color(0xf59e0b), // 70s Sunset Amber
      new THREE.Color(0xfacc15), // Gold
      new THREE.Color(0x0d9488), // Retro Teal
      new THREE.Color(0x38bdf8), // Pool Blue
      new THREE.Color(0xfb7185), // Warm Coral
    ];
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      this.confettiMesh.setColorAt(i, retroPalette[i % retroPalette.length]);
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

    this.syncTriggerPosition();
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

  public isModelLoaded(): boolean {
    return this.modelLoaded;
  }

  private async loadMakeHumanNeighbor(): Promise<void> {
    if (this.modelLoaded || this.modelLoading || this.disposed) return;
    const token = ++this.loadToken;
    this.modelLoading = true;

    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(resolveAssetUrl('models/skater.glb'));

      if (this.disposed || token !== this.loadToken) {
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
      this.instantiateMakeHumanNeighbor(baseScene);
      this.disposeObjectHierarchy(baseScene);

      this.modelLoaded = true;
      this.updateNeighborAnimation(0.016, this.triggerWorldPos);
    } catch (err) {
      console.warn('[DogtownNeighborEvent] Failed to load MakeHuman Neighbor GLB:', err);
    } finally {
      if (token === this.loadToken) {
        this.modelLoading = false;
      }
    }
  }

  private instantiateMakeHumanNeighbor(baseScene: THREE.Object3D): void {
    const modelRoot = SkeletonUtils.clone(baseScene);
    const heightScale = NEIGHBOR_TARGET_HEIGHT_M / MH_BASE_HEIGHT_M;

    const holder = new THREE.Group();
    holder.name = 'Mr_Henderson_MakeHuman';

    // Bind-pose MakeHuman faces -X with soles at y = 0.162; rotate +PI/2 so he faces +Z (into the backyard)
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
            this.clonedSkins.push(skinned.skeleton);
          }
        }
        this.customizeNeighborMesh(mesh);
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

      this.skeleton = {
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

      // Attach grumpy 1970s dad silver hair, bushy furrowed eyebrows, horn-rimmed glasses & mustache
      this.attachGrumpyDadHeadAccessories(head.bone);

      // Collect fingers for angry clenched fist (right hand) & open hands-up defeat
      const collectFingers = (handBone: THREE.Bone | null, out: FingerBone[]) => {
        out.length = 0;
        if (!handBone) return;
        handBone.traverse((child) => {
          if (child === handBone || !(child as THREE.Bone).isBone) return;
          const n = child.name;
          if (
            n.startsWith('thumb_') ||
            n.startsWith('index_') ||
            n.startsWith('middle_') ||
            n.startsWith('ring_') ||
            n.startsWith('pinky_')
          ) {
            out.push({
              bone: child as THREE.Bone,
              restQuat: child.quaternion.clone(),
              isThumb: n.startsWith('thumb_'),
            });
          }
        });
      };
      collectFingers(handR ? handR.bone : null, this.rightFingers);
      collectFingers(handL ? handL.bone : null, this.leftFingers);
    }

    this.modelHolder = holder;
    this.neighborGroup.add(holder);
  }

  private customizeNeighborMesh(mesh: THREE.Mesh): void {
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

    if (
      mesh.name === 'Skater_eyebrow001' ||
      mesh.name === 'Skater_eyelashes01' ||
      mesh.name === 'Skater_low-poly'
    ) {
      // Hide default eyebrows so our thick angry furrowed grey eyebrows stand out cleanly!
      if (mesh.name === 'Skater_eyebrow001') {
        mesh.visible = false;
      }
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

    // Slightly ruddy sun-flushed grumpy dad skin tone
    const dadSkinTint = 0xf0be9c;

    for (const rawMat of clonedMats) {
      const mat = rawMat as THREE.MeshStandardMaterial;
      if (!mat) continue;

      if (mat.name === 'Human.body') {
        mat.color.setHex(dadSkinTint);
        mat.roughness = 0.68;
        mat.metalness = 0.02;
        mat.emissive.setHex(0x2a140a);
        mat.emissiveIntensity = 0.14;
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.male_casualsuit02') {
        this.apply1970sDadCardiganShader(mat, dadSkinTint);
        mat.roughness = 0.84;
        mat.metalness = 0.02;
        mat.needsUpdate = true;
      } else if (mat.name === 'Human.shoes06') {
        mat.color.setHex(0x3b2a1e);
        mat.roughness = 0.78;
        mat.needsUpdate = true;
      }
    }
  }

  /**
   * 1970s Suburban Dad Mustard & Olive Plaid Cardigan / Polo Shader
   * with cream undershirt V-neck, button placket & rolled-up forearms.
   */
  private apply1970sDadCardiganShader(mat: THREE.MeshStandardMaterial, skinTintHex: number): void {
    const mustardCol = new THREE.Color(0xc88a1e); // Classic 70s mustard gold
    const olivePlaidCol = new THREE.Color(0x524626); // Retro olive-brown plaid stripe
    const rustAccentCol = new THREE.Color(0x9a3412); // Burnt-orange 70s thin stripe
    const undershirtCol = new THREE.Color(0xf5f0e1); // Cream crew-neck undershirt
    const buttonCol = new THREE.Color(0x2d1e12);
    const skinCol = new THREE.Color(MH_BASE_SKIN_HEX).multiply(new THREE.Color(skinTintHex));

    mat.customProgramCacheKey = () => 'DogtownNeighborDadCardigan_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMustard = { value: mustardCol };
      shader.uniforms.uOlivePlaid = { value: olivePlaidCol };
      shader.uniforms.uRustAccent = { value: rustAccentCol };
      shader.uniforms.uUndershirt = { value: undershirtCol };
      shader.uniforms.uButton = { value: buttonCol };
      shader.uniforms.uSkinColor = { value: skinCol };

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vDadRestPos;\n`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvDadRestPos = position;\n`);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vDadRestPos;
uniform vec3 uMustard;
uniform vec3 uOlivePlaid;
uniform vec3 uRustAccent;
uniform vec3 uUndershirt;
uniform vec3 uButton;
uniform vec3 uSkinColor;
`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
float fabricLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
float chestLogoDist = length(vec2(vDadRestPos.z, vDadRestPos.y - 1.38));
float inChestLogo = step(vDadRestPos.x, -0.04) * (1.0 - smoothstep(0.09, 0.14, chestLogoDist));
float cleanLuma = mix(min(fabricLuma, 0.21), 0.165, inChestLogo);
float fabricShade = clamp(0.88 + (cleanLuma - 0.15) * 0.95, 0.78, 1.08);
float skinShade = mix(1.0, fabricShade, 0.10);

// Retro 1970s plaid pattern on cardigan/polo
float px = sin(vDadRestPos.z * 58.0);
float py = sin(vDadRestPos.y * 58.0);
float plaidBand = smoothstep(0.55, 0.78, max(abs(px), abs(py)));
float rustLine = smoothstep(0.88, 0.96, max(abs(sin(vDadRestPos.z * 58.0 + 1.57)), abs(sin(vDadRestPos.y * 58.0 + 1.57))));
vec3 clothCol = mix(uMustard, uOlivePlaid, plaidBand * 0.62);
clothCol = mix(clothCol, uRustAccent, rustLine * 0.45);

// Front cardigan V-neck cream undershirt & button placket (bind-pose front is -X!)
float isFront = smoothstep(0.02, -0.03, vDadRestPos.x);
float vNeckHalfW = mix(0.015, 0.085, smoothstep(1.42, 1.62, vDadRestPos.y));
float inVNeck = isFront * smoothstep(1.42, 1.44, vDadRestPos.y) * (1.0 - smoothstep(vNeckHalfW - 0.008, vNeckHalfW + 0.008, abs(vDadRestPos.z)));
clothCol = mix(clothCol, uUndershirt, inVNeck);

// Dark placket & cardigan buttons below V-neck
float inPlacket = isFront * (1.0 - smoothstep(0.014, 0.022, abs(vDadRestPos.z))) * (1.0 - smoothstep(1.43, 1.44, vDadRestPos.y)) * smoothstep(1.02, 1.05, vDadRestPos.y);
clothCol = mix(clothCol, uOlivePlaid, inPlacket * 0.78);
float btnPhase = abs(fract((vDadRestPos.y - 1.08) * 11.5) - 0.5);
float inBtn = inPlacket * (1.0 - smoothstep(0.14, 0.22, btnPhase));
clothCol = mix(clothCol, uButton, inBtn * 0.9);

// Rolled-up sleeves exposing MakeHuman forearms
float sleeveCutoff = 0.30;
float isArmSkin = step(1.24, vDadRestPos.y) * smoothstep(sleeveCutoff - 0.012, sleeveCutoff + 0.012, abs(vDadRestPos.z));
float sleeveCuff = step(1.24, vDadRestPos.y) * (1.0 - smoothstep(0.008, 0.020, abs(abs(vDadRestPos.z) - (sleeveCutoff - 0.015))));
clothCol = mix(clothCol, uOlivePlaid, sleeveCuff * 0.85);

// Neck skin opening above undershirt
float neckDist = length(vec2(vDadRestPos.z / 0.072, (vDadRestPos.y - 1.655) / 0.056));
float isNeckSkin = (1.0 - smoothstep(0.74, 0.92, neckDist)) * smoothstep(0.01, -0.04, vDadRestPos.x);
float skinMask = clamp(max(isArmSkin, isNeckSkin), 0.0, 1.0);

vec3 finalFabric = clothCol * fabricShade;
vec3 finalSkin = uSkinColor * skinShade;
diffuseColor.rgb = mix(finalFabric, finalSkin, skinMask);
`
        );
    };
  }

  private attachGrumpyDadHeadAccessories(headBone: THREE.Bone): void {
    const silverHairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xbac4d0,
        roughness: 0.76,
        metalness: 0.04,
      })
    );
    const darkGreyHairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8b95a5,
        roughness: 0.78,
        metalness: 0.04,
      })
    );
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b1714, // Classic 1970s thick horn-rimmed black frames
        roughness: 0.28,
        metalness: 0.18,
      })
    );
    const lensMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdbeafe,
        roughness: 0.08,
        metalness: 0.25,
        transparent: true,
        opacity: 0.36,
      })
    );
    const scowlMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5c2d24,
        roughness: 0.85,
      })
    );

    // 1. Silver/grey 1970s dad side-part hair (slightly receding at forehead, snug at temples & back)
    const hairBack = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.110, 16, 12)),
      silverHairMat
    );
    hairBack.position.set(0, 0.060, -0.020);
    hairBack.scale.set(0.85, 0.82, 0.94);
    headBone.add(hairBack);

    // Subtle combed-over silver crown ridge
    const hairTop = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.086, 14, 10)),
      silverHairMat
    );
    hairTop.position.set(0.010, 0.088, -0.008);
    hairTop.scale.set(0.92, 0.52, 0.96);
    headBone.add(hairTop);

    // Snug temple sideburns (flush to skull, zero earmuff silhouette)
    const sideTuftGeo = this.trackGeo(new THREE.SphereGeometry(0.042, 10, 8));
    for (const side of [-1, 1]) {
      const tuft = new THREE.Mesh(sideTuftGeo, darkGreyHairMat);
      tuft.position.set(side * 0.072, 0.042, -0.004);
      tuft.scale.set(0.42, 0.85, 1.02);
      headBone.add(tuft);
    }

    // 2. Thick bushy furrowed grey eyebrows angled sharply downward toward nose bridge (grumpy scowl!)
    const browGeo = this.trackGeo(new THREE.CapsuleGeometry(0.0095, 0.032, 6, 8));
    for (const side of [-1, 1]) {
      const brow = new THREE.Mesh(browGeo, darkGreyHairMat);
      brow.position.set(side * 0.028, 0.047, 0.112);
      brow.rotation.z = Math.PI * 0.5 + side * 0.28; // Sharp angry V-furrow!
      brow.rotation.y = side * -0.18;
      headBone.add(brow);
    }

    // 3. Classic 1970s horn-rimmed eyeglasses fitted cleanly to MakeHuman eyes
    const glassesGroup = new THREE.Group();
    glassesGroup.position.set(0, 0.024, 0.109);
    headBone.add(glassesGroup);

    const rimTopGeo = this.trackGeo(new THREE.BoxGeometry(0.046, 0.007, 0.007));
    const rimBotGeo = this.trackGeo(new THREE.BoxGeometry(0.044, 0.005, 0.006));
    const rimSideGeo = this.trackGeo(new THREE.BoxGeometry(0.005, 0.028, 0.006));
    const lensGeo = this.trackGeo(new THREE.BoxGeometry(0.040, 0.022, 0.003));
    const bridgeGeo = this.trackGeo(new THREE.BoxGeometry(0.018, 0.006, 0.007));
    const templeGeo = this.trackGeo(new THREE.BoxGeometry(0.005, 0.006, 0.095));

    for (const side of [-1, 1]) {
      const cx = side * 0.027;
      const top = new THREE.Mesh(rimTopGeo, frameMat);
      top.position.set(cx, 0.013, 0);
      glassesGroup.add(top);

      const bot = new THREE.Mesh(rimBotGeo, frameMat);
      bot.position.set(cx, -0.013, 0);
      glassesGroup.add(bot);

      const outerS = new THREE.Mesh(rimSideGeo, frameMat);
      outerS.position.set(cx + side * 0.021, 0, 0);
      glassesGroup.add(outerS);

      const innerS = new THREE.Mesh(rimSideGeo, frameMat);
      innerS.position.set(cx - side * 0.021, 0, 0);
      glassesGroup.add(innerS);

      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(cx, 0, 0);
      glassesGroup.add(lens);

      const temple = new THREE.Mesh(templeGeo, frameMat);
      temple.position.set(side * 0.050, 0.009, -0.046);
      glassesGroup.add(temple);
    }
    const bridge = new THREE.Mesh(bridgeGeo, frameMat);
    bridge.position.set(0, 0.008, 0);
    glassesGroup.add(bridge);

    // 4. Thick grumpy grey walrus mustache + downturned scowl mouth
    const stacheCenter = new THREE.Mesh(
      this.trackGeo(new THREE.CapsuleGeometry(0.009, 0.024, 6, 8)),
      silverHairMat
    );
    stacheCenter.position.set(0, -0.018, 0.112);
    stacheCenter.rotation.z = Math.PI * 0.5;
    headBone.add(stacheCenter);

    const stacheWingGeo = this.trackGeo(new THREE.CapsuleGeometry(0.0085, 0.022, 6, 8));
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(stacheWingGeo, darkGreyHairMat);
      wing.position.set(side * 0.020, -0.023, 0.109);
      wing.rotation.z = side * -1.18;
      wing.rotation.y = side * -0.24;
      headBone.add(wing);
    }

    const scowlLine = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.032, 0.006, 0.006)),
      scowlMat
    );
    scowlLine.position.set(0, -0.034, 0.108);
    headBone.add(scowlLine);
  }

  private createBeaconTexture(mode: 'available' | 'active' | 'complete'): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const cx = 128;
    const cy = 128;

    const grad = ctx.createRadialGradient(cx, cy, 18, cx, cy, 118);
    if (mode === 'complete') {
      grad.addColorStop(0, 'rgba(34, 197, 94, 0.96)');
      grad.addColorStop(0.58, 'rgba(16, 185, 129, 0.45)');
      grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
    } else if (mode === 'active') {
      grad.addColorStop(0, 'rgba(249, 115, 22, 0.95)');
      grad.addColorStop(0.58, 'rgba(239, 68, 68, 0.45)');
      grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
    } else {
      grad.addColorStop(0, 'rgba(239, 68, 68, 0.96)');
      grad.addColorStop(0.58, 'rgba(245, 158, 11, 0.48)');
      grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 118, 0, Math.PI * 2);
    ctx.fill();

    // Inner dark badge disc
    ctx.fillStyle = 'rgba(18, 12, 16, 0.90)';
    ctx.beginPath();
    ctx.arc(cx, cy, 74, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 8;
    ctx.strokeStyle = mode === 'complete' ? '#4ade80' : '#fbbf24';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (mode === 'complete') {
      ctx.font = '76px system-ui, -apple-system, sans-serif';
      ctx.fillText('🙌', cx - 12, cy + 4);
      ctx.fillStyle = '#4ade80';
      ctx.font = '900 72px system-ui, -apple-system, sans-serif';
      ctx.fillText('✓', cx + 38, cy + 6);
    } else if (mode === 'active') {
      ctx.font = '88px system-ui, -apple-system, sans-serif';
      ctx.fillText('🤬', cx, cy + 6);
    } else {
      ctx.font = '74px system-ui, -apple-system, sans-serif';
      ctx.fillText('🤬', cx - 18, cy + 6);
      ctx.fillStyle = '#fde047';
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
    group.name = 'Dogtown_NeighborTriggerZone';

    // 1.6m visual outer ring surrounding the 1.2m trigger radius
    const outerGeo = this.trackGeo(new THREE.RingGeometry(1.36, 1.60, 48));
    outerGeo.rotateX(-Math.PI * 0.5);
    const outerMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    group.add(new THREE.Mesh(outerGeo, outerMat));

    const innerGeo = this.trackGeo(new THREE.RingGeometry(1.04, 1.20, 48));
    innerGeo.rotateX(-Math.PI * 0.5);
    const innerMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const innerMesh = new THREE.Mesh(innerGeo, innerMat);
    innerMesh.position.y = 0.005;
    group.add(innerMesh);

    const fillGeo = this.trackGeo(new THREE.CircleGeometry(1.20, 48));
    fillGeo.rotateX(-Math.PI * 0.5);
    const fillMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    fillMesh.position.y = -0.004;
    group.add(fillMesh);

    return { group, outerMat, innerMat, fillMat };
  }

  private syncTriggerPosition(): void {
    const groundY = this.parkSurface.evaluateHeight(TRIGGER_WORLD_X, TRIGGER_WORLD_Z);
    this.triggerWorldPos.set(TRIGGER_WORLD_X, groundY, TRIGGER_WORLD_Z);
    this.triggerRingGroup.position.set(TRIGGER_WORLD_X, groundY + 0.06, TRIGGER_WORLD_Z);
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.root.visible = enabled;
    this.faceLight.visible = enabled;
    if (!enabled) {
      this.resetInternalState(false);
    } else {
      this.syncTriggerPosition();
      this.resetInternalState(false);
      if (!this.modelLoaded && !this.modelLoading) {
        void this.loadMakeHumanNeighbor();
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
    this.defeatTimer = 0;
    this.objectives = [];
    this.pendingObjectiveComplete = false;
    this.pendingQuestComplete = false;
    this.confettiActive = false;
    this.confettiMesh.visible = false;
    if (advanceChallenge) {
      this.challengeIdx = (this.challengeIdx + 1) % NEIGHBOR_CHALLENGES.length;
    }
    this.beaconMat.map = this.beaconTexAvailable;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
  }

  public openBriefing(currentTotalScore: number): void {
    const def = NEIGHBOR_CHALLENGES[this.challengeIdx % NEIGHBOR_CHALLENGES.length];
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

  public setBlocked(blocked: boolean): void {
    this.blocked = blocked;
  }

  /** Briefing open, challenge running or its result still shown */
  public isBusy(): boolean {
    return this.enabled && this.phase !== 'available' && this.phase !== 'cooldown';
  }

  public getAngry(seconds: number): void {
    this.angryTimer = seconds;
  }

  public isBriefingActive(): boolean {
    return this.enabled && this.phase === 'briefing';
  }

  public acceptBriefing(currentTotalScore: number): boolean {
    if (!this.enabled || this.phase !== 'briefing') return false;
    this.startChallenge(currentTotalScore);
    return true;
  }

  public startChallenge(currentTotalScore: number): void {
    const def = NEIGHBOR_CHALLENGES[this.challengeIdx % NEIGHBOR_CHALLENGES.length];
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

  public forceOpenBriefingForTest(currentTotalScore: number): void {
    if (!this.enabled) return;
    this.openBriefing(currentTotalScore);
  }

  public forceStartForTest(currentTotalScore: number): void {
    if (!this.enabled) return;
    this.startChallenge(currentTotalScore);
  }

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
    this.defeatTimer = 4.6;
    this.beaconMat.map = this.beaconTexComplete;
    this.beaconMat.needsUpdate = true;
    this.beaconSprite.visible = true;
    this.spawnConfettiBurst();
    this.pendingQuestComplete = true;
  }

  private spawnConfettiBurst(): void {
    this.confettiActive = true;
    this.confettiMesh.visible = true;
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const i3 = i * 3;
      this.confettiPos[i3] = FENCE_ANCHOR_X - 0.55 + (Math.random() - 0.5) * 1.2;
      this.confettiPos[i3 + 1] = 2.85 + (Math.random() - 0.2) * 0.5;
      this.confettiPos[i3 + 2] = FENCE_ANCHOR_Z + (Math.random() - 0.5) * 1.6;

      // Burst outward into the backyard (-X) and upward (+Y)
      const spreadAngle = (Math.random() - 0.5) * Math.PI * 1.1;
      const outSpeed = 2.4 + Math.random() * 4.2;
      this.confettiVel[i3] = -Math.cos(spreadAngle) * outSpeed;
      this.confettiVel[i3 + 1] = 2.6 + Math.random() * 3.6;
      this.confettiVel[i3 + 2] = Math.sin(spreadAngle) * outSpeed;

      this.confettiRot[i3] = Math.random() * Math.PI * 2;
      this.confettiRot[i3 + 1] = Math.random() * Math.PI * 2;
      this.confettiRot[i3 + 2] = Math.random() * Math.PI * 2;

      this.confettiRotSpeed[i3] = (Math.random() - 0.5) * 9;
      this.confettiRotSpeed[i3 + 1] = (Math.random() - 0.5) * 9;
      this.confettiRotSpeed[i3 + 2] = (Math.random() - 0.5) * 9;

      this.confettiLife[i] = 2.4 + Math.random() * 1.6;
    }
  }

  private incrementObjective(kind: NeighborObjectiveKind, amount = 1): void {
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
    const isAirOrLip =
      ev.trick === 'INDYGRAB' || /\b(air|ollie|indy|lip|coping|slash|transfer)\b/i.test(ev.name);

    if (ev.trick) {
      this.incrementObjective('any_trick', 1);
    }
    if (isSnapOrCarve) {
      this.incrementObjective('snap_or_carve', 1);
    }
    if (isAirOrLip) {
      this.incrementObjective('air_or_lip', 1);
    }
  }

  public notifyAirLanding(airTimeSec: number): void {
    if (airTimeSec >= 0.24) {
      this.incrementObjective('air_or_lip', 1);
    }
  }

  public notifyPump(): void {
    this.incrementObjective('pump', 1);
  }

  private updateScoreProgress(currentTotalScore: number): void {
    if (!this.enabled || this.phase !== 'active') return;
    this.latestTotalScore = currentTotalScore;
    const gained = Math.max(0, currentTotalScore - this.questStartScore);
    let newlyDone = false;
    for (const obj of this.objectives) {
      if (obj.def.kind !== 'score_pts' || obj.completed) continue;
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
  ): NeighborFrameEvents {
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

    this.animTime += dt;

    for (const obj of this.objectives) {
      if (obj.flashTimer > 0) {
        obj.flashTimer = Math.max(0, obj.flashTimer - dt);
      }
    }

    if (isGameplayActive) {
      if (this.phase === 'available' && !isBailing && !this.blocked) {
        const dx = skaterPos.x - this.triggerWorldPos.x;
        const dz = skaterPos.z - this.triggerWorldPos.z;
        const distXZ = Math.hypot(dx, dz);
        if (distXZ <= TRIGGER_RADIUS) {
          this.openBriefing(currentTotalScore);
          this.frameEvents.justOpenedBriefing = true;
        }
      } else if (this.phase === 'active') {
        this.updateScoreProgress(currentTotalScore);
        if (this.phase === 'active') {
          this.timeRemaining = Math.max(0, this.timeRemaining - dt);
          if (this.timeRemaining <= 0) {
            this.phase = 'failed';
            this.phaseTimer = FAILED_HOLD_SEC;
            this.beaconMat.map = this.beaconTexAvailable;
            this.beaconMat.needsUpdate = true;
            this.frameEvents.justExpired = true;
          }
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

    this.updateNeighborAnimation(dt, skaterPos);
    this.updateBeaconAndRing();

    if (this.confettiActive) {
      this.updateConfetti(dt);
    }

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

  private applyBoneAngles(ctrl: MakeHumanBoneCtrl, rx: number, ry: number, rz: number): void {
    ctrl.bone.quaternion.copy(ctrl.restQuat);
    if (rx !== 0) {
      this.tmpQuatB.setFromAxisAngle(ctrl.ax, rx);
      ctrl.bone.quaternion.multiply(this.tmpQuatB);
    }
    if (ry !== 0) {
      this.tmpQuatB.setFromAxisAngle(ctrl.ay, ry);
      ctrl.bone.quaternion.multiply(this.tmpQuatB);
    }
    if (rz !== 0) {
      this.tmpQuatB.setFromAxisAngle(ctrl.az, rz);
      ctrl.bone.quaternion.multiply(this.tmpQuatB);
    }
  }

  private updateNeighborAnimation(dt: number, skaterPos: THREE.Vector3): void {
    const sk = this.skeleton;
    if (!sk) return;

    const t = this.animTime;
    const dx = skaterPos.x - this.neighborWorldPos.x;
    const dz = skaterPos.z - this.neighborWorldPos.z;
    const dist = Math.hypot(dx, dz);

    // 1. Smoothly blend exasperated defeat/respect hands-up state vs angry fist-shaking
    const isDefeated = this.defeatTimer > 0;
    if (isDefeated) {
      this.defeatTimer = Math.max(0, this.defeatTimer - dt);
    }
    this.defeatBlend += ((isDefeated ? 1 : 0) - this.defeatBlend) * Math.min(1, dt * 7.0);
    const defeat = this.defeatBlend;

    this.angryTimer = Math.max(0, this.angryTimer - dt);
    const wantsExtraAnger = !isDefeated && (dist < 15 || this.angryTimer > 0 || this.phase === 'briefing' || this.phase === 'active');
    this.angerBoost += ((wantsExtraAnger ? 1 : 0) - this.angerBoost) * Math.min(1, dt * 6.0);
    const anger = this.angerBoost;

    // 2. Upright standing legs behind the redwood fence
    this.applyBoneAngles(sk.thighL, LEG_REST_THIGH_RX, 0, -LEG_REST_THIGH_RZ);
    this.applyBoneAngles(sk.calfL, LEG_REST_CALF_RX, 0, -LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footL, LEG_REST_FOOT_RX, 0, LEG_REST_FOOT_RZ);
    this.applyBoneAngles(sk.thighR, LEG_REST_THIGH_RX, 0, LEG_REST_THIGH_RZ);
    this.applyBoneAngles(sk.calfR, LEG_REST_CALF_RX, 0, LEG_REST_CALF_RZ);
    this.applyBoneAngles(sk.footR, LEG_REST_FOOT_RX, 0, -LEG_REST_FOOT_RZ);

    // 3. Leaning forward over the fence angrily, or leaning back in exasperated defeat
    const fistShake = Math.sin(t * (7.5 + anger * 3.0));
    const pelvisBob = Math.abs(fistShake) * 0.014 * (1 - defeat);
    sk.pelvis.bone.position
      .copy(sk.pelvisRestPos)
      .addScaledVector(sk.pelvisUpLocal, pelvisBob);

    const torsoLeanFwd = THREE.MathUtils.lerp(0.14 + anger * 0.06, -0.06, defeat);
    const torsoTwist = THREE.MathUtils.lerp(fistShake * 0.055, Math.sin(t * 3.0) * 0.04, defeat);
    this.applyBoneAngles(sk.spine1, torsoLeanFwd * 0.55, torsoTwist * 0.5, 0);
    this.applyBoneAngles(sk.spine2, torsoLeanFwd * 0.45, torsoTwist * 0.5, fistShake * 0.025 * (1 - defeat));

    // 4. Head tracks skater across the backyard (or shakes head in disbelief on completion)
    let targetHeadYaw = 0;
    if (dist < 30) {
      const worldAngleToSkater = Math.atan2(dx, dz);
      let relAngle = worldAngleToSkater - FENCE_ANCHOR_ROT_Y;
      while (relAngle > Math.PI) relAngle -= Math.PI * 2;
      while (relAngle < -Math.PI) relAngle += Math.PI * 2;
      targetHeadYaw = THREE.MathUtils.clamp(relAngle, -0.78, 0.78);
    }
    this.headYawCurrent += (targetHeadYaw - this.headYawCurrent) * Math.min(1, dt * 6.5);

    const headYaw = THREE.MathUtils.lerp(
      this.headYawCurrent,
      Math.sin(t * 7.5) * 0.32,
      defeat
    );
    const headPitch = THREE.MathUtils.lerp(
      0.06 + Math.sin(t * 9.0) * 0.04 * anger,
      -0.08,
      defeat
    );
    this.applyBoneAngles(sk.neck, headPitch * 0.4, headYaw * 0.4, 0);
    this.applyBoneAngles(sk.head, headPitch * 0.6, headYaw * 0.6, 0);

    // 5. Right Arm: Raised HIGH shaking angry clenched fist over the redwood fence!
    const shakeAmp = 0.24 + anger * 0.14;
    const angryUpperRRx = -0.82 + fistShake * shakeAmp;
    const angryUpperRRy = -0.18;
    const angryUpperRRz = -0.52 - anger * 0.14;
    const angryLowerRRx = -1.18 - fistShake * 0.28;
    const angryLowerRRy = -0.22;
    const angryLowerRRz = -0.12;

    // Defeat/respect: throws right hand up in the air
    const defeatUpperRRx = -0.35;
    const defeatUpperRRy = 0.25;
    const defeatUpperRRz = -0.78 + Math.sin(t * 5.0) * 0.08;
    const defeatLowerRRx = -0.68;
    const defeatLowerRRy = -0.15;
    const defeatLowerRRz = -0.15;

    this.applyBoneAngles(
      sk.upperarmR,
      THREE.MathUtils.lerp(angryUpperRRx, defeatUpperRRx, defeat),
      THREE.MathUtils.lerp(angryUpperRRy, defeatUpperRRy, defeat),
      THREE.MathUtils.lerp(angryUpperRRz, defeatUpperRRz, defeat)
    );
    this.applyBoneAngles(
      sk.lowerarmR,
      THREE.MathUtils.lerp(angryLowerRRx, defeatLowerRRx, defeat),
      THREE.MathUtils.lerp(angryLowerRRy, defeatLowerRRy, defeat),
      THREE.MathUtils.lerp(angryLowerRRz, defeatLowerRRz, defeat)
    );

    // 6. Left Arm: Gripping/banging the fence top angrily -> thrown high up in exasperated defeat!
    const pound = Math.max(0, Math.sin(t * 6.0 + 1.2));
    const angryUpperLRx = -0.58 - pound * 0.12 * anger;
    const angryUpperLRy = 0.14;
    const angryUpperLRz = 0.24;
    const angryLowerLRx = -0.65 + pound * 0.14 * anger;
    const angryLowerLRy = 0.25;
    const angryLowerLRz = 0.18;

    const defeatUpperLRx = -0.35;
    const defeatUpperLRy = -0.25;
    const defeatUpperLRz = 0.78 - Math.sin(t * 5.0) * 0.08;
    const defeatLowerLRx = -0.68;
    const defeatLowerLRy = 0.15;
    const defeatLowerLRz = 0.15;

    this.applyBoneAngles(
      sk.upperarmL,
      THREE.MathUtils.lerp(angryUpperLRx, defeatUpperLRx, defeat),
      THREE.MathUtils.lerp(angryUpperLRy, defeatUpperLRy, defeat),
      THREE.MathUtils.lerp(angryUpperLRz, defeatUpperLRz, defeat)
    );
    this.applyBoneAngles(
      sk.lowerarmL,
      THREE.MathUtils.lerp(angryLowerLRx, defeatLowerLRx, defeat),
      THREE.MathUtils.lerp(angryLowerLRy, defeatLowerLRy, defeat),
      THREE.MathUtils.lerp(angryLowerLRz, defeatLowerLRz, defeat)
    );

    // 7. Clenched angry right fist (opens up on exasperated defeat)
    for (let i = 0; i < this.rightFingers.length; i++) {
      const fb = this.rightFingers[i];
      const fistCurl = fb.isThumb ? 0.52 : 0.96;
      const openCurl = fb.isThumb ? -0.05 : -0.08;
      const angle = THREE.MathUtils.lerp(fistCurl, openCurl, defeat);
      fb.bone.quaternion.copy(fb.restQuat);
      this.tmpQuatB.setFromAxisAngle(this.tmpLocalX, angle);
      fb.bone.quaternion.multiply(this.tmpQuatB);
    }
    for (let i = 0; i < this.leftFingers.length; i++) {
      const fb = this.leftFingers[i];
      const gripCurl = fb.isThumb ? 0.28 : 0.48;
      const openCurl = fb.isThumb ? -0.05 : -0.08;
      const angle = THREE.MathUtils.lerp(gripCurl, openCurl, defeat);
      fb.bone.quaternion.copy(fb.restQuat);
      this.tmpQuatB.setFromAxisAngle(this.tmpLocalX, angle);
      fb.bone.quaternion.multiply(this.tmpQuatB);
    }
  }

  private updateBeaconAndRing(): void {
    const t = this.animTime;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4.4);

    if (this.beaconSprite.visible) {
      this.beaconSprite.position.y = 3.68 + Math.sin(t * 3.0) * 0.13;
      const scale = this.phase === 'available' ? 1.22 + pulse * 0.18 : 1.08 + pulse * 0.08;
      this.beaconSprite.scale.set(scale, scale, 1.0);
    }

    if (this.phase === 'available' || this.phase === 'briefing') {
      this.triggerRingGroup.visible = true;
      const ringScale = 0.96 + pulse * 0.08;
      this.triggerRingGroup.scale.set(ringScale, 1, ringScale);
      this.outerRingMat.opacity = 0.52 + pulse * 0.34;
      this.innerRingMat.opacity = 0.36 + pulse * 0.26;
      this.triggerFillMat.opacity = 0.09 + pulse * 0.08;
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
    const def = NEIGHBOR_CHALLENGES[this.challengeIdx % NEIGHBOR_CHALLENGES.length];
    const visible =
      this.enabled &&
      (this.phase === 'active' || this.phase === 'completed' || this.phase === 'failed');
    const isBriefingOpen = this.enabled && this.phase === 'briefing';

    return {
      theme: 'dogtown',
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

  public getNeighborWorldPosition(): THREE.Vector3 {
    return this.neighborWorldPos.clone();
  }

  private disposeObjectHierarchy(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) {
        mesh.geometry.dispose();
      }
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          m.dispose();
        }
      }
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadToken++;
    this.scene.remove(this.root);

    for (const skin of this.clonedSkins) {
      skin.dispose();
    }
    this.clonedSkins.length = 0;

    if (this.modelHolder) {
      this.modelHolder.removeFromParent();
      this.disposeObjectHierarchy(this.modelHolder);
      this.modelHolder = null;
    }
    this.skeleton = null;
    this.rightFingers = [];
    this.leftFingers = [];

    for (const geo of this.ownedGeometries) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
