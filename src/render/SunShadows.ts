import * as THREE from 'three';
import './shaderPatches';

/** Meshes on this layer are drawn into the shadow map only. */
export const SHADOW_ONLY_LAYER = 30;

const CHECK_EVERY = 6;
const LIST_EVERY = 24;
const NO_CHILDREN: THREE.Object3D[] = [];

interface Caster {
  mesh: THREE.Mesh;
  /** Has moved since the park was loaded: drawn every frame instead of into the kept map. */
  moving: boolean;
  matrix: Float32Array;
  shown: boolean;
  version: number;
  seen: number;
}

type DrawShadows = THREE.WebGLRenderer['shadowMap']['render'];

/** The three.js parts used here that the typings leave out. */
interface RendererInternals {
  initRenderTarget(target: THREE.WebGLRenderTarget): void;
  properties: { get(object: object): { __webglFramebuffer?: WebGLFramebuffer } };
  state: {
    bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | null): boolean;
    scissor(rect: THREE.Vector4): void;
    setScissorTest(on: boolean): void;
  };
}

/**
 * Sun shadow with a kept map. Everything that stands still is drawn once into one depth map. Each frame only
 * the texels touched by moving things near the skater are restored from it and get those things drawn on top.
 * The scenery is no longer drawn twice per frame, and the picture is the same as with a full redraw.
 *
 * Objects sort themselves: whatever has never moved is scenery, the rest is moving. No registration needed.
 */
export class SunShadows {
  /** Moving things further away than this cast no shadow. */
  public reach = 55;
  public readonly focus = new THREE.Vector3();
  /** Console counters. */
  public readonly stats = { keptDraws: 0, moving: 0, still: 0 };

  private size = 0;
  private kept: THREE.WebGLRenderTarget | null = null;
  private live: THREE.WebGLRenderTarget | null = null;
  private readonly casters = new Map<THREE.Mesh, Caster>();
  private dirty = true;
  private frame = 0;
  private listStamp = 0;
  private readonly keptMatrix = new THREE.Matrix4();
  private readonly lastRect = new THREE.Vector4();
  private readonly rect = new THREE.Vector4();
  private readonly union = new THREE.Vector4();
  private readonly sphere = new THREE.Sphere();
  private readonly point = new THREE.Vector4();
  private readonly layers = new THREE.Camera();
  private readonly drawList: THREE.Mesh[] = [];
  private readonly savedChildren: THREE.Object3D[][] = [];
  private readonly drawRoot = Object.assign(new THREE.Object3D(), { children: this.drawList as THREE.Object3D[] });

  private readonly clearMap: THREE.WebGLRenderer['clear'];
  private warmNext = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly light: THREE.DirectionalLight
  ) {
    this.clearMap = renderer.clear.bind(renderer);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.BasicShadowMap; // hardware filtered, see shaderPatches.ts
    const drawShadows = renderer.shadowMap.render.bind(renderer.shadowMap);
    renderer.shadowMap.render = (lights, scene, camera) => {
      if (this.warmNext) {
        this.warmNext = false;
        this.drawAll(drawShadows, scene as THREE.Scene);
        return;
      }
      if (!renderer.shadowMap.autoUpdate && !renderer.shadowMap.needsUpdate) return; // a photo reuses the map
      if (lights.includes(this.light)) this.update(drawShadows, scene as THREE.Scene, camera);
    };
  }

  public setSize(size: number): void {
    if (size === this.size) return;
    this.release();
    this.size = size;
    this.light.shadow.mapSize.set(size, size);
    this.kept = this.createMap(size, false);
    this.live = this.createMap(size, true);
    // Something may be drawn before the first update (shader warm-up): the sampler needs a depth texture by then
    (this.renderer as unknown as RendererInternals).initRenderTarget(this.live);
    const texture = this.live.depthTexture!;
    // three binds `map.texture` as the shadow sampler; here that is the depth texture itself
    this.light.shadow.map = { texture, dispose() {} } as unknown as THREE.WebGLRenderTarget;
    this.dirty = true;
  }

  /** Call after a park change or whenever scenery was altered in a way that leaves its matrix alone. */
  public invalidate(forget = false): void {
    this.dirty = true;
    this.frame = 0;
    if (forget) this.casters.clear();
  }

  /** The next picture draws every caster once, so that no depth shader is built when a new kind first casts a shadow. */
  public warmUp(): void {
    this.warmNext = this.live !== null;
  }

  private drawAll(draw: DrawShadows, scene: THREE.Scene): void {
    if (!this.live) return;
    this.drawList.length = 0;
    scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh && o.castShadow) this.drawList.push(o as THREE.Mesh);
    });
    // All casters share one depth material, and three only looks at its `side` and `map` again when something else about
    // the object differs. So each kind also follows a rigged and an unrigged one here.
    const isRigged = (mesh: THREE.Mesh): boolean => Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh);
    const kinds = new Map<string, THREE.Mesh>();
    for (const mesh of this.drawList) {
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      if (!material) continue;
      const kind = [
        isRigged(mesh),
        Boolean((mesh as THREE.InstancedMesh).isInstancedMesh),
        material.side,
        material.alphaTest > 0,
        Boolean(material.map),
        Boolean(mesh.customDepthMaterial),
      ];
      kinds.set(kind.join(), mesh);
    }
    for (const mesh of kinds.values()) {
      const other = this.drawList.find((m) => isRigged(m) !== isRigged(mesh));
      if (other) this.drawList.push(other, mesh);
    }
    this.layers.layers.enableAll();
    this.light.shadow.updateMatrices(this.light);
    this.drawInto(draw, this.live, () => this.clearMap(false, true, false));
    this.dirty = true;
  }

  public dispose(): void {
    this.release();
    this.casters.clear();
  }

  private release(): void {
    for (const map of [this.kept, this.live]) {
      map?.depthTexture?.dispose();
      map?.dispose();
    }
    this.kept = this.live = null;
    this.light.shadow.map = null;
    this.size = 0;
  }

  private createMap(size: number, sampled: boolean): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    if (sampled) {
      depthTexture.compareFunction = THREE.LessEqualCompare;
      depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
    }
    return new THREE.WebGLRenderTarget(size, size, {
      format: THREE.RedFormat, // never read; the smallest colour buffer there is
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture,
    });
  }

  private update(draw: DrawShadows, scene: THREE.Scene, camera: THREE.Camera): void {
    const { light, size } = this;
    if (!this.kept || !this.live) return;
    const shadow = light.shadow;
    if (this.frame % LIST_EVERY === 0) this.listCasters(scene);
    if (this.frame % CHECK_EVERY === 0) this.sortCasters();
    this.frame++;

    this.layers.layers.mask = camera.layers.mask | (1 << SHADOW_ONLY_LAYER);
    shadow.updateMatrices(light);
    if (!this.keptMatrix.equals(shadow.matrix)) {
      this.keptMatrix.copy(shadow.matrix);
      this.dirty = true;
    }

    const full = this.dirty;
    if (this.dirty) {
      this.dirty = false;
      this.stats.keptDraws++;
      this.drawList.length = 0;
      for (const c of this.casters.values()) if (!c.moving && c.shown) this.drawList.push(c.mesh);
      this.stats.still = this.drawList.length;
      this.drawInto(draw, this.kept, () => this.clearMap(false, true, false));
    }

    this.drawList.length = 0;
    this.rect.set(size, size, 0, 0); // min x, min y, max x, max y
    for (const c of this.casters.values()) {
      if (c.moving && isShown(c.mesh)) this.addMoving(c.mesh);
    }
    this.stats.moving = this.drawList.length;
    if (!full && this.drawList.length === 0 && this.lastRect.z === 0) return;

    const u = this.union;
    if (full) u.set(0, 0, size, size);
    else {
      u.set(
        Math.min(this.rect.x, this.lastRect.x),
        Math.min(this.rect.y, this.lastRect.y),
        Math.max(this.rect.z, this.lastRect.z),
        Math.max(this.rect.w, this.lastRect.w)
      );
    }
    this.lastRect.copy(this.rect);
    if (this.drawList.length === 0) this.lastRect.set(size, size, 0, 0);
    if (u.z <= u.x || u.w <= u.y) return;
    this.drawInto(draw, this.live, () => this.restore(u));
  }

  /** Copies the kept depth into `rect` of the live map and limits drawing to it. */
  private restore(rect: THREE.Vector4): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl.isContextLost()) return;
    const { state, properties } = this.renderer as unknown as RendererInternals;
    const [x0, y0, x1, y1] = [rect.x, rect.y, rect.z, rect.w];
    const keptBuffer = properties.get(this.kept!).__webglFramebuffer;
    const liveBuffer = properties.get(this.live!).__webglFramebuffer;
    if (!keptBuffer || !liveBuffer) {
      this.clearMap(false, true, false);
      return;
    }
    state.setScissorTest(true);
    state.scissor(this.point.set(x0, y0, x1 - x0, y1 - y0));
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, keptBuffer);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, liveBuffer);
  }

  private drawInto(
    draw: DrawShadows,
    target: THREE.WebGLRenderTarget,
    prepare: () => void
  ): void {
    const { renderer, light, drawList, savedChildren } = this;
    const { shadowMap } = renderer;
    const shadow = light.shadow;
    const sampled = shadow.map;
    const clear = renderer.clear;
    (renderer as unknown as RendererInternals).initRenderTarget(target);
    // three walks the children of what it draws; only the meshes on the list are wanted
    for (let i = 0; i < drawList.length; i++) {
      savedChildren[i] = drawList[i].children;
      drawList[i].children = NO_CHILDREN;
    }
    try {
      shadow.map = target;
      renderer.clear = prepare;
      shadowMap.needsUpdate = true;
      draw([light], this.drawRoot as unknown as THREE.Scene, this.layers);
    } finally {
      shadow.map = sampled;
      renderer.clear = clear;
      // Backwards: a mesh can be on the list twice, and only its first entry has the real children
      for (let i = drawList.length - 1; i >= 0; i--) drawList[i].children = savedChildren[i];
      savedChildren.length = 0;
    }
  }

  private addMoving(mesh: THREE.Mesh): void {
    const { sphere, size, rect, point } = this;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      // Its parts can be anywhere: everything within reach of the skater
      sphere.center.copy(this.focus);
      sphere.radius = this.reach * 0.5;
    } else {
      const geometry = mesh.geometry;
      if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
      sphere.copy(geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
      if (sphere.center.distanceTo(this.focus) - sphere.radius > this.reach) return;
      // A pose reaches further than the rest position
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) sphere.radius = Math.max(1.4, sphere.radius * 1.7);
    }
    const shadow = this.light.shadow;
    point.set(sphere.center.x, sphere.center.y, sphere.center.z, 1).applyMatrix4(shadow.matrix);
    const cam = shadow.camera;
    const r = (sphere.radius / (cam.right - cam.left)) * size + 4;
    rect.x = Math.min(rect.x, Math.max(0, Math.floor(point.x * size - r)));
    rect.y = Math.min(rect.y, Math.max(0, Math.floor(point.y * size - r)));
    rect.z = Math.max(rect.z, Math.min(size, Math.ceil(point.x * size + r)));
    rect.w = Math.max(rect.w, Math.min(size, Math.ceil(point.y * size + r)));
    this.drawList.push(mesh);
  }

  private listCasters(scene: THREE.Scene): void {
    const stamp = ++this.listStamp;
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !mesh.castShadow) return;
      const known = this.casters.get(mesh);
      if (known) {
        known.seen = stamp;
        return;
      }
      const moving = Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh) || isWorn(mesh);
      const shown = isShown(mesh);
      if (!moving && shown) this.dirty = true;
      this.casters.set(mesh, {
        mesh,
        moving,
        matrix: new Float32Array(mesh.matrixWorld.elements),
        shown,
        version: contentVersion(mesh),
        seen: stamp,
      });
    });
    for (const [mesh, c] of this.casters) {
      if (c.seen === stamp) continue;
      if (!c.moving && c.shown) this.dirty = true;
      this.casters.delete(mesh);
    }
  }

  /** Scenery that has moved, vanished or appeared since the last look becomes "moving". */
  private sortCasters(): void {
    for (const c of this.casters.values()) {
      if (c.moving) continue;
      const e = c.mesh.matrixWorld.elements;
      const shown = isShown(c.mesh);
      let moved = c.version !== contentVersion(c.mesh);
      for (let i = 0; i < 16 && !moved; i++) moved = Math.abs(e[i] - c.matrix[i]) > 1e-4;
      if (!moved && shown === c.shown) continue;
      if (c.shown) this.dirty = true;
      c.moving = true;
    }
  }
}

/** Hangs on a bone: hats, hair, bags. Walking people bring theirs into the shadow one by one. */
function isWorn(mesh: THREE.Object3D): boolean {
  for (let o = mesh.parent; o; o = o.parent) if ((o as THREE.Bone).isBone) return true;
  return false;
}

function contentVersion(mesh: THREE.Mesh): number {
  const instances = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
  return instances ? instances.instanceMatrix.version * 1000 + instances.count : 0;
}

function isShown(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}
