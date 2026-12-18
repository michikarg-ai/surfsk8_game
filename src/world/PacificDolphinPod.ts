import * as THREE from 'three';

interface DolphinLeapSpec {
  /** Local elapsed time offset from pod start at which this leap reaches its apex */
  apexTime: number;
  /** Peak height above OCEAN_Y (in meters, 1.1m - 1.7m) */
  peakHeight: number;
  /** Half-duration above OCEAN_Y (airborne half-span) */
  tAirHalf: number;
  /** Half-duration from SUBMERGE_ARC_BASE_Y to apex and back */
  tTotalHalf: number;
  /** World X/Z coordinates at apex */
  apexX: number;
  apexZ: number;
  /** Horizontal velocity components along coast */
  vx: number;
  vz: number;
  /** Roll bank angle peaked near apex (radians) */
  peakBankRad: number;
  /** Random phase seed for tail-flick rhythm */
  flickSeed: number;
  exitSplashFired: boolean;
  entrySplashFired: boolean;
}

interface DolphinActorState {
  active: boolean;
  scale: number;
  leaps: DolphinLeapSpec[];
  leapCount: number;
  rig: DolphinRig;
}

interface DolphinRig {
  root: THREE.Group;
  torsoGroup: THREE.Group;
  headPivot: THREE.Group;
  tailPivot: THREE.Group;
  flukePivot: THREE.Group;
  leftFlipperPivot: THREE.Group;
  rightFlipperPivot: THREE.Group;
}

interface FoamRingSlot {
  active: boolean;
  age: number;
  duration: number;
  mesh: THREE.Mesh;
  uniforms: {
    uOpacity: { value: number };
    uPhase: { value: number };
  };
}

interface LoftStation {
  z: number;
  rx: number;
  ry: number;
  cy: number;
  /** Optional lateral dark eye-patch weight (used on head) */
  eyeBand?: number;
  /** Optional belly pale shift (-1 = normal counter-shading, +1 = brighter jaw/chin) */
  bellyLift?: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * PacificDolphinPod
 *
 * Spawns breaching pods of 1-3 sculpted 3D Pacific Bottlenose Dolphins
 * (Tursiops truncatus, ~2.7m long) performing sequential coastal porpoising
 * leaps offshore exclusively in `pacifica_bowl`.
 *
 * Features:
 * - Articulated 3-segment dolphin anatomy (head+melon+rostrum, torso with
 *   falcate dorsal fin & swept pectoral flippers, flexing caudal peduncle +
 *   horizontal tail flukes) sharing geometry & wet marine PBR material
 *   (< 2,500 tris total across pod & pooled rings).
 * - Natural parabolic breach arcs (1.1m-1.7m above ocean_y = -0.46m) with
 *   tangent-aligned pitch, graceful dorsal arc flex, peak roll bank, and
 *   lively exit/re-entry fluke flicks.
 * - Pre-allocated zero-GC splash droplet plume (THREE.Points) and 8 pooled
 *   translucent ocean foam rings (RingGeometry at y = -0.36m) triggered at
 *   exact water exit and splashdown coordinates.
 * - Strictly active only when `parkId === 'pacifica_bowl'`, completely hidden
 *   and zero-cost on all Munich skateparks.
 */
export class PacificDolphinPod {
  public static readonly OCEAN_Y = -0.46;
  public static readonly SUBMERGE_HIDE_Y = PacificDolphinPod.OCEAN_Y - 1.5;
  public static readonly FOAM_RING_Y = -0.36;

  public static readonly INITIAL_DELAY_MIN_SEC = 16;
  public static readonly INITIAL_DELAY_MAX_SEC = 24;
  public static readonly REPEAT_INTERVAL_MIN_SEC = 45;
  public static readonly REPEAT_INTERVAL_MAX_SEC = 75;

  public static readonly SIGHTLINE_X_MIN = -28.0;
  public static readonly SIGHTLINE_X_MAX = 28.0;
  public static readonly SIGHTLINE_Z_MIN = 38.0;
  public static readonly SIGHTLINE_Z_MAX = 62.0;

  public static readonly MAX_POD_SIZE = 3;
  public static readonly MAX_LEAPS_PER_DOLPHIN = 3;
  public static readonly STAGGER_MIN_SEC = 0.45;
  public static readonly STAGGER_MAX_SEC = 0.85;
  public static readonly LEAP_HEIGHT_MIN_M = 1.1;
  public static readonly LEAP_HEIGHT_MAX_M = 1.7;

  private static readonly GRAVITY = 9.81;
  private static readonly SUBMERGE_OFFSET_M = 1.68; // Strictly below ocean_y - 1.5m
  private static readonly FOAM_RING_POOL_SIZE = 8;
  private static readonly FOAM_RING_DURATION_SEC = 2.2;
  private static readonly FOAM_RING_MIN_RADIUS = 0.6;
  private static readonly FOAM_RING_MAX_RADIUS = 5.5;

  private static readonly SPLASH_POOL_SIZE = 192;
  private static readonly SPLASH_DROPS_PER_EVENT = 28;

  private readonly rootGroup = new THREE.Group();
  private readonly podGroup = new THREE.Group();
  private readonly vfxGroup = new THREE.Group();

  private readonly actors: DolphinActorState[] = [];
  private readonly foamRings: FoamRingSlot[] = [];

  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];

  // Pre-allocated Splash Droplet Plume (zero per-frame heap allocations)
  private readonly splashGeometry: THREE.BufferGeometry;
  private readonly splashMaterial: THREE.ShaderMaterial;
  private readonly splashPoints: THREE.Points;
  private readonly splashPosAttr: THREE.BufferAttribute;
  private readonly splashSizeAttr: THREE.BufferAttribute;
  private readonly splashAlphaAttr: THREE.BufferAttribute;

  private readonly splashPositions = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE * 3);
  private readonly splashSizes = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashAlphas = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashVelX = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashVelY = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashVelZ = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashAge = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashLifetime = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashBaseSize = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashBaseAlpha = new Float32Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private readonly splashIsMist = new Uint8Array(PacificDolphinPod.SPLASH_POOL_SIZE);
  private splashCursor = 0;
  private activeParticleCount = 0;
  private activeFoamCount = 0;

  // Reusable per-frame math temporaries (zero GC)
  private readonly tmpTangent = new THREE.Vector3();
  private readonly tmpLeftAxis = new THREE.Vector3();
  private readonly tmpUpAxis = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();

  private enabled = false;
  private disposed = false;
  private activeParkId: 'pacifica_bowl' | 'nazare_farol' = 'pacifica_bowl';
  private oceanY = PacificDolphinPod.OCEAN_Y;
  private submergeHideY = PacificDolphinPod.SUBMERGE_HIDE_Y;
  private foamRingY = PacificDolphinPod.FOAM_RING_Y;
  private sightlineXMin = PacificDolphinPod.SIGHTLINE_X_MIN;
  private sightlineXMax = PacificDolphinPod.SIGHTLINE_X_MAX;
  private sightlineZMin = PacificDolphinPod.SIGHTLINE_Z_MIN;
  private sightlineZMax = PacificDolphinPod.SIGHTLINE_Z_MAX;
  private leapHeightMin = PacificDolphinPod.LEAP_HEIGHT_MIN_M;
  private leapHeightMax = PacificDolphinPod.LEAP_HEIGHT_MAX_M;
  private scaleMultiplier = 1.0;
  private foamRingMaxRadius = PacificDolphinPod.FOAM_RING_MAX_RADIUS;
  private initialDelayMin = PacificDolphinPod.INITIAL_DELAY_MIN_SEC;
  private initialDelayMax = PacificDolphinPod.INITIAL_DELAY_MAX_SEC;
  private repeatIntervalMin = PacificDolphinPod.REPEAT_INTERVAL_MIN_SEC;
  private repeatIntervalMax = PacificDolphinPod.REPEAT_INTERVAL_MAX_SEC;
  private minPodSize = 1;
  private podActive = false;
  private isFirstBreach = true;
  private waitTimer = 0;
  private nextDelaySec = 19;
  private podElapsed = 0;
  private podTotalDuration = 0;
  private travelDirection: 1 | -1 = 1;

  constructor(private scene: THREE.Scene) {
    this.rootGroup.name = 'PacificDolphinPodRoot';
    this.rootGroup.visible = false;
    this.podGroup.name = 'PacificDolphinPodActors';
    this.vfxGroup.name = 'PacificDolphinPodVFX';
    this.rootGroup.add(this.podGroup, this.vfxGroup);
    this.scene.add(this.rootGroup);

    this.buildDolphinPod();
    this.buildFoamRingPool();

    const splashSetup = this.buildSplashParticleSystem();
    this.splashGeometry = splashSetup.geometry;
    this.splashMaterial = splashSetup.material;
    this.splashPoints = splashSetup.points;
    this.splashPosAttr = splashSetup.posAttr;
    this.splashSizeAttr = splashSetup.sizeAttr;
    this.splashAlphaAttr = splashSetup.alphaAttr;
    this.vfxGroup.add(this.splashPoints);

    this.nextDelaySec = this.randomRange(
      PacificDolphinPod.INITIAL_DELAY_MIN_SEC,
      PacificDolphinPod.INITIAL_DELAY_MAX_SEC
    );
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled === this.enabled) return;

    this.enabled = enabled;
    this.resetToInitialState();
  }

  public setPark(parkId: string): void {
    if (this.disposed) return;
    if (parkId === 'nazare_farol') {
      this.activeParkId = 'nazare_farol';
      this.oceanY = -18.0;
      this.submergeHideY = -19.8;
      this.foamRingY = -17.75;
      // Open Atlantic ocean window right in front of the Praia do Norte big waves (clear of Fort bastion)
      this.sightlineXMin = -64.0;
      this.sightlineXMax = -42.0;
      this.sightlineZMin = 64.0;
      this.sightlineZMax = 88.0;
      this.leapHeightMin = 3.5;
      this.leapHeightMax = 5.2;
      this.scaleMultiplier = 2.15;
      this.foamRingMaxRadius = 10.5;
      this.initialDelayMin = 3.5;
      this.initialDelayMax = 6.0;
      this.repeatIntervalMin = 12.0;
      this.repeatIntervalMax = 20.0;
      this.minPodSize = 2;
      this.enabled = true;
      this.resetToInitialState();
    } else if (parkId === 'pacifica_bowl') {
      this.activeParkId = 'pacifica_bowl';
      this.oceanY = PacificDolphinPod.OCEAN_Y;
      this.submergeHideY = PacificDolphinPod.SUBMERGE_HIDE_Y;
      this.foamRingY = PacificDolphinPod.FOAM_RING_Y;
      this.sightlineXMin = PacificDolphinPod.SIGHTLINE_X_MIN;
      this.sightlineXMax = PacificDolphinPod.SIGHTLINE_X_MAX;
      this.sightlineZMin = PacificDolphinPod.SIGHTLINE_Z_MIN;
      this.sightlineZMax = PacificDolphinPod.SIGHTLINE_Z_MAX;
      this.leapHeightMin = PacificDolphinPod.LEAP_HEIGHT_MIN_M;
      this.leapHeightMax = PacificDolphinPod.LEAP_HEIGHT_MAX_M;
      this.scaleMultiplier = 1.0;
      this.foamRingMaxRadius = PacificDolphinPod.FOAM_RING_MAX_RADIUS;
      this.initialDelayMin = PacificDolphinPod.INITIAL_DELAY_MIN_SEC;
      this.initialDelayMax = PacificDolphinPod.INITIAL_DELAY_MAX_SEC;
      this.repeatIntervalMin = PacificDolphinPod.REPEAT_INTERVAL_MIN_SEC;
      this.repeatIntervalMax = PacificDolphinPod.REPEAT_INTERVAL_MAX_SEC;
      this.minPodSize = 1;
      this.enabled = true;
      this.resetToInitialState();
    } else {
      this.enabled = false;
      this.resetToInitialState();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isActive(): boolean {
    return this.podActive;
  }

  /**
   * Immediately triggers an offshore breaching pod sequence (useful for QA & testing).
   */
  public triggerBreachNow(): void {
    if (this.disposed) return;
    if (!this.enabled) {
      this.enabled = true;
    }
    this.startBreachPod();
  }

  public update(dt: number, currentParkId?: string): void {
    if (this.disposed) return;

    const parkMatches =
      currentParkId === undefined ||
      currentParkId === 'pacifica_bowl' ||
      currentParkId === 'nazare_farol';
    if (!this.enabled || !parkMatches) {
      if (
        this.podActive ||
        this.rootGroup.visible ||
        !this.isFirstBreach ||
        this.waitTimer > 0 ||
        this.activeParticleCount > 0 ||
        this.activeFoamCount > 0
      ) {
        this.resetToInitialState();
      }
      return;
    }

    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    if (clampedDt <= 0) return;

    if (this.podActive) {
      this.podElapsed += clampedDt;
      this.updatePodActors(this.podElapsed);
      if (this.podElapsed >= this.podTotalDuration) {
        this.endBreachPod();
      }
    } else {
      this.waitTimer += clampedDt;
      if (this.waitTimer >= this.nextDelaySec) {
        this.startBreachPod();
      }
    }

    if (this.activeParticleCount > 0) {
      this.updateSplashParticles(clampedDt);
    }
    if (this.activeFoamCount > 0) {
      this.updateFoamRings(clampedDt);
    }

    this.rootGroup.visible =
      this.podActive || this.activeParticleCount > 0 || this.activeFoamCount > 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetToInitialState();
    this.scene.remove(this.rootGroup);

    for (const geo of this.trackedGeometries) {
      geo.dispose();
    }
    this.trackedGeometries.length = 0;

    for (const mat of this.trackedMaterials) {
      mat.dispose();
    }
    this.trackedMaterials.length = 0;

    this.actors.length = 0;
    this.foamRings.length = 0;
  }

  private startBreachPod(): void {
    this.podActive = true;
    this.podElapsed = 0;
    this.waitTimer = 0;
    this.isFirstBreach = false;
    this.rootGroup.visible = true;

    // Alternate or randomize parallel-to-shore direction (East-to-West or West-to-East)
    this.travelDirection = Math.random() < 0.5 ? 1 : -1;
    const podCount =
      this.minPodSize +
      Math.floor(Math.random() * (PacificDolphinPod.MAX_POD_SIZE - this.minPodSize + 1));
    const leapCount = Math.random() < 0.45 ? 2 : 3;

    const baseSpeedRaw = this.randomRange(5.4, 6.5) * (this.activeParkId === 'nazare_farol' ? 1.2 : 1.0);
    const coastAngle = this.randomRange(-0.09, 0.09);

    // Pre-pick leap heights and gaps for the pod template so entire span stays within sightline
    const gapDurations = [this.randomRange(0.28, 0.5), this.randomRange(0.28, 0.5)];
    let templateSpanTime = 0;
    const templateHeights: number[] = [];

    for (let k = 0; k < leapCount; k++) {
      const h = this.randomRange(this.leapHeightMin, this.leapHeightMax);
      const tTot = Math.sqrt(
        (2 * (h + PacificDolphinPod.SUBMERGE_OFFSET_M)) / PacificDolphinPod.GRAVITY
      );
      templateHeights.push(h);
      templateSpanTime += tTot * 2 + (k < leapCount - 1 ? gapDurations[k] : 0);
    }

    const marginX = 2.4; // Room for staggered pod spread
    const minBoundX = this.sightlineXMin + marginX;
    const maxBoundX = this.sightlineXMax - marginX;
    const midX = 0.5 * (minBoundX + maxBoundX);
    const maxSpanX = maxBoundX - minBoundX;
    const maxSafeVx = maxSpanX / Math.max(1.0, templateSpanTime * Math.cos(coastAngle));
    const baseSpeed = Math.min(baseSpeedRaw, maxSafeVx * 0.96);

    const baseVx = this.travelDirection * baseSpeed * Math.cos(coastAngle);
    const baseVz = baseSpeed * Math.sin(coastAngle);
    const totalTravelX = Math.abs(baseVx) * templateSpanTime;
    const availableShift = Math.max(0, maxSpanX - totalTravelX);
    const xOffsetBias = this.randomRange(-availableShift * 0.5, availableShift * 0.5);

    const startCenterX =
      midX +
      (this.travelDirection > 0
        ? -totalTravelX * 0.5 + xOffsetBias
        : totalTravelX * 0.5 + xOffsetBias);
    const baseZ = this.randomRange(this.sightlineZMin + 4.5, this.sightlineZMax - 5.5);

    // Lateral pod formation offsets (strictly clamped to sightline Z)
    const lateralOffsets = [0, this.randomRange(2.4, 3.8), -this.randomRange(2.4, 3.8)];
    const xFormationOffsets = [0, -this.travelDirection * this.randomRange(0.6, 1.6), this.travelDirection * this.randomRange(0.5, 1.5)];
    const podScales = [
      this.randomRange(0.98, 1.04) * this.scaleMultiplier,
      this.randomRange(0.92, 0.99) * this.scaleMultiplier,
      this.randomRange(0.86, 0.94) * this.scaleMultiplier,
    ];

    let staggerAccum = 0;
    let maxPodEndTime = 0;

    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (i >= podCount) {
        actor.active = false;
        actor.leapCount = 0;
        actor.rig.root.visible = false;
        actor.rig.root.position.y = this.submergeHideY - 0.5;
        continue;
      }

      if (i > 0) {
        staggerAccum += this.randomRange(
          PacificDolphinPod.STAGGER_MIN_SEC,
          PacificDolphinPod.STAGGER_MAX_SEC
        );
      }

      actor.active = true;
      actor.leapCount = leapCount;
      actor.scale = podScales[i];
      actor.rig.root.scale.setScalar(actor.scale);
      actor.rig.root.visible = false;
      actor.rig.root.position.y = this.submergeHideY - 0.5;

      const speedVar = i === 0 ? 1.0 : this.randomRange(0.97, 1.03);
      const vx = baseVx * speedVar;
      const vz = baseVz * speedVar;

      let cursorTime = staggerAccum;
      const actorStartX = startCenterX + xFormationOffsets[i];
      const actorStartZ = THREE.MathUtils.clamp(
        baseZ + lateralOffsets[i],
        this.sightlineZMin + 1.5,
        this.sightlineZMax - 1.5
      );

      for (let k = 0; k < leapCount; k++) {
        const leap = actor.leaps[k];
        const heightScale = i === 0 ? 1.0 : this.randomRange(0.9, 1.06);
        const h = THREE.MathUtils.clamp(
          templateHeights[k] * heightScale,
          this.leapHeightMin,
          this.leapHeightMax
        );
        const tAir = Math.sqrt((2 * h) / PacificDolphinPod.GRAVITY);
        const tTot = Math.sqrt(
          (2 * (h + PacificDolphinPod.SUBMERGE_OFFSET_M)) / PacificDolphinPod.GRAVITY
        );

        const apexTime = cursorTime + tTot;
        const elapsedSinceActorStart = apexTime - staggerAccum;

        leap.apexTime = apexTime;
        leap.peakHeight = h;
        leap.tAirHalf = tAir;
        leap.tTotalHalf = tTot;
        leap.vx = vx;
        leap.vz = vz;
        leap.apexX = THREE.MathUtils.clamp(
          actorStartX + vx * elapsedSinceActorStart,
          this.sightlineXMin + 0.5,
          this.sightlineXMax - 0.5
        );
        leap.apexZ = THREE.MathUtils.clamp(
          actorStartZ + vz * elapsedSinceActorStart,
          this.sightlineZMin + 0.5,
          this.sightlineZMax - 0.5
        );

        // Alternate subtle outward/inward roll bank so sunlit backs catch golden sunset
        const bankSign = (i + k) % 2 === 0 ? 1 : -1;
        leap.peakBankRad = bankSign * this.randomRange(0.18, 0.34);
        leap.flickSeed = i * 2.1 + k * 1.4 + Math.random() * 1.2;
        leap.exitSplashFired = false;
        leap.entrySplashFired = false;

        cursorTime += tTot * 2 + (k < leapCount - 1 ? gapDurations[k] : 0);
      }

      maxPodEndTime = Math.max(maxPodEndTime, cursorTime + 0.05);
    }

    this.podTotalDuration = maxPodEndTime;
    this.updatePodActors(0);
  }

  private endBreachPod(): void {
    this.podActive = false;
    this.podElapsed = 0;
    this.waitTimer = 0;
    for (let i = 0; i < this.actors.length; i++) {
      this.actors[i].active = false;
      this.actors[i].rig.root.visible = false;
      this.actors[i].rig.root.position.y = this.submergeHideY - 0.5;
    }
    this.nextDelaySec = this.randomRange(this.repeatIntervalMin, this.repeatIntervalMax);
  }

  private resetToInitialState(): void {
    this.podActive = false;
    this.podElapsed = 0;
    this.waitTimer = 0;
    this.isFirstBreach = true;
    this.rootGroup.visible = false;

    for (let i = 0; i < this.actors.length; i++) {
      this.actors[i].active = false;
      this.actors[i].leapCount = 0;
      this.actors[i].rig.root.visible = false;
      this.actors[i].rig.root.position.y = this.submergeHideY - 0.5;
    }

    this.activeParticleCount = 0;
    this.splashPoints.visible = false;
    for (let i = 0; i < PacificDolphinPod.SPLASH_POOL_SIZE; i++) {
      this.splashAlphas[i] = 0;
      this.splashAge[i] = 0;
      this.splashLifetime[i] = 0;
    }

    this.activeFoamCount = 0;
    for (let i = 0; i < this.foamRings.length; i++) {
      const slot = this.foamRings[i];
      slot.active = false;
      slot.age = 0;
      slot.mesh.visible = false;
      slot.uniforms.uOpacity.value = 0;
    }

    this.nextDelaySec = this.randomRange(this.initialDelayMin, this.initialDelayMax);
  }

  private updatePodActors(elapsed: number): void {
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.active || actor.leapCount === 0) {
        actor.rig.root.visible = false;
        continue;
      }

      let activeLeap: DolphinLeapSpec | null = null;
      for (let k = 0; k < actor.leapCount; k++) {
        const leap = actor.leaps[k];
        const u = elapsed - leap.apexTime;

        // Fire missed exit splash if elapsed jumped cleanly into/past airborne window
        if (!leap.exitSplashFired && u >= -leap.tAirHalf) {
          leap.exitSplashFired = true;
          const exitX = leap.apexX + leap.vx * -leap.tAirHalf;
          const exitZ = leap.apexZ + leap.vz * -leap.tAirHalf;
          this.spawnSplashEvent(exitX, exitZ, leap.vx, leap.vz, true);
        }

        // Fire missed splashdown if elapsed crossed re-entry
        if (!leap.entrySplashFired && u >= leap.tAirHalf) {
          leap.entrySplashFired = true;
          const entryX = leap.apexX + leap.vx * leap.tAirHalf;
          const entryZ = leap.apexZ + leap.vz * leap.tAirHalf;
          this.spawnSplashEvent(entryX, entryZ, leap.vx, leap.vz, false);
        }

        if (u >= -leap.tTotalHalf && u <= leap.tTotalHalf) {
          activeLeap = leap;
          break;
        }
      }

      if (!activeLeap) {
        actor.rig.root.visible = false;
        actor.rig.root.position.y = this.submergeHideY - 0.5;
        continue;
      }

      const u = elapsed - activeLeap.apexTime;
      const y =
        this.oceanY +
        activeLeap.peakHeight -
        0.5 * PacificDolphinPod.GRAVITY * u * u;

      if (y < this.submergeHideY) {
        actor.rig.root.visible = false;
        actor.rig.root.position.y = y;
        continue;
      }

      const x = activeLeap.apexX + activeLeap.vx * u;
      const z = activeLeap.apexZ + activeLeap.vz * u;
      const vy = -PacificDolphinPod.GRAVITY * u;

      actor.rig.root.visible = true;
      actor.rig.root.position.set(x, y, z);

      // Align dolphin +Z strictly along tangent velocity vector (pitch = atan2(vy, vHoriz))
      this.tmpTangent.set(activeLeap.vx, vy, activeLeap.vz).normalize();
      this.tmpLeftAxis.crossVectors(WORLD_UP, this.tmpTangent).normalize();
      this.tmpUpAxis.crossVectors(this.tmpTangent, this.tmpLeftAxis).normalize();
      this.tmpBasisMat.makeBasis(this.tmpLeftAxis, this.tmpUpAxis, this.tmpTangent);
      actor.rig.root.quaternion.setFromRotationMatrix(this.tmpBasisMat);

      // Graceful roll bank peaked near the apex of the breach
      const normAir = u / Math.max(0.01, activeLeap.tAirHalf);
      const apexBell = Math.exp(-2.4 * normAir * normAir);
      actor.rig.root.rotateZ(activeLeap.peakBankRad * apexBell);

      // Articulated 3-segment spinal arch + lively tail flick on water exit & re-entry
      const arcCurve = Math.max(0, 1.0 - normAir * normAir * 0.72);
      const kickEnvelope = 0.24 + 0.76 * Math.min(1.0, normAir * normAir);
      const flickPhase = u * 13.2 + activeLeap.flickSeed;
      const tailKick = Math.sin(flickPhase) * 0.26 * kickEnvelope;
      const flukeWhip = Math.sin(flickPhase - 0.78) * 0.24 * kickEnvelope;

      // Positive rotX pitches +Z head slightly down along parabola; negative rotX curves -Z tail down
      actor.rig.headPivot.rotation.x = arcCurve * 0.11 + Math.sin(flickPhase * 0.5) * 0.03 * kickEnvelope;
      actor.rig.tailPivot.rotation.x = -arcCurve * 0.14 + tailKick;
      actor.rig.flukePivot.rotation.x = -arcCurve * 0.06 + flukeWhip;

      // Subtle aerodynamic flipper trim during leap
      const flipperTrim = 0.07 * (1.0 - apexBell);
      actor.rig.leftFlipperPivot.rotation.z = flipperTrim;
      actor.rig.rightFlipperPivot.rotation.z = -flipperTrim;
    }
  }

  private spawnSplashEvent(
    x: number,
    z: number,
    dolphinVx: number,
    dolphinVz: number,
    isExit: boolean
  ): void {
    const clampedX = THREE.MathUtils.clamp(x, this.sightlineXMin, this.sightlineXMax);
    const clampedZ = THREE.MathUtils.clamp(z, this.sightlineZMin, this.sightlineZMax);

    // 1. Expanding horizontal Ocean Foam Ring
    this.acquireFoamRing(clampedX, clampedZ, isExit);

    // 2. White Sea-Spray Splash Plume (scaled up on Nazaré for clear cliffside visibility)
    const count = PacificDolphinPod.SPLASH_DROPS_PER_EVENT;
    const sprayScale = this.scaleMultiplier;
    const minPeakH = (isExit ? 1.05 : 1.25) * sprayScale;
    const maxPeakH = (isExit ? 1.45 : 1.8) * sprayScale;

    for (let n = 0; n < count; n++) {
      const idx = this.splashCursor;
      this.splashCursor = (this.splashCursor + 1) % PacificDolphinPod.SPLASH_POOL_SIZE;

      const i3 = idx * 3;
      const angle = (n / count) * Math.PI * 2 + this.randomRange(-0.22, 0.22);
      const radialRadius = this.randomRange(0.1, 0.45) * sprayScale;
      const isMist = n % 3 === 0 ? 1 : 0;

      const spawnLift = this.randomRange(0.0, 0.08);
      this.splashPositions[i3] = clampedX + Math.cos(angle) * radialRadius;
      this.splashPositions[i3 + 1] = this.oceanY + spawnLift;
      this.splashPositions[i3 + 2] = clampedZ + Math.sin(angle) * radialRadius;

      const peakH = this.randomRange(minPeakH, maxPeakH);
      const particleGravity = isMist
        ? PacificDolphinPod.GRAVITY * 0.72
        : PacificDolphinPod.GRAVITY;
      const vy = Math.sqrt(2 * particleGravity * Math.max(0.2, peakH - spawnLift));
      const outSpeed = isExit ? this.randomRange(1.0, 2.35) : this.randomRange(1.45, 3.05);
      const fwdCarry = isExit ? 0.22 : 0.14;

      this.splashVelX[idx] = Math.cos(angle) * outSpeed + dolphinVx * fwdCarry;
      this.splashVelY[idx] = vy;
      this.splashVelZ[idx] = Math.sin(angle) * outSpeed + dolphinVz * fwdCarry;

      this.splashAge[idx] = 0;
      this.splashIsMist[idx] = isMist;
      this.splashLifetime[idx] = isMist ? this.randomRange(0.78, 1.15) : this.randomRange(0.68, 1.05);
      this.splashBaseSize[idx] = isMist ? this.randomRange(1.15, 1.85) : this.randomRange(0.46, 0.84);
      this.splashBaseAlpha[idx] = isMist ? this.randomRange(0.42, 0.62) : this.randomRange(0.78, 0.96);

      this.splashSizes[idx] = this.splashBaseSize[idx];
      this.splashAlphas[idx] = this.splashBaseAlpha[idx];
    }

    this.activeParticleCount = PacificDolphinPod.SPLASH_POOL_SIZE;
    this.splashPoints.visible = true;
    this.splashPosAttr.needsUpdate = true;
    this.splashSizeAttr.needsUpdate = true;
    this.splashAlphaAttr.needsUpdate = true;
  }

  private updateSplashParticles(dt: number): void {
    let aliveCount = 0;

    for (let i = 0; i < PacificDolphinPod.SPLASH_POOL_SIZE; i++) {
      const life = this.splashLifetime[i];
      if (life <= 0) continue;

      const age = this.splashAge[i] + dt;
      if (age >= life) {
        this.splashLifetime[i] = 0;
        this.splashAlphas[i] = 0;
        continue;
      }

      this.splashAge[i] = age;
      const t = age / life;
      const i3 = i * 3;
      const isMist = this.splashIsMist[i] === 1;

      const gravity = isMist ? PacificDolphinPod.GRAVITY * 0.72 : PacificDolphinPod.GRAVITY;
      const drag = Math.max(0, 1.0 - (isMist ? 1.45 : 0.45) * dt);

      this.splashVelX[i] *= drag;
      this.splashVelZ[i] *= drag;
      this.splashVelY[i] -= gravity * dt;

      this.splashPositions[i3] += this.splashVelX[i] * dt;
      this.splashPositions[i3 + 1] += this.splashVelY[i] * dt;
      this.splashPositions[i3 + 2] += this.splashVelZ[i] * dt;

      // Cull droplets once they fall cleanly back below the ocean surface
      if (this.splashPositions[i3 + 1] < this.oceanY - 0.15 && this.splashVelY[i] < 0) {
        this.splashLifetime[i] = 0;
        this.splashAlphas[i] = 0;
        continue;
      }

      const fadeIn = smoothstep(0.0, 0.08, t);
      const fadeOut = 1.0 - smoothstep(0.48, 1.0, t);
      this.splashAlphas[i] = this.splashBaseAlpha[i] * fadeIn * fadeOut;
      this.splashSizes[i] = this.splashBaseSize[i] * (isMist ? 1.0 + t * 0.9 : 1.0 - t * 0.2);

      aliveCount++;
    }

    this.activeParticleCount = aliveCount;
    if (aliveCount > 0) {
      this.splashPoints.visible = true;
      this.splashPosAttr.needsUpdate = true;
      this.splashSizeAttr.needsUpdate = true;
      this.splashAlphaAttr.needsUpdate = true;
    } else {
      this.splashPoints.visible = false;
    }
  }

  private acquireFoamRing(x: number, z: number, isExit: boolean): void {
    let chosen: FoamRingSlot | null = null;
    let oldestSlot = this.foamRings[0];

    for (let i = 0; i < this.foamRings.length; i++) {
      const slot = this.foamRings[i];
      if (!slot.active) {
        chosen = slot;
        break;
      }
      if (slot.age > oldestSlot.age) {
        oldestSlot = slot;
      }
    }

    if (!chosen) {
      chosen = oldestSlot;
    }

    const wasActive = chosen.active;
    chosen.active = true;
    chosen.age = 0;
    chosen.duration = PacificDolphinPod.FOAM_RING_DURATION_SEC;
    chosen.mesh.position.set(x, this.foamRingY, z);
    chosen.mesh.rotation.y = Math.random() * Math.PI * 2;
    chosen.mesh.scale.setScalar(PacificDolphinPod.FOAM_RING_MIN_RADIUS);
    chosen.mesh.visible = true;
    chosen.uniforms.uPhase.value = isExit ? 0.0 : 1.7;
    chosen.uniforms.uOpacity.value = 0.0;

    if (!wasActive) {
      this.activeFoamCount++;
    }
  }

  private updateFoamRings(dt: number): void {
    let alive = 0;
    for (let i = 0; i < this.foamRings.length; i++) {
      const slot = this.foamRings[i];
      if (!slot.active) continue;

      slot.age += dt;
      const t = slot.age / slot.duration;
      if (t >= 1.0) {
        slot.active = false;
        slot.mesh.visible = false;
        slot.uniforms.uOpacity.value = 0;
        continue;
      }

      const easeOut = 1.0 - Math.pow(1.0 - t, 1.85);
      const radius = THREE.MathUtils.lerp(
        PacificDolphinPod.FOAM_RING_MIN_RADIUS,
        this.foamRingMaxRadius,
        easeOut
      );
      slot.mesh.scale.setScalar(radius);

      const fadeIn = smoothstep(0.0, 0.08, t);
      const fadeOut = Math.pow(1.0 - t, 1.45);
      slot.uniforms.uOpacity.value = 0.72 * fadeIn * fadeOut;
      alive++;
    }

    this.activeFoamCount = alive;
  }

  private buildDolphinPod(): void {
    // Sleek wet Pacific slate-blue/silver-grey back (#3c566e) + pearl-silver belly (#c8d4de)
    const wetMarineMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.24,
      metalness: 0.08,
      envMapIntensity: 1.25,
    });
    this.trackedMaterials.push(wetMarineMat);

    const torsoGeo = this.createTorsoGeometry();
    const headGeo = this.createHeadGeometry();
    const tailGeo = this.createTailGeometry();
    const flukeGeo = this.createFlukeGeometry();
    const dorsalGeo = this.createDorsalFinGeometry();
    const leftFlipperGeo = this.createFlipperGeometry(1);
    const rightFlipperGeo = this.createFlipperGeometry(-1);

    this.trackedGeometries.push(
      torsoGeo,
      headGeo,
      tailGeo,
      flukeGeo,
      dorsalGeo,
      leftFlipperGeo,
      rightFlipperGeo
    );

    for (let i = 0; i < PacificDolphinPod.MAX_POD_SIZE; i++) {
      const root = new THREE.Group();
      root.name = `PacificDolphin_${i}`;
      root.visible = false;

      const torsoGroup = new THREE.Group();
      root.add(torsoGroup);

      const torsoMesh = new THREE.Mesh(torsoGeo, wetMarineMat);
      const dorsalMesh = new THREE.Mesh(dorsalGeo, wetMarineMat);
      torsoGroup.add(torsoMesh, dorsalMesh);

      const headPivot = new THREE.Group();
      headPivot.position.set(0, 0.006, 0.44);
      const headMesh = new THREE.Mesh(headGeo, wetMarineMat);
      headPivot.add(headMesh);
      torsoGroup.add(headPivot);

      const tailPivot = new THREE.Group();
      tailPivot.position.set(0, 0.005, -0.34);
      const tailMesh = new THREE.Mesh(tailGeo, wetMarineMat);
      tailPivot.add(tailMesh);

      const flukePivot = new THREE.Group();
      flukePivot.position.set(0, -0.012, -0.68);
      const flukeMesh = new THREE.Mesh(flukeGeo, wetMarineMat);
      flukePivot.add(flukeMesh);
      tailPivot.add(flukePivot);
      torsoGroup.add(tailPivot);

      const leftFlipperPivot = new THREE.Group();
      leftFlipperPivot.position.set(0.165, -0.125, 0.31);
      const leftFlipperMesh = new THREE.Mesh(leftFlipperGeo, wetMarineMat);
      leftFlipperPivot.add(leftFlipperMesh);

      const rightFlipperPivot = new THREE.Group();
      rightFlipperPivot.position.set(-0.165, -0.125, 0.31);
      const rightFlipperMesh = new THREE.Mesh(rightFlipperGeo, wetMarineMat);
      rightFlipperPivot.add(rightFlipperMesh);

      torsoGroup.add(leftFlipperPivot, rightFlipperPivot);

      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
      });

      this.podGroup.add(root);

      const leaps: DolphinLeapSpec[] = [];
      for (let k = 0; k < PacificDolphinPod.MAX_LEAPS_PER_DOLPHIN; k++) {
        leaps.push({
          apexTime: 0,
          peakHeight: 1.4,
          tAirHalf: 0.53,
          tTotalHalf: 0.79,
          apexX: 0,
          apexZ: 48,
          vx: 6.2,
          vz: 0,
          peakBankRad: 0.24,
          flickSeed: 0,
          exitSplashFired: false,
          entrySplashFired: false,
        });
      }

      this.actors.push({
        active: false,
        scale: 1.0,
        leaps,
        leapCount: 0,
        rig: {
          root,
          torsoGroup,
          headPivot,
          tailPivot,
          flukePivot,
          leftFlipperPivot,
          rightFlipperPivot,
        },
      });
    }
  }

  private buildFoamRingPool(): void {
    const ringGeo = new THREE.RingGeometry(0.42, 1.0, 20, 1);
    ringGeo.rotateX(-Math.PI / 2);
    this.trackedGeometries.push(ringGeo);

    for (let i = 0; i < PacificDolphinPod.FOAM_RING_POOL_SIZE; i++) {
      const uniforms = {
        uOpacity: { value: 0.0 },
        uPhase: { value: 0.0 },
      };

      const ringMat = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: /* glsl */ `
          varying float vRadialT;
          varying float vAngle;

          void main() {
            float r = length(position.xz);
            vRadialT = clamp((r - 0.42) / (1.0 - 0.42), 0.0, 1.0);
            vAngle = atan(position.z, position.x);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uOpacity;
          uniform float uPhase;
          varying float vRadialT;
          varying float vAngle;

          void main() {
            if (uOpacity <= 0.002) discard;

            // Soft radial alpha gradient across the foam ring (zero hard edges)
            float radialBand = sin(vRadialT * 3.14159265);
            float softBell = radialBand * radialBand;
            float crestBoost = exp(-pow((vRadialT - 0.66) * 4.2, 2.0)) * 0.45;

            // Delicate foamy swirl around the perimeter
            float lace = 0.84 + 0.16 * sin(vAngle * 7.0 + uPhase) * cos(vAngle * 11.0 - uPhase * 0.7);
            float alpha = clamp((softBell * 0.78 + crestBoost) * lace * uOpacity, 0.0, 0.85);
            if (alpha <= 0.004) discard;

            vec3 foamCol = mix(vec3(0.88, 0.95, 0.98), vec3(1.0, 0.99, 0.96), vRadialT);
            gl_FragColor = vec4(foamCol, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.trackedMaterials.push(ringMat);

      const mesh = new THREE.Mesh(ringGeo, ringMat);
      mesh.name = `DolphinFoamRing_${i}`;
      mesh.visible = false;
      mesh.renderOrder = 3;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.vfxGroup.add(mesh);

      this.foamRings.push({
        active: false,
        age: 0,
        duration: PacificDolphinPod.FOAM_RING_DURATION_SEC,
        mesh,
        uniforms,
      });
    }
  }

  private buildSplashParticleSystem(): {
    geometry: THREE.BufferGeometry;
    material: THREE.ShaderMaterial;
    points: THREE.Points;
    posAttr: THREE.BufferAttribute;
    sizeAttr: THREE.BufferAttribute;
    alphaAttr: THREE.BufferAttribute;
  } {
    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.splashPositions, 3);
    const sizeAttr = new THREE.BufferAttribute(this.splashSizes, 1);
    const alphaAttr = new THREE.BufferAttribute(this.splashAlphas, 1);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('aSize', sizeAttr);
    geometry.setAttribute('aAlpha', alphaAttr);
    this.trackedGeometries.push(geometry);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uScale: { value: 600.0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        uniform float uScale;
        varying float vAlpha;

        void main() {
          vAlpha = aAlpha;
          if (aAlpha <= 0.002) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 0.0;
            return;
          }
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float camDist = max(0.5, -mv.z);
          gl_PointSize = clamp(aSize * uScale / camDist, 1.5, 92.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;

        void main() {
          if (vAlpha <= 0.002) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float r2 = dot(uv, uv) * 4.0;
          if (r2 > 1.0) discard;

          float softSpray = exp(-r2 * 3.1) * (1.0 - r2);
          float brightCore = exp(-r2 * 8.5);
          vec3 col = mix(vec3(0.90, 0.96, 1.0), vec3(1.0, 0.98, 0.94), brightCore * 0.65);
          gl_FragColor = vec4(col, (softSpray * 0.8 + brightCore * 0.35) * vAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.trackedMaterials.push(material);

    const points = new THREE.Points(geometry, material);
    points.name = 'DolphinSplashSpray';
    points.frustumCulled = false;
    points.renderOrder = 5;
    points.visible = false;

    return { geometry, material, points, posAttr, sizeAttr, alphaAttr };
  }

  private createTorsoGeometry(): THREE.BufferGeometry {
    // Ordered strictly back -> front (+Z) for outward winding consistency
    const stations: LoftStation[] = [
      { z: -0.44, rx: 0.095, ry: 0.130, cy: 0.000 },
      { z: -0.32, rx: 0.145, ry: 0.195, cy: 0.005 },
      { z: -0.14, rx: 0.205, ry: 0.245, cy: 0.010 },
      { z: 0.06, rx: 0.235, ry: 0.275, cy: 0.012 },
      { z: 0.26, rx: 0.230, ry: 0.268, cy: 0.008 },
      { z: 0.42, rx: 0.195, ry: 0.228, cy: 0.006 },
      { z: 0.52, rx: 0.140, ry: 0.165, cy: 0.005 },
    ];
    return this.buildDolphinBodyLoft(stations, 12);
  }

  private createHeadGeometry(): THREE.BufferGeometry {
    // Local Z relative to headPivot at (0, 0.006, 0.44), back -> front up to +0.912m (+1.352m total)
    const stations: LoftStation[] = [
      { z: -0.08, rx: 0.140, ry: 0.168, cy: 0.000 },
      { z: 0.06, rx: 0.192, ry: 0.225, cy: 0.002 },
      { z: 0.22, rx: 0.175, ry: 0.208, cy: 0.004 },
      { z: 0.38, rx: 0.148, ry: 0.180, cy: 0.002, eyeBand: 0.65 },
      { z: 0.52, rx: 0.112, ry: 0.132, cy: -0.012, eyeBand: 0.25 },
      { z: 0.60, rx: 0.078, ry: 0.072, cy: -0.042 },
      { z: 0.70, rx: 0.056, ry: 0.042, cy: -0.052, bellyLift: 0.25 },
      { z: 0.82, rx: 0.036, ry: 0.026, cy: -0.054, bellyLift: 0.2 },
      { z: 0.90, rx: 0.014, ry: 0.012, cy: -0.052 },
      { z: 0.912, rx: 0.001, ry: 0.001, cy: -0.052 },
    ];
    return this.buildDolphinBodyLoft(stations, 10);
  }

  private createTailGeometry(): THREE.BufferGeometry {
    // Local Z relative to tailPivot at (0, 0.005, -0.34), ordered strictly back -> front
    const stations: LoftStation[] = [
      { z: -0.74, rx: 0.032, ry: 0.046, cy: -0.012 },
      { z: -0.60, rx: 0.046, ry: 0.095, cy: -0.010 },
      { z: -0.42, rx: 0.074, ry: 0.122, cy: -0.008 },
      { z: -0.22, rx: 0.112, ry: 0.155, cy: -0.004 },
      { z: -0.04, rx: 0.148, ry: 0.192, cy: 0.000 },
      { z: 0.08, rx: 0.135, ry: 0.175, cy: 0.000 },
    ];
    return this.buildDolphinBodyLoft(stations, 10);
  }

  private buildDolphinBodyLoft(stations: LoftStation[], slices: number): THREE.BufferGeometry {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colDorsalPeak = new THREE.Color(0x32495e);
    const colBack = new THREE.Color(0x3c566e);
    const colFlank = new THREE.Color(0x7c95aa);
    const colBelly = new THREE.Color(0xc8d4de);
    const colEyePatch = new THREE.Color(0x21303f);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      for (let j = 0; j <= slices; j++) {
        const theta = (j / slices) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        // Slight dorsal ridge taper for streamlined cetacean teardrop profile
        const dorsalPinch = sinT > 0 ? 1.0 - 0.12 * sinT : 1.0;
        const x = st.rx * cosT * dorsalPinch;
        const y = st.cy + st.ry * sinT;
        positions.push(x, y, st.z);

        // Counter-shading: sleek slate-blue back (#3c566e) -> silver flank -> pearl-silver belly (#c8d4de)
        if (sinT >= 0.05) {
          const t = smoothstep(0.05, 0.72, sinT);
          tmpCol.lerpColors(colFlank, colBack, t);
          if (sinT > 0.75) {
            tmpCol.lerp(colDorsalPeak, (sinT - 0.75) / 0.25 * 0.5);
          }
        } else {
          const t = smoothstep(0.05, -0.58, sinT);
          tmpCol.lerpColors(colFlank, colBelly, t);
          if (st.bellyLift && sinT < -0.15) {
            tmpCol.lerp(colBelly, st.bellyLift);
          }
        }

        if (st.eyeBand && Math.abs(cosT) > 0.76 && Math.abs(sinT) < 0.4) {
          const patchWeight = st.eyeBand * smoothstep(0.76, 0.98, Math.abs(cosT));
          tmpCol.lerp(colEyePatch, patchWeight * 0.75);
        }

        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    this.appendTubeIndices(indices, stations.length - 1, slices, false);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createDorsalFinGeometry(): THREE.BufferGeometry {
    // Crescent falcate dorsal fin rising from torso top (y = 0.23 -> 0.56m)
    const heightStations = [
      { y: 0.23, zLead: 0.08, zTrail: -0.22, halfX: 0.030, tipT: 0.0 },
      { y: 0.32, zLead: 0.01, zTrail: -0.23, halfX: 0.023, tipT: 0.25 },
      { y: 0.42, zLead: -0.09, zTrail: -0.25, halfX: 0.016, tipT: 0.55 },
      { y: 0.51, zLead: -0.20, zTrail: -0.30, halfX: 0.010, tipT: 0.85 },
      { y: 0.56, zLead: -0.29, zTrail: -0.34, halfX: 0.003, tipT: 1.0 },
    ];
    const loopSegs = 6;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colBase = new THREE.Color(0x3c566e);
    const colTip = new THREE.Color(0x2d4256);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < heightStations.length; i++) {
      const st = heightStations[i];
      const zCenter = 0.5 * (st.zLead + st.zTrail);
      const halfZ = 0.5 * (st.zLead - st.zTrail);
      tmpCol.lerpColors(colBase, colTip, st.tipT);

      for (let j = 0; j <= loopSegs; j++) {
        const phi = (j / loopSegs) * Math.PI * 2;
        const cosP = Math.cos(phi);
        const sinP = Math.sin(phi);
        // Tear-drop airfoil: thicker toward leading edge (+Z), sharper at trailing edge (-Z)
        const foilScale = 0.72 + 0.28 * sinP;
        const x = st.halfX * cosP * Math.max(0.35, foilScale);
        const z = zCenter + halfZ * sinP;
        positions.push(x, st.y, z);
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    this.appendTubeIndices(indices, heightStations.length - 1, loopSegs, true);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createFlipperGeometry(sideSign: 1 | -1): THREE.BufferGeometry {
    // Swept hydrodynamic pectoral flipper extending outward, slightly downward, and back
    const stations = [
      { s: 0.0, dx: 0.0, dy: 0.0, dz: 0.0, halfZ: 0.085, halfY: 0.022 },
      { s: 0.25, dx: 0.10, dy: -0.055, dz: -0.06, halfZ: 0.088, halfY: 0.017 },
      { s: 0.55, dx: 0.21, dy: -0.125, dz: -0.14, halfZ: 0.072, halfY: 0.012 },
      { s: 0.85, dx: 0.30, dy: -0.185, dz: -0.23, halfZ: 0.044, halfY: 0.007 },
      { s: 1.0, dx: 0.34, dy: -0.210, dz: -0.28, halfZ: 0.012, halfY: 0.003 },
    ];
    const loopSegs = 6;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colTop = new THREE.Color(0x3c566e);
    const colTip = new THREE.Color(0x2e4255);
    const colUnder = new THREE.Color(0x9cb1c2);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      for (let j = 0; j <= loopSegs; j++) {
        const phi = (j / loopSegs) * Math.PI * 2;
        const cosP = Math.cos(phi);
        const sinP = Math.sin(phi);

        const x = sideSign * st.dx;
        const y = st.dy + st.halfY * sinP;
        const z = st.dz + st.halfZ * cosP;
        positions.push(x, y, z);

        if (sinP >= 0) {
          tmpCol.lerpColors(colTop, colTip, st.s * 0.65);
        } else {
          tmpCol.lerpColors(colTop, colUnder, Math.min(1, -sinP * 0.85) * (1 - st.s * 0.4));
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    this.appendTubeIndices(indices, stations.length - 1, loopSegs, sideSign > 0);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createFlukeGeometry(): THREE.BufferGeometry {
    // Symmetric swept horizontal tail flukes (-0.39m to +0.39m span) with median notch
    const uCoords = [-1.0, -0.78, -0.45, -0.14, 0.0, 0.14, 0.45, 0.78, 1.0];
    const loopSegs = 6;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colTop = new THREE.Color(0x374f65);
    const colTip = new THREE.Color(0x293b4d);
    const colUnder = new THREE.Color(0x7d95a8);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < uCoords.length; i++) {
      const u = uCoords[i];
      const s = Math.abs(u);
      const x = u * 0.39;

      const zLead = THREE.MathUtils.lerp(0.06, -0.24, Math.pow(s, 1.25));
      const medianNotch = s < 0.16 ? (1.0 - s / 0.16) * 0.045 : 0.0;
      const zTrail = THREE.MathUtils.lerp(-0.22, -0.35, Math.pow(s, 0.85)) + medianNotch;
      const halfThick = THREE.MathUtils.lerp(0.028, 0.003, Math.pow(s, 0.78));

      const zCenter = 0.5 * (zLead + zTrail);
      const halfChord = Math.max(0.005, 0.5 * (zLead - zTrail));

      for (let j = 0; j <= loopSegs; j++) {
        const phi = (j / loopSegs) * Math.PI * 2;
        const cosP = Math.cos(phi);
        const sinP = Math.sin(phi);

        const y = halfThick * sinP;
        const z = zCenter + halfChord * cosP;
        positions.push(x, y, z);

        if (sinP >= 0) {
          tmpCol.lerpColors(colTop, colTip, s * 0.7);
        } else {
          tmpCol.lerpColors(colTop, colUnder, Math.min(1, -sinP * 0.8) * (1 - s * 0.45));
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    this.appendTubeIndices(indices, uCoords.length - 1, loopSegs, true);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private appendTubeIndices(
    indices: number[],
    segmentCount: number,
    slices: number,
    positiveWinding: boolean
  ): void {
    for (let i = 0; i < segmentCount; i++) {
      for (let j = 0; j < slices; j++) {
        const a = i * (slices + 1) + j;
        const b = (i + 1) * (slices + 1) + j;
        const c = (i + 1) * (slices + 1) + (j + 1);
        const d = i * (slices + 1) + (j + 1);
        if (positiveWinding) {
          indices.push(a, b, c);
          indices.push(a, c, d);
        } else {
          indices.push(a, c, b);
          indices.push(a, d, c);
        }
      }
    }
  }

  private randomRange(min: number, max: number): number {
    return min + Math.random() * (max - min);
  }
}
