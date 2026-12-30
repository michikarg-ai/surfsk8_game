import * as THREE from 'three';
import { mergeRigid } from '../render/mergeRigid';
import { SurfHUD } from '../ui/SurfHUD';
import { SurfAudio } from '../audio/SurfAudio';
import { ParkSurface } from '../physics/ParkSurface';
import { track } from '@vercel/analytics';
import { t } from '../i18n/i18n';
import { roadToWorld } from './FarolRoad';

export interface PretzelConfig {
  id: number;
  name: string;
  position: THREE.Vector3;
}

interface BurstParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
}

interface PretzelItem {
  id: number;
  name: string;
  basePos: THREE.Vector3;
  container: THREE.Group;
  mesh: THREE.Object3D;
  glowRing: THREE.Mesh;
  ringMaterial: THREE.MeshBasicMaterial;
  collected: boolean;
  popping: boolean;
  popTimer: number;
}

interface TacoAssets {
  shellGeo: THREE.BufferGeometry;
  shellMat: THREE.MeshStandardMaterial;
  beefGeo: THREE.BufferGeometry;
  beefMat: THREE.MeshStandardMaterial;
  lettuceGeo: THREE.BufferGeometry;
  lettuceDarkMat: THREE.MeshStandardMaterial;
  lettuceBrightMat: THREE.MeshStandardMaterial;
  tomatoGeo: THREE.BufferGeometry;
  tomatoMat: THREE.MeshStandardMaterial;
  cheeseGeo: THREE.BufferGeometry;
  cheeseMat: THREE.MeshStandardMaterial;
  cremaGeo: THREE.BufferGeometry;
  cremaMat: THREE.MeshStandardMaterial;
}

interface CassetteAssets {
  shellGeo: THREE.BoxGeometry;
  shellMat: THREE.MeshStandardMaterial;
  bridgeGeo: THREE.BoxGeometry;
  bridgeMat: THREE.MeshStandardMaterial;
  labelGeo: THREE.PlaneGeometry;
  labelMat: THREE.MeshStandardMaterial;
  windowGeo: THREE.BoxGeometry;
  windowMat: THREE.MeshStandardMaterial;
  tapeSpoolGeo: THREE.CylinderGeometry;
  tapeSpoolMat: THREE.MeshStandardMaterial;
  reelHubGeo: THREE.CylinderGeometry;
  reelHubMat: THREE.MeshStandardMaterial;
  screwGeo: THREE.CylinderGeometry;
  screwMat: THREE.MeshStandardMaterial;
}

interface SurfFinAssets {
  bladeGeo: THREE.ExtrudeGeometry;
  bladeMat: THREE.MeshStandardMaterial;
  stripeGeo: THREE.BoxGeometry;
  stripeMat: THREE.MeshStandardMaterial;
  baseGeo: THREE.BoxGeometry;
  baseMat: THREE.MeshStandardMaterial;
}

type CollectibleTheme = 'pretzel' | 'taco' | 'tape' | 'fin';

export class PretzelCollectibles {
  public readonly group = new THREE.Group();
  private items: PretzelItem[] = [];

  // Zero-allocation particle pool via single InstancedMesh
  private static readonly MAX_BURST_PARTICLES = 64;
  private burstMesh: THREE.InstancedMesh;
  private burstParticles: BurstParticle[] = [];
  private dummyObj = new THREE.Object3D();

  private pretzelGeometry: THREE.BufferGeometry;
  private pretzelMaterial: THREE.MeshStandardMaterial;
  private saltGeometry: THREE.BoxGeometry;
  private saltMaterial: THREE.MeshStandardMaterial;
  private tacoAssets: TacoAssets | null = null;
  private cassetteAssets: CassetteAssets | null = null;
  private surfFinAssets: SurfFinAssets | null = null;
  private collectibleTheme: CollectibleTheme = 'pretzel';
  private ringGeometry: THREE.TorusGeometry;
  private particleGeometry: THREE.IcosahedronGeometry;
  private particleMaterial: THREE.MeshBasicMaterial;

  public static readonly PRETZEL_SCALE = 0.42;
  private static readonly POP_DURATION = 0.38;

  public collectedCount = 0;
  public readonly totalCount = 5;

  private static readonly IM_GEFILDE_SPOTS: readonly PretzelConfig[] = [
    { id: 1, name: 'Hohe Cradle-Wand', position: new THREE.Vector3(-6.4, 3.15, -15.4) },
    { id: 2, name: 'Sunset Palm Mural Wall', position: new THREE.Vector3(23.2, 1.65, 2.7) },
    { id: 3, name: 'Vulkan-Dome', position: new THREE.Vector3(6.8, 2.30, -1.2) },
    { id: 4, name: 'Spine-Roller', position: new THREE.Vector3(-4.0, 2.25, -6.0) },
    { id: 5, name: 'SE Deep Bowl', position: new THREE.Vector3(12.8, 3.10, 21.8) },
  ];

  /** Road coordinates of the Farol road: x = metres sideways, z = metres along (see FarolRoad.ts). */
  private static readonly NAZARE_SPOTS_XZ: ReadonlyArray<{
    id: number;
    name: string;
    x: number;
    z: number;
    yOffset?: number;
  }> = [
    { id: 1, name: 'Upper East Quarterpipe', x: 7.8, z: -91.0, yOffset: 0.78 },
    { id: 2, name: 'Upper West Quarterpipe', x: -7.8, z: -77.0, yOffset: 0.78 },
    { id: 3, name: 'Mid-Hill Surf Van Kicker', x: 7.0, z: -36.0, yOffset: 0.75 },
    { id: 4, name: 'Lower West Quarterpipe', x: -7.8, z: 0.0, yOffset: 0.78 },
    { id: 5, name: 'Forte de São Miguel Bowl', x: 0.0, z: 45.2, yOffset: 0.80 },
  ];

  private static readonly DOGTOWN_SPOTS_XZ: ReadonlyArray<{
    id: number;
    name: string;
    x: number;
    z: number;
    yOffset?: number;
  }> = [
    { id: 1, name: 'Deep-End Pool Coping', x: -11.3, z: 0.5, yOffset: 0.72 },
    { id: 2, name: 'Waterfall Transition', x: 0.4, z: 1.7, yOffset: 0.78 },
    { id: 3, name: 'Redwood Picnic Table', x: -3.2, z: -12.6, yOffset: 0.72 },
    { id: 4, name: 'DIY Plywood Kicker', x: -13.2, z: -10.5, yOffset: 0.78 },
    { id: 5, name: 'Porch Roll-In', x: 6.4, z: -15.5, yOffset: 0.72 },
  ];

  private static readonly PACIFICA_SPOTS_XZ: ReadonlyArray<{
    id: number;
    name: string;
    x: number;
    z: number;
    yOffset?: number;
  }> = [
    { id: 1, name: 'East Big Wave Wall', x: 28.3, z: 2.2, yOffset: 0.72 },
    { id: 2, name: 'Entry Roll-In Pool', x: 14.0, z: -7.2, yOffset: 0.72 },
    { id: 3, name: 'Deep End (-3.1m)', x: -18.6, z: 4.4, yOffset: 0.72 },
    { id: 4, name: 'Pumptrack East Berm', x: 23.5, z: -33.75, yOffset: 0.72 },
    { id: 5, name: 'Long Mini-Ramp', x: 0.0, z: -54.5, yOffset: 0.72 },
  ];

  constructor(
    private scene: THREE.Scene,
    private hud: SurfHUD,
    private audio: SurfAudio
  ) {
    this.pretzelGeometry = this.buildPretzelGeometry();
    this.pretzelMaterial = new THREE.MeshStandardMaterial({
      color: 0x9c4e0e, // Warm Bavarian baked lye crust
      roughness: 0.32,
      metalness: 0.06,
      emissive: 0x4a2202,
      emissiveIntensity: 0.32,
    });

    this.saltGeometry = new THREE.BoxGeometry(0.016, 0.016, 0.016);
    this.saltMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.1,
      metalness: 0.1,
    });

    this.ringGeometry = new THREE.TorusGeometry(0.38, 0.012, 8, 36);

    // Pre-allocated particle system: 1 single draw call, zero runtime allocations
    this.particleGeometry = new THREE.IcosahedronGeometry(0.045, 1);
    this.particleMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });

    this.burstMesh = new THREE.InstancedMesh(
      this.particleGeometry,
      this.particleMaterial,
      PretzelCollectibles.MAX_BURST_PARTICLES
    );
    this.burstMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.burstMesh.frustumCulled = false;

    // Initialize particle pool matrices hidden (scale 0)
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.position.set(0, -9999, 0);
    this.dummyObj.updateMatrix();

    for (let i = 0; i < PretzelCollectibles.MAX_BURST_PARTICLES; i++) {
      this.burstMesh.setMatrixAt(i, this.dummyObj.matrix);
      this.burstParticles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1.0,
        baseScale: 1.0,
      });
    }
    this.burstMesh.instanceMatrix.needsUpdate = true;

    this.group.name = 'PretzelCollectibles';
    this.group.add(this.burstMesh);
    this.scene.add(this.group);

    this.spawnPretzels();
  }

  /**
   * Generates a 3D Bavarian Pretzel TubeGeometry with authentic knot and loops.
   */
  private buildPretzelGeometry(): THREE.BufferGeometry {
    const pts = [
      new THREE.Vector3(0, -0.42, 0),
      new THREE.Vector3(0.35, -0.39, 0),
      new THREE.Vector3(0.58, -0.20, 0),
      new THREE.Vector3(0.64, 0.08, 0),
      new THREE.Vector3(0.52, 0.36, 0),
      new THREE.Vector3(0.32, 0.45, 0),
      new THREE.Vector3(0.14, 0.33, 0.025),
      new THREE.Vector3(0.05, 0.14, 0.035),
      new THREE.Vector3(-0.05, 0.02, 0.025),
      new THREE.Vector3(-0.18, -0.10, 0.015),
      new THREE.Vector3(-0.32, -0.25, 0.005),
      new THREE.Vector3(-0.20, -0.41, 0),
      new THREE.Vector3(0.20, -0.41, 0),
      new THREE.Vector3(0.32, -0.25, -0.005),
      new THREE.Vector3(0.18, -0.10, -0.015),
      new THREE.Vector3(0.05, 0.02, -0.025),
      new THREE.Vector3(-0.05, 0.14, -0.035),
      new THREE.Vector3(-0.14, 0.33, -0.025),
      new THREE.Vector3(-0.32, 0.45, 0),
      new THREE.Vector3(-0.52, 0.36, 0),
      new THREE.Vector3(-0.64, 0.08, 0),
      new THREE.Vector3(-0.58, -0.20, 0),
      new THREE.Vector3(-0.35, -0.39, 0),
    ];
    const curve = new THREE.CatmullRomCurve3(pts, true);
    // Tube radius 0.055, 96 segments along curve
    const geo = new THREE.TubeGeometry(curve, 96, 0.058, 12, true);
    geo.computeVertexNormals();
    return geo;
  }

  /** One joined model per theme; the pick-ups are clones that share its geometry and materials. */
  private readonly models = new Map<CollectibleTheme, THREE.Object3D>();

  private modelOf(theme: CollectibleTheme): THREE.Object3D {
    let model = this.models.get(theme);
    if (!model) {
      const parts =
        theme === 'taco'
          ? this.buildTacoMesh()
          : theme === 'tape'
            ? this.buildCassetteMesh()
            : theme === 'fin'
              ? this.buildSurfFinMesh()
              : this.buildPretzelMesh();
      model = new THREE.Group();
      model.scale.copy(parts.scale);
      parts.scale.setScalar(1);
      model.add(parts);
      mergeRigid(model);
      this.models.set(theme, model);
    }
    return model.clone();
  }

  private buildPretzelMesh(): THREE.Mesh {
    const mesh = new THREE.Mesh(this.pretzelGeometry, this.pretzelMaterial);
    mesh.scale.set(
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE
    );
    mesh.castShadow = true;

    // Scatter coarse salt crystals on the top arch
    const saltGroup = new THREE.Group();
    const saltPositions = [
      new THREE.Vector3(-0.18, 0.28, 0.04),
      new THREE.Vector3(0.18, 0.28, -0.04),
      new THREE.Vector3(-0.32, 0.22, 0.03),
      new THREE.Vector3(0.32, 0.22, -0.03),
      new THREE.Vector3(0, -0.28, 0.04),
      new THREE.Vector3(-0.16, -0.26, 0.04),
      new THREE.Vector3(0.16, -0.26, 0.04),
      new THREE.Vector3(-0.25, -0.22, 0.03),
      new THREE.Vector3(0.25, -0.22, 0.03),
    ];
    for (const sp of saltPositions) {
      const salt = new THREE.Mesh(this.saltGeometry, this.saltMaterial);
      salt.position.copy(sp);
      salt.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      saltGroup.add(salt);
    }
    mesh.add(saltGroup);
    return mesh;
  }

  /**
   * Generates a thick, watertight folded U-shaped golden corn tortilla shell geometry.
   */
  private buildTacoShellGeometry(): THREE.BufferGeometry {
    const nu = 22;
    const ns = 14;
    const maxAngle = Math.PI * 0.44;
    const denom = 1 - Math.cos(maxAngle);
    const halfThickness = 0.019;

    const evalMidPoint = (u: number, s: number, target: THREE.Vector3): THREE.Vector3 => {
      const arch = Math.sqrt(Math.max(0.0025, 1 - u * u * 0.995));
      const x = u * 0.58;
      const ySpine = -0.30 + 0.14 * u * u;
      const shellHeight = 0.46 * arch;
      const shellHalfWidth = 0.27 * arch;
      const angle = s * maxAngle;
      const y = ySpine + shellHeight * ((1 - Math.cos(angle)) / denom);
      const z = shellHalfWidth * Math.sin(angle);
      return target.set(x, y, z);
    };

    const cols = ns + 1;
    const rows = nu + 1;
    const surfaceCount = rows * cols;
    const positions = new Float32Array(surfaceCount * 2 * 3);

    const p0 = new THREE.Vector3();
    const pu = new THREE.Vector3();
    const ps = new THREE.Vector3();
    const du = new THREE.Vector3();
    const ds = new THREE.Vector3();
    const norm = new THREE.Vector3();
    const eps = 0.004;

    for (let i = 0; i <= nu; i++) {
      const u = -1 + 2 * (i / nu);
      const uPlus = Math.min(1, u + eps);
      const uMinus = Math.max(-1, u - eps);
      for (let j = 0; j <= ns; j++) {
        const s = -1 + 2 * (j / ns);
        const sPlus = Math.min(1, s + eps);
        const sMinus = Math.max(-1, s - eps);

        evalMidPoint(u, s, p0);
        evalMidPoint(uPlus, s, pu);
        evalMidPoint(uMinus, s, du);
        du.subVectors(pu, du);

        evalMidPoint(u, sPlus, ps);
        evalMidPoint(u, sMinus, ds);
        ds.subVectors(ps, ds);

        norm.crossVectors(du, ds);
        if (norm.lengthSq() < 1e-10) {
          norm.set(0, -1, 0);
        } else {
          norm.normalize();
        }

        const idx = i * cols + j;
        const outBase = idx * 3;
        positions[outBase] = p0.x + norm.x * halfThickness;
        positions[outBase + 1] = p0.y + norm.y * halfThickness;
        positions[outBase + 2] = p0.z + norm.z * halfThickness;

        const inBase = (surfaceCount + idx) * 3;
        positions[inBase] = p0.x - norm.x * halfThickness;
        positions[inBase + 1] = p0.y - norm.y * halfThickness;
        positions[inBase + 2] = p0.z - norm.z * halfThickness;
      }
    }

    const indices: number[] = [];
    const outerIdx = (i: number, j: number) => i * cols + j;
    const innerIdx = (i: number, j: number) => surfaceCount + i * cols + j;

    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < ns; j++) {
        // Outer shell faces
        const o00 = outerIdx(i, j);
        const o10 = outerIdx(i + 1, j);
        const o11 = outerIdx(i + 1, j + 1);
        const o01 = outerIdx(i, j + 1);
        indices.push(o00, o10, o11, o00, o11, o01);

        // Inner shell faces
        const i00 = innerIdx(i, j);
        const i10 = innerIdx(i + 1, j);
        const i11 = innerIdx(i + 1, j + 1);
        const i01 = innerIdx(i, j + 1);
        indices.push(i00, i11, i10, i00, i01, i11);
      }
    }

    // Stitch top rims (j = ns and j = 0)
    for (let i = 0; i < nu; i++) {
      const oA = outerIdx(i, ns);
      const oB = outerIdx(i + 1, ns);
      const iB = innerIdx(i + 1, ns);
      const iA = innerIdx(i, ns);
      indices.push(oA, oB, iB, oA, iB, iA);

      const o0A = outerIdx(i, 0);
      const o0B = outerIdx(i + 1, 0);
      const i0B = innerIdx(i + 1, 0);
      const i0A = innerIdx(i, 0);
      indices.push(o0A, i0B, o0B, o0A, i0A, i0B);
    }

    // Stitch end rims (i = nu and i = 0)
    for (let j = 0; j < ns; j++) {
      const oEA = outerIdx(nu, j);
      const oEB = outerIdx(nu, j + 1);
      const iEA = innerIdx(nu, j);
      const iEB = innerIdx(nu, j + 1);
      indices.push(oEA, iEA, iEB, oEA, iEB, oEB);

      const oSA = outerIdx(0, j);
      const oSB = outerIdx(0, j + 1);
      const iSA = innerIdx(0, j);
      const iSB = innerIdx(0, j + 1);
      indices.push(oSA, iSB, iSA, oSA, oSB, iSB);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private ensureTacoAssets(): TacoAssets {
    if (this.tacoAssets) return this.tacoAssets;

    this.tacoAssets = {
      shellGeo: this.buildTacoShellGeometry(),
      shellMat: new THREE.MeshStandardMaterial({
        color: 0xe8b343,
        roughness: 0.75,
        metalness: 0.04,
        emissive: 0x4d3006,
        emissiveIntensity: 0.25,
      }),
      beefGeo: new THREE.DodecahedronGeometry(0.088, 1),
      beefMat: new THREE.MeshStandardMaterial({
        color: 0x6e3b1f,
        roughness: 0.78,
        metalness: 0.03,
        emissive: 0x221006,
        emissiveIntensity: 0.18,
      }),
      lettuceGeo: new THREE.TorusGeometry(0.062, 0.017, 5, 10, Math.PI * 1.18),
      lettuceDarkMat: new THREE.MeshStandardMaterial({
        color: 0x4ca832,
        roughness: 0.55,
        metalness: 0.02,
        emissive: 0x12300a,
        emissiveIntensity: 0.16,
      }),
      lettuceBrightMat: new THREE.MeshStandardMaterial({
        color: 0x62bd44,
        roughness: 0.55,
        metalness: 0.02,
        emissive: 0x16380c,
        emissiveIntensity: 0.16,
      }),
      tomatoGeo: new THREE.BoxGeometry(0.066, 0.062, 0.066),
      tomatoMat: new THREE.MeshStandardMaterial({
        color: 0xd9342b,
        roughness: 0.35,
        metalness: 0.04,
        emissive: 0x3a0906,
        emissiveIntensity: 0.18,
      }),
      cheeseGeo: new THREE.BoxGeometry(0.115, 0.020, 0.024),
      cheeseMat: new THREE.MeshStandardMaterial({
        color: 0xf5be2c,
        roughness: 0.45,
        metalness: 0.04,
        emissive: 0x453205,
        emissiveIntensity: 0.18,
      }),
      cremaGeo: new THREE.SphereGeometry(0.046, 8, 6),
      cremaMat: new THREE.MeshStandardMaterial({
        color: 0xf5f2e6,
        roughness: 0.35,
        metalness: 0.02,
        emissive: 0x38362e,
        emissiveIntensity: 0.14,
      }),
    };
    return this.tacoAssets;
  }

  /**
   * Builds an appetizing 3D Golden-Crispy California Street Taco Group
   * (folded corn tortilla shell + carne asada, lettuce curls, salsa tomatoes, cheddar & crema).
   */
  private buildTacoMesh(): THREE.Group {
    const assets = this.ensureTacoAssets();
    const taco = new THREE.Group();
    taco.scale.set(
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE
    );

    // 1. Crispy golden corn tortilla U-shell
    const shell = new THREE.Mesh(assets.shellGeo, assets.shellMat);
    shell.castShadow = true;
    taco.add(shell);

    // 2. Seasoned carne asada / beef base nestled inside the shell
    const beefSpots: ReadonlyArray<[number, number, number, number]> = [
      [-0.36, -0.02, 0.01, 0.92],
      [-0.24, -0.04, -0.04, 1.05],
      [-0.12, -0.01, 0.04, 1.12],
      [0.0, -0.03, -0.02, 1.15],
      [0.13, -0.01, 0.03, 1.1],
      [0.25, -0.04, -0.03, 1.02],
      [0.37, -0.02, 0.01, 0.9],
    ];
    beefSpots.forEach(([x, y, z, s], idx) => {
      const beef = new THREE.Mesh(assets.beefGeo, assets.beefMat);
      beef.position.set(x, y, z);
      beef.scale.set(s * 1.15, s * 0.85, s);
      beef.rotation.set(idx * 0.7, idx * 1.1, idx * 0.5);
      taco.add(beef);
    });

    // 3. Vibrant shredded green lettuce curls peeking over the shell rim
    const lettuceSpots: ReadonlyArray<[number, number, number, number, number, number]> = [
      [-0.36, 0.10, -0.05, 0.4, 0.3, 0.2],
      [-0.28, 0.14, 0.08, -0.5, 1.1, -0.3],
      [-0.20, 0.13, -0.09, 0.6, -0.4, 0.4],
      [-0.12, 0.16, 0.06, -0.3, 0.8, 0.1],
      [-0.04, 0.15, -0.08, 0.5, 1.9, -0.2],
      [0.04, 0.17, 0.07, -0.4, 0.2, 0.5],
      [0.12, 0.15, -0.06, 0.3, -0.9, -0.3],
      [0.20, 0.16, 0.08, -0.6, 1.4, 0.2],
      [0.28, 0.13, -0.07, 0.4, 0.6, -0.4],
      [0.36, 0.10, 0.04, -0.3, -0.5, 0.3],
      [-0.08, 0.19, 0.0, 0.2, 1.2, 0.6],
      [0.10, 0.19, -0.01, -0.2, 2.2, -0.5],
    ];
    lettuceSpots.forEach(([x, y, z, rx, ry, rz], idx) => {
      const mat = idx % 2 === 0 ? assets.lettuceDarkMat : assets.lettuceBrightMat;
      const curl = new THREE.Mesh(assets.lettuceGeo, mat);
      curl.position.set(x, y, z);
      curl.rotation.set(rx, ry, rz);
      taco.add(curl);
    });

    // 4. Diced bright red salsa tomatoes
    const tomatoSpots: ReadonlyArray<[number, number, number, number]> = [
      [-0.29, 0.18, 0.04, 0.4],
      [-0.17, 0.21, -0.05, 1.1],
      [-0.06, 0.23, 0.07, 0.7],
      [0.05, 0.22, -0.06, 1.5],
      [0.16, 0.22, 0.05, 0.2],
      [0.27, 0.19, -0.03, 0.9],
      [0.0, 0.24, 0.01, 1.3],
    ];
    tomatoSpots.forEach(([x, y, z, rot], idx) => {
      const tomato = new THREE.Mesh(assets.tomatoGeo, assets.tomatoMat);
      tomato.position.set(x, y, z);
      tomato.rotation.set(rot, idx * 0.8, rot * 0.6);
      taco.add(tomato);
    });

    // 5. Shredded melted cheddar cheese ribbons
    const cheeseSpots: ReadonlyArray<[number, number, number, number]> = [
      [-0.26, 0.20, -0.02, 0.6],
      [-0.15, 0.22, 0.05, -0.8],
      [-0.05, 0.24, -0.04, 0.3],
      [0.04, 0.25, 0.04, -0.5],
      [0.14, 0.23, -0.04, 0.9],
      [0.24, 0.20, 0.02, -0.4],
      [-0.21, 0.17, 0.08, 1.1],
      [0.19, 0.18, -0.08, -1.0],
    ];
    cheeseSpots.forEach(([x, y, z, ry], idx) => {
      const cheese = new THREE.Mesh(assets.cheeseGeo, assets.cheeseMat);
      cheese.position.set(x, y, z);
      cheese.rotation.set((idx % 2 === 0 ? 1 : -1) * 0.25, ry, 0.12);
      taco.add(cheese);
    });

    // 6. Subtle lime/crema dollops on top
    const cremaSpots: ReadonlyArray<[number, number, number]> = [
      [-0.18, 0.25, 0.01],
      [0.02, 0.27, -0.01],
      [0.20, 0.24, 0.02],
    ];
    cremaSpots.forEach(([x, y, z]) => {
      const crema = new THREE.Mesh(assets.cremaGeo, assets.cremaMat);
      crema.position.set(x, y, z);
      crema.scale.set(1.25, 0.62, 1.08);
      taco.add(crema);
    });

    return taco;
  }

  private createCassetteLabelTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 320;
    const ctx = canvas.getContext('2d')!;

    // Warm vintage cream paper base
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(0, 0, 512, 320);

    // Classic 1970s California Sunset Orange / Amber / Teal stripes
    ctx.fillStyle = '#ea580c'; // Deep 70s Sunset Orange
    ctx.fillRect(0, 0, 512, 74);
    ctx.fillStyle = '#f59e0b'; // Warm Golden Amber
    ctx.fillRect(0, 74, 512, 40);
    ctx.fillStyle = '#0d9488'; // Retro 70s California Teal
    ctx.fillRect(0, 114, 512, 38);
    ctx.fillStyle = '#0f766e'; // Deeper Teal accent band
    ctx.fillRect(0, 268, 512, 52);

    // Subtle vintage border inset
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, 492, 300);

    // Crisp 70s Mixtape typography
    ctx.fillStyle = '#fffbeb';
    ctx.font = '900 40px "Barlow Condensed", "Impact", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText("DOGTOWN '75 MIX", 256, 39);

    ctx.fillStyle = '#1e293b';
    ctx.font = '800 22px "Barlow Condensed", sans-serif';
    ctx.fillText('SIDE A  •  C-90  •  Z-BOYS SESSIONS', 256, 95);

    ctx.fillStyle = '#fef3c7';
    ctx.font = '800 22px "Barlow Condensed", sans-serif';
    ctx.fillText('HIGH BIAS  •  SANTA MONICA CA', 256, 294);

    // Dark recessed center window frame painted on label behind the 3D reels
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(104, 158, 304, 96);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 4;
    ctx.strokeRect(104, 158, 304, 96);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private getOrCreateCassetteAssets(): CassetteAssets {
    if (this.cassetteAssets) return this.cassetteAssets;

    const labelTex = this.createCassetteLabelTexture();

    const shellGeo = new THREE.BoxGeometry(1.24, 0.78, 0.17);
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0x1e2430, // Classic dark graphite 70s cassette housing
      roughness: 0.36,
      metalness: 0.14,
      emissive: 0x1a1208,
      emissiveIntensity: 0.25,
    });

    const bridgeGeo = new THREE.BoxGeometry(0.76, 0.14, 0.21);
    const bridgeMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.42,
      metalness: 0.2,
    });

    const labelGeo = new THREE.PlaneGeometry(1.10, 0.60);
    const labelMat = new THREE.MeshStandardMaterial({
      map: labelTex,
      roughness: 0.48,
      metalness: 0.04,
      emissive: 0xf59e0b,
      emissiveMap: labelTex,
      emissiveIntensity: 0.32,
    });

    const windowGeo = new THREE.BoxGeometry(0.62, 0.22, 0.195);
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x0b1120,
      roughness: 0.16,
      metalness: 0.35,
    });

    const tapeSpoolGeo = new THREE.CylinderGeometry(0.115, 0.115, 0.205, 18);
    tapeSpoolGeo.rotateX(Math.PI / 2);
    const tapeSpoolMat = new THREE.MeshStandardMaterial({
      color: 0x3b1f0e, // Dark magnetic oxide tape wound on spool
      roughness: 0.35,
      metalness: 0.25,
    });

    const reelHubGeo = new THREE.CylinderGeometry(0.062, 0.062, 0.225, 12);
    reelHubGeo.rotateX(Math.PI / 2);
    const reelHubMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc, // Crisp white 6-tooth reel hub
      roughness: 0.28,
      metalness: 0.12,
      emissive: 0xfff7ed,
      emissiveIntensity: 0.22,
    });

    const screwGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.19, 10);
    screwGeo.rotateX(Math.PI / 2);
    const screwMat = new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      roughness: 0.25,
      metalness: 0.85,
    });

    this.cassetteAssets = {
      shellGeo,
      shellMat,
      bridgeGeo,
      bridgeMat,
      labelGeo,
      labelMat,
      windowGeo,
      windowMat,
      tapeSpoolGeo,
      tapeSpoolMat,
      reelHubGeo,
      reelHubMat,
      screwGeo,
      screwMat,
    };
    return this.cassetteAssets;
  }

  private buildCassetteMesh(): THREE.Group {
    const assets = this.getOrCreateCassetteAssets();
    const cassette = new THREE.Group();
    cassette.scale.set(
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE
    );

    // 1. Main dark retro cassette housing
    const shell = new THREE.Mesh(assets.shellGeo, assets.shellMat);
    shell.castShadow = true;
    cassette.add(shell);

    // 2. Raised bottom magnetic tape-head bridge
    const bridge = new THREE.Mesh(assets.bridgeGeo, assets.bridgeMat);
    bridge.position.set(0, -0.32, 0);
    cassette.add(bridge);

    // 3. Vibrant 1970s Orange & Teal paper labels on both front (+Z) and back (-Z)
    const frontLabel = new THREE.Mesh(assets.labelGeo, assets.labelMat);
    frontLabel.position.set(0, 0.04, 0.088);
    cassette.add(frontLabel);

    const backLabel = new THREE.Mesh(assets.labelGeo, assets.labelMat);
    backLabel.position.set(0, 0.04, -0.088);
    backLabel.rotation.y = Math.PI;
    cassette.add(backLabel);

    // 4. Center tape window & twin reels visible from both sides
    const win = new THREE.Mesh(assets.windowGeo, assets.windowMat);
    win.position.set(0, -0.02, 0);
    cassette.add(win);

    for (const rx of [-0.21, 0.21]) {
      const spool = new THREE.Mesh(assets.tapeSpoolGeo, assets.tapeSpoolMat);
      spool.position.set(rx, -0.02, 0);
      cassette.add(spool);

      const hub = new THREE.Mesh(assets.reelHubGeo, assets.reelHubMat);
      hub.position.set(rx, -0.02, 0);
      cassette.add(hub);
    }

    // 5. Four tiny chrome corner screws
    const corners: ReadonlyArray<[number, number]> = [
      [-0.55, 0.32],
      [0.55, 0.32],
      [-0.55, -0.32],
      [0.55, -0.32],
    ];
    for (const [cx, cy] of corners) {
      const screw = new THREE.Mesh(assets.screwGeo, assets.screwMat);
      screw.position.set(cx, cy, 0);
      cassette.add(screw);
    }

    return cassette;
  }

  private getOrCreateSurfFinAssets(): SurfFinAssets {
    if (this.surfFinAssets) return this.surfFinAssets;

    // Iconic swept-back Nazaré Big-Wave Single Surf Fin silhouette
    const shape = new THREE.Shape();
    shape.moveTo(-0.46, -0.45); // Front base
    shape.quadraticCurveTo(-0.34, 0.18, 0.08, 0.56); // Swept leading edge to tip
    shape.quadraticCurveTo(0.42, 0.72, 0.54, 0.58); // Rounded big-wave tip
    shape.quadraticCurveTo(0.32, 0.20, 0.24, -0.18); // Concave trailing edge
    shape.quadraticCurveTo(0.22, -0.36, 0.34, -0.45); // Trailing base flare
    shape.lineTo(-0.46, -0.45);

    const bladeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.09,
      bevelEnabled: true,
      bevelThickness: 0.035,
      bevelSize: 0.032,
      bevelSegments: 3,
    });
    bladeGeo.center();

    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0x0ec5d0, // Luminous Atlantic turquoise-emerald resin
      roughness: 0.18,
      metalness: 0.16,
      emissive: new THREE.Color(0x067f8c),
      emissiveIntensity: 0.42,
    });

    const stripeGeo = new THREE.BoxGeometry(0.14, 0.76, 0.175);
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xe62418, // Farol da Nazaré iconic lighthouse crimson stripe
      roughness: 0.24,
      metalness: 0.08,
      emissive: new THREE.Color(0x8c120a),
      emissiveIntensity: 0.32,
    });

    const baseGeo = new THREE.BoxGeometry(0.86, 0.14, 0.18);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0xf5c542, // Brushed gold trophy fin-box base
      roughness: 0.24,
      metalness: 0.65,
      emissive: new THREE.Color(0x8a6408),
      emissiveIntensity: 0.25,
    });

    this.surfFinAssets = {
      bladeGeo,
      bladeMat,
      stripeGeo,
      stripeMat,
      baseGeo,
      baseMat,
    };
    return this.surfFinAssets;
  }

  private buildSurfFinMesh(): THREE.Group {
    const assets = this.getOrCreateSurfFinAssets();
    const fin = new THREE.Group();
    fin.scale.set(
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE,
      PretzelCollectibles.PRETZEL_SCALE
    );

    const blade = new THREE.Mesh(assets.bladeGeo, assets.bladeMat);
    blade.castShadow = true;
    fin.add(blade);

    const stripe = new THREE.Mesh(assets.stripeGeo, assets.stripeMat);
    stripe.position.set(0.02, 0.02, 0);
    stripe.rotation.z = -0.34;
    fin.add(stripe);

    const base = new THREE.Mesh(assets.baseGeo, assets.baseMat);
    base.position.set(-0.04, -0.54, 0);
    fin.add(base);

    return fin;
  }

  private spawnPretzels(): void {
    const configs = PretzelCollectibles.IM_GEFILDE_SPOTS;

    for (const cfg of configs) {
      const container = new THREE.Group();
      container.position.copy(cfg.position);

      // 1. Pretzel Mesh (compact, authentic Bavarian size)
      const mesh = this.modelOf('pretzel');
      container.add(mesh);

      // 2. Glowing Pickup Halo / Ring sized to the pretzel (NO PointLight!)
      // PointLights cause synchronous Three.js WebGL shader recompiles when toggled.
      // Emissive materials + additive halo give a brilliant glow without any shader recompile hitch.
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const glowRing = new THREE.Mesh(this.ringGeometry, ringMaterial);
      glowRing.rotation.x = Math.PI / 2;
      container.add(glowRing);

      this.group.add(container);

      this.items.push({
        id: cfg.id,
        name: cfg.name,
        basePos: cfg.position.clone(),
        container,
        mesh,
        glowRing,
        ringMaterial,
        collected: false,
        popping: false,
        popTimer: 0,
      });
    }

    this.hud.updatePretzelCount(this.collectedCount, this.totalCount);
  }

  public update(dt: number, skaterPos: THREE.Vector3): void {
    const time = performance.now() * 0.001;

    for (const item of this.items) {
      if (item.collected && !item.popping) continue;

      if (item.popping) {
        item.popTimer += dt;
        const progress = item.popTimer / PretzelCollectibles.POP_DURATION;
        if (progress >= 1.0) {
          item.popping = false;
          item.mesh.visible = false;
          item.glowRing.visible = false;
        } else {
          // Zero-allocation, smooth celebratory pop animation:
          // 1. Gently lift upward
          item.mesh.position.y = progress * 1.5;
          // 2. Rapid spin
          item.mesh.rotation.y += dt * 14.0;
          // 3. Smooth expansion then collapse to 0
          const popScale = PretzelCollectibles.PRETZEL_SCALE * (1.0 + Math.sin(progress * Math.PI) * 0.35) * (1.0 - progress);
          item.mesh.scale.set(popScale, popScale, popScale);
          // 4. Halo ring expands and fades out smoothly
          const ringScale = 1.0 + progress * 2.4;
          item.glowRing.scale.set(ringScale, ringScale, ringScale);
          item.ringMaterial.opacity = Math.max(0, 0.65 * (1.0 - progress));
        }
        continue;
      }

      // Idle hover floating bob & gentle spin
      item.container.position.y = item.basePos.y + Math.sin(time * 2.8 + item.id * 1.2) * 0.07;
      item.mesh.rotation.y += dt * 1.6;
      item.glowRing.rotation.z += dt * 1.0;
      item.glowRing.scale.setScalar(1.0 + Math.sin(time * 3.5 + item.id) * 0.08);

      // Collision check with skater: tighter skill-based radius requiring high pump speed / air and accuracy
      const dx = skaterPos.x - item.container.position.x;
      const dz = skaterPos.z - item.container.position.z;
      const dy = item.container.position.y - skaterPos.y;
      const distXZ = Math.hypot(dx, dz);

      // Skateboard must reach within pretzel altitude (no ground roll skimming) and within range horizontally
      if (distXZ < 1.15 && dy >= -0.45 && dy <= 1.25) {
        this.collectItem(item);
      }
    }

    // Update active particle effects via InstancedMesh (zero GC, single draw call)
    this.updateParticles(dt);
  }

  private collectItem(item: PretzelItem): void {
    item.collected = true;
    item.popping = true;
    item.popTimer = 0;
    this.collectedCount++;
    const isAllCollected = this.collectedCount === this.totalCount;

    try {
      track('pretzel_collect', { count: this.collectedCount, all: isAllCollected });
    } catch {}

    // Spawn golden collection sparkles from pre-allocated object pool
    this.emitCollectBurst(item.container.position);

    // Audio feedback
    this.audio.playPretzelPickup(isAllCollected);

    if (isAllCollected) {
      // 500 bonus points for finding all 5 collectibles!
      this.hud.addBonusScore(50 + 500);
      const allKey =
        this.collectibleTheme === 'taco'
          ? 'taco.allBonus'
          : this.collectibleTheme === 'tape'
            ? 'tape.allBonus'
            : this.collectibleTheme === 'fin'
              ? 'fin.allBonus'
              : 'pretzel.allBonus';
      this.hud.showTrickBanner(t(allKey), true);
    } else {
      // 50 points per collectible
      this.hud.addBonusScore(50);
      const singleKey =
        this.collectibleTheme === 'taco'
          ? 'taco.single'
          : this.collectibleTheme === 'tape'
            ? 'tape.single'
            : this.collectibleTheme === 'fin'
              ? 'fin.single'
              : 'pretzel.single';
      this.hud.showTrickBanner(
        t(singleKey, {
          count: this.collectedCount,
          total: this.totalCount,
        }),
        false
      );
    }

    this.hud.updatePretzelCount(this.collectedCount, this.totalCount);
  }

  private emitCollectBurst(pos: THREE.Vector3): void {
    const countToEmit = 28;
    let emitted = 0;

    for (let i = 0; i < PretzelCollectibles.MAX_BURST_PARTICLES && emitted < countToEmit; i++) {
      const p = this.burstParticles[i];
      if (p.active) continue;

      p.active = true;
      p.pos.copy(pos);
      const angle = Math.random() * Math.PI * 2;
      const speed = 2.2 + Math.random() * 3.6;
      const up = 1.2 + Math.random() * 3.2;
      p.vel.set(
        Math.cos(angle) * speed,
        up,
        Math.sin(angle) * speed
      );
      p.life = 0;
      p.maxLife = 0.55 + Math.random() * 0.35;
      p.baseScale = 0.8 + Math.random() * 0.5;
      emitted++;
    }
  }

  private updateParticles(dt: number): void {
    let anyActive = false;

    for (let i = 0; i < PretzelCollectibles.MAX_BURST_PARTICLES; i++) {
      const p = this.burstParticles[i];
      if (!p.active) continue;

      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.dummyObj.scale.set(0, 0, 0);
        this.dummyObj.position.set(0, -9999, 0);
        this.dummyObj.updateMatrix();
        this.burstMesh.setMatrixAt(i, this.dummyObj.matrix);
        anyActive = true;
        continue;
      }

      anyActive = true;
      p.vel.y -= 9.8 * dt; // gravity
      p.pos.addScaledVector(p.vel, dt);

      const progress = p.life / p.maxLife;
      const s = Math.max(0, p.baseScale * (1.0 - progress));
      this.dummyObj.position.copy(p.pos);
      this.dummyObj.scale.set(s, s, s);
      this.dummyObj.updateMatrix();
      this.burstMesh.setMatrixAt(i, this.dummyObj.matrix);
    }

    if (anyActive) {
      this.burstMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private resetParticles(): void {
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.position.set(0, -9999, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < PretzelCollectibles.MAX_BURST_PARTICLES; i++) {
      this.burstParticles[i].active = false;
      this.burstMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.burstMesh.instanceMatrix.needsUpdate = true;
  }

  public setPark(parkId: string, parkSurface?: ParkSurface): void {
    const nextTheme: CollectibleTheme =
      parkId === 'pacifica_bowl'
        ? 'taco'
        : parkId === 'dogtown_pool'
          ? 'tape'
          : parkId === 'nazare_farol'
            ? 'fin'
            : 'pretzel';
    if (nextTheme !== this.collectibleTheme) {
      this.collectibleTheme = nextTheme;
      for (const item of this.items) {
        item.container.remove(item.mesh);
        const replacement = this.modelOf(nextTheme);
        item.container.add(replacement);
        item.mesh = replacement;
      }
    }

    if (nextTheme === 'taco') {
      PretzelCollectibles.PACIFICA_SPOTS_XZ.forEach((spot, idx) => {
        const item = this.items[idx];
        if (!item) return;
        const groundY = parkSurface ? parkSurface.sample(spot.x, spot.z).height : 0;
        item.name = spot.name;
        item.basePos.set(spot.x, groundY + (spot.yOffset ?? 0.65), spot.z);
        item.container.position.copy(item.basePos);
      });
    } else if (nextTheme === 'tape') {
      PretzelCollectibles.DOGTOWN_SPOTS_XZ.forEach((spot, idx) => {
        const item = this.items[idx];
        if (!item) return;
        const groundY = parkSurface ? parkSurface.sample(spot.x, spot.z).height : 0;
        item.name = spot.name;
        item.basePos.set(spot.x, groundY + (spot.yOffset ?? 0.72), spot.z);
        item.container.position.copy(item.basePos);
      });
    } else if (parkId === 'nazare_farol') {
      PretzelCollectibles.NAZARE_SPOTS_XZ.forEach((spot, idx) => {
        const item = this.items[idx];
        if (!item) return;
        const p = roadToWorld(spot.z, spot.x);
        const groundY = parkSurface ? parkSurface.sample(p.x, p.z).height : 0;
        item.name = spot.name;
        item.basePos.set(p.x, groundY + (spot.yOffset ?? 0.72), p.z);
        item.container.position.copy(item.basePos);
      });
    } else {
      PretzelCollectibles.IM_GEFILDE_SPOTS.forEach((cfg, idx) => {
        const item = this.items[idx];
        if (!item) return;
        item.name = cfg.name;
        item.basePos.copy(cfg.position);
        item.container.position.copy(item.basePos);
      });
    }
    this.hud.setParkTheme(parkId);
    this.reset();
  }

  public reset(): void {
    this.collectedCount = 0;
    for (const item of this.items) {
      item.collected = false;
      item.popping = false;
      item.popTimer = 0;
      item.mesh.visible = true;
      item.glowRing.visible = true;
      item.mesh.scale.set(
        PretzelCollectibles.PRETZEL_SCALE,
        PretzelCollectibles.PRETZEL_SCALE,
        PretzelCollectibles.PRETZEL_SCALE
      );
      item.mesh.position.set(0, 0, 0);
      item.mesh.rotation.set(0, 0, 0);
      item.ringMaterial.opacity = 0.65;
      item.glowRing.scale.set(1, 1, 1);
    }
    this.resetParticles();
    this.hud.updatePretzelCount(this.collectedCount, this.totalCount);
  }
}
