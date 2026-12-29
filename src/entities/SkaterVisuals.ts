import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SurfskateController } from '../physics/SurfskateController';
import { resolveAssetUrl } from '../utils/assetUrl';
import { ContactShadowState, SkaterContactShadow, SkaterSurfaceDetail } from './SkaterSurfaceDetail';
import {
  getBoardById,
  getSelectedBoardId,
  SurfBoardId,
  SurfBoardSpec,
} from '../config/SurfBoards';

type Side = 'Left' | 'Right';

export type SkaterCharacterId = 'classic' | 'santa';

// Board-local frame (glTF / three.js): +Z = nose, -X = the skater's facing (toe-side) edge, +Y = up.
const DECK_TOP = 0.162;
/** Default height of the ankle joint above the sole (re-measured from the model on load). */
const DEFAULT_ANKLE_HEIGHT = 0.126;
/** Regular stance foot positions on the deck (x across, z along the board; y set on load). */
const ANKLE_XZ: Record<Side, [number, number]> = {
  Left: [0.07, 0.17], // front foot toward the nose
  Right: [0.07, -0.21], // back foot over the tail
};
/** Toe angle of each foot (radians about the deck's up axis, + = toes toward the nose). */
const TOE_YAW: Record<Side, number> = { Left: 0.32, Right: 0.06 };
/** Default pelvis height above the board origin in the rest pose (re-measured on load). */
const DEFAULT_HIPS_REST_HEIGHT = 1.183;

/**
 * Logical bone names used by the posing code -> accepted names in the GLB.
 * Supports the MakeHuman/MPFB "game_engine" rig (CC0 skater) and Mixamo-style rigs.
 */
const BONE_ALIASES: Record<string, string[]> = {
  Hips: ['pelvis', 'Hips'],
  Spine: ['spine_01', 'Spine'],
  Spine1: ['spine_02', 'Spine1'],
  Spine2: ['spine_03', 'Spine2'],
  Neck: ['neck_01', 'Neck'],
  Head: ['head', 'Head'],
  LeftUpLeg: ['thigh_l', 'LeftUpLeg'],
  LeftLeg: ['calf_l', 'LeftLeg'],
  LeftFoot: ['foot_l', 'LeftFoot'],
  RightUpLeg: ['thigh_r', 'RightUpLeg'],
  RightLeg: ['calf_r', 'RightLeg'],
  RightFoot: ['foot_r', 'RightFoot'],
  LeftArm: ['upperarm_l', 'LeftArm'],
  LeftForeArm: ['lowerarm_l', 'LeftForeArm'],
  LeftHand: ['hand_l', 'LeftHand'],
  RightArm: ['upperarm_r', 'RightArm'],
  RightForeArm: ['lowerarm_r', 'RightForeArm'],
  RightHand: ['hand_r', 'RightHand'],
};

interface HairWindUniforms {
  uHairWind: THREE.IUniform<THREE.Vector3>;
  uHairTurnInertia: THREE.IUniform<THREE.Vector3>;
  uHairFlutter: THREE.IUniform<number>;
  uHairTime: THREE.IUniform<number>;
}

const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export class SkaterVisuals {
  public root = new THREE.Group();
  private modelRoot: THREE.Object3D | null = null;

  // Named rig nodes from `public/models/skater.glb`
  private boardGroup: THREE.Object3D | null = null;
  private deckMesh: THREE.Object3D | null = null;
  private frontTruckPivot: THREE.Object3D | null = null;
  private rearTruckPivot: THREE.Object3D | null = null;
  private wheels: THREE.Object3D[] = [];
  private baseFrontTruckZ = 0.25;
  private baseRearTruckZ = -0.25;

  // Custom unlockable board visuals & GPU resource caches
  private activeBoardSpec: SurfBoardSpec = getBoardById(getSelectedBoardId());
  private deckTextureCache = new Map<SurfBoardId, THREE.CanvasTexture>();
  private deckMaterialCache = new Map<SurfBoardId, THREE.MeshStandardMaterial>();
  private wheelMaterialClones: THREE.MeshStandardMaterial[] = [];
  private activeWheelMat: THREE.MeshStandardMaterial | null = null;

  // Skeleton of the rigged human (Mixamo-style bone names)
  private bones: Record<string, THREE.Bone> = {};
  private restQuat = new Map<THREE.Bone, THREE.Quaternion>();
  private restPos = new Map<THREE.Bone, THREE.Vector3>();
  private legLengths: Record<Side, { upper: number; lower: number }> = {
    Left: { upper: 0.46, lower: 0.44 },
    Right: { upper: 0.46, lower: 0.44 },
  };
  private armLengths: Record<Side, { upper: number; lower: number }> = {
    Left: { upper: 0.28, lower: 0.26 },
    Right: { upper: 0.28, lower: 0.26 },
  };
  private rightFingerBones: THREE.Bone[] = [];
  private footRestInDeck: Record<Side, THREE.Quaternion> = {
    Left: new THREE.Quaternion(),
    Right: new THREE.Quaternion(),
  };
  private hasSkeleton = false;
  private hipsRestHeight = DEFAULT_HIPS_REST_HEIGHT;
  private ankleTargets: Record<Side, THREE.Vector3> = {
    Left: new THREE.Vector3(ANKLE_XZ.Left[0], DECK_TOP + DEFAULT_ANKLE_HEIGHT, ANKLE_XZ.Left[1]),
    Right: new THREE.Vector3(ANKLE_XZ.Right[0], DECK_TOP + DEFAULT_ANKLE_HEIGHT, ANKLE_XZ.Right[1]),
  };
  private smoothCompression = 0.15;
  private smoothLean = 0;
  private visualFrontTruckYaw = 0;

  // Dynamic hair wind, flutter & inertia simulation (female skater Sophie)
  private hairUniforms: HairWindUniforms | null = null;
  private hairElapsed = 0;
  private smoothedHairWind = new THREE.Vector3(0, 0, 0);
  private smoothedHairInertia = new THREE.Vector3(0, 0, 0);

  // Festive character costume state ('classic' skater vs 'santa' Weihnachtsmann)
  private characterId: SkaterCharacterId = 'classic';
  private targetCharacterId: SkaterCharacterId = 'classic';
  private loadRequestId = 0;
  private loadedModelUrl: string | null = null;
  private pendingModelUrl: string | null = null;
  private classicHeadgearObjects: THREE.Object3D[] = [];
  private classicSuitTargets: Array<{
    mesh: THREE.Mesh;
    slotIndex: number;
    classicMat: THREE.Material;
    isMaleSuit: boolean;
    classicDepthMat?: THREE.Material;
  }> = [];
  private classicBodyTargets: Array<{
    mesh: THREE.Mesh;
    slotIndex: number;
    classicMat: THREE.Material;
  }> = [];
  private classicShoeTargets: Array<{
    mesh: THREE.Mesh;
    slotIndex: number;
    classicMat: THREE.Material;
    kind: 'upper' | 'sole' | 'foxing';
  }> = [];
  private santaAttachments: THREE.Object3D[] = [];
  private santaGeometries: THREE.BufferGeometry[] = [];
  private santaMaterials: THREE.Material[] = [];
  private santaTextures: THREE.Texture[] = [];
  private santaSuitMat: THREE.MeshStandardMaterial | null = null;
  private santaSuitDepthMat: THREE.MeshDepthMaterial | null = null;
  private santaFallbackSuitMat: THREE.MeshStandardMaterial | null = null;
  private santaBodyMat: THREE.MeshStandardMaterial | null = null;
  private santaBootUpperMat: THREE.MeshStandardMaterial | null = null;
  private santaBootFoxingMat: THREE.MeshStandardMaterial | null = null;
  private santaBootSoleMat: THREE.MeshStandardMaterial | null = null;

  // Articulated Santa hat tail, lower-beard pivot & live spring-pendulum physics
  private hatBaseGroup: THREE.Group | null = null;
  private hatSeg1Pivot: THREE.Group | null = null;
  private hatSeg2Pivot: THREE.Group | null = null;
  private hatSeg3Pivot: THREE.Group | null = null;
  private beardPivot: THREE.Group | null = null;
  private beardSwayUniform: THREE.IUniform<THREE.Vector3> = { value: new THREE.Vector3(0, 0, 0) };
  private beardSpringPitch = 0;
  private beardSpringPitchVel = 0;
  private beardSpringRoll = 0;
  private beardSpringRollVel = 0;
  private hatPhysicsInitialized = false;
  private hatPrevWorldPos = new THREE.Vector3();
  private hatPrevWorldVel = new THREE.Vector3();
  private hatSpringPitch = 0;
  private hatSpringPitchVel = 0;
  private hatSpringRoll = 0;
  private hatSpringRollVel = 0;
  private hatTipLagPitch = 0;
  private hatTipLagRoll = 0;
  private hatAnimElapsed = 0;

  // Particle system for Lip Slash / Bert Slide urethane spray & coping grind sparks
  public particleMesh: THREE.Points;
  private particlePositions: Float32Array;
  private particleVelocities: Float32Array;
  private particleColors: Float32Array;
  private particleLife: Float32Array;
  private particleMaxLife: Float32Array;
  private particleBaseSize: Float32Array;
  private particleSize: Float32Array;
  private particleAlpha: Float32Array;
  private particleBaseAlpha: Float32Array;
  /** 0 = spray droplet, 1 = mist puff, 2 = coping spark, 3 = rear drift wisp, 4 = rear drift micro-spark */
  private particleKind: Uint8Array;
  private nextParticleIdx = 0;
  private readonly maxParticles = 700;
  private prevSpray = 0;
  private hasActiveParticles = false;
  private trailElapsedSec = 0;

  // Pre-allocated scratch math objects (zero per-frame heap allocations)
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpWorldUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpOrthoForward = new THREE.Vector3();
  private readonly tmpNegOrthoForward = new THREE.Vector3();
  private readonly tmpRotMatrix = new THREE.Matrix4();
  private readonly tmpWorldVel = new THREE.Vector3();
  private readonly tmpTargetWind = new THREE.Vector3();
  private readonly tmpTargetInertia = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpParticlePos = new THREE.Vector3();
  private readonly tmpParticleVel = new THREE.Vector3();
  private readonly tmpTrailLift = new THREE.Vector3();
  private readonly tmpTrailL = new THREE.Vector3();
  private readonly tmpTrailR = new THREE.Vector3();
  private readonly tmpHatWorldPos = new THREE.Vector3();
  private readonly tmpHatWorldVel = new THREE.Vector3();
  private readonly tmpHatAccel = new THREE.Vector3();
  private readonly tmpHatForceWorld = new THREE.Vector3();
  private readonly tmpHatForceLocal = new THREE.Vector3();
  private readonly tmpHatWorldQuat = new THREE.Quaternion();
  private readonly tmpHatInvQuat = new THREE.Quaternion();

  // Dual urethane wheel carve ribbon trail on the concrete
  public trailMesh: THREE.Mesh;
  private trailPositions: Float32Array;
  private trailColors: Float32Array;
  private readonly maxTrailSegments = 90;
  private readonly maxTrailJumpDist = 2.75;
  private trailSegmentCount = 0;
  private readonly lastTrailPos = new THREE.Vector3();

  // Contact shadow draped over the ride surface beneath the surfskate
  private readonly contactShadow = new SkaterContactShadow();
  private readonly contactShadowState: ContactShadowState = {
    position: new THREE.Vector3(),
    surfaceHeight: 0,
    surfaceNormal: new THREE.Vector3(0, 1, 0),
    forward: new THREE.Vector3(0, 0, -1),
    heightAt: null,
    boardOffsetX: 0,
    boardOffsetForward: 0,
    frontAxle: 0.22,
    rearAxle: -0.25,
  };

  private rideHeightSource: SurfskateController | null = null;
  private rideHeightAt: (x: number, z: number) => number = () => 0;

  // Procedural fabric / skin / rubber / metal micro detail layered onto the loaded materials
  private readonly surfaceDetail = new SkaterSurfaceDetail();
  private currentQuality: 'high' | 'medium' | 'low' = 'high';

  public setCharacter(id: SkaterCharacterId): void {
    this.targetCharacterId = id;
    if (this.characterId === id) return;
    this.characterId = id;
    this.hatPhysicsInitialized = false;
    this.applyCharacterVisuals();
  }

  public getCharacter(): SkaterCharacterId {
    return this.characterId;
  }

  public setQuality(quality: 'high' | 'medium' | 'low'): void {
    this.currentQuality = quality;
    this.trailMesh.visible = quality !== 'low' && this.trailSegmentCount >= 2;
    this.surfaceDetail.setEnabled(quality !== 'low');
    this.contactShadow.setRealtimeShadows(quality !== 'low');
  }

  /**
   * Clears all carve trail vertices and hides the ribbon until at least two valid
   * consecutive samples are recorded (prevents lines shooting to origin or across parks).
   */
  public resetTrail(): void {
    this.trailSegmentCount = 0;
    this.trailPositions.fill(0);
    for (let i = 0; i < this.maxTrailSegments * 2; i++) {
      this.trailColors[i * 3] = 0.11;
      this.trailColors[i * 3 + 1] = 0.12;
      this.trailColors[i * 3 + 2] = 0.14;
    }
    const tGeo = this.trailMesh.geometry;
    tGeo.setDrawRange(0, 0);
    tGeo.attributes.position.needsUpdate = true;
    tGeo.attributes.color.needsUpdate = true;
    const trailMat = this.trailMesh.material as THREE.MeshBasicMaterial;
    trailMat.opacity = 0.35;
    this.trailMesh.visible = false;
  }

  constructor(scene: THREE.Scene) {
    scene.add(this.root);

    this.root.add(this.contactShadow.mesh);

    // Initialize spray, mist & spark particle system: soft glowing sprites (custom shader)
    const n = this.maxParticles;
    this.particlePositions = new Float32Array(n * 3).fill(-999);
    this.particleVelocities = new Float32Array(n * 3);
    this.particleColors = new Float32Array(n * 3);
    this.particleLife = new Float32Array(n);
    this.particleMaxLife = new Float32Array(n).fill(1);
    this.particleBaseSize = new Float32Array(n);
    this.particleSize = new Float32Array(n);
    this.particleAlpha = new Float32Array(n);
    this.particleBaseAlpha = new Float32Array(n);
    this.particleKind = new Uint8Array(n);

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePositions, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(this.particleColors, 3));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(this.particleSize, 1));
    pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.particleAlpha, 1));
    const pMat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 620 } },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 color;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uScale;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / max(0.1, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c) * 2.0;
          if (d > 1.0 || vAlpha <= 0.001) discard;
          float soft = 1.0 - smoothstep(0.0, 1.0, d);
          float core = pow(soft, 5.0);
          vec3 col = mix(vColor, vec3(1.0, 0.9, 0.7), core * 0.5);
          gl_FragColor = vec4(col, pow(soft, 1.6) * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.particleMesh = new THREE.Points(pGeo, pMat);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.visible = false;
    scene.add(this.particleMesh);

    // Initialize urethane carve line ribbon with vertex colors for thanelines & overdrive shimmer
    this.trailPositions = new Float32Array(this.maxTrailSegments * 2 * 3);
    this.trailColors = new Float32Array(this.maxTrailSegments * 2 * 3);
    for (let i = 0; i < this.maxTrailSegments * 2; i++) {
      this.trailColors[i * 3] = 0.11;
      this.trailColors[i * 3 + 1] = 0.12;
      this.trailColors[i * 3 + 2] = 0.14;
    }
    const tGeo = new THREE.BufferGeometry();
    const indices: number[] = [];
    for (let i = 0; i < this.maxTrailSegments - 1; i++) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = (i + 1) * 2;
      const d = (i + 1) * 2 + 1;
      indices.push(a, b, c, b, d, c);
    }
    tGeo.setIndex(indices);
    tGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    tGeo.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    tGeo.setDrawRange(0, 0);
    const tMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trailMesh = new THREE.Mesh(tGeo, tMat);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.visible = false;
    scene.add(this.trailMesh);
  }

  public async load(modelUrl = 'models/skater.glb', characterId?: SkaterCharacterId): Promise<void> {
    const nextCharacterId = characterId ?? this.targetCharacterId;
    this.targetCharacterId = nextCharacterId;

    // Fast path: requested GLB is already active and no other load is in-flight
    if (this.modelRoot && this.loadedModelUrl === modelUrl && this.pendingModelUrl === modelUrl) {
      this.setCharacter(nextCharacterId);
      return;
    }

    const reqId = ++this.loadRequestId;
    this.pendingModelUrl = modelUrl;
    if (nextCharacterId === 'classic') {
      // Immediately clear Santa visuals if switching away from Santa before the new GLB resolves
      this.setCharacter('classic');
    }
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(resolveAssetUrl(modelUrl));
    if (reqId !== this.loadRequestId) return;
    this.loadedModelUrl = modelUrl;

    this.disposeSantaAssets();
    if (this.modelRoot) {
      this.root.remove(this.modelRoot);
    }
    for (const wm of this.wheelMaterialClones) {
      wm.dispose();
    }
    this.wheelMaterialClones = [];
    this.activeWheelMat = null;
    this.classicHeadgearObjects = [];
    this.classicSuitTargets = [];
    this.classicBodyTargets = [];
    this.classicShoeTargets = [];
    this.hatPhysicsInitialized = false;
    this.modelRoot = gltf.scene;
    this.bones = {};
    this.restQuat.clear();
    this.restPos.clear();
    this.wheels = [];
    this.boardGroup = null;
    this.deckMesh = null;
    this.frontTruckPivot = null;
    this.rearTruckPivot = null;
    this.hasSkeleton = false;
    this.hairUniforms = null;

    const prevPos = this.root.position.clone();
    const prevRot = this.root.rotation.clone();
    this.root.position.set(0, 0, 0);
    this.root.rotation.set(0, 0, 0);

    const headgearNames = new Set([
      'SkaterBeanie',
      'SkaterBeanieCuff',
      'SkaterHood',
      'SkaterBasecap',
      'Skater_long01',
      'Skater_eyebrow001',
      'Skater_eyebrow002',
    ]);
    const headgearMatNames = new Set([
      'SkaterBeanie',
      'SkaterBeanieCuff',
      'SkaterHood',
      'SkaterBasecap',
      'Human.long01',
      'Human.eyebrow001',
      'Human.eyebrow002',
    ]);
    const seenHeadgear = new Set<THREE.Object3D>();

    this.modelRoot.traverse((child) => {
      if (headgearNames.has(child.name) && !seenHeadgear.has(child)) {
        seenHeadgear.add(child);
        this.classicHeadgearObjects.push(child);
      }
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Skinned meshes deform far from their bind-pose bounds; never cull them
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) mesh.frustumCulled = false;
        if (mesh.name.includes('long01') && mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          if (!this.hairUniforms) {
            this.hairUniforms = {
              uHairWind: { value: new THREE.Vector3(0, 0, 0) },
              uHairTurnInertia: { value: new THREE.Vector3(0, 0, 0) },
              uHairFlutter: { value: 0 },
              uHairTime: { value: 0 },
            };
          }
          for (const rawMat of mats) {
            const mat = rawMat as THREE.MeshStandardMaterial;
            mat.alphaTest = 0.18;
            mat.depthWrite = true;
            mat.side = THREE.DoubleSide;
            this.attachHairWindShader(mat, this.hairUniforms, 'SophieWindHair_standard');
            mat.needsUpdate = true;

            const depthMat = new THREE.MeshDepthMaterial({
              depthPacking: THREE.RGBADepthPacking,
              alphaTest: 0.18,
            });
            if (mat.map) depthMat.map = mat.map;
            this.attachHairWindShader(depthMat, this.hairUniforms, 'SophieWindHair_depth');
            mesh.customDepthMaterial = depthMat;
          }
        }
        if (mesh.name.includes('Basecap') || (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some((m) => m?.name === 'SkaterBasecap')) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const rawMat of mats) {
            const mat = rawMat as THREE.MeshStandardMaterial;
            if (mat) {
              mat.color.setRGB(0.015, 0.015, 0.016);
              mat.needsUpdate = true;
            }
          }
        }

        const isMatArray = Array.isArray(mesh.material);
        const rawMats: THREE.Material[] = isMatArray
          ? (mesh.material as THREE.Material[])
          : mesh.material
            ? [mesh.material as THREE.Material]
            : [];
        for (let slotIdx = 0; slotIdx < rawMats.length; slotIdx++) {
          const mat = rawMats[slotIdx];
          if (!mat) continue;
          const slotIndex = isMatArray ? slotIdx : -1;
          if (headgearMatNames.has(mat.name) && !seenHeadgear.has(mesh)) {
            seenHeadgear.add(mesh);
            this.classicHeadgearObjects.push(mesh);
          } else if (mat.name === 'Human.male_casualsuit02' || mat.name === 'Human.female_casualsuit01') {
            this.classicSuitTargets.push({
              mesh,
              slotIndex,
              classicMat: mat,
              isMaleSuit: mat.name === 'Human.male_casualsuit02',
              classicDepthMat: mesh.customDepthMaterial,
            });
          } else if (mat.name === 'Human.body') {
            this.classicBodyTargets.push({ mesh, slotIndex, classicMat: mat });
          } else if (mat.name === 'Human.shoes06') {
            this.classicShoeTargets.push({ mesh, slotIndex, classicMat: mat, kind: 'upper' });
          } else if (mat.name === 'SkaterShoeSole') {
            this.classicShoeTargets.push({ mesh, slotIndex, classicMat: mat, kind: 'sole' });
          } else if (mat.name === 'SkaterShoeFoxing') {
            this.classicShoeTargets.push({ mesh, slotIndex, classicMat: mat, kind: 'foxing' });
          }
        }
      }
      if ((child as THREE.Bone).isBone) {
        const bone = child as THREE.Bone;
        this.bones[bone.name] = bone;
        this.restQuat.set(bone, bone.quaternion.clone());
        this.restPos.set(bone, bone.position.clone());
      }
      if (child.name === 'BoardGroup') this.boardGroup = child;
      if (child.name === 'DeckMesh') this.deckMesh = child;
      if (child.name === 'FrontTruckPivot') {
        this.frontTruckPivot = child;
        this.baseFrontTruckZ = child.position.z;
      }
      if (child.name === 'RearTruckPivot') {
        this.rearTruckPivot = child;
        this.baseRearTruckZ = child.position.z;
      }
      if (child.name.startsWith('FrontWheel_') || child.name.startsWith('RearWheel_')) {
        this.wheels.push(child);
      }
    });

    // Rotate the skater and skateboard 180 degrees so the nose and front foot face forward
    this.modelRoot.rotation.y = Math.PI;
    this.root.add(this.modelRoot);

    // Map the rig's bone names onto the logical names used by the posing code
    const allBones = { ...this.bones };
    for (const [logical, candidates] of Object.entries(BONE_ALIASES)) {
      const found = candidates.map((n) => allBones[n]).find((bone) => !!bone);
      if (found) this.bones[logical] = found;
    }

    // Measure the rig in its rest pose
    const required = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
      'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot',
      'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand'];
    this.hasSkeleton = required.every((n) => !!this.bones[n]) && !!this.deckMesh && !!this.boardGroup;
    if (this.hasSkeleton) {
      this.root.updateMatrixWorld(true);
      const deckQ = this.deckMesh!.getWorldQuaternion(new THREE.Quaternion());
      // Rest-pose heights above the board (the model stands on the deck in its rest pose)
      const boardInv = this.boardGroup!.matrixWorld.clone().invert();
      const hipsLocal = this.worldPos(this.bones.Hips).applyMatrix4(boardInv);
      this.hipsRestHeight = hipsLocal.y;
      for (const side of ['Left', 'Right'] as Side[]) {
        const ankleLocal = this.worldPos(this.bones[`${side}Foot`]).applyMatrix4(boardInv);
        const ankleHeight = THREE.MathUtils.clamp(ankleLocal.y - DECK_TOP, 0.04, 0.2);
        this.ankleTargets[side].set(ANKLE_XZ[side][0], DECK_TOP + ankleHeight, ANKLE_XZ[side][1]);
      }
      for (const side of ['Left', 'Right'] as Side[]) {
        const hip = this.worldPos(this.bones[`${side}UpLeg`]);
        const knee = this.worldPos(this.bones[`${side}Leg`]);
        const ankle = this.worldPos(this.bones[`${side}Foot`]);
        this.legLengths[side] = { upper: hip.distanceTo(knee), lower: knee.distanceTo(ankle) };
        const footQ = this.bones[`${side}Foot`].getWorldQuaternion(new THREE.Quaternion());
        this.footRestInDeck[side] = deckQ.clone().invert().multiply(footQ);
      }
      for (const side of ['Left', 'Right'] as Side[]) {
        const shoulder = this.worldPos(this.bones[`${side}Arm`]);
        const elbow = this.worldPos(this.bones[`${side}ForeArm`]);
        const wrist = this.worldPos(this.bones[`${side}Hand`]);
        this.armLengths[side] = { upper: shoulder.distanceTo(elbow), lower: elbow.distanceTo(wrist) };
      }
      this.rightFingerBones = [];
      this.bones.RightHand.traverse((child) => {
        if (child !== this.bones.RightHand && (child as THREE.Bone).isBone) {
          this.rightFingerBones.push(child as THREE.Bone);
        }
      });
    }

    // Prepare clean Top / Rail / Bottom UVs on DeckMesh & share a cloned urethane material across wheels
    this.prepareDeckAndWheelMaterials();

    // Attach authentic surfskate trucks physically connecting deck to wheels
    this.attachRealisticSurfskateTrucks();

    // Re-apply active board texture, scale, wheel color & metallic finish across skater reloads
    this.applyBoardVisuals();

    // Build festive Santa Claus costume attachments & apply target character skin
    this.characterId = this.targetCharacterId;
    this.buildSantaCostume();
    this.applySurfaceDetail();
    this.applyCharacterVisuals();

    this.root.position.copy(prevPos);
    this.root.rotation.copy(prevRot);
  }

  /** Layer micro detail onto every material this model can show, including hidden costume swaps. */
  private applySurfaceDetail(): void {
    const inUse = new Set<THREE.Material>([...this.santaMaterials, ...this.deckMaterialCache.values()]);
    this.modelRoot?.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (mat) inUse.add(mat);
      }
    });
    this.surfaceDetail.forgetExcept(inUse);
    for (const mat of inUse) this.surfaceDetail.apply(mat);
  }

  public setBoardSpec(board: SurfBoardSpec): void {
    if (this.activeBoardSpec.id === board.id) return;
    this.activeBoardSpec = board;
    this.applyBoardVisuals();
  }

  public dispose(): void {
    this.loadedModelUrl = null;
    this.pendingModelUrl = null;
    this.disposeSantaAssets();
    this.surfaceDetail.dispose();
    this.contactShadow.dispose();
    for (const tex of this.deckTextureCache.values()) {
      tex.dispose();
    }
    this.deckTextureCache.clear();
    for (const mat of this.deckMaterialCache.values()) {
      mat.dispose();
    }
    this.deckMaterialCache.clear();
    for (const wm of this.wheelMaterialClones) {
      wm.dispose();
    }
    this.wheelMaterialClones = [];
    this.activeWheelMat = null;
  }

  private prepareDeckAndWheelMaterials(): void {
    if (this.deckMesh && (this.deckMesh as THREE.Mesh).isMesh) {
      const mesh = this.deckMesh as THREE.Mesh;
      const srcGeo = mesh.geometry;
      if (srcGeo) {
        const geo = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();
        srcGeo.dispose();
        geo.computeBoundingBox();
        const bb = geo.boundingBox!;
        const halfW = Math.max(0.05, Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x)));
        const minY = bb.min.y;
        const lenY = Math.max(0.004, bb.max.y - minY);
        const minZ = bb.min.z;
        const lenZ = Math.max(0.1, bb.max.z - minZ);
        const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
        const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
        const uvArray = new Float32Array(posAttr.count * 2);

        for (let i = 0; i < posAttr.count; i += 3) {
          const avgNy =
            (normAttr.getY(i) + normAttr.getY(i + 1) + normAttr.getY(i + 2)) / 3;
          const isTop = avgNy > 0.22;
          const isBottom = avgNy < -0.22;

          for (let k = 0; k < 3; k++) {
            const idx = i + k;
            const px = posAttr.getX(idx);
            const py = posAttr.getY(idx);
            const pz = posAttr.getZ(idx);
            const v = THREE.MathUtils.clamp(((pz - minZ) / lenZ) * 0.94 + 0.03, 0.01, 0.99);
            let u: number;
            if (isTop) {
              u = THREE.MathUtils.clamp(0.24 + (px / halfW) * 0.21, 0.02, 0.46);
            } else if (isBottom) {
              u = THREE.MathUtils.clamp(0.76 + (px / halfW) * 0.21, 0.54, 0.98);
            } else {
              // Rail 7-ply veneer strip [0.482 .. 0.518] mapped vertically across deck thickness
              const railT = THREE.MathUtils.clamp((py - minY) / lenY, 0, 1);
              u = 0.482 + railT * 0.036;
            }
            uvArray[idx * 2] = u;
            uvArray[idx * 2 + 1] = v;
          }
        }
        geo.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
        mesh.geometry = geo;
      }
    }

    if (this.wheels.length > 0) {
      let sharedMat: THREE.MeshStandardMaterial | null = null;
      for (const wheelObj of this.wheels) {
        wheelObj.traverse((node) => {
          if ((node as THREE.Mesh).isMesh) {
            const wMesh = node as THREE.Mesh;
            if (!sharedMat) {
              const raw = Array.isArray(wMesh.material) ? wMesh.material[0] : wMesh.material;
              if (raw && (raw as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
                sharedMat = (raw as THREE.MeshStandardMaterial).clone();
              } else {
                sharedMat = new THREE.MeshStandardMaterial({ roughness: 0.34, metalness: 0.0 });
              }
              this.wheelMaterialClones.push(sharedMat);
            }
            wMesh.material = sharedMat;
          }
        });
      }
      this.activeWheelMat = sharedMat;
    }
  }

  private getDeckMaterial(spec: SurfBoardSpec): THREE.MeshStandardMaterial {
    const cached = this.deckMaterialCache.get(spec.id);
    if (cached) return cached;

    let tex = this.deckTextureCache.get(spec.id);
    if (!tex) {
      tex = this.createBoardDeckTexture(spec);
      this.deckTextureCache.set(spec.id, tex);
    }

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      side: THREE.DoubleSide,
      metalness: spec.metallic ? 0.54 : 0.04,
      roughness: spec.metallic ? 0.28 : 0.58,
      emissive: spec.metallic ? new THREE.Color('#3b2600') : new THREE.Color(0x000000),
      emissiveIntensity: spec.metallic ? 0.14 : 0.0,
    });
    mat.name = 'SkaterDeck';
    this.surfaceDetail.apply(mat);
    this.deckMaterialCache.set(spec.id, mat);
    return mat;
  }

  private applyBoardVisuals(): void {
    const spec = this.activeBoardSpec;

    if (this.deckMesh) {
      this.deckMesh.scale.set(spec.deckScale.x, 1.0, spec.deckScale.z);
      if ((this.deckMesh as THREE.Mesh).isMesh) {
        (this.deckMesh as THREE.Mesh).material = this.getDeckMaterial(spec);
      }
    }

    if (this.frontTruckPivot) {
      this.frontTruckPivot.position.z = this.baseFrontTruckZ * spec.deckScale.z;
    }
    if (this.rearTruckPivot) {
      this.rearTruckPivot.position.z = this.baseRearTruckZ * spec.deckScale.z;
    }

    if (this.activeWheelMat) {
      this.activeWheelMat.color.set(spec.wheelColor);
      this.activeWheelMat.roughness = 0.34;
      if (spec.goldTrail) {
        this.activeWheelMat.emissive.set('#ffb800');
        this.activeWheelMat.emissiveIntensity = 0.32;
      } else {
        this.activeWheelMat.emissive.setRGB(0, 0, 0);
        this.activeWheelMat.emissiveIntensity = 0;
      }
    }
  }

  private createBoardDeckTexture(spec: SurfBoardSpec): THREE.CanvasTexture {
    const W = 1024;
    const H = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // -----------------------------------------------------------------------
    // 1. LEFT HALF [0..491]: TOP DECK (Signature Graphic + Split Surfskate Griptape)
    // -----------------------------------------------------------------------
    const topW = 491;
    const topCx = 245;

    // 1a. Draw full signature top artwork FIRST so exposed nose, tail, center & rails pop
    if (spec.id === 'the_spiral') {
      const topGrad = ctx.createLinearGradient(0, 0, topW, H);
      topGrad.addColorStop(0, '#f0c690');
      topGrad.addColorStop(0.5, '#c98544');
      topGrad.addColorStop(1, '#f0c690');
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, topW, H);

      ctx.strokeStyle = 'rgba(60, 28, 8, 0.16)';
      ctx.lineWidth = 2.5;
      for (let x = 18; x < 480; x += 14) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + Math.sin(x * 0.13) * 6, H);
        ctx.stroke();
      }

      // Bold sunset-orange rail trim + center stringer
      ctx.fillStyle = '#ff6b1a';
      ctx.fillRect(0, 0, 34, H);
      ctx.fillRect(topW - 34, 0, 34, H);
      ctx.fillStyle = '#1c1917';
      ctx.fillRect(topCx - 14, 0, 28, H);
      ctx.fillStyle = '#ff6b1a';
      ctx.fillRect(topCx - 6, 0, 12, H);

      // Diagonal racing bands at nose & tail
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.moveTo(34, 92);
      ctx.lineTo(topW - 34, 152);
      ctx.lineTo(topW - 34, 174);
      ctx.lineTo(34, 114);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(34, H - 174);
      ctx.lineTo(topW - 34, H - 114);
      ctx.lineTo(topW - 34, H - 92);
      ctx.lineTo(34, H - 152);
      ctx.closePath();
      ctx.fill();

      // Spiral medallion in exposed center window & nose badge
      for (const [my, mr] of [
        [H * 0.5, 62],
        [106, 36],
      ] as const) {
        ctx.save();
        ctx.translate(topCx, my);
        ctx.beginPath();
        ctx.arc(0, 0, mr, 0, Math.PI * 2);
        ctx.fillStyle = '#181411';
        ctx.fill();
        ctx.lineWidth = mr > 45 ? 5 : 3;
        ctx.strokeStyle = '#ff6b1a';
        ctx.beginPath();
        const maxA = Math.PI * 6.2;
        for (let a = 0; a < maxA; a += 0.15) {
          const r = (mr * 0.08) + (a / maxA) * (mr * 0.78);
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }
    } else if (spec.id === 'isar_swallowtail') {
      // Vintage bone-cream & vibrant turquoise-aqua surf top
      ctx.fillStyle = '#ecfeff';
      ctx.fillRect(0, 0, topW, H);

      const aquaGrad = ctx.createLinearGradient(0, 0, topW, H);
      aquaGrad.addColorStop(0, '#00e5d4');
      aquaGrad.addColorStop(0.55, '#0891b2');
      aquaGrad.addColorStop(1, '#0f766e');
      ctx.fillStyle = aquaGrad;
      ctx.fillRect(0, 360, topW, 304);

      // Electric cyan rail trim
      ctx.fillStyle = '#00e5d4';
      ctx.fillRect(0, 0, 34, H);
      ctx.fillRect(topW - 34, 0, 34, H);

      // Sweeping diagonal surf stripes at nose, center & tail
      ctx.fillStyle = '#0891b2';
      ctx.beginPath();
      ctx.moveTo(0, 80);
      ctx.lineTo(topW, 170);
      ctx.lineTo(topW, 210);
      ctx.lineTo(0, 120);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#083344';
      ctx.beginPath();
      ctx.moveTo(0, H - 190);
      ctx.lineTo(topW, H - 90);
      ctx.lineTo(topW, H - 56);
      ctx.lineTo(0, H - 156);
      ctx.closePath();
      ctx.fill();

      // Center Isar Wave Medallion
      ctx.save();
      ctx.translate(topCx, H * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, 60, 0, Math.PI * 2);
      ctx.fillStyle = '#083344';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#99f6e4';
      ctx.stroke();
      for (let w = -1; w <= 1; w++) {
        ctx.beginPath();
        const wy = w * 16;
        ctx.moveTo(-42, wy + 5);
        ctx.quadraticCurveTo(-18, wy - 14, 0, wy + 3);
        ctx.quadraticCurveTo(18, wy + 18, 42, wy - 5);
        ctx.strokeStyle = w === 0 ? '#00e5d4' : '#ecfeff';
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();

      // Swallowtail chevron accent on nose & tail
      ctx.strokeStyle = '#00e5d4';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(topCx - 95, 58);
      ctx.lineTo(topCx, 118);
      ctx.lineTo(topCx + 95, 58);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(topCx - 95, H - 125);
      ctx.lineTo(topCx, H - 52);
      ctx.lineTo(topCx + 95, H - 125);
      ctx.stroke();
    } else if (spec.id === 'sunset_cruiser') {
      // Vibrant Miami Sunset top gradient
      const mGrad = ctx.createLinearGradient(0, 0, 0, H);
      mGrad.addColorStop(0, '#ffd54a');
      mGrad.addColorStop(0.18, '#ff3d8a');
      mGrad.addColorStop(0.45, '#581c87');
      mGrad.addColorStop(0.55, '#831843');
      mGrad.addColorStop(0.82, '#ff7b1c');
      mGrad.addColorStop(1, '#ffd54a');
      ctx.fillStyle = mGrad;
      ctx.fillRect(0, 0, topW, H);

      // Hot-pink & gold rail trim + twin speed lines
      ctx.fillStyle = '#ff3d8a';
      ctx.fillRect(0, 0, 32, H);
      ctx.fillRect(topW - 32, 0, 32, H);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.fillRect(topCx - 52, 0, 10, H);
      ctx.fillRect(topCx + 42, 0, 10, H);

      // Slatted Miami Sun Disc in center window
      ctx.save();
      ctx.translate(topCx, H * 0.5);
      const sunGrad = ctx.createLinearGradient(0, -60, 0, 60);
      sunGrad.addColorStop(0, '#fef08a');
      sunGrad.addColorStop(0.55, '#ff7b1c');
      sunGrad.addColorStop(1, '#ff3d8a');
      ctx.fillStyle = sunGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3b0764';
      for (const barY of [8, 22, 34, 46]) {
        ctx.fillRect(-62, barY, 124, 5.5);
      }
      ctx.restore();

      // Sunset gold chevrons on nose & tail
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 8;
      for (const [cy, dir] of [
        [105, -1],
        [H - 105, 1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(topCx - 90, cy - 24 * dir);
        ctx.lineTo(topCx, cy + 16 * dir);
        ctx.lineTo(topCx + 90, cy - 24 * dir);
        ctx.stroke();
      }
    } else {
      // GOLDEN PRETZEL PRO: gleaming brushed champagne gold metallic top
      const gBg = ctx.createLinearGradient(0, 0, topW, H);
      gBg.addColorStop(0, '#fde047');
      gBg.addColorStop(0.28, '#f59e0b');
      gBg.addColorStop(0.55, '#fef9c3');
      gBg.addColorStop(0.82, '#d97706');
      gBg.addColorStop(1, '#fde047');
      ctx.fillStyle = gBg;
      ctx.fillRect(0, 0, topW, H);

      for (let y = 0; y < H; y += 5) {
        ctx.fillStyle =
          y % 10 === 0 ? 'rgba(255, 255, 255, 0.16)' : 'rgba(120, 53, 15, 0.08)';
        ctx.fillRect(0, y, topW, 2);
      }

      // Dark obsidian rail pinstripe
      ctx.strokeStyle = '#17130d';
      ctx.lineWidth = 10;
      ctx.strokeRect(24, 34, topW - 48, H - 68);

      // Crisp dark pretzel crests in center, nose & tail
      this.drawPretzelCrest(ctx, topCx, H * 0.5, 56, '#17130d', '#ffd54a');
      this.drawPretzelCrest(ctx, topCx, 108, 34, '#17130d', '#ffd54a');
      this.drawPretzelCrest(ctx, topCx, H - 108, 32, '#17130d', '#ffd54a');
    }

    // 1b. Stylish Split Surfskate Griptape Pads (Front Foot & Rear Foot only)
    // Leaves Nose [0..176], Center Graphic Window [418..612], Tail [856..1024] & Side Rails exposed!
    const drawGripPad = (pathBuilder: () => void) => {
      ctx.save();
      pathBuilder();
      ctx.clip();
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, topW, H);
      for (let i = 0; i < 2400; i++) {
        const sx = 34 + ((i * 197) % (topW - 68));
        const sy = 150 + ((i * 523) % (H - 300));
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.38)';
        ctx.fillRect(sx, sy, 2, 2);
      }
      ctx.restore();

      // Subtle bright accent trim along the split-grip cut edge
      ctx.save();
      pathBuilder();
      ctx.strokeStyle = spec.wheelColor;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    };

    // Front foot pad [y ≈ 178..415]
    drawGripPad(() => {
      ctx.beginPath();
      if (spec.id === 'isar_swallowtail') {
        ctx.moveTo(42, 184);
        ctx.lineTo(topCx, 218);
        ctx.lineTo(topW - 42, 184);
        ctx.lineTo(topW - 42, 396);
        ctx.lineTo(topCx, 424);
        ctx.lineTo(42, 396);
      } else if (spec.id === 'sunset_cruiser') {
        ctx.moveTo(44, 198);
        ctx.quadraticCurveTo(topCx, 168, topW - 44, 198);
        ctx.lineTo(topW - 44, 404);
        ctx.quadraticCurveTo(topCx, 428, 44, 404);
      } else {
        ctx.moveTo(42, 180);
        ctx.lineTo(topW - 42, 208);
        ctx.lineTo(topW - 42, 412);
        ctx.lineTo(42, 384);
      }
      ctx.closePath();
    });

    // Rear foot pad [y ≈ 615..858]
    drawGripPad(() => {
      ctx.beginPath();
      if (spec.id === 'isar_swallowtail') {
        ctx.moveTo(42, 628);
        ctx.lineTo(topCx, 600);
        ctx.lineTo(topW - 42, 628);
        ctx.lineTo(topW - 42, 846);
        ctx.lineTo(topCx, 814);
        ctx.lineTo(42, 846);
      } else if (spec.id === 'sunset_cruiser') {
        ctx.moveTo(44, 620);
        ctx.quadraticCurveTo(topCx, 596, topW - 44, 620);
        ctx.lineTo(topW - 44, 836);
        ctx.quadraticCurveTo(topCx, 864, 44, 836);
      } else {
        ctx.moveTo(42, 640);
        ctx.lineTo(topW - 42, 612);
        ctx.lineTo(topW - 42, 848);
        ctx.lineTo(42, 820);
      }
      ctx.closePath();
    });

    // 8 Truck Mounting Bolts on Top Deck (front y ≈ 224, rear y ≈ 794)
    const boltColor = spec.wheelColor;
    for (const by of [224, 794]) {
      for (const dx of [-36, 36]) {
        for (const dy of [-32, 32]) {
          ctx.beginPath();
          ctx.arc(topCx + dx, by + dy, 6.5, 0, Math.PI * 2);
          ctx.fillStyle = '#09090b';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(topCx + dx, by + dy, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = boltColor;
          ctx.fill();
        }
      }
    }

    // -----------------------------------------------------------------------
    // 2. CENTER STRIP [491..533]: BOLD 7-PLY RAIL VENEER
    // -----------------------------------------------------------------------
    const plyColorsByBoard: Record<SurfBoardId, string[]> = {
      the_spiral: ['#78350f', '#e8c391', '#ff6b1a', '#ff6b1a', '#ff6b1a', '#e8c391', '#78350f'],
      isar_swallowtail: ['#083344', '#ecfeff', '#00e5d4', '#00e5d4', '#00e5d4', '#ecfeff', '#083344'],
      sunset_cruiser: ['#3b0764', '#ffd54a', '#ff3d8a', '#ff3d8a', '#ff7b1c', '#ffd54a', '#3b0764'],
      golden_pretzel: ['#17130d', '#ffd54a', '#fef9c3', '#ffd54a', '#fef9c3', '#ffd54a', '#17130d'],
    };
    const plyColors = plyColorsByBoard[spec.id];
    const plyW = 42 / plyColors.length;
    for (let p = 0; p < plyColors.length; p++) {
      ctx.fillStyle = plyColors[p];
      ctx.fillRect(491 + p * plyW, 0, plyW + 1, H);
    }

    // -----------------------------------------------------------------------
    // 3. RIGHT HALF [533..1024]: BOTTOM DECK GRAPHIC
    // -----------------------------------------------------------------------
    const botX = 533;
    const botW = W - botX;
    const botCx = botX + botW * 0.5;

    if (spec.id === 'the_spiral') {
      // Warm roasted maple wood deck + bold sunset-orange hypnotic spiral
      const bg = ctx.createLinearGradient(botX, 0, W, H);
      bg.addColorStop(0, '#e0aa6d');
      bg.addColorStop(0.5, '#c58040');
      bg.addColorStop(1, '#9d5b24');
      ctx.fillStyle = bg;
      ctx.fillRect(botX, 0, botW, H);

      ctx.strokeStyle = 'rgba(72, 34, 10, 0.16)';
      ctx.lineWidth = 3;
      for (let x = botX + 16; x < W; x += 18) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + Math.sin(x * 0.11) * 10, H);
        ctx.stroke();
      }

      // Center stringer stripe
      ctx.fillStyle = '#1c1917';
      ctx.fillRect(botCx - 14, 0, 28, H);
      ctx.fillStyle = '#ff6b1a';
      ctx.fillRect(botCx - 6, 0, 12, H);

      // Hypnotic Spiral Medallion
      ctx.save();
      ctx.translate(botCx, H * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, 155, 0, Math.PI * 2);
      ctx.fillStyle = '#181411';
      ctx.fill();
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#ff6b1a';
      ctx.beginPath();
      for (let a = 0; a < Math.PI * 7.2; a += 0.12) {
        const r = 6 + a * 6.2;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (a === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#fef3c7';
      ctx.beginPath();
      for (let a = 0.35; a < Math.PI * 6.8; a += 0.12) {
        const r = 4 + a * 6.0;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (a === 0.35) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    } else if (spec.id === 'isar_swallowtail') {
      // Vintage bone-cream & retro turquoise-aqua surf stripes + Isar wave crest
      ctx.fillStyle = '#ecfeff';
      ctx.fillRect(botX, 0, botW, H);

      const tGrad = ctx.createLinearGradient(botX, 0, W, H);
      tGrad.addColorStop(0, '#00e5d4');
      tGrad.addColorStop(0.55, '#0891b2');
      tGrad.addColorStop(1, '#0f766e');
      ctx.fillStyle = tGrad;
      ctx.fillRect(botX, 240, botW, 540);

      // Diagonal surf stripes
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.moveTo(botX, 200);
      ctx.lineTo(W, 330);
      ctx.lineTo(W, 372);
      ctx.lineTo(botX, 242);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(botX, 680);
      ctx.lineTo(W, 550);
      ctx.lineTo(W, 588);
      ctx.lineTo(botX, 718);
      ctx.closePath();
      ctx.fill();

      // Stylized Isar wave circle crest
      ctx.save();
      ctx.translate(botCx, H * 0.47);
      ctx.beginPath();
      ctx.arc(0, 0, 128, 0, Math.PI * 2);
      ctx.fillStyle = '#083344';
      ctx.fill();
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#99f6e4';
      ctx.stroke();
      // 3 crisp surf waves inside medallion
      for (let w = -1; w <= 1; w++) {
        ctx.beginPath();
        const wy = w * 32;
        ctx.moveTo(-95, wy + 12);
        ctx.quadraticCurveTo(-40, wy - 28, 0, wy + 6);
        ctx.quadraticCurveTo(40, wy + 34, 95, wy - 10);
        ctx.strokeStyle = w === 0 ? '#00e5d4' : '#ecfeff';
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();

      // Swallowtail V-notch emblem near tail
      ctx.fillStyle = '#083344';
      ctx.beginPath();
      ctx.moveTo(botCx - 110, H - 150);
      ctx.lineTo(botCx, H - 40);
      ctx.lineTo(botCx + 110, H - 150);
      ctx.lineTo(botCx + 110, H);
      ctx.lineTo(botCx - 110, H);
      ctx.closePath();
      ctx.fill();
    } else if (spec.id === 'sunset_cruiser') {
      // Miami Sunset gradient + retro slatted sun + pintail stripes
      const mGrad = ctx.createLinearGradient(botX, 0, botX, H);
      mGrad.addColorStop(0, '#2e1065');
      mGrad.addColorStop(0.32, '#831843');
      mGrad.addColorStop(0.62, '#ff3d8a');
      mGrad.addColorStop(0.85, '#ff7b1c');
      mGrad.addColorStop(1, '#ffd54a');
      ctx.fillStyle = mGrad;
      ctx.fillRect(botX, 0, botW, H);

      // Center pintail speed lines
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.fillRect(botCx - 56, 0, 12, H);
      ctx.fillRect(botCx + 44, 0, 12, H);

      // Retro Miami Sun Disc with scanline cuts
      ctx.save();
      ctx.translate(botCx, H * 0.45);
      const sunGrad = ctx.createLinearGradient(0, -130, 0, 130);
      sunGrad.addColorStop(0, '#fef08a');
      sunGrad.addColorStop(0.5, '#ff7b1c');
      sunGrad.addColorStop(1, '#ff3d8a');
      ctx.fillStyle = sunGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 132, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3b0764';
      for (const barY of [18, 44, 68, 90, 110]) {
        ctx.fillRect(-140, barY, 280, 11);
      }
      ctx.restore();

      // Twin sunset chevrons toward tail
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 10;
      for (const cy of [730, 790, 850]) {
        ctx.beginPath();
        ctx.moveTo(botCx - 105, cy - 35);
        ctx.lineTo(botCx, cy + 15);
        ctx.lineTo(botCx + 105, cy - 35);
        ctx.stroke();
      }
    } else {
      // GOLDEN PRETZEL PRO: brushed gold metallic base + dark obsidian pretzel crest emblem
      const gBg = ctx.createLinearGradient(botX, 0, W, H);
      gBg.addColorStop(0, '#fde047');
      gBg.addColorStop(0.28, '#f59e0b');
      gBg.addColorStop(0.55, '#fef08a');
      gBg.addColorStop(0.82, '#d97706');
      gBg.addColorStop(1, '#fde047');
      ctx.fillStyle = gBg;
      ctx.fillRect(botX, 0, botW, H);

      // Brushed metal horizontal micro-strokes
      for (let y = 0; y < H; y += 4) {
        ctx.fillStyle =
          y % 8 === 0 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(120, 53, 15, 0.08)';
        ctx.fillRect(botX, y, botW, 2);
      }

      // Dark obsidian pinstripe frame
      ctx.strokeStyle = '#17130d';
      ctx.lineWidth = 12;
      ctx.strokeRect(botX + 34, 48, botW - 68, H - 96);
      ctx.strokeStyle = '#fef9c3';
      ctx.lineWidth = 4;
      ctx.strokeRect(botX + 48, 62, botW - 96, H - 124);

      // Center Shield Medallion & Bavarian Pretzel Crest
      ctx.save();
      ctx.translate(botCx, H * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, 144, 0, Math.PI * 2);
      ctx.fillStyle = '#17130d';
      ctx.fill();
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#ffd54a';
      ctx.stroke();
      ctx.restore();

      this.drawPretzelCrest(ctx, botCx, H * 0.5, 96, '#ffd54a', '#17130d');

      // PRO banner pills nose & tail
      ctx.fillStyle = '#17130d';
      ctx.fillRect(botCx - 110, 128, 220, 44);
      ctx.fillRect(botCx - 110, H - 172, 220, 44);
      ctx.fillStyle = '#ffd54a';
      ctx.font = '900 24px Impact, Arial Black, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('PRETZEL PRO', botCx, 150);
      ctx.fillText('LIMITED EDITION', botCx, H - 150);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }

  private drawPretzelCrest(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    strokeColor: string,
    innerHoleColor: string
  ): void {
    ctx.save();
    ctx.translate(cx, cy);
    const s = radius / 100;
    ctx.scale(s, s);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer loop of classic Bavarian pretzel
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.moveTo(0, 72);
    ctx.bezierCurveTo(-92, 72, -108, -20, -56, -64);
    ctx.bezierCurveTo(-18, -96, 18, -42, 42, 16);
    ctx.bezierCurveTo(60, 58, 86, 52, 92, 10);
    ctx.bezierCurveTo(98, -32, 62, -78, 22, -68);
    ctx.bezierCurveTo(-12, -58, -28, -2, -46, 26);
    ctx.bezierCurveTo(-68, 58, -42, 74, 0, 72);
    ctx.stroke();

    // Inner twist highlight / core definition
    ctx.strokeStyle = innerHoleColor;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-24, -18);
    ctx.lineTo(24, 18);
    ctx.moveTo(24, -18);
    ctx.lineTo(-24, 18);
    ctx.stroke();

    // Salt crystals on pretzel
    ctx.fillStyle = '#fefce8';
    for (const [sx, sy] of [
      [-62, -26],
      [62, -28],
      [-52, 46],
      [54, 44],
      [0, -48],
    ]) {
      ctx.fillRect(sx - 4, sy - 4, 8, 8);
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Skeleton helpers (all axis-agnostic: rotations are applied in world space)
  // ---------------------------------------------------------------------------
  private worldPos(obj: THREE.Object3D): THREE.Vector3 {
    return obj.getWorldPosition(new THREE.Vector3());
  }

  /** Board-local direction -> world direction. */
  private boardDir(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).normalize().transformDirection(this.boardGroup!.matrixWorld);
  }

  /** ModelRoot-local direction -> world direction (unaffected by detached board motion). */
  private modelDir(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).normalize().transformDirection(this.modelRoot!.matrixWorld);
  }

  /** Pre-multiply a world-space rotation onto a bone, keeping its parent untouched. */
  private rotateBoneWorld(bone: THREE.Bone, q: THREE.Quaternion): void {
    const parentQ = bone.parent!.getWorldQuaternion(new THREE.Quaternion());
    const boneQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const target = q.clone().multiply(boneQ);
    bone.quaternion.copy(parentQ.invert().multiply(target));
    bone.updateMatrixWorld(true);
  }

  private rotateBoneAxis(bone: THREE.Bone, axisWorld: THREE.Vector3, angle: number): void {
    if (Math.abs(angle) < 1e-5) return;
    this.rotateBoneWorld(bone, new THREE.Quaternion().setFromAxisAngle(axisWorld, angle));
  }

  /** Rotate `bone` so that the direction toward `child` becomes `dirWorld`. */
  private aimBone(bone: THREE.Bone, child: THREE.Object3D, dirWorld: THREE.Vector3): void {
    const cur = this.worldPos(child).sub(this.worldPos(bone)).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(cur, dirWorld.clone().normalize());
    this.rotateBoneWorld(bone, q);
  }

  private setBoneWorldQuat(bone: THREE.Bone, qWorld: THREE.Quaternion): void {
    const parentQ = bone.parent!.getWorldQuaternion(new THREE.Quaternion());
    bone.quaternion.copy(parentQ.invert().multiply(qWorld));
    bone.updateMatrixWorld(true);
  }

  /** Analytic two-bone IK: hip -> knee -> ankle reaching `target`, knee bending toward `poleDir`. */
  private solveLeg(side: Side, target: THREE.Vector3, poleDir: THREE.Vector3): void {
    const upLeg = this.bones[`${side}UpLeg`];
    const leg = this.bones[`${side}Leg`];
    const foot = this.bones[`${side}Foot`];
    const { upper, lower } = this.legLengths[side];

    const hip = this.worldPos(upLeg);
    const toTarget = target.clone().sub(hip);
    const dist = THREE.MathUtils.clamp(toTarget.length(), 0.05, (upper + lower) * 0.999);
    const dir = toTarget.normalize();
    const along = (upper * upper - lower * lower + dist * dist) / (2 * dist);
    const height = Math.sqrt(Math.max(0, upper * upper - along * along));
    const pole = poleDir.clone().sub(dir.clone().multiplyScalar(poleDir.dot(dir))).normalize();
    const kneeTarget = hip.clone().addScaledVector(dir, along).addScaledVector(pole, height);

    this.aimBone(upLeg, leg, kneeTarget.clone().sub(hip));
    const knee = this.worldPos(leg);
    this.aimBone(leg, foot, target.clone().sub(knee));
  }

  /** Analytic two-bone IK: shoulder -> elbow -> wrist/hand reaching `target`, elbow bending toward `poleDir`. */
  private solveArm(side: Side, target: THREE.Vector3, poleDir: THREE.Vector3): void {
    const arm = this.bones[`${side}Arm`];
    const foreArm = this.bones[`${side}ForeArm`];
    const hand = this.bones[`${side}Hand`];
    const { upper, lower } = this.armLengths[side];

    const shoulder = this.worldPos(arm);
    const toTarget = target.clone().sub(shoulder);
    const dist = THREE.MathUtils.clamp(toTarget.length(), 0.05, (upper + lower) * 0.999);
    const dir = toTarget.normalize();
    const along = (upper * upper - lower * lower + dist * dist) / (2 * dist);
    const height = Math.sqrt(Math.max(0, upper * upper - along * along));
    const pole = poleDir.clone().sub(dir.clone().multiplyScalar(poleDir.dot(dir))).normalize();
    const elbowTarget = shoulder.clone().addScaledVector(dir, along).addScaledVector(pole, height);

    this.aimBone(arm, foreArm, elbowTarget.clone().sub(shoulder));
    const elbow = this.worldPos(foreArm);
    this.aimBone(foreArm, hand, target.clone().sub(elbow));
  }

  /** Pose the whole skeleton for the current riding state. */
  private poseSkeleton(ctrl: SurfskateController, dt: number): void {
    const b = this.bones;
    const board = this.boardGroup!;
    const deck = this.deckMesh!;

    // Smooth the inputs a little so the body motion stays fluid
    const k = Math.min(1, dt * 14);
    this.smoothCompression += (ctrl.compression - this.smoothCompression) * k;
    if (!ctrl.isGrounded) {
      this.smoothLean = 0;
    } else {
      this.smoothLean += (ctrl.leanAngle - this.smoothLean) * k;
    }
    const crouch = this.smoothCompression;
    const lean = this.smoothLean;
    const lead = ctrl.upperBodyLeadYaw;
    const lay = ctrl.laybackAmount; // 0..1 layback body pose
    const bert = ctrl.bertSlideAmount; // 0..1 Bertleman slide body pose
    const indy = ctrl.indyGrabAmount; // 0..1 airborne Indy grab body pose
    const kp =
      ctrl.isGrounded && !ctrl.isBailing && ctrl.kickPushActive
        ? THREE.MathUtils.clamp(ctrl.kickPushProgress, 0, 1)
        : 0;
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const u = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
      return u * u * (3 - 2 * u);
    };
    const kpEnv = kp > 0 ? smoothstep(0.0, 0.14, kp) * (1 - smoothstep(0.84, 1.0, kp)) : 0;
    const kpDrop = kp > 0 ? smoothstep(0.08, 0.28, kp) * (1 - smoothstep(0.60, 0.88, kp)) : 0;
    const kpPushStroke = kp > 0 ? smoothstep(0.26, 0.64, kp) : 0;
    const kpArmSwing =
      kp > 0
        ? Math.sin(THREE.MathUtils.clamp((kp - 0.10) / 0.72, 0, 1) * Math.PI) *
          (2 * kpPushStroke - 1)
        : 0;
    const bSide = ctrl.bertSlideHandSide || 1; // +1 = toe-side (-X), -1 = heel-side (+X)
    const inX = -bSide; // board-local X sign pointing into the turn

    // 1. Reset to rest pose
    for (const bone of Object.values(b)) {
      bone.quaternion.copy(this.restQuat.get(bone)!);
      bone.position.copy(this.restPos.get(bone)!);
    }
    this.root.updateMatrixWorld(true);

    const boardX = this.boardDir(1, 0, 0); // heel-side (+X), toe-side (-X)
    const boardY = this.boardDir(0, 1, 0); // up
    const boardZ = this.boardDir(0, 0, 1); // nose
    const bodyLean = lean * 0.85; // whole body leans into the rail with the deck

    // Handle bailing / wipeout falling pose:
    // Skater's hips smoothly drop into a natural, athletic knee & palm slide on the concrete,
    // protecting the head, with natural forward knee flexion and trailing legs.
    if (ctrl.isBailing) {
      const p = 1.0 - Math.max(0, ctrl.bailTimer / ctrl.bailDuration);
      // Smooth fall curve: quick natural drop in first 0.22s, steady slide until 0.75s, smooth recovery
      const dropCurve = THREE.MathUtils.clamp(p / 0.22, 0, 1);
      const easeDrop = 1.0 - Math.pow(1.0 - dropCurve, 2);
      const recoverCurve = p > 0.75 ? Math.pow((p - 0.75) / 0.25, 2) : 0;
      const fallCurve = easeDrop * (1.0 - recoverCurve);

      // Model reference directions (stable root-relative frame, independent of sliding board)
      const modelX = this.modelDir(1, 0, 0);
      const modelY = this.modelDir(0, 1, 0);
      const modelZ = this.modelDir(0, 0, 1);

      // 1. Pelvis/Hips: drop smoothly into a low athletic knee/hip slide
      const hipsX = THREE.MathUtils.lerp(0.05, 0.14, fallCurve);
      const hipsY = THREE.MathUtils.lerp(this.hipsRestHeight - 0.1, 0.32, fallCurve);
      const hipsZ = THREE.MathUtils.lerp(-0.02, -0.14, fallCurve);

      const bailHips = new THREE.Vector3(hipsX, hipsY, hipsZ);
      const hipsWorld = this.modelRoot!.localToWorld(bailHips);
      b.Hips.position.copy(b.Hips.parent!.worldToLocal(hipsWorld));
      b.Hips.updateMatrixWorld(true);

      // 2. Torso & Head posture: forward waist bend over toes, slight tilt toward tail, head up looking forward
      this.rotateBoneAxis(b.Hips, modelY, 0.18 + 0.15 * fallCurve);
      this.rotateBoneAxis(b.Hips, modelZ, 0.36 * fallCurve);
      this.rotateBoneAxis(b.Hips, modelX, -0.24 * fallCurve);

      this.rotateBoneAxis(b.Spine, modelZ, 0.06 + 0.28 * fallCurve);
      this.rotateBoneAxis(b.Spine, modelX, -0.12 * fallCurve);

      this.rotateBoneAxis(b.Spine1, modelZ, 0.18 * fallCurve);
      this.rotateBoneAxis(b.Spine1, modelX, -0.10 * fallCurve);

      this.rotateBoneAxis(b.Spine2, modelY, 0.22 + 0.12 * fallCurve);

      this.rotateBoneAxis(b.Neck, modelZ, -0.28 * fallCurve);
      this.rotateBoneAxis(b.Neck, modelY, 0.28);

      this.rotateBoneAxis(b.Head, modelZ, -0.28 * fallCurve);
      this.rotateBoneAxis(b.Head, modelY, 0.28);

      // 3. Arms: brace naturally with hands protecting torso and knees
      const targetLArm = this.modelDir(-0.3, -0.62, 0.72).lerp(this.modelDir(-0.58, -0.64, 0.50), fallCurve);
      const targetLFore = this.modelDir(-0.45, -0.25, 0.85).lerp(this.modelDir(-0.74, -0.32, 0.58), fallCurve);
      this.aimBone(b.LeftArm, b.LeftForeArm, targetLArm);
      this.aimBone(b.LeftForeArm, b.LeftHand, targetLFore);

      const targetRArm = this.modelDir(-0.2, -0.82, -0.5).lerp(this.modelDir(-0.32, -0.86, -0.38), fallCurve);
      const targetRFore = this.modelDir(-0.5, -0.55, -0.45).lerp(this.modelDir(-0.56, -0.72, -0.40), fallCurve);
      this.aimBone(b.RightArm, b.RightForeArm, targetRArm);
      this.aimBone(b.RightForeArm, b.RightHand, targetRFore);

      // 4. Legs: knees bend naturally forward/toe-side (-X), feet stay cleanly uncrossed
      const lLegLocal = this.ankleTargets.Left.clone().lerp(new THREE.Vector3(-0.08, 0.11, 0.22), fallCurve);
      const rLegLocal = this.ankleTargets.Right.clone().lerp(new THREE.Vector3(0.06, 0.10, -0.34), fallCurve);
      const lLegTarget = this.modelRoot!.localToWorld(lLegLocal);
      const rLegTarget = this.modelRoot!.localToWorld(rLegLocal);

      const lKneePole = this.modelDir(-0.92, 0.25, 0.32);
      const rKneePole = this.modelDir(-0.92, 0.18, -0.22);
      this.solveLeg('Left', lLegTarget, lKneePole);
      this.solveLeg('Right', rLegTarget, rKneePole);

      // 5. Feet: maintain clean anatomical alignment with skater's body
      const modelQ = this.modelRoot!.getWorldQuaternion(new THREE.Quaternion());
      for (const side of ['Left', 'Right'] as Side[]) {
        const yaw = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, TOE_YAW[side]);
        this.setBoneWorldQuat(
          b[`${side}Foot`],
          modelQ.clone().multiply(yaw).multiply(this.footRestInDeck[side])
        );
      }
      return;
    }

    // 2. Pelvis: lowered by knee bend, centred between the feet, rolled into the carve.
    //    During a Bertslide (`bert`), drop the hips low and sling them toward the tail (-Z) and inside rail.
    //    During an Indy grab (`indy`), tuck hips low toward the deck so knees compress tightly to chest.
    const hipsLocal = new THREE.Vector3(
      0.05 + crouch * 0.06 + lay * 0.12,
      this.hipsRestHeight - 0.1 - crouch * 0.3 - lay * 0.12,
      -0.02
    );
    hipsLocal.y -= DECK_TOP;
    hipsLocal.applyAxisAngle(AXIS_Z, bodyLean);
    hipsLocal.y += DECK_TOP;
    if (bert > 0.001) {
      hipsLocal.x = THREE.MathUtils.lerp(hipsLocal.x, 0.08, bert);
      hipsLocal.y = THREE.MathUtils.lerp(hipsLocal.y, DECK_TOP + 0.22, bert);
      hipsLocal.z = THREE.MathUtils.lerp(hipsLocal.z, -0.30, bert);
    }
    if (indy > 0.001) {
      // In a deep tuck for Indy grab: hips shift back over heel rail (+X) and drop low,
      // so knees compress tightly to chest and the center of mass stays right over the deck.
      hipsLocal.x = THREE.MathUtils.lerp(hipsLocal.x, 0.10, indy);
      hipsLocal.y = THREE.MathUtils.lerp(hipsLocal.y, DECK_TOP + 0.14, indy);
      hipsLocal.z = THREE.MathUtils.lerp(hipsLocal.z, 0.02, indy);
    }
    if (kpEnv > 0.001) {
      // During single standstill kick-push: shift weight smoothly over the planted front foot
      // and bend the front knee so the pushing back foot reaches concrete comfortably.
      hipsLocal.x = THREE.MathUtils.lerp(hipsLocal.x, -0.04, kpDrop * 0.85);
      hipsLocal.y -= 0.22 * kpDrop;
      hipsLocal.z = THREE.MathUtils.lerp(hipsLocal.z, 0.09, kpEnv * 0.9);
    }
    const hipsWorld = board.localToWorld(hipsLocal.clone());
    b.Hips.position.copy(b.Hips.parent!.worldToLocal(hipsWorld));
    b.Hips.updateMatrixWorld(true);
    // Apply yaw around boardY BEFORE tilting around boardX so the chest stays open toward -X!
    this.rotateBoneAxis(
      b.Hips,
      boardY,
      (0.18 + lead * 0.2 + 0.48 * kpEnv) * (1 - bert) * (1 - indy) + 0.16 * bert + 0.16 * indy
    );
    this.rotateBoneAxis(
      b.Hips,
      boardZ,
      (bodyLean + crouch * 0.18 - lay * 0.3) * (1 - bert) * (1 - indy) - 0.22 * bert + 0.22 * indy
    );
    this.rotateBoneAxis(b.Hips, boardX, -0.76 * bert + 0.12 * indy + 0.08 * kpDrop);

    // 3. Spine: forward bend over the toes when crouching, shoulders lead the turn.
    //    In a Bertslide the torso tilts laterally toward the tail (-Z) while keeping the chest open (-X).
    //    In an Indy grab, the torso crunches deeply forward (+boardZ) toward the frontside toe rail.
    this.rotateBoneAxis(b.Spine, boardY, 0.12 * bert + 0.18 * indy + 0.14 * kpEnv);
    this.rotateBoneAxis(
      b.Spine,
      boardZ,
      (crouch * 0.22 + 0.06 - lay * 0.45) * (1 - bert) * (1 - indy) - 0.12 * bert + 0.28 * indy
    );
    this.rotateBoneAxis(b.Spine, boardX, -0.24 * bert + 0.16 * indy + 0.24 * kpDrop);
    this.rotateBoneAxis(
      b.Spine1,
      boardY,
      (lead * 0.3 + 0.16 * kpEnv - 0.18 * kpArmSwing) * (1 - bert) * (1 - indy) +
        0.14 * bert +
        0.14 * indy
    );
    this.rotateBoneAxis(
      b.Spine1,
      boardZ,
      (crouch * 0.14 - lay * 0.35) * (1 - bert) * (1 - indy) - 0.08 * bert + 0.20 * indy
    );
    this.rotateBoneAxis(b.Spine1, boardX, -0.20 * bert + 0.14 * indy + 0.16 * kpDrop);
    this.rotateBoneAxis(
      b.Spine2,
      boardY,
      (0.22 + lead * 0.35 + lay * 0.3 - 0.14 * kpArmSwing) * (1 - bert) * (1 - indy) +
        0.10 * bert +
        0.10 * indy
    );
    this.rotateBoneAxis(b.Spine2, boardZ, 0.14 * indy);
    this.rotateBoneAxis(b.Spine2, boardX, 0.08 * indy + 0.06 * kpDrop);

    // 4. Head: lift the head and turn to look toward the nose (+Z) / camera (-X)
    const forwardBend = (bodyLean + crouch * 0.54 + 0.06 - lay * 1.1) * (1 - bert) * (1 - indy);
    this.rotateBoneAxis(b.Neck, boardZ, -forwardBend * 0.45 - 0.18 * bert + 0.12 * indy);
    this.rotateBoneAxis(b.Neck, boardX, 0.42 * bert + 0.08 * indy - 0.18 * kpDrop);
    this.rotateBoneAxis(
      b.Neck,
      boardY,
      (0.28 + lead * 0.18 - 0.16 * kpEnv) * (1 - bert) * (1 - indy) + 0.32 * bert + 0.18 * indy
    );
    this.rotateBoneAxis(b.Head, boardZ, -forwardBend * 0.4 - 0.22 * bert + 0.10 * indy);
    this.rotateBoneAxis(b.Head, boardX, 0.38 * bert + 0.08 * indy - 0.16 * kpDrop);
    this.rotateBoneAxis(
      b.Head,
      boardY,
      (0.28 + lead * 0.18 - 0.16 * kpEnv) * (1 - bert) * (1 - indy) + 0.36 * bert + 0.20 * indy
    );

    // 5. Arms:
    //    In a Bertslide, the low/trailing arm (RightArm) plants straight vertically down beneath the right shoulder.
    //    In an Indy grab, the trailing arm (RightArm) reaches down and grips the toe rail between feet,
    //    while the leading arm (LeftArm) flies high in the air with stylish flair!
    const armLift = crouch * 0.3;
    const normLArm = this.boardDir(-0.3, -0.62 + armLift - lean * 0.35 + lay * 0.6, 0.72);
    const normLFore = this.boardDir(-0.45, -0.25 + armLift + lay * 0.5, 0.85);
    const kpLArm = this.boardDir(-0.34, -0.46 + 0.24 * kpArmSwing, 0.72 + 0.26 * kpArmSwing);
    const kpLFore = this.boardDir(-0.28, -0.05 + 0.30 * kpArmSwing, 0.90 + 0.12 * kpArmSwing);
    const bertLArm = this.boardDir(-0.16, 0.90, 0.38);
    const bertLFore = this.boardDir(-0.10, 0.92, 0.36);
    const indyLArm = this.boardDir(0.48, 0.85, -0.15);
    const indyLFore = this.boardDir(0.55, 0.75, -0.25);
    const targetLArm = normLArm.lerp(kpLArm, kpEnv).lerp(bertLArm, bert).lerp(indyLArm, indy);
    const targetLFore = normLFore.lerp(kpLFore, kpEnv).lerp(bertLFore, bert).lerp(indyLFore, indy);
    this.aimBone(b.LeftArm, b.LeftForeArm, targetLArm);
    this.aimBone(b.LeftForeArm, b.LeftHand, targetLFore);

    const normRArm =
      lay > 0.35
        ? this.boardDir(0.6, -0.75, -0.35)
        : this.boardDir(-0.2, -0.82 + armLift + lean * 0.3, -0.5);
    const normRFore =
      lay > 0.35
        ? this.boardDir(0.4, -0.9, -0.2)
        : this.boardDir(-0.5, -0.55 + armLift, -0.45);
    const kpRArm = this.boardDir(-0.48, -0.58 + 0.12 * kpArmSwing, -0.25 + 0.52 * kpArmSwing);
    const kpRFore = this.boardDir(-0.56, -0.18 + 0.24 * kpArmSwing, 0.15 + 0.65 * kpArmSwing);
    const bertRArm = this.boardDir(-0.10, -0.99, -0.04);
    const bertRFore = this.boardDir(-0.08, -0.99, 0.04);

    if (indy > 0.001) {
      // 1. Exact contact target on the frontside (toe-side) rail of the board between the feet:
      // Front foot is at Z = +0.17, Back foot is at Z = -0.21.
      // Midpoint between feet is Z = -0.02.
      // Frontside (toe-side) rail is at X = -0.134 (half-width of deck is 0.136m).
      // Height is DECK_TOP + 0.018m (resting right on the rail/deck edge).
      const indyGrabLocal = new THREE.Vector3(-0.134, DECK_TOP + 0.018, -0.020);
      const indyGrabWorld = deck.localToWorld(indyGrabLocal);

      // Normal unconstrained hand target from directional aiming
      const targetRArm = normRArm.lerp(bertRArm, bert);
      const targetRFore = normRFore.lerp(bertRFore, bert);
      const shoulderWorld = this.worldPos(b.RightArm);
      const { upper, lower } = this.armLengths.Right;
      const restHandWorld = shoulderWorld.clone()
        .addScaledVector(targetRArm, upper)
        .addScaledVector(targetRFore, lower);

      // Smoothly blend from normal hand target to the exact frontside rail grab point
      const targetHand = restHandWorld.lerp(indyGrabWorld, indy);

      // Elbow pole: elbow bends outward & slightly rearward away from torso and knees
      const indyElbowPole = this.boardDir(-0.48, 0.28, -0.78);
      const normElbowPole = this.boardDir(0.6, -0.2, -0.6);
      const targetElbowPole = normElbowPole.lerp(indyElbowPole, indy);

      // Two-bone IK solving shoulder and elbow so RightHand touches the frontside rail
      this.solveArm('Right', targetHand, targetElbowPole);

      // Orient RightHand to grip the rail cleanly with fingers curling over the frontside edge:
      // Local +Y is finger direction; local +X is thumb (towards nose +Z); local +Z is palm normal.
      if (indy > 0.02) {
        const railTangent = this.boardDir(0, 0, 1); // thumb toward nose (+Z)
        const fingerDir = this.boardDir(-0.45, -0.89, 0); // fingers curl down and around toe rail
        const palmNormal = new THREE.Vector3().crossVectors(railTangent, fingerDir).normalize();
        const gripRot = new THREE.Matrix4().makeBasis(railTangent, fingerDir, palmNormal);
        const gripQuat = new THREE.Quaternion().setFromRotationMatrix(gripRot);
        const curHandQuat = b.RightHand.getWorldQuaternion(new THREE.Quaternion());
        this.setBoneWorldQuat(b.RightHand, curHandQuat.slerp(gripQuat, indy));

        if (this.rightFingerBones.length > 0 && indy > 0.05) {
          const curl = 0.40 * indy;
          for (const finger of this.rightFingerBones) {
            finger.rotateX(curl);
          }
        }
      }
    } else {
      const targetRArm = normRArm.lerp(kpRArm, kpEnv).lerp(bertRArm, bert);
      const targetRFore = normRFore.lerp(kpRFore, kpEnv).lerp(bertRFore, bert);
      this.aimBone(b.RightArm, b.RightForeArm, targetRArm);
      this.aimBone(b.RightForeArm, b.RightHand, targetRFore);
    }

    // 6. Legs: two-bone IK onto the (rolling) deck — or concrete push stroke for back (Right) foot
    const deckQ = deck.getWorldQuaternion(new THREE.Quaternion());
    const boardQ = board.getWorldQuaternion(new THREE.Quaternion());
    for (const side of ['Left', 'Right'] as Side[]) {
      let target = deck.localToWorld(this.ankleTargets[side].clone());
      let footPitchX = 0;

      if (kp > 0 && side === 'Right') {
        const restAnkle = this.ankleTargets.Right;
        const ankleH = restAnkle.y - DECK_TOP;
        const groundY = ankleH + 0.004;

        // Clear the toe-side rail (-0.136m) with wide margin (-0.28m) so shoe never clips the deck
        const stepOut = smoothstep(0.0, 0.22, kp) * (1 - smoothstep(0.74, 0.98, kp));
        const kx = THREE.MathUtils.lerp(restAnkle.x, -0.28, stepOut);

        let kz: number;
        let ky: number;
        if (kp < 0.28) {
          // Phase 1: Lift off tail, arc over rail, swing forward beside nose down to concrete
          const t1 = smoothstep(0.0, 0.28, kp);
          kz = THREE.MathUtils.lerp(restAnkle.z, 0.34, t1);
          ky = THREE.MathUtils.lerp(restAnkle.y, groundY, t1) + Math.sin(t1 * Math.PI) * 0.075;
          footPitchX = -0.18 * Math.sin(t1 * Math.PI);
        } else if (kp < 0.64) {
          // Phase 2: Plant sole on concrete & drive strongly backward past tail
          const t2 = smoothstep(0.28, 0.64, kp);
          kz = THREE.MathUtils.lerp(0.34, -0.48, t2);
          const toeOff = smoothstep(0.54, 0.64, kp);
          ky = groundY + toeOff * 0.055;
          footPitchX = 0.36 * toeOff;
        } else {
          // Phase 3: Lift cleanly over the rail and place back onto the rear tail
          const t3 = smoothstep(0.64, 1.0, kp);
          kz = THREE.MathUtils.lerp(-0.48, restAnkle.z, t3);
          ky = THREE.MathUtils.lerp(groundY + 0.055, restAnkle.y, t3) + Math.sin(t3 * Math.PI) * 0.085;
          footPitchX = 0.36 * (1 - t3);
        }

        target = board.localToWorld(new THREE.Vector3(kx, ky, kz));
      }

      const normPole = this.boardDir(-1, -0.15, side === 'Left' ? 0.25 : -0.1);
      const kpPole =
        side === 'Left'
          ? this.boardDir(-0.45, -0.04, 0.89)
          : this.boardDir(-0.32, 0.14, 0.93);
      const bertPole =
        side === 'Left'
          ? this.boardDir(-0.52, 0.82, 0.18)
          : this.boardDir(-0.68, 0.16, -0.72);
      const indyPole =
        side === 'Left'
          ? this.boardDir(-0.75, 0.35, 0.55)
          : this.boardDir(-0.80, 0.30, -0.52);
      const targetPole = normPole.lerp(kpPole, kpEnv).lerp(bertPole, bert).lerp(indyPole, indy);
      this.solveLeg(side, target, targetPole);

      // Feet stay planted on the griptape (front foot turns forward during push; back foot pitches on stroke)
      const toeYaw =
        TOE_YAW[side] + (side === 'Left' ? 0.85 * kpEnv : 1.15 * kpEnv);
      const yaw = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, toeYaw);
      const baseQ = kp > 0 && side === 'Right' ? boardQ : deckQ;
      const footQ = baseQ.clone().multiply(yaw).multiply(this.footRestInDeck[side]);
      if (Math.abs(footPitchX) > 1e-4) {
        const pitchQ = new THREE.Quaternion().setFromAxisAngle(boardX, footPitchX);
        footQ.premultiply(pitchQ);
      }
      this.setBoneWorldQuat(b[`${side}Foot`], footQ);
    }
  }

  /** Height lookup of the controller's park, cached so the per-frame update allocates nothing. */
  private sampleRideHeight(ctrl: SurfskateController): (x: number, z: number) => number {
    if (this.rideHeightSource !== ctrl) {
      this.rideHeightSource = ctrl;
      const park = ctrl['park'];
      this.rideHeightAt = (x, z) => park.evaluateHeight(x, z);
    }
    return this.rideHeightAt;
  }

  public update(dt: number, ctrl: SurfskateController): void {
    // 1. Align root position & surface-normal tilt
    this.root.position.copy(ctrl.position);

    // Board yaw relative to travel: tail slid out (Bert slide) or the full FS Reverse 360 spin
    const visHeading = ctrl.heading + ctrl.boardYawOffset;
    const forward = this.tmpForward.set(-Math.sin(visHeading), 0, -Math.cos(visHeading)).normalize();
    const up = this.tmpUp;
    if (ctrl.isGrounded) {
      up.copy(ctrl.currentSurface.normal).lerp(this.tmpWorldUp, 0.32).normalize();
    } else {
      up.set(0, 1, 0);
    }
    const right = this.tmpRight.crossVectors(forward, up).normalize();
    const orthoForward = this.tmpOrthoForward.crossVectors(up, right).normalize();
    const negOrthoForward = this.tmpNegOrthoForward.copy(orthoForward).negate();

    this.tmpRotMatrix.makeBasis(right, up, negOrthoForward);
    this.root.quaternion.setFromRotationMatrix(this.tmpRotMatrix);

    // 2. Deck Lean (`DeckMesh`) and board separation during bail
    if (this.boardGroup) {
      if (ctrl.isBailing) {
        const p = 1.0 - Math.max(0, ctrl.bailTimer / ctrl.bailDuration);
        // Board slides ahead on the concrete, then glides back under feet as skater recovers
        const boardDisplace = p < 0.75
          ? Math.min(1.35, p * 2.8)
          : Math.max(0, 1.35 * (1.0 - (p - 0.75) / 0.25));
        this.boardGroup.position.set(
          Math.sin(p * Math.PI) * 0.12,
          0.01,
          boardDisplace
        );
        this.boardGroup.rotation.set(
          0.04 * Math.sin(p * Math.PI),
          0.10 * Math.sin(p * Math.PI),
          0.26 * Math.sin(p * Math.PI)
        );
      } else {
        this.boardGroup.position.set(0, 0, 0);
        this.boardGroup.rotation.set(0, 0, 0);
      }
    }

    // 2b. Contact shadow follows the ride surface itself (the root is tilted only part of the way)
    const contact = this.contactShadowState;
    contact.position.copy(ctrl.position);
    contact.surfaceHeight = ctrl.currentSurface.height;
    contact.surfaceNormal.copy(ctrl.currentSurface.normal);
    contact.forward.copy(forward);
    // The garage floor is flat although its dummy controller still references a real park
    contact.heightAt = ctrl.currentSurface.zoneName === 'Garage' ? null : this.sampleRideHeight(ctrl);
    contact.boardOffsetX = this.boardGroup ? -this.boardGroup.position.x : 0;
    contact.boardOffsetForward = this.boardGroup ? this.boardGroup.position.z : 0;
    contact.frontAxle = this.baseFrontTruckZ * this.activeBoardSpec.deckScale.z - 0.03;
    contact.rearAxle = this.baseRearTruckZ * this.activeBoardSpec.deckScale.z;
    this.contactShadow.update(dt, contact, this.root);

    const groundedLean = ctrl.isGrounded ? ctrl.leanAngle : 0;

    if (this.deckMesh && !ctrl.isBailing) {
      const b = ctrl.isGrounded ? ctrl.bertSlideAmount : 0;
      const indy = !ctrl.isGrounded ? ctrl.indyGrabAmount : 0;
      const deckRoll = groundedLean * (1 - b) * (1 - indy) - 0.34 * b - 0.36 * indy;
      const deckPitch = -0.18 * b + 0.16 * indy;
      this.deckMesh.rotation.set(deckPitch, 0, deckRoll);
    }

    // 3. Dual-Axis Front Surf-Adapter Truck (`FrontTruckPivot`) & Rear Truck (`RearTruckPivot`)
    if (this.frontTruckPivot) {
      if (ctrl.isGrounded) {
        // Exaggerated Carver C7 / YOW Meraki surf-truck swing (~1.35x articulation + quick spring lead-in)
        const leadIn = THREE.MathUtils.clamp((ctrl.leanRate || 0) * 0.042, -0.26, 0.26);
        const pumpKick =
          (ctrl.lastPumpSurge || 0) > 0.05
            ? Math.sign(ctrl.frontTruckYaw || ctrl.leanAngle || ctrl.leanRate || 0) *
              (ctrl.lastPumpSurge || 0) *
              0.12
            : 0;
        const targetFrontYaw = THREE.MathUtils.clamp(
          ctrl.frontTruckYaw * 1.35 + leadIn + pumpKick,
          -1.28,
          1.28
        );
        this.visualFrontTruckYaw +=
          (targetFrontYaw - this.visualFrontTruckYaw) * Math.min(1, dt * 28.0);
      } else {
        this.visualFrontTruckYaw += (0 - this.visualFrontTruckYaw) * Math.min(1, dt * 18.0);
      }
      this.frontTruckPivot.rotation.set(0, -this.visualFrontTruckYaw, groundedLean * 0.42);
    }
    if (this.rearTruckPivot) {
      this.rearTruckPivot.rotation.set(0, ctrl.isGrounded ? -ctrl.rearTruckYaw : 0, groundedLean * 0.2);
    }

    // 4. Spin wheels based on riding speed (radius 0.035m = 70mm surfskate wheel)
    if (ctrl.isGrounded && Math.abs(ctrl.speed) > 0.02) {
      const rollDelta = (ctrl.speed * dt) / 0.035;
      for (let i = 0; i < this.wheels.length; i++) {
        this.wheels[i].rotateY(rollDelta);
      }
    }

    // 4. Full-body skeletal surf pose (leg IK on the deck, crouch, lean, torso twist, arms, head)
    if (this.hasSkeleton) {
      this.poseSkeleton(ctrl, dt);
    }

    // 4b. Live spring-pendulum physics for Santa hat tail & bobbing pom-pom
    if (this.characterId === 'santa' && this.hatBaseGroup) {
      this.updateSantaHatPhysics(dt, ctrl);
    } else {
      this.hatPhysicsInitialized = false;
    }

    // 5. Dynamic hair wind, flutter & inertia simulation (female skater Sophie)
    if (this.hairUniforms) {
      this.hairElapsed += dt;

      // Compute world travel velocity of the skater
      const worldVel = this.tmpWorldVel;
      if (ctrl.isGrounded) {
        const pitch = ctrl.pitchAngle || 0;
        const vy = Math.sin(pitch) * ctrl.speed;
        worldVel.set(-Math.sin(ctrl.heading) * ctrl.speed, vy, -Math.cos(ctrl.heading) * ctrl.speed);
      } else {
        worldVel.copy(ctrl.velocity);
      }

      // Apparent wind blows opposite to movement direction
      const targetWind = this.tmpTargetWind.copy(worldVel).negate();
      if (ctrl.speed < 0.2) {
        // At standstill / calm, let hair rest naturally
        targetWind.set(0, 0, 0);
      }

      const smoothFactor = Math.min(1.0, dt * 7.0);
      this.smoothedHairWind.lerp(targetWind, smoothFactor);

      // Centrifugal inertia: slight outward lag during sharp carves
      const turnRate = ctrl.smoothedYawRate || 0;
      const targetInertia = this.tmpTargetInertia.copy(right).multiplyScalar(-turnRate * ctrl.speed * 0.08);
      this.smoothedHairInertia.lerp(targetInertia, Math.min(1.0, dt * 10.0));

      const flutterIntensity =
        THREE.MathUtils.clamp((ctrl.speed - 1.0) / 4.0, 0.0, 1.0) +
        (ctrl.snapActive ? 0.4 : 0.0) +
        (ctrl.bertSlideActive ? 0.3 : 0.0);

      this.hairUniforms.uHairWind.value.copy(this.smoothedHairWind);
      this.hairUniforms.uHairTurnInertia.value.copy(this.smoothedHairInertia);
      this.hairUniforms.uHairFlutter.value = flutterIntensity;
      this.hairUniforms.uHairTime.value = this.hairElapsed;
    }

    // 6. Update Spray / Coping Spark Particles & Carve Ribbon Trail
    this.updateParticlesAndTrail(dt, ctrl, right, up);
  }

  /** Spawn one particle of the given kind at the board's rail / tail / wheels. */
  private emitParticle(
    kind: 0 | 1 | 2 | 3 | 4,
    ctrl: SurfskateController,
    fwd: THREE.Vector3,
    right: THREE.Vector3,
    up: THREE.Vector3,
    side: number
  ): void {
    const i = this.nextParticleIdx;
    this.nextParticleIdx = (this.nextParticleIdx + 1) % this.maxParticles;
    const i3 = i * 3;
    const r = Math.random;

    const isPumpFlash = kind === 2 && ctrl.perfectPumpFlashTimer > 0;
    const isRearDrift = kind === 3 || kind === 4;

    // Origin: along the outside rail, biased toward the tail, or directly at rear/front wheels
    const along = isRearDrift
      ? -0.25 + (r() - 0.5) * 0.06
      : isPumpFlash
      ? (r() < 0.5 ? 0.24 : -0.24) + (r() - 0.5) * 0.08
      : -0.32 + r() * 0.42;
    const wheelTrack = isRearDrift ? 0.105 : isPumpFlash ? 0.10 : 0.12;
    const p = this.tmpParticlePos
      .copy(ctrl.position)
      .addScaledVector(fwd, along)
      .addScaledVector(right, side * (wheelTrack + r() * (isRearDrift ? 0.03 : 0.05)))
      .addScaledVector(up, (isRearDrift ? 0.028 : isPumpFlash ? 0.035 : 0.05) + r() * (isRearDrift ? 0.02 : 0.04));
    this.particlePositions[i3] = p.x;
    this.particlePositions[i3 + 1] = p.y;
    this.particlePositions[i3 + 2] = p.z;

    // Velocity: a curved fan thrown outward + up, trailing behind the board
    const speedCarry = Math.min(1.5, ctrl.speed * 0.15);
    let out: number, lift: number, back: number, jitter: number;
    if (kind === 4) {
      out = 1.0 + r() * 1.8; lift = 0.5 + r() * 1.1; back = 0.9 + r() * 1.5 + speedCarry * 0.6; jitter = 0.45;
    } else if (kind === 3) {
      out = 0.55 + r() * 0.9; lift = 0.25 + r() * 0.45; back = 0.5 + r() * 0.9 + speedCarry * 0.4; jitter = 0.28;
    } else if (kind === 2) {
      out = (r() - 0.5) * 3;
      lift = (isPumpFlash ? 1.2 : 0.8) + r() * 2.2;
      back = (isPumpFlash ? 1.0 : 1.5) + r() * 2.5 + speedCarry;
      jitter = 1.2;
    } else if (kind === 1) {
      out = 0.6 + r() * 1.2; lift = 0.3 + r() * 0.8; back = 0.3 + r() * 0.6; jitter = 0.5;
    } else {
      out = 2.2 + r() * 4.0; lift = 1.8 + r() * 3.6; back = 0.2 + r() * 1.4 + speedCarry; jitter = 0.9;
    }
    const v = this.tmpParticleVel
      .set(0, 0, 0)
      .addScaledVector(right, side * out)
      .addScaledVector(up, lift)
      .addScaledVector(fwd, -back);
    this.particleVelocities[i3] = v.x + (r() - 0.5) * jitter;
    this.particleVelocities[i3 + 1] = v.y + (r() - 0.5) * jitter * 0.5;
    this.particleVelocities[i3 + 2] = v.z + (r() - 0.5) * jitter;
    this.hasActiveParticles = true;
    this.particleMesh.visible = true;

    let cr: number, cg: number, cb: number, size: number, life: number, alpha: number;
    if (kind === 4) {
      // Subtle rear-wheel urethane micro-spark on edge of Bert slide
      cr = 1.0;
      cg = 0.62 + r() * 0.24;
      cb = 0.20 + r() * 0.12;
      size = 0.020 + r() * 0.018;
      life = 0.14 + r() * 0.12;
      alpha = 0.68 + r() * 0.24;
    } else if (kind === 3) {
      // Subtle pale warm urethane drift wisp from rear wheels
      if (this.activeBoardSpec.goldTrail) {
        cr = 1.0; cg = 0.85; cb = 0.45;
      } else {
        cr = 0.95; cg = 0.72 + r() * 0.16; cb = 0.48 + r() * 0.14;
      }
      size = 0.085 + r() * 0.085;
      life = 0.26 + r() * 0.20;
      alpha = 0.16 + r() * 0.10;
    } else if (kind === 2) {
      // Hot golden-orange coping / perfect-pump sparks
      cr = 1.0;
      cg = isPumpFlash ? 0.82 + r() * 0.18 : 0.55 + r() * 0.35;
      cb = isPumpFlash ? 0.28 : 0.12;
      size = (isPumpFlash ? 0.048 : 0.035) + r() * 0.035;
      life = (isPumpFlash ? 0.32 : 0.25) + r() * 0.25;
      alpha = 1.0;
    } else if (kind === 1) {
      // Warm sunset-orange glow puff (or molten champagne-gold on Golden Pretzel Pro)
      if (this.activeBoardSpec.goldTrail) {
        cr = 1.0; cg = 0.78 + r() * 0.14; cb = 0.22 + r() * 0.14;
      } else {
        cr = 1.0; cg = 0.42 + r() * 0.12; cb = 0.1;
      }
      size = 0.3 + r() * 0.3; life = 0.8 + r() * 0.6; alpha = 0.26 + r() * 0.14;
    } else {
      // Glowing spray droplets (deep orange to golden, or pure liquid gold on Golden Pretzel Pro)
      const w = r();
      if (this.activeBoardSpec.goldTrail) {
        cr = 1.0; cg = 0.74 + w * 0.22; cb = 0.18 + w * 0.24;
      } else {
        cr = 1.0; cg = 0.38 + w * 0.4; cb = 0.06 + w * 0.12;
      }
      size = 0.045 + r() * 0.09; life = 0.55 + r() * 0.55; alpha = 0.8 + r() * 0.2;
    }
    this.particleColors[i3] = cr;
    this.particleColors[i3 + 1] = cg;
    this.particleColors[i3 + 2] = cb;
    this.particleKind[i] = kind;
    this.particleLife[i] = life;
    this.particleMaxLife[i] = life;
    this.particleBaseSize[i] = size;
    this.particleSize[i] = size;
    this.particleBaseAlpha[i] = alpha;
    this.particleAlpha[i] = alpha;
  }

  private updateParticlesAndTrail(
    dt: number,
    ctrl: SurfskateController,
    right: THREE.Vector3,
    up: THREE.Vector3
  ): void {
    this.trailElapsedSec += dt;
    // Emit spray during snaps / slides / reverses, sparks during coping grinds.
    const spray = ctrl.sprayIntensity;
    const fwd = this.tmpFwd.set(-Math.sin(ctrl.heading), 0, -Math.cos(ctrl.heading));
    // Spray flies off the OUTSIDE rail of the turn, like water off a surfboard
    const side = -Math.sign(ctrl.leanAngle || 1);
    if (ctrl.isGrinding) {
      const sparkCount = this.currentQuality === 'low' ? 2 : this.currentQuality === 'medium' ? 3 : 5;
      for (let i = 0; i < sparkCount; i++) this.emitParticle(2, ctrl, fwd, right, up, side);
    } else if (spray > 0.15) {
      // Fresh burst when a trick starts (spray jumps up), then a steady fan while it lasts
      const scale = this.currentQuality === 'low' ? 0.35 : this.currentQuality === 'medium' ? 0.65 : 1.0;
      const burst = Math.round((spray > 0.9 && this.prevSpray < 0.5 ? 80 : 0) * scale);
      const droplets = Math.max(1, Math.round((burst + 10 * spray) * scale));
      for (let i = 0; i < droplets; i++) this.emitParticle(0, ctrl, fwd, right, up, side);
      const mist = Math.round(((burst ? 16 : 0) + (Math.random() < spray ? 2 : 0)) * scale);
      for (let i = 0; i < mist; i++) this.emitParticle(1, ctrl, fwd, right, up, side);
    }
    this.prevSpray = spray;

    // Subtle urethane drift wisps & micro-sparks from the rear wheels during hard carves on the edge of traction
    if (
      ctrl.isGrounded &&
      !ctrl.isGrinding &&
      !ctrl.isSlidingNow &&
      ctrl.railDriftIntensity > 0.65
    ) {
      const driftExcess = THREE.MathUtils.clamp((ctrl.railDriftIntensity - 0.65) / 0.35, 0.15, 1.0);
      const qScale = this.currentQuality === 'low' ? 0.35 : this.currentQuality === 'medium' ? 0.65 : 1.0;
      if (Math.random() < (0.45 + 0.55 * driftExcess) * qScale) {
        this.emitParticle(3, ctrl, fwd, right, up, side);
      }
      if (Math.random() < (0.28 + 0.55 * driftExcess) * qScale) {
        this.emitParticle(4, ctrl, fwd, right, up, side);
      }
    }

    // Golden sparks & glow burst at the wheels during Perfect Pump flash!
    if (ctrl.perfectPumpFlashTimer > 0) {
      const flashCount = this.currentQuality === 'low' ? 2 : 4;
      for (let i = 0; i < flashCount; i++) {
        const wheelSide = Math.random() < 0.5 ? -1 : 1;
        this.emitParticle(2, ctrl, fwd, right, up, wheelSide);
      }
      if (Math.random() < 0.35) {
        this.emitParticle(1, ctrl, fwd, right, up, Math.random() < 0.5 ? -1 : 1);
      }
    }

    if (this.hasActiveParticles) {
      let anyAlive = false;
      for (let i = 0; i < this.maxParticles; i++) {
        if (this.particleLife[i] <= 0) {
          this.particleAlpha[i] = 0;
          continue;
        }
        this.particleLife[i] -= dt;
        const kind = this.particleKind[i];
        const t = Math.max(0, this.particleLife[i] / this.particleMaxLife[i]); // 1 -> 0
        const i3 = i * 3;
        const gravity = kind === 1 ? 0.6 : kind === 3 ? 0.4 : kind === 4 ? 5.5 : kind === 2 ? 6.0 : 7.5;
        const drag = kind === 1 ? 2.6 : kind === 3 ? 3.2 : kind === 4 ? 1.2 : kind === 2 ? 0.6 : 1.1;
        const dk = Math.exp(-drag * dt);
        this.particleVelocities[i3] *= dk;
        this.particleVelocities[i3 + 2] *= dk;
        this.particleVelocities[i3 + 1] = this.particleVelocities[i3 + 1] * dk - gravity * dt;
        this.particlePositions[i3] += this.particleVelocities[i3] * dt;
        this.particlePositions[i3 + 1] += this.particleVelocities[i3 + 1] * dt;
        this.particlePositions[i3 + 2] += this.particleVelocities[i3 + 2] * dt;

        if (kind === 1) {
          // Mist puffs swell and fade softly
          this.particleSize[i] = this.particleBaseSize[i] * (1 + (1 - t) * 2.2);
          this.particleAlpha[i] = this.particleBaseAlpha[i] * Math.sin(Math.PI * Math.min(1, (1 - t) * 1.4 + 0.15)) * t;
        } else if (kind === 3) {
          // Rear urethane drift wisps expand gently and dissipate
          this.particleSize[i] = this.particleBaseSize[i] * (1 + (1 - t) * 1.35);
          this.particleAlpha[i] = this.particleBaseAlpha[i] * Math.sin(Math.PI * Math.min(1, (1 - t) * 1.3 + 0.15)) * t;
        } else if (kind === 2 || kind === 4) {
          // Sparks & micro-sparks flicker and shrink
          this.particleSize[i] = this.particleBaseSize[i] * (0.4 + 0.6 * t);
          this.particleAlpha[i] = this.particleBaseAlpha[i] * t * (0.7 + 0.3 * Math.random());
        } else {
          // Droplets shrink a little and fade out
          this.particleSize[i] = this.particleBaseSize[i] * (0.55 + 0.45 * t);
          this.particleAlpha[i] = this.particleBaseAlpha[i] * Math.pow(t, 0.8);
        }
        if (this.particleLife[i] <= 0) {
          this.particleAlpha[i] = 0;
        } else {
          anyAlive = true;
        }
      }
      const attrs = this.particleMesh.geometry.attributes;
      attrs.position.needsUpdate = true;
      attrs.color.needsUpdate = true;
      attrs.aSize.needsUpdate = true;
      attrs.aAlpha.needsUpdate = true;

      if (!anyAlive) {
        this.hasActiveParticles = false;
        this.particleMesh.visible = false;
      }
    }

    // Reset carve trail when bailing so post-bail recovery never bridges across the park
    if (ctrl.isBailing) {
      if (this.trailSegmentCount > 0) {
        this.resetTrail();
      }
      return;
    }

    // Update carve ribbon trail when grounded and moving
    if (ctrl.isGrounded && ctrl.speed > 1.2) {
      // Teleport / big-jump guard: break the ribbon instead of connecting distant points
      const maxJumpDistSq = this.maxTrailJumpDist * this.maxTrailJumpDist;
      if (
        this.trailSegmentCount > 0 &&
        ctrl.position.distanceToSquared(this.lastTrailPos) > maxJumpDistSq
      ) {
        this.resetTrail();
      }

      // Skip zero-delta frames once a first sample is already anchored
      if (
        this.trailSegmentCount > 0 &&
        ctrl.position.distanceToSquared(this.lastTrailPos) < 1e-6
      ) {
        return;
      }

      const halfW = 0.095 + Math.abs(ctrl.leanAngle) * 0.08;
      const lift = this.tmpTrailLift.copy(up).multiplyScalar(0.025);
      const pL = this.tmpTrailL.copy(ctrl.position).addScaledVector(right, -halfW).add(lift);
      const pR = this.tmpTrailR.copy(ctrl.position).addScaledVector(right, halfW).add(lift);

      // Determine Thaneline / Overdrive color for new vertices
      const isBertOrLayback = ctrl.bertSlideActive || ctrl.laybackActive;
      const isSnapOrReverse = ctrl.snapActive || ctrl.reverseActive;
      const isSlideTrick = isBertOrLayback || isSnapOrReverse;
      const isSurfZone = ctrl.isSurfZoneActive;
      const isPumpFlash = ctrl.perfectPumpFlashTimer > 0;
      const isEdgeDrift = !isSlideTrick && ctrl.railDriftIntensity > 0.65;
      const driftBlend = isEdgeDrift
        ? THREE.MathUtils.clamp((ctrl.railDriftIntensity - 0.65) / 0.35, 0, 1) * 0.55
        : 0;

      // Base: subtle dark urethane track on concrete (or exclusive golden-amber Thaneline for Golden Pretzel Pro)
      const hasGoldTrail = this.activeBoardSpec.goldTrail;
      let lR = 0.11, lG = 0.12, lB = 0.14;
      let rR = 0.11, rG = 0.12, rB = 0.14;

      if (hasGoldTrail) {
        const goldPulse = Math.sin(this.trailElapsedSec * 11.0) * 0.5 + 0.5;
        lR = 1.0;
        lG = THREE.MathUtils.lerp(0.68, 0.88, goldPulse);
        lB = THREE.MathUtils.lerp(0.12, 0.34, goldPulse);
        rR = 1.0;
        rG = THREE.MathUtils.lerp(0.88, 0.68, goldPulse);
        rB = THREE.MathUtils.lerp(0.34, 0.12, goldPulse);
      } else if (driftBlend > 0) {
        lR = THREE.MathUtils.lerp(lR, 0.85, driftBlend);
        lG = THREE.MathUtils.lerp(lG, 0.36, driftBlend);
        lB = THREE.MathUtils.lerp(lB, 0.12, driftBlend);
        rR = THREE.MathUtils.lerp(rR, 0.85, driftBlend);
        rG = THREE.MathUtils.lerp(rG, 0.36, driftBlend);
        rB = THREE.MathUtils.lerp(rB, 0.12, driftBlend);
      }

      if (isBertOrLayback) {
        if (hasGoldTrail) {
          lR = 1.0; lG = 0.76; lB = 0.12;
          rR = 1.0; rG = 0.86; rB = 0.28;
        } else {
          // Sunset-Orange Thanelines (#ff6a1a)
          lR = 1.0; lG = 0.416; lB = 0.102;
          rR = 1.0; rG = 0.416; rB = 0.102;
        }
      } else if (isSnapOrReverse) {
        if (hasGoldTrail) {
          lR = 1.0; lG = 0.92; lB = 0.42;
          rR = 1.0; rG = 0.78; rB = 0.16;
        } else {
          // Electric-Cyan Thanelines (#00e5ff)
          lR = 0.0; lG = 0.898; lB = 1.0;
          rR = 0.0; rG = 0.898; rB = 1.0;
        }
      }

      if (isSurfZone) {
        // Cyan-Gold Overdrive Shimmer under the board (pure champagne-gold shimmer on Golden Pretzel Pro)
        const shimmer = Math.sin(this.trailElapsedSec * 9.0) * 0.5 + 0.5;
        const cyanR = hasGoldTrail ? 1.0 : 0.0;
        const cyanG = hasGoldTrail ? 0.94 : 0.9;
        const cyanB = hasGoldTrail ? 0.52 : 1.0;
        const goldR = 1.0, goldG = 0.82, goldB = 0.12;

        if (isSlideTrick) {
          // Slide trick in Surf-Zone: vivid dual-tone electric boost!
          lR = THREE.MathUtils.lerp(lR, cyanR, 0.45);
          lG = THREE.MathUtils.lerp(lG, cyanG, 0.45);
          lB = THREE.MathUtils.lerp(lB, cyanB, 0.45);

          rR = THREE.MathUtils.lerp(rR, goldR, 0.45);
          rG = THREE.MathUtils.lerp(rG, goldG, 0.45);
          rB = THREE.MathUtils.lerp(rB, goldB, 0.45);
        } else {
          // Pure shimmering overdrive ribbon
          lR = THREE.MathUtils.lerp(cyanR, goldR, shimmer);
          lG = THREE.MathUtils.lerp(cyanG, goldG, shimmer);
          lB = THREE.MathUtils.lerp(cyanB, goldB, shimmer);

          rR = THREE.MathUtils.lerp(goldR, cyanR, shimmer);
          rG = THREE.MathUtils.lerp(goldG, cyanG, shimmer);
          rB = THREE.MathUtils.lerp(goldB, cyanB, shimmer);
        }
      }

      if (isPumpFlash) {
        // Radiant golden spark flash pulse at wheels
        const flashFactor = Math.min(1.0, ctrl.perfectPumpFlashTimer / 0.45);
        lR = THREE.MathUtils.lerp(lR, 1.0, flashFactor);
        lG = THREE.MathUtils.lerp(lG, 0.92, flashFactor);
        lB = THREE.MathUtils.lerp(lB, 0.25, flashFactor);

        rR = THREE.MathUtils.lerp(rR, 1.0, flashFactor);
        rG = THREE.MathUtils.lerp(rG, 0.92, flashFactor);
        rB = THREE.MathUtils.lerp(rB, 0.25, flashFactor);
      }

      // Dynamically adjust trail mesh opacity
      const trailMat = this.trailMesh.material as THREE.MeshBasicMaterial;
      const targetOpacity =
        isSlideTrick || isSurfZone || isPumpFlash
          ? 0.94
          : hasGoldTrail
            ? 0.76
            : 0.42 + 0.20 * driftBlend;
      trailMat.opacity = THREE.MathUtils.lerp(trailMat.opacity, targetOpacity, Math.min(1, 8.0 * dt));

      // Shift only active trail vertices and colors down (never uninitialized slots)
      const shiftEnd = Math.min(this.trailSegmentCount, this.maxTrailSegments - 1);
      for (let i = shiftEnd; i > 0; i--) {
        const dst = i * 6;
        const src = (i - 1) * 6;
        for (let k = 0; k < 6; k++) {
          this.trailPositions[dst + k] = this.trailPositions[src + k];
          this.trailColors[dst + k] = this.trailColors[src + k] * 0.982; // smooth fade towards tail
        }
      }
      this.trailPositions[0] = pL.x;
      this.trailPositions[1] = pL.y;
      this.trailPositions[2] = pL.z;
      this.trailPositions[3] = pR.x;
      this.trailPositions[4] = pR.y;
      this.trailPositions[5] = pR.z;

      this.trailColors[0] = lR;
      this.trailColors[1] = lG;
      this.trailColors[2] = lB;
      this.trailColors[3] = rR;
      this.trailColors[4] = rG;
      this.trailColors[5] = rB;

      this.lastTrailPos.copy(ctrl.position);
      this.trailSegmentCount = Math.min(this.trailSegmentCount + 1, this.maxTrailSegments);

      const tGeo = this.trailMesh.geometry;
      if (this.trailSegmentCount >= 2) {
        tGeo.setDrawRange(0, (this.trailSegmentCount - 1) * 6);
        this.trailMesh.visible = this.currentQuality !== 'low';
      } else {
        tGeo.setDrawRange(0, 0);
        this.trailMesh.visible = false;
      }
      tGeo.attributes.position.needsUpdate = true;
      tGeo.attributes.color.needsUpdate = true;
    } else {
      const trailMat = this.trailMesh.material as THREE.MeshBasicMaterial;
      trailMat.opacity = THREE.MathUtils.lerp(trailMat.opacity, 0.35, Math.min(1, 4.0 * dt));
      this.trailMesh.visible = this.currentQuality !== 'low' && this.trailSegmentCount >= 2;
    }
  }

  /**
   * Inject procedural wind, flutter, and centrifugal inertia deformation into hair materials.
   * Runs 100% on GPU in vertex shader with cross-platform WebGL 1/2 compatibility.
   */
  private attachHairWindShader(
    material: THREE.Material,
    uniforms: HairWindUniforms,
    cacheKey: string
  ): void {
    material.customProgramCacheKey = () => cacheKey;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uHairWind = uniforms.uHairWind;
      shader.uniforms.uHairTurnInertia = uniforms.uHairTurnInertia;
      shader.uniforms.uHairFlutter = uniforms.uHairFlutter;
      shader.uniforms.uHairTime = uniforms.uHairTime;

      shader.vertexShader = shader.vertexShader.replace(
        'void main()',
        `
        uniform vec3 uHairWind;
        uniform vec3 uHairTurnInertia;
        uniform float uHairFlutter;
        uniform float uHairTime;

        void main()
        `
      );

      const projectTarget = '#include <project_vertex>';
      const projectReplacement = `
        // --- SOPHIE PURE BACKWARD HAIR WIND SIMULATION ---
        // Roots at crown (Y > 1.63) are anchored; ends (Y < 1.60) flex smoothly
        float rootFactor = clamp((1.63 - position.y) / 0.55, 0.0, 1.0);
        float flex = pow(rootFactor, 1.6);
        float backWeight = smoothstep(-0.06, 0.04, position.x);
        flex *= mix(0.15, 1.0, backWeight);

        vec4 hairWorldPos = modelMatrix * vec4( transformed, 1.0 );
        float windSpeed = length(uHairWind);

        // Horizontal backward wind direction: strictly backwards along the travel path
        vec3 windDir = vec3(0.0);
        if (windSpeed > 0.05) {
          windDir = normalize(vec3(uHairWind.x, 0.0, uHairWind.z));
        }

        // Pure backward aerodynamic deflection: streams backwards, stronger with speed
        float windPushMag = (windSpeed * 0.038) * flex;
        windPushMag = min(windPushMag, 0.35 * flex);
        vec3 backwardDeflection = windDir * windPushMag;

        // Slight lift so trailing strands float cleanly off the shoulders
        backwardDeflection.y += windPushMag * 0.16 * backWeight;

        hairWorldPos.xyz += backwardDeflection;

        vec4 mvPosition = viewMatrix * hairWorldPos;
        gl_Position = projectionMatrix * mvPosition;
      `;

      shader.vertexShader = shader.vertexShader.replace(projectTarget, projectReplacement);
    };
  }

  /**
   * Build authentic, realistic surfskate trucks physically connecting the deck to the wheels:
   * - Front: Surfskate swing-arm adapter (Carver C7 / YOW Meraki style) with encapsulated spring drum,
   *   swivel bearing housing, angled kingpin, vibrant orange urethane bushings, washers, locknut,
   *   sculpted T-hanger, axle rod, speed rings and outer wheel nuts.
   * - Rear: Standard surfskate / reverse-kingpin rear truck with cast baseplate, pivot cup,
   *   angled kingpin, orange urethane bushings, cupped washers, locknut, sculpted T-hanger,
   *   axle rod, and outer wheel nuts.
   * - Baseplates & Riser Pads mounted flush beneath DeckMesh.
   * Replaces the crude floating placeholder rods from the base model.
   */
  private attachRealisticSurfskateTrucks(): void {
    if (!this.deckMesh || !this.frontTruckPivot || !this.rearTruckPivot) return;

    // 1. Hide legacy crude placeholder rods & cubes from original GLB
    const legacyPlaceholders = new Set([
      'FrontSurfAdapterArm',
      'FrontBushing',
      'FrontAxle',
      'RearAxle',
    ]);
    this.boardGroup?.traverse((child) => {
      if (legacyPlaceholders.has(child.name)) {
        child.visible = false;
      }
    });

    // 2. Remove previously attached realistic truck meshes if reloading
    const removeExisting = (parent: THREE.Object3D) => {
      for (let i = parent.children.length - 1; i >= 0; i--) {
        const child = parent.children[i];
        if (child.name.startsWith('RealisticTruck_')) {
          parent.remove(child);
          if ((child as THREE.Mesh).geometry) {
            (child as THREE.Mesh).geometry.dispose();
          }
        }
      }
    };
    removeExisting(this.deckMesh);
    removeExisting(this.frontTruckPivot);
    removeExisting(this.rearTruckPivot);

    // 3. Materials
    // Brushed cast aluminum for baseplates, swing-arm & hangers
    const matAlu = new THREE.MeshStandardMaterial({
      name: 'SkaterTruck_Alu',
      color: 0xd8dde4,
      metalness: 0.82,
      roughness: 0.28,
    });
    // High-density damping rubber for riser pads and pivot cups
    const matRubber = new THREE.MeshStandardMaterial({
      name: 'SkaterTruck_Rubber',
      color: 0x16181c,
      roughness: 0.85,
      metalness: 0.1,
    });
    // High-rebound orange urethane for surfskate bushings
    const matBushing = new THREE.MeshStandardMaterial({
      name: 'SkaterTruck_Bushing',
      color: 0xff6a1a,
      roughness: 0.38,
      metalness: 0.05,
    });
    // Dark oxide steel for mounting screws, kingpin shaft & locknuts
    const matSteel = new THREE.MeshStandardMaterial({
      name: 'SkaterTruck_Steel',
      color: 0x22252a,
      metalness: 0.85,
      roughness: 0.3,
    });
    // Polished precision steel for washers, bearing caps & axle rods
    const matPolishedSteel = new THREE.MeshStandardMaterial({
      name: 'SkaterTruck_Polished',
      color: 0xc8cdd4,
      metalness: 0.90,
      roughness: 0.20,
    });

    const transformGeo = (
      geo: THREE.BufferGeometry,
      pos: [number, number, number],
      rot?: [number, number, number]
    ): THREE.BufferGeometry => {
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
      const q = rot
        ? new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]))
        : new THREE.Quaternion();
      m.compose(p, q, new THREE.Vector3(1, 1, 1));
      const cloned = geo.clone();
      cloned.applyMatrix4(m);
      return cloned;
    };

    const createMergedMesh = (
      geos: THREE.BufferGeometry[],
      material: THREE.Material,
      name: string,
      parent: THREE.Object3D
    ): THREE.Mesh => {
      const merged = BufferGeometryUtils.mergeGeometries(geos);
      for (let i = 0; i < geos.length; i++) {
        geos[i].dispose();
      }
      const mesh = new THREE.Mesh(merged, material);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // -------------------------------------------------------------------------
    // A. DECK MESH: Riser Pads & Baseplates (mounted flush against deck underside)
    // -------------------------------------------------------------------------
    const deckRubberGeos = [
      // Front rubber riser pad (deck underside at Z = 0.25 is Y = 0.105)
      transformGeo(new THREE.BoxGeometry(0.058, 0.005, 0.078), [0, 0.1025, 0.25]),
      // Rear rubber riser pad (deck underside at Z = -0.25 is Y = 0.107)
      transformGeo(new THREE.BoxGeometry(0.058, 0.006, 0.078), [0, 0.104, -0.25]),
      // Rear pivot cup rubber collar (angled 32 deg)
      transformGeo(new THREE.CylinderGeometry(0.0075, 0.0075, 0.010, 12), [0, 0.077, -0.218], [0.55, 0, 0]),
    ];
    createMergedMesh(deckRubberGeos, matRubber, 'RealisticTruck_DeckRubber', this.deckMesh);

    const deckAluGeos = [
      // Front aluminum baseplate mounting flange
      transformGeo(new THREE.BoxGeometry(0.054, 0.006, 0.074), [0, 0.097, 0.25]),
      // Front adapter swivel collar (bearing cup housing)
      transformGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.022, 22), [0, 0.083, 0.25]),
      transformGeo(new THREE.CylinderGeometry(0.0235, 0.0235, 0.004, 22), [0, 0.074, 0.25]),
      // Front baseplate stiffener gussets
      transformGeo(new THREE.BoxGeometry(0.008, 0.016, 0.038), [-0.018, 0.086, 0.25]),
      transformGeo(new THREE.BoxGeometry(0.008, 0.016, 0.038), [0.018, 0.086, 0.25]),
      // Rear aluminum baseplate mounting flange
      transformGeo(new THREE.BoxGeometry(0.054, 0.006, 0.074), [0, 0.098, -0.25]),
      // Rear pivot cup housing
      transformGeo(new THREE.CylinderGeometry(0.010, 0.010, 0.018, 14), [0, 0.079, -0.218], [0.55, 0, 0]),
      // Rear kingpin base boss
      transformGeo(new THREE.BoxGeometry(0.026, 0.016, 0.028), [0, 0.084, -0.260], [-0.35, 0, 0]),
      // Rear center stiffener spine
      transformGeo(new THREE.BoxGeometry(0.012, 0.016, 0.032), [0, 0.088, -0.238]),
    ];
    createMergedMesh(deckAluGeos, matAlu, 'RealisticTruck_DeckAlu', this.deckMesh);

    const boltGeo = new THREE.CylinderGeometry(0.0035, 0.0035, 0.004, 6);
    const deckSteelGeos: THREE.BufferGeometry[] = [];
    for (const bx of [-0.0205, 0.0205]) {
      for (const bz of [-0.026, 0.026]) {
        deckSteelGeos.push(transformGeo(boltGeo, [bx, 0.093, 0.25 + bz]));
        deckSteelGeos.push(transformGeo(boltGeo, [bx, 0.094, -0.25 + bz]));
      }
    }
    boltGeo.dispose();
    createMergedMesh(deckSteelGeos, matSteel, 'RealisticTruck_DeckSteel', this.deckMesh);

    // -------------------------------------------------------------------------
    // B. FRONT TRUCK: Surfskate Swing-Arm Adapter & Hanger (attached to FrontTruckPivot)
    // -------------------------------------------------------------------------
    const frontAluGeos = [
      // Swivel pin drum (rotates inside baseplate swivel collar)
      transformGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.024, 20), [0, 0.014, 0]),
      // Encapsulated torsion spring drum / adapter body
      transformGeo(new THREE.CylinderGeometry(0.020, 0.020, 0.026, 20), [0, 0.003, -0.011]),
      // Swing-arm cast body
      transformGeo(new THREE.BoxGeometry(0.032, 0.018, 0.028), [0, -0.008, -0.018], [-0.60, 0, 0]),
      // Cast T-hanger central eyelet / bushing collar
      transformGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 16), [0, -0.020, -0.027], [-0.75, 0, 0]),
      // Hanger center bridge
      transformGeo(new THREE.BoxGeometry(0.040, 0.018, 0.016), [0, -0.025, -0.030]),
      // Left & right tapered hanger wings
      transformGeo(new THREE.CylinderGeometry(0.008, 0.012, 0.045, 14), [-0.042, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      transformGeo(new THREE.CylinderGeometry(0.012, 0.008, 0.045, 14), [0.042, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      // Left & right axle sleeves (against inner wheel faces)
      transformGeo(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 14), [-0.062, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      transformGeo(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 14), [0.062, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(frontAluGeos, matAlu, 'RealisticTruck_FrontAlu', this.frontTruckPivot);

    const frontBushingGeos = [
      // Board-side orange urethane bushing
      transformGeo(new THREE.CylinderGeometry(0.0135, 0.0145, 0.009, 16), [0, -0.014, -0.020], [-0.75, 0, 0]),
      // Road-side orange urethane bushing
      transformGeo(new THREE.CylinderGeometry(0.0115, 0.013, 0.009, 16), [0, -0.022, -0.024], [-0.75, 0, 0]),
    ];
    createMergedMesh(frontBushingGeos, matBushing, 'RealisticTruck_FrontBushing', this.frontTruckPivot);

    const frontSteelGeos = [
      // Spring preload adjuster hex bolt
      transformGeo(new THREE.CylinderGeometry(0.006, 0.006, 0.005, 6), [0, 0.003, 0.002], [Math.PI * 0.5, 0, 0]),
      // Angled kingpin bolt shaft
      transformGeo(new THREE.CylinderGeometry(0.0048, 0.0048, 0.038, 12), [0, -0.018, -0.022], [-0.75, 0, 0]),
      // Kingpin nylon locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [0, -0.030, -0.028], [-0.75, 0, 0]),
      // Left outer wheel locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [-0.119, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      // Right outer wheel locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [0.119, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(frontSteelGeos, matSteel, 'RealisticTruck_FrontSteel', this.frontTruckPivot);

    const frontPolishedGeos = [
      // Chrome seal cap on swivel pin
      transformGeo(new THREE.CylinderGeometry(0.019, 0.019, 0.003, 20), [0, 0.025, 0]),
      // Board-side cupped bushing washer
      transformGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.002, 16), [0, -0.010, -0.018], [-0.75, 0, 0]),
      // Road-side cupped bushing washer
      transformGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.002, 16), [0, -0.026, -0.026], [-0.75, 0, 0]),
      // Steel axle rod (running through entire hanger & wheels)
      transformGeo(new THREE.CylinderGeometry(0.0045, 0.0045, 0.240, 12), [0, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      // Left outer speed ring washer
      transformGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.0015, 12), [-0.116, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
      // Right outer speed ring washer
      transformGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.0015, 12), [0.116, -0.025, -0.030], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(frontPolishedGeos, matPolishedSteel, 'RealisticTruck_FrontPolished', this.frontTruckPivot);

    // -------------------------------------------------------------------------
    // C. REAR TRUCK: Surfskate Rear Truck & Hanger (attached to RearTruckPivot)
    // -------------------------------------------------------------------------
    const rearAluGeos = [
      // Pivot pin (nests into baseplate rubber pivot cup)
      transformGeo(new THREE.CylinderGeometry(0.0055, 0.0075, 0.026, 12), [0, 0.008, 0.024], [0.55, 0, 0]),
      // Cast T-hanger central eyelet / collar
      transformGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 16), [0, -0.018, -0.005], [-0.65, 0, 0]),
      // Hanger center bridge
      transformGeo(new THREE.BoxGeometry(0.040, 0.018, 0.016), [0, -0.025, 0]),
      // Left & right tapered hanger wings
      transformGeo(new THREE.CylinderGeometry(0.008, 0.012, 0.045, 14), [-0.042, -0.025, 0], [0, 0, Math.PI * 0.5]),
      transformGeo(new THREE.CylinderGeometry(0.012, 0.008, 0.045, 14), [0.042, -0.025, 0], [0, 0, Math.PI * 0.5]),
      // Left & right axle sleeves (against inner wheel faces)
      transformGeo(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 14), [-0.062, -0.025, 0], [0, 0, Math.PI * 0.5]),
      transformGeo(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 14), [0.062, -0.025, 0], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(rearAluGeos, matAlu, 'RealisticTruck_RearAlu', this.rearTruckPivot);

    const rearBushingGeos = [
      // Board-side orange urethane bushing
      transformGeo(new THREE.CylinderGeometry(0.0135, 0.0145, 0.010, 16), [0, -0.012, -0.006], [-0.65, 0, 0]),
      // Road-side orange urethane bushing
      transformGeo(new THREE.CylinderGeometry(0.0115, 0.013, 0.009, 16), [0, -0.020, -0.010], [-0.65, 0, 0]),
    ];
    createMergedMesh(rearBushingGeos, matBushing, 'RealisticTruck_RearBushing', this.rearTruckPivot);

    const rearSteelGeos = [
      // Reverse kingpin bolt shaft
      transformGeo(new THREE.CylinderGeometry(0.0048, 0.0048, 0.038, 12), [0, -0.016, -0.008], [-0.65, 0, 0]),
      // Kingpin nylon locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [0, -0.028, -0.014], [-0.65, 0, 0]),
      // Left outer wheel locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [-0.119, -0.025, 0], [0, 0, Math.PI * 0.5]),
      // Right outer wheel locknut
      transformGeo(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), [0.119, -0.025, 0], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(rearSteelGeos, matSteel, 'RealisticTruck_RearSteel', this.rearTruckPivot);

    const rearPolishedGeos = [
      // Board-side cupped washer
      transformGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.002, 16), [0, -0.008, -0.004], [-0.65, 0, 0]),
      // Road-side cupped washer
      transformGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.002, 16), [0, -0.024, -0.012], [-0.65, 0, 0]),
      // Steel axle rod (running through entire hanger & wheels)
      transformGeo(new THREE.CylinderGeometry(0.0045, 0.0045, 0.240, 12), [0, -0.025, 0], [0, 0, Math.PI * 0.5]),
      // Left outer speed ring washer
      transformGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.0015, 12), [-0.116, -0.025, 0], [0, 0, Math.PI * 0.5]),
      // Right outer speed ring washer
      transformGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.0015, 12), [0.116, -0.025, 0], [0, 0, Math.PI * 0.5]),
    ];
    createMergedMesh(rearPolishedGeos, matPolishedSteel, 'RealisticTruck_RearPolished', this.rearTruckPivot);
  }

  // ---------------------------------------------------------------------------
  // Festive Santa Claus / Weihnachtsmann ('santa') Costume, Accessories & Hat Physics
  // ---------------------------------------------------------------------------

  private disposeSantaAssets(): void {
    for (const att of this.santaAttachments) {
      att.parent?.remove(att);
    }
    this.santaAttachments = [];
    for (const geo of this.santaGeometries) {
      geo.dispose();
    }
    this.santaGeometries = [];
    for (const mat of this.santaMaterials) {
      mat.dispose();
    }
    this.santaMaterials = [];
    for (const tex of this.santaTextures) {
      tex.dispose();
    }
    this.santaTextures = [];
    this.santaSuitMat = null;
    this.santaSuitDepthMat = null;
    this.santaFallbackSuitMat = null;
    this.santaBodyMat = null;
    this.santaBootUpperMat = null;
    this.santaBootFoxingMat = null;
    this.santaBootSoleMat = null;
    this.hatBaseGroup = null;
    this.hatSeg1Pivot = null;
    this.hatSeg2Pivot = null;
    this.hatSeg3Pivot = null;
    this.beardPivot = null;
    this.beardSwayUniform.value.set(0, 0, 0);
    this.beardSpringPitch = 0;
    this.beardSpringPitchVel = 0;
    this.beardSpringRoll = 0;
    this.beardSpringRollVel = 0;
    this.hatPhysicsInitialized = false;
  }

  private setMeshMaterialSlot(mesh: THREE.Mesh, slotIndex: number, mat: THREE.Material): void {
    if (slotIndex < 0) {
      mesh.material = mat;
    } else if (Array.isArray(mesh.material)) {
      mesh.material[slotIndex] = mat;
    }
  }

  private applyCharacterVisuals(): void {
    const isSanta = this.characterId === 'santa';

    for (const obj of this.classicHeadgearObjects) {
      obj.visible = !isSanta;
    }

    for (const target of this.classicSuitTargets) {
      const swapMat = target.isMaleSuit ? this.santaSuitMat : this.santaFallbackSuitMat;
      this.setMeshMaterialSlot(
        target.mesh,
        target.slotIndex,
        isSanta && swapMat ? swapMat : target.classicMat
      );
      if (target.isMaleSuit) {
        target.mesh.customDepthMaterial =
          isSanta && this.santaSuitDepthMat ? this.santaSuitDepthMat : target.classicDepthMat;
      }
    }

    for (const target of this.classicBodyTargets) {
      this.setMeshMaterialSlot(
        target.mesh,
        target.slotIndex,
        isSanta && this.santaBodyMat ? this.santaBodyMat : target.classicMat
      );
    }

    for (const target of this.classicShoeTargets) {
      let swapMat: THREE.Material | null = null;
      if (target.kind === 'upper') swapMat = this.santaBootUpperMat;
      else if (target.kind === 'foxing') swapMat = this.santaBootFoxingMat;
      else swapMat = this.santaBootSoleMat;
      this.setMeshMaterialSlot(
        target.mesh,
        target.slotIndex,
        isSanta && swapMat ? swapMat : target.classicMat
      );
    }

    for (const att of this.santaAttachments) {
      att.visible = isSanta;
    }
  }

  /**
   * Bind-pose pre-skinning vertex inflation shader for `Human.male_casualsuit02`,
   * transforming the athletic skater silhouette into a plump, jolly Santa physique
   * (round belly, broader waist/hips, barrel chest, padded shoulders & sleeves, sturdy trousers)
   * while tapering strictly to 0.0 at neck collar, wrists, and ankles.
   * Also renders the 3D black leather belt ridge, plush white fur coat hem, and vertical front
   * fur placket directly on the multi-bone skinned suit mesh so they deform 100% identically
   * with `Hips + Spine + Thighs` and can never clip in any crouch, pump, Bertslide, or bail pose.
   */
  private attachSantaPlumpShader(
    material: THREE.Material,
    cacheKey: string,
    isDepthOnly = false
  ): void {
    material.customProgramCacheKey = () => cacheKey;
    material.onBeforeCompile = (shader) => {
      const bindPosDecls = `
        float santaTorsoGuard(vec3 p) {
          return 1.0 - smoothstep(0.25, 0.30, abs(p.z));
        }

        float santaBeltCenterY(vec3 p) {
          return 1.268 + 0.06 * clamp(p.x, -0.16, 0.12);
        }

        float santaHemCenterY(vec3 p) {
          return 1.128 + 0.010 * smoothstep(-0.05, 0.08, p.x);
        }

        float santaHemWave(vec3 p) {
          float ang = atan(p.z, p.x);
          return 0.0028 * sin(ang * 14.0) + 0.0014 * cos(ang * 25.0 + 1.1);
        }

        float santaPlacketHalfW(vec3 p) {
          return 0.027 + 0.0016 * sin(p.y * 92.0) + 0.0009 * cos(p.y * 157.0);
        }
      `;

      const vertexHelpers = `
        ${!isDepthOnly ? 'varying vec3 vSantaBindPos;' : ''}
        ${bindPosDecls}

        vec3 santaTorsoField(vec3 p) {
          float y = p.y;
          float az = abs(p.z);

          float neckTaper = 1.0 - smoothstep(1.56, 1.675, y);
          float torsoZ = 1.0 - smoothstep(0.185, 0.285, az);

          float frontBias = smoothstep(0.05, -0.14, p.x);
          float backBias = smoothstep(-0.04, 0.08, p.x);
          float sideBias = smoothstep(0.02, 0.14, az);
          float signZ = p.z >= 0.0 ? 1.0 : -1.0;

          float dyB = (y - 1.265) / 0.165;
          float bellyVert = exp(-dyB * dyB * 1.25) * smoothstep(1.03, 1.12, y) * neckTaper;
          float centerDome = exp(-(p.z * p.z) / (0.165 * 0.165));

          float dyC = (y - 1.49) / 0.145;
          float chestVert = exp(-dyC * dyC * 1.35) * smoothstep(1.30, 1.42, y) * neckTaper;

          float dyW = (y - 1.25) / 0.22;
          float waistLatVert = exp(-dyW * dyW * 1.10) * smoothstep(1.02, 1.11, y) * neckTaper;

          float dyS = (y - 1.105) / 0.090;
          float skirtFlare = exp(-dyS * dyS) * smoothstep(0.99, 1.05, y);

          float dySh = (y - 1.50) / 0.13;
          float shoulderY = exp(-dySh * dySh) * neckTaper;
          float shoulderCapMask = shoulderY * smoothstep(0.05, 0.20, az) * (1.0 - smoothstep(0.26, 0.46, az));

          float dx = 0.0;
          float dy = 0.0;
          float dz = 0.0;

          dx -= 0.106 * bellyVert * frontBias * (0.44 + 0.56 * centerDome) * torsoZ;
          dx -= 0.050 * chestVert * frontBias * (0.55 + 0.45 * centerDome) * torsoZ;
          dx += 0.028 * bellyVert * backBias * torsoZ;
          dx += 0.034 * chestVert * backBias * torsoZ;
          dx -= 0.022 * skirtFlare * frontBias * torsoZ;
          dx += 0.022 * skirtFlare * backBias * torsoZ;

          dz += signZ * 0.064 * waistLatVert * sideBias * torsoZ;
          dz += signZ * 0.022 * skirtFlare * sideBias * torsoZ;
          dz += signZ * 0.026 * shoulderCapMask;
          dy += 0.004 * shoulderCapMask * smoothstep(0.11, 0.24, az);

          return vec3(dx, dy, dz);
        }

        float santaSurfaceOffset(vec3 p) {
          float y = p.y;
          float az = abs(p.z);

          float neckTaper = 1.0 - smoothstep(1.56, 1.675, y);
          float ankleTaper = smoothstep(0.32, 0.44, y);
          float wristTaper = 1.0 - smoothstep(0.41, 0.485, az);

          float torsoY = smoothstep(1.00, 1.11, y) * neckTaper;
          float torsoZ = 1.0 - smoothstep(0.185, 0.285, az);
          float torsoMask = torsoY * torsoZ;

          float sleeveMask = smoothstep(0.16, 0.28, az) * smoothstep(1.16, 1.26, y) * wristTaper;
          float sleeveUpper = 1.0 - smoothstep(0.32, 0.44, az);
          float sleevePad = (0.022 * sleeveUpper + 0.016 * (1.0 - sleeveUpper)) * sleeveMask;

          float legMask = ankleTaper * (1.0 - smoothstep(1.04, 1.16, y));
          float thighBoost = smoothstep(0.60, 0.95, y);
          float crotchGuard = min(1.0, 0.35 + 0.65 * smoothstep(0.015, 0.075, az));
          float legPad = (0.017 + 0.011 * thighBoost) * legMask * crotchGuard;

          float coatPad = 0.016 * torsoMask;

          // Skinned 3D trim offsets: raised black belt, plush fur coat hem, and vertical front placket
          float guard = santaTorsoGuard(p);
          float beltDy = abs(y - santaBeltCenterY(p));
          float beltBulge = (1.0 - smoothstep(0.020, 0.042, beltDy)) * guard;

          float hemCenter = santaHemCenterY(p);
          float hemDy = abs(y - hemCenter);
          float ang = atan(p.z, p.x);
          float hemFluff = 1.0 + 0.06 * sin(ang * 8.0);
          float hemBulge = (1.0 - smoothstep(0.020, 0.042, hemDy)) * guard;

          float frontMask = smoothstep(-0.035, -0.080, p.x);
          float placketZ = 1.0 - smoothstep(0.020, 0.042, az);
          float placketY = smoothstep(hemCenter - 0.015, hemCenter + 0.015, y) * (1.0 - smoothstep(1.655, 1.685, y));
          float placketBulge = frontMask * placketZ * placketY * (1.0 - beltBulge);

          return coatPad + sleevePad + legPad
            + 0.012 * beltBulge
            + 0.018 * hemBulge * hemFluff
            + 0.012 * placketBulge;
        }

        vec3 santaDeformPos(vec3 p, vec3 n) {
          float y = p.y;
          float az = abs(p.z);

          float neckTaper = 1.0 - smoothstep(1.56, 1.675, y);
          float ankleTaper = smoothstep(0.32, 0.44, y);
          float wristTaper = 1.0 - smoothstep(0.41, 0.485, az);

          float torsoY = smoothstep(1.00, 1.11, y) * neckTaper;
          float torsoZ = 1.0 - smoothstep(0.185, 0.285, az);
          float torsoMask = torsoY * torsoZ;

          float sleeveMask = smoothstep(0.16, 0.28, az) * smoothstep(1.16, 1.26, y) * wristTaper;
          float sleeveUpper = 1.0 - smoothstep(0.32, 0.44, az);
          float sleevePad = (0.022 * sleeveUpper + 0.016 * (1.0 - sleeveUpper)) * sleeveMask;

          float legMask = ankleTaper * (1.0 - smoothstep(1.04, 1.16, y));
          float thighBoost = smoothstep(0.60, 0.95, y);
          float crotchGuard = min(1.0, 0.35 + 0.65 * smoothstep(0.015, 0.075, az));
          float legPad = (0.017 + 0.011 * thighBoost) * legMask * crotchGuard;

          float coatPad = 0.016 * torsoMask;

          float guard = santaTorsoGuard(p);
          float beltDy = abs(y - santaBeltCenterY(p));
          float beltBulge = (1.0 - smoothstep(0.020, 0.042, beltDy)) * guard;

          float hemCenter = santaHemCenterY(p);
          float hemDy = abs(y - hemCenter);
          float ang = atan(p.z, p.x);
          float hemFluff = 1.0 + 0.06 * sin(ang * 8.0);
          float hemBulge = (1.0 - smoothstep(0.020, 0.042, hemDy)) * guard;

          float frontMask = smoothstep(-0.035, -0.080, p.x);
          float placketZ = 1.0 - smoothstep(0.020, 0.042, az);
          float placketY = smoothstep(hemCenter - 0.015, hemCenter + 0.015, y) * (1.0 - smoothstep(1.655, 1.685, y));
          float placketBulge = frontMask * placketZ * placketY * (1.0 - beltBulge);

          float xzPad = coatPad + sleevePad + legPad + 0.012 * beltBulge + 0.018 * hemBulge * hemFluff + 0.012 * placketBulge;
          float yPad = coatPad * 0.35 + sleevePad * 0.75 + legPad * 0.45 + 0.006 * beltBulge + 0.009 * hemBulge * hemFluff + 0.007 * placketBulge;

          vec3 field = santaTorsoField(p);
          return p + field + vec3(n.x * xzPad, n.y * yPad, n.z * xzPad);
        }

        vec3 santaDeformNormal(vec3 p, vec3 n) {
          vec3 ref = abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 t1 = normalize(cross(n, ref));
          vec3 t2 = cross(n, t1);
          float eps = 0.008;
          vec3 f0 = santaTorsoField(p);
          float o0 = santaSurfaceOffset(p);
          vec3 dp1 = t1 * eps + (santaTorsoField(p + t1 * eps) - f0) + n * (santaSurfaceOffset(p + t1 * eps) - o0);
          vec3 dp2 = t2 * eps + (santaTorsoField(p + t2 * eps) - f0) + n * (santaSurfaceOffset(p + t2 * eps) - o0);
          vec3 nOut = normalize(cross(dp1, dp2));
          return dot(nOut, n) > 0.15 ? nOut : n;
        }
      `;

      shader.vertexShader = shader.vertexShader.replace(
        'void main()',
        `${vertexHelpers}\nvoid main()`
      );

      if (!isDepthOnly) {
        shader.vertexShader = shader.vertexShader.replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>\nobjectNormal = santaDeformNormal(position, objectNormal);`
        );
      }

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n${!isDepthOnly ? 'vSantaBindPos = position;' : ''}\ntransformed = santaDeformPos(transformed, normal);`
      );

      if (!isDepthOnly) {
        const fragHelpers = `
          varying vec3 vSantaBindPos;
          ${bindPosDecls}

          void santaComputeTrimMasks(
            vec3 p,
            out float beltMask,
            out float beltDy,
            out float beltEdgeCrease,
            out float furMask,
            out float hemTopCrease,
            out float placketEdgeCrease
          ) {
            float guard = santaTorsoGuard(p);

            // 1. Continuous 360-degree black leather waist belt
            float beltY = santaBeltCenterY(p);
            beltDy = abs(p.y - beltY);
            beltMask = (1.0 - smoothstep(0.027, 0.032, beltDy)) * guard;
            beltEdgeCrease = smoothstep(0.027, 0.033, beltDy) * (1.0 - smoothstep(0.033, 0.043, beltDy)) * guard;

            // 2. Plush snow-white fur coat hem wrapping front, sides & back along coat bottom rim
            float hemCenter = santaHemCenterY(p) + santaHemWave(p);
            float hemDy = abs(p.y - hemCenter);
            float hemMask = (1.0 - smoothstep(0.025, 0.030, hemDy)) * guard;
            hemTopCrease = smoothstep(0.025, 0.030, hemDy) * (1.0 - smoothstep(0.030, 0.041, hemDy)) * guard;

            // 3. Continuous vertical front fur placket from hem to neck collar (under belt)
            float frontMask = smoothstep(-0.040, -0.075, p.x);
            float halfW = santaPlacketHalfW(p);
            float az = abs(p.z);
            float placketY = smoothstep(hemCenter - 0.015, hemCenter + 0.010, p.y) * (1.0 - smoothstep(1.660, 1.678, p.y));
            float placketRaw = frontMask * (1.0 - smoothstep(halfW - 0.0025, halfW + 0.0025, az)) * placketY;
            placketEdgeCrease = frontMask
              * smoothstep(halfW, halfW + 0.004, az)
              * (1.0 - smoothstep(halfW + 0.004, halfW + 0.012, az))
              * smoothstep(hemCenter + 0.025, hemCenter + 0.045, p.y)
              * (1.0 - smoothstep(1.655, 1.675, p.y))
              * (1.0 - beltMask);

            furMask = clamp(max(hemMask, placketRaw) * (1.0 - beltMask), 0.0, 1.0);
          }
        `;

        shader.fragmentShader = shader.fragmentShader.replace(
          'void main()',
          `${fragHelpers}\nvoid main()`
        );

        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float sBeltMask, sBeltDy, sBeltCrease, sFurMask, sHemCrease, sPlacketCrease;
          santaComputeTrimMasks(vSantaBindPos, sBeltMask, sBeltDy, sBeltCrease, sFurMask, sHemCrease, sPlacketCrease);

          // Soft seam AO shadows on crimson velvet next to belt, hem & placket
          diffuseColor.rgb *= (1.0
            - 0.24 * sBeltCrease * (1.0 - sBeltMask)
            - 0.18 * sHemCrease * (1.0 - sFurMask)
            - 0.18 * sPlacketCrease * (1.0 - sFurMask));

          // Plush snow-white fleece (#f3f5fa linear) with organic curly wool micro-texture
          float sCurl = sin(vSantaBindPos.x * 130.0 + sin(vSantaBindPos.y * 110.0))
                      * cos(vSantaBindPos.z * 135.0 + sin(vSantaBindPos.y * 95.0));
          float sWoolShade = 0.96 + 0.045 * sCurl;
          vec3 sFurAlbedo = vec3(0.896, 0.913, 0.956) * sWoolShade;
          diffuseColor.rgb = mix(diffuseColor.rgb, sFurAlbedo, sFurMask);

          // Rich supple black leather (#14151a linear) with beveled edges, subtle stitching & rear keeper loop
          float sAng = atan(vSantaBindPos.z, vSantaBindPos.x);
          float sStitchLine = smoothstep(0.0225, 0.0245, sBeltDy) * (1.0 - smoothstep(0.0245, 0.0268, sBeltDy));
          float sStitchDash = step(0.38, fract(sAng * 30.0));
          float sEdgeShade = 0.78 + 0.25 * clamp(1.0 - sBeltDy / 0.034, 0.0, 1.0);
          float sRearLoop = smoothstep(0.045, 0.075, vSantaBindPos.x)
            * (1.0 - smoothstep(0.015, 0.020, abs(vSantaBindPos.z)))
            * sBeltMask;
          vec3 sBeltAlbedo = vec3(0.0070, 0.0076, 0.0103) * sEdgeShade;
          sBeltAlbedo += vec3(0.012, 0.012, 0.015) * sStitchLine * sStitchDash;
          sBeltAlbedo = mix(sBeltAlbedo, vec3(0.0048, 0.0052, 0.0072), 0.55 * sRearLoop);
          diffuseColor.rgb = mix(diffuseColor.rgb, sBeltAlbedo, sBeltMask);
          `
        );

        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.90, sFurMask);
          roughnessFactor = mix(roughnessFactor, 0.34, sBeltMask);
          `
        );

        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.0, sFurMask);
          metalnessFactor = mix(metalnessFactor, 0.12, sBeltMask);
          `
        );

        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          totalEmissiveRadiance = mix(totalEmissiveRadiance, vec3(0.012, 0.013, 0.017), sFurMask);
          totalEmissiveRadiance = mix(totalEmissiveRadiance, vec3(0.0), sBeltMask);
          `
        );
      }
    };
  }

  /**
   * Subtle vertex-shader bob/sway for the lower sculpted Santa beard (y < -0.048)
   * synchronized seamlessly with `beardPivot` so cheeks/sideburns stay locked while tips bounce.
   */
  private attachBeardSwayShader(
    material: THREE.Material,
    swayUniform: THREE.IUniform<THREE.Vector3>,
    cacheKey: string
  ): void {
    material.customProgramCacheKey = () => cacheKey;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uBeardSway = swayUniform;
      shader.vertexShader = shader.vertexShader.replace(
        'void main()',
        `uniform vec3 uBeardSway;\nvoid main()`
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float bFlex = smoothstep(-0.048, -0.165, position.y);
        if (bFlex > 0.001) {
          float dy = transformed.y - (-0.052);
          float dz = transformed.z - 0.118;
          float angP = uBeardSway.x * bFlex;
          float cP = cos(angP);
          float sP = sin(angP);
          transformed.y = -0.052 + dy * cP - dz * sP;
          transformed.z = 0.118 + dy * sP + dz * cP;
          transformed.x += -dy * (uBeardSway.y * bFlex) + sin(uBeardSway.z + position.x * 24.0) * 0.0012 * bFlex;
        }
        `
      );
    };
  }

  private createSantaWoolBumpTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);

    // Soft tactile fleece / sheepskin curl grain
    for (let i = 0; i < 4600; i++) {
      const x = (i * 73) % size;
      const y = (i * 179 + Math.floor(i / 64) * 37) % size;
      const r = 1.4 + (i % 5) * 0.65;
      const shade = i % 2 === 0 ? 182 + (i % 44) : 74 + (i % 38);
      ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, 0.26)`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.needsUpdate = true;
    this.santaTextures.push(tex);
    return tex;
  }

  /**
   * Generate crisp 512x512 procedural flowing hair-strand Albedo + paired directional NormalMap
   * from a shared multi-scale wavy strand heightfield so sunlight catches individual fibers.
   */
  private createSantaHairTextures(): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
    const size = 512;
    const height = new Float32Array(size * size);
    const toneMix = new Float32Array(size * size);

    // Deterministic PRNG so beard hair grain is consistent across runs
    let seed = 133742;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // 1. Macro undulating wave-lock foundation (seamless along U)
    for (let py = 0; py < size; py++) {
      const v = py / (size - 1); // 0 = root (top), 1 = tip (bottom)
      for (let px = 0; px < size; px++) {
        const u = px / size;
        const waveU = u + 0.032 * Math.sin(v * Math.PI * 3.2 + u * Math.PI * 2.0);
        const macro1 = 0.5 + 0.5 * Math.sin(waveU * Math.PI * 10.0 + Math.sin(v * 6.0) * 0.6);
        const macro2 = 0.5 + 0.5 * Math.cos(waveU * Math.PI * 22.0 - Math.sin(v * 9.0) * 0.5);
        const idx = py * size + px;
        height[idx] = 0.24 + macro1 * 0.16 + macro2 * 0.08;
        toneMix[idx] = 0.5 + 0.25 * Math.sin(waveU * Math.PI * 8.0);
      }
    }

    // Helper to stamp a wavy vertical hair strand wrapping seamlessly across U
    const addStrand = (
      u0: number,
      amp: number,
      freq: number,
      phase: number,
      halfWidthPx: number,
      gain: number,
      tone: number,
      vStart = 0,
      vEnd = 1
    ) => {
      const y0 = Math.max(0, Math.floor(vStart * (size - 1)));
      const y1 = Math.min(size - 1, Math.ceil(vEnd * (size - 1)));
      const hw = Math.max(0.75, halfWidthPx);
      const rad = Math.ceil(hw + 1.0);
      for (let py = y0; py <= y1; py++) {
        const v = py / (size - 1);
        const uCenter = (((u0 + amp * Math.sin(v * freq + phase)) % 1.0) + 1.0) % 1.0;
        const cx = uCenter * size;
        const taper = Math.sin(Math.PI * Math.min(1, Math.max(0, (v - vStart) / Math.max(0.01, vEnd - vStart))));
        const localGain = gain * (0.45 + 0.55 * Math.pow(taper, 0.35));
        const ix0 = Math.floor(cx);
        for (let dx = -rad; dx <= rad; dx++) {
          const px = ((ix0 + dx) % size + size) % size;
          const dist = Math.abs(ix0 + dx - cx);
          if (dist > hw) continue;
          const profile = Math.cos((dist / hw) * Math.PI * 0.5);
          const contrib = profile * profile * localGain;
          const idx = py * size + px;
          height[idx] = Math.min(1.0, Math.max(height[idx], height[idx] * 0.65 + contrib));
          toneMix[idx] = toneMix[idx] * 0.6 + tone * 0.4;
        }
      }
    };

    // 2. Medium lock bundles (~120)
    for (let i = 0; i < 120; i++) {
      addStrand(
        rand(),
        0.018 + rand() * 0.025,
        4.0 + rand() * 5.0,
        rand() * Math.PI * 2,
        2.2 + rand() * 2.4,
        0.42 + rand() * 0.24,
        0.25 + rand() * 0.55,
        rand() * 0.12,
        0.88 + rand() * 0.12
      );
    }

    // 3. Crisp fine flowing hair fibers (~1,350)
    for (let i = 0; i < 1350; i++) {
      addStrand(
        rand(),
        0.010 + rand() * 0.024,
        5.0 + rand() * 9.0,
        rand() * Math.PI * 2,
        0.85 + rand() * 1.1,
        0.58 + rand() * 0.40,
        rand(),
        rand() * 0.22,
        0.72 + rand() * 0.28
      );
    }

    // 4. Build Albedo Canvas from heightfield + crevice AO + silver/ivory/pearl hair variation
    const albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = size;
    albedoCanvas.height = size;
    const aCtx = albedoCanvas.getContext('2d')!;
    const aImg = aCtx.createImageData(size, size);
    const aData = aImg.data;

    // 5. Build Tangent-Space NormalMap Canvas via Sobel finite differences
    const normCanvas = document.createElement('canvas');
    normCanvas.width = size;
    normCanvas.height = size;
    const nCtx = normCanvas.getContext('2d')!;
    const nImg = nCtx.createImageData(size, size);
    const nData = nImg.data;

    const strength = 3.4;
    for (let py = 0; py < size; py++) {
      const v = py / (size - 1);
      const rootShade = 0.87 + 0.13 * Math.min(1, v / 0.16);
      const tipBright = 0.96 + 0.04 * Math.sin(v * Math.PI);
      const yPrev = Math.max(0, py - 1);
      const yNext = Math.min(size - 1, py + 1);

      for (let px = 0; px < size; px++) {
        const idx = py * size + px;
        const h = height[idx];
        const t = toneMix[idx];

        // Crevice AO: valleys sit in cool pearl-grey; crests pop bright silver-ivory
        const ao = (0.64 + 0.36 * Math.pow(h, 0.85)) * rootShade * tipBright;
        // Blend warm ivory (245, 240, 232) and cool silver-white (236, 241, 250)
        const baseR = 236 + t * 14;
        const baseG = 238 + t * 9;
        const baseB = 247 - t * 10;
        const p4 = idx * 4;
        aData[p4] = Math.min(255, Math.round(baseR * ao));
        aData[p4 + 1] = Math.min(255, Math.round(baseG * ao));
        aData[p4 + 2] = Math.min(255, Math.round(baseB * ao));
        aData[p4 + 3] = 255;

        // Sobel X (wrapped) & Y (clamped) for tangent-space normal (flipY=true -> +V is UP = -py)
        const xPrev = (px - 1 + size) % size;
        const xNext = (px + 1) % size;
        const dHdu =
          (height[yPrev * size + xNext] + 2 * height[py * size + xNext] + height[yNext * size + xNext] -
            (height[yPrev * size + xPrev] + 2 * height[py * size + xPrev] + height[yNext * size + xPrev])) *
          0.25;
        const dHdv =
          (height[yPrev * size + xPrev] + 2 * height[yPrev * size + px] + height[yPrev * size + xNext] -
            (height[yNext * size + xPrev] + 2 * height[yNext * size + px] + height[yNext * size + xNext])) *
          0.25;

        let nx = -dHdu * strength;
        let ny = -dHdv * strength;
        let nz = 1.0;
        const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        nData[p4] = Math.round((nx * 0.5 + 0.5) * 255);
        nData[p4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        nData[p4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        nData[p4 + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    nCtx.putImageData(nImg, 0, 0);

    const map = new THREE.CanvasTexture(albedoCanvas);
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.ClampToEdgeWrapping;
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    map.needsUpdate = true;

    const normalMap = new THREE.CanvasTexture(normCanvas);
    normalMap.wrapS = THREE.RepeatWrapping;
    normalMap.wrapT = THREE.ClampToEdgeWrapping;
    normalMap.anisotropy = 4;
    normalMap.needsUpdate = true;

    this.santaTextures.push(map, normalMap);
    return { map, normalMap };
  }

  private createSantaSuitTexture(): THREE.CanvasTexture {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // 1. Rich festive crimson velvet base across coat, collar & sleeves (no logos!)
    const coatGrad = ctx.createLinearGradient(0, 0, size, size * 0.45);
    coatGrad.addColorStop(0, '#b8181f');
    coatGrad.addColorStop(0.5, '#c41c24');
    coatGrad.addColorStop(1, '#a9141b');
    ctx.fillStyle = coatGrad;
    ctx.fillRect(0, 0, size, size);

    // 2. Slightly deeper tailored crimson velvet across trouser UV quadrant [0..758, 425..1024]
    const pantsGrad = ctx.createLinearGradient(0, 425, 0, size);
    pantsGrad.addColorStop(0, '#9f131a');
    pantsGrad.addColorStop(0.5, '#b2171e');
    pantsGrad.addColorStop(1, '#981118');
    ctx.fillStyle = pantsGrad;
    ctx.fillRect(0, 425, 758, size - 425);

    // 3. Subtle brushed velvet fiber grain & soft tonal depth
    for (let i = 0; i < 6500; i++) {
      const x = (i * 197) % size;
      const y = (i * 523) % size;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 195, 195, 0.045)' : 'rgba(62, 4, 8, 0.065)';
      ctx.fillRect(x, y, 2, 7);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.santaTextures.push(tex);
    return tex;
  }

  private createSantaBodyMaterial(classicMat: THREE.Material): THREE.MeshStandardMaterial {
    const baseStd = classicMat as THREE.MeshStandardMaterial;
    const cloned = baseStd.clone();
    const srcImg = baseStd.map?.image as CanvasImageSource | undefined;
    if (srcImg) {
      const size = 1024;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(srcImg, 0, 0, size, size);

      // Paint cozy warm snow-white wool gloves over both hand UV islands (leaving leg stumps untouched)
      const drawWhiteGloveIsland = (cx: number, cy: number, thumbX: number) => {
        ctx.save();
        ctx.fillStyle = '#f3f5fa';
        ctx.beginPath();
        ctx.ellipse(cx, cy, 118, 96, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(thumbX, cy - 96, 40, 56, thumbX < cx ? -0.35 : 0.35, 0, Math.PI * 2);
        ctx.fill();

        // Subtle knitted glove texture
        for (let i = 0; i < 420; i++) {
          const rx = cx - 96 + ((i * 89) % 192);
          const ry = cy - 72 + ((i * 137) % 144);
          ctx.fillStyle = i % 2 === 0 ? 'rgba(210, 216, 230, 0.35)' : 'rgba(255, 255, 255, 0.4)';
          ctx.fillRect(rx, ry, 3, 2);
        }
        ctx.restore();
      };
      drawWhiteGloveIsland(468, 932, 428);
      drawWhiteGloveIsland(676, 932, 712);

      // Tint scalp/nape/temple brown stubble silver-white so hairline & temples match Santa's snowy hair
      for (const [sx, sy, sr] of [
        [705, 275, 165],
        [745, 365, 112],
        [705, 745, 165],
        [745, 655, 112],
        [670, 510, 155],
      ] as const) {
        const g = ctx.createRadialGradient(sx, sy, sr * 0.28, sx, sy, sr);
        g.addColorStop(0, 'rgba(240, 243, 249, 0.98)');
        g.addColorStop(0.72, 'rgba(232, 236, 244, 0.88)');
        g.addColorStop(1, 'rgba(232, 236, 244, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Warm jolly rosy glow across cheek apples & nose tip
      for (const [bx, by, br, alpha] of [
        [870, 440, 42, 0.34],
        [870, 570, 42, 0.34],
        [882, 505, 26, 0.38],
      ] as const) {
        const bg = ctx.createRadialGradient(bx, by, 3, bx, by, br);
        bg.addColorStop(0, `rgba(226, 76, 74, ${alpha})`);
        bg.addColorStop(0.65, `rgba(226, 86, 80, ${alpha * 0.45})`);
        bg.addColorStop(1, 'rgba(226, 76, 74, 0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }

      const bodyTex = new THREE.CanvasTexture(canvas);
      bodyTex.flipY = false;
      bodyTex.colorSpace = THREE.SRGBColorSpace;
      bodyTex.anisotropy = 4;
      bodyTex.needsUpdate = true;
      this.santaTextures.push(bodyTex);
      cloned.map = bodyTex;
    }
    cloned.needsUpdate = true;
    this.santaMaterials.push(cloned);
    return cloned;
  }

  private buildSantaCostume(): void {
    // 1. Build swap materials for suit (with plump bind-pose inflation shader), body, and winter boots
    const woolBump = this.createSantaWoolBumpTexture();
    const hairTextures = this.createSantaHairTextures();

    const maleSuitTarget = this.classicSuitTargets.find((t) => t.isMaleSuit);
    const maleClassicStd = maleSuitTarget?.classicMat as THREE.MeshStandardMaterial | undefined;
    const suitTex = this.createSantaSuitTexture();
    this.santaSuitMat = new THREE.MeshStandardMaterial({
      name: 'SantaSuit',
      map: suitTex,
      normalMap: maleClassicStd?.normalMap ?? null,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughness: 0.78,
      metalness: 0.04,
      emissive: new THREE.Color('#1f0204'),
      emissiveIntensity: 0.08,
    });
    this.attachSantaPlumpShader(this.santaSuitMat, 'SantaPlumpSuit_std', false);
    this.santaMaterials.push(this.santaSuitMat);

    this.santaSuitDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
    });
    this.attachSantaPlumpShader(this.santaSuitDepthMat, 'SantaPlumpSuit_depth', true);
    this.santaMaterials.push(this.santaSuitDepthMat);

    this.santaFallbackSuitMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#b8181f'),
      roughness: 0.78,
      metalness: 0.04,
      bumpMap: woolBump,
      bumpScale: 0.004,
    });
    this.santaMaterials.push(this.santaFallbackSuitMat);

    const bodyTarget = this.classicBodyTargets[0];
    if (bodyTarget) {
      this.santaBodyMat = this.createSantaBodyMaterial(bodyTarget.classicMat);
    }

    this.santaBootUpperMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1c1d22'),
      roughness: 0.44,
      metalness: 0.08,
    });
    this.santaBootFoxingMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#17181d'),
      roughness: 0.56,
      metalness: 0.04,
    });
    this.santaBootSoleMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#121317'),
      roughness: 0.84,
      metalness: 0.02,
    });
    this.santaMaterials.push(this.santaBootUpperMat, this.santaBootFoxingMat, this.santaBootSoleMat);

    // 2. Shared costume 3D attachment materials
    const furMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f6f7fb'),
      roughness: 0.86,
      metalness: 0.0,
      bumpMap: woolBump,
      bumpScale: 0.013,
      emissive: new THREE.Color('#1c1e26'),
      emissiveIntensity: 0.07,
    });
    const beardMat = new THREE.MeshStandardMaterial({
      map: hairTextures.map,
      normalMap: hairTextures.normalMap,
      normalScale: new THREE.Vector2(0.92, 0.92),
      roughness: 0.72,
      metalness: 0.02,
      vertexColors: true,
      emissive: new THREE.Color('#16181f'),
      emissiveIntensity: 0.05,
    });
    const beardBaseMat = beardMat.clone();
    this.attachBeardSwayShader(beardBaseMat, this.beardSwayUniform, 'SantaBeardBaseSway');

    const velvetMat = new THREE.MeshStandardMaterial({
      name: 'SantaVelvet',
      color: new THREE.Color('#bf1921'),
      roughness: 0.78,
      metalness: 0.03,
      bumpMap: woolBump,
      bumpScale: 0.005,
      emissive: new THREE.Color('#1e0305'),
      emissiveIntensity: 0.07,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f2c14e'),
      roughness: 0.24,
      metalness: 0.78,
      emissive: new THREE.Color('#3b2804'),
      emissiveIntensity: 0.12,
    });
    const mittenMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f4f6fa'),
      roughness: 0.84,
      metalness: 0.0,
      bumpMap: woolBump,
      bumpScale: 0.006,
      emissive: new THREE.Color('#181a22'),
      emissiveIntensity: 0.06,
    });
    this.santaMaterials.push(furMat, beardMat, beardBaseMat, velvetMat, goldMat, mittenMat);

    // Geometry helper utilities (disposes temporary component geos immediately after merge)
    const xform = (
      geo: THREE.BufferGeometry,
      pos: [number, number, number],
      rot?: [number, number, number],
      scale?: [number, number, number]
    ): THREE.BufferGeometry => {
      const m = new THREE.Matrix4();
      const q = rot
        ? new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]))
        : new THREE.Quaternion();
      m.compose(
        new THREE.Vector3(pos[0], pos[1], pos[2]),
        q,
        new THREE.Vector3(scale?.[0] ?? 1, scale?.[1] ?? 1, scale?.[2] ?? 1)
      );
      geo.applyMatrix4(m);
      return geo;
    };

    const mergeAndAdd = (
      geos: THREE.BufferGeometry[],
      mat: THREE.Material,
      name: string,
      parent: THREE.Object3D,
      trackAsRootAttachment = true
    ): THREE.Mesh => {
      const merged = BufferGeometryUtils.mergeGeometries(geos);
      for (let i = 0; i < geos.length; i++) {
        geos[i].dispose();
      }
      this.santaGeometries.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.visible = trackAsRootAttachment ? this.characterId === 'santa' : true;
      parent.add(mesh);
      if (trackAsRootAttachment) {
        this.santaAttachments.push(mesh);
      }
      return mesh;
    };

    /** Continuous sculpted plush fleece torus ring (replaces bumpy sphere-clusters). */
    const makePlushFurRing = (
      rx: number,
      rz: number,
      tubeR: number,
      puffCount: number,
      puffScaleY = 1.05,
      yOffset = 0,
      zOffset = 0,
      tiltX = 0
    ): THREE.BufferGeometry[] => {
      const uSteps = Math.max(64, puffCount * 2);
      const vSteps = 20;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      const cosT = Math.cos(tiltX);
      const sinT = Math.sin(tiltX);

      for (let iu = 0; iu <= uSteps; iu++) {
        const uFrac = iu / uSteps;
        const a = uFrac * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const cx = ca * rx;
        const cz = sa * rz;
        const nxzLen = Math.hypot(ca / Math.max(0.001, rx), sa / Math.max(0.001, rz)) || 1;
        const ox = (ca / Math.max(0.001, rx)) / nxzLen;
        const oz = (sa / Math.max(0.001, rz)) / nxzLen;

        for (let iv = 0; iv <= vSteps; iv++) {
          const vFrac = iv / vSteps;
          const phi = vFrac * Math.PI * 2;
          const fluff =
            1.0 +
            0.032 * Math.sin(a * Math.max(6, Math.round(puffCount * 0.45)) + phi * 2.0) +
            0.018 * Math.cos(a * 11.0 - phi * 2.0);
          const rr = tubeR * fluff;
          const rOut = Math.cos(phi) * rr;
          const rUp = Math.sin(phi) * rr * puffScaleY;

          const lx = cx + ox * rOut;
          const ly = rUp;
          const lz = cz + oz * rOut;

          const ty = ly * cosT - lz * sinT + yOffset;
          const tz = ly * sinT + lz * cosT + zOffset;
          positions.push(lx, ty, tz);
          uvs.push(uFrac * 5.0, vFrac);
        }
      }

      const row = vSteps + 1;
      for (let iu = 0; iu < uSteps; iu++) {
        for (let iv = 0; iv < vSteps; iv++) {
          const a = iu * row + iv;
          const b = (iu + 1) * row + iv;
          const c = iu * row + (iv + 1);
          const d = (iu + 1) * row + (iv + 1);
          indices.push(a, c, b, b, c, d);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return [geo];
    };

    /**
     * Lofted sculpted 3D tapered hair lock along a Catmull-Rom curve with hair-strand UVs & vertex AO.
     * Used for layered beard wave-locks, nape hair locks, swept handlebar mustache & bushy brows.
     */
    const makeSculptedHairLockGeo = (
      curve: THREE.CatmullRomCurve3,
      halfWidthFn: (t: number) => number,
      thicknessFn: (t: number) => number,
      refOutDir: THREE.Vector3,
      lengthSegs = 16,
      radialSegs = 12,
      aoRoot = 0.90,
      aoTip = 0.99,
      uvRepeatU = 0.85
    ): THREE.BufferGeometry => {
      const positions: number[] = [];
      const uvs: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];
      const tangent = new THREE.Vector3();
      const sideDir = new THREE.Vector3();
      const outDir = new THREE.Vector3();
      const ref = refOutDir.clone().normalize();

      for (let i = 0; i <= lengthSegs; i++) {
        const t = i / lengthSegs;
        const pt = curve.getPoint(t);
        curve.getTangent(t, tangent).normalize();

        sideDir.crossVectors(ref, tangent);
        if (sideDir.lengthSq() < 1e-5) {
          sideDir.set(1, 0, 0).cross(tangent);
        }
        sideDir.normalize();
        outDir.crossVectors(tangent, sideDir).normalize();
        if (outDir.dot(ref) < 0) {
          outDir.negate();
          sideDir.negate();
        }

        const hw = Math.max(0.0012, halfWidthFn(t));
        const th = Math.max(0.0010, thicknessFn(t));
        const aoBase = THREE.MathUtils.lerp(aoRoot, aoTip, Math.min(1, t / 0.28));

        for (let j = 0; j <= radialSegs; j++) {
          const jf = j / radialSegs;
          const phi = jf * Math.PI * 2;
          const c = Math.cos(phi);
          const s = Math.sin(phi);
          const localSide = c * hw;
          const localOut = (s >= 0 ? s * (1.0 + 0.10 * s) : s * 0.65) * th;

          positions.push(
            pt.x + sideDir.x * localSide + outDir.x * localOut,
            pt.y + sideDir.y * localSide + outDir.y * localOut,
            pt.z + sideDir.z * localSide + outDir.z * localOut
          );
          uvs.push((0.5 + 0.5 * c) * uvRepeatU, 1.0 - t);
          const shade = aoBase * (s >= 0 ? 0.97 + 0.03 * s : 0.91);
          colors.push(shade, shade, shade);
        }
      }

      const row = radialSegs + 1;
      for (let i = 0; i < lengthSegs; i++) {
        for (let j = 0; j < radialSegs; j++) {
          const a = i * row + j;
          const b = (i + 1) * row + j;
          const c = i * row + (j + 1);
          const d = (i + 1) * row + (j + 1);
          indices.push(a, b, c, b, d, c);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    /**
     * Continuous anatomically contoured closed 3D Santa beard mesh (from cheeks/sideburns/jaw
     * down to a wavy tapered chest-draping tip) with sculpted longitudinal wave-lock ridges.
     */
    const makeSculptedBeardBaseGeo = (): THREE.BufferGeometry => {
      const uHalfSteps = 28;
      const ringSamples = uHalfSteps * 2; // closed horseshoe cross-section loop: front (-1->+1) + back (+1->-1)
      const vSteps = 26;
      const positions: number[] = [];
      const uvs: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];

      const smooth = (e0: number, e1: number, x: number): number => {
        const tt = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
        return tt * tt * (3 - 2 * tt);
      };

      const evalCrossPoint = (s: number, v: number, isBack: boolean): [number, number, number, number] => {
        const a = Math.abs(s);
        const theta = s * 0.62 * Math.PI;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);

        // Root line follows lower lip -> cheekbones -> sideburns under hat brim
        const cheekRise = smooth(0.22, 0.72, a);
        const templeRise = smooth(0.70, 1.0, a);
        const yRoot = -0.037 + 0.056 * cheekRise + 0.041 * templeRise;

        // Tip drapes richly onto upper chest in center, curving up smoothly in gentle rounded locks
        const tipWave = 0.008 * Math.cos(s * 7.0) * Math.pow(smooth(0.72, 1.0, v), 1.4);
        const yTip = THREE.MathUtils.lerp(-0.164, -0.044, Math.pow(a, 1.50)) + tipWave;
        const y = THREE.MathUtils.lerp(yRoot, yTip, Math.pow(v, 0.94));

        // Width wraps face cheeks at top, swells slightly over chin, tapers gracefully to rounded spade tip
        const rootRx = THREE.MathUtils.lerp(0.056, 0.091, smooth(0.28, 0.92, a));
        const midRx = THREE.MathUtils.lerp(0.074, 0.092, smooth(0.35, 0.95, a));
        const tipRx = 0.044;
        let rx = v < 0.36
          ? THREE.MathUtils.lerp(rootRx, midRx, smooth(0.0, 0.36, v))
          : THREE.MathUtils.lerp(midRx, tipRx, Math.pow((v - 0.36) / 0.64, 1.15));

        // Depth: tucked neatly into lower lip/cheeks at v=0, swells over chin, drapes over collar
        const centerFactor = 1.0 - smooth(0.0, 0.88, a);
        const zRoot = THREE.MathUtils.lerp(0.032, 0.106, cosT * 0.5 + 0.5);
        const bellySwag = Math.sin(Math.PI * Math.pow(v, 0.72)) * 0.030 * (0.35 + 0.65 * centerFactor);
        const lowerDrape = smooth(0.45, 1.0, v) * 0.020 * centerFactor;
        const rootPad = smooth(0.0, 0.16, v) * 0.011;

        // Sculpted longitudinal wave-lock ridges along the front surface
        const ridgeEnv = Math.sin(Math.PI * Math.min(1, v * 1.04)) * (1.0 - smooth(0.75, 1.0, a));
        const wavePhase = s * 8.5 + 1.15 * Math.sin(v * 5.0);
        const ridge =
          !isBack
            ? (0.0044 * Math.sin(wavePhase) + 0.0022 * Math.cos(s * 17.0 - 1.4 * Math.sin(v * 7.2))) * ridgeEnv
            : 0;

        let x = sinT * rx * (0.98 + 0.02 * (1 - a));
        let zFront = zRoot + rootPad + bellySwag + lowerDrape + ridge;
        // Sideburns wrap smoothly backward around jaw/ears
        if (a > 0.65) {
          const sb = (a - 0.65) / 0.35;
          zFront = THREE.MathUtils.lerp(zFront, 0.018 + 0.016 * (1 - v), sb);
          x = Math.sign(s) * THREE.MathUtils.lerp(Math.abs(x), 0.090 * (1.0 - 0.10 * v), sb);
        }

        if (!isBack) {
          // Soft AO under upper lip / mustache & at cheek roots
          const mouthAO = 1.0 - 0.16 * (1.0 - smooth(0.0, 0.22, v)) * (1.0 - smooth(0.0, 0.34, a));
          const rootAO = 0.92 + 0.08 * smooth(0.0, 0.22, v);
          const ridgeHighlight = 0.97 + 0.03 * (ridge > 0 ? 1 : 0);
          const shade = mouthAO * rootAO * ridgeHighlight;
          return [x, y, zFront, shade];
        } else {
          // Closed inner throat/chest-facing shell tapering smoothly to zero thickness at tip (no crease!)
          const edgePinch = 1.0 - Math.pow(a, 2.2);
          const tipPinch = 1.0 - smooth(0.78, 1.0, v);
          const thickness =
            (0.024 * Math.sin(Math.PI * Math.min(1, 0.14 + 0.86 * v)) + 0.002) * edgePinch * (0.06 + 0.94 * tipPinch);
          const zBack = zFront - thickness;
          const xBack = x * (1.0 - 0.03 * edgePinch * tipPinch);
          return [xBack, y + 0.001 * edgePinch * tipPinch, zBack, 0.88];
        }
      };

      for (let iv = 0; iv <= vSteps; iv++) {
        const v = iv / vSteps;
        // Front loop: s from -1 -> +1 (uHalfSteps + 1 samples)
        for (let iu = 0; iu <= uHalfSteps; iu++) {
          const s = -1 + (iu / uHalfSteps) * 2;
          const [px, py, pz, shade] = evalCrossPoint(s, v, false);
          positions.push(px, py, pz);
          uvs.push((s * 0.5 + 0.5) * 2.2, 1.0 - v);
          colors.push(shade, shade, shade);
        }
        // Back loop: s from +1 -> -1 (skipping endpoints already in front loop, closing to start)
        for (let iu = 1; iu < uHalfSteps; iu++) {
          const s = 1 - (iu / uHalfSteps) * 2;
          const [px, py, pz, shade] = evalCrossPoint(s, v, true);
          positions.push(px, py, pz);
          uvs.push((s * 0.5 + 0.5) * 2.2, 1.0 - v);
          colors.push(shade, shade, shade);
        }
      }

      const cols = ringSamples;
      for (let iv = 0; iv < vSteps; iv++) {
        for (let iu = 0; iu < cols; iu++) {
          const iuNext = (iu + 1) % cols;
          const a = iv * cols + iu;
          const b = iv * cols + iuNext;
          const c = (iv + 1) * cols + iu;
          const d = (iv + 1) * cols + iuNext;
          indices.push(a, c, b, b, c, d);
        }
      }

      // Stitch bottom edge seamlessly front-to-back without radial pinch crease
      const lastRow = vSteps * cols;
      for (let iu = 1; iu < uHalfSteps - 1; iu++) {
        const f0 = lastRow + iu;
        const f1 = lastRow + iu + 1;
        const b0 = lastRow + (cols - iu);
        const b1 = lastRow + (cols - iu - 1);
        indices.push(f0, b0, f1, f1, b0, b1);
      }
      indices.push(lastRow, lastRow + cols - 1, lastRow + 1);
      indices.push(lastRow + uHalfSteps - 1, lastRow + uHalfSteps + 1, lastRow + uHalfSteps);

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // -------------------------------------------------------------------------
    // 3. TORSO: Front Beveled 3D Gold Belt Buckle (mounted on `Spine`)
    //    (The black leather belt band, plush fur coat hem, and vertical front
    //     fur placket are rendered directly on the multi-bone skinned suit mesh
    //     via `attachSantaPlumpShader` so they never clip in any crouch pose.)
    // -------------------------------------------------------------------------
    const spineBone = this.bones.Spine;
    if (spineBone) {
      const beltTilt = 0.0;
      const buckleY = 0.075; // aligned with skinned belt center at front belly (bindY = 1.258)
      const buckleZ = 0.315; // sits proudly +0.015m ahead of the skinned belt ridge without sinking in deep crouch
      const goldGeos: THREE.BufferGeometry[] = [
        // Top & bottom beveled gold bars hugging the skinned black leather belt
        xform(new THREE.BoxGeometry(0.106, 0.015, 0.022), [0, buckleY + 0.034, buckleZ], [beltTilt, 0, 0]),
        xform(new THREE.BoxGeometry(0.106, 0.015, 0.022), [0, buckleY - 0.034, buckleZ + 0.001], [beltTilt, 0, 0]),
        xform(new THREE.BoxGeometry(0.098, 0.009, 0.010), [0, buckleY + 0.034, buckleZ + 0.010], [beltTilt, 0, 0]),
        xform(new THREE.BoxGeometry(0.098, 0.009, 0.010), [0, buckleY - 0.034, buckleZ + 0.011], [beltTilt, 0, 0]),
        // Left & right angled frame bars + stepped front bevels
        xform(new THREE.BoxGeometry(0.015, 0.083, 0.022), [-0.045, buckleY, buckleZ - 0.002], [beltTilt, 0.14, 0]),
        xform(new THREE.BoxGeometry(0.015, 0.083, 0.022), [0.045, buckleY, buckleZ - 0.002], [beltTilt, -0.14, 0]),
        xform(new THREE.BoxGeometry(0.009, 0.075, 0.010), [-0.045, buckleY, buckleZ + 0.008], [beltTilt, 0.14, 0]),
        xform(new THREE.BoxGeometry(0.009, 0.075, 0.010), [0.045, buckleY, buckleZ + 0.008], [beltTilt, -0.14, 0]),
        // Buckle center bar & prong
        xform(new THREE.BoxGeometry(0.011, 0.066, 0.022), [-0.004, buckleY, buckleZ + 0.002], [beltTilt, 0, 0]),
        xform(new THREE.BoxGeometry(0.034, 0.009, 0.016), [0.012, buckleY, buckleZ + 0.007], [beltTilt, 0, 0]),
      ];
      mergeAndAdd(goldGeos, goldMat, 'SantaBelt_GoldBuckle', spineBone);
    }

    // -------------------------------------------------------------------------
    // 4. COLLAR & GOLD COAT BUTTONS (mounted on `Spine2`)
    // -------------------------------------------------------------------------
    const spine2Bone = this.bones.Spine2;
    if (spine2Bone) {
      const collarGeos: THREE.BufferGeometry[] = [
        // Plush snow-white fleece neck collar & rear mantle (clean seam-free chest fit)
        ...makePlushFurRing(0.148, 0.092, 0.031, 34, 1.18, 0.304, 0.075, 0.20),
      ];
      mergeAndAdd(collarGeos, furMat, 'SantaCoat_FurCollar', spine2Bone);

      // Gleaming gold coat buttons nestled cleanly on top of the skinned vertical front placket
      const chestGoldGeos: THREE.BufferGeometry[] = [
        xform(new THREE.SphereGeometry(0.010, 12, 10), [0, 0.212, 0.226], undefined, [1.0, 1.0, 0.75]),
        xform(new THREE.SphereGeometry(0.010, 12, 10), [0, 0.144, 0.271], undefined, [1.0, 1.0, 0.75]),
        xform(new THREE.SphereGeometry(0.010, 12, 10), [0, 0.080, 0.285], undefined, [1.0, 1.0, 0.75]),
      ];
      mergeAndAdd(chestGoldGeos, goldMat, 'SantaCoat_Buttons', spine2Bone);
    }

    // -------------------------------------------------------------------------
    // 6. FOREARMS & HANDS: Plumper Fur Wrist Cuffs + Cozy White Mittens
    // -------------------------------------------------------------------------
    for (const side of ['Left', 'Right'] as Side[]) {
      const foreArm = this.bones[`${side}ForeArm`];
      if (foreArm) {
        const cuffGeos = makePlushFurRing(0.052, 0.052, 0.023, 22, 1.08, 0.249, 0.001, 0);
        mergeAndAdd(cuffGeos, furMat, `SantaWristCuff_${side}`, foreArm);
      }

      const handBone = this.bones[`${side}Hand`];
      if (handBone) {
        const s = side === 'Left' ? 1 : -1;
        const mittenGeos: THREE.BufferGeometry[] = [
          // Main rounded mitten pouch covering palm & full fingertips cleanly
          xform(
            new THREE.SphereGeometry(1, 16, 12),
            [s * 0.022, 0.110, 0.004],
            [0, 0, -s * 0.21],
            [0.052, 0.106, 0.038]
          ),
          // Cozy thumb pouch
          xform(
            new THREE.SphereGeometry(1, 12, 8),
            [-s * 0.022, 0.072, 0.048],
            [0.46, 0, s * 0.18],
            [0.022, 0.046, 0.025]
          ),
        ];
        mergeAndAdd(mittenGeos, mittenMat, `SantaMitten_${side}`, handBone);
      }
    }

    // -------------------------------------------------------------------------
    // 7. HEAD: Sculpted Fibrous 3D Beard, Handlebar Mustache, Brows & Hat
    // -------------------------------------------------------------------------
    const headBone = this.bones.Head;
    if (headBone) {
      const refFront = new THREE.Vector3(0, 0, 1);
      const refBack = new THREE.Vector3(0, 0, -1);

      // 7a. Continuous Sculpted Wave-Lock Beard Body (with subtle GPU sway below chin)
      mergeAndAdd([makeSculptedBeardBaseGeo()], beardBaseMat, 'Santa_Beard_Base', headBone);

      // Cheek, sideburn & temple upper wave-locks blending seamlessly up under hat brim (fixed on head)
      const upperLockGeos: THREE.BufferGeometry[] = [];
      for (const s of [-1, 1]) {
        // Sideburn sweeping seamlessly from under hat brim down along cheekbone into beard
        upperLockGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(s * 0.088, 0.060, 0.026),
              new THREE.Vector3(s * 0.084, 0.016, 0.060),
              new THREE.Vector3(s * 0.070, -0.036, 0.092),
              new THREE.Vector3(s * 0.048, -0.096, 0.112),
            ]),
            (t) => 0.017 * Math.sin(Math.PI * (0.18 + 0.72 * t)) * (1 - 0.55 * Math.pow(t, 2.2)),
            (t) => 0.0085 * (1 - 0.55 * Math.pow(t, 2.0)),
            new THREE.Vector3(s * 0.72, 0, 0.69),
            16,
            12,
            0.90,
            0.99
          )
        );
        // Cheekbone wave-lock curving softly lateral to mustache into mid-beard (embedded cleanly at root)
        upperLockGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(s * 0.072, -0.008, 0.088),
              new THREE.Vector3(s * 0.064, -0.046, 0.111),
              new THREE.Vector3(s * 0.050, -0.088, 0.121),
              new THREE.Vector3(s * 0.036, -0.122, 0.117),
            ]),
            (t) => 0.017 * Math.sin(Math.PI * (0.20 + 0.72 * t)) * (1 - 0.60 * Math.pow(t, 2.2)),
            (t) => 0.0075 * (1 - 0.60 * Math.pow(t, 2.0)),
            new THREE.Vector3(s * 0.50, 0, 0.86),
            16,
            12,
            0.93,
            0.99
          )
        );
      }

      // Sculpted Back-of-Head & Nape Silver-White Hair Locks peeking gracefully under the rear hat brim
      const napeSpecs: Array<{ x: number; xTip: number; yTop: number; yBot: number; zTop: number; zBot: number; w: number }> = [
        { x: 0.0, xTip: 0.003, yTop: 0.054, yBot: -0.016, zTop: -0.084, zBot: -0.085, w: 0.025 },
        { x: -0.028, xTip: -0.032, yTop: 0.054, yBot: -0.012, zTop: -0.081, zBot: -0.082, w: 0.023 },
        { x: 0.028, xTip: 0.032, yTop: 0.054, yBot: -0.012, zTop: -0.081, zBot: -0.082, w: 0.023 },
        { x: -0.056, xTip: -0.062, yTop: 0.056, yBot: -0.008, zTop: -0.068, zBot: -0.069, w: 0.022 },
        { x: 0.056, xTip: 0.062, yTop: 0.056, yBot: -0.008, zTop: -0.068, zBot: -0.069, w: 0.022 },
        { x: -0.076, xTip: -0.082, yTop: 0.058, yBot: 0.002, zTop: -0.042, zBot: -0.038, w: 0.020 },
        { x: 0.076, xTip: 0.082, yTop: 0.058, yBot: 0.002, zTop: -0.042, zBot: -0.038, w: 0.020 },
        { x: -0.086, xTip: -0.088, yTop: 0.060, yBot: 0.008, zTop: -0.010, zBot: -0.004, w: 0.019 },
        { x: 0.086, xTip: 0.088, yTop: 0.060, yBot: 0.008, zTop: -0.010, zBot: -0.004, w: 0.019 },
      ];
      for (const n of napeSpecs) {
        const ref = new THREE.Vector3(n.x * 8, 0, n.zTop).normalize();
        upperLockGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(n.x, n.yTop, n.zTop),
              new THREE.Vector3((n.x + n.xTip) * 0.5, (n.yTop + n.yBot) * 0.5, (n.zTop + n.zBot) * 0.5 - 0.006),
              new THREE.Vector3(n.xTip, n.yBot, n.zBot + 0.003),
            ]),
            (t) => n.w * (0.85 + 0.15 * Math.sin(Math.PI * t)) * (1 - 0.58 * Math.pow(t, 2.2)),
            (t) => 0.0095 * (1 - 0.55 * Math.pow(t, 2.0)),
            ref.lengthSq() > 0.01 ? ref : refBack,
            12,
            12,
            0.88,
            0.97
          )
        );
      }
      mergeAndAdd(upperLockGeos, beardMat, 'Santa_Beard_UpperAndNape', headBone);

      // 7a-2. Lower-Beard Jiggle/Bob Pivot with Overlapping Tapered Flowing Wave-Lock Strands
      const beardTipGroup = new THREE.Group();
      beardTipGroup.name = 'Santa_BeardTipPivot';
      beardTipGroup.position.set(0, -0.052, 0.118);
      beardTipGroup.visible = this.characterId === 'santa';
      headBone.add(beardTipGroup);
      this.santaAttachments.push(beardTipGroup);
      this.beardPivot = beardTipGroup;

      // Local coordinates relative to beardTipGroup (0, -0.052, 0.118) — roots tucked cleanly inside beard body
      const lowerLockDefs = [
        { x0: 0.000, x1: -0.004, x2: 0.002, y0: -0.006, y2: -0.120, z0: 0.004, z1: 0.021, z2: 0.010, w: 0.022 },
        { x0: -0.019, x1: -0.023, x2: -0.016, y0: -0.004, y2: -0.112, z0: 0.002, z1: 0.018, z2: 0.008, w: 0.020 },
        { x0: 0.019, x1: 0.023, x2: 0.016, y0: -0.004, y2: -0.112, z0: 0.002, z1: 0.018, z2: 0.008, w: 0.020 },
        { x0: -0.038, x1: -0.041, x2: -0.028, y0: 0.002, y2: -0.096, z0: -0.004, z1: 0.012, z2: 0.004, w: 0.018 },
        { x0: 0.038, x1: 0.041, x2: 0.028, y0: 0.002, y2: -0.096, z0: -0.004, z1: 0.012, z2: 0.004, w: 0.018 },
      ];
      const lowerLockGeos = lowerLockDefs.map((d) =>
        makeSculptedHairLockGeo(
          new THREE.CatmullRomCurve3([
            new THREE.Vector3(d.x0, d.y0, d.z0),
            new THREE.Vector3(d.x1, d.y2 * 0.45, d.z1),
            new THREE.Vector3(d.x2, d.y2 * 0.80, d.z1 * 0.72),
            new THREE.Vector3(d.x2 * 0.88, d.y2, d.z2),
          ]),
          (t) => d.w * Math.sin(Math.PI * (0.20 + 0.74 * t)) * (1 - 0.68 * Math.pow(t, 2.2)),
          (t) => 0.009 * (1 - 0.65 * Math.pow(t, 2.0)),
          new THREE.Vector3(d.x0 * 4, 0, 1).normalize(),
          16,
          12,
          0.93,
          1.0
        )
      );
      mergeAndAdd(lowerLockGeos, beardMat, 'Santa_Beard_TipLocks', beardTipGroup, false);

      // 7b. Sculpted Swept Handlebar Mustache (symmetrical S-curved wings meeting seamlessly at philtrum)
      const mustacheGeos: THREE.BufferGeometry[] = [];
      for (const s of [-1, 1]) {
        // Primary full mustache wing sweeping outward & curling upward into rounded handlebar tip
        mustacheGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(-s * 0.004, -0.018, 0.128),
              new THREE.Vector3(s * 0.018, -0.021, 0.133),
              new THREE.Vector3(s * 0.040, -0.025, 0.125),
              new THREE.Vector3(s * 0.056, -0.018, 0.116),
              new THREE.Vector3(s * 0.064, -0.009, 0.113),
            ]),
            (t) => 0.0145 * Math.sin(Math.PI * (0.28 + 0.65 * t)) * (1 - 0.65 * Math.pow(t, 2.2)),
            (t) => 0.0110 * (1 - 0.62 * Math.pow(t, 2.0)),
            new THREE.Vector3(s * 0.25, 0.15, 0.95).normalize(),
            18,
            12,
            0.91,
            0.99
          )
        );
        // Subtle lower-lip draping mustache crest lock for rich layered fullness
        mustacheGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(-s * 0.002, -0.021, 0.129),
              new THREE.Vector3(s * 0.020, -0.026, 0.132),
              new THREE.Vector3(s * 0.036, -0.028, 0.122),
            ]),
            (t) => 0.0105 * Math.sin(Math.PI * (0.26 + 0.68 * t)) * (1 - 0.62 * Math.pow(t, 2.1)),
            (t) => 0.0080 * (1 - 0.60 * Math.pow(t, 2.0)),
            refFront,
            12,
            12,
            0.90,
            0.98
          )
        );
      }
      mergeAndAdd(mustacheGeos, beardMat, 'Santa_Mustache', headBone);

      // 7c. Realistic Textured Bushy White Eyebrows (proud arched brow locks clear of forehead skin)
      const browGeos: THREE.BufferGeometry[] = [];
      for (const s of [-1, 1]) {
        browGeos.push(
          makeSculptedHairLockGeo(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(s * 0.014, 0.050, 0.118),
              new THREE.Vector3(s * 0.032, 0.056, 0.120),
              new THREE.Vector3(s * 0.051, 0.050, 0.109),
            ]),
            (t) => 0.0072 * (0.68 + 0.32 * Math.sin(Math.PI * t)) * (1 - 0.56 * Math.pow(t, 2.2)),
            (t) => 0.0068 * (1 - 0.48 * Math.pow(t, 2.0)),
            refFront,
            14,
            12,
            0.94,
            1.0
          )
        );
      }
      mergeAndAdd(browGeos, beardMat, 'Santa_Eyebrows', headBone);

      // 7d. Iconic 3D Santa Hat / Zipfelmuetze with 3-Segment Articulated Tail & Bobbing Pom-Pom
      const hatBase = new THREE.Group();
      hatBase.name = 'SantaHat_BaseGroup';
      hatBase.position.set(0, 0.080, 0.003);
      hatBase.rotation.x = -0.22;
      hatBase.visible = this.characterId === 'santa';
      headBone.add(hatBase);
      this.santaAttachments.push(hatBase);
      this.hatBaseGroup = hatBase;

      // Smooth sculpted plush snow-white fleece hatband around crown/forehead
      const brimGeos = makePlushFurRing(0.106, 0.114, 0.028, 30, 1.04, 0, 0, 0);
      mergeAndAdd(brimGeos, furMat, 'SantaHat_FurBrim', hatBase, false);

      // Crimson velvet dome
      const crownGeos: THREE.BufferGeometry[] = [
        xform(new THREE.CylinderGeometry(0.068, 0.099, 0.105, 24), [0, 0.048, -0.004]),
        xform(new THREE.SphereGeometry(0.068, 18, 12), [0, 0.098, -0.004]),
      ];
      mergeAndAdd(crownGeos, velvetMat, 'SantaHat_Crown', hatBase, false);

      // Segmented velvet conical tail (3 hinged pivots for fluid spring-pendulum bounce!)
      const seg1 = new THREE.Group();
      seg1.name = 'SantaHat_Seg1Pivot';
      seg1.position.set(0, 0.096, -0.012);
      seg1.rotation.set(-0.72, 0, 0.26);
      hatBase.add(seg1);
      this.hatSeg1Pivot = seg1;

      mergeAndAdd(
        [
          xform(new THREE.SphereGeometry(0.067, 16, 10), [0, 0, 0]),
          xform(new THREE.CylinderGeometry(0.046, 0.067, 0.110, 18), [0, 0.055, 0]),
        ],
        velvetMat,
        'SantaHat_TailSeg1',
        seg1,
        false
      );

      const seg2 = new THREE.Group();
      seg2.name = 'SantaHat_Seg2Pivot';
      seg2.position.set(0, 0.106, 0);
      seg2.rotation.set(-0.78, 0, 0.14);
      seg1.add(seg2);
      this.hatSeg2Pivot = seg2;

      mergeAndAdd(
        [
          xform(new THREE.SphereGeometry(0.045, 14, 10), [0, 0, 0]),
          xform(new THREE.CylinderGeometry(0.026, 0.046, 0.110, 16), [0, 0.055, 0]),
        ],
        velvetMat,
        'SantaHat_TailSeg2',
        seg2,
        false
      );

      const seg3 = new THREE.Group();
      seg3.name = 'SantaHat_Seg3Pivot';
      seg3.position.set(0, 0.106, 0);
      seg3.rotation.set(-0.44, 0, 0.08);
      seg2.add(seg3);
      this.hatSeg3Pivot = seg3;

      mergeAndAdd(
        [
          xform(new THREE.SphereGeometry(0.025, 12, 8), [0, 0, 0]),
          xform(new THREE.CylinderGeometry(0.009, 0.026, 0.095, 14), [0, 0.047, 0]),
        ],
        velvetMat,
        'SantaHat_TailSeg3',
        seg3,
        false
      );

      // Fluffy multi-tuft snow-white Pom-Pom at tail tip
      const pomGeos: THREE.BufferGeometry[] = [
        xform(new THREE.SphereGeometry(0.035, 14, 10), [0, 0.096, 0]),
      ];
      const goldenAngle = Math.PI * (3 - Math.sqrt(5));
      const puffCount = 14;
      for (let i = 0; i < puffCount; i++) {
        const y = 1 - (i / (puffCount - 1)) * 2;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = goldenAngle * i;
        const dist = 0.025;
        pomGeos.push(
          xform(new THREE.SphereGeometry(0.018, 10, 8), [
            Math.cos(theta) * r * dist,
            0.096 + y * dist,
            Math.sin(theta) * r * dist,
          ])
        );
      }
      mergeAndAdd(pomGeos, furMat, 'SantaHat_PomPom', seg3, false);
    }
  }

  private updateSantaHatPhysics(dt: number, ctrl: SurfskateController): void {
    if (!this.hatBaseGroup || !this.hatSeg1Pivot || !this.hatSeg2Pivot || !this.hatSeg3Pivot) return;
    if (dt <= 0) return;

    const simDt = Math.min(dt, 0.04);
    this.hatAnimElapsed += simDt;

    this.hatBaseGroup.updateWorldMatrix(true, false);
    this.hatBaseGroup.getWorldPosition(this.tmpHatWorldPos);
    this.hatBaseGroup.getWorldQuaternion(this.tmpHatWorldQuat);

    if (
      !Number.isFinite(this.tmpHatWorldPos.x) ||
      !Number.isFinite(this.tmpHatWorldPos.y) ||
      !Number.isFinite(this.tmpHatWorldPos.z)
    ) {
      return;
    }

    if (!this.hatPhysicsInitialized) {
      this.hatPrevWorldPos.copy(this.tmpHatWorldPos);
      this.hatPrevWorldVel.set(0, 0, 0);
      this.hatSpringPitch = 0;
      this.hatSpringPitchVel = 0;
      this.hatSpringRoll = 0;
      this.hatSpringRollVel = 0;
      this.hatTipLagPitch = 0;
      this.hatTipLagRoll = 0;
      this.beardSpringPitch = 0;
      this.beardSpringPitchVel = 0;
      this.beardSpringRoll = 0;
      this.beardSpringRollVel = 0;
      this.hatPhysicsInitialized = true;
      return;
    }

    // Reset spring seamlessly on respawn/teleport (> 1.5m jump in one frame)
    const dispSq = this.tmpHatWorldPos.distanceToSquared(this.hatPrevWorldPos);
    if (dispSq > 2.25) {
      this.hatPrevWorldPos.copy(this.tmpHatWorldPos);
      this.hatPrevWorldVel.set(0, 0, 0);
      this.hatSpringPitch *= 0.2;
      this.hatSpringRoll *= 0.2;
      this.hatSpringPitchVel = 0;
      this.hatSpringRollVel = 0;
      this.beardSpringPitch = 0;
      this.beardSpringRoll = 0;
      this.beardSpringPitchVel = 0;
      this.beardSpringRollVel = 0;
      return;
    }

    // World velocity & acceleration of Santa's head
    this.tmpHatWorldVel
      .copy(this.tmpHatWorldPos)
      .sub(this.hatPrevWorldPos)
      .divideScalar(simDt);
    this.hatPrevWorldPos.copy(this.tmpHatWorldPos);

    this.tmpHatAccel
      .copy(this.tmpHatWorldVel)
      .sub(this.hatPrevWorldVel)
      .divideScalar(simDt);
    this.hatPrevWorldVel.copy(this.tmpHatWorldVel);
    if (this.tmpHatAccel.lengthSq() > 1225) {
      this.tmpHatAccel.setLength(35);
    }

    // Apparent world force on hat tail: inertia + aerodynamic drag + gravity droop
    this.tmpHatForceWorld
      .set(0, -0.36, 0)
      .addScaledVector(this.tmpHatAccel, -0.048)
      .addScaledVector(this.tmpHatWorldVel, -0.036);

    // Transform force into hatBaseGroup-local space (zero allocations)
    this.tmpHatInvQuat.copy(this.tmpHatWorldQuat).invert();
    this.tmpHatForceLocal.copy(this.tmpHatForceWorld).applyQuaternion(this.tmpHatInvQuat);

    // Subtle wind flutter when moving or carving
    const speedFactor = THREE.MathUtils.clamp((ctrl.speed || 0) / 8.0, 0, 1.3);
    const flutter = Math.sin(this.hatAnimElapsed * (4.4 + speedFactor * 6.5)) * (0.04 + 0.14 * speedFactor);
    const sway = Math.cos(this.hatAnimElapsed * (3.7 + speedFactor * 5.2)) * (0.03 + 0.12 * speedFactor);

    const targetPitch = THREE.MathUtils.clamp(
      this.tmpHatForceLocal.z * 0.44 + this.tmpHatForceLocal.y * 0.24 + flutter,
      -0.68,
      0.62
    );
    const targetRoll = THREE.MathUtils.clamp(
      -this.tmpHatForceLocal.x * 0.50 + sway,
      -0.65,
      0.65
    );

    // Under-damped spring-damper integration for lively bouncy pom-pom physics
    const stiffness = 62.0;
    const damping = 6.8;
    const pitchAcc = (targetPitch - this.hatSpringPitch) * stiffness - this.hatSpringPitchVel * damping;
    const rollAcc = (targetRoll - this.hatSpringRoll) * stiffness - this.hatSpringRollVel * damping;

    this.hatSpringPitchVel += pitchAcc * simDt;
    this.hatSpringRollVel += rollAcc * simDt;
    this.hatSpringPitch = THREE.MathUtils.clamp(this.hatSpringPitch + this.hatSpringPitchVel * simDt, -0.75, 0.72);
    this.hatSpringRoll = THREE.MathUtils.clamp(this.hatSpringRoll + this.hatSpringRollVel * simDt, -0.72, 0.72);

    // Secondary trailing tip lag so segment 3 & pom-pom whip cleanly behind segments 1-2
    const lagAlpha = Math.min(1, simDt * 13.0);
    this.hatTipLagPitch += (this.hatSpringPitch - this.hatTipLagPitch) * lagAlpha;
    this.hatTipLagRoll += (this.hatSpringRoll - this.hatTipLagRoll) * lagAlpha;

    this.hatSeg1Pivot.rotation.set(
      -0.72 + this.hatSpringPitch * 0.34,
      0,
      0.26 + this.hatSpringRoll * 0.34
    );
    this.hatSeg2Pivot.rotation.set(
      -0.78 + this.hatSpringPitch * 0.48,
      0,
      0.14 + this.hatSpringRoll * 0.48
    );
    this.hatSeg3Pivot.rotation.set(
      -0.44 + this.hatTipLagPitch * 0.64,
      0,
      0.08 + this.hatTipLagRoll * 0.64
    );

    // Subtle lower-beard jiggle & carve sway (keeps beard firmly out of chest collar)
    const beardTargetPitch = THREE.MathUtils.clamp(
      this.tmpHatForceLocal.z * 0.10 - this.tmpHatForceLocal.y * 0.08 + flutter * 0.14,
      -0.11,
      0.13
    );
    const beardTargetRoll = THREE.MathUtils.clamp(
      -this.tmpHatForceLocal.x * 0.12 + sway * 0.12,
      -0.11,
      0.11
    );
    const beardStiff = 88.0;
    const beardDamp = 9.5;
    this.beardSpringPitchVel +=
      ((beardTargetPitch - this.beardSpringPitch) * beardStiff - this.beardSpringPitchVel * beardDamp) * simDt;
    this.beardSpringRollVel +=
      ((beardTargetRoll - this.beardSpringRoll) * beardStiff - this.beardSpringRollVel * beardDamp) * simDt;
    this.beardSpringPitch = THREE.MathUtils.clamp(
      this.beardSpringPitch + this.beardSpringPitchVel * simDt,
      -0.12,
      0.14
    );
    this.beardSpringRoll = THREE.MathUtils.clamp(
      this.beardSpringRoll + this.beardSpringRollVel * simDt,
      -0.12,
      0.12
    );
    if (this.beardPivot) {
      this.beardPivot.rotation.set(this.beardSpringPitch, 0, this.beardSpringRoll);
    }
    this.beardSwayUniform.value.set(
      this.beardSpringPitch,
      this.beardSpringRoll,
      this.hatAnimElapsed * (3.5 + speedFactor * 4.5)
    );
  }
}
