/**
 * Shared by the game and by scripts/generate_lods.mjs (plain TypeScript without imports, so node can run it).
 *
 * File layout: uint32 header length, JSON header (padded to 4 bytes), index buffers compressed with meshoptimizer.
 * An entry belongs to the geometry with the same vertex and index count. Only indices are stored: every level
 * uses the vertices, normals, colours and skin weights that are in the GLB already.
 */
export interface LodLevel {
  /** Largest deviation from the original surface in metres. */
  error: number;
  /** Per chunk: byte offset, bytes and count of the triangle list, bytes and count of its vertex numbers. */
  chunks: [number, number, number, number, number][];
}

export interface LodEntry {
  /** `${vertex count}_${index count}` */
  key: string;
  name: string;
  /** Index count of each chunk at full detail; guards against a changed split. */
  counts: number[];
  levels: LodLevel[];
}

export interface LodHeader {
  entries: LodEntry[];
}

export const CHUNK_TRIANGLES = 9000;

export function lodKey(vertexCount: number, indexCount: number): string {
  return `${vertexCount}_${indexCount}`;
}

/** Splits triangles into compact groups by halving the longest side until each has at most `maxTriangles`. */
export function splitIndex(
  positions: Float32Array,
  index: ArrayLike<number>,
  maxTriangles = CHUNK_TRIANGLES
): Uint32Array[] {
  const triangles = index.length / 3;
  const centre = new Float32Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    for (let k = 0; k < 3; k++) {
      centre[t * 3 + k] =
        positions[index[t * 3] * 3 + k] + positions[index[t * 3 + 1] * 3 + k] + positions[index[t * 3 + 2] * 3 + k];
    }
  }
  const out: Uint32Array[] = [];
  const split = (list: Uint32Array): void => {
    if (list.length <= maxTriangles) {
      list.sort();
      const part = new Uint32Array(list.length * 3);
      list.forEach((t, i) => {
        for (let k = 0; k < 3; k++) part[i * 3 + k] = index[t * 3 + k];
      });
      out.push(part);
      return;
    }
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const t of list) {
      for (let k = 0; k < 3; k++) {
        const v = centre[t * 3 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    let axis = 0;
    for (let k = 1; k < 3; k++) if (max[k] - min[k] > max[axis] - min[axis]) axis = k;
    list.sort((a, b) => centre[a * 3 + axis] - centre[b * 3 + axis] || a - b);
    const half = list.length >> 1;
    split(list.slice(0, half));
    split(list.slice(half));
  };
  split(Uint32Array.from({ length: triangles }, (_, t) => t));
  return out;
}
