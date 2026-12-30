import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { resolveAssetUrl } from '../utils/assetUrl';
import { lodKey, type LodEntry, type LodHeader } from './lodFormat';

/** Simplified index buffers of one file in public/models/lods. */
export interface LodFile {
  find(geometry: THREE.BufferGeometry): LodEntry | undefined;
  decode(entry: LodEntry, level: number, chunk: number): Uint32Array;
}

const files = new Map<string, Promise<LodFile | null>>();
const AVAILABLE = ['nazare_farol', 'pacifica_bowl', 'dogtown_pool', 'airport_skatepark', 'people'];

/** Resolves to null if there is nothing to load; the game then simply draws full detail. */
export function loadLodFile(name: string): Promise<LodFile | null> {
  if (!AVAILABLE.includes(name)) return Promise.resolve(null);
  let file = files.get(name);
  if (!file) {
    file = read(name).catch((err) => {
      console.warn(`No detail levels for ${name}`, err);
      files.delete(name);
      return null;
    });
    files.set(name, file);
  }
  return file;
}

async function read(name: string): Promise<LodFile> {
  const [response] = await Promise.all([
    fetch(resolveAssetUrl(`models/lods/${name}.bin?v=1`)),
    MeshoptDecoder.ready,
  ]);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.arrayBuffer();
  const headerLength = new DataView(data).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, headerLength))) as LodHeader;
  const base = 4 + headerLength;
  const byKey = new Map(header.entries.map((e) => [e.key, e]));
  return {
    find: (geometry) =>
      geometry.index ? byKey.get(lodKey(geometry.attributes.position.count, geometry.index.count)) : undefined,
    decode(entry, level, chunk) {
      const [offset, bytes, count, backBytes, unique] = entry.levels[level].chunks[chunk];
      const index = new Uint32Array(count);
      const back = new Uint32Array(unique);
      MeshoptDecoder.decodeIndexBuffer(new Uint8Array(index.buffer), count, 4, new Uint8Array(data, base + offset, bytes));
      MeshoptDecoder.decodeIndexSequence(new Uint8Array(back.buffer), unique, 4, new Uint8Array(data, base + offset + bytes, backBytes));
      for (let i = 0; i < count; i++) index[i] = back[index[i]];
      return index;
    },
  };
}

/** A geometry with the same vertices and another triangle list. */
export function withIndex(source: THREE.BufferGeometry, index: Uint32Array, sphere: THREE.Sphere | null): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const name of Object.keys(source.attributes)) geometry.setAttribute(name, source.attributes[name]);
  const small = source.attributes.position.count <= 65535;
  geometry.setIndex(new THREE.BufferAttribute(small ? new Uint16Array(index) : index, 1));
  geometry.boundingSphere = sphere;
  return geometry;
}

/** Pixels per metre at one metre distance. */
export function pixelScale(camera: THREE.PerspectiveCamera, bufferHeight: number): number {
  return bufferHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
}
