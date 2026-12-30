import * as THREE from 'three';
import { IS_PHONE } from '../utils/device';
import { loadLodFile, pixelScale, withIndex, type LodFile } from './lodFiles';
import { registerDetailLevels } from './prewarm';
import { SHADOW_ONLY_LAYER } from './SunShadows';

const SCAN_EVERY = 45;
const PIXEL_ERROR = 0.7;
/** Eyelashes, brows, eyeballs and shoe trims have fewer triangles than this. */
const TINY_PART = 400;
/** Cap badges, straps */
const TINY_PROP = 60;
const NOTHING = (): void => {};

interface Part {
  mesh: THREE.Mesh;
  mask: number;
  applied: number;
  base: THREE.BufferGeometry;
  levels: THREE.BufferGeometry[] | null;
  tiny: boolean;
}

interface Person {
  root: THREE.Object3D;
  hip: THREE.Bone;
  skeletons: THREE.Skeleton[];
  parts: Part[];
  casts: boolean;
  /** Hip in the space of `root`. */
  offset: THREE.Vector3;
  isPlayer: boolean;
  still: boolean;
}

/**
 * Makes rigged people cheap without their owners knowing: parts of one body share one skeleton, distant people are
 * drawn with fewer triangles, and nobody outside the picture is drawn, posed or uploaded.
 */
export class CrowdDetail {
  private people: Person[] = [];
  private readonly known = new WeakSet<THREE.SkinnedMesh>();
  private readonly levels = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry[] | null>();
  private file: LodFile | null = null;
  private frame = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly isPlayer: (mesh: THREE.Object3D) => boolean,
    private readonly isExcluded: (mesh: THREE.Object3D) => boolean
  ) {
    void loadLodFile('people').then((file) => {
      this.file = file;
      for (const person of this.people) for (const part of person.parts) part.levels = this.levelsOf(part);
    });
  }

  /** New people are found within a second; call this to find them at once (park loaded). */
  public rescan(): void {
    this.frame = 0;
  }

  public update(camera: THREE.PerspectiveCamera, bufferHeight: number, focus: THREE.Vector3, shadowReach: number, isPhoto = false): void {
    if (this.frame % SCAN_EVERY === 0) this.scan();
    this.frame++;
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse.copy(camera.matrixWorld).invert());
    this.frustum.setFromProjectionMatrix(this.matrix);
    const scale = pixelScale(camera, bufferHeight);
    this.people.forEach((p, n) => this.updatePerson(p, n, camera, scale, focus, shadowReach, isPhoto));
  }

  private updatePerson(
    p: Person,
    n: number,
    camera: THREE.PerspectiveCamera,
    scale: number,
    focus: THREE.Vector3,
    shadowReach: number,
    isPhoto: boolean
  ): void {
    const { sphere } = this;
    if (p.isPlayer) {
      // Always in the picture and always close
      if (IS_PHONE) this.setLevel(p, isPhoto ? 0 : 1);
      return;
    }
    if (!isInScene(p.root, this.scene)) {
      this.freeze(p, false);
      return;
    }
    p.root.updateWorldMatrix(true, false);
    if (!p.still && (this.frame + n) % 8 === 0) {
      p.offset.setFromMatrixPosition(p.hip.matrixWorld).applyMatrix4(this.matrix.copy(p.root.matrixWorld).invert());
    }
    sphere.center.copy(p.offset).applyMatrix4(p.root.matrixWorld);
    sphere.radius = 1.75;
    const distance = Math.max(0.5, camera.position.distanceTo(sphere.center));
    const inView = this.frustum.intersectsSphere(sphere);
    const inShadow = p.casts && focus.distanceTo(sphere.center) < shadowReach;
    const pixels = (1.75 * scale) / distance;

    // Far away every second pose is enough; out of sight none is needed
    const rest = !inView && !inShadow;
    const skip = rest || (pixels < 90 && (this.frame + n) % 2 === 0);
    this.freeze(p, skip);

    const metres = (PIXEL_ERROR * distance) / scale;
    this.setLevel(p, metres > 0.006 ? 2 : metres > 0.0012 ? 1 : 0);
    for (const part of p.parts) {
      const mask = inView && !(part.tiny && pixels < 85) ? part.mask : 1 << SHADOW_ONLY_LAYER;
      if (mask === part.applied) continue;
      part.applied = mask;
      part.mesh.layers.mask = mask;
    }
  }

  private freeze(p: Person, on: boolean): void {
    if (on === p.still) return;
    p.still = on;
    if (on) {
      p.root.updateMatrixWorld = NOTHING;
      for (const s of p.skeletons) s.update = NOTHING;
    } else {
      delete (p.root as Partial<THREE.Object3D>).updateMatrixWorld;
      for (const s of p.skeletons) delete (s as Partial<THREE.Skeleton>).update;
    }
  }

  /** Taken out of the scene by its owner: give it back as it was, it is found again when it returns. */
  private release(p: Person): void {
    this.freeze(p, false);
    this.setLevel(p, 0);
    for (const part of p.parts) {
      part.mesh.layers.mask = part.mask;
      this.known.delete(part.mesh as THREE.SkinnedMesh);
    }
  }

  private setLevel(p: Person, level: number): void {
    for (const part of p.parts) {
      if (!part.levels) continue;
      const wanted = level === 0 ? part.base : part.levels[Math.min(level, part.levels.length) - 1];
      if (part.mesh.geometry !== wanted) part.mesh.geometry = wanted;
    }
  }

  private scan(): void {
    const found = new Map<THREE.Object3D, THREE.SkinnedMesh[]>();
    if (IS_PHONE) drawSinglePass(this.scene);
    this.scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh || this.known.has(mesh) || this.isExcluded(mesh)) return;
      const hip = mesh.skeleton?.bones[0];
      if (!hip) return;
      const list = found.get(hip);
      if (list) list.push(mesh);
      else found.set(hip, [mesh]);
    });
    this.people = this.people.filter((p) => {
      if (isInScene(p.root, this.scene)) return true;
      this.release(p);
      return false;
    });
    for (const p of this.people) this.collectExtras(p);
    for (const [hip, meshes] of found) this.addPerson(hip as THREE.Bone, meshes);
  }

  private addPerson(hip: THREE.Bone, meshes: THREE.SkinnedMesh[]): void {
    const isPlayer = this.isPlayer(meshes[0]);
    const skeletons = shareSkeletons(meshes);
    for (const mesh of meshes) this.known.add(mesh);
    // The model itself: lowest object that holds all bones and all body parts
    let root: THREE.Object3D | null = hip.parent;
    while (root && !meshes.every((m) => isInScene(m, root!))) root = root.parent;
    if (!root || root === this.scene) return;
    root.updateWorldMatrix(true, true);
    const offset = new THREE.Vector3()
      .setFromMatrixPosition(hip.matrixWorld)
      .applyMatrix4(new THREE.Matrix4().copy(root.matrixWorld).invert());
    const person: Person = { root, hip, skeletons, parts: [], casts: false, offset, isPlayer, still: false };
    this.collectExtras(person);
    this.people.push(person);
  }

  /** Body parts and whatever hangs on the bones: hair, hats, boards. */
  private collectExtras(p: Person): void {
    const have = new Set(p.parts.map((part) => part.mesh));
    p.casts = false;
    p.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Sprite).isSprite) return;
      if (mesh.castShadow) p.casts = true;
      if (have.has(mesh)) return;
      const skinned = Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh);
      const part: Part = {
        mesh,
        mask: mesh.layers.mask,
        applied: mesh.layers.mask,
        base: mesh.geometry,
        levels: null,
        tiny: (mesh.geometry?.index?.count ?? mesh.geometry?.attributes.position?.count ?? Infinity) / 3 < (skinned ? TINY_PART : TINY_PROP),
      };
      if (part.tiny) mesh.castShadow = false; // lies within the shadow of the body
      part.levels = skinned ? this.levelsOf(part) : null;
      p.parts.push(part);
    });
  }

  private levelsOf({ base, mesh }: Part): THREE.BufferGeometry[] | null {
    const levels = this.file && this.findLevels(base);
    if (levels) registerDetailLevels(mesh, [base, ...levels]);
    return levels;
  }

  private findLevels(base: THREE.BufferGeometry): THREE.BufferGeometry[] | null {
    const known = this.levels.get(base);
    if (known !== undefined) return known;
    const entry = this.file!.find(base);
    let levels: THREE.BufferGeometry[] | null = null;
    if (entry) {
      if (!base.boundingSphere) base.computeBoundingSphere();
      levels = entry.levels.map((_, l) => withIndex(base, this.file!.decode(entry, l, 0), base.boundingSphere));
      base.addEventListener('dispose', () => levels!.forEach((g) => g.dispose()));
    }
    this.levels.set(base, levels);
    return levels;
  }
}

/**
 * three draws transparent double-sided things twice, back faces first, and looks their programs up anew each time.
 * Here they are glows, rings, glass and lashes, where one pass looks the same.
 */
export function drawSinglePass(scene: THREE.Object3D): void {
  scene.traverse((o) => {
    const { material } = o as THREE.Mesh;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
    }
  });
}

/** GLTFLoader and SkeletonUtils give every part of a body its own copy of the same skeleton: compute it once. */
function shareSkeletons(meshes: THREE.SkinnedMesh[]): THREE.Skeleton[] {
  const kept: THREE.Skeleton[] = [];
  for (const mesh of meshes) {
    const own = mesh.skeleton;
    if (kept.includes(own)) continue;
    const same = kept.find(
      (s) =>
        s.bones.length === own.bones.length &&
        s.bones.every((b, i) => b === own.bones[i]) &&
        s.boneInverses.every((m, i) => m.equals(own.boneInverses[i]))
    );
    if (same) {
      own.dispose();
      mesh.skeleton = same;
    } else kept.push(own);
  }
  return kept;
}

function isInScene(object: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (o === ancestor) return true;
  return false;
}
