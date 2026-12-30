import * as THREE from 'three';
import { IS_PHONE } from '../utils/device';
import { loadLodFile, pixelScale, withIndex, type LodFile } from './lodFiles';
import { CHUNK_TRIANGLES, splitIndex } from './lodFormat';
import { registerDetailLevels } from './prewarm';
import { SHADOW_ONLY_LAYER } from './SunShadows';

/** A coarser level may deviate from the full one by this many pixels. */
const PIXEL_ERROR = IS_PHONE ? 3 : 1;

export const CHUNK_NAME = 'DetailChunk';

interface Chunk {
  mesh: THREE.Mesh;
  /** World space. */
  centre: THREE.Vector3;
  radius: number;
  geometries: THREE.BufferGeometry[];
  errors: number[];
  level: number;
}

/**
 * Splits the big meshes of a park into chunks, so that what is behind the camera is skipped, and draws distant
 * chunks with fewer triangles. The full mesh stays in the scene for the shadow map only.
 */
export class ParkDetail {
  private chunks: Chunk[] = [];

  public load(parkId: string): Promise<LodFile | null> {
    return loadLodFile(parkId);
  }

  public attach(root: THREE.Object3D, file: LodFile | null): void {
    this.clear();
    root.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
      if (Array.isArray(mesh.material) || !(mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
      if (!mesh.geometry.index || mesh.layers.mask !== 1) return;
      if (mesh.geometry.index.count / 3 > CHUNK_TRIANGLES || file?.find(mesh.geometry)) meshes.push(mesh);
    });
    for (const mesh of meshes) this.split(mesh, file);
  }

  public clear(): void {
    for (const c of this.chunks) for (const g of c.geometries) g.dispose();
    this.chunks = [];
  }

  public update(camera: THREE.PerspectiveCamera, bufferHeight: number): void {
    const scale = pixelScale(camera, bufferHeight) / PIXEL_ERROR;
    for (const c of this.chunks) {
      if (c.geometries.length < 2) continue;
      const distance = Math.max(0.5, c.centre.distanceTo(camera.position) - c.radius);
      let level = 0;
      while (level + 1 < c.geometries.length) {
        // A level is kept a little longer than it was needed for, so it never flickers between two
        const slack = level + 1 <= c.level ? 1.25 : 1;
        if ((c.errors[level + 1] * scale) / distance > slack) break;
        level++;
      }
      if (level === c.level) continue;
      c.level = level;
      c.mesh.geometry = c.geometries[level];
    }
  }

  private split(mesh: THREE.Mesh, file: LodFile | null): void {
    const source = mesh.geometry;
    const position = source.attributes.position;
    const positions = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      positions[i * 3] = position.getX(i);
      positions[i * 3 + 1] = position.getY(i);
      positions[i * 3 + 2] = position.getZ(i);
    }
    const parts = splitIndex(positions, source.index!.array);
    let entry = file?.find(source);
    if (entry && (entry.counts.length !== parts.length || entry.counts.some((n, i) => n !== parts[i].length))) {
      entry = undefined;
    }
    const worldScale = mesh.matrixWorld.getMaxScaleOnAxis();
    parts.forEach((index, n) => {
      const box = new THREE.Box3();
      const p = new THREE.Vector3();
      for (const v of index) box.expandByPoint(p.fromArray(positions, v * 3));
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const geometries = [withIndex(source, index, sphere)];
      const errors = [0];
      entry?.levels.forEach((level, l) => {
        // A level that saves next to nothing is not worth a switch
        if (level.chunks[n][2] > geometries[geometries.length - 1].index!.count * 0.8) return;
        geometries.push(withIndex(source, file!.decode(entry!, l, n), sphere));
        errors.push(level.error);
      });
      const chunk = new THREE.Mesh(geometries[0], mesh.material);
      chunk.name = CHUNK_NAME;
      chunk.matrixAutoUpdate = false;
      chunk.receiveShadow = mesh.receiveShadow;
      chunk.renderOrder = mesh.renderOrder;
      mesh.add(chunk);
      if (geometries.length > 1) registerDetailLevels(chunk, geometries);
      this.chunks.push({
        mesh: chunk,
        centre: sphere.center.clone().applyMatrix4(mesh.matrixWorld),
        radius: sphere.radius * worldScale,
        geometries,
        errors,
        level: 0,
      });
    });
    mesh.layers.set(SHADOW_ONLY_LAYER);
  }
}
