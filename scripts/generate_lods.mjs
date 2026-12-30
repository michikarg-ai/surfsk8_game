/**
 * Writes public/models/lods/<name>.bin: simplified index buffers for the big meshes of a GLB (see src/render/lodFormat.ts).
 * Run it again after a GLB has changed; the game ignores entries that no longer fit and draws full detail instead.
 *
 *   node scripts/generate_lods.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder } from 'meshoptimizer/meshopt_encoder.module.js';
import { lodKey, splitIndex } from '../src/render/lodFormat.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = path.join(ROOT, 'public/models');

/** Static scenery is split into chunks, people are kept whole. Errors in metres, shares of the triangles kept at least. */
const STATIC = { chunked: true, min: 5000, levels: [{ error: 0.03, share: 0.3 }, { error: 0.12, share: 0.08 }] };
/** The headland is seen from afar and is all noise: larger steps, see also the pixel test in ParkDetail.ts. */
const ROCKY = [{ error: 0.08, share: 0.2 }, { error: 0.3, share: 0.05 }];
const PEOPLE = { chunked: false, min: 200, levels: [{ error: 0.0012, share: 0.3 }, { error: 0.006, share: 0.09 }] };
const JOBS = [
  { out: 'nazare_farol', glbs: ['nazare_farol_game.glb'], ...STATIC, levels: ROCKY, skip: /Ocean|Plant/ },
  { out: 'pacifica_bowl', glbs: ['pacifica_bowl_game.glb'], ...STATIC, skip: /Ocean|Frond|Thatch/ },
  { out: 'dogtown_pool', glbs: ['dogtown_pool_game.glb'], ...STATIC, skip: /Frond|Thatch|Foliage/ },
  { out: 'airport_skatepark', glbs: ['airport_skatepark_game.glb'], ...STATIC, scan: true },
  { out: 'people', glbs: ['skater.glb', 'skater_female.glb'], ...PEOPLE },
];

const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NORM = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(file) {
  const data = fs.readFileSync(file);
  const jsonLength = data.readUInt32LE(12);
  const json = JSON.parse(data.subarray(20, 20 + jsonLength).toString());
  const bin = data.subarray(20 + jsonLength + 8);
  const read = (i) => {
    const a = json.accessors[i];
    const view = json.bufferViews[a.bufferView];
    const Type = ARRAYS[a.componentType];
    const n = SIZE[a.type];
    const stride = view.byteStride ?? n * Type.BYTES_PER_ELEMENT;
    const base = bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out = a.type === 'SCALAR' ? new Uint32Array(a.count) : new Float32Array(a.count * n);
    const dv = new DataView(bin.buffer);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    for (let v = 0; v < a.count; v++) {
      for (let k = 0; k < n; k++) {
        const x = dv[get](base + v * stride + k * Type.BYTES_PER_ELEMENT, true);
        out[v * n + k] = a.normalized ? Math.max(x / NORM[a.componentType], -1) : x;
      }
    }
    return out;
  };
  return { json, read };
}

function weldMap(positions) {
  const first = new Map();
  return Uint32Array.from({ length: positions.length / 3 }, (_, v) => {
    const id = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`;
    if (!first.has(id)) first.set(id, v);
    return first.get(id);
  });
}

/** Version 0.18 of the simplifier gives worse results once its heap has been used, so every call gets a new one. */
let instances = 0;
async function freshSimplifier() {
  const url = import.meta.resolve('meshoptimizer/meshopt_simplifier.module.js');
  const { MeshoptSimplifier } = await import(`${url}?${instances++}`);
  await MeshoptSimplifier.ready;
  return MeshoptSimplifier;
}

await MeshoptEncoder.ready;
fs.mkdirSync(path.join(MODELS, 'lods'), { recursive: true });

for (const job of JOBS) {
  const entries = [];
  const blobs = [];
  let offset = 0;
  const seen = new Set();
  for (const glb of job.glbs) {
    const { json, read } = readGlb(path.join(MODELS, glb));
    for (const node of json.nodes) {
      if (node.mesh === undefined) continue;
      for (const prim of json.meshes[node.mesh].primitives) {
        const material = json.materials?.[prim.material]?.name ?? '';
        const name = `${node.name}/${material}`;
        const index = read(prim.indices);
        if (index.length / 3 < job.min || job.skip?.test(name)) continue;
        const positions = read(prim.attributes.POSITION);
        const key = lodKey(positions.length / 3, index.length);
        if (seen.has(key)) continue;
        seen.add(key);

        // Metres: quantised meshes and scans carry their size in the node
        const scale = (node.scale ? Math.max(...node.scale) : 1) * (job.scale ?? 1);
        const shape = positions.slice();
        const normals = read(prim.attributes.NORMAL);
        if (job.chunked && !job.scan && prim.attributes.COLOR_0 !== undefined) {
          // The simplifier only knows shape. Pushing vertices out by their painted tone keeps colour borders too.
          const colorAccessor = json.accessors[prim.attributes.COLOR_0];
          const n = SIZE[colorAccessor.type];
          const color = read(prim.attributes.COLOR_0);
          for (let v = 0; v < positions.length / 3; v++) {
            const tone = (n === 4 ? color[v * n + 3] * 0.2 : 0) + (color[v * n] + color[v * n + 1] + color[v * n + 2]) * 0.02;
            for (let k = 0; k < 3; k++) shape[v * 3 + k] += (normals[v * 3 + k] * tone) / scale;
          }
        }
        // Without texture coordinates split vertices are only creases: join them, or nothing around them can collapse
        const weld = job.chunked && prim.attributes.TEXCOORD_0 === undefined ? weldMap(positions) : null;
        const unit = (await freshSimplifier()).getScale(shape, 3) * scale;
        const chunks = job.chunked ? splitIndex(positions, index) : [index];
        const levels = [];
        for (const { error, share } of job.levels) {
          const ranges = [];
          const [blobsBefore, offsetBefore] = [blobs.length, offset];
          for (const chunk of chunks) {
            const simplifier = await freshSimplifier();
            const target = Math.floor((chunk.length * share) / 3) * 3;
            const [simple] = simplifier.simplify(weld ? chunk.map((v) => weld[v]) : chunk, shape, 3, target, error / unit, job.chunked ? ['LockBorder'] : []);
            const at = offset;
            // Renumbered for the codec; the second list leads back to the vertices of the GLB
            const [remap, unique] = MeshoptEncoder.reorderMesh(simple, true, true);
            const back = new Uint32Array(unique);
            remap.forEach((to, from) => to !== 0xffffffff && (back[to] = from));
            const parts = [
              MeshoptEncoder.encodeIndexBuffer(new Uint8Array(simple.buffer, simple.byteOffset, simple.byteLength), simple.length, 4),
              MeshoptEncoder.encodeIndexSequence(new Uint8Array(back.buffer), unique, 4),
            ];
            for (const part of parts) {
              blobs.push(part);
              offset += part.length;
            }
            ranges.push([at, parts[0].length, simple.length, parts[1].length, unique]);
          }
          const size = (list, k) => list.reduce((sum, c) => sum + c[k], 0);
          const before = levels.length ? size(levels.at(-1).chunks, 2) : index.length;
          if (size(ranges, 2) > before * 0.76) {
            // Saves next to nothing: not worth the download
            blobs.length = blobsBefore;
            offset = offsetBefore;
            continue;
          }
          levels.push({ error, chunks: ranges });
        }
        if (levels.length) entries.push({ key, name, counts: chunks.map((c) => c.length), levels });
        console.log(job.out, name, index.length / 3, '->', levels.map((l) => l.chunks.reduce((s, c) => s + c[2], 0) / 3).join(' -> '), `(${chunks.length} chunks)`);
      }
    }
  }
  let header = JSON.stringify({ entries });
  header += ' '.repeat((4 - (header.length % 4)) % 4);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(header.length);
  const file = path.join(MODELS, 'lods', `${job.out}.bin`);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(header), ...blobs]));
  console.log(`${job.out}.bin`, fs.statSync(file).size);
}
