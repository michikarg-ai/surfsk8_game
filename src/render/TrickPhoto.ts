import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { SkaterVisuals } from '../entities/SkaterVisuals';
import { CHUNK_NAME } from './ParkDetail';
import { PostFX } from './PostFX';

/** A finished picture. RGB is the graded photo, alpha is the skater's cut-out mask; rows run bottom to top. */
export interface TrickPhotoPixels {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface TrickPhotoShot {
  /** Horizontal direction of travel, unit length. */
  travel: THREE.Vector3;
  /** Where the skater sits on the page: centre x and top edge as fractions, height and width limits. */
  frame: { x: number; top: number; height: number; width: number };
  night: boolean;
  /** Extra weight for picturing the landmark behind the skater. */
  landmark: THREE.Vector3;
}

export interface TrickPhotoDeps {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  rider: SkaterVisuals;
  /** The game's camera; only its clipping range is copied (the sky dome sits just inside it). */
  liveCamera: THREE.PerspectiveCamera;
  /** Height of the ride surface; used as a second check next to the voxel grid. */
  groundAt: (x: number, z: number) => number;
  /** Name of scene groups that belong to the game, not to the world (rings, arrows, markers). */
  hiddenGroups: readonly string[];
  /** Chooses detail levels, visible people and plants for this camera instead of the game's. */
  adaptDetail: (camera: THREE.PerspectiveCamera, height: number) => void;
  /** An existing point light that is always in the scene, borrowed as the photographer's flash. */
  getFlashLight: () => THREE.PointLight | null;
}

const RIDER_LAYER = 29;
const BODY_BONES = [
  'Head', 'Hips', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand',
  'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot',
] as const;
const FOV = 50;

const CELL = 0.2;
const GRID_XZ = 72; // 14.4 m
const GRID_Y = 48; // 9.6 m
const GRID_BELOW = 3.2;

/**
 * Coarse solid/empty grid around one stunt spot, filled from the real triangles a slice per frame.
 * It answers "is the camera inside something" and "can the lens see the skater" in microseconds.
 */
class SpotVoxels {
  private readonly cells = new Uint8Array(GRID_XZ * GRID_XZ * GRID_Y);
  private readonly origin = new THREE.Vector3();
  private work: Generator<void> | null = null;

  public start(center: THREE.Vector3, scene: THREE.Scene, skip: ReadonlySet<THREE.Object3D>): void {
    this.cells.fill(0);
    this.origin.set(center.x - (GRID_XZ * CELL) / 2, center.y - GRID_BELOW, center.z - (GRID_XZ * CELL) / 2);
    this.work = this.build(scene, skip);
  }

  /** Works for about `budgetMs`; returns true once the grid is complete. */
  public advance(budgetMs: number): boolean {
    if (!this.work) return true;
    const end = performance.now() + budgetMs;
    do {
      if (this.work.next().done) {
        this.work = null;
        return true;
      }
    } while (performance.now() < end);
    return false;
  }

  public stop(): void {
    this.work = null;
  }

  public solid(x: number, y: number, z: number): boolean {
    const i = Math.floor((x - this.origin.x) / CELL);
    const j = Math.floor((y - this.origin.y) / CELL);
    const k = Math.floor((z - this.origin.z) / CELL);
    if (i < 0 || j < 0 || k < 0 || i >= GRID_XZ || j >= GRID_Y || k >= GRID_XZ) return false;
    return this.cells[(j * GRID_XZ + k) * GRID_XZ + i] !== 0;
  }

  private *build(scene: THREE.Scene, skip: ReadonlySet<THREE.Object3D>): Generator<void> {
    const meshes: THREE.Mesh[] = [];
    const collect = (o: THREE.Object3D): void => {
      if (!o.visible || skip.has(o)) return;
      const mesh = o as THREE.Mesh;
      // Split meshes count once and in full detail; parts joined into another mesh are on no layer
      const isCopy = mesh.name === CHUNK_NAME || mesh.layers.mask === 0;
      if (mesh.isMesh && !isCopy && !(mesh as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(mesh);
      for (const c of o.children) collect(c);
    };
    collect(scene);

    const max = new THREE.Vector3(GRID_XZ * CELL, GRID_Y * CELL, GRID_XZ * CELL).add(this.origin);
    const box = new THREE.Box3(this.origin.clone(), max);
    const sphere = new THREE.Sphere();
    const matrix = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const triBox = new THREE.Box3();
    const p = new THREE.Vector3();
    let sinceYield = 0;

    for (const mesh of meshes) {
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!mat || mat.side === THREE.BackSide || (mat.transparent && !mat.depthWrite)) continue;
      const geo = mesh.geometry;
      const pos = geo.getAttribute('position');
      if (!pos) continue;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const inst = mesh as THREE.InstancedMesh;
      const count = inst.isInstancedMesh ? inst.count : 1;
      const index = geo.getIndex();
      const last = Math.min(index ? index.count : pos.count, geo.drawRange.start + geo.drawRange.count);

      for (let n = 0; n < count; n++) {
        matrix.copy(mesh.matrixWorld);
        if (inst.isInstancedMesh) {
          inst.getMatrixAt(n, triMatrix);
          matrix.multiply(triMatrix);
        }
        sphere.copy(geo.boundingSphere!).applyMatrix4(matrix);
        if (++sinceYield % 64 === 0) yield;
        if (!sphere.intersectsBox(box)) continue;

        for (let i = geo.drawRange.start; i + 2 < last; i += 3) {
          if (++sinceYield % 256 === 0) yield;
          a.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(matrix);
          b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1).applyMatrix4(matrix);
          c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2).applyMatrix4(matrix);
          triBox.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
          if (!triBox.intersectsBox(box)) continue;
          yield* this.fillTriangle(a, b, c, box, p);
        }
      }
    }
  }

  private *fillTriangle(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    box: THREE.Box3,
    p: THREE.Vector3
  ): Generator<void> {
    const step = CELL * 0.8;
    const nu = Math.max(1, Math.ceil(a.distanceTo(b) / step));
    const nv = Math.max(1, Math.ceil(a.distanceTo(c) / step));
    // Terrain and sea triangles hundreds of metres long: the heightfield covers the ground there
    if (nu * nv > 90000) return;
    for (let i = 0; i <= nu; i++) {
      if (i % 40 === 39) yield;
      const u = i / nu;
      const vMax = Math.ceil((1 - u) * nv);
      for (let j = 0; j <= vMax; j++) {
        const v = Math.min(1 - u, j / nv);
        p.set(
          a.x + (b.x - a.x) * u + (c.x - a.x) * v,
          a.y + (b.y - a.y) * u + (c.y - a.y) * v,
          a.z + (b.z - a.z) * u + (c.z - a.z) * v
        );
        if (!box.containsPoint(p)) continue;
        const x = Math.floor((p.x - this.origin.x) / CELL);
        const y = Math.floor((p.y - this.origin.y) / CELL);
        const z = Math.floor((p.z - this.origin.z) / CELL);
        if (x < GRID_XZ && y < GRID_Y && z < GRID_XZ) this.cells[(y * GRID_XZ + z) * GRID_XZ + x] = 1;
      }
    }
  }
}

const triMatrix = new THREE.Matrix4();

/**
 * Takes a portrait of the skater from its own camera, off screen, without touching the live picture.
 *
 * prepare() allocates while the player is busy reading the briefing, capture() renders one candidate on the
 * GPU only, keep() marks the last candidate as the one to use, read() copies it back asynchronously.
 */
export class TrickPhoto {
  public readonly width: number;
  public readonly height: number;
  /** CPU time of the last capture, for the console. */
  public lastCaptureMs = 0;
  public lastAngle = '';

  private readonly camera = new THREE.PerspectiveCamera(FOV, 3 / 4);
  private readonly voxels = new SpotVoxels();
  private readonly quad = new FullScreenQuad();
  private readonly packMat = new THREE.ShaderMaterial({
    uniforms: { tPhoto: { value: null }, tMask: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader:
      'uniform sampler2D tPhoto; uniform sampler2D tMask; varying vec2 vUv;' +
      'void main(){ gl_FragColor = vec4(texture2D(tPhoto, vUv).rgb, texture2D(tMask, vUv).a); }',
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.NoBlending,
  });
  /** Own post stage: the game's one is sized to the canvas. */
  private fx: PostFX | null = null;
  private photoRT: THREE.WebGLRenderTarget | null = null;
  private maskRT: THREE.WebGLRenderTarget | null = null;
  private scratchRT: THREE.WebGLRenderTarget | null = null;
  private bestRT: THREE.WebGLRenderTarget | null = null;

  /** Other people near the spot; they walk, so they are looked up for every picture. */
  private people: THREE.SkinnedMesh[] = [];
  private readonly passers: THREE.Vector3[] = [];
  private readonly pts: THREE.Vector3[] = [];
  private readonly body = new THREE.Vector3();
  private readonly chest = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();

  constructor(private readonly deps: TrickPhotoDeps, size: { width: number; height: number }) {
    this.width = size.width;
    this.height = size.height;
  }

  public get ready(): boolean {
    return this.scratchRT !== null;
  }

  /** Allocates everything and starts reading the surroundings of the spot. */
  public prepare(spot: THREE.Vector3): void {
    const { renderer, scene } = this.deps;
    if (renderer.getContext().isContextLost()) throw new Error('context lost');
    if (!this.scratchRT) {
      const packed = (): THREE.WebGLRenderTarget =>
        new THREE.WebGLRenderTarget(this.width, this.height, { depthBuffer: false });
      this.photoRT = packed();
      this.scratchRT = packed();
      this.bestRT = packed();
      this.maskRT = new THREE.WebGLRenderTarget(this.width, this.height, {
        samples: Math.min(4, renderer.capabilities.maxSamples),
        colorSpace: THREE.SRGBColorSpace,
      });
      // Same flag as in PostFX: keeps the programs already compiled for the canvas
      this.maskRT.texture.internalFormat = 'RGBA8';
      (this.maskRT as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    }
    if (!this.fx) {
      this.fx = new PostFX(renderer, scene, true);
      this.warmUp();
    }
    const skip = new Set<THREE.Object3D>([this.deps.rider.root]);
    for (const name of this.deps.hiddenGroups) {
      const o = scene.getObjectByName(name);
      if (o) skip.add(o);
    }
    this.people = [];
    const findPeople = (o: THREE.Object3D): void => {
      if (skip.has(o)) return;
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) this.people.push(o as THREE.SkinnedMesh);
      for (const c of o.children) findPeople(c);
    };
    findPeople(scene);
    this.voxels.start(spot, scene, skip);
  }

  /** Compiles the post stage with an empty picture, not in the middle of the trick: phones never use it in play. */
  private warmUp(): void {
    const { renderer } = this.deps;
    const target = renderer.getRenderTarget();
    const getSize = renderer.getDrawingBufferSize;
    const shadowAuto = renderer.shadowMap.autoUpdate;
    try {
      renderer.shadowMap.autoUpdate = false;
      renderer.getDrawingBufferSize = (out: THREE.Vector2) => out.set(this.width, this.height);
      this.fx!.setLook('nazare_farol', 'golden_hour');
      renderer.setRenderTarget(this.photoRT);
      this.fx!.render(new THREE.Scene(), this.camera);
      this.packMat.uniforms.tPhoto.value = this.packMat.uniforms.tMask.value = this.photoRT!.texture;
      this.quad.material = this.packMat;
      renderer.setRenderTarget(this.scratchRT);
      this.quad.render(renderer);
    } finally {
      renderer.getDrawingBufferSize = getSize;
      renderer.shadowMap.autoUpdate = shadowAuto;
      renderer.setRenderTarget(target);
    }
  }

  /** Reads a slice of the surroundings; call once per frame. True once all of it is known. */
  public tick(): boolean {
    return this.voxels.advance(1.2);
  }

  /** Renders one candidate. False when there is nothing to render into. */
  public capture(shot: TrickPhotoShot, look: { parkId: string; mood: 'golden_hour' | 'night'; quality: string }): boolean {
    const { renderer, scene } = this.deps;
    if (!this.scratchRT || !this.photoRT || !this.maskRT || !this.fx) return false;
    if (renderer.getContext().isContextLost()) return false;
    const t0 = performance.now();
    this.voxels.advance(60); // normally long finished

    if (!this.readBody()) return false;
    this.camera.near = this.deps.liveCamera.near;
    this.camera.far = this.deps.liveCamera.far;
    this.passers.length = 0;
    for (const m of this.people) {
      if (m.skeleton.bones.length === 0) continue;
      const p = new THREE.Vector3().setFromMatrixPosition(m.skeleton.bones[0].matrixWorld);
      if (p.distanceToSquared(this.body) < 64) this.passers.push(p);
    }
    this.placeCamera(shot);
    this.deps.adaptDetail(this.camera, this.height);

    const masks: Array<[THREE.Object3D, number]> = [];
    const setMask = (o: THREE.Object3D, mask: number): void => {
      masks.push([o, o.layers.mask]);
      o.layers.mask = mask;
    };
    const flash = this.deps.getFlashLight();
    const saved = {
      target: renderer.getRenderTarget(),
      autoClear: renderer.autoClear,
      shadowAuto: renderer.shadowMap.autoUpdate,
      shadowNeeds: renderer.shadowMap.needsUpdate,
      infoReset: renderer.info.autoReset,
      clearColor: renderer.getClearColor(new THREE.Color()),
      clearAlpha: renderer.getClearAlpha(),
      background: scene.background,
      flashPos: flash?.position.clone(),
      flashPower: flash?.intensity ?? 0,
      flashReach: flash?.distance ?? 0,
      getSize: renderer.getDrawingBufferSize,
      pointScale: 0,
    };
    const pointScale = (this.deps.rider.particleMesh.material as THREE.ShaderMaterial).uniforms?.uScale;
    saved.pointScale = pointScale?.value ?? 0;
    const canvasHeight = Math.max(1, renderer.domElement.height);

    try {
      // Hidden one by one through their layer: hiding a group would drop its lights and recompile everything
      const hide = (o: THREE.Object3D): void => {
        const r = o as THREE.Mesh & THREE.Sprite & THREE.Points & THREE.Line;
        if (r.isMesh || r.isSprite || r.isPoints || r.isLine) setMask(o, 0);
      };
      for (const name of this.deps.hiddenGroups) scene.getObjectByName(name)?.traverse(hide);
      hide(this.deps.rider.trailMesh);

      if (flash && flash.parent) {
        const d = this.camera.position.distanceTo(this.body);
        this.tmp.set(0.55, 0.6, 0).applyQuaternion(this.camera.quaternion).add(this.camera.position);
        flash.position.copy(flash.parent.worldToLocal(this.tmp));
        flash.distance = 14;
        flash.intensity = (shot.night ? 3.4 : 0.95) * Math.pow(d, flash.decay);
      }
      if (pointScale) pointScale.value = (saved.pointScale * this.height) / canvasHeight;

      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.getDrawingBufferSize = (out: THREE.Vector2) => out.set(this.width, this.height);

      // three poses each skeleton once per frame number: a new number, or the pose of the last picture is used
      renderer.info.render.frame++;
      this.fx.setQuality(look.quality === 'high' ? 'high' : 'medium');
      this.fx.setLook(look.parkId, look.mood);
      renderer.setRenderTarget(this.photoRT);
      this.fx.render(scene, this.camera);

      // The skater alone, same lights and programs; only the coverage in alpha is used
      const riderMask = 1 << RIDER_LAYER;
      const skip = new Set<THREE.Object3D>();
      this.deps.rider.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = Array.isArray(m.material) ? m.material[0] : m.material;
        // Contact shadow and other decals are no part of the cut-out
        if ((mat as THREE.ShaderMaterial).isShaderMaterial && !mat.depthWrite) skip.add(o);
        else setMask(o, o.layers.mask | riderMask);
      });
      scene.traverse((o) => {
        if ((o as THREE.Light).isLight) setMask(o, o.layers.mask | riderMask);
      });
      this.camera.layers.mask = riderMask;
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = true;
      renderer.setRenderTarget(this.maskRT);
      renderer.render(scene, this.camera);

      this.packMat.uniforms.tPhoto.value = this.photoRT.texture;
      this.packMat.uniforms.tMask.value = this.maskRT.texture;
      this.quad.material = this.packMat;
      renderer.setRenderTarget(this.scratchRT);
      this.quad.render(renderer);
    } finally {
      this.camera.layers.set(0);
      for (let i = masks.length - 1; i >= 0; i--) masks[i][0].layers.mask = masks[i][1];
      renderer.getDrawingBufferSize = saved.getSize;
      scene.background = saved.background;
      renderer.setClearColor(saved.clearColor, saved.clearAlpha);
      renderer.autoClear = saved.autoClear;
      renderer.shadowMap.autoUpdate = saved.shadowAuto;
      renderer.shadowMap.needsUpdate = saved.shadowNeeds;
      renderer.info.autoReset = saved.infoReset;
      if (flash && saved.flashPos) {
        flash.position.copy(saved.flashPos);
        flash.intensity = saved.flashPower;
        flash.distance = saved.flashReach;
        flash.updateMatrixWorld();
      }
      if (pointScale) pointScale.value = saved.pointScale;
      renderer.setRenderTarget(saved.target);
    }
    this.lastCaptureMs = performance.now() - t0;
    return true;
  }

  /** The last captured candidate becomes the picture to use. */
  public keep(): void {
    const s = this.scratchRT;
    this.scratchRT = this.bestRT;
    this.bestRT = s;
  }

  /** Copies the kept picture to memory without stalling the GPU. */
  public async read(): Promise<TrickPhotoPixels> {
    if (!this.bestRT) throw new Error('no photo');
    const data = new Uint8Array(this.width * this.height * 4);
    const copy = this.deps.renderer.readRenderTargetPixelsAsync(this.bestRT, 0, 0, this.width, this.height, data);
    let timer = 0;
    const late = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('photo read timed out')), 4000);
    });
    try {
      await Promise.race([copy, late]);
    } finally {
      window.clearTimeout(timer);
    }
    return { data, width: this.width, height: this.height };
  }

  /** Frees all GPU memory; prepare() allocates again. */
  public release(): void {
    this.voxels.stop();
    this.people = [];
    this.passers.length = 0;
    for (const rt of [this.photoRT, this.maskRT, this.scratchRT, this.bestRT]) rt?.dispose();
    this.photoRT = this.maskRT = this.scratchRT = this.bestRT = null;
    this.packMat.uniforms.tPhoto.value = null;
    this.packMat.uniforms.tMask.value = null;
    this.fx?.setQuality('low'); // drops its targets
  }

  // --- Framing -------------------------------------------------------------------------------

  /** Collects body points and the direction the chest faces. */
  private readBody(): boolean {
    const root = this.deps.rider.root;
    // The rig's logical bone table, valid for every character
    const bones = (this.deps.rider as unknown as { bones: Record<string, THREE.Bone | undefined> }).bones;
    const at = (name: string): THREE.Vector3 | null => {
      const bone = bones[name];
      return bone ? new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld) : null;
    };
    root.updateMatrixWorld(true);
    this.pts.length = 0;
    for (const name of BODY_BONES) {
      const p = at(name);
      if (p) this.pts.push(p);
    }
    if (this.pts.length < 6) return false;
    const box = new THREE.Box3();
    const left = at('LeftArm');
    const right = at('RightArm');
    const hips = at('Hips');
    const head = at('Head');
    // Crown of the head and both ends of the board stick out of the skeleton
    if (head) this.pts.push(head.clone().add(new THREE.Vector3(0, 0.2, 0)));
    for (const z of [-0.45, 0.45]) this.pts.push(new THREE.Vector3(0, 0, z).applyMatrix4(root.matrixWorld));
    for (const p of this.pts) box.expandByPoint(p);
    box.getCenter(this.body);
    if (left && right && hips && head) {
      // Characters face +Z with the left arm at +X: chest = left-to-right crossed with up
      this.tmp.subVectors(left, right);
      this.tmp2.subVectors(head, hips);
      this.chest.crossVectors(this.tmp, this.tmp2).setY(0).normalize();
    } else {
      this.chest.set(1, 0, 0).applyQuaternion(root.quaternion).setY(0).normalize();
    }
    return true;
  }

  private placeCamera(shot: TrickPhotoShot): void {
    let best = -Infinity;
    const bestPos = new THREE.Vector3();
    const yaw0 = Math.atan2(this.chest.x, this.chest.z);
    let bestInfo = '';
    // Around the chest side first, the back only as a last resort
    for (let step = 0; step < 24; step++) {
      const off = (step % 2 ? 1 : -1) * Math.ceil(step / 2) * (Math.PI / 12);
      const mood = Math.random() * 0.5; // no two covers from exactly the same corner
      for (const lift of [-0.5, -0.38, -0.26, -0.12, 0.05, 0.25, 0.5]) {
        const yaw = yaw0 + off;
        this.dir.set(Math.sin(yaw) * Math.cos(lift), Math.sin(lift), Math.cos(yaw) * Math.cos(lift));
        this.fit(shot, this.dir);
        const pos = this.camera.position;
        let score = 3 + mood;
        score += Math.cos(off) * 1.25; // chest and face
        score += this.dir.dot(shot.travel) * 0.35; // rather coming than leaving
        score -= Math.abs(lift + 0.4) * 1.6; // low angle
        this.tmp.subVectors(shot.landmark, pos).setY(0).normalize();
        const land = -(this.tmp.x * this.dir.x + this.tmp.z * this.dir.z);
        score += Math.max(0, (land - 0.8) / 0.2) * 1.1;
        score += MAX_DEPTH_SCORE;
        // The two costly questions only for angles that could still win
        if (score <= best) continue;
        const view = this.sight(pos);
        if (view < 0) continue;
        score -= (1 - view) * 3;
        if (score <= best) continue;
        score -= MAX_DEPTH_SCORE - this.depthBehind();
        if (score > best) {
          best = score;
          bestPos.copy(this.dir);
          bestInfo = `yaw ${((off * 180) / Math.PI).toFixed(0)} lift ${lift} view ${view.toFixed(2)} score ${score.toFixed(2)}`;
        }
      }
    }
    if (best === -Infinity) {
      // Boxed in on all sides: steep from above always works
      bestPos.copy(this.chest).multiplyScalar(0.7).setY(0.8).normalize();
      bestInfo = 'fallback';
    }
    this.lastAngle = bestInfo;
    this.fit(shot, bestPos);
  }

  /** Puts the camera along `dir` so that the body fills the wanted part of the page. */
  private fit(shot: TrickPhotoShot, dir: THREE.Vector3): void {
    const cam = this.camera;
    const { frame } = shot;
    cam.fov = FOV;
    cam.aspect = this.width / this.height;
    let d = 3.2;
    let x0 = 0;
    let x1 = 0;
    let y0 = 0;
    let y1 = 0;
    for (let i = 0; i < 3; i++) {
      cam.position.copy(this.body).addScaledVector(dir, d);
      cam.up.set(0, 1, 0);
      cam.lookAt(this.body);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();
      x0 = y0 = Infinity;
      x1 = y1 = -Infinity;
      for (const p of this.pts) {
        this.tmp.copy(p).project(cam);
        x0 = Math.min(x0, this.tmp.x);
        x1 = Math.max(x1, this.tmp.x);
        y0 = Math.min(y0, this.tmp.y);
        y1 = Math.max(y1, this.tmp.y);
      }
      if (i < 2) d = THREE.MathUtils.clamp(d * Math.max((y1 - y0) / 2 / frame.height, (x1 - x0) / 2 / frame.width), 1.7, 5.2);
    }
    // Lens shift instead of turning the camera: keeps the chosen angle and the verticals
    const e = cam.projectionMatrix.elements;
    e[8] = (x0 + x1) / 2 - (frame.x * 2 - 1);
    e[9] = y1 - (1 - frame.top * 2);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  }

  /** Reward for a far background: sky, sea and lighthouse instead of a wall right behind the skater. */
  private depthBehind(): number {
    let sum = 0;
    for (const [x, y] of BACKDROP) {
      const dir = this.tmp2.set(x, y, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
      let s = 4;
      for (; s < 40; s *= 1.12) {
        this.tmp.copy(this.camera.position).addScaledVector(dir, s);
        if (this.voxels.solid(this.tmp.x, this.tmp.y, this.tmp.z)) break;
        if (this.tmp.y < this.deps.groundAt(this.tmp.x, this.tmp.z)) break;
      }
      sum += Math.min(1, (s - 4) / 26);
    }
    return (sum / BACKDROP.length) * MAX_DEPTH_SCORE;
  }

  /** Share of the body the lens can see, or -1 when the camera would stand in something. */
  private sight(pos: THREE.Vector3): number {
    const { groundAt } = this.deps;
    if (pos.y < groundAt(pos.x, pos.z) + 0.28) return -1;
    for (const [x, y, z] of CLEARANCE) if (this.voxels.solid(pos.x + x, pos.y + y, pos.z + z)) return -1;
    // Nobody else in front of the lens
    for (const q of this.passers) {
      this.tmp.subVectors(this.body, pos);
      this.tmp2.subVectors(q, pos).setY(0);
      const reach = Math.hypot(this.tmp.x, this.tmp.z);
      const along = (this.tmp2.x * this.tmp.x + this.tmp2.z * this.tmp.z) / Math.max(0.01, reach);
      const aside = Math.sqrt(Math.max(0, this.tmp2.lengthSq() - along * along));
      if (along > -0.6 && along < reach + 0.3 && aside < 0.55 + Math.max(0, along) * 0.25) return -1;
    }
    let seen = 0;
    let n = 0;
    for (let i = 0; i < this.pts.length; i += 2) {
      const p = this.pts[i];
      n++;
      const dist = pos.distanceTo(p);
      let clear = true;
      for (let s = 0.25; s < dist - 0.38; s += 0.13) {
        this.tmp.lerpVectors(pos, p, s / dist);
        if (this.voxels.solid(this.tmp.x, this.tmp.y, this.tmp.z) || this.tmp.y < groundAt(this.tmp.x, this.tmp.z) - 0.02) {
          clear = false;
          break;
        }
      }
      if (clear) seen++;
    }
    const share = seen / Math.max(1, n);
    return share < 0.75 ? -1 : share;
  }
}

const MAX_DEPTH_SCORE = 1.8;
/** Page points (NDC) around the skater whose view distance counts. */
const BACKDROP: ReadonlyArray<readonly [number, number]> = [[-0.7, 0.75], [0.7, 0.75], [-0.7, 0.2], [0.7, 0.2]];
const CLEARANCE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [0.28, 0, 0],
  [-0.28, 0, 0],
  [0, 0, 0.28],
  [0, 0, -0.28],
  [0, 0.25, 0],
  [0, -0.22, 0],
];
