import * as THREE from 'three';

const BEACH_SAND_BOUND_X = 32.0;
const BEACH_SAND_BOUND_Z = 22.0;
const BEACH_DECK_CORNER_R = 3.2;

function smoothstep5(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * c * (10 - 15 * c + 6 * c * c);
}

/**
 * Exact TypeScript replica of `rounded_box_sdf(x, z, 32.0, 22.0, 3.2)` from
 * `scripts/generate_pacifica_bowl.py`.
 * Returns `< 0` inside the concrete skatepark deck, `> 0` on the surrounding beach sand.
 */
export function evaluatePacificaDeckSdf(x: number, z: number): number {
  const qx = Math.abs(x) - (BEACH_SAND_BOUND_X - BEACH_DECK_CORNER_R);
  const qz = Math.abs(z) - (BEACH_SAND_BOUND_Z - BEACH_DECK_CORNER_R);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const inside = Math.min(Math.max(qx, qz), 0);
  return outside + inside - BEACH_DECK_CORNER_R;
}

/**
 * Exact TypeScript replica of the analytical beach sand elevation formula from
 * `scripts/generate_pacifica_bowl.py` (`evaluate_surface_details`) outside the
 * `[-32, 32] x [-22, 22]` concrete deck, including the shoreline slope down to
 * `ocean_y = -0.46m` at `z = 28.98m` and East/West coastal dunes.
 */
export function samplePacificaBeachY(x: number, z: number): number {
  const dDeck = evaluatePacificaDeckSdf(x, z);
  const concreteMask = 1 - smoothstep5(dDeck / 0.55);

  const sandDunes =
    0.22 * Math.sin(x * 0.13 + 0.5) * Math.cos(z * 0.15 - 0.3) +
    0.14 * Math.cos((x + z) * 0.19) +
    0.32 * smoothstep5(Math.max(Math.abs(x) - 35.0, -z - 25.0) / 8.0);

  const duneWeight =
    smoothstep5((dDeck - 2.2) / 5.0) * (1 - smoothstep5((z - 20.0) / 6.0));
  const farFade = 1 - smoothstep5((Math.hypot(x, z) - 62.0) / 30.0);
  const oceanSlope = -0.92 * smoothstep5((z - 22.5) / 14.5);

  const sandBase =
    -0.09 * smoothstep5(dDeck / 0.9) + oceanSlope + duneWeight * farFade * sandDunes;

  return concreteMask > 0 ? sandBase * (1 - concreteMask) : sandBase;
}

type HeadgearStyle = 'short_hair' | 'ponytail' | 'cap' | 'sunhat';
type SurfboardLivery = 'turquoise_stripe' | 'sunset_orange' | 'yellow_red_longboard';

interface FigureAppearance {
  heightScale: number;
  skinHex: number;
  topHex: number;
  bottomHex: number;
  hairHex: number;
  shoeHex: number;
  accentHex?: number;
  headgear: HeadgearStyle;
  isWetsuit?: boolean;
  isSundress?: boolean;
  surfboard?: SurfboardLivery;
}

interface BeachPersonRig {
  root: THREE.Group;
  pelvisGroup: THREE.Group;
  torsoPivot: THREE.Group;
  headPivot: THREE.Group;
  leftShoulderPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  rightShoulderPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  leftHipPivot: THREE.Group;
  leftKneePivot: THREE.Group;
  rightHipPivot: THREE.Group;
  rightKneePivot: THREE.Group;
  heightScale: number;
  hasSurfboard: boolean;
  worldX: number;
  worldZ: number;
  yaw: number;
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

interface LoftStation {
  y: number;
  rx: number;
  rz: number;
  cz?: number;
}

const THIGH_LEN = 0.43;
const CALF_LEN = 0.47;
const FOOT_HEEL_Z = -0.0675;
const FOOT_TOE_Z = 0.1775;

function computeFootMinRelY(hipRx: number, kneeRx: number): number {
  const footAngle = hipRx + kneeRx;
  const sinA = Math.sin(footAngle);
  const ankleY = -(THIGH_LEN * Math.cos(hipRx) + CALF_LEN * Math.cos(footAngle));
  return Math.min(ankleY - FOOT_HEEL_Z * sinA, ankleY - FOOT_TOE_Z * sinA);
}
const SOCCER_BALL_RADIUS = 0.14;
const SOCCER_CENTER_X = 52.0;
const SOCCER_CENTER_Z = 15.5;
const SOCCER_RING_RADIUS = 3.2;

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
        tmpCol.copy(colBottom);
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
 *  - Vignette C: 4 beach soccer players in an animated East Beach kickabout with bouncing ball
 *
 * Strictly active only when `parkId === 'pacifica_bowl'`; 100% hidden and zero-cost elsewhere.
 */
export class PacificBeachLife {
  private readonly rootGroup = new THREE.Group();
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly materialCache = new Map<string, THREE.MeshStandardMaterial>();

  private readonly allRigs: BeachPersonRig[] = [];
  private readonly strollers: StrollerAgent[] = [];
  private readonly surfers: SurferAgent[] = [];
  private readonly soccerPlayers: SoccerPlayer[] = [];

  // Shared human geometries
  private torsoGeo!: THREE.BufferGeometry;
  private pelvisGeo!: THREE.BufferGeometry;
  private sundressSkirtGeo!: THREE.BufferGeometry;
  private neckGeo!: THREE.BufferGeometry;
  private headGeo!: THREE.BufferGeometry;
  private hairShortGeo!: THREE.BufferGeometry;
  private ponytailGeo!: THREE.BufferGeometry;
  private capCrownGeo!: THREE.BufferGeometry;
  private capBrimGeo!: THREE.BufferGeometry;
  private sunhatCrownGeo!: THREE.BufferGeometry;
  private sunhatBrimGeo!: THREE.BufferGeometry;
  private thighGeo!: THREE.BufferGeometry;
  private shortsSleeveGeo!: THREE.BufferGeometry;
  private calfGeo!: THREE.BufferGeometry;
  private footGeo!: THREE.BufferGeometry;
  private upperArmGeo!: THREE.BufferGeometry;
  private forearmGeo!: THREE.BufferGeometry;

  private readonly surfboardGeos = new Map<SurfboardLivery, THREE.BufferGeometry>();
  private surfboardMat!: THREE.MeshStandardMaterial;

  // Soccer ball state
  private soccerBallMesh!: THREE.Mesh;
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

  // Reusable temporaries (zero heap allocations during update)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();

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

    // Prime initial world poses on sand so frame 0 is grounded
    this.updateInternal(0.016);
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.rootGroup.visible = enabled;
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

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootGroup.visible = false;
    this.scene.remove(this.rootGroup);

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

    this.allRigs.length = 0;
    this.strollers.length = 0;
    this.surfers.length = 0;
    this.soccerPlayers.length = 0;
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
    // Torso (waist y=0.0 -> shoulders y=0.47)
    this.torsoGeo = this.trackGeo(
      createLoftedGeometry(
        [
          { y: -0.02, rx: 0.145, rz: 0.095, cz: 0 },
          { y: 0.14, rx: 0.142, rz: 0.092, cz: 0.005 },
          { y: 0.31, rx: 0.175, rz: 0.108, cz: 0.01 },
          { y: 0.43, rx: 0.195, rz: 0.104, cz: 0.005 },
          { y: 0.48, rx: 0.095, rz: 0.072, cz: 0 },
        ],
        10
      )
    );

    // Pelvis / swim shorts waist
    this.pelvisGeo = this.trackGeo(
      createLoftedGeometry(
        [
          { y: -0.07, rx: 0.155, rz: 0.102 },
          { y: 0.0, rx: 0.162, rz: 0.106 },
          { y: 0.08, rx: 0.152, rz: 0.098 },
        ],
        10
      )
    );

    // Flowing sundress skirt (attached on pelvis)
    this.sundressSkirtGeo = this.trackGeo(
      createLoftedGeometry(
        [
          { y: -0.32, rx: 0.255, rz: 0.205 },
          { y: -0.14, rx: 0.205, rz: 0.155 },
          { y: 0.07, rx: 0.155, rz: 0.104 },
        ],
        12
      )
    );

    this.neckGeo = this.trackGeo(new THREE.CylinderGeometry(0.048, 0.056, 0.09, 8));
    this.headGeo = this.trackGeo(new THREE.SphereGeometry(0.105, 10, 8));
    this.headGeo.scale(0.92, 1.12, 0.98);

    // Hair & coastal headwear
    this.hairShortGeo = this.trackGeo(new THREE.SphereGeometry(0.111, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.62));
    this.hairShortGeo.scale(0.93, 1.1, 1.0);

    this.ponytailGeo = this.trackGeo(
      createLoftedGeometry(
        [
          { y: -0.14, rx: 0.022, rz: 0.022, cz: -0.025 },
          { y: -0.05, rx: 0.044, rz: 0.044, cz: -0.015 },
          { y: 0.03, rx: 0.03, rz: 0.03, cz: 0 },
        ],
        7
      )
    );

    this.capCrownGeo = this.trackGeo(new THREE.SphereGeometry(0.114, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.52));
    this.capCrownGeo.scale(0.94, 1.02, 1.04);
    this.capBrimGeo = this.trackGeo(new THREE.CylinderGeometry(0.108, 0.114, 0.016, 10, 1, false, -Math.PI * 0.36, Math.PI * 0.72));

    this.sunhatCrownGeo = this.trackGeo(new THREE.CylinderGeometry(0.095, 0.116, 0.095, 10));
    this.sunhatBrimGeo = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.255, 0.015, 14));

    // Articulated limb segments
    this.thighGeo = this.trackGeo(new THREE.CylinderGeometry(0.072, 0.054, THIGH_LEN + 0.02, 8));
    this.shortsSleeveGeo = this.trackGeo(new THREE.CylinderGeometry(0.086, 0.078, 0.23, 8));
    this.calfGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.036, CALF_LEN - 0.03, 8));

    this.footGeo = this.trackGeo(new THREE.BoxGeometry(0.092, 0.052, 0.245));

    this.upperArmGeo = this.trackGeo(new THREE.CylinderGeometry(0.046, 0.038, 0.26, 8));
    this.forearmGeo = this.trackGeo(new THREE.CylinderGeometry(0.038, 0.027, 0.27, 8));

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
  }

  private buildPersonRig(appearance: FigureAppearance, seed: number): BeachPersonRig {
    const root = new THREE.Group();
    root.scale.setScalar(appearance.heightScale);

    const skinMat = this.getMaterial(appearance.skinHex, 0.76, 0.02);
    const topMat = this.getMaterial(appearance.topHex, appearance.isWetsuit ? 0.62 : 0.78, 0.03);
    const bottomMat = this.getMaterial(appearance.bottomHex, 0.80, 0.02);
    const hairMat = this.getMaterial(appearance.hairHex, 0.82, 0.02);
    const shoeMat = this.getMaterial(appearance.shoeHex, 0.78, 0.02);

    const pelvisGroup = new THREE.Group();
    pelvisGroup.position.set(0, THIGH_LEN + CALF_LEN, 0);
    root.add(pelvisGroup);

    const pelvisMesh = new THREE.Mesh(
      this.pelvisGeo,
      appearance.isSundress ? topMat : bottomMat
    );
    pelvisGroup.add(pelvisMesh);

    if (appearance.isSundress) {
      const skirtMesh = new THREE.Mesh(this.sundressSkirtGeo, topMat);
      pelvisGroup.add(skirtMesh);
    }

    const torsoPivot = new THREE.Group();
    torsoPivot.position.set(0, 0.06, 0);
    pelvisGroup.add(torsoPivot);

    const torsoMesh = new THREE.Mesh(this.torsoGeo, topMat);
    torsoPivot.add(torsoMesh);

    if (appearance.isWetsuit && appearance.accentHex !== undefined) {
      const accentMat = this.getMaterial(appearance.accentHex, 0.68, 0.04);
      const collarRing = new THREE.Mesh(this.neckGeo, accentMat);
      collarRing.scale.set(1.32, 0.45, 1.32);
      collarRing.position.set(0, 0.48, 0);
      torsoPivot.add(collarRing);
    }

    // Head & coastal headgear
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.48, 0);
    torsoPivot.add(headPivot);

    const neckMesh = new THREE.Mesh(this.neckGeo, skinMat);
    neckMesh.position.set(0, 0.045, 0);
    headPivot.add(neckMesh);

    const headMesh = new THREE.Mesh(this.headGeo, skinMat);
    headMesh.position.set(0, 0.175, 0.005);
    headPivot.add(headMesh);

    if (appearance.headgear === 'cap') {
      const capMat = this.getMaterial(appearance.accentHex ?? 0x1d405c, 0.78, 0.02);
      const crown = new THREE.Mesh(this.capCrownGeo, capMat);
      crown.position.set(0, 0.195, 0.004);
      const brim = new THREE.Mesh(this.capBrimGeo, capMat);
      brim.position.set(0, 0.20, 0.078);
      brim.rotation.x = 0.14;
      headPivot.add(crown, brim);
    } else if (appearance.headgear === 'sunhat') {
      const strawMat = this.getMaterial(0xd9be8a, 0.86, 0.01);
      const ribbonMat = this.getMaterial(appearance.accentHex ?? 0xe46f5c, 0.78, 0.02);
      const crown = new THREE.Mesh(this.sunhatCrownGeo, strawMat);
      crown.position.set(0, 0.255, 0.002);
      const ribbon = new THREE.Mesh(this.sunhatCrownGeo, ribbonMat);
      ribbon.scale.set(1.04, 0.22, 1.04);
      ribbon.position.set(0, 0.222, 0.002);
      const brim = new THREE.Mesh(this.sunhatBrimGeo, strawMat);
      brim.position.set(0, 0.214, 0.004);
      brim.rotation.x = -0.06;
      const hair = new THREE.Mesh(this.hairShortGeo, hairMat);
      hair.position.set(0, 0.178, -0.004);
      hair.rotation.x = -0.2;
      headPivot.add(hair, crown, ribbon, brim);
    } else {
      const hair = new THREE.Mesh(this.hairShortGeo, hairMat);
      hair.position.set(0, 0.182, -0.004);
      hair.rotation.x = -0.18;
      headPivot.add(hair);

      if (appearance.headgear === 'ponytail') {
        const tail = new THREE.Mesh(this.ponytailGeo, hairMat);
        tail.position.set(0, 0.165, -0.105);
        tail.rotation.x = 0.22;
        headPivot.add(tail);
      }
    }

    // Arms (left = +X, right = -X)
    const armSleeveMat = appearance.isWetsuit ? topMat : skinMat;

    const leftShoulderPivot = new THREE.Group();
    leftShoulderPivot.position.set(0.205, 0.42, 0);
    torsoPivot.add(leftShoulderPivot);
    const leftUpperArm = new THREE.Mesh(this.upperArmGeo, armSleeveMat);
    leftUpperArm.position.set(0, -0.13, 0);
    leftShoulderPivot.add(leftUpperArm);

    const leftElbowPivot = new THREE.Group();
    leftElbowPivot.position.set(0, -0.26, 0);
    leftShoulderPivot.add(leftElbowPivot);
    const leftForearm = new THREE.Mesh(this.forearmGeo, skinMat);
    leftForearm.position.set(0, -0.135, 0);
    leftElbowPivot.add(leftForearm);

    const rightShoulderPivot = new THREE.Group();
    rightShoulderPivot.position.set(-0.205, 0.42, 0);
    torsoPivot.add(rightShoulderPivot);
    const rightUpperArm = new THREE.Mesh(this.upperArmGeo, armSleeveMat);
    rightUpperArm.position.set(0, -0.13, 0);
    rightShoulderPivot.add(rightUpperArm);

    const rightElbowPivot = new THREE.Group();
    rightElbowPivot.position.set(0, -0.26, 0);
    rightShoulderPivot.add(rightElbowPivot);
    const rightForearm = new THREE.Mesh(this.forearmGeo, skinMat);
    rightForearm.position.set(0, -0.135, 0);
    rightElbowPivot.add(rightForearm);

    // Optional tucked 3D surfboard under right arm
    if (appearance.surfboard) {
      const boardGeo = this.surfboardGeos.get(appearance.surfboard);
      if (boardGeo) {
        const boardMesh = new THREE.Mesh(boardGeo, this.surfboardMat);
        // Roll deck flat against right hip/ribcage, fin facing outward (-X), nose tilted gently up (+Z)
        boardMesh.position.set(-0.258, 0.14, 0.10);
        boardMesh.rotation.order = 'YXZ';
        boardMesh.rotation.z = -Math.PI * 0.46;
        boardMesh.rotation.x = -0.16;
        boardMesh.rotation.y = 0.04;
        torsoPivot.add(boardMesh);
      }
    }

    // Legs (left = +X, right = -X)
    const buildLeg = (sideX: number) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(sideX, 0, 0);
      pelvisGroup.add(hipPivot);

      const thighMesh = new THREE.Mesh(this.thighGeo, skinMat);
      thighMesh.position.set(0, -THIGH_LEN * 0.5, 0);
      hipPivot.add(thighMesh);

      if (!appearance.isSundress) {
        const shortsSleeve = new THREE.Mesh(this.shortsSleeveGeo, bottomMat);
        shortsSleeve.position.set(0, -0.115, 0);
        hipPivot.add(shortsSleeve);
      }

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -THIGH_LEN, 0);
      hipPivot.add(kneePivot);

      const calfMesh = new THREE.Mesh(this.calfGeo, skinMat);
      calfMesh.position.set(0, -(CALF_LEN - 0.03) * 0.5, 0);
      kneePivot.add(calfMesh);

      const footMesh = new THREE.Mesh(this.footGeo, shoeMat);
      // Bottom of foot strictly at y = -CALF_LEN (-0.470m) so sole sits flush on sand
      footMesh.position.set(0, -CALF_LEN + 0.026, 0.055);
      kneePivot.add(footMesh);

      return { hipPivot, kneePivot };
    };

    const leftLeg = buildLeg(0.095);
    const rightLeg = buildLeg(-0.095);

    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = false;
      }
    });

    this.rootGroup.add(root);
    const rig: BeachPersonRig = {
      root,
      pelvisGroup,
      torsoPivot,
      headPivot,
      leftShoulderPivot,
      leftElbowPivot,
      rightShoulderPivot,
      rightElbowPivot,
      leftHipPivot: leftLeg.hipPivot,
      leftKneePivot: leftLeg.kneePivot,
      rightHipPivot: rightLeg.hipPivot,
      rightKneePivot: rightLeg.kneePivot,
      heightScale: appearance.heightScale,
      hasSurfboard: Boolean(appearance.surfboard),
      worldX: 0,
      worldZ: 0,
      yaw: 0,
      separationX: 0,
      separationZ: 0,
      seed,
    };
    this.allRigs.push(rig);
    return rig;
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

    const partnerA = this.buildPersonRig(
      {
        heightScale: 1.03,
        skinHex: 0xc98a63,
        topHex: 0xf4f1e8,
        bottomHex: 0x1d405c,
        hairHex: 0x2e2119,
        shoeHex: 0xc8a472,
        accentHex: 0x1f7f8c,
        headgear: 'cap',
      },
      1.1
    );
    const partnerB = this.buildPersonRig(
      {
        heightScale: 0.97,
        skinHex: 0xdfa27a,
        topHex: 0xe66f58,
        bottomHex: 0xe66f58,
        hairHex: 0x4f301b,
        shoeHex: 0xd9be8a,
        accentHex: 0x1f7f8c,
        headgear: 'sunhat',
        isSundress: true,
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
    const walkerRig = this.buildPersonRig(
      {
        heightScale: 1.0,
        skinHex: 0x8c563a,
        topHex: 0xf2c852,
        bottomHex: 0x207b88,
        hairHex: 0x1a1615,
        shoeHex: 0x3b3d44,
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
    const joggerRig = this.buildPersonRig(
      {
        heightScale: 1.02,
        skinHex: 0xdca57c,
        topHex: 0x1a7f8c,
        bottomHex: 0x232a36,
        hairHex: 0x3a2617,
        shoeHex: 0xf2f0ea,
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
    const westWalkerRig = this.buildPersonRig(
      {
        heightScale: 0.99,
        skinHex: 0xc2835c,
        topHex: 0x203b58,
        bottomHex: 0xe8d9b8,
        hairHex: 0x221b17,
        shoeHex: 0x997950,
        accentHex: 0xe66f58,
        headgear: 'cap',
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
    const surfer1 = this.buildPersonRig(
      {
        heightScale: 1.04,
        skinHex: 0xcf916a,
        topHex: 0x262930,
        bottomHex: 0x1b7f8d,
        hairHex: 0x5c3c22,
        shoeHex: 0xc79d70,
        accentHex: 0x23a2b0,
        headgear: 'short_hair',
        isWetsuit: true,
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
    const surfer2 = this.buildPersonRig(
      {
        heightScale: 1.01,
        skinHex: 0x8f593c,
        topHex: 0x232830,
        bottomHex: 0xe6be4a,
        hairHex: 0x161414,
        shoeHex: 0x8f593c,
        accentHex: 0xd9563b,
        headgear: 'short_hair',
        isWetsuit: true,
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
    const surfer3 = this.buildPersonRig(
      {
        heightScale: 0.98,
        skinHex: 0xdba078,
        topHex: 0x1c536d,
        bottomHex: 0xea6d49,
        hairHex: 0x452b19,
        shoeHex: 0xdba078,
        accentHex: 0xf4f0e4,
        headgear: 'ponytail',
        isWetsuit: true,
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
    const playerAppearances: FigureAppearance[] = [
      {
        heightScale: 1.02,
        skinHex: 0xc98a63,
        topHex: 0xe66b4c,
        bottomHex: 0x1f3a56,
        hairHex: 0x261a14,
        shoeHex: 0xf2efe8,
        headgear: 'short_hair',
      },
      {
        heightScale: 0.99,
        skinHex: 0x8b5538,
        topHex: 0xf4c74f,
        bottomHex: 0x232933,
        hairHex: 0x161414,
        shoeHex: 0x1e2025,
        accentHex: 0x1f7f8c,
        headgear: 'cap',
      },
      {
        heightScale: 1.03,
        skinHex: 0xdfa278,
        topHex: 0x1d8a96,
        bottomHex: 0xf3efe4,
        hairHex: 0x4b2e1b,
        shoeHex: 0xdfa278,
        headgear: 'short_hair',
      },
      {
        heightScale: 0.98,
        skinHex: 0xb8764f,
        topHex: 0xf4f0e6,
        bottomHex: 0x1d405c,
        hairHex: 0x231915,
        shoeHex: 0x303642,
        headgear: 'ponytail',
      },
    ];

    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2 + 0.18;
      const ax = SOCCER_CENTER_X + Math.cos(ang) * SOCCER_RING_RADIUS;
      const az = SOCCER_CENTER_Z + Math.sin(ang) * SOCCER_RING_RADIUS;
      const rig = this.buildPersonRig(playerAppearances[i], 12 + i * 1.7);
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
    this.soccerBallMesh.castShadow = true;
    this.soccerBallMesh.receiveShadow = false;
    this.rootGroup.add(this.soccerBallMesh);

    this.passFromIdx = 0;
    this.passToIdx = 2;
    this.beginNextSoccerPass();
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
        this.applyLocomotionPose(rig, phase, agent.isJogger ? 1.35 : 1.0, 0, agent.isJogger);

        // Couple occasionally turns head slightly toward partner
        if (agent.rigs.length === 2) {
          const glance = Math.sin(this.elapsedSec * 0.7 + rig.seed) * 0.16;
          rig.headPivot.rotation.y += (i === 0 ? -0.14 : 0.14) + glance;
        }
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

        const crossedPause =
          prevU < s.pauseU && s.progress >= s.pauseU;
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

      this.applyLocomotionPose(s.rig, s.stridePhase, 1 - s.gazeBlend, s.gazeBlend, false);
    }
  }

  private updateSoccer(dt: number): void {
    this.passTimer += dt;
    if (this.passTimer >= this.passDuration) {
      const kickerIdx = this.passToIdx;
      this.soccerPlayers[kickerIdx].kickTimer = 0.46;

      // Pick next target player (not self)
      this.passSeed = (this.passSeed * 1664525 + 1013904223) >>> 0;
      const step = 1 + (this.passSeed % 3); // 1, 2, or 3 -> adjacent or diagonal
      this.passFromIdx = kickerIdx;
      this.passToIdx = (kickerIdx + step) % 4;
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
        targetX = THREE.MathUtils.lerp(p.anchorX, this.passEnd.x - (this.passEnd.x - SOCCER_CENTER_X) * 0.08, approach * 0.65);
        targetZ = THREE.MathUtils.lerp(p.anchorZ, this.passEnd.z - (this.passEnd.z - SOCCER_CENTER_Z) * 0.08, approach * 0.65);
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

  private applyLocomotionPose(
    rig: BeachPersonRig,
    phase: number,
    moveBlend: number,
    gazeBlend: number,
    isJogger: boolean
  ): void {
    const sinP = Math.sin(phase);
    const cosP = Math.cos(phase);

    const hipAmp = (isJogger ? 0.46 : 0.34) * moveBlend;
    const kneeAmp = (isJogger ? 0.72 : 0.44) * moveBlend;

    // Legs (negative rotation.x swings forward +Z, positive rotation.x bends knee backward -Z)
    const leftHipRx = -hipAmp * sinP + 0.04 * gazeBlend;
    const rightHipRx = hipAmp * sinP - 0.04 * gazeBlend;

    const leftSwing = Math.max(0, cosP);
    const rightSwing = Math.max(0, -cosP);
    const leftKneeRx = (kneeAmp * leftSwing + 0.06 * moveBlend) * (1 - gazeBlend);
    const rightKneeRx = (kneeAmp * rightSwing + 0.06 * moveBlend) * (1 - gazeBlend);

    rig.leftHipPivot.rotation.x = leftHipRx;
    rig.leftHipPivot.rotation.z = 0.03 * gazeBlend;
    rig.leftKneePivot.rotation.x = leftKneeRx;

    rig.rightHipPivot.rotation.x = rightHipRx;
    rig.rightHipPivot.rotation.z = -0.03 * gazeBlend;
    rig.rightKneePivot.rotation.x = rightKneeRx;

    // Exact planted-foot (heel/toe) ground constraint in pelvis local Y
    const leftRelY = computeFootMinRelY(leftHipRx, leftKneeRx);
    const rightRelY = computeFootMinRelY(rightHipRx, rightKneeRx);
    rig.pelvisGroup.position.y = -Math.min(leftRelY, rightRelY);

    // Natural counter-rotation & subtle torso sway (positive torso rotation.x leans forward +Z)
    rig.torsoPivot.rotation.x = (isJogger ? 0.14 : 0.03) * moveBlend + 0.02 * Math.sin(this.elapsedSec * 1.4 + rig.seed) * gazeBlend;
    rig.torsoPivot.rotation.y = -0.10 * moveBlend * sinP;
    rig.torsoPivot.rotation.z = 0.035 * moveBlend * cosP;

    // Head scanning out toward waves during surfer pause or relaxed coastal glance while strolling
    rig.headPivot.rotation.y =
      gazeBlend > 0.1
        ? 0.28 * Math.sin(this.elapsedSec * 0.65 + rig.seed) * gazeBlend
        : 0.08 * Math.sin(this.elapsedSec * 0.9 + rig.seed) * moveBlend;
    rig.headPivot.rotation.x = -0.04 * gazeBlend + (isJogger ? -0.06 : 0.0);

    // Arms
    const armAmp = (isJogger ? 0.65 : 0.30) * moveBlend;
    rig.leftShoulderPivot.rotation.x = armAmp * sinP;
    rig.leftShoulderPivot.rotation.z = 0.07 + 0.03 * moveBlend;
    rig.leftElbowPivot.rotation.x = isJogger ? -1.25 : -0.18 - 0.12 * Math.max(0, -sinP) * moveBlend;

    if (rig.hasSurfboard) {
      // Right arm securely cradles surfboard tucked under right ribcage/hip
      const bounce = 0.025 * cosP * moveBlend;
      rig.rightShoulderPivot.rotation.z = -0.25 + bounce;
      rig.rightShoulderPivot.rotation.x = 0.08 + 0.04 * sinP * moveBlend;
      rig.rightElbowPivot.rotation.x = -1.26;
      rig.rightElbowPivot.rotation.z = 0.20;
    } else {
      rig.rightShoulderPivot.rotation.x = -armAmp * sinP;
      rig.rightShoulderPivot.rotation.z = -0.07 - 0.03 * moveBlend;
      rig.rightElbowPivot.rotation.x = isJogger ? -1.25 : -0.18 - 0.12 * Math.max(0, sinP) * moveBlend;
      rig.rightElbowPivot.rotation.z = 0;
    }
  }

  private applySoccerPose(
    rig: BeachPersonRig,
    idlePhase: number,
    windUp: number,
    kickTimer: number
  ): void {
    const toeBounce = Math.sin(idlePhase);
    let rightHipRx = -0.05 + 0.04 * toeBounce;
    let rightKneeRx = 0.12 + 0.06 * (0.5 + 0.5 * toeBounce);
    let leftHipRx = 0.05 - 0.03 * toeBounce;
    let leftKneeRx = 0.10 + 0.06 * (0.5 - 0.5 * toeBounce);
    let torsoRx = 0.06;
    let torsoRy = 0.0;
    let leftArmRx = -0.22 + 0.08 * toeBounce;
    let rightArmRx = -0.18 - 0.08 * toeBounce;

    if (kickTimer > 0) {
      // Crisp kick follow-through (0.46s -> 0.0s)
      const k = 1 - kickTimer / 0.46;
      const swing = k < 0.36 ? Math.sin((k / 0.36) * Math.PI * 0.5) : Math.cos(((k - 0.36) / 0.64) * Math.PI * 0.5);
      rightHipRx = THREE.MathUtils.lerp(rightHipRx, -0.86, swing);
      rightKneeRx = THREE.MathUtils.lerp(rightKneeRx, 0.10, swing);
      leftHipRx = 0.14 * swing;
      leftKneeRx = 0.22 * swing;
      torsoRx = -0.12 * swing;
      torsoRy = -0.24 * swing;
      leftArmRx = -0.68 * swing;
      rightArmRx = 0.48 * swing;
    } else if (windUp > 0.01) {
      rightHipRx = THREE.MathUtils.lerp(rightHipRx, 0.44, windUp);
      rightKneeRx = THREE.MathUtils.lerp(rightKneeRx, 0.68, windUp);
      leftHipRx = -0.12 * windUp;
      leftKneeRx = 0.20 * windUp;
      torsoRx = 0.10 * windUp;
      leftArmRx = -0.35 * windUp;
      rightArmRx = 0.28 * windUp;
    }

    rig.leftHipPivot.rotation.x = leftHipRx;
    rig.leftHipPivot.rotation.z = 0.06;
    rig.leftKneePivot.rotation.x = leftKneeRx;

    rig.rightHipPivot.rotation.x = rightHipRx;
    rig.rightHipPivot.rotation.z = -0.06;
    rig.rightKneePivot.rotation.x = rightKneeRx;

    const leftRelY = computeFootMinRelY(leftHipRx, leftKneeRx);
    const rightRelY = computeFootMinRelY(rightHipRx, rightKneeRx);
    rig.pelvisGroup.position.y = -Math.min(leftRelY, rightRelY);

    rig.torsoPivot.rotation.x = torsoRx;
    rig.torsoPivot.rotation.y = torsoRy;
    rig.torsoPivot.rotation.z = 0;
    rig.headPivot.rotation.x = 0.10;
    rig.headPivot.rotation.y = 0;

    rig.leftShoulderPivot.rotation.x = leftArmRx;
    rig.leftShoulderPivot.rotation.z = 0.18;
    rig.leftElbowPivot.rotation.x = -0.62;

    rig.rightShoulderPivot.rotation.x = rightArmRx;
    rig.rightShoulderPivot.rotation.z = -0.18;
    rig.rightElbowPivot.rotation.x = -0.58;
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

    // Apply final world coordinates & exact sand elevation to every figure
    for (let i = 0; i < this.allRigs.length; i++) {
      const rig = this.allRigs[i];
      const fx = rig.worldX + rig.separationX;
      const fz = THREE.MathUtils.clamp(rig.worldZ + rig.separationZ, -40, 27.85);
      const fy = samplePacificaBeachY(fx, fz);

      rig.root.position.set(fx, fy, fz);
      rig.root.rotation.y = rig.yaw;
    }
  }
}
