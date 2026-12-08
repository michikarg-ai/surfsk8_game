import * as THREE from 'three';
import { ParkSurface } from '../physics/ParkSurface';
import { ManeuverEvent } from '../physics/SurfskateController';

export type TacoQuestPhase = 'available' | 'active' | 'completed' | 'failed' | 'cooldown';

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
  phase: TacoQuestPhase;
  challengeName: string;
  timeRemainingSec: number;
  durationSec: number;
  objectives: TacoObjectiveView[];
  rewardPts: number;
}

export interface TacoQuestFrameEvents {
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
    objectives: [
      { id: 'snap1', kind: 'snap_or_carve', label: '1× Snap / Carve', target: 1 },
      { id: 'xfer1', kind: 'pool_transfer_or_air', label: '1× Pool Transfer / Air', target: 1 },
    ],
  },
  {
    id: 'spicy_flow',
    name: 'SPICY FLOW ORDER',
    bannerSummary: '2× SNAPS + AIR (30s)',
    objectives: [
      { id: 'snap2', kind: 'snap_or_carve', label: '2× Snaps / Carves', target: 2 },
      { id: 'air1', kind: 'air_or_ollie', label: '1× Air / Ollie', target: 1 },
    ],
  },
  {
    id: 'house_special',
    name: 'PACIFICA HOUSE SPECIAL',
    bannerSummary: 'TILE SLASH + 1,000 PTS (30s)',
    objectives: [
      { id: 'tile1', kind: 'tile_slash_or_lip', label: '1× Tile Slash / Lip Trick', target: 1 },
      { id: 'pts1k', kind: 'score_pts', label: 'Score 1,000+ PTS', target: 1000 },
    ],
  },
  {
    id: 'sunset_carne',
    name: 'SUNSET CARNE ASADA',
    bannerSummary: '2× PUMPS + SURF TRICK (30s)',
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
  private readonly chefHeadGroup: THREE.Group;
  private readonly leftArmPivot: THREE.Group;
  private readonly rightArmPivot: THREE.Group;
  private readonly spatulaGroup: THREE.Group;
  private readonly interiorLight: THREE.PointLight;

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
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  private readonly frameEvents: TacoQuestFrameEvents = {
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

    // 1. Warm interior window light so Chef Mateo is brightly & invitingly lit
    this.interiorLight = new THREE.PointLight(0xffe0a3, 3.6, 7.0, 1.4);
    this.interiorLight.position.set(-0.55, 1.92, 1.38);
    this.truckAnchor.add(this.interiorLight);

    // 2. Build stylized articulated 3D Chef Mateo inside the open serving window
    const chefParts = this.buildChefMateo();
    this.chefGroup = chefParts.chefGroup;
    this.chefHeadGroup = chefParts.headGroup;
    this.leftArmPivot = chefParts.leftArmPivot;
    this.rightArmPivot = chefParts.rightArmPivot;
    this.spatulaGroup = chefParts.spatulaGroup;
    // Standing right at the open serving window (counter top ly = 1.41, awning lip ly = 1.92)
    // Positioned at ly = 0.75 so his head, shades, mustache, red bandana & chef toque frame cleanly below the awning!
    this.chefGroup.scale.setScalar(1.02);
    this.chefGroup.position.set(-0.55, 0.75, 0.92);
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

  private buildChefMateo(): {
    chefGroup: THREE.Group;
    headGroup: THREE.Group;
    leftArmPivot: THREE.Group;
    rightArmPivot: THREE.Group;
    spatulaGroup: THREE.Group;
  } {
    const chefGroup = new THREE.Group();
    chefGroup.name = 'Chef_Mateo';

    // Materials with subtle warm emissive fill so Chef Mateo reads crisply inside the window
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd59666,
        roughness: 0.62,
        metalness: 0.02,
        emissive: 0x3a2010,
        emissiveIntensity: 0.22,
      })
    );
    const shirtMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1f2530,
        roughness: 0.78,
        metalness: 0.04,
        emissive: 0x10131a,
        emissiveIntensity: 0.18,
      })
    );
    const apronMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfbf9f3,
        roughness: 0.68,
        metalness: 0.02,
        emissive: 0x4b463d,
        emissiveIntensity: 0.2,
      })
    );
    const bandanaMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        roughness: 0.56,
        metalness: 0.04,
        emissive: 0x5c1111,
        emissiveIntensity: 0.25,
      })
    );
    const chefHatMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.55,
        metalness: 0.02,
        emissive: 0x5a564f,
        emissiveIntensity: 0.22,
      })
    );
    const hairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x221610,
        roughness: 0.75,
        metalness: 0.04,
      })
    );
    const shadesLensMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0b1018,
        roughness: 0.14,
        metalness: 0.72,
      })
    );
    const shadesFrameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd97706,
        roughness: 0.3,
        metalness: 0.75,
      })
    );
    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.22,
        metalness: 0.88,
        emissive: 0x2a3441,
        emissiveIntensity: 0.18,
      })
    );
    const woodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8b4513,
        roughness: 0.75,
        metalness: 0.05,
      })
    );
    const tacoShellMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf2b949,
        roughness: 0.62,
        emissive: 0x452d06,
        emissiveIntensity: 0.2,
      })
    );
    const tacoLettuceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3eb449,
        roughness: 0.68,
      })
    );

    // Torso (dark tee)
    const torso = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.18, 0.21, 0.54, 14)), shirtMat);
    torso.position.set(0, 0.42, 0);
    chefGroup.add(torso);

    // Broad shoulders cap
    const shoulders = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.11, 0.28, 6, 12)), shirtMat);
    shoulders.rotation.z = Math.PI * 0.5;
    shoulders.position.set(0, 0.64, 0);
    chefGroup.add(shoulders);

    // Crisp White Taqueria Apron front bib & waist skirt
    const apronBib = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.28, 0.34, 0.05)), apronMat);
    apronBib.position.set(0, 0.50, 0.175);
    chefGroup.add(apronBib);

    const apronWaist = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.215, 0.23, 0.26, 14, 1, false, -Math.PI * 0.45, Math.PI * 0.9)), apronMat);
    apronWaist.position.set(0, 0.24, 0.01);
    chefGroup.add(apronWaist);

    // Red pocket stripe on apron
    const apronPocket = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.16, 0.075, 0.02)), bandanaMat);
    apronPocket.position.set(0, 0.42, 0.202);
    chefGroup.add(apronPocket);

    // Apron neck strap
    const neckStrap = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.105, 0.014, 8, 16, Math.PI)), apronMat);
    neckStrap.position.set(0, 0.67, 0.04);
    neckStrap.rotation.x = Math.PI * 0.38;
    chefGroup.add(neckStrap);

    // Neck
    const neck = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.068, 0.076, 0.11, 12)), skinMat);
    neck.position.set(0, 0.72, 0.01);
    chefGroup.add(neck);

    // Head Group (rotates smoothly to track skater)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.86, 0.02);
    chefGroup.add(headGroup);

    // Head sphere
    const headMesh = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.145, 16, 14)), skinMat);
    headMesh.scale.set(0.95, 1.05, 0.96);
    headGroup.add(headMesh);

    // Nose
    const nose = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.028, 10, 8)), skinMat);
    nose.position.set(0, -0.01, 0.142);
    nose.scale.set(0.9, 1.0, 1.2);
    headGroup.add(nose);

    // Ears
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.032, 8, 8)), skinMat);
      ear.position.set(side * 0.135, -0.005, 0.0);
      ear.scale.set(0.55, 1.0, 0.8);
      headGroup.add(ear);
    }

    // Classic thick handlebar mustache
    for (const side of [-1, 1]) {
      const stache = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.019, 0.055, 6, 10)), hairMat);
      stache.position.set(side * 0.038, -0.046, 0.132);
      stache.rotation.z = side * -1.18;
      stache.rotation.y = side * -0.22;
      headGroup.add(stache);
    }

    // Friendly white smile line under mustache
    const smile = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.06, 0.014, 0.015)), chefHatMat);
    smile.position.set(0, -0.072, 0.128);
    headGroup.add(smile);

    // Cool retro sunglasses
    for (const side of [-1, 1]) {
      const lens = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.068, 0.044, 0.02)), shadesLensMat);
      lens.position.set(side * 0.046, 0.026, 0.134);
      headGroup.add(lens);
      const rim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.076, 0.052, 0.014)), shadesFrameMat);
      rim.position.set(side * 0.046, 0.026, 0.129);
      headGroup.add(rim);
    }
    const bridge = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.035, 0.014, 0.016)), shadesFrameMat);
    bridge.position.set(0, 0.032, 0.136);
    headGroup.add(bridge);

    // Bright Red Bandana wrap around forehead + back knot tails
    const bandanaBand = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.15, 0.146, 0.065, 16)), bandanaMat);
    bandanaBand.position.set(0, 0.085, 0.0);
    headGroup.add(bandanaBand);

    for (const side of [-1, 1]) {
      const tail = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.025, 0.11, 8)), bandanaMat);
      tail.position.set(side * 0.035, 0.055, -0.155);
      tail.rotation.x = -2.45;
      tail.rotation.z = side * 0.35;
      headGroup.add(tail);
    }

    // Crisp White Chef Cap / Toque sitting above the red bandana
    const hatBase = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.135, 0.13, 0.07, 14)), chefHatMat);
    hatBase.position.set(0, 0.14, 0);
    headGroup.add(hatBase);

    const hatPuffCenter = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.13, 14, 12)), chefHatMat);
    hatPuffCenter.position.set(0, 0.215, 0);
    hatPuffCenter.scale.set(1.12, 0.72, 1.08);
    headGroup.add(hatPuffCenter);

    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2 + 0.4;
      const puff = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.072, 10, 8)), chefHatMat);
      puff.position.set(Math.cos(ang) * 0.085, 0.205, Math.sin(ang) * 0.075);
      headGroup.add(puff);
    }

    // Articulated Left Arm (waves to approaching skaters & pumps on cheer)
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(0.24, 0.64, 0.02);
    chefGroup.add(leftArmPivot);

    const leftSleeve = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.055, 0.13, 6, 10)), shirtMat);
    leftSleeve.position.set(0.02, -0.07, 0.03);
    leftSleeve.rotation.x = -0.35;
    leftArmPivot.add(leftSleeve);

    const leftForearm = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.044, 0.18, 6, 10)), skinMat);
    leftForearm.position.set(0.03, -0.20, 0.12);
    leftForearm.rotation.x = -0.85;
    leftArmPivot.add(leftForearm);

    const leftHand = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.048, 10, 8)), skinMat);
    leftHand.position.set(0.03, -0.28, 0.22);
    leftArmPivot.add(leftHand);

    // Articulated Right Arm (holds metallic spatula + sizzling golden street taco!)
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(-0.24, 0.64, 0.02);
    chefGroup.add(rightArmPivot);

    const rightSleeve = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.055, 0.13, 6, 10)), shirtMat);
    rightSleeve.position.set(-0.02, -0.07, 0.04);
    rightSleeve.rotation.x = -0.45;
    rightArmPivot.add(rightSleeve);

    const rightForearm = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.044, 0.18, 6, 10)), skinMat);
    rightForearm.position.set(-0.02, -0.18, 0.16);
    rightForearm.rotation.x = -1.1;
    rightArmPivot.add(rightForearm);

    const rightHand = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.048, 10, 8)), skinMat);
    rightHand.position.set(-0.02, -0.22, 0.28);
    rightArmPivot.add(rightHand);

    // Metallic Spatula + Golden Street Taco held in Right Hand
    const spatulaGroup = new THREE.Group();
    spatulaGroup.position.set(-0.02, -0.22, 0.28);
    rightArmPivot.add(spatulaGroup);

    const handle = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.015, 0.017, 0.14, 8)), woodMat);
    handle.rotation.x = Math.PI * 0.5;
    handle.position.set(0, 0, 0.05);
    spatulaGroup.add(handle);

    const shaft = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.018, 0.008, 0.14)), steelMat);
    shaft.position.set(0, 0.01, 0.17);
    shaft.rotation.x = -0.12;
    spatulaGroup.add(shaft);

    const blade = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.11, 0.008, 0.15)), steelMat);
    blade.position.set(0, 0.02, 0.29);
    spatulaGroup.add(blade);

    // Mini crispy golden taco resting on the spatula blade
    const miniTaco = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 0.036, 12, 1, false, 0, Math.PI)),
      tacoShellMat
    );
    miniTaco.rotation.z = Math.PI * 0.5;
    miniTaco.rotation.y = Math.PI * 0.5;
    miniTaco.position.set(0, 0.04, 0.30);
    spatulaGroup.add(miniTaco);

    const miniLettuce = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.08, 0.02, 0.026)), tacoLettuceMat);
    miniLettuce.position.set(0, 0.072, 0.30);
    spatulaGroup.add(miniLettuce);

    return { chefGroup, headGroup, leftArmPivot, rightArmPivot, spatulaGroup };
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
          this.startChallenge(currentTotalScore);
          const def = CHALLENGES[this.challengeIdx % CHALLENGES.length];
          this.frameEvents.justStarted = true;
          this.frameEvents.startedChallengeName = def.name;
          this.frameEvents.startedSummary = def.bannerSummary;
        }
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
    const t = this.animTime;
    const dx = skaterPos.x - this.windowWorldPos.x;
    const dz = skaterPos.z - this.windowWorldPos.z;
    const dist = Math.hypot(dx, dz);

    // Head subtly tracks the skater within +-42 deg
    let targetHeadYaw = 0;
    if (dist < 28) {
      const worldAngleToSkater = Math.atan2(dx, dz);
      let relAngle = worldAngleToSkater - TRUCK_ROT_Y;
      while (relAngle > Math.PI) relAngle -= Math.PI * 2;
      while (relAngle < -Math.PI) relAngle += Math.PI * 2;
      targetHeadYaw = THREE.MathUtils.clamp(relAngle, -0.72, 0.72);
    }
    this.chefHeadGroup.rotation.y += (targetHeadYaw - this.chefHeadGroup.rotation.y) * Math.min(1, dt * 6.0);

    if (this.cheerTimer > 0) {
      this.cheerTimer = Math.max(0, this.cheerTimer - dt);
      // Enthusiastic two-arm fist-pump & jump cheer!
      const jump = Math.abs(Math.sin(t * 9.5)) * 0.09;
      this.chefGroup.position.y = 0.75 + jump;
      this.chefGroup.rotation.z = Math.sin(t * 9.5) * 0.08;
      this.chefHeadGroup.rotation.x = -0.06 + Math.sin(t * 14) * 0.06;

      const pumpL = -2.15 + Math.sin(t * 13.0) * 0.32;
      const pumpR = -2.15 + Math.sin(t * 13.0 + 0.9) * 0.32;
      this.leftArmPivot.rotation.set(pumpL, 0, 0.32);
      this.rightArmPivot.rotation.set(pumpR, 0, -0.32);
      this.spatulaGroup.rotation.set(Math.sin(t * 16.0) * 0.35, 0, 0);
      return;
    }

    // Idle / Approach / Active animation
    const energy = this.phase === 'active' ? 1.45 : 1.0;
    this.chefGroup.position.y = 0.75 + Math.sin(t * 2.8 * energy) * 0.022;
    this.chefGroup.rotation.z = Math.sin(t * 1.4 * energy) * 0.032;
    this.chefHeadGroup.rotation.x = Math.sin(t * 2.1) * 0.04;

    // Right arm holds the metallic spatula & golden taco cleanly above the stainless counter
    const flipWave = Math.sin(t * 3.6 * energy);
    this.rightArmPivot.rotation.set(-1.05 + flipWave * 0.16, 0, -0.10);
    this.spatulaGroup.rotation.set(0.32 + Math.max(0, flipWave) * 0.32, 0, Math.sin(t * 2.4) * 0.08);

    // Left arm waves warmly toward skater when approaching & quest is available
    if (dist < 17 && this.phase === 'available') {
      const wave = Math.sin(t * 7.8) * 0.34;
      this.leftArmPivot.rotation.set(-2.15, 0, 0.35 + wave);
    } else if (this.phase === 'active') {
      this.leftArmPivot.rotation.set(-0.45 + Math.sin(t * 4.5) * 0.18, 0, 0.15);
    } else {
      this.leftArmPivot.rotation.set(-0.12 + Math.sin(t * 2.0) * 0.06, 0, 0.08);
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

    if (this.phase === 'available') {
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

    return {
      visible,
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
    this.scene.remove(this.root);
    for (const geo of this.ownedGeometries) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
