import * as THREE from 'three';

interface PelicanCorridor {
  name: string;
  curve: THREE.CatmullRomCurve3;
  speed: number;
  bankStrength: number;
}

interface PelicanBirdRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftInnerPivot: THREE.Group;
  leftOuterPivot: THREE.Group;
  rightInnerPivot: THREE.Group;
  rightOuterPivot: THREE.Group;
  offsetRight: number;
  offsetBack: number;
  offsetUp: number;
  phaseOffset: number;
  driftSeed: number;
  scale: number;
}

interface FormationSlot {
  offsetRight: number;
  offsetBack: number;
  offsetUp: number;
  phaseOffset: number;
  driftSeed: number;
  scale: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * PacificPelicanFlyover
 *
 * Spawns a coastal squadron of 5 sculpted 3D California Brown Pelicans
 * (Pelecanus occidentalis californicus) gliding and flapping in a loose
 * coastal V-formation / echelon exclusively over `pacifica_bowl`.
 *
 * Features:
 * - Sculpted low-poly silhouette: streamlined brown/slate body, tucked S-neck,
 *   cream-white head & crown, tapered grey-amber beak + dusky gular pouch,
 *   fanned tail, and articulated 2-segment swept wings with dark wingtips.
 * - Authentic flap-flap-glide cadence: 4 slow, deep, synchronized wingbeats
 *   followed by a long serene ~4.1s gull-wing arch glide, staggered naturally
 *   across the formation with per-bird phase offsets and aerodynamic banking.
 * - Strictly active only when `parkId === 'pacifica_bowl'`, completely hidden
 *   and zero-cost on all other skateparks.
 */
export class PacificPelicanFlyover {
  public static readonly INITIAL_DELAY_MIN_SEC = 22;
  public static readonly INITIAL_DELAY_MAX_SEC = 32;
  public static readonly REPEAT_INTERVAL_MIN_SEC = 85;
  public static readonly REPEAT_INTERVAL_MAX_SEC = 145;

  private static readonly INNER_WING_SPAN = 0.56;
  private static readonly OUTER_WING_SPAN = 0.66;
  private static readonly CYCLE_DURATION_SEC = 6.2;
  private static readonly FLAP_PHASE_SEC = 2.08; // 4 slow deep wingbeats (~0.52s each)
  private static readonly FLAP_BEATS = 4;
  private static readonly GLIDE_INNER_ANGLE = 0.14;
  private static readonly GLIDE_OUTER_ANGLE = -0.26;

  private static readonly FORMATION_SLOTS: readonly FormationSlot[] = [
    { offsetRight: 0.0, offsetBack: 0.0, offsetUp: 0.0, phaseOffset: 0.0, driftSeed: 0.4, scale: 1.08 },
    { offsetRight: 2.35, offsetBack: 2.05, offsetUp: 0.35, phaseOffset: 0.2, driftSeed: 1.7, scale: 1.0 },
    { offsetRight: -2.15, offsetBack: 2.45, offsetUp: -0.22, phaseOffset: 0.36, driftSeed: 2.9, scale: 0.98 },
    { offsetRight: 4.55, offsetBack: 4.35, offsetUp: 0.68, phaseOffset: 0.48, driftSeed: 4.1, scale: 0.96 },
    { offsetRight: -4.25, offsetBack: 5.15, offsetUp: 0.18, phaseOffset: 0.64, driftSeed: 5.3, scale: 1.02 },
  ];

  private readonly rootGroup = new THREE.Group();
  private readonly birds: PelicanBirdRig[] = [];
  private readonly corridors: PelicanCorridor[];

  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];

  // Reusable per-frame temporaries (zero heap allocations during update)
  private readonly tmpLeaderPos = new THREE.Vector3();
  private readonly tmpTangent = new THREE.Vector3();
  private readonly tmpTangentPrev = new THREE.Vector3();
  private readonly tmpTangentNext = new THREE.Vector3();
  private readonly tmpLeftAxis = new THREE.Vector3();
  private readonly tmpUpAxis = new THREE.Vector3();
  private readonly tmpDeltaTan = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();

  private enabled = false;
  private disposed = false;
  private currentFlyoverActive = false;
  private isFirstFlyover = true;
  private flightTimer = 0;
  private nextDelaySec = 26;
  private flyoverElapsed = 0;
  private flyoverDuration = 15.0;
  private rhythmClock = 0;
  private corridorIndex = 0;
  private activeCorridor: PelicanCorridor;
  public onFlyoverStart: (() => void) | null = null;

  constructor(private scene: THREE.Scene) {
    this.rootGroup.name = 'PacificPelicanFlyoverRoot';
    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);

    this.corridors = this.buildCorridors();
    this.activeCorridor = this.corridors[0];

    this.buildSquadron();
    this.nextDelaySec = this.randomRange(
      PacificPelicanFlyover.INITIAL_DELAY_MIN_SEC,
      PacificPelicanFlyover.INITIAL_DELAY_MAX_SEC
    );
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled === this.enabled) return;

    this.enabled = enabled;
    this.resetToInitialState();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isActive(): boolean {
    return this.currentFlyoverActive;
  }

  public getCorridorName(): string {
    return this.activeCorridor.name;
  }

  public triggerFlyoverNow(): void {
    if (this.disposed) return;
    if (!this.enabled) {
      this.enabled = true;
    }
    this.startFlyover();
  }

  public update(dt: number, currentParkId?: string): void {
    if (this.disposed) return;

    const parkMatches = currentParkId === undefined || currentParkId === 'pacifica_bowl';
    if (!this.enabled || !parkMatches) {
      if (this.currentFlyoverActive || this.rootGroup.visible || !this.isFirstFlyover || this.flightTimer > 0) {
        this.resetToInitialState();
      }
      return;
    }

    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    if (clampedDt <= 0) return;

    if (!this.currentFlyoverActive) {
      this.flightTimer += clampedDt;
      if (this.flightTimer >= this.nextDelaySec) {
        this.startFlyover();
      }
      return;
    }

    this.flyoverElapsed += clampedDt;
    this.rhythmClock += clampedDt;
    const progress = Math.min(1.0, this.flyoverElapsed / this.flyoverDuration);

    this.updateFormationPose(progress);

    if (progress >= 1.0) {
      this.endFlyover();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endFlyover();
    this.scene.remove(this.rootGroup);

    for (const geo of this.trackedGeometries) {
      geo.dispose();
    }
    this.trackedGeometries.length = 0;

    for (const mat of this.trackedMaterials) {
      mat.dispose();
    }
    this.trackedMaterials.length = 0;

    this.birds.length = 0;
  }

  private startFlyover(): void {
    this.currentFlyoverActive = true;
    this.rootGroup.visible = true;
    this.flyoverElapsed = 0;
    this.flightTimer = 0;
    this.isFirstFlyover = false;
    this.rhythmClock = Math.random() * 1.4;

    this.activeCorridor = this.corridors[this.corridorIndex];
    this.corridorIndex = (this.corridorIndex + 1) % this.corridors.length;

    const curveLength = this.activeCorridor.curve.getLength();
    this.flyoverDuration = Math.max(8.0, curveLength / this.activeCorridor.speed);

    this.updateFormationPose(0.0);
    this.onFlyoverStart?.();
  }

  private resetToInitialState(): void {
    this.currentFlyoverActive = false;
    this.rootGroup.visible = false;
    this.flyoverElapsed = 0;
    this.flightTimer = 0;
    this.isFirstFlyover = true;
    this.nextDelaySec = this.randomRange(
      PacificPelicanFlyover.INITIAL_DELAY_MIN_SEC,
      PacificPelicanFlyover.INITIAL_DELAY_MAX_SEC
    );
  }

  private endFlyover(): void {
    const wasFlyover = this.currentFlyoverActive || !this.isFirstFlyover;
    this.currentFlyoverActive = false;
    this.rootGroup.visible = false;
    this.flyoverElapsed = 0;
    this.flightTimer = 0;
    if (wasFlyover) {
      this.nextDelaySec = this.randomRange(
        PacificPelicanFlyover.REPEAT_INTERVAL_MIN_SEC,
        PacificPelicanFlyover.REPEAT_INTERVAL_MAX_SEC
      );
    }
  }

  private updateFormationPose(progress: number): void {
    const curve = this.activeCorridor.curve;
    curve.getPointAt(progress, this.tmpLeaderPos);
    curve.getTangentAt(progress, this.tmpTangent);

    const du = 0.02;
    const uPrev = Math.max(0.0, progress - du);
    const uNext = Math.min(1.0, progress + du);
    curve.getTangentAt(uPrev, this.tmpTangentPrev);
    curve.getTangentAt(uNext, this.tmpTangentNext);

    // Orthonormal flight frame: +Z forward, +X left, +Y up
    this.tmpLeftAxis.crossVectors(WORLD_UP, this.tmpTangent).normalize();
    this.tmpUpAxis.crossVectors(this.tmpTangent, this.tmpLeftAxis).normalize();
    this.tmpBasisMat.makeBasis(this.tmpLeftAxis, this.tmpUpAxis, this.tmpTangent);

    // Turn curvature -> natural inward aerodynamic bank angle
    const spanU = Math.max(0.001, uNext - uPrev);
    this.tmpDeltaTan.subVectors(this.tmpTangentNext, this.tmpTangentPrev).divideScalar(spanU);
    const turnTowardLeft = this.tmpDeltaTan.dot(this.tmpLeftAxis);
    const baseBank = THREE.MathUtils.clamp(
      -turnTowardLeft * this.activeCorridor.bankStrength,
      -0.36,
      0.36
    );

    const T = PacificPelicanFlyover.CYCLE_DURATION_SEC;
    const flapDur = PacificPelicanFlyover.FLAP_PHASE_SEC;
    const glideDur = T - flapDur;

    for (let i = 0; i < this.birds.length; i++) {
      const bird = this.birds[i];

      // Subtle organic coastal air drift per bird
      const driftLat = Math.sin(this.flyoverElapsed * 0.55 + bird.driftSeed) * 0.28;
      const driftVert = Math.cos(this.flyoverElapsed * 0.42 + bird.driftSeed * 1.3) * 0.16;
      const driftFwd = Math.sin(this.flyoverElapsed * 0.35 + bird.driftSeed * 0.8) * 0.14;

      // Position in formation frame (+X is left, so offsetRight goes along -tmpLeftAxis)
      bird.root.position
        .copy(this.tmpLeaderPos)
        .addScaledVector(this.tmpLeftAxis, -(bird.offsetRight + driftLat))
        .addScaledVector(this.tmpUpAxis, bird.offsetUp + driftVert)
        .addScaledVector(this.tmpTangent, -bird.offsetBack + driftFwd);

      bird.root.quaternion.setFromRotationMatrix(this.tmpBasisMat);
      const individualRoll = Math.sin(this.flyoverElapsed * 0.68 + bird.driftSeed) * 0.04;
      bird.root.rotateZ(baseBank + individualRoll);

      // Authentic California pelican flap-flap-glide cycle with natural phase offset
      const birdTime = this.rhythmClock - bird.phaseOffset;
      const cycleT = ((birdTime % T) + T) % T;

      let innerAngle = PacificPelicanFlyover.GLIDE_INNER_ANGLE;
      let outerAngle = PacificPelicanFlyover.GLIDE_OUTER_ANGLE;
      let bodyBobY = 0;

      if (cycleT < flapDur) {
        const u = cycleT / flapDur;
        const env = smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.84, 1.0, u));
        const phi = Math.PI * 2 * PacificPelicanFlyover.FLAP_BEATS * u;

        const flapInner = 0.44 * Math.sin(phi) + 0.05;
        const flapOuter = -0.36 * Math.cos(phi) - 0.08;

        innerAngle = THREE.MathUtils.lerp(
          PacificPelicanFlyover.GLIDE_INNER_ANGLE,
          flapInner,
          env
        );
        outerAngle = THREE.MathUtils.lerp(
          PacificPelicanFlyover.GLIDE_OUTER_ANGLE,
          flapOuter,
          env
        );
        bodyBobY = -0.045 * Math.sin(phi) * env;
      } else {
        const g = (cycleT - flapDur) / glideDur;
        const microTrim = Math.sin(g * Math.PI * 2 + bird.driftSeed) * 0.016;
        innerAngle += microTrim;
        outerAngle -= microTrim * 0.8;
      }

      bird.bodyGroup.position.y = bodyBobY;
      bird.leftInnerPivot.rotation.z = innerAngle;
      bird.leftOuterPivot.rotation.z = outerAngle;
      bird.rightInnerPivot.rotation.z = -innerAngle;
      bird.rightOuterPivot.rotation.z = -outerAngle;
    }
  }

  private buildCorridors(): PelicanCorridor[] {
    // 1. Surfline Glide: skims along the breaking waves (z ≈ 28..46m, y ≈ 7..13m) right across the golden-hour sun
    const surflineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(88, 11.8, 43),
      new THREE.Vector3(44, 9.6, 37),
      new THREE.Vector3(10, 8.2, 33),
      new THREE.Vector3(-24, 8.8, 35.5),
      new THREE.Vector3(-56, 10.6, 40.5),
      new THREE.Vector3(-92, 12.6, 45),
    ]);

    // 2. Bowl Sweep: sweeps diagonally across the 5-pool Snake-Run (y ≈ 11..17m), right over Deep End (-18.6, 4.4) out to sea
    const bowlSweepCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(68, 16.5, -52),
      new THREE.Vector3(28, 14.4, -18),
      new THREE.Vector3(2, 12.6, -2),
      new THREE.Vector3(-18.6, 11.8, 4.4),
      new THREE.Vector3(-34, 13.0, 26),
      new THREE.Vector3(-54, 15.2, 68),
    ]);

    // 3. Coastal Thermal: cruises slightly higher (y ≈ 14..21m) along the beach-to-ocean edge with banking S-curves
    const thermalCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-88, 16.2, 18),
      new THREE.Vector3(-44, 14.8, 24.5),
      new THREE.Vector3(-8, 17.2, 29.5),
      new THREE.Vector3(28, 19.4, 24.5),
      new THREE.Vector3(60, 20.4, 32.5),
      new THREE.Vector3(92, 18.4, 42.0),
    ]);

    return [
      {
        name: 'Surfline Glide',
        curve: surflineCurve,
        speed: 11.8,
        bankStrength: 0.72,
      },
      {
        name: 'Bowl Sweep',
        curve: bowlSweepCurve,
        speed: 12.2,
        bankStrength: 0.85,
      },
      {
        name: 'Coastal Thermal',
        curve: thermalCurve,
        speed: 11.4,
        bankStrength: 0.88,
      },
    ];
  }

  private buildSquadron(): void {
    const plumageMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.02,
    });
    const wingMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x16161a,
      roughness: 0.24,
      metalness: 0.1,
    });
    this.trackedMaterials.push(plumageMat, wingMat, eyeMat);

    const bodyGeo = this.createBodyGeometry();
    const neckHeadGeo = this.createNeckAndHeadGeometry();
    const beakGeo = this.createBeakGeometry();
    const pouchGeo = this.createPouchGeometry();
    const tailGeo = this.createTailGeometry();
    const eyeGeo = new THREE.SphereGeometry(0.016, 8, 6);

    const leftInnerGeo = this.createInnerWingGeometry(1);
    const leftOuterGeo = this.createOuterWingGeometry(1);
    const rightInnerGeo = this.createInnerWingGeometry(-1);
    const rightOuterGeo = this.createOuterWingGeometry(-1);

    this.trackedGeometries.push(
      bodyGeo,
      neckHeadGeo,
      beakGeo,
      pouchGeo,
      tailGeo,
      eyeGeo,
      leftInnerGeo,
      leftOuterGeo,
      rightInnerGeo,
      rightOuterGeo
    );

    for (const slot of PacificPelicanFlyover.FORMATION_SLOTS) {
      const birdRoot = new THREE.Group();
      birdRoot.scale.setScalar(slot.scale);

      const bodyGroup = new THREE.Group();
      birdRoot.add(bodyGroup);

      const bodyMesh = new THREE.Mesh(bodyGeo, plumageMat);
      const neckHeadMesh = new THREE.Mesh(neckHeadGeo, plumageMat);
      const beakMesh = new THREE.Mesh(beakGeo, plumageMat);
      const pouchMesh = new THREE.Mesh(pouchGeo, plumageMat);
      const tailMesh = new THREE.Mesh(tailGeo, wingMat);

      const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
      eyeL.position.set(0.068, 0.252, 0.5);
      const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
      eyeR.position.set(-0.068, 0.252, 0.5);

      bodyGroup.add(bodyMesh, neckHeadMesh, beakMesh, pouchMesh, tailMesh, eyeL, eyeR);

      // Left (+X) 2-segment wing
      const leftInnerPivot = new THREE.Group();
      leftInnerPivot.position.set(0.115, 0.04, 0.11);
      const leftInnerMesh = new THREE.Mesh(leftInnerGeo, wingMat);
      leftInnerPivot.add(leftInnerMesh);

      const leftOuterPivot = new THREE.Group();
      leftOuterPivot.position.set(PacificPelicanFlyover.INNER_WING_SPAN, 0, 0);
      const leftOuterMesh = new THREE.Mesh(leftOuterGeo, wingMat);
      leftOuterPivot.add(leftOuterMesh);
      leftInnerPivot.add(leftOuterPivot);

      // Right (-X) 2-segment wing
      const rightInnerPivot = new THREE.Group();
      rightInnerPivot.position.set(-0.115, 0.04, 0.11);
      const rightInnerMesh = new THREE.Mesh(rightInnerGeo, wingMat);
      rightInnerPivot.add(rightInnerMesh);

      const rightOuterPivot = new THREE.Group();
      rightOuterPivot.position.set(-PacificPelicanFlyover.INNER_WING_SPAN, 0, 0);
      const rightOuterMesh = new THREE.Mesh(rightOuterGeo, wingMat);
      rightOuterPivot.add(rightOuterMesh);
      rightInnerPivot.add(rightOuterPivot);

      bodyGroup.add(leftInnerPivot, rightInnerPivot);

      bodyGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
      });

      this.rootGroup.add(birdRoot);
      this.birds.push({
        root: birdRoot,
        bodyGroup,
        leftInnerPivot,
        leftOuterPivot,
        rightInnerPivot,
        rightOuterPivot,
        offsetRight: slot.offsetRight,
        offsetBack: slot.offsetBack,
        offsetUp: slot.offsetUp,
        phaseOffset: slot.phaseOffset,
        driftSeed: slot.driftSeed,
        scale: slot.scale,
      });
    }
  }

  private createBodyGeometry(): THREE.BufferGeometry {
    const stations = [
      { z: -0.49, rx: 0.035, ry: 0.025, cy: 0.01 },
      { z: -0.38, rx: 0.085, ry: 0.068, cy: 0.005 },
      { z: -0.22, rx: 0.14, ry: 0.115, cy: 0.0 },
      { z: -0.04, rx: 0.175, ry: 0.145, cy: 0.0 },
      { z: 0.15, rx: 0.168, ry: 0.142, cy: 0.005 },
      { z: 0.31, rx: 0.125, ry: 0.11, cy: 0.02 },
      { z: 0.42, rx: 0.062, ry: 0.058, cy: 0.035 },
    ];
    const slices = 14;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colBack = new THREE.Color(0x6d5f53);
    const colSide = new THREE.Color(0x9a8d7d);
    const colBelly = new THREE.Color(0x4b4038);
    const colChest = new THREE.Color(0xcbc0ac);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const chestBlend = smoothstep(0.12, 0.4, st.z);

      for (let j = 0; j <= slices; j++) {
        const theta = (j / slices) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const x = st.rx * cosT;
        const y = st.cy + st.ry * sinT;
        positions.push(x, y, st.z);

        if (sinT >= 0) {
          tmpCol.lerpColors(colSide, colBack, Math.pow(sinT, 0.7));
        } else {
          tmpCol.lerpColors(colSide, colBelly, Math.pow(-sinT, 0.7));
        }
        tmpCol.lerp(colChest, chestBlend * (sinT > -0.3 ? 0.65 : 0.25));
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < slices; j++) {
        const a = i * (slices + 1) + j;
        const b = (i + 1) * (slices + 1) + j;
        const c = (i + 1) * (slices + 1) + (j + 1);
        const d = i * (slices + 1) + (j + 1);
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createNeckAndHeadGeometry(): THREE.BufferGeometry {
    // Tucked pelican S-neck sweeping back slightly over the shoulders, then arching up to the cream-white head
    const spine: Array<{ pos: THREE.Vector3; rx: number; ry: number; headT: number }> = [
      { pos: new THREE.Vector3(0, 0.035, 0.34), rx: 0.09, ry: 0.085, headT: 0.0 },
      { pos: new THREE.Vector3(0, 0.085, 0.29), rx: 0.068, ry: 0.068, headT: 0.1 },
      { pos: new THREE.Vector3(0, 0.145, 0.26), rx: 0.058, ry: 0.06, headT: 0.25 },
      { pos: new THREE.Vector3(0, 0.205, 0.3), rx: 0.056, ry: 0.06, headT: 0.45 },
      { pos: new THREE.Vector3(0, 0.24, 0.38), rx: 0.066, ry: 0.072, headT: 0.72 },
      { pos: new THREE.Vector3(0, 0.245, 0.465), rx: 0.088, ry: 0.095, headT: 1.0 },
      { pos: new THREE.Vector3(0, 0.23, 0.535), rx: 0.066, ry: 0.072, headT: 1.0 },
      { pos: new THREE.Vector3(0, 0.212, 0.57), rx: 0.032, ry: 0.036, headT: 1.0 },
    ];

    const slices = 12;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colCream = new THREE.Color(0xf4ead3);
    const colHindneck = new THREE.Color(0x523426);
    const colChest = new THREE.Color(0xb8aa94);
    const tmpCol = new THREE.Color();

    const tangent = new THREE.Vector3();
    const normalUp = new THREE.Vector3();
    const rightVec = new THREE.Vector3();

    for (let i = 0; i < spine.length; i++) {
      const curr = spine[i];
      const prev = spine[Math.max(0, i - 1)].pos;
      const next = spine[Math.min(spine.length - 1, i + 1)].pos;
      tangent.subVectors(next, prev).normalize();
      rightVec.set(1, 0, 0);
      normalUp.crossVectors(tangent, rightVec).normalize();

      for (let j = 0; j <= slices; j++) {
        const theta = (j / slices) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const vx = curr.pos.x + rightVec.x * curr.rx * cosT + normalUp.x * curr.ry * sinT;
        const vy = curr.pos.y + rightVec.y * curr.rx * cosT + normalUp.y * curr.ry * sinT;
        const vz = curr.pos.z + rightVec.z * curr.rx * cosT + normalUp.z * curr.ry * sinT;
        positions.push(vx, vy, vz);

        // Cream-white crown/head & foreneck, dark chestnut-brown hindneck stripe on the back of the neck
        if (curr.headT >= 0.85) {
          tmpCol.copy(colCream);
        } else {
          const backFactor = Math.max(0, sinT) * (1 - curr.headT * 0.75);
          tmpCol.lerpColors(colChest, colCream, curr.headT);
          tmpCol.lerp(colHindneck, backFactor * 0.88);
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < spine.length - 1; i++) {
      for (let j = 0; j < slices; j++) {
        const a = i * (slices + 1) + j;
        const b = (i + 1) * (slices + 1) + j;
        const c = (i + 1) * (slices + 1) + (j + 1);
        const d = i * (slices + 1) + (j + 1);
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createBeakGeometry(): THREE.BufferGeometry {
    const stations = [
      { z: 0.53, cy: 0.215, rx: 0.034, ry: 0.028, t: 0.0 },
      { z: 0.65, cy: 0.205, rx: 0.028, ry: 0.021, t: 0.28 },
      { z: 0.78, cy: 0.193, rx: 0.022, ry: 0.016, t: 0.6 },
      { z: 0.9, cy: 0.18, rx: 0.015, ry: 0.012, t: 0.86 },
      { z: 0.96, cy: 0.168, rx: 0.008, ry: 0.01, t: 0.96 },
      { z: 0.985, cy: 0.148, rx: 0.002, ry: 0.003, t: 1.0 },
    ];
    const slices = 8;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colBase = new THREE.Color(0x9a8f7b);
    const colMid = new THREE.Color(0xc5a66d);
    const colTip = new THREE.Color(0xd97938);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      if (st.t < 0.7) {
        tmpCol.lerpColors(colBase, colMid, st.t / 0.7);
      } else {
        tmpCol.lerpColors(colMid, colTip, (st.t - 0.7) / 0.3);
      }

      for (let j = 0; j <= slices; j++) {
        const theta = (j / slices) * Math.PI * 2;
        const x = st.rx * Math.cos(theta);
        const y = st.cy + st.ry * Math.sin(theta);
        positions.push(x, y, st.z);
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < slices; j++) {
        const a = i * (slices + 1) + j;
        const b = (i + 1) * (slices + 1) + j;
        const c = (i + 1) * (slices + 1) + (j + 1);
        const d = i * (slices + 1) + (j + 1);
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createPouchGeometry(): THREE.BufferGeometry {
    // Sculpted sagging gular throat pouch slung under the lower mandible
    const stations = [
      { z: 0.49, topY: 0.195, botY: 0.145, halfW: 0.036 },
      { z: 0.58, topY: 0.192, botY: 0.095, halfW: 0.044 },
      { z: 0.69, topY: 0.184, botY: 0.105, halfW: 0.036 },
      { z: 0.81, topY: 0.174, botY: 0.132, halfW: 0.023 },
      { z: 0.92, topY: 0.165, botY: 0.158, halfW: 0.008 },
    ];
    const slices = 8;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colPouchDeep = new THREE.Color(0x5e342d);
    const colPouchRim = new THREE.Color(0x8a5846);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const midY = 0.5 * (st.topY + st.botY);
      const radY = 0.5 * (st.topY - st.botY);

      for (let j = 0; j <= slices; j++) {
        const theta = (j / slices) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const x = st.halfW * cosT;
        const y = midY + radY * sinT;
        positions.push(x, y, st.z);

        tmpCol.lerpColors(colPouchDeep, colPouchRim, 0.5 + 0.5 * sinT);
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < slices; j++) {
        const a = i * (slices + 1) + j;
        const b = (i + 1) * (slices + 1) + j;
        const c = (i + 1) * (slices + 1) + (j + 1);
        const d = i * (slices + 1) + (j + 1);
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createTailGeometry(): THREE.BufferGeometry {
    const stations = [
      { z: -0.44, halfW: 0.055, y: 0.015, tipT: 0.0 },
      { z: -0.58, halfW: 0.115, y: 0.012, tipT: 0.35 },
      { z: -0.72, halfW: 0.165, y: 0.004, tipT: 0.72 },
      { z: -0.82, halfW: 0.185, y: -0.008, tipT: 1.0 },
    ];
    const widthSegs = 6;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colBase = new THREE.Color(0x5b4f46);
    const colTip = new THREE.Color(0x2d2621);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      tmpCol.lerpColors(colBase, colTip, st.tipT);
      for (let j = 0; j <= widthSegs; j++) {
        const u = j / widthSegs; // 0..1 across width
        const sx = (u * 2 - 1) * st.halfW;
        const arch = (1 - Math.pow(u * 2 - 1, 2)) * 0.018;
        const fanNotch = st.tipT > 0.9 ? -Math.abs(u - 0.5) * 0.04 : 0;
        positions.push(sx, st.y + arch, st.z + fanNotch);
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < widthSegs; j++) {
        const a = i * (widthSegs + 1) + j;
        const b = (i + 1) * (widthSegs + 1) + j;
        const c = (i + 1) * (widthSegs + 1) + (j + 1);
        const d = i * (widthSegs + 1) + (j + 1);
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createInnerWingGeometry(sideSign: 1 | -1): THREE.BufferGeometry {
    const span = PacificPelicanFlyover.INNER_WING_SPAN;
    const spanSegs = 6;
    const chordSegs = 4;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colLeading = new THREE.Color(0xa69885);
    const colCovert = new THREE.Color(0x75665a);
    const colTrailing = new THREE.Color(0x54483f);
    const tmpCol = new THREE.Color();

    for (let i = 0; i <= spanSegs; i++) {
      const s = i / spanSegs;
      const x = sideSign * s * span;
      // Gentle forward sweep toward wrist carpal joint
      const zLead = THREE.MathUtils.lerp(0.18, 0.22, s);
      const zTrail = THREE.MathUtils.lerp(-0.18, -0.13, s);
      const camber = THREE.MathUtils.lerp(0.032, 0.022, s);

      for (let j = 0; j <= chordSegs; j++) {
        const c = j / chordSegs; // 0 = leading edge, 1 = trailing edge
        const z = THREE.MathUtils.lerp(zLead, zTrail, c);
        const arch = Math.sin(c * Math.PI) * camber;
        positions.push(x, arch, z);

        if (c < 0.3) {
          tmpCol.lerpColors(colLeading, colCovert, c / 0.3);
        } else {
          tmpCol.lerpColors(colCovert, colTrailing, (c - 0.3) / 0.7);
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < spanSegs; i++) {
      for (let j = 0; j < chordSegs; j++) {
        const a = i * (chordSegs + 1) + j;
        const b = (i + 1) * (chordSegs + 1) + j;
        const c = (i + 1) * (chordSegs + 1) + (j + 1);
        const d = i * (chordSegs + 1) + (j + 1);
        if (sideSign > 0) {
          indices.push(a, c, b);
          indices.push(a, d, c);
        } else {
          indices.push(a, b, c);
          indices.push(a, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createOuterWingGeometry(sideSign: 1 | -1): THREE.BufferGeometry {
    const span = PacificPelicanFlyover.OUTER_WING_SPAN;
    const spanSegs = 8;
    const chordSegs = 4;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colMid = new THREE.Color(0x6e5f53);
    const colDarkSlate = new THREE.Color(0x2a2420);
    const colCharcoalTip = new THREE.Color(0x1b1715);
    const tmpCol = new THREE.Color();

    for (let i = 0; i <= spanSegs; i++) {
      const s = i / spanSegs;
      const x = sideSign * s * span;
      // Graceful swept-back pelican outer primaries tapering to dark wingtip
      const zLead = THREE.MathUtils.lerp(0.22, -0.22, Math.pow(s, 1.15));
      const zTrail = THREE.MathUtils.lerp(-0.13, -0.34, Math.pow(s, 0.92));
      const camber = THREE.MathUtils.lerp(0.022, 0.004, s);

      for (let j = 0; j <= chordSegs; j++) {
        const c = j / chordSegs; // 0 = leading edge, 1 = trailing edge
        const z = THREE.MathUtils.lerp(zLead, zTrail, c);
        const arch = Math.sin(c * Math.PI) * camber;
        // Subtle feathered primary-tip sweep on outermost trailing edge
        const tipFeatherSweep = s > 0.85 ? -c * 0.03 * ((s - 0.85) / 0.15) : 0;
        positions.push(x, arch, z + tipFeatherSweep);

        const tipBlend = smoothstep(0.25, 0.72, s + c * 0.18);
        tmpCol.lerpColors(colMid, colDarkSlate, tipBlend);
        if (s > 0.7) {
          tmpCol.lerp(colCharcoalTip, (s - 0.7) / 0.3);
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let i = 0; i < spanSegs; i++) {
      for (let j = 0; j < chordSegs; j++) {
        const a = i * (chordSegs + 1) + j;
        const b = (i + 1) * (chordSegs + 1) + j;
        const c = (i + 1) * (chordSegs + 1) + (j + 1);
        const d = i * (chordSegs + 1) + (j + 1);
        if (sideSign > 0) {
          indices.push(a, c, b);
          indices.push(a, d, c);
        } else {
          indices.push(a, b, c);
          indices.push(a, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private randomRange(min: number, max: number): number {
    return min + Math.random() * (max - min);
  }
}
