import * as THREE from 'three';
import { FAROL_FEATURES, roadBankY, roadGradeY, roadToWorld, worldToRoad } from './FarolRoad';
import type { ManeuverEvent } from '../physics/SurfskateController';
import type { TacoQuestHUDState, TacoQuestPhase } from './PacificTacoChefQuest';
import { formatNum, getLang, t, type TranslationKey } from '../i18n/i18n';

export type FarolSwellPhase = 'calm' | 'incoming' | 'rush';

export interface FarolSwellState {
  phase: FarolSwellPhase;
  /** Smooth 0..1 intensity (feed directly into FarolAtmosphere.update) */
  intensity: number;
  /** 2 during 'rush', 1 otherwise */
  scoreMultiplier: number;
  /** Seconds remaining in current phase */
  phaseRemainingSec: number;
  /** Total duration of current phase */
  phaseDurationSec: number;
  /** True on the exact update frame a phase transition occurs */
  justChangedPhase: boolean;
}

export type FarolCoverChallengeId =
  | 'CAB_ROOF_JUMP'
  | 'FORT_POOL_TRICKS'
  | 'RESCUE_GAP';

export type FarolQuestPhase = TacoQuestPhase;

/** cabRoof and rescueGap are in road coordinates (see FarolRoad.ts), the fort pool in world x / z. */
export interface FarolQuestZones {
  cabRoof?: {
    d: number;
    sMin: number;
    sMax: number;
    halfWidth: number;
    minHeightAboveRoad: number;
    minSpeedKmh: number;
  };
  fortPool?: {
    centerX: number;
    centerZ: number;
    radiusX: number;
    radiusZ: number;
  };
  rescueGap?: {
    d: number;
    s: number;
    radiusD: number;
    radiusS: number;
    minAirHeight?: number;
    minAirTimeSec?: number;
  };
}

export interface FarolEventsOptions {
  scene: THREE.Scene;
  sampleGroundY: (x: number, z: number) => number;
  /** World X/Z of the 1.50m golden quest trigger ring (default { x: 8.8, z: 45.8 }) */
  questAnchor?: { x: number; z: number };
  /** World X/Z of the MakeHuman photographer for floating beacon & flash strobe */
  photographerPos?: { x: number; z: number };
  /** Configurable world-space bounds for the 3 Cover Shot challenges */
  zones?: FarolQuestZones;
  /** Optional swell cycle timing overrides (defaults: 28s calm, 4s incoming, 12s rush) */
  swellTiming?: {
    calmDurationSec?: number;
    incomingDurationSec?: number;
    rushDurationSec?: number;
  };
  /** Mount built-in comic speech bubble, active quest tracker, swell banner & shutter flash overlay (default true) */
  mountBuiltInUI?: boolean;
  /** Callbacks */
  onSwellStateChange?: (state: FarolSwellState) => void;
  onQuestBriefingOpen?: (challengeId: FarolCoverChallengeId, title: string, quote: string) => void;
  /** The player looks at another mission while the briefing is open */
  onQuestPicked?: (challengeId: FarolCoverChallengeId) => void;
  onQuestStarted?: (challengeId: FarolCoverChallengeId, title: string) => void;
  onQuestCompleted?: (challengeId: FarolCoverChallengeId, rewardPts: number, flowBoost: number) => void;
  onQuestFailed?: (challengeId: FarolCoverChallengeId) => void;
  /** Fires right when camera shutter flash triggers (hook WebAudio shutter SFX here) */
  onShutterFlash?: (reason: 'quest_complete' | 'briefing' | 'manual') => void;
}

export interface FarolQuestSnapshot {
  phase: FarolQuestPhase;
  challengeId: FarolCoverChallengeId;
  challengeTitle: string;
  briefingQuote: string;
  objectiveLabel: string;
  progress: number;
  target: number;
  timeRemainingSec: number;
  durationSec: number;
  rewardPts: number;
  isBriefingOpen: boolean;
}

export interface FarolUpdateExtraOptions {
  isGameplayActive?: boolean;
  isBailing?: boolean;
  isAirborne?: boolean;
  airTimeSec?: number;
}

export interface FarolEventsHandle {
  group: THREE.Group;
  update: (
    elapsed: number,
    dt: number,
    skaterPos?: THREE.Vector3,
    skaterSpeedKmh?: number,
    opts?: FarolUpdateExtraOptions,
  ) => void;
  notifyManeuver: (ev: ManeuverEvent, skaterPos?: THREE.Vector3) => void;
  notifyAirLanding: (airTimeSec: number, skaterPos?: THREE.Vector3, speedKmh?: number) => void;
  notifyCabRoofJump: (speedKmh?: number) => void;
  notifyFortPoolTrick: () => void;
  notifyRescueGap: () => void;
  notifyRescueGapCleared: () => void;
  isBriefingActive: () => boolean;
  acceptBriefing: () => boolean;
  dismissBriefing: () => void;
  /** Arrow keys, A / D and 1 to 3 pick a mission while the briefing is open. True if the key was used. */
  handleBriefingKey: (code: string) => boolean;
  getSwellIntensity: () => number;
  getScoreMultiplier: () => number;
  getSwellState: () => FarolSwellState;
  getQuestSnapshot: () => FarolQuestSnapshot;
  getHUDState: () => TacoQuestHUDState;
  triggerSwellIncomingNow: () => void;
  triggerSwellRushNow: () => void;
  triggerShutterFlash: (caption?: string) => void;
  forceOpenBriefingForTest: () => void;
  forceStartChallengeForTest: (challengeId?: FarolCoverChallengeId) => void;
  forceCompleteChallengeForTest: () => void;
  setEnabled: (enabled: boolean) => void;
  resetSession: () => void;
  dispose: () => void;
}

interface CoverShotChallengeDef {
  id: FarolCoverChallengeId;
  title: string;
  badge: string;
  briefingQuote: string;
  objectiveLabel: string;
  target: number;
  /** Short name and task in the mission picker */
  pickName: TranslationKey;
  pickTask: TranslationKey;
}

const COVER_SHOT_CHALLENGES: readonly CoverShotChallengeDef[] = [
  {
    id: 'CAB_ROOF_JUMP',
    title: 'CAB ROOF COVER SHOT',
    badge: 'CAB ROOF JUMP',
    briefingQuote:
      'Blast over the Pickup Cab Roof at 30+ km/h for the cover shot! (+2,500 PTS)',
    objectiveLabel: 'Blast over Pickup Cab Roof (30+ km/h)',
    target: 1,
    pickName: 'coverPick.cab',
    pickTask: 'coverPick.cabTask',
  },
  {
    id: 'FORT_POOL_TRICKS',
    title: 'FORT POOL SPREAD',
    badge: 'FORT POOL ×3',
    briefingQuote:
      'Drop into the Fort Pool & land 3 tricks for my magazine spread! (+2,500 PTS)',
    objectiveLabel: 'Land 3 Tricks in Fort Pool',
    target: 3,
    pickName: 'coverPick.pool',
    pickTask: 'coverPick.poolTask',
  },
  {
    id: 'RESCUE_GAP',
    title: 'RESCUE JET-SKI GAP',
    badge: 'RESCUE GAP',
    briefingQuote:
      'Launch clean over the Rescue Jet-Ski Gap! (+2,500 PTS)',
    objectiveLabel: 'Launch clean over Rescue Jet-Ski Gap',
    target: 1,
    pickName: 'coverPick.gap',
    pickTask: 'coverPick.gapTask',
  },
];

// Proven Pacifica / Dogtown ring & quest timing constants
const RING_VISUAL_OUTER_RADIUS = 1.50;
const RING_INNER_TRIGGER_RADIUS = 0.85;
const RING_BRIEFING_EXIT_RADIUS = 1.55;
const QUEST_DURATION_SEC = 30.0;
const QUEST_REWARD_PTS = 2500;
const QUEST_FLOW_BOOST = 35;
const QUEST_COOLDOWN_SEC = 3.0;
const COMPLETE_HOLD_SEC = 3.4;
const FAILED_HOLD_SEC = 2.4;

const COVERS_DONE_KEY = 'surfsk8.farolCoversDone.v1';

function loadCoversDone(): Set<FarolCoverChallengeId> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(COVERS_DONE_KEY) ?? '[]');
    const ids = Array.isArray(raw) ? raw : [];
    return new Set(COVER_SHOT_CHALLENGES.map((c) => c.id).filter((id) => ids.includes(id)));
  } catch {
    return new Set();
  }
}

function saveCoversDone(done: ReadonlySet<FarolCoverChallengeId>): void {
  try {
    localStorage.setItem(COVERS_DONE_KEY, JSON.stringify([...done]));
  } catch {
    // Private mode or full storage: the ticks last until the page is closed
  }
}

const DEFAULT_QUEST_ANCHOR = { x: 8.6, z: 45.2 };
const DEFAULT_PHOTOGRAPHER_POS = { x: 9.2, z: 46.8 };

const DEFAULT_CALM_SEC = 28.0;
const DEFAULT_INCOMING_SEC = 4.0;
const DEFAULT_RUSH_SEC = 12.0;
const SWELL_FADE_OUT_SEC = 2.2;

const DEFAULT_CAB_ROOF_ZONE = {
  d: FAROL_FEATURES.truck.d,
  sMin: FAROL_FEATURES.truck.cabDeckS0 - 0.6,
  sMax: FAROL_FEATURES.truck.exitS + 0.8,
  halfWidth: 1.45,
  minHeightAboveRoad: 1.65,
  minSpeedKmh: 28,
};

const DEFAULT_FORT_POOL_ZONE = {
  centerX: 0.0,
  centerZ: 65.5,
  radiusX: 7.8,
  radiusZ: 6.8,
};

const DEFAULT_RESCUE_GAP_ZONE = {
  d: FAROL_FEATURES.rescueGap.d,
  s: -10.0,
  radiusD: 2.4,
  radiusS: 9.0,
  minAirHeight: 0.42,
  minAirTimeSec: 0.20,
};

const CONFETTI_COUNT = 64;
const CLIFF_PLUME_COUNT = 34;
const DRIFT_SPRAY_COUNT = 38;

function smoothstep01(t: number): number {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

interface ResourceTracker {
  trackGeo: <T extends THREE.BufferGeometry>(geo: T) => T;
  trackMat: <T extends THREE.Material>(mat: T) => T;
  trackTex: <T extends THREE.Texture>(tex: T) => T;
  disposeAll: () => void;
}

function createResourceTracker(): ResourceTracker {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  return {
    trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
      geometries.push(geo);
      return geo;
    },
    trackMat<T extends THREE.Material>(mat: T): T {
      materials.push(mat);
      return mat;
    },
    trackTex<T extends THREE.Texture>(tex: T): T {
      textures.push(tex);
      return tex;
    },
    disposeAll(): void {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
      geometries.length = 0;
      materials.length = 0;
      textures.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Procedural Soft Volumetric Cloud / Spray Textures (Zero Harsh Squares!)
// ---------------------------------------------------------------------------

function createSoftMistCloudTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  // Overlapping organic mist puffs strictly contained within radius 0.46 * size
  const lobes = [
    { x: 0.0, y: 0.0, r: 0.34, a: 0.56 },
    { x: -0.14, y: -0.07, r: 0.25, a: 0.42 },
    { x: 0.15, y: -0.05, r: 0.26, a: 0.44 },
    { x: -0.09, y: 0.12, r: 0.24, a: 0.38 },
    { x: 0.12, y: 0.11, r: 0.23, a: 0.36 },
    { x: 0.0, y: -0.14, r: 0.22, a: 0.32 },
  ];

  for (const lobe of lobes) {
    const lx = c + lobe.x * size;
    const ly = c + lobe.y * size;
    const lr = lobe.r * size;
    const grad = ctx.createRadialGradient(lx, ly, 0, lx, ly, lr);
    grad.addColorStop(0.0, `rgba(232, 245, 255, ${lobe.a})`);
    grad.addColorStop(0.45, `rgba(210, 234, 248, ${lobe.a * 0.45})`);
    grad.addColorStop(1.0, 'rgba(195, 224, 242, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Strict circular feather mask guaranteeing alpha === 0 before canvas boundary
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(c, c, size * 0.12, c, c, size * 0.48);
  mask.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  mask.addColorStop(0.68, 'rgba(255, 255, 255, 0.72)');
  mask.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFineSeaSprayTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  // Soft sunlit base halo
  const halo = ctx.createRadialGradient(c, c, 0, c, c, size * 0.45);
  halo.addColorStop(0.0, 'rgba(245, 252, 255, 0.62)');
  halo.addColorStop(0.38, 'rgba(220, 242, 255, 0.28)');
  halo.addColorStop(0.76, 'rgba(195, 230, 248, 0.06)');
  halo.addColorStop(1.0, 'rgba(180, 220, 245, 0.0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Delicate glistening sea-spray droplets inside safe circular margin
  let seed = 42.19;
  const nextRand = (): number => {
    seed = (seed * 16807.0) % 2147483647.0;
    return (seed % 10000) / 10000;
  };
  for (let i = 0; i < 42; i++) {
    const ang = nextRand() * Math.PI * 2;
    const rad = Math.sqrt(nextRand()) * size * 0.36;
    const dx = c + Math.cos(ang) * rad;
    const dy = c + Math.sin(ang) * rad;
    const dr = 2.0 + nextRand() * 6.5;
    const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, dr);
    dg.addColorStop(0.0, 'rgba(255, 255, 255, 0.72)');
    dg.addColorStop(1.0, 'rgba(235, 248, 255, 0.0)');
    ctx.fillStyle = dg;
    ctx.beginPath();
    ctx.arc(dx, dy, dr, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPhotographerBeaconTexture(
  mode: 'available' | 'active' | 'complete',
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;

  const glow = ctx.createRadialGradient(cx, cy, 42, cx, cy, 122);
  if (mode === 'complete') {
    glow.addColorStop(0, 'rgba(34, 197, 94, 0.88)');
    glow.addColorStop(0.65, 'rgba(34, 197, 94, 0.28)');
    glow.addColorStop(1, 'rgba(34, 197, 94, 0.0)');
  } else if (mode === 'active') {
    glow.addColorStop(0, 'rgba(249, 115, 22, 0.82)');
    glow.addColorStop(0.65, 'rgba(251, 191, 36, 0.24)');
    glow.addColorStop(1, 'rgba(251, 191, 36, 0.0)');
  } else {
    glow.addColorStop(0, 'rgba(250, 204, 21, 0.94)');
    glow.addColorStop(0.62, 'rgba(245, 158, 11, 0.34)');
    glow.addColorStop(1, 'rgba(245, 158, 11, 0.0)');
  }
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, 122, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = mode === 'complete' ? 'rgba(6, 78, 59, 0.94)' : 'rgba(12, 18, 28, 0.92)';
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
    ctx.font = '86px system-ui, -apple-system, sans-serif';
    ctx.fillText('📸', cx, cy + 4);
  } else {
    ctx.font = '72px system-ui, -apple-system, sans-serif';
    ctx.fillText('📸', cx - 18, cy + 4);
    ctx.fillStyle = '#facc15';
    ctx.font = '900 84px system-ui, -apple-system, sans-serif';
    ctx.fillText('!', cx + 44, cy + 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createCameraFlashSpriteTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.18, 'rgba(240, 249, 255, 0.92)');
  grad.addColorStop(0.42, 'rgba(195, 232, 255, 0.34)');
  grad.addColorStop(1.0, 'rgba(180, 220, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(half, half);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
  ctx.beginPath();
  ctx.ellipse(0, 0, half * 0.94, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, 0, 2.5, half * 0.94, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Volumetric Sea-Spray Particle System
// ---------------------------------------------------------------------------

interface SpraySpriteParticle {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  layer: 'cliff' | 'drift';
  age: number;
  maxAge: number;
  vx: number;
  vy: number;
  vz: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
  rotSpeed: number;
  phase: number;
}

function buildSeaSpraySystem(tracker: ResourceTracker): {
  group: THREE.Group;
  particles: SpraySpriteParticle[];
  respawnParticle: (p: SpraySpriteParticle, initialFraction?: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'Farol_MonsterSwellSpray';
  group.visible = false;

  const mistTex = tracker.trackTex(createSoftMistCloudTexture());
  const sprayTex = tracker.trackTex(createFineSeaSprayTexture());

  let seed = 103.7;
  const rand = (): number => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  const randRange = (min: number, max: number): number => min + rand() * (max - min);

  /** Heights are above the road, which climbs and bends for z < 20. */
  const placeOnHill = (out: THREE.Vector3, x: number, y: number, z: number): void => {
    if (z >= 20) {
      out.set(x, y, z);
      return;
    }
    const p = roadToWorld(z, x);
    out.set(p.x, y + roadGradeY(z), p.z);
  };

  const respawnParticle = (p: SpraySpriteParticle, initialFraction = 0): void => {
    if (p.layer === 'cliff') {
      // Launch dramatic Atlantic spray plumes over the western Praia do Norte cliff rim & seaward Fort promontory
      const behindFort = rand() < 0.36;
      const sx = behindFort ? randRange(-14.0, 14.5) : randRange(-17.5, -10.5);
      const sz = behindFort ? randRange(50.0, 84.0) : randRange(-16.0, 72.0);
      const sy = randRange(-2.0, 2.2);

      placeOnHill(p.sprite.position, sx, sy, sz);
      p.vx = behindFort ? randRange(-2.0, 2.4) : randRange(4.8, 9.2);
      p.vy = randRange(4.2, 7.6);
      p.vz = behindFort ? randRange(-6.6, -2.8) : randRange(-1.4, 2.2);
      p.startScale = randRange(5.0, 7.8);
      p.endScale = randRange(11.5, 17.0);
      p.baseOpacity = randRange(0.40, 0.62);
      p.maxAge = randRange(2.5, 4.3);
    } else {
      // Drifting sunlit sea-mist & spray veils sweeping across lower Estrada do Farol & Fort Plaza
      const sx = randRange(-14.5, 11.5);
      const sz = randRange(-18.0, 76.0);
      const sy = randRange(0.8, 5.4);

      placeOnHill(p.sprite.position, sx, sy, sz);
      p.vx = randRange(5.0, 9.6);
      p.vy = randRange(0.55, 1.9);
      p.vz = randRange(-1.8, 1.8);
      p.startScale = randRange(3.6, 5.8);
      p.endScale = randRange(8.0, 12.6);
      p.baseOpacity = randRange(0.32, 0.50);
      p.maxAge = randRange(1.9, 3.4);
    }

    p.rotSpeed = randRange(-0.55, 0.55);
    p.phase = rand() * Math.PI * 2;
    p.age = initialFraction * p.maxAge;
    p.mat.rotation = rand() * Math.PI * 2;
  };

  const particles: SpraySpriteParticle[] = [];

  for (let i = 0; i < CLIFF_PLUME_COUNT; i++) {
    const useAdditive = i % 3 !== 0;
    const mat = tracker.trackMat(
      new THREE.SpriteMaterial({
        map: i % 2 === 0 ? mistTex : sprayTex,
        color: useAdditive ? 0xdff4ff : 0xcbe4f5,
        transparent: true,
        opacity: 0,
        blending: useAdditive ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false,
        fog: true,
      }),
    );
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 5;
    group.add(sprite);
    const p: SpraySpriteParticle = {
      sprite,
      mat,
      layer: 'cliff',
      age: 0,
      maxAge: 3.0,
      vx: 5,
      vy: 4,
      vz: 0,
      startScale: 4,
      endScale: 10,
      baseOpacity: 0.32,
      rotSpeed: 0.2,
      phase: 0,
    };
    respawnParticle(p, i / CLIFF_PLUME_COUNT);
    particles.push(p);
  }

  for (let i = 0; i < DRIFT_SPRAY_COUNT; i++) {
    const mat = tracker.trackMat(
      new THREE.SpriteMaterial({
        map: i % 3 === 0 ? mistTex : sprayTex,
        color: 0xe6f7ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: true,
      }),
    );
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 5;
    group.add(sprite);
    const p: SpraySpriteParticle = {
      sprite,
      mat,
      layer: 'drift',
      age: 0,
      maxAge: 2.5,
      vx: 6,
      vy: 1,
      vz: 0,
      startScale: 3,
      endScale: 7,
      baseOpacity: 0.25,
      rotSpeed: 0.2,
      phase: 0,
    };
    respawnParticle(p, i / DRIFT_SPRAY_COUNT);
    particles.push(p);
  }

  return { group, particles, respawnParticle };
}

// ---------------------------------------------------------------------------
// Self-Contained Scoped DOM UI (Comic Speech Bubble + Quest Card + Swell Pill + Shutter Flash)
// ---------------------------------------------------------------------------

interface FarolBuiltInUI {
  styleEl: HTMLStyleElement;
  rootEl: HTMLDivElement;
  briefingEl: HTMLDivElement;
  briefingSpeakerEl: HTMLDivElement;
  briefingBadgeEl: HTMLDivElement;
  briefingPickEls: HTMLButtonElement[];
  briefingTextEl: HTMLDivElement;
  briefingCloseBtn: HTMLButtonElement;
  briefingAcceptBtn: HTMLButtonElement;
  questCardEl: HTMLDivElement;
  questTimerEl: HTMLSpanElement;
  questSubtitleEl: HTMLDivElement;
  questObjRowEl: HTMLDivElement;
  questObjIconEl: HTMLSpanElement;
  questObjLabelEl: HTMLSpanElement;
  questObjProgEl: HTMLSpanElement;
  swellPillEl: HTMLDivElement;
  swellTitleEl: HTMLSpanElement;
  swellSubEl: HTMLSpanElement;
  shutterFlashEl: HTMLDivElement;
  shutterStampEl: HTMLDivElement;
  shutterStampSubEl: HTMLDivElement;
  lastBriefingKey: string;
  lastCardKey: string;
  lastSwellKey: string;
  shutterTimeoutId: number | null;
  stampTimeoutId: number | null;
  dispose: () => void;
}

const FAROL_UI_STYLE_ID = 'farol-events-quest-styles';

function mountFarolBuiltInUI(
  onAcceptClick: () => void,
  onCloseClick: () => void,
  onPick: (index: number) => void,
): FarolBuiltInUI | null {
  if (typeof document === 'undefined' || !document.body) return null;

  let styleEl = document.getElementById(FAROL_UI_STYLE_ID) as HTMLStyleElement | null;
  const createdStyle = !styleEl;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = FAROL_UI_STYLE_ID;
    styleEl.textContent = `
      .farol-ui-root {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 950;
        font-family: "Barlow Condensed", "Inter", system-ui, -apple-system, sans-serif;
      }
      body.farol-briefing-open #hud-coach-hint,
      body.farol-briefing-open #hud-snap-hint {
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }

      /* Comic Speech Bubble — matches Pacifica & Dogtown exact proven UX */
      .farol-briefing-bubble {
        position: absolute;
        left: 50%;
        top: 86px;
        transform: translateX(-50%) translateY(-12px) scale(0.96);
        width: min(92vw, 490px);
        box-sizing: border-box;
        background: #0b111e;
        border: 2px solid rgba(251, 191, 36, 0.96);
        border-radius: 18px;
        padding: 13px 18px 14px;
        color: #f8fafc;
        pointer-events: none;
        opacity: 0;
        visibility: hidden;
        box-shadow: 0 16px 38px rgba(0, 0, 0, 0.78), 0 0 26px rgba(251, 191, 36, 0.28);
        transition: opacity 0.22s ease, transform 0.22s cubic-bezier(0.2, 1.3, 0.4, 1), visibility 0.22s ease;
      }
      .farol-briefing-bubble::before,
      .farol-briefing-bubble::after {
        content: '';
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        width: 0;
        height: 0;
        border-style: solid;
        pointer-events: none;
      }
      .farol-briefing-bubble::before {
        top: 100%;
        border-width: 11px 11px 0 11px;
        border-color: rgba(251, 191, 36, 0.94) transparent transparent transparent;
      }
      .farol-briefing-bubble::after {
        top: calc(100% - 2px);
        border-width: 9px 9px 0 9px;
        border-color: rgba(10, 16, 28, 0.96) transparent transparent transparent;
      }
      .farol-briefing-bubble.visible {
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
        transform: translateX(-50%) translateY(0) scale(1);
      }
      .farol-briefing-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 6px;
      }
      .farol-briefing-speaker {
        font-size: 13.5px;
        font-weight: 900;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #fbbf24;
      }
      .farol-briefing-badge {
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.07em;
        text-transform: uppercase;
        color: #fff7ed;
        background: rgba(14, 165, 233, 0.28);
        border: 1px solid rgba(56, 189, 248, 0.72);
        border-radius: 999px;
        padding: 2px 9px;
      }
      .farol-briefing-text {
        font-size: 15.5px;
        font-weight: 600;
        line-height: 1.4;
        color: #f8fafc;
        margin-bottom: 11px;
      }
      .farol-briefing-text strong {
        color: #fde047;
        font-weight: 800;
      }
      .farol-briefing-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .farol-briefing-picks {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 7px;
        margin-bottom: 10px;
      }
      .farol-briefing-pick {
        position: relative;
        min-height: 46px;
        padding: 6px 8px;
        border: 1.5px solid rgba(148, 163, 184, 0.45);
        border-radius: 11px;
        background: rgba(255, 255, 255, 0.05);
        color: #e2e8f0;
        font-family: inherit;
        font-size: 14px;
        font-weight: 800;
        line-height: 1.15;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        cursor: pointer;
      }
      .farol-briefing-pick:hover {
        border-color: rgba(251, 191, 36, 0.75);
      }
      .farol-briefing-pick[aria-checked='true'] {
        border-color: #fbbf24;
        background: rgba(251, 191, 36, 0.2);
        color: #ffffff;
      }
      .farol-briefing-pick.done::after {
        content: '✓';
        position: absolute;
        top: -7px;
        right: -6px;
        width: 19px;
        height: 19px;
        border-radius: 50%;
        background: #22c55e;
        color: #052e16;
        font-size: 13px;
        font-weight: 900;
        line-height: 19px;
        text-align: center;
      }
      .farol-briefing-close {
        padding: 7px 4px;
        border: none;
        background: none;
        color: rgba(226, 232, 240, 0.85);
        font-family: inherit;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        cursor: pointer;
      }
      .farol-briefing-close:hover {
        color: #ffffff;
      }
      .farol-briefing-btn {
        font-family: inherit;
        font-size: 13.5px;
        font-weight: 900;
        letter-spacing: 0.07em;
        text-transform: uppercase;
        color: #12100a;
        background: linear-gradient(135deg, #facc15 0%, #f97316 100%);
        border: none;
        border-radius: 999px;
        padding: 7px 16px;
        cursor: pointer;
        box-shadow: 0 4px 14px rgba(249, 115, 22, 0.42);
        transition: transform 0.14s ease, filter 0.14s ease;
      }
      .farol-briefing-btn:hover {
        filter: brightness(1.08);
        transform: translateY(-1px);
      }
      .farol-briefing-btn:active {
        transform: scale(0.97);
      }

      @media (hover: hover) and (pointer: fine) {
        .farol-briefing-btn::after {
          content: ' [Enter]';
        }
      }

      /* Active Cover Shot Quest Tracker Card */
      .farol-quest-card {
        position: absolute;
        top: 112px;
        right: 18px;
        width: 268px;
        background: rgba(10, 16, 28, 0.88);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1.5px solid rgba(251, 191, 36, 0.78);
        border-radius: 14px;
        padding: 10px 13px;
        color: #f8fafc;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.52), 0 0 18px rgba(251, 191, 36, 0.18);
        opacity: 0;
        visibility: hidden;
        transform: translateX(14px);
        transition: opacity 0.2s ease, transform 0.2s ease, visibility 0.2s ease;
      }
      .farol-quest-card.visible {
        opacity: 1;
        visibility: visible;
        transform: translateX(0);
      }
      .farol-quest-card.completed {
        border-color: rgba(74, 222, 128, 0.9);
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55), 0 0 22px rgba(34, 197, 94, 0.35);
      }
      .farol-quest-card.failed {
        border-color: rgba(248, 113, 113, 0.85);
      }
      .farol-quest-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 3px;
      }
      .farol-quest-title {
        font-size: 13px;
        font-weight: 900;
        letter-spacing: 0.07em;
        color: #fbbf24;
        text-transform: uppercase;
      }
      .farol-quest-timer {
        font-size: 14px;
        font-weight: 900;
        color: #fef08a;
        font-variant-numeric: tabular-nums;
      }
      .farol-quest-timer.urgent {
        color: #f87171;
      }
      .farol-quest-timer.done {
        color: #4ade80;
      }
      .farol-quest-sub {
        font-size: 11.5px;
        font-weight: 700;
        color: rgba(226, 232, 240, 0.82);
        letter-spacing: 0.04em;
        margin-bottom: 7px;
        text-transform: uppercase;
      }
      .farol-quest-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 13px;
        font-weight: 700;
      }
      .farol-quest-row.done {
        background: rgba(34, 197, 94, 0.18);
        color: #bbf7d0;
      }
      .farol-quest-prog {
        font-weight: 900;
        color: #fde047;
        font-variant-numeric: tabular-nums;
      }

      /* Monster Swell Rush HUD Pill / Banner */
      .farol-swell-pill {
        position: absolute;
        top: 18px;
        left: 50%;
        transform: translateX(-50%) translateY(-10px);
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 7px 16px;
        border-radius: 999px;
        background: rgba(7, 24, 42, 0.9);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 2px solid rgba(56, 189, 248, 0.85);
        color: #f0f9ff;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55), 0 0 22px rgba(14, 165, 233, 0.35);
        opacity: 0;
        visibility: hidden;
        transition: opacity 0.25s ease, transform 0.25s ease, visibility 0.25s ease;
      }
      .farol-swell-pill.visible {
        opacity: 1;
        visibility: visible;
        transform: translateX(-50%) translateY(0);
      }
      .farol-swell-pill.incoming {
        border-color: rgba(251, 191, 36, 0.9);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55), 0 0 20px rgba(245, 158, 11, 0.35);
      }
      .farol-swell-pill.rush {
        background: linear-gradient(135deg, rgba(6, 78, 115, 0.94), rgba(14, 116, 144, 0.94));
        border-color: #fde047;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.6), 0 0 28px rgba(34, 211, 238, 0.52);
      }
      .farol-swell-title {
        font-size: 15px;
        font-weight: 900;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .farol-swell-sub {
        font-size: 13px;
        font-weight: 800;
        padding: 1px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.14);
        color: #fde047;
        font-variant-numeric: tabular-nums;
      }

      /* Crisp Camera Shutter Flash + 35mm Viewfinder Overlay */
      .farol-shutter-flash {
        position: absolute;
        inset: 0;
        background: radial-gradient(circle at center, rgba(255, 255, 255, 0.96) 0%, rgba(235, 246, 255, 0.88) 72%, rgba(255, 255, 255, 0.94) 100%);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.42s cubic-bezier(0.16, 1, 0.3, 1);
      }
      .farol-shutter-flash.active {
        opacity: 0.92;
        transition: none;
      }
      .farol-shutter-stamp {
        position: absolute;
        left: 50%;
        top: 34%;
        transform: translate(-50%, -50%) scale(0.92);
        padding: 12px 24px;
        border: 2px solid rgba(250, 204, 21, 0.95);
        border-radius: 14px;
        background: rgba(8, 13, 24, 0.88);
        color: #fef08a;
        text-align: center;
        letter-spacing: 0.09em;
        text-transform: uppercase;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65), 0 0 28px rgba(250, 204, 21, 0.32);
        opacity: 0;
        visibility: hidden;
        transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.2, 1.35, 0.4, 1), visibility 0.25s ease;
      }
      .farol-shutter-stamp.visible {
        opacity: 1;
        visibility: visible;
        transform: translate(-50%, -50%) scale(1);
      }
      .farol-shutter-stamp-main {
        font-size: 22px;
        font-weight: 900;
        color: #ffffff;
      }
      .farol-shutter-stamp-sub {
        font-size: 13.5px;
        font-weight: 800;
        color: #fde047;
        margin-top: 2px;
      }

      @media (max-width: 768px), (pointer: coarse) {
        .farol-briefing-bubble {
          top: 66px;
          padding: 11px 14px 12px;
        }
        .farol-briefing-text {
          font-size: 13.5px;
        }
        .farol-briefing-btn {
          font-size: 12.5px;
          padding: 6px 13px;
        }
        .farol-quest-card {
          top: 90px;
          right: 10px;
          width: 228px;
        }
      }
    `;
    document.head.appendChild(styleEl);
  }

  const rootEl = document.createElement('div');
  rootEl.className = 'farol-ui-root';
  rootEl.id = 'farol-events-quest-ui';

  // 1. Swell Rush Pill
  const swellPillEl = document.createElement('div');
  swellPillEl.className = 'farol-swell-pill';
  swellPillEl.setAttribute('role', 'status');
  const swellTitleEl = document.createElement('span');
  swellTitleEl.className = 'farol-swell-title';
  const swellSubEl = document.createElement('span');
  swellSubEl.className = 'farol-swell-sub';
  swellPillEl.append(swellTitleEl, swellSubEl);
  rootEl.appendChild(swellPillEl);

  // 2. Comic Speech Bubble Briefing
  const briefingEl = document.createElement('div');
  briefingEl.className = 'farol-briefing-bubble';
  briefingEl.setAttribute('role', 'dialog');
  briefingEl.setAttribute('aria-live', 'polite');

  const briefingHeader = document.createElement('div');
  briefingHeader.className = 'farol-briefing-header';
  const briefingSpeaker = document.createElement('div');
  briefingSpeaker.className = 'farol-briefing-speaker';
  const briefingBadgeEl = document.createElement('div');
  briefingBadgeEl.className = 'farol-briefing-badge';
  briefingHeader.append(briefingSpeaker, briefingBadgeEl);

  const picksEl = document.createElement('div');
  picksEl.className = 'farol-briefing-picks';
  picksEl.setAttribute('role', 'radiogroup');
  const briefingPickEls = COVER_SHOT_CHALLENGES.map((_, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'farol-briefing-pick';
    btn.setAttribute('role', 'radio');
    btn.addEventListener('click', () => {
      onPick(i);
      btn.blur(); // Space and Enter start the mission, they must not press this again
    });
    return btn;
  });
  picksEl.append(...briefingPickEls);

  const briefingTextEl = document.createElement('div');
  briefingTextEl.className = 'farol-briefing-text';

  const briefingFooter = document.createElement('div');
  briefingFooter.className = 'farol-briefing-footer';
  const briefingCloseBtn = document.createElement('button');
  briefingCloseBtn.type = 'button';
  briefingCloseBtn.className = 'farol-briefing-close';
  briefingCloseBtn.addEventListener('click', onCloseClick);
  const briefingAcceptBtn = document.createElement('button');
  briefingAcceptBtn.type = 'button';
  briefingAcceptBtn.className = 'farol-briefing-btn';
  briefingAcceptBtn.addEventListener('click', onAcceptClick);
  briefingFooter.append(briefingCloseBtn, briefingAcceptBtn);

  briefingEl.append(briefingHeader, picksEl, briefingTextEl, briefingFooter);
  rootEl.appendChild(briefingEl);

  // 3. Active Cover Shot Quest Tracker Card
  const questCardEl = document.createElement('div');
  questCardEl.className = 'farol-quest-card';
  const questTop = document.createElement('div');
  questTop.className = 'farol-quest-top';
  const questTitle = document.createElement('span');
  questTitle.className = 'farol-quest-title';
  questTitle.textContent = '📸 COVER SHOT';
  const questTimerEl = document.createElement('span');
  questTimerEl.className = 'farol-quest-timer';
  questTop.append(questTitle, questTimerEl);

  const questSubtitleEl = document.createElement('div');
  questSubtitleEl.className = 'farol-quest-sub';

  const questObjRowEl = document.createElement('div');
  questObjRowEl.className = 'farol-quest-row';
  const questObjIconEl = document.createElement('span');
  const questObjLabelEl = document.createElement('span');
  const questObjProgEl = document.createElement('span');
  questObjProgEl.className = 'farol-quest-prog';
  questObjRowEl.append(questObjIconEl, questObjLabelEl, questObjProgEl);

  questCardEl.append(questTop, questSubtitleEl, questObjRowEl);
  rootEl.appendChild(questCardEl);

  // 4. Camera Shutter Flash + Stamp Overlay
  const shutterFlashEl = document.createElement('div');
  shutterFlashEl.className = 'farol-shutter-flash';
  const shutterStampEl = document.createElement('div');
  shutterStampEl.className = 'farol-shutter-stamp';
  const shutterStampMain = document.createElement('div');
  shutterStampMain.className = 'farol-shutter-stamp-main';
  shutterStampMain.textContent = '📸 COVER SHOT CAPTURED!';
  const shutterStampSubEl = document.createElement('div');
  shutterStampSubEl.className = 'farol-shutter-stamp-sub';
  shutterStampSubEl.textContent = '+2,500 PTS • FAROL GIGANTE MAGAZINE';
  shutterStampEl.append(shutterStampMain, shutterStampSubEl);
  rootEl.append(shutterFlashEl, shutterStampEl);

  document.body.appendChild(rootEl);

  const ui: FarolBuiltInUI = {
    styleEl,
    rootEl,
    briefingEl,
    briefingSpeakerEl: briefingSpeaker,
    briefingBadgeEl,
    briefingPickEls,
    briefingTextEl,
    briefingCloseBtn,
    briefingAcceptBtn,
    questCardEl,
    questTimerEl,
    questSubtitleEl,
    questObjRowEl,
    questObjIconEl,
    questObjLabelEl,
    questObjProgEl,
    swellPillEl,
    swellTitleEl,
    swellSubEl,
    shutterFlashEl,
    shutterStampEl,
    shutterStampSubEl,
    lastBriefingKey: '',
    lastCardKey: '',
    lastSwellKey: '',
    shutterTimeoutId: null,
    stampTimeoutId: null,
    dispose(): void {
      briefingAcceptBtn.removeEventListener('click', onAcceptClick);
      document.body.classList.remove('farol-briefing-open');
      if (ui.shutterTimeoutId !== null) window.clearTimeout(ui.shutterTimeoutId);
      if (ui.stampTimeoutId !== null) window.clearTimeout(ui.stampTimeoutId);
      rootEl.remove();
      if (createdStyle && styleEl && styleEl.parentNode) {
        styleEl.remove();
      }
    },
  };

  return ui;
}

// ---------------------------------------------------------------------------
// Public Factory: createFarolEventsAndQuest
// ---------------------------------------------------------------------------

export function createFarolEventsAndQuest(options: FarolEventsOptions): FarolEventsHandle {
  const {
    scene,
    sampleGroundY,
    questAnchor = DEFAULT_QUEST_ANCHOR,
    photographerPos = options.questAnchor ? options.questAnchor : DEFAULT_PHOTOGRAPHER_POS,
    zones,
    swellTiming,
    mountBuiltInUI = true,
    onSwellStateChange,
    onQuestBriefingOpen,
    onQuestPicked,
    onQuestStarted,
    onQuestCompleted,
    onQuestFailed,
    onShutterFlash,
  } = options;

  const calmDurationSec = Math.max(4, swellTiming?.calmDurationSec ?? DEFAULT_CALM_SEC);
  const incomingDurationSec = Math.max(1.5, swellTiming?.incomingDurationSec ?? DEFAULT_INCOMING_SEC);
  const rushDurationSec = Math.max(4, swellTiming?.rushDurationSec ?? DEFAULT_RUSH_SEC);

  const cabRoofZone = { ...DEFAULT_CAB_ROOF_ZONE, ...zones?.cabRoof };
  const fortPoolZone = { ...DEFAULT_FORT_POOL_ZONE, ...zones?.fortPool };
  const rescueGapZone = { ...DEFAULT_RESCUE_GAP_ZONE, ...zones?.rescueGap };

  const tracker = createResourceTracker();
  const group = new THREE.Group();
  group.name = 'FarolEventsAndQuest';
  scene.add(group);

  // --- 1. Volumetric Atlantic Sea-Spray Plumes ---
  const spraySystem = buildSeaSpraySystem(tracker);
  group.add(spraySystem.group);

  // --- 2. Golden Ground Trigger Ring (1.50m visual / 0.85m inner trigger) ---
  const ringGroup = new THREE.Group();
  ringGroup.name = 'Farol_PhotographerQuestRing';

  const outerGeo = tracker.trackGeo(new THREE.RingGeometry(1.18, RING_VISUAL_OUTER_RADIUS, 48));
  outerGeo.rotateX(-Math.PI * 0.5);
  const outerRingMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  ringGroup.add(new THREE.Mesh(outerGeo, outerRingMat));

  const innerGeo = tracker.trackGeo(new THREE.RingGeometry(RING_INNER_TRIGGER_RADIUS, 1.00, 48));
  innerGeo.rotateX(-Math.PI * 0.5);
  const innerRingMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.54,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const innerRingMesh = new THREE.Mesh(innerGeo, innerRingMat);
  innerRingMesh.position.y = 0.005;
  ringGroup.add(innerRingMesh);

  const fillGeo = tracker.trackGeo(new THREE.CircleGeometry(1.18, 48));
  fillGeo.rotateX(-Math.PI * 0.5);
  const fillRingMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const fillRingMesh = new THREE.Mesh(fillGeo, fillRingMat);
  fillRingMesh.position.y = -0.003;
  ringGroup.add(fillRingMesh);

  // Align ring cleanly to local plaza asphalt slope
  const syncRingAndBeaconAnchors = (): void => {
    const gy = sampleGroundY(questAnchor.x, questAnchor.z);
    const baseY = Number.isFinite(gy) ? gy : 0;
    const hL = sampleGroundY(questAnchor.x - 1.5, questAnchor.z);
    const hR = sampleGroundY(questAnchor.x + 1.5, questAnchor.z);
    const hB = sampleGroundY(questAnchor.x, questAnchor.z - 1.5);
    const hF = sampleGroundY(questAnchor.x, questAnchor.z + 1.5);
    const safeL = Number.isFinite(hL) ? hL : baseY;
    const safeR = Number.isFinite(hR) ? hR : baseY;
    const safeB = Number.isFinite(hB) ? hB : baseY;
    const safeF = Number.isFinite(hF) ? hF : baseY;
    const maxY = Math.max(baseY, 0.5 * (safeL + safeR), 0.5 * (safeB + safeF));

    ringGroup.position.set(questAnchor.x, maxY + 0.045, questAnchor.z);
    ringGroup.rotation.z = Math.atan2(safeR - safeL, 3.0);
    ringGroup.rotation.x = -Math.atan2(safeF - safeB, 3.0);
  };
  syncRingAndBeaconAnchors();
  group.add(ringGroup);

  // --- 3. Floating Diegetic Photographer Quest Beacon + 3D Camera Strobe ---
  const beaconTexAvailable = tracker.trackTex(createPhotographerBeaconTexture('available'));
  const beaconTexActive = tracker.trackTex(createPhotographerBeaconTexture('active'));
  const beaconTexComplete = tracker.trackTex(createPhotographerBeaconTexture('complete'));

  const beaconMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: beaconTexAvailable,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    }),
  );
  const beaconSprite = new THREE.Sprite(beaconMat);
  const photoGroundRaw = sampleGroundY(photographerPos.x, photographerPos.z);
  const photoGroundY = Number.isFinite(photoGroundRaw) ? photoGroundRaw : 0;
  const beaconBaseY = photoGroundY + 2.82;
  beaconSprite.position.set(photographerPos.x, beaconBaseY, photographerPos.z);
  beaconSprite.scale.set(1.28, 1.28, 1.0);
  group.add(beaconSprite);

  const flashTex = tracker.trackTex(createCameraFlashSpriteTexture());
  const flash3DMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: flashTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  const flash3DSprite = new THREE.Sprite(flash3DMat);
  flash3DSprite.position.set(photographerPos.x, photoGroundY + 1.56, photographerPos.z);
  flash3DSprite.scale.set(2.4, 2.4, 1.0);
  flash3DSprite.visible = false;
  group.add(flash3DSprite);

  const flash3DLight = new THREE.PointLight(0xf0f8ff, 0, 14, 1.8);
  flash3DLight.position.set(photographerPos.x, photoGroundY + 1.65, photographerPos.z);
  group.add(flash3DLight);

  // --- 4. Celebratory Magazine Confetti Burst (InstancedMesh) ---
  const confettiGeo = tracker.trackGeo(new THREE.PlaneGeometry(0.11, 0.065));
  const confettiMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    }),
  );
  const confettiMesh = new THREE.InstancedMesh(confettiGeo, confettiMat, CONFETTI_COUNT);
  confettiMesh.frustumCulled = false;
  confettiMesh.visible = false;
  const confettiPalette = [
    new THREE.Color(0xfacc15),
    new THREE.Color(0x38bdf8),
    new THREE.Color(0xf97316),
    new THREE.Color(0xffffff),
    new THREE.Color(0x22d3ee),
  ];
  for (let i = 0; i < CONFETTI_COUNT; i++) {
    confettiMesh.setColorAt(i, confettiPalette[i % confettiPalette.length]);
  }
  if (confettiMesh.instanceColor) {
    confettiMesh.instanceColor.needsUpdate = true;
  }
  group.add(confettiMesh);

  const confettiPos = new Float32Array(CONFETTI_COUNT * 3);
  const confettiVel = new Float32Array(CONFETTI_COUNT * 3);
  const confettiRot = new Float32Array(CONFETTI_COUNT * 3);
  const confettiRotSpeed = new Float32Array(CONFETTI_COUNT * 3);
  const confettiLife = new Float32Array(CONFETTI_COUNT);
  let confettiActive = false;

  // Scratch math objects (zero per-frame heap allocations)
  const tmpVec = new THREE.Vector3();
  const tmpMatrix = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler();
  const tmpScale = new THREE.Vector3(1, 1, 1);

  // --- Runtime State ---
  let enabled = true;
  let disposed = false;
  let animTime = 0;

  // Swell Rush cycle state
  let swellPhase: FarolSwellPhase = 'calm';
  let swellPhaseElapsed = 0;
  let swellIntensity = 0;
  let swellFadeFromIntensity = 0;
  let swellFadeElapsed = SWELL_FADE_OUT_SEC;

  const swellStateSnapshot: FarolSwellState = {
    phase: 'calm',
    intensity: 0,
    scoreMultiplier: 1,
    phaseRemainingSec: calmDurationSec,
    phaseDurationSec: calmDurationSec,
    justChangedPhase: false,
  };

  // Cover Shot Quest state
  let questPhase: FarolQuestPhase = 'available';
  const coversDone = loadCoversDone();
  let challengeIdx = Math.max(0, COVER_SHOT_CHALLENGES.findIndex((c) => !coversDone.has(c.id)));
  /** The current mission is done: suggest another one next time. */
  let suggestNext = false;
  /** Closed without starting: the briefing opens again only after the rider has left the ring. */
  let mustLeaveRing = false;
  let questTimeRemaining = QUEST_DURATION_SEC;
  /** The rider starts from a standstill: the clock waits for the first push. */
  let questClockRunning = false;
  let questPhaseTimer = 0;
  let questProgress = 0;
  let objectiveFlashTimer = 0;
  let flash3DTimer = 0;
  let poolTrickDebounce = 0;
  let rescueGapAirTracking = false;
  let rescueGapAirTime = 0;
  let lastKnownSkaterPos = new THREE.Vector3(questAnchor.x, photoGroundY, questAnchor.z);

  const getCurrentChallenge = (): CoverShotChallengeDef =>
    COVER_SHOT_CHALLENGES[challengeIdx % COVER_SHOT_CHALLENGES.length];

  // --- Built-In Scoped UI & Shutter Flash ---
  let ui: FarolBuiltInUI | null = null;

  const triggerShutterOverlay = (
    reason: 'quest_complete' | 'briefing' | 'manual',
    caption?: string,
  ): void => {
    flash3DTimer = reason === 'briefing' ? 0.22 : 0.42;
    onShutterFlash?.(reason);

    if (!ui || reason === 'briefing') return;

    ui.shutterFlashEl.classList.add('active');
    // Force reflow so rapid consecutive flashes restart cleanly
    void ui.shutterFlashEl.offsetWidth;
    if (ui.shutterTimeoutId !== null) window.clearTimeout(ui.shutterTimeoutId);
    ui.shutterTimeoutId = window.setTimeout(() => {
      ui?.shutterFlashEl.classList.remove('active');
    }, 32);

    ui.shutterStampSubEl.textContent =
      caption ?? `+${QUEST_REWARD_PTS.toLocaleString('en-US')} PTS • FAROL GIGANTE MAGAZINE`;
    ui.shutterStampEl.classList.add('visible');
    if (ui.stampTimeoutId !== null) window.clearTimeout(ui.stampTimeoutId);
    ui.stampTimeoutId = window.setTimeout(() => {
      ui?.shutterStampEl.classList.remove('visible');
    }, 2200);
  };

  const spawnConfettiBurst = (): void => {
    confettiActive = true;
    confettiMesh.visible = true;
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const i3 = i * 3;
      confettiPos[i3] = photographerPos.x + (Math.random() - 0.5) * 1.3;
      confettiPos[i3 + 1] = photoGroundY + 1.9 + (Math.random() - 0.3) * 0.5;
      confettiPos[i3 + 2] = photographerPos.z + (Math.random() - 0.5) * 1.3;

      const ang = Math.random() * Math.PI * 2;
      const spd = 2.0 + Math.random() * 3.8;
      confettiVel[i3] = Math.cos(ang) * spd;
      confettiVel[i3 + 1] = 2.8 + Math.random() * 3.6;
      confettiVel[i3 + 2] = Math.sin(ang) * spd;

      confettiRot[i3] = Math.random() * Math.PI * 2;
      confettiRot[i3 + 1] = Math.random() * Math.PI * 2;
      confettiRot[i3 + 2] = Math.random() * Math.PI * 2;

      confettiRotSpeed[i3] = (Math.random() - 0.5) * 9;
      confettiRotSpeed[i3 + 1] = (Math.random() - 0.5) * 9;
      confettiRotSpeed[i3 + 2] = (Math.random() - 0.5) * 9;

      confettiLife[i] = 2.2 + Math.random() * 1.4;
    }
  };

  /** The next mission without a cover yet, or simply the next one. */
  const suggestNextChallenge = (): void => {
    const n = COVER_SHOT_CHALLENGES.length;
    let next = (challengeIdx + 1) % n;
    for (let i = 1; i < n; i++) {
      const idx = (challengeIdx + i) % n;
      if (!coversDone.has(COVER_SHOT_CHALLENGES[idx].id)) {
        next = idx;
        break;
      }
    }
    challengeIdx = next;
  };

  const resetQuestInternal = (): void => {
    questPhase = 'available';
    questTimeRemaining = QUEST_DURATION_SEC;
    questPhaseTimer = 0;
    questProgress = 0;
    objectiveFlashTimer = 0;
    rescueGapAirTracking = false;
    rescueGapAirTime = 0;
    confettiActive = false;
    confettiMesh.visible = false;
    if (suggestNext) {
      suggestNext = false;
      suggestNextChallenge();
    }
    beaconMat.map = beaconTexAvailable;
    beaconMat.needsUpdate = true;
    beaconSprite.visible = true;
  };

  const openBriefing = (): void => {
    const def = getCurrentChallenge();
    questPhase = 'briefing';
    questTimeRemaining = QUEST_DURATION_SEC;
    questPhaseTimer = 0;
    questProgress = 0;
    objectiveFlashTimer = 0;
    rescueGapAirTracking = false;
    rescueGapAirTime = 0;
    beaconMat.map = beaconTexAvailable;
    beaconMat.needsUpdate = true;
    beaconSprite.visible = true;
    triggerShutterOverlay('briefing');
    onQuestBriefingOpen?.(def.id, def.title, def.briefingQuote);
  };

  const startActiveChallenge = (): void => {
    const def = getCurrentChallenge();
    questPhase = 'active';
    questClockRunning = false;
    questTimeRemaining = QUEST_DURATION_SEC;
    questPhaseTimer = 0;
    questProgress = 0;
    objectiveFlashTimer = 0;
    rescueGapAirTracking = false;
    rescueGapAirTime = 0;
    beaconMat.map = beaconTexActive;
    beaconMat.needsUpdate = true;
    beaconSprite.visible = true;
    onQuestStarted?.(def.id, def.title);
  };

  const completeActiveChallenge = (): void => {
    if (questPhase !== 'active') return;
    const def = getCurrentChallenge();
    questProgress = def.target;
    objectiveFlashTimer = 0.85;
    suggestNext = true;
    coversDone.add(def.id);
    saveCoversDone(coversDone);
    questPhase = 'completed';
    questPhaseTimer = COMPLETE_HOLD_SEC;
    beaconMat.map = beaconTexComplete;
    beaconMat.needsUpdate = true;
    beaconSprite.visible = true;
    spawnConfettiBurst();
    triggerShutterOverlay(
      'quest_complete',
      `+${QUEST_REWARD_PTS.toLocaleString('en-US')} PTS • ${def.title}`,
    );
    onQuestCompleted?.(def.id, QUEST_REWARD_PTS, QUEST_FLOW_BOOST);
  };

  const acceptBriefing = (): boolean => {
    if (!enabled || disposed || questPhase !== 'briefing') return false;
    startActiveChallenge();
    return true;
  };

  const dismissBriefing = (): void => {
    if (questPhase === 'briefing') {
      mustLeaveRing = true;
      resetQuestInternal();
      syncBuiltInUI();
    }
  };

  const pickChallenge = (index: number): void => {
    if (!enabled || disposed || questPhase !== 'briefing' || index === challengeIdx) return;
    if (!COVER_SHOT_CHALLENGES[index]) return;
    challengeIdx = index;
    onQuestPicked?.(getCurrentChallenge().id);
    syncBuiltInUI();
  };

  const handleBriefingKey = (code: string): boolean => {
    if (!enabled || disposed || questPhase !== 'briefing') return false;
    const n = COVER_SHOT_CHALLENGES.length;
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code);
    if (digit && Number(digit[1]) <= n) pickChallenge(Number(digit[1]) - 1);
    else if (code === 'ArrowRight' || code === 'KeyD') pickChallenge((challengeIdx + 1) % n);
    else if (code === 'ArrowLeft' || code === 'KeyA') pickChallenge((challengeIdx + n - 1) % n);
    else return false;
    return true;
  };

  if (mountBuiltInUI) {
    ui = mountFarolBuiltInUI(acceptBriefing, dismissBriefing, pickChallenge);
  }

  // Keyboard Space/Enter acceptance while Comic Speech Bubble is open
  const onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!enabled || disposed || questPhase !== 'briefing') return;
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      acceptBriefing();
    } else if (e.code === 'Escape') {
      e.preventDefault();
      dismissBriefing();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeyDown);
  }

  // --- Helper Geometry Checks ---
  const roadCoord = { s: 0, d: 0 };
  const isInsideFortPool = (pos: THREE.Vector3): boolean => {
    const nx = (pos.x - fortPoolZone.centerX) / Math.max(0.5, fortPoolZone.radiusX);
    const nz = (pos.z - fortPoolZone.centerZ) / Math.max(0.5, fortPoolZone.radiusZ);
    return nx * nx + nz * nz <= 1.0;
  };

  const isInsideRescueGapXZ = (pos: THREE.Vector3): boolean => {
    const { s, d } = worldToRoad(pos.x, pos.z, roadCoord);
    const nx = (d - rescueGapZone.d) / Math.max(0.5, rescueGapZone.radiusD);
    const nz = (s - rescueGapZone.s) / Math.max(0.5, rescueGapZone.radiusS);
    return nx * nx + nz * nz <= 1.0;
  };

  const isInsideCabRoofEnvelope = (pos: THREE.Vector3): boolean => {
    const { s, d } = worldToRoad(pos.x, pos.z, roadCoord);
    return Math.abs(d - cabRoofZone.d) <= cabRoofZone.halfWidth && s >= cabRoofZone.sMin && s <= cabRoofZone.sMax;
  };

  // --- Swell Phase Transition Helper ---
  const setSwellPhase = (nextPhase: FarolSwellPhase): void => {
    const prevIntensity = swellIntensity;
    swellPhase = nextPhase;
    swellPhaseElapsed = 0;
    if (nextPhase === 'calm') {
      swellFadeFromIntensity = prevIntensity;
      swellFadeElapsed = 0;
    }
    const duration =
      nextPhase === 'calm'
        ? calmDurationSec
        : nextPhase === 'incoming'
          ? incomingDurationSec
          : rushDurationSec;
    swellStateSnapshot.phase = nextPhase;
    swellStateSnapshot.intensity = swellIntensity;
    swellStateSnapshot.scoreMultiplier = nextPhase === 'rush' ? 2 : 1;
    swellStateSnapshot.phaseDurationSec = duration;
    swellStateSnapshot.phaseRemainingSec = duration;
    swellStateSnapshot.justChangedPhase = true;
    onSwellStateChange?.({ ...swellStateSnapshot });
  };

  // --- Sync Built-In DOM UI (throttled via signature keys, zero idle DOM thrash) ---
  const syncBuiltInUI = (): void => {
    if (!ui) return;

    if (!enabled) {
      document.body.classList.remove('farol-briefing-open');
      if (ui.rootEl.style.display !== 'none') {
        ui.rootEl.style.display = 'none';
      }
      return;
    }
    if (ui.rootEl.style.display !== '') {
      ui.rootEl.style.display = '';
    }

    const def = getCurrentChallenge();

    // 1. Comic Speech Bubble
    const isBriefingOpen = questPhase === 'briefing';
    const briefKey = isBriefingOpen ? `open|${def.id}|${getLang()}` : 'closed';
    if (briefKey !== ui.lastBriefingKey) {
      ui.lastBriefingKey = briefKey;
      ui.briefingEl.classList.toggle('visible', isBriefingOpen);
      document.body.classList.toggle('farol-briefing-open', isBriefingOpen);
      if (isBriefingOpen) {
        ui.briefingSpeakerEl.textContent = t('coverPick.title');
        ui.briefingBadgeEl.textContent = t('coverPick.covers', {
          done: coversDone.size,
          total: COVER_SHOT_CHALLENGES.length,
        });
        ui.briefingPickEls.forEach((btn, i) => {
          const c = COVER_SHOT_CHALLENGES[i];
          const done = coversDone.has(c.id);
          btn.textContent = t(c.pickName);
          btn.setAttribute('aria-checked', String(c === def));
          btn.setAttribute('aria-label', done ? `${t(c.pickName)}, ${t('coverPick.done')}` : t(c.pickName));
          btn.classList.toggle('done', done);
        });
        ui.briefingTextEl.textContent = t(def.pickTask, { sec: QUEST_DURATION_SEC, pts: formatNum(QUEST_REWARD_PTS) });
        ui.briefingCloseBtn.textContent = t('coverPick.close');
        ui.briefingAcceptBtn.textContent = t('coverPick.start');
      }
    }

    // 2. Active Quest Card
    const showCard =
      questPhase === 'active' || questPhase === 'completed' || questPhase === 'failed';
    const tenths = Math.max(0, Math.ceil(questTimeRemaining * 10) / 10);
    const timeStr =
      questPhase === 'completed'
        ? 'DONE'
        : questPhase === 'failed'
          ? '0.0s'
          : `${tenths.toFixed(1)}s`;
    const cardKey = showCard
      ? `${questPhase}|${def.id}|${questProgress}/${def.target}|${timeStr}`
      : 'hidden';
    if (cardKey !== ui.lastCardKey) {
      ui.lastCardKey = cardKey;
      ui.questCardEl.classList.toggle('visible', showCard);
      ui.questCardEl.classList.toggle('completed', questPhase === 'completed');
      ui.questCardEl.classList.toggle('failed', questPhase === 'failed');
      if (showCard) {
        ui.questTimerEl.textContent = timeStr;
        ui.questTimerEl.classList.toggle(
          'urgent',
          questPhase === 'active' && questTimeRemaining <= 8.0,
        );
        ui.questTimerEl.classList.toggle('done', questPhase === 'completed');
        if (questPhase === 'completed') {
          ui.questSubtitleEl.textContent = `✓ COVER SHOT NAILED! +${QUEST_REWARD_PTS.toLocaleString('en-US')} PTS`;
        } else if (questPhase === 'failed') {
          ui.questSubtitleEl.textContent = 'LIGHT LOST — ROLL BY AGAIN';
        } else {
          ui.questSubtitleEl.textContent = `${def.title} • +${QUEST_REWARD_PTS.toLocaleString('en-US')} PTS`;
        }
        const done = questProgress >= def.target;
        ui.questObjRowEl.classList.toggle('done', done);
        ui.questObjIconEl.textContent = done ? '✓' : '○';
        ui.questObjLabelEl.textContent = def.objectiveLabel;
        ui.questObjProgEl.textContent = `${Math.min(def.target, questProgress)}/${def.target}`;
      }
    }

    // 3. Monster Swell Rush Banner / Pill
    const showSwell = swellPhase === 'incoming' || swellPhase === 'rush';
    const secRem = Math.max(1, Math.ceil(swellStateSnapshot.phaseRemainingSec));
    const swellKey = showSwell ? `${swellPhase}|${secRem}` : 'calm';
    if (swellKey !== ui.lastSwellKey) {
      ui.lastSwellKey = swellKey;
      ui.swellPillEl.classList.toggle('visible', showSwell);
      ui.swellPillEl.classList.toggle('incoming', swellPhase === 'incoming');
      ui.swellPillEl.classList.toggle('rush', swellPhase === 'rush');
      if (swellPhase === 'incoming') {
        ui.swellTitleEl.textContent = '🌊 MONSTER SWELL INCOMING...';
        ui.swellSubEl.textContent = `${secRem}s`;
      } else if (swellPhase === 'rush') {
        ui.swellTitleEl.textContent = '🌊 SWELL RUSH! 2× SCORE';
        ui.swellSubEl.textContent = `${secRem}s`;
      }
    }
  };

  // --- Per-Frame Update ---
  const update = (
    elapsed: number,
    rawDt: number,
    skaterPos?: THREE.Vector3,
    skaterSpeedKmh = 0,
    opts?: FarolUpdateExtraOptions,
  ): void => {
    if (disposed) return;

    if (!enabled) {
      group.visible = false;
      spraySystem.group.visible = false;
      syncBuiltInUI();
      return;
    }

    group.visible = true;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    animTime = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : animTime + dt;

    const isGameplayActive = opts?.isGameplayActive ?? true;
    const isBailing = opts?.isBailing ?? false;

    if (skaterPos) {
      lastKnownSkaterPos.copy(skaterPos);
    }
    if (poolTrickDebounce > 0) {
      poolTrickDebounce = Math.max(0, poolTrickDebounce - dt);
    }
    if (objectiveFlashTimer > 0) {
      objectiveFlashTimer = Math.max(0, objectiveFlashTimer - dt);
    }

    // --- 1. Update Dynamic "MONSTER SWELL RUSH" 3-Phase Cycle ---
    swellStateSnapshot.justChangedPhase = false;
    if (isGameplayActive && questPhase !== 'briefing') {
      swellPhaseElapsed += dt;
      if (swellPhase === 'calm') {
        if (swellFadeElapsed < SWELL_FADE_OUT_SEC) {
          swellFadeElapsed = Math.min(SWELL_FADE_OUT_SEC, swellFadeElapsed + dt);
          const u = smoothstep01(1.0 - swellFadeElapsed / SWELL_FADE_OUT_SEC);
          swellIntensity = swellFadeFromIntensity * u;
        } else {
          swellIntensity = 0;
        }
        if (swellPhaseElapsed >= calmDurationSec) {
          setSwellPhase('incoming');
        }
      } else if (swellPhase === 'incoming') {
        const u = smoothstep01(swellPhaseElapsed / incomingDurationSec);
        swellIntensity = 0.56 * u;
        if (swellPhaseElapsed >= incomingDurationSec) {
          setSwellPhase('rush');
        }
      } else {
        // 'rush': dramatic 12s surge peaking at 1.0 with organic Atlantic swell pulse
        const rampIn = smoothstep01(swellPhaseElapsed / 1.0);
        const tailFade =
          swellPhaseElapsed > rushDurationSec - 1.2
            ? THREE.MathUtils.lerp(1.0, 0.78, (swellPhaseElapsed - (rushDurationSec - 1.2)) / 1.2)
            : 1.0;
        const surgePulse = 0.93 + 0.07 * Math.sin(animTime * 2.3);
        swellIntensity = THREE.MathUtils.lerp(0.56, 1.0, rampIn) * surgePulse * tailFade;
        if (swellPhaseElapsed >= rushDurationSec) {
          setSwellPhase('calm');
        }
      }
    }

    const currentPhaseDur =
      swellPhase === 'calm'
        ? calmDurationSec
        : swellPhase === 'incoming'
          ? incomingDurationSec
          : rushDurationSec;
    swellStateSnapshot.phase = swellPhase;
    swellStateSnapshot.intensity = swellIntensity;
    swellStateSnapshot.scoreMultiplier = swellPhase === 'rush' ? 2 : 1;
    swellStateSnapshot.phaseDurationSec = currentPhaseDur;
    swellStateSnapshot.phaseRemainingSec = Math.max(0, currentPhaseDur - swellPhaseElapsed);

    // --- 2. Update Volumetric Atlantic Sea-Spray Plumes ---
    if (swellIntensity <= 0.005) {
      spraySystem.group.visible = false;
    } else {
      spraySystem.group.visible = true;
      const windMult = 0.72 + swellIntensity * 0.58;
      for (let i = 0; i < spraySystem.particles.length; i++) {
        const p = spraySystem.particles[i];
        p.age += dt * windMult;
        if (p.age >= p.maxAge) {
          spraySystem.respawnParticle(p, 0);
        }
        const lifeT = THREE.MathUtils.clamp(p.age / p.maxAge, 0, 1);

        // Parabolic cresting plume lift + diagonal coastal wind sweep
        const gravY = p.layer === 'cliff' ? -1.45 * lifeT : -0.18 * lifeT;
        const gustX = Math.sin(animTime * 1.4 + p.phase) * 0.95;
        const gustZ = Math.cos(animTime * 1.1 + p.phase * 1.3) * 0.65;
        p.sprite.position.x += (p.vx + gustX) * windMult * dt;
        p.sprite.position.y += (p.vy + gravY * 3.0) * dt;
        p.sprite.position.z += (p.vz + gustZ) * dt;

        // Smooth scale expansion & gentle billowing rotation
        const scale = THREE.MathUtils.lerp(p.startScale, p.endScale, smoothstep01(lifeT));
        p.sprite.scale.set(scale, scale, 1.0);
        p.mat.rotation += p.rotSpeed * dt;

        // Soft fade-in + fade-out scaled by swellIntensity — zero pop!
        const envIn = smoothstep01(lifeT / 0.22);
        const envOut = smoothstep01((1.0 - lifeT) / 0.34);
        p.mat.opacity = p.baseOpacity * envIn * envOut * smoothstep01(swellIntensity * 1.25);
      }
    }

    // --- 3. Update Photographer "COVER SHOT" Quest State Machine ---
    if (isGameplayActive && skaterPos) {
      const distToRing = Math.hypot(skaterPos.x - questAnchor.x, skaterPos.z - questAnchor.z);

      if (questPhase === 'available') {
        if (distToRing > RING_BRIEFING_EXIT_RADIUS) mustLeaveRing = false;
        if (!isBailing && !mustLeaveRing && distToRing <= RING_INNER_TRIGGER_RADIUS) {
          openBriefing();
        }
      } else if (questPhase === 'briefing') {
        // Leave circle -> close speech bubble cleanly; stay inside -> countdown remains paused at 30.0s!
        if (distToRing > RING_BRIEFING_EXIT_RADIUS) {
          resetQuestInternal();
        } else {
          questTimeRemaining = QUEST_DURATION_SEC;
        }
      } else if (questPhase === 'active') {
        if (skaterSpeedKmh > 1.5) questClockRunning = true;
        if (questClockRunning) questTimeRemaining = Math.max(0, questTimeRemaining - dt);
        const def = getCurrentChallenge();

        // Spatial challenge detection for CAB_ROOF_JUMP & RESCUE_GAP
        if (!isBailing) {
          if (def.id === 'CAB_ROOF_JUMP') {
            if (skaterSpeedKmh >= cabRoofZone.minSpeedKmh && isInsideCabRoofEnvelope(skaterPos)) {
              const { s, d } = worldToRoad(skaterPos.x, skaterPos.z, roadCoord);
              const aboveRoad = skaterPos.y - roadGradeY(s) - roadBankY(s, d);
              if (aboveRoad >= cabRoofZone.minHeightAboveRoad || opts?.isAirborne) {
                completeActiveChallenge();
              }
            }
          } else if (def.id === 'RESCUE_GAP') {
            const groundY = sampleGroundY(skaterPos.x, skaterPos.z);
            const agl = Number.isFinite(groundY) ? skaterPos.y - groundY : 0;
            const minAirH = rescueGapZone.minAirHeight ?? 0.42;
            const minAirT = rescueGapZone.minAirTimeSec ?? 0.20;
            const airborneNow = Boolean(opts?.isAirborne) || agl >= minAirH;

            if (airborneNow && isInsideRescueGapXZ(skaterPos)) {
              rescueGapAirTracking = true;
              rescueGapAirTime = Math.max(rescueGapAirTime + dt, opts?.airTimeSec ?? 0);
            } else if (rescueGapAirTracking) {
              if (airborneNow) {
                rescueGapAirTime = Math.max(rescueGapAirTime + dt, opts?.airTimeSec ?? 0);
              } else {
                // Landed cleanly after launching over the Rescue Jet-Ski Gap!
                if (rescueGapAirTime >= minAirT) {
                  completeActiveChallenge();
                }
                rescueGapAirTracking = false;
                rescueGapAirTime = 0;
              }
            }
          }
        } else {
          rescueGapAirTracking = false;
          rescueGapAirTime = 0;
        }

        if (questPhase === 'active' && questTimeRemaining <= 0) {
          questPhase = 'failed';
          questPhaseTimer = FAILED_HOLD_SEC;
          beaconSprite.visible = false;
          onQuestFailed?.(def.id);
        }
      } else if (questPhase === 'completed' || questPhase === 'failed') {
        questPhaseTimer -= dt;
        if (questPhaseTimer <= 0) {
          questPhase = 'cooldown';
          questPhaseTimer = QUEST_COOLDOWN_SEC;
          beaconSprite.visible = false;
        }
      } else if (questPhase === 'cooldown') {
        questPhaseTimer -= dt;
        if (questPhaseTimer <= 0) {
          resetQuestInternal();
        }
      }
    }

    // --- 4. Animate Golden Ring, Floating Photographer Beacon, 3D Strobe & Confetti ---
    const pulse = 0.5 + 0.5 * Math.sin(animTime * 3.8);

    if (beaconSprite.visible) {
      beaconSprite.position.y = beaconBaseY + Math.sin(animTime * 2.6) * 0.14;
      const bScale = questPhase === 'available' ? 1.22 + pulse * 0.16 : 1.10 + pulse * 0.08;
      beaconSprite.scale.set(bScale, bScale, 1.0);
    }

    if (questPhase === 'available' || questPhase === 'briefing') {
      ringGroup.visible = true;
      const ringScale = 0.96 + pulse * 0.08;
      ringGroup.scale.set(ringScale, 1, ringScale);
      outerRingMat.opacity = 0.48 + pulse * 0.34;
      innerRingMat.opacity = 0.34 + pulse * 0.24;
      fillRingMat.opacity = 0.08 + pulse * 0.07;
    } else if (questPhase === 'active' || questPhase === 'completed') {
      ringGroup.visible = true;
      ringGroup.scale.set(1, 1, 1);
      outerRingMat.opacity = 0.18;
      innerRingMat.opacity = 0.12;
      fillRingMat.opacity = 0.03;
    } else {
      ringGroup.visible = false;
    }

    if (flash3DTimer > 0) {
      flash3DTimer = Math.max(0, flash3DTimer - dt);
      const norm = flash3DTimer / 0.42;
      const burst = Math.min(1, norm * norm * 1.4);
      flash3DSprite.visible = burst > 0.02;
      flash3DMat.opacity = burst;
      const s = 1.6 + (1.0 - norm) * 2.1;
      flash3DSprite.scale.set(s, s, 1.0);
      flash3DLight.intensity = burst * 7.5;
    } else if (flash3DSprite.visible) {
      flash3DSprite.visible = false;
      flash3DMat.opacity = 0;
      flash3DLight.intensity = 0;
    }

    if (confettiActive) {
      let anyAlive = false;
      for (let i = 0; i < CONFETTI_COUNT; i++) {
        confettiLife[i] -= dt;
        if (confettiLife[i] <= 0) {
          tmpScale.set(0, 0, 0);
          tmpMatrix.compose(tmpVec.set(0, -100, 0), tmpQuat, tmpScale);
          confettiMesh.setMatrixAt(i, tmpMatrix);
          continue;
        }
        anyAlive = true;
        const i3 = i * 3;
        confettiVel[i3] *= Math.max(0, 1 - dt * 1.15);
        confettiVel[i3 + 2] *= Math.max(0, 1 - dt * 1.15);
        confettiVel[i3 + 1] -= 4.8 * dt;

        confettiPos[i3] += confettiVel[i3] * dt;
        confettiPos[i3 + 1] += confettiVel[i3 + 1] * dt;
        confettiPos[i3 + 2] += confettiVel[i3 + 2] * dt;

        confettiRot[i3] += confettiRotSpeed[i3] * dt;
        confettiRot[i3 + 1] += confettiRotSpeed[i3 + 1] * dt;
        confettiRot[i3 + 2] += confettiRotSpeed[i3 + 2] * dt;

        tmpVec.set(confettiPos[i3], confettiPos[i3 + 1], confettiPos[i3 + 2]);
        tmpEuler.set(confettiRot[i3], confettiRot[i3 + 1], confettiRot[i3 + 2]);
        tmpQuat.setFromEuler(tmpEuler);
        const fadeScale = Math.min(1, confettiLife[i] * 1.4);
        tmpScale.set(fadeScale, fadeScale, fadeScale);
        tmpMatrix.compose(tmpVec, tmpQuat, tmpScale);
        confettiMesh.setMatrixAt(i, tmpMatrix);
      }
      confettiMesh.instanceMatrix.needsUpdate = true;
      if (!anyAlive) {
        confettiActive = false;
        confettiMesh.visible = false;
      }
    }

    syncBuiltInUI();
  };

  // --- Gameplay Notification Hooks ---
  const notifyManeuver = (ev: ManeuverEvent, skaterPos?: THREE.Vector3): void => {
    if (!enabled || disposed || questPhase !== 'active') return;
    const def = getCurrentChallenge();
    const pos = skaterPos ?? lastKnownSkaterPos;
    if (def.id === 'FORT_POOL_TRICKS' && poolTrickDebounce <= 0 && isInsideFortPool(pos)) {
      if (ev.trick || ev.points > 0) {
        poolTrickDebounce = 0.28;
        questProgress = Math.min(def.target, questProgress + 1);
        objectiveFlashTimer = 0.75;
        if (questProgress >= def.target) {
          completeActiveChallenge();
        }
      }
    }
  };

  const notifyAirLanding = (
    airTimeSec: number,
    skaterPos?: THREE.Vector3,
    speedKmh?: number,
  ): void => {
    if (!enabled || disposed || questPhase !== 'active') return;
    const def = getCurrentChallenge();
    const pos = skaterPos ?? lastKnownSkaterPos;

    if (def.id === 'FORT_POOL_TRICKS' && airTimeSec >= 0.25 && poolTrickDebounce <= 0 && isInsideFortPool(pos)) {
      poolTrickDebounce = 0.30;
      questProgress = Math.min(def.target, questProgress + 1);
      objectiveFlashTimer = 0.75;
      if (questProgress >= def.target) {
        completeActiveChallenge();
      }
    } else if (def.id === 'RESCUE_GAP' && airTimeSec >= (rescueGapZone.minAirTimeSec ?? 0.20)) {
      if (rescueGapAirTracking || isInsideRescueGapXZ(pos)) {
        rescueGapAirTracking = false;
        rescueGapAirTime = 0;
        completeActiveChallenge();
      }
    } else if (
      def.id === 'CAB_ROOF_JUMP' &&
      (speedKmh === undefined || speedKmh >= cabRoofZone.minSpeedKmh) &&
      isInsideCabRoofEnvelope(pos)
    ) {
      completeActiveChallenge();
    }
  };

  const notifyCabRoofJump = (speedKmh?: number): void => {
    if (!enabled || disposed || questPhase !== 'active') return;
    if (getCurrentChallenge().id !== 'CAB_ROOF_JUMP') return;
    if (speedKmh !== undefined && speedKmh < cabRoofZone.minSpeedKmh) return;
    completeActiveChallenge();
  };

  const notifyFortPoolTrick = (): void => {
    if (!enabled || disposed || questPhase !== 'active') return;
    const def = getCurrentChallenge();
    if (def.id !== 'FORT_POOL_TRICKS' || poolTrickDebounce > 0) return;
    poolTrickDebounce = 0.28;
    questProgress = Math.min(def.target, questProgress + 1);
    objectiveFlashTimer = 0.75;
    if (questProgress >= def.target) {
      completeActiveChallenge();
    }
  };

  const notifyRescueGapCleared = (): void => {
    if (!enabled || disposed || questPhase !== 'active') return;
    if (getCurrentChallenge().id !== 'RESCUE_GAP') return;
    completeActiveChallenge();
  };

  // --- State Getters & Test/Control API ---
  const getQuestSnapshot = (): FarolQuestSnapshot => {
    const def = getCurrentChallenge();
    return {
      phase: questPhase,
      challengeId: def.id,
      challengeTitle: def.title,
      briefingQuote: def.briefingQuote,
      objectiveLabel: def.objectiveLabel,
      progress: questProgress,
      target: def.target,
      timeRemainingSec: questTimeRemaining,
      durationSec: QUEST_DURATION_SEC,
      rewardPts: QUEST_REWARD_PTS,
      isBriefingOpen: enabled && questPhase === 'briefing',
    };
  };

  const getHUDState = (): TacoQuestHUDState => {
    const def = getCurrentChallenge();
    const visible =
      enabled &&
      (questPhase === 'active' || questPhase === 'completed' || questPhase === 'failed');
    return {
      visible,
      isBriefingOpen: enabled && questPhase === 'briefing',
      briefingQuote: def.briefingQuote,
      phase: questPhase,
      challengeName: def.title,
      timeRemainingSec: questTimeRemaining,
      durationSec: QUEST_DURATION_SEC,
      objectives: [
        {
          id: def.id,
          label: def.objectiveLabel,
          current: questProgress,
          target: def.target,
          completed: questProgress >= def.target,
          justCompleted: objectiveFlashTimer > 0,
        },
      ],
      rewardPts: QUEST_REWARD_PTS,
      flowBoost: QUEST_FLOW_BOOST,
    };
  };

  const setEnabled = (nextEnabled: boolean): void => {
    if (disposed) return;
    enabled = nextEnabled;
    group.visible = nextEnabled;
    if (!nextEnabled) {
      spraySystem.group.visible = false;
      resetQuestInternal();
    } else {
      syncRingAndBeaconAnchors();
    }
    syncBuiltInUI();
  };

  const resetSession = (): void => {
    if (disposed) return;
    swellPhase = 'calm';
    swellPhaseElapsed = 0;
    swellIntensity = 0;
    swellFadeFromIntensity = 0;
    swellFadeElapsed = SWELL_FADE_OUT_SEC;
    swellStateSnapshot.phase = 'calm';
    swellStateSnapshot.intensity = 0;
    swellStateSnapshot.scoreMultiplier = 1;
    swellStateSnapshot.phaseDurationSec = calmDurationSec;
    swellStateSnapshot.phaseRemainingSec = calmDurationSec;
    swellStateSnapshot.justChangedPhase = false;
    spraySystem.group.visible = false;
    mustLeaveRing = false;
    resetQuestInternal();
    syncBuiltInUI();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    enabled = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onWindowKeyDown);
    }
    ui?.dispose();
    ui = null;
    scene.remove(group);
    tracker.disposeAll();
  };

  return {
    group,
    update,
    notifyManeuver,
    notifyAirLanding,
    notifyCabRoofJump,
    notifyFortPoolTrick,
    notifyRescueGap: notifyRescueGapCleared,
    notifyRescueGapCleared,
    isBriefingActive: () => enabled && !disposed && questPhase === 'briefing',
    acceptBriefing,
    dismissBriefing,
    handleBriefingKey,
    getSwellIntensity: () => (enabled && !disposed ? swellIntensity : 0),
    getScoreMultiplier: () => (enabled && !disposed && swellPhase === 'rush' ? 2 : 1),
    getSwellState: () => ({ ...swellStateSnapshot }),
    getQuestSnapshot,
    getHUDState,
    triggerSwellIncomingNow: () => {
      if (!disposed) {
        enabled = true;
        setSwellPhase('incoming');
        syncBuiltInUI();
      }
    },
    triggerSwellRushNow: () => {
      if (!disposed) {
        enabled = true;
        swellIntensity = 0.96;
        setSwellPhase('rush');
        swellPhaseElapsed = 1.0;
        swellStateSnapshot.intensity = 0.96;
        swellStateSnapshot.phaseRemainingSec = Math.max(1, rushDurationSec - 1.0);
        syncBuiltInUI();
      }
    },
    triggerShutterFlash: (caption?: string) => {
      if (!disposed) {
        triggerShutterOverlay('manual', caption);
      }
    },
    forceOpenBriefingForTest: () => {
      if (!disposed && enabled) {
        openBriefing();
        syncBuiltInUI();
      }
    },
    forceStartChallengeForTest: (challengeId?: FarolCoverChallengeId) => {
      if (!disposed && enabled) {
        if (challengeId) {
          const idx = COVER_SHOT_CHALLENGES.findIndex((c) => c.id === challengeId);
          if (idx >= 0) challengeIdx = idx;
        }
        startActiveChallenge();
        syncBuiltInUI();
      }
    },
    forceCompleteChallengeForTest: () => {
      if (!disposed && enabled) {
        if (questPhase !== 'active') {
          startActiveChallenge();
        }
        completeActiveChallenge();
        syncBuiltInUI();
      }
    },
    setEnabled,
    resetSession,
    dispose,
  };
}
