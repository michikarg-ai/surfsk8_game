import * as THREE from 'three';

type Quality = 'high' | 'medium' | 'low';
type Vec3 = readonly [number, number, number];

/**
 * PacificaDressing
 *
 * Lived-in clusters around Pacifica Beach Bowl: benches, sitting walls, bins, parked beach cruisers,
 * towels, surfboards, bags, a sand fence, the park sign, dune grass, sand drifts over the concrete rim
 * and tracks in the sand.
 *
 * There is no prop collision in the game, so everything solid stands outside the area the skater is
 * clamped to (x -32..32, z -64..22, plus the taco bay up to x 35.85 for z -31.5..-17.5) and clear of the
 * walking paths of PacificBeachLife. All props are merged by material into five meshes; everything is
 * built on demand, rebuilt per quality tier and freed when the park is left.
 */

// ---------------------------------------------------------------------------------------------------------
// Ground: same analytic sand as scripts/generate_pacifica_bowl.py, interpolated on the terrain mesh's grid
// ---------------------------------------------------------------------------------------------------------

const range = (a: number, b: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

const GRID_X = [
  ...range(-50, -34, 11),
  ...range(-34, -29.5, 9).slice(1),
  ...range(29.5, 34, 9),
  ...range(34, 50, 11).slice(1),
];
const GRID_Z = [...range(-84, -66, 12), ...range(-66, -60, 11).slice(1), ...range(20.5, 24, 9), ...range(24, 33, 13).slice(1)];

const HALF_PI = Math.PI / 2;
const DECK_HALF_X = 32;
const DECK_HALF_Z = 43;
const DECK_CENTER_Z = -21;
const DECK_CORNER = 3.2;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth5 = (t: number): number => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Signed distance to the edge of the concrete deck (negative on the concrete). */
function deckDistance(x: number, z: number): number {
  const qx = Math.abs(x) - DECK_HALF_X + DECK_CORNER;
  const qz = Math.abs(z - DECK_CENTER_Z) - DECK_HALF_Z + DECK_CORNER;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - DECK_CORNER;
}

function analyticGround(x: number, z: number): number {
  const d = deckDistance(x, z);
  const dunes =
    0.22 * Math.sin(x * 0.13 + 0.5) * Math.cos(z * 0.15 - 0.3) +
    0.14 * Math.cos((x + z) * 0.19) +
    0.32 * smooth5(Math.max(Math.abs(x) - 35, -z - 67) / 8);
  const duneWeight = smooth5((d - 2.2) / 5) * (1 - smooth5((z - 20) / 6));
  const farFade = 1 - smooth5((Math.hypot(x, z + 21) - 78) / 30);
  const sand = -0.09 * smooth5(d / 0.9) - 0.92 * smooth5((z - 22.5) / 14.5) + duneWeight * farFade * dunes;
  return sand * smooth5(d / 0.55);
}

function bracket(grid: number[], v: number): [number, number] {
  for (let i = 1; i < grid.length; i++) {
    if (v <= grid[i]) return v >= grid[i - 1] && grid[i] - grid[i - 1] < 3 ? [grid[i - 1], grid[i]] : [v, v];
  }
  return [v, v];
}

function groundY(x: number, z: number): number {
  const [x0, x1] = bracket(GRID_X, x);
  const [z0, z1] = bracket(GRID_Z, z);
  const u = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
  const v = z1 > z0 ? (z - z0) / (z1 - z0) : 0;
  return lerp(
    lerp(analyticGround(x0, z0), analyticGround(x1, z0), u),
    lerp(analyticGround(x0, z1), analyticGround(x1, z1), u),
    v
  );
}

const RIM_LENGTH = 4 * (DECK_HALF_X - DECK_CORNER) + 4 * (DECK_HALF_Z - DECK_CORNER) + Math.PI * 2 * DECK_CORNER;
/** Arc length along the rounded deck outline, starting at the south end of the north-east corner. */
function rimPosition(x: number, z: number): number {
  const hx = DECK_HALF_X - DECK_CORNER;
  const hz = DECK_HALF_Z - DECK_CORNER;
  const dz = z - DECK_CENTER_Z;
  const arc = HALF_PI * DECK_CORNER;
  if (Math.abs(x) > hx && Math.abs(dz) > hz) {
    const a = Math.atan2(Math.abs(dz) - hz, Math.abs(x) - hx) * DECK_CORNER;
    if (dz > 0) return x > 0 ? 2 * hz + a : 2 * hz + arc + 2 * hx + (arc - a);
    return x < 0 ? 4 * hz + 2 * arc + 2 * hx + a : 4 * hz + 3 * arc + 4 * hx + (arc - a);
  }
  if (Math.abs(x) - DECK_HALF_X > Math.abs(dz) - DECK_HALF_Z) {
    return x > 0 ? dz + hz : 2 * hz + 2 * arc + 2 * hx + (hz - dz);
  }
  return dz > 0 ? 2 * hz + arc + (hx - x) : 4 * hz + 3 * arc + 2 * hx + (x + hx);
}

/** Sand drift along the rim: long lobes with smaller tongues that reach in over the concrete. */
function driftProfile(s: number): { reach: number; outer: number; height: number } {
  const k = (s / RIM_LENGTH) * 64;
  const lobe = noise2(k, 3, 64, 64) * 0.65 + noise2(k * 3, 8, 192, 64) * 0.35;
  return {
    reach: 0.15 + 1.45 * Math.pow(clamp01((lobe - 0.2) / 0.55), 1.4),
    // Past the line where the terrain switches from its concrete to its sand material (0.6 to 0.9 m out)
    outer: 2 + 0.9 * noise2(k * 2, 5, 128, 64),
    height: 0.015 + 0.085 * smooth5((lobe - 0.3) / 0.45),
  };
}

/** Nearly flat on the concrete, so wheels never visibly sink in; the crest lies outside. */
function driftHeight(x: number, z: number, d: number, p: { reach: number; outer: number; height: number }): number {
  const t = clamp01((d + p.reach) / (p.outer + p.reach));
  const crest = Math.sin(Math.PI * Math.pow(t, 0.9)) * p.height * smooth5((d + 0.35) / 0.9);
  return 0.004 + 0.012 * smooth5(d / 0.35) + crest * (0.8 + 0.4 * noise2(x * 0.9 + 90, z * 0.9 + 90));
}

/** Top of the sand including the drift: what props, grass and tracks stand on. */
function sandY(x: number, z: number): number {
  const y = groundY(x, z);
  const d = deckDistance(x, z);
  if (d < -2 || d > 3) return y;
  const p = driftProfile(rimPosition(x, z));
  return d < -p.reach || d > p.outer ? y : y + driftHeight(x, z, d, p);
}

/** Distance from a point outside to the area the skater can reach (0 inside), see constrainToParkBounds. */
function reachDistance(x: number, z: number): number {
  const deck = Math.hypot(Math.max(Math.abs(x) - 32, 0), Math.max(z - 22, -64 - z, 0));
  const bay = Math.hypot(Math.max(x - 35.85, 32 - x, 0), Math.max(z + 17.5, -31.5 - z, 0));
  return Math.min(deck, bay);
}

// ---------------------------------------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------------------------------------

function createRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise in 0..1, tileable when the periods are given. */
function noise2(x: number, y: number, px = 1 << 20, py = 1 << 20): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = (a: number, n: number): number => ((a % n) + n) % n;
  const x0 = w(xi, px);
  const x1 = w(xi + 1, px);
  const y0 = w(yi, py);
  const y1 = w(yi + 1, py);
  return lerp(lerp(hash2(x0, y0), hash2(x1, y0), u), lerp(hash2(x0, y1), hash2(x1, y1), u), v);
}

const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const curve = (pts: readonly Vec3[], n: number, closed = false): THREE.Vector3[] =>
  new THREE.CatmullRomCurve3(pts.map((p) => v3(p[0], p[1], p[2])), closed, 'centripetal').getPoints(n);

// ---------------------------------------------------------------------------------------------------------
// Mesh builder: collects everything that shares one material into a single indexed geometry
// ---------------------------------------------------------------------------------------------------------

class Batch {
  private readonly pos: number[] = [];
  private readonly nrm: number[] = [];
  private readonly uvs: number[] = [];
  private readonly col: number[] = [];
  private readonly srf: number[] = [];
  private readonly idx: number[] = [];
  /** Parts thinner than a shadow map texel; drawn last, so the shadow pass can leave them out. */
  private readonly fineIdx: number[] = [];
  private target = this.idx;
  private readonly color = new THREE.Color(1, 1, 1);
  private roughness = 0.8;
  private metalness = 0;
  private readonly p = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly normalMatrix = new THREE.Matrix3();

  constructor(private readonly stack: { matrix: THREE.Matrix4 }) {}

  public paint(hex: number, roughness = 0.8, metalness = 0, shade = 1): this {
    this.color.setHex(hex).multiplyScalar(shade);
    this.roughness = roughness;
    this.metalness = metalness;
    return this;
  }

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.p.set(x, y, z).applyMatrix4(this.stack.matrix);
    this.n.set(nx, ny, nz).applyMatrix3(this.normalMatrix).normalize();
    this.pos.push(this.p.x, this.p.y, this.p.z);
    this.nrm.push(this.n.x, this.n.y, this.n.z);
    this.uvs.push(u, v);
    this.col.push(this.color.r, this.color.g, this.color.b);
    this.srf.push(this.roughness, this.metalness);
    return this.pos.length / 3 - 1;
  }

  /**
   * Box with chamfered edges whose vertices carry the face normals, so the bevel shades as a round edge.
   * `long` is the axis the texture's grain follows; `taper` scales x and z at the top.
   */
  public box(
    w: number,
    h: number,
    d: number,
    r: number,
    opts: { long?: 0 | 1 | 2; tile?: number; taper?: number; seed?: number } = {}
  ): this {
    this.normalMatrix.getNormalMatrix(this.stack.matrix);
    this.target = Math.max(w, h, d) < 0.11 ? this.fineIdx : this.idx;
    const half = [w / 2, h / 2, d / 2];
    const bevel = Math.min(r, half[0] * 0.9, half[1] * 0.9, half[2] * 0.9);
    const long = opts.long ?? 1;
    const tile = opts.tile ?? 1;
    const taper = opts.taper ?? 1;
    const ou = (opts.seed ?? 0) * 0.381;
    const ov = (opts.seed ?? 0) * 0.617;
    const id: number[] = [];
    for (let c = 0; c < 8; c++) {
      const s = [c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1];
      for (let face = 0; face < 3; face++) {
        const q = [0, 1, 2].map((a) => s[a] * (a === face ? half[a] : half[a] - bevel));
        const f = lerp(1, taper, q[1] / h + 0.5);
        const across = [0, 1, 2].filter((a) => a !== face);
        const vAxis = across.includes(long) ? long : across[1];
        const uAxis = across[0] === vAxis ? across[1] : across[0];
        id.push(
          this.vertex(
            q[0] * f, q[1], q[2] * f,
            face === 0 ? s[0] : 0, face === 1 ? s[1] : 0, face === 2 ? s[2] : 0,
            q[uAxis] / tile + ou, q[vAxis] / tile + ov
          )
        );
      }
    }
    const v = (c: number, face: number): number => id[c * 3 + face];
    for (let face = 0; face < 3; face++) {
      const a = 1 << (face + 1) % 3;
      const b = 1 << (face + 2) % 3;
      for (const side of [0, 1 << face]) {
        this.quad(v(side, face), v(side | a, face), v(side | a | b, face), v(side | b, face));
      }
      // Four edges parallel to this axis, between the two neighbouring faces
      const fa = (face + 1) % 3;
      const fb = (face + 2) % 3;
      for (const ca of [0, a]) {
        for (const cb of [0, b]) {
          const e0 = ca | cb;
          const e1 = e0 | (1 << face);
          this.quad(v(e0, fa), v(e1, fa), v(e1, fb), v(e0, fb));
        }
      }
    }
    for (let c = 0; c < 8; c++) this.tri(v(c, 0), v(c, 1), v(c, 2));
    return this;
  }

  /** Cheap box for thin slats: four sides and a top, hard edges. */
  public slat(w: number, h: number, d: number, seed = 0): this {
    this.normalMatrix.getNormalMatrix(this.stack.matrix);
    this.target = this.idx;
    const x = w / 2;
    const z = d / 2;
    const face = (pts: Vec3[], n: Vec3): void => {
      const id = pts.map((p) => this.vertex(p[0], p[1], p[2], n[0], n[1], n[2], p[0] + p[2] + seed * 0.37, p[1] + seed * 0.61));
      this.quad(id[0], id[1], id[2], id[3]);
    };
    face([[-x, 0, z], [x, 0, z], [x, h, z], [-x, h, z]], [0, 0, 1]);
    face([[-x, 0, -z], [x, 0, -z], [x, h, -z], [-x, h, -z]], [0, 0, -1]);
    face([[x, 0, -z], [x, 0, z], [x, h, z], [x, h, -z]], [1, 0, 0]);
    face([[-x, 0, -z], [-x, 0, z], [-x, h, z], [-x, h, -z]], [-1, 0, 0]);
    face([[-x, h, -z], [x, h, -z], [x, h, z], [-x, h, z]], [0, 1, 0]);
    return this;
  }

  /** Round tube along a polyline, using parallel transport frames. */
  public tube(
    pts: THREE.Vector3[],
    radius: number | ((t: number) => number),
    radial: number,
    opts: { closed?: boolean; caps?: boolean; flat?: number } = {}
  ): this {
    this.normalMatrix.getNormalMatrix(this.stack.matrix);
    this.target = (typeof radius === 'number' ? radius : radius(0.5)) < 0.007 ? this.fineIdx : this.idx;
    const closed = opts.closed ?? false;
    const count = closed && pts[0].distanceTo(pts[pts.length - 1]) < 1e-5 ? pts.length - 1 : pts.length;
    const flat = opts.flat ?? 1;
    const tangent = v3(0, 0, 0);
    const prevTangent = v3(0, 0, 0);
    const normal = v3(0, 0, 0);
    const binormal = v3(0, 0, 0);
    const rows: number[][] = [];
    let length = 0;
    for (let i = 0; i < count; i++) {
      const prev = pts[closed ? (i + count - 1) % count : Math.max(i - 1, 0)];
      const next = pts[closed ? (i + 1) % count : Math.min(i + 1, count - 1)];
      tangent.subVectors(next, prev).normalize();
      if (i === 0) {
        normal.set(0, 1, 0);
        if (Math.abs(tangent.y) > 0.9) normal.set(0, 0, 1);
      } else {
        normal.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(prevTangent, tangent));
        length += pts[i].distanceTo(pts[i - 1]);
      }
      prevTangent.copy(tangent);
      normal.addScaledVector(tangent, -normal.dot(tangent)).normalize();
      binormal.crossVectors(tangent, normal);
      const r = typeof radius === 'number' ? radius : radius(i / Math.max(count - 1, 1));
      const row: number[] = [];
      for (let j = 0; j <= radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a) * flat;
        const nx = normal.x * ca * flat + (binormal.x * Math.sin(a));
        const ny = normal.y * ca * flat + (binormal.y * Math.sin(a));
        const nz = normal.z * ca * flat + (binormal.z * Math.sin(a));
        row.push(
          this.vertex(
            pts[i].x + (normal.x * ca + binormal.x * sa) * r,
            pts[i].y + (normal.y * ca + binormal.y * sa) * r,
            pts[i].z + (normal.z * ca + binormal.z * sa) * r,
            nx, ny, nz, j / radial, length * 4
          )
        );
      }
      rows.push(row);
    }
    this.stitch(rows, closed);
    if (!closed && opts.caps !== false) {
      for (const end of [0, count - 1]) {
        const dir = v3(0, 0, 0).subVectors(pts[end], pts[end === 0 ? 1 : count - 2]).normalize();
        const center = this.vertex(pts[end].x, pts[end].y, pts[end].z, dir.x, dir.y, dir.z, 0.5, 0.5);
        for (let j = 0; j < radial; j++) this.tri(center, rows[end][j], rows[end][j + 1], center);
      }
    }
    return this;
  }

  /** Smooth surface through a grid of points; `wrap` closes the rows (lofts, lathes). */
  public surface(rows: THREE.Vector3[][], wrap: boolean, uv: (i: number, j: number) => [number, number], fine = false): this {
    this.target = fine ? this.fineIdx : this.idx;
    this.normalMatrix.getNormalMatrix(this.stack.matrix);
    const cols = rows[0].length;
    const n = v3(0, 0, 0);
    const du = v3(0, 0, 0);
    const dv = v3(0, 0, 0);
    const normals = rows.map((row, i) =>
      row.map((_, j) => {
        const a = wrap ? row[(j + cols - 2) % (cols - 1)] : row[Math.max(j - 1, 0)];
        const b = wrap ? row[(j + 1) % (cols - 1)] : row[Math.min(j + 1, cols - 1)];
        du.subVectors(b, a);
        dv.subVectors(rows[Math.min(i + 1, rows.length - 1)][j], rows[Math.max(i - 1, 0)][j]);
        n.crossVectors(du, dv);
        return n.lengthSq() > 1e-14 ? n.clone().normalize() : v3(0, 0, 0);
      })
    );
    // Lofts face away from their axis, open sheets face up
    let facing = 0;
    const center = v3(0, 0, 0);
    rows.forEach((row, i) => {
      center.set(0, 0, 0);
      row.forEach((p) => center.addScaledVector(p, 1 / cols));
      row.forEach((p, j) => {
        facing += wrap ? normals[i][j].dot(du.subVectors(p, center)) : normals[i][j].y;
      });
    });
    const s = facing < 0 ? -1 : 1;
    const ids = rows.map((row, i) =>
      row.map((p, j) => {
        const m = normals[i][j];
        if (m.lengthSq() < 0.5) m.copy(normals[i === 0 ? 1 : i - 1][j]);
        const [u, v] = uv(i, j);
        return this.vertex(p.x, p.y, p.z, m.x * s, m.y * s, m.z * s, u, v);
      })
    );
    this.stitch(ids, false);
    return this;
  }

  /** Surface of revolution around y; profile is [radius, y]. */
  public lathe(profile: readonly (readonly [number, number])[], radial: number): this {
    const rows = profile.map(([r, y]) =>
      Array.from({ length: radial + 1 }, (_, j) => {
        const a = (j / radial) * Math.PI * 2;
        return v3(Math.cos(a) * r, y, Math.sin(a) * r);
      })
    );
    return this.surface(rows, true, (i, j) => [(j / radial) * 2, i / profile.length], Math.max(...profile.map(([r]) => r)) < 0.045);
  }

  private stitch(rows: number[][], closed: boolean): void {
    const count = closed ? rows.length : rows.length - 1;
    for (let i = 0; i < count; i++) {
      const a = rows[i];
      const b = rows[(i + 1) % rows.length];
      for (let j = 0; j < a.length - 1; j++) this.quad(a[j], a[j + 1], b[j + 1], b[j]);
    }
  }

  private quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c, d);
    this.tri(a, c, d, b);
  }

  /** Adds a triangle wound to match its vertex normals, dropping degenerate ones. */
  private tri(a: number, b: number, c: number, normalFrom = a): void {
    const P = this.pos;
    const N = this.nrm;
    const [ax, ay, az] = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
    const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az;
    const e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * nx + ny * ny + nz * nz < 1e-18) return;
    let dot = 0;
    for (const v of [a, b, c, normalFrom]) dot += nx * N[v * 3] + ny * N[v * 3 + 1] + nz * N[v * 3 + 2];
    if (dot >= 0) this.target.push(a, b, c);
    else this.target.push(a, c, b);
  }

  public build(withSurface: boolean): THREE.BufferGeometry | null {
    if (this.idx.length + this.fineIdx.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(toSnorm8(this.nrm), 3, true));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.setAttribute('color', new THREE.Uint16BufferAttribute(this.col.map((c) => clamp01(c) * 65535), 3, true));
    if (withSurface) {
      geo.setAttribute('aSurface', new THREE.Uint8BufferAttribute(this.srf.map((c) => clamp01(c) * 255), 2, true));
    }
    geo.setIndex(this.idx.concat(this.fineIdx));
    geo.userData.shadowCount = this.idx.length;
    return geo;
  }
}

function toSnorm8(values: number[]): Int8Array {
  return Int8Array.from(values, (v) => Math.round(v * 127));
}

// ---------------------------------------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------------------------------------

function canvas2d(w: number, h: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

function toTexture(ctx: CanvasRenderingContext2D, srgb: boolean, repeat = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  // The pixels live on the GPU once uploaded: drop the canvas so phones do not hold them twice
  tex.onUpdate = () => {
    ctx.canvas.width = ctx.canvas.height = 1;
    tex.onUpdate = null as unknown as () => void;
  };
  return tex;
}

function grayTexture(w: number, h: number, value: (x: number, y: number) => number): THREE.CanvasTexture {
  const ctx = canvas2d(w, h);
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = clamp01(value(x, y)) * 255;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return toTexture(ctx, true);
}

function concreteTexture(): THREE.CanvasTexture {
  return grayTexture(256, 256, (x, y) => {
    const blotch = noise2(x / 64, y / 64, 4, 4) * 0.5 + noise2(x / 21.333, y / 21.333, 12, 12) * 0.3;
    const grain = noise2(x / 2, y / 2, 128, 128) * 0.14 + hash2(x, y) * 0.1;
    const pore = noise2(x / 4 + 9, y / 4 + 5, 64, 64) > 0.86 ? 0.26 : 0;
    return 0.68 + blotch * 0.22 + grain - pore;
  });
}

function woodTexture(): THREE.CanvasTexture {
  return grayTexture(256, 512, (x, y) => {
    const warp = noise2(x / 64, y / 128, 4, 4) * 22;
    const ring = 0.5 + 0.5 * Math.sin(((x + warp) / 256) * Math.PI * 2 * 11);
    const fibre = noise2(x / 1.5, y / 64, 171, 8);
    const crack = noise2(x / 4, y / 128 + 3, 64, 4) > 0.87 ? 0.34 : 0;
    return 0.62 + ring * 0.12 + fibre * 0.26 - crack + (hash2(x, y >> 2) - 0.5) * 0.06;
  });
}

function weaveTexture(): THREE.CanvasTexture {
  return grayTexture(128, 128, (x, y) => {
    const over = ((x >> 2) + (y >> 2)) & 1;
    const thread = over ? Math.sin(((y & 3) / 3) * Math.PI) : Math.sin(((x & 3) / 3) * Math.PI);
    return 0.66 + thread * 0.24 + hash2(x, y) * 0.08;
  });
}

// Atlas cells in 1024 px units: [x, y, w, h]
const SIGN_CELL = [0, 0, 1024, 400] as const;
const towelCell = (i: number) => [i * 160, 400, 160, 320] as const;
const deckCell = (i: number) => [i * 160, 720, 160, 304] as const;
const boardCell = (i: number) => [640 + i * 76.8, 400, 76.8, 624] as const;

function cellUv(cell: readonly number[], u: number, v: number): [number, number] {
  const inset = 2;
  return [
    (cell[0] + inset + u * (cell[2] - inset * 2)) / 1024,
    1 - (cell[1] + inset + (1 - v) * (cell[3] - inset * 2)) / 1024,
  ];
}

/** Sign, towels, surfboards and skateboard undersides. Every motif is invented for the game. */
function printTexture(size: number): THREE.CanvasTexture {
  const ctx = canvas2d(size, size);
  ctx.scale(size / 1024, size / 1024);
  const rand = createRandom(77);
  const cell = (c: readonly number[], draw: (w: number, h: number) => void): void => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(c[0], c[1], c[2], c[3]);
    ctx.clip();
    ctx.translate(c[0], c[1]);
    draw(c[2], c[3]);
    ctx.restore();
  };

  cell(SIGN_CELL, (w, h) => {
    ctx.fillStyle = '#23505a';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#d9c9a3';
    ctx.lineWidth = 7;
    ctx.strokeRect(20, 20, w - 40, h - 40);
    // Sun over three swells
    ctx.save();
    ctx.translate(165, 200);
    ctx.fillStyle = '#dd8f3e';
    ctx.beginPath();
    ctx.arc(0, -8, 74, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = 'round';
    for (let k = 0; k < 4; k++) {
      ctx.strokeStyle = k % 2 ? '#23505a' : '#d9c9a3';
      ctx.lineWidth = 15;
      ctx.beginPath();
      for (let x = -108; x <= 108; x += 6) ctx.lineTo(x, 34 + k * 17 + Math.sin(x * 0.058 + k * 0.9) * 9);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = '#e8dcbd';
    ctx.textBaseline = 'middle';
    ctx.font = '800 104px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.fillText('PACIFICA', 310, 98, 660);
    ctx.fillStyle = '#dd9a4c';
    ctx.font = '800 72px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.fillText('BEACH BOWL', 310, 176, 660);
    ctx.fillStyle = '#e8dcbd';
    ctx.fillRect(310, 220, 640, 4);
    ctx.font = '600 37px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.fillText('OPEN SUNRISE TO SUNSET', 310, 254, 640);
    ctx.fillText('ONE RIDER PER LINE  ·  SHARE THE BOWL', 310, 299, 640);
    ctx.fillText('PACK OUT YOUR TRASH  ·  MIND THE DUNES', 310, 344, 640);
    // Sun-bleached, sand-blasted paint
    for (let i = 0; i < 1500; i++) {
      const y = h - Math.pow(rand(), 1.8) * h;
      ctx.fillStyle = `rgba(196,176,138,${0.05 + rand() * 0.2})`;
      ctx.fillRect(rand() * w, y, 1 + rand() * 4, 1 + rand() * 2.5);
    }
  });

  const towels: Array<[string, Array<[string, number]>]> = [
    ['#d8c7a6', [['#b4533a', 26], ['#d8c7a6', 14], ['#2d6670', 8], ['#d8c7a6', 32]]],
    ['#2c6570', [['#d6c39c', 10], ['#2c6570', 22], ['#d39a4a', 10], ['#2c6570', 38]]],
    ['#cfa04e', [['#cfa04e', 22], ['#e0d3b6', 22]]],
    ['#a8483a', [['#a8483a', 40], ['#e0d3b6', 6], ['#26394a', 14], ['#e0d3b6', 6]]],
  ];
  towels.forEach(([base, stripes], i) =>
    cell(towelCell(i), (w, h) => {
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, w, h);
      for (let y = 14, k = 0; y < h - 14; k++) {
        const [c, s] = stripes[k % stripes.length];
        ctx.fillStyle = c;
        ctx.fillRect(0, y, w, Math.min(s, h - 14 - y));
        y += s;
      }
      // Terry loops
      for (let k = 0; k < 5200; k++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,250,235,0.10)' : 'rgba(20,15,10,0.12)';
        ctx.fillRect(rand() * w, rand() * h, 1.4, 2);
      }
    })
  );

  const decks = ['#1f5661', '#b5542f', '#c9a24d', '#3a3f58'];
  decks.forEach((base, i) =>
    cell(deckCell(i), (w, h) => {
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, w, h);
      ctx.lineWidth = 9;
      for (let k = 0; k < 6; k++) {
        ctx.strokeStyle = k % 2 ? '#e2d4b2' : ['#d98b3f', '#26424c', '#a8432f', '#57939a'][i];
        ctx.beginPath();
        if (i % 2) for (let y = 0; y <= h; y += 6) ctx.lineTo(28 + k * 20 + Math.sin(y * 0.024 + k * 0.3) * 24, y);
        else ctx.arc(w / 2, h * 0.62, 18 + k * 17, Math.PI, Math.PI * 2);
        ctx.stroke();
      }
      // Slide scratches
      for (let k = 0; k < 46; k++) {
        ctx.strokeStyle = `rgba(222,204,170,${0.1 + rand() * 0.3})`;
        ctx.lineWidth = 0.7 + rand() * 1.6;
        const y = h * (0.36 + rand() * 0.28);
        const x = rand() * w;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + 20 + rand() * 50, y + (rand() - 0.5) * 14);
        ctx.stroke();
      }
    })
  );

  const boards: Array<[string, string, string]> = [
    ['#ddd0b1', '#b4513a', '#2b6470'],
    ['#2f7480', '#ddd0b1', '#d6973f'],
    ['#d3a24c', '#ddd0b1', '#a8452f'],
    ['#ddd0b1', '#2b6470', '#d6973f'],
    ['#a94a35', '#ddd0b1', '#26394a'],
  ];
  boards.forEach(([base, a, b], i) =>
    cell(boardCell(i), (w, h) => {
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, w, h);
      if (i === 0 || i === 3) {
        // Competition bands
        ctx.fillStyle = a;
        ctx.fillRect(0, h * 0.2, w, h * 0.1);
        ctx.fillStyle = b;
        ctx.fillRect(0, h * 0.31, w, h * 0.022);
        ctx.fillRect(0, h * 0.168, w, h * 0.022);
      } else if (i === 1) {
        ctx.fillStyle = a;
        ctx.beginPath();
        ctx.moveTo(0, h * 0.62);
        ctx.quadraticCurveTo(w * 0.5, h * 0.5, w, h * 0.66);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.fill();
        ctx.strokeStyle = b;
        ctx.lineWidth = 6;
        ctx.stroke();
      } else {
        ctx.fillStyle = a;
        ctx.fillRect(w * 0.18, 0, w * 0.09, h);
        ctx.fillRect(w * 0.73, 0, w * 0.09, h);
        ctx.fillStyle = b;
        ctx.fillRect(w * 0.31, 0, w * 0.04, h);
        ctx.fillRect(w * 0.65, 0, w * 0.04, h);
      }
      ctx.fillStyle = '#6d4c2c';
      ctx.fillRect(w / 2 - 1.2, 0, 2.4, h);
      // Wax and sand on the standing area
      for (let k = 0; k < 900; k++) {
        ctx.fillStyle = `rgba(214,198,164,${rand() * 0.3})`;
        ctx.beginPath();
        ctx.arc(rand() * w, h * (0.35 + rand() * 0.5), 0.6 + rand() * 2, 0, Math.PI * 2);
        ctx.fill();
      }
    })
  );
  return toTexture(ctx, true, false);
}

const TRACK_SIZE = 512;

/** Height field of truck tread, bicycle tyre, bare foot and shoe; returned as tinted decal and normal map. */
function trackTextures(): { map: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
  const N = TRACK_SIZE;
  const height = new Float32Array(N * N);
  const pit = (x: number, y: number, cx: number, cy: number, rx: number, ry: number): number => {
    const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
    return -smooth5((1 - d) / 0.42) + 0.32 * Math.exp(-Math.pow((d - 1.14) / 0.13, 2));
  };
  const mix = (a: number, b: number): number => (Math.min(a, b) < -0.02 ? Math.min(a, b) : Math.max(a, b));
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let h = 0;
      if (x < 128) {
        // Chunky all-terrain tread, tiles along y
        const c = (x - 64) / 64;
        const inside = smooth5((0.84 - Math.abs(c)) / 0.1);
        const lug = Math.sin((y / N) * Math.PI * 2 * 14 + Math.abs(c) * 5 + (c > 0 ? 1.6 : 0));
        h = -inside * (0.5 + 0.5 * smooth5(lug * 2.2 + 0.5)) + 0.5 * Math.exp(-Math.pow((Math.abs(c) - 0.9) / 0.05, 2));
      } else if (x < 160) {
        const c = (x - 144) / 16;
        h = -smooth5((0.62 - Math.abs(c)) / 0.3) * (0.75 + 0.25 * Math.sin((y / N) * Math.PI * 2 * 44)) +
          0.4 * Math.exp(-Math.pow((Math.abs(c) - 0.78) / 0.12, 2));
      } else if (x >= 256 && y < 256) {
        const shoe = x >= 384;
        const u = x - (shoe ? 448 : 320);
        if (shoe) {
          h = mix(pit(u, y, 2, 82, 38, 64), mix(pit(u, y, -3, 196, 30, 42), pit(u, y, -1, 140, 27, 50)));
          if (h < -0.3) h += 0.34 * smooth5(Math.sin(y * 0.52 + Math.abs(u) * 0.12) * 2);
        } else {
          h = mix(pit(u, y, -1, 200, 27, 38), mix(pit(u, y, 5, 96, 37, 38), pit(u, y, 12, 148, 19, 54)));
          const toes = [[-24, 40, 14, 17], [-3, 32, 9, 12], [13, 36, 8, 11], [27, 46, 8, 10], [38, 60, 7, 9]];
          for (const [tx, ty, rx, ry] of toes) h = mix(h, pit(u, y, tx, ty, rx, ry) * 0.85);
        }
      }
      height[y * N + x] = h + (h !== 0 ? (hash2(x, y) - 0.5) * 0.05 : 0);
    }
  }
  const color = canvas2d(N, N);
  const normal = canvas2d(N, N);
  const cImg = color.createImageData(N, N);
  const nImg = normal.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const h = height[i];
      const dx = height[y * N + Math.min(x + 1, N - 1)] - height[y * N + Math.max(x - 1, 0)];
      const dy = height[((y + 1) % N) * N + x] - height[((y + N - 1) % N) * N + x];
      const nx = -dx * 2.4;
      const ny = dy * 2.4;
      const l = Math.hypot(nx, ny, 1);
      const o = i * 4;
      nImg.data[o] = (nx / l) * 127 + 128;
      nImg.data[o + 1] = (ny / l) * 127 + 128;
      nImg.data[o + 2] = (1 / l) * 127 + 128;
      nImg.data[o + 3] = 255;
      const shade = h < 0 ? lerp(1, 0.6, Math.min(-h, 1)) : 1.06;
      cImg.data[o] = 186 * shade;
      cImg.data[o + 1] = 146 * shade;
      cImg.data[o + 2] = 93 * shade;
      cImg.data[o + 3] = smooth5(Math.abs(h) * 2.2) * 255;
    }
  }
  color.putImageData(cImg, 0, 0);
  normal.putImageData(nImg, 0, 0);
  const map = toTexture(color, true);
  const nrm = toTexture(normal, false);
  map.wrapS = nrm.wrapS = THREE.ClampToEdgeWrapping;
  return { map, normal: nrm };
}

// ---------------------------------------------------------------------------------------------------------
// Prop kit
// ---------------------------------------------------------------------------------------------------------

const STEEL = 0x8f9499;
const DARK_STEEL = 0x2e3338;
const RUBBER = 0x1c1b1a;
const WEATHERED = 0x9b8a74;

class PropKit {
  private readonly frame = { matrix: new THREE.Matrix4() };
  public readonly concrete = new Batch(this.frame);
  public readonly wood = new Batch(this.frame);
  public readonly hard = new Batch(this.frame);
  public readonly fabric = new Batch(this.frame);
  public readonly print = new Batch(this.frame);
  /** Little sand mounds that seat the props: [x, z, radius, height] */
  public readonly mounds: Array<[number, number, number, number]> = [];
  private readonly rand = createRandom(4711);
  private readonly scratch = new THREE.Matrix4();
  private readonly euler = new THREE.Euler();

  /** `detail` is 1 on High and lower elsewhere; it scales the segment counts. */
  constructor(private readonly detail: number, private readonly bare: boolean) {}

  /** The bare variant (Low) has neither drifts nor the fabric mesh. */
  private ground(x: number, z: number): number {
    return this.bare ? groundY(x, z) : sandY(x, z);
  }

  private seg(n: number, min = 4): number {
    return Math.max(min, Math.round(n * this.detail));
  }

  /** Runs `build` in a local frame: translation, then yaw, then pitch and roll. */
  public at(pos: Vec3, rot: Vec3, build: () => void): void {
    const saved = this.frame.matrix.clone();
    this.euler.set(rot[0], rot[1], rot[2], 'YXZ');
    this.scratch.makeRotationFromEuler(this.euler).setPosition(pos[0], pos[1], pos[2]);
    this.frame.matrix.multiply(this.scratch);
    build();
    this.frame.matrix.copy(saved);
  }

  /** Same, standing on the sand. */
  public on(x: number, z: number, yaw: number, build: () => void, sink = 0.02): void {
    this.at([x, this.ground(x, z) - sink, z], [0, yaw, 0], build);
  }

  private mound(x: number, z: number, radius: number, height: number): void {
    this.mounds.push([x, z, radius, height]);
  }

  /** Wooden slats on cast concrete feet, optional backrest. Sits facing local +z. */
  public slatBench(x: number, z: number, yaw: number, back: boolean): void {
    this.on(x, z, yaw, () => {
      for (const s of [-1, 1]) {
        this.at([s * 0.68, 0.2, 0], [0, 0, 0], () => {
          this.concrete.paint(0xb3a895).box(0.13, 0.44, 0.44, 0.022, { taper: 0.86, tile: 0.8, seed: s + 3 });
        });
        if (back) {
          this.hard.paint(DARK_STEEL, 0.55, 0.7);
          this.hard.tube(curve([[s * 0.68, 0.4, -0.17], [s * 0.68, 0.55, -0.225], [s * 0.68, 0.86, -0.3]], 5), 0.017, 6);
        }
      }
      for (let i = 0; i < 4; i++) {
        this.at([0, 0.445, -0.155 + i * 0.108], [0, 0, (this.rand() - 0.5) * 0.004], () => {
          this.wood.paint(0xa07c58, 0.8, 0, 0.88 + this.rand() * 0.2).box(1.86, 0.036, 0.094, 0.008, { long: 0, seed: this.rand() * 9 });
        });
        for (const s of [-1, 1]) {
          this.at([s * 0.68, 0.4635, -0.155 + i * 0.108], [0, 0, 0], () => {
            this.hard.paint(STEEL, 0.4, 0.8).lathe([[0.0095, 0], [0.008, 0.003], [0, 0.0035]], 6);
          });
        }
      }
      if (back) {
        for (let i = 0; i < 3; i++) {
          const t = i / 2;
          this.at([0, 0.57 + i * 0.118, lerp(-0.203, -0.262, t)], [-0.22, 0, 0], () => {
            this.wood.paint(0xa07c58, 0.8, 0, 0.88 + this.rand() * 0.2).box(1.86, 0.094, 0.03, 0.008, { long: 0, seed: this.rand() * 9 });
          });
        }
      }
    });
    const c = Math.cos(yaw) * 0.68;
    const s = -Math.sin(yaw) * 0.68;
    this.mound(x + c, z + s, 0.42, 0.045);
    this.mound(x - c, z - s, 0.46, 0.055);
  }

  /** Low cast wall section with a slightly proud, worn cap. */
  public sittingWall(x: number, z: number, yaw: number, length: number, seed: number): void {
    this.on(x, z, yaw, () => {
      this.at([0, 0.17, 0], [0, 0, 0], () => {
        this.concrete.paint(0xa89c89, 0.9, 0, 0.94).box(length - 0.05, 0.42, 0.36, 0.02, { long: 0, tile: 0.9, seed });
      });
      this.at([0, 0.415, 0], [0, 0, 0], () => {
        this.concrete.paint(0xbcb09c).box(length, 0.085, 0.43, 0.022, { long: 0, tile: 0.9, seed: seed + 5 });
      });
    }, 0.03);
    const n = Math.max(2, Math.round(length / 0.8));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n - 0.5) * length;
      const side = seed % 2 ? 1 : -1;
      this.mound(
        x + Math.cos(yaw) * t + Math.sin(yaw) * 0.17 * side,
        z - Math.sin(yaw) * t + Math.cos(yaw) * 0.17 * side,
        0.62 + this.rand() * 0.3,
        0.025 + this.rand() * 0.035
      );
    }
  }

  /** Slatted steel park bin with a liner; the blue one is for recycling. */
  public bin(x: number, z: number, yaw: number, recycling: boolean): void {
    const paint = recycling ? 0x2c5f86 : 0x3c4a42;
    this.on(x, z, yaw, () => {
      const slats = this.seg(20, 13);
      for (let i = 0; i < slats; i++) {
        const a = (i / slats) * Math.PI * 2;
        const point = (r: number, y: number): THREE.Vector3 => v3(Math.cos(a) * r, y, Math.sin(a) * r);
        this.hard.paint(paint, 0.48, 0.25);
        this.hard.tube([point(0.215, 0.06), point(0.247, 0.6), point(0.292, 0.8)], 0.0145, 4, { flat: 1.35, caps: false });
      }
      const ring = (r: number, y: number, t: number): void => {
        const pts = Array.from({ length: this.seg(20, 14) }, (_, i) => {
          const a = (i / this.seg(20, 14)) * Math.PI * 2;
          return v3(Math.cos(a) * r, y, Math.sin(a) * r);
        });
        this.hard.tube(pts, t, 4, { closed: true });
      };
      this.hard.paint(paint, 0.48, 0.25);
      ring(0.215, 0.05, 0.02);
      ring(0.24, 0.4, 0.011);
      ring(0.295, 0.8, 0.02);
      const radial = this.seg(20, 13);
      if (recycling) {
        // Flat lid with a round opening
        this.hard.paint(0x3a749d, 0.45, 0.2);
        this.hard.lathe([[0.31, 0.8], [0.315, 0.83], [0.29, 0.87], [0.12, 0.905], [0.095, 0.9], [0.092, 0.85]], radial);
        this.hard.paint(0x0d1012, 0.95, 0).lathe([[0.0, 0.852], [0.094, 0.852]], radial);
      } else {
        // Liner folded over the rim, half full
        const liner = this.bare ? this.hard : this.fabric;
        liner.paint(0x23262a);
        const rows = [[0.19, 0.12], [0.215, 0.5], [0.255, 0.78], [0.285, 0.83], [0.312, 0.815], [0.318, 0.76], [0.314, 0.69]];
        liner.surface(
          rows.map(([r, y], i) =>
            Array.from({ length: radial + 1 }, (_, j) => {
              const a = ((j % radial) / radial) * Math.PI * 2;
              const w = i > 3 ? Math.sin(a * 9 + i) * 0.006 + Math.sin(a * 5) * 0.012 : 0;
              return v3(Math.cos(a) * (r + w * 0.5), y + w, Math.sin(a) * (r + w * 0.5));
            })
          ),
          true,
          (i, j) => [j / 3, i / 3]
        );
        liner.paint(0x15171a).lathe([[0.0, 0.66], [0.12, 0.64], [0.24, 0.6]], radial);
        this.at([0.06, 0.66, 0.03], [0.5, 0.4, 0.9], () => this.cup(0xc9b48c));
        this.at([-0.09, 0.655, -0.05], [1.3, 0.2, 0.3], () => this.cup(0xb4533a));
      }
      for (const [fx, fz] of [[0.14, 0.12], [-0.14, 0.12], [0, -0.18]]) {
        this.hard.paint(DARK_STEEL, 0.6, 0.6).tube([v3(fx, -0.03, fz), v3(fx, 0.05, fz)], 0.022, 5);
      }
    }, 0.07);
    this.mound(x, z, 0.5, 0.05);
  }

  private cup(color: number): void {
    this.hard.paint(color, 0.7, 0).lathe([[0, -0.055], [0.027, -0.055], [0.038, 0.05], [0.04, 0.055]], 10);
    this.hard.paint(0xd9d2c4, 0.5, 0).lathe([[0.041, 0.05], [0.042, 0.058], [0.036, 0.064], [0, 0.065]], 10);
  }

  /** Beach cruiser, about 1.8 m long, rolling along local +x and leaning by `lean`. */
  public cruiser(x: number, z: number, yaw: number, lean: number, color: number, opts: { basket?: boolean; fenders?: boolean; cream?: boolean; steer?: number }): void {
    this.at([x, this.ground(x, z) - 0.005, z], [lean, yaw, 0], () => {
      const R = 0.335;
      const rear = -0.56;
      const front = 0.6;
      const r8 = this.seg(7, 5);
      const hard = this.hard;
      const paint = (): Batch => hard.paint(color, 0.3, 0.12);
      const chrome = (): Batch => hard.paint(0xb9bdc0, 0.22, 0.95);

      const wheel = (): void => {
        const loop = (r: number, n: number): THREE.Vector3[] =>
          Array.from({ length: n }, (_, i) => v3(Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r, 0));
        hard.paint(opts.cream ? 0xcdbf9f : RUBBER, 0.86, 0).tube(loop(R - 0.026, this.seg(26, 18)), 0.026, this.seg(6, 5), { closed: true });
        hard.paint(opts.cream ? color : 0xb9bdc0, 0.3, opts.cream ? 0.12 : 0.9).tube(loop(R - 0.056, this.seg(26, 18)), 0.013, 3, { closed: true });
        chrome().tube([v3(0, 0, -0.055), v3(0, 0, 0.055)], 0.019, 8);
        const spokes = this.seg(24, 12);
        for (let i = 0; i < spokes; i++) {
          const a = (i / spokes) * Math.PI * 2;
          const side = i % 2 ? 1 : -1;
          const b = a + (i % 4 < 2 ? 0.55 : -0.55);
          hard.paint(0xa9adb0, 0.35, 0.85);
          hard.tube([v3(Math.cos(b) * 0.021, Math.sin(b) * 0.021, side * 0.03), v3(Math.cos(a) * (R - 0.066), Math.sin(a) * (R - 0.066), 0)], 0.0016, 3, { caps: false });
        }
      };
      const fender = (a0: number, a1: number): void => {
        const n = this.seg(12, 8);
        const rows = Array.from({ length: n + 1 }, (_, i) => {
          const a = lerp(a0, a1, i / n);
          return Array.from({ length: 6 }, (_, j) => {
            const w = (j / 5 - 0.5) * 2;
            const r = R + 0.03 - w * w * 0.016;
            return v3(Math.cos(a) * r, Math.sin(a) * r, w * 0.036);
          });
        });
        paint().surface(rows, false, (i, j) => [j / 6, i / 6]);
      };

      this.at([rear, R, 0], [0, 0, 0.3], wheel);
      if (opts.fenders) this.at([rear, R, 0], [0, 0, 0], () => fender(0.5, Math.PI + 0.25));

      // Cantilever frame: twin swooping top tubes that run on into the seat stays
      paint();
      const n = this.seg(12, 7);
      hard.tube(curve([[0.425, 0.86, 0], [0.24, 0.845, 0], [0.0, 0.77, 0], [-0.19, 0.655, 0], [-0.255, 0.6, 0]], n), 0.0165, r8);
      hard.tube(curve([[0.445, 0.775, 0], [0.27, 0.73, 0], [0.05, 0.625, 0], [-0.13, 0.5, 0], [-0.205, 0.43, 0]], n), 0.0135, r8);
      hard.tube(curve([[0.46, 0.735, 0], [0.33, 0.55, 0], [0.13, 0.37, 0], [-0.09, 0.3, 0]], n), 0.019, r8);
      hard.tube([v3(-0.09, 0.29, 0), v3(-0.3, 0.755, 0)], 0.0165, r8);
      hard.tube([v3(0.415, 0.895, 0), v3(0.472, 0.705, 0)], 0.022, r8);
      hard.tube([v3(-0.09, 0.3, -0.042), v3(-0.09, 0.3, 0.042)], 0.027, r8);
      for (const s of [-1, 1]) {
        hard.tube(curve([[-0.25, 0.605, s * 0.012], [-0.34, 0.545, s * 0.045], [-0.47, 0.43, s * 0.058], [rear, R, s * 0.06]], this.seg(8, 5)), 0.0095, 6);
        hard.tube(curve([[-0.1, 0.3, s * 0.02], [-0.25, 0.305, s * 0.045], [rear, R, s * 0.06]], this.seg(6, 4)), 0.0105, 6);
      }
      // Seat post and sprung saddle
      chrome().tube([v3(-0.295, 0.74, 0), v3(-0.335, 0.86, 0)], 0.0125, r8);
      hard.paint(opts.cream ? 0x7a4a2a : 0x2a2522, 0.62, 0);
      const saddle: THREE.Vector3[][] = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        const w = lerp(0.115, 0.026, smooth5((t - 0.12) / 0.7)) * Math.sqrt(Math.min(1, (t + 0.02) * 9)) * Math.sqrt(Math.min(1, (1.02 - t) * 12));
        const top = 0.915 + 0.022 * Math.pow(1 - t, 3) - 0.008 * Math.sin(t * Math.PI);
        saddle.push(
          Array.from({ length: 13 }, (_, j) => {
            const a = (j / 12) * Math.PI * 2;
            const s = Math.sin(a);
            return v3(-0.47 + t * 0.28, top + (s > 0 ? s * 0.022 : s * 0.034), Math.cos(a) * w);
          })
        );
      }
      hard.surface(saddle, true, (i, j) => [i / 5, j / 5]);
      for (const s of [-1, 1]) {
        const coil = Array.from({ length: this.seg(13, 10) }, (_, i) => {
          const a = i * 1.5;
          return v3(-0.41 + Math.cos(a) * 0.016, 0.835 + i * (0.05 / this.seg(13, 10)), s * 0.055 + Math.sin(a) * 0.016);
        });
        chrome().tube(coil, 0.0034, 3);
      }

      // Drivetrain
      this.at([-0.09, 0.3, 0.05], [Math.PI / 2, 0, 0], () => {
        chrome().lathe([[0.088, -0.0025], [0.092, 0], [0.088, 0.0025], [0.066, 0.0025], [0.066, -0.0025], [0.088, -0.0025]], this.seg(24, 12));
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2;
          chrome().tube([v3(0, 0, 0), v3(Math.cos(a) * 0.07, 0, Math.sin(a) * 0.07)], 0.006, 4);
        }
      });
      const crank = 0.62;
      for (const s of [-1, 1]) {
        const px = -0.09 + Math.cos(crank) * 0.165 * s;
        const py = 0.3 + Math.sin(crank) * 0.165 * s;
        chrome().tube([v3(-0.09, 0.3, s * 0.066), v3(px, py, s * 0.076)], 0.0085, 6);
        this.at([px, py, s * 0.13], [0, 0, 0.1], () => hard.paint(0x2a2724, 0.85, 0).box(0.09, 0.024, 0.085, 0.006));
      }
      hard.paint(0x4a4742, 0.5, 0.8);
      hard.tube([v3(-0.09, 0.391, 0.05), v3(rear, 0.372, 0.05)], 0.0035, 4);
      hard.tube([v3(-0.09, 0.209, 0.05), v3(rear, 0.298, 0.05)], 0.0035, 4);
      // Chain guard
      const guard: THREE.Vector3[][] = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        const cx = lerp(0.03, -0.5, t);
        const cy = lerp(0.36, 0.372, t);
        const half = lerp(0.062, 0.022, t) * Math.sqrt(Math.min(1, (t + 0.015) * 14)) * Math.sqrt(Math.min(1, (1.015 - t) * 14));
        guard.push([v3(cx, cy - half, 0.066), v3(cx, cy - half * 0.6, 0.073), v3(cx, cy + half * 0.6, 0.073), v3(cx, cy + half, 0.066), v3(cx, cy + half, 0.06), v3(cx, cy - half, 0.06), v3(cx, cy - half, 0.066)]);
      }
      hard.paint(opts.cream ? 0xcdbf9f : color, 0.32, 0.12, 0.9).surface(guard, true, (i, j) => [i / 5, j / 5]);
      hard.paint(DARK_STEEL, 0.5, 0.8).tube([v3(-0.16, 0.29, -0.03), v3(-0.27, 0.02, -0.17)], 0.009, 6);

      // Front end turns about the steering axis
      this.at([0.443, 0.8, 0], [0, opts.steer ?? 0, 0], () => {
        const ox = -0.443;
        const oy = -0.8;
        this.at([front + ox, R + oy, 0], [0, 0, 0.7], wheel);
        if (opts.fenders) this.at([front + ox, R + oy, 0], [0, 0, 0], () => fender(0.55, Math.PI - 0.35));
        for (const s of [-1, 1]) {
          paint().tube(curve([[0.478 + ox, 0.7 + oy, s * 0.03], [0.505 + ox, 0.6 + oy, s * 0.056], [0.55 + ox, 0.44 + oy, s * 0.058], [front + ox, R + oy, s * 0.056]], this.seg(8, 5)), (t) => lerp(0.0135, 0.0085, t), 6);
        }
        this.at([0.476 + ox, 0.705 + oy, 0], [0, 0, 0.29], () => paint().box(0.036, 0.026, 0.088, 0.008));
        chrome().tube(curve([[0.418 + ox, 0.88 + oy, 0], [0.4 + ox, 0.955 + oy, 0], [0.43 + ox, 0.985 + oy, 0]], 5), 0.0125, 7);
        const bars: Vec3[] = [
          [0.14, 1.075, -0.355], [0.25, 1.09, -0.33], [0.375, 1.105, -0.25], [0.43, 1.06, -0.13], [0.435, 0.99, -0.045],
          [0.435, 0.985, 0.045], [0.43, 1.06, 0.13], [0.375, 1.105, 0.25], [0.25, 1.09, 0.33], [0.14, 1.075, 0.355],
        ];
        chrome().tube(curve(bars.map((p) => [p[0] + ox, p[1] + oy, p[2]] as Vec3), this.seg(26, 16)), 0.0112, 6);
        for (const s of [-1, 1]) {
          hard.paint(opts.cream ? 0x7a4a2a : 0x2a2522, 0.75, 0);
          hard.tube([v3(0.125 + ox, 1.072 + oy, s * 0.358), v3(0.19 + ox, 1.083 + oy, s * 0.346), v3(0.25 + ox, 1.09 + oy, s * 0.331)], 0.0175, 8);
        }
        if (opts.basket) {
          hard.paint(0x5b4a34, 0.75, 0.1);
          const rim = (w: number, d: number, y: number): THREE.Vector3[] =>
            curve([[-d, y, -w], [d, y, -w * 0.92], [d, y, w * 0.92], [-d, y, w]], 20, true);
          this.at([0.6 + ox, 0.9 + oy, 0], [0, 0, 0], () => {
            const rows = [0.78, 0.84, 0.9, 0.95, 1].map((s, i) => rim(0.165 * s, 0.115 * s, i * 0.052));
            for (const ring of rows) hard.tube(ring, 0.0045, 3, { closed: true });
            for (let i = 0; i < 20; i++) hard.tube([rows[0][i], rows[4][i]], 0.0032, 3, { caps: false });
            for (let i = 1; i < 6; i++) {
              const a = rows[0][i];
              hard.tube([v3(-0.09, 0, -0.11 + i * 0.037), v3(0.09, 0, -0.11 + i * 0.037)], 0.003, 3, { caps: false });
              hard.tube([a, v3(a.x, a.y, -a.z)], 0.003, 3, { caps: false });
            }
          });
        }
      });
    });
  }

  /** Galvanised hoop, plane along local x. */
  public bikeHoop(x: number, z: number, yaw: number): void {
    this.on(x, z, yaw, () => {
      this.hard.paint(STEEL, 0.38, 0.85);
      this.hard.tube(
        curve([[-0.36, -0.1, 0], [-0.36, 0.3, 0], [-0.36, 0.62, 0], [-0.31, 0.75, 0], [-0.2, 0.8, 0], [0.2, 0.8, 0], [0.31, 0.75, 0], [0.36, 0.62, 0], [0.36, 0.3, 0], [0.36, -0.1, 0]], this.seg(24, 16)),
        0.024,
        this.seg(8, 6)
      );
      for (const s of [-1, 1]) {
        this.at([s * 0.36, 0.025, 0], [0, 0, 0], () => this.hard.lathe([[0.07, 0], [0.07, 0.008], [0.03, 0.012]], 12));
      }
    });
  }

  /** Terry towel draped over the sand, with creases and optionally a turned-over corner. */
  public towel(x: number, z: number, yaw: number, design: number, seed: number, rumple: number): void {
    const nu = this.seg(22, 10);
    const nv = this.seg(12, 7);
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const rows: THREE.Vector3[][] = [];
    for (let i = 0; i <= nu; i++) {
      const row: THREE.Vector3[] = [];
      for (let j = 0; j <= nv; j++) {
        const u = i / nu;
        const v = j / nv;
        const wob = (noise2(u * 1.7 + seed, v) - 0.5) * 0.09 * rumple;
        let lx = (v - 0.5) * 0.86 + wob;
        let lz = (u - 0.5) * 1.66 + (noise2(v * 1.5 + seed * 3, u) - 0.5) * 0.08 * rumple;
        // Long soft creases: ridged noise stretched across the towel
        const n1 = 1 - Math.abs(noise2(u * 5.5 + v * 2.3 + seed * 7, v * 1.6 - u + seed) * 2 - 1);
        const n2 = 1 - Math.abs(noise2(u * 9 - v * 3 + seed * 5, v * 3 + seed * 2) * 2 - 1);
        let h = 0.02 + (Math.pow(n1, 4) * 0.042 + Math.pow(n2, 5) * 0.012) * rumple;
        // Turned-over corner
        const fold = u + v * 0.52 - 1.27;
        if (rumple > 0.6 && fold > 0) {
          const k = Math.min(fold * 1.66, 0.4);
          lz -= k * 1.72;
          lx -= k * 0.5;
          h += 0.026 * Math.sin(Math.min(k / 0.07, 1) * Math.PI * 0.5);
        }
        if (i === 0 || j === 0 || i === nu || j === nv) h -= fold > 0 && rumple > 0.6 ? 0.004 : 0.026;
        const wx = x + lx * c + lz * s;
        const wz = z - lx * s + lz * c;
        row.push(v3(wx, this.ground(wx, wz) + h, wz));
      }
      rows.push(row);
    }
    this.print.paint(0xffffff, 0.95).surface(rows, false, (i, j) => cellUv(towelCell(design), j / nv, i / nu));
  }

  /** Foiled surfboard. Local y runs from tail (0) to nose, the bottom with its fins faces -z. */
  private surfboard(length: number, width: number, design: number, longboard: boolean): void {
    const n = this.seg(22, 12);
    const m = this.seg(14, 10);
    const rows: THREE.Vector3[][] = [];
    for (let i = 0; i <= n; i++) {
      const t = 0.5 - 0.5 * Math.cos((i / n) * Math.PI);
      const nose = longboard ? Math.pow(1 - Math.pow(clamp01((t - 0.55) / 0.45), 2.6), 0.52) : Math.pow(1 - Math.pow(clamp01((t - 0.42) / 0.58), 2.1), 0.72);
      const tail = 0.42 + 0.58 * Math.sin(Math.min(t / 0.5, 1) * Math.PI * 0.5);
      const w = Math.max((width / 2) * Math.min(nose, 1) * tail * Math.min(1, Math.sqrt(t * 34 + 0.004)), 0.0015);
      const thick = 0.034 * Math.pow(Math.sin(Math.PI * lerp(0.06, 0.955, t)), 0.55) * Math.min(1, w / 0.05);
      const rocker = 0.13 * Math.pow(clamp01((t - 0.5) / 0.5), 2.4) + 0.045 * Math.pow(clamp01((0.35 - t) / 0.35), 2);
      rows.push(
        Array.from({ length: m + 1 }, (_, j) => {
          const a = (j / m) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          return v3(Math.sign(ca) * Math.pow(Math.abs(ca), 0.82) * w, t * length, rocker + Math.sign(sa) * Math.pow(Math.abs(sa), 0.9) * thick);
        })
      );
    }
    this.print.paint(0xffffff, 0.3).surface(rows, true, (i, j) => {
      const p = rows[i][j];
      return cellUv(boardCell(design), clamp01(p.x / width + 0.5), p.y / length);
    });
    const fin = (fx: number, fy: number, size: number): void => {
      const fr: THREE.Vector3[][] = [];
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        const chord = size * lerp(1, 0.28, Math.pow(t, 1.5));
        const sweep = -size * 0.62 * t * t;
        fr.push(
          Array.from({ length: 7 }, (_, j) => {
            const a = (j / 6) * Math.PI * 2;
            return v3(fx + Math.sin(a) * 0.004 * (1 - t * 0.7), fy + sweep + Math.cos(a) * chord * 0.5, -0.012 - t * size);
          })
        );
      }
      this.hard.paint(0x22282c, 0.35, 0).surface(fr, true, (i, j) => [i / 5, j / 6]);
    };
    if (longboard) fin(0, length * 0.09, 0.2);
    else {
      fin(0, length * 0.055, 0.1);
      fin(width * 0.27, length * 0.145, 0.11);
      fin(-width * 0.27, length * 0.145, 0.11);
    }
  }

  /** Board planted tail first; `lean` tips it back over its deck. */
  public plantedBoard(x: number, z: number, yaw: number, lean: number, roll: number, length: number, design: number, longboard = false): void {
    this.at([x, this.ground(x, z) - 0.24, z], [lean, yaw, roll], () => this.surfboard(length, longboard ? 0.57 : 0.51, design, longboard));
    this.mound(x, z, 0.48, 0.1);
  }

  /** Board lying deck up on the sand. */
  public lyingBoard(x: number, z: number, yaw: number, length: number, design: number): void {
    this.at([x, this.ground(x, z) + 0.055, z], [Math.PI / 2 + 0.028, yaw, 0], () =>
      this.at([0, -length / 2, 0], [0, Math.PI, 0], () => this.surfboard(length, 0.52, design, false))
    );
  }

  /** Surfskate; local x along the deck, wheels down, origin under the wheels. */
  private skateboard(design: number, wheels: number): void {
    const L = 0.8;
    const W = 0.25;
    const n = this.seg(16, 10);
    const m = 4;
    const deckY = 0.128;
    const outline = (t: number): number => {
      const e = Math.abs(t * 2 - 1);
      return (W / 2) * Math.max(0.04, Math.pow(1 - Math.pow(e, 3.6), 0.5)) * (1 - 0.1 * Math.pow(clamp01(t), 2));
    };
    const lift = (t: number): number => 0.052 * Math.pow(clamp01((0.24 - t) / 0.24), 1.6) + 0.024 * Math.pow(clamp01((t - 0.86) / 0.14), 1.6);
    const sheet = (dy: number, edge: number): THREE.Vector3[][] =>
      Array.from({ length: n + 1 }, (_, i) => {
        const t = 0.5 - 0.5 * Math.cos((i / n) * Math.PI);
        return Array.from({ length: m + 1 }, (_, j) => {
          const w = (j / m) * 2 - 1;
          return v3((t - 0.5) * L * edge, deckY + lift(t) + w * w * 0.009 + dy, w * outline(t) * edge);
        });
      });
    const top = sheet(0.006, 0.985);
    const bottom = sheet(-0.006, 0.985);
    this.hard.paint(0x24262a, 0.97, 0).surface(top, false, (i, j) => [i / 4, j / 4]);
    // Underside: same sheet seen from below, so mirror it through a half turn
    this.at([0, 0, 0], [Math.PI, 0, 0], () => {
      const flipped = bottom.map((row) => row.map((p) => v3(p.x, -p.y, -p.z)));
      this.print.paint(0xffffff, 0.4).surface(flipped, false, (i, j) => cellUv(deckCell(design), j / m, i / n));
    });
    const rim: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i++) rim.push(top[i][m].clone().setY(top[i][m].y - 0.006));
    for (let i = n; i >= 0; i--) rim.push(top[i][0].clone().setY(top[i][0].y - 0.006));
    this.hard.paint(0xb38a58, 0.7, 0).tube(rim, 0.007, 3, { closed: true });
    for (const s of [-1, 1]) {
      this.at([s * 0.235, 0, 0], [0, s > 0 ? 0 : Math.PI, 0], () => {
        this.hard.paint(0x202326, 0.8, 0);
        this.at([0, 0.116, 0], [0, 0, 0], () => this.hard.box(0.105, 0.014, 0.058, 0.004));
        this.hard.paint(0x9a9fa3, 0.35, 0.9);
        this.at([0.012, 0.088, 0], [0, 0, -0.35], () => this.hard.box(0.046, 0.05, 0.044, 0.01, { taper: 1.25 }));
        this.hard.tube([v3(0, 0.037, -0.082), v3(0, 0.043, -0.045), v3(0, 0.055, 0), v3(0, 0.043, 0.045), v3(0, 0.037, 0.082)], (t) => lerp(0.0165, 0.0095, Math.abs(t * 2 - 1)), 6);
        this.hard.tube([v3(0, 0.037, -0.128), v3(0, 0.037, 0.128)], 0.004, 6);
        for (const w of [-1, 1]) {
          this.at([0, 0.037, w * 0.099], [Math.PI / 2, 0, 0], () => {
            this.hard.paint(wheels, 0.42, 0);
            this.hard.lathe([[0.012, -0.023], [0.028, -0.0245], [0.036, -0.013], [0.036, 0.013], [0.028, 0.0245], [0.012, 0.023]], this.seg(9, 7));
            this.hard.paint(0xb0b4b7, 0.3, 0.9).lathe([[0, -0.0235], [0.0125, -0.0225], [0.0125, 0.0225], [0, 0.0235]], 6);
          });
        }
      });
    }
  }

  public skateboardOnGround(x: number, z: number, yaw: number, design: number, wheels: number): void {
    this.at([x, this.ground(x, z) - 0.026, z], [0, yaw, 0], () => this.skateboard(design, wheels));
  }

  /** Board stood on its tail against something at local -z; the graphic faces +z. */
  public leaningSkateboard(x: number, z: number, yaw: number, tilt: number, design: number, wheels: number): void {
    this.at([x, this.ground(x, z), z], [0, yaw, 0], () =>
      this.at([0, 0.385, 0], [-tilt, 0, 0], () =>
        // Deck along y, underside towards +z
        this.at([0, 0, -0.128], [0, 0, 0], () => {
          const saved = this.frame.matrix.clone();
          // Length to y, deck normal to -z, width to -x
          this.scratch.set(0, 0, -1, 0, 1, 0, 0, 0, 0, -1, 0, 0.128, 0, 0, 0, 1);
          this.frame.matrix.multiply(this.scratch);
          this.skateboard(design, wheels);
          this.frame.matrix.copy(saved);
        })
      )
    );
  }

  /** Hard cooler with a lipped lid, latch and carry handle. */
  public cooler(x: number, z: number, yaw: number, color: number): void {
    this.on(x, z, yaw, () => {
      this.at([0, 0.165, 0], [0, 0, 0], () => this.hard.paint(color, 0.55, 0).box(0.55, 0.31, 0.33, 0.03, { taper: 1.07 }));
      this.at([0, 0.335, 0], [0, 0, 0], () => this.hard.paint(0xcfc7b6, 0.5, 0).box(0.605, 0.034, 0.372, 0.014));
      this.at([0, 0.37, 0], [0, 0, 0], () => this.hard.paint(0xd6cebd, 0.5, 0).box(0.585, 0.05, 0.355, 0.022, { taper: 0.95 }));
      this.at([0, 0.3965, 0], [0, 0, 0], () => this.hard.paint(0xc4bba9, 0.55, 0).box(0.4, 0.012, 0.21, 0.005));
      this.at([0, 0.325, 0.187], [0, 0, 0], () => this.hard.paint(DARK_STEEL, 0.5, 0.3).box(0.06, 0.075, 0.016, 0.005));
      this.at([0.2, 0.05, 0.166], [Math.PI / 2, 0, 0], () => this.hard.paint(0xcfc7b6, 0.6, 0).lathe([[0.017, 0], [0.017, 0.014], [0, 0.017]], 9));
      this.hard.paint(0xcfc7b6, 0.5, 0);
      this.hard.tube(curve([[-0.306, 0.29, 0], [-0.325, 0.33, 0.09], [-0.31, 0.36, 0.185], [-0.24, 0.372, 0.222], [0.24, 0.372, 0.222], [0.31, 0.36, 0.185], [0.325, 0.33, 0.09], [0.306, 0.29, 0]], this.seg(24, 12)), 0.0095, 6);
    });
    this.mound(x, z, 0.46, 0.035);
  }

  /** Day pack standing upright, straps towards local -z. */
  public backpack(x: number, y: number | null, z: number, yaw: number, tilt: number, color: number, accent: number): void {
    const base = y ?? this.ground(x, z) - 0.01;
    this.at([x, base, z], [tilt, yaw, 0], () => {
      const pouch = (w: number, h: number, d: number, sag: number, n: number, seed: number): void => {
        const rows: THREE.Vector3[][] = [];
        const rowCount = this.seg(10, 7);
        const cols = this.seg(18, 12);
        for (let i = 0; i <= rowCount; i++) {
          const t = i / rowCount;
          const round = Math.pow(1 - Math.pow(Math.abs(t * 2 - 1), t > 0.5 ? 3.4 : 7), t > 0.5 ? 0.5 : 0.36);
          const belly = 1 - sag * (t - 0.32) * (t - 0.32) * 2.2;
          rows.push(
            Array.from({ length: cols + 1 }, (_, j) => {
              const a = ((j % cols) / cols) * Math.PI * 2;
              const ca = Math.cos(a);
              const sa = Math.sin(a);
              const crease = 1 + (noise2(a * 1.9 + seed, t * 5 + seed) - 0.5) * 0.07 * Math.sin(Math.PI * t);
              return v3(
                Math.sign(ca) * Math.pow(Math.abs(ca), 2 / n) * (w / 2) * round * belly * crease,
                t * h,
                Math.sign(sa) * Math.pow(Math.abs(sa), 2 / n) * (d / 2) * round * belly * crease
              );
            })
          );
        }
        this.fabric.surface(rows, true, (i, j) => [(j / cols) * 3.4, (i / rowCount) * 1.8]);
      };
      this.fabric.paint(color);
      pouch(0.31, 0.47, 0.19, 0.5, 3.2, 1);
      this.at([0, 0.025, 0.085], [-0.03, 0, 0], () => pouch(0.25, 0.25, 0.1, 0.4, 3.4, 5));
      this.fabric.paint(accent);
      // Leather-look base, zips, haul loop and shoulder straps
      this.at([0, 0.035, 0], [0, 0, 0], () => this.fabric.box(0.294, 0.075, 0.186, 0.03, { taper: 1.02, tile: 0.3 }));
      this.fabric.tube(curve([[-0.151, 0.17, 0.035], [-0.146, 0.36, 0.035], [-0.09, 0.452, 0.03], [0, 0.468, 0.028], [0.09, 0.452, 0.03], [0.146, 0.36, 0.035], [0.151, 0.17, 0.035]], this.seg(18, 12)), 0.0048, 4);
      this.fabric.tube(curve([[-0.118, 0.13, 0.118], [-0.112, 0.225, 0.112], [-0.06, 0.262, 0.103], [0.06, 0.262, 0.103], [0.112, 0.225, 0.112], [0.118, 0.13, 0.118]], this.seg(13, 9)), 0.0042, 4);
      this.fabric.tube(curve([[-0.04, 0.45, -0.055], [-0.032, 0.505, -0.06], [0.032, 0.505, -0.06], [0.04, 0.45, -0.055]], 10), 0.008, 5);
      for (const s of [-1, 1]) {
        this.fabric.tube(curve([[s * 0.05, 0.43, -0.075], [s * 0.075, 0.36, -0.135], [s * 0.095, 0.2, -0.14], [s * 0.13, 0.06, -0.075]], this.seg(12, 7)), 0.021, 6, { flat: 0.32 });
      }
      this.at([0.165, 0.055, 0], [0, 0, -0.05], () => {
        this.hard.paint(0x3f7f8a, 0.3, 0.5).lathe([[0, 0], [0.03, 0.002], [0.032, 0.02], [0.032, 0.155], [0.024, 0.178], [0.018, 0.182]], 12);
        this.hard.paint(0x1f2326, 0.6, 0).lathe([[0.02, 0.178], [0.021, 0.205], [0.017, 0.21], [0, 0.211]], 10);
      });
    });
  }

  /** Two-post timber sign, readable from local +z. */
  public parkSign(x: number, z: number, yaw: number): void {
    this.on(x, z, yaw, () => {
      for (const s of [-1, 1]) {
        this.at([s * 0.86, 0.92, -0.075], [0, 0, 0], () => this.wood.paint(WEATHERED, 0.85, 0, 0.8).box(0.105, 2.04, 0.105, 0.014, { seed: s + 2 }));
        this.at([s * 0.86, 1.955, -0.075], [0, 0, 0], () => this.wood.paint(WEATHERED, 0.85, 0, 0.7).box(0.135, 0.035, 0.135, 0.01));
        for (const y of [1.07, 1.62]) {
          this.at([s * 0.86, y, 0.031], [Math.PI / 2, 0, 0], () => this.hard.paint(STEEL, 0.4, 0.85).lathe([[0.017, 0], [0.015, 0.006], [0, 0.009]], 8));
        }
      }
      for (let i = 0; i < 4; i++) {
        this.at([0, 1.03 + i * 0.208, 0], [0, 0, 0], () => this.wood.paint(WEATHERED, 0.85, 0, 0.78 + this.rand() * 0.14).box(1.96, 0.204, 0.042, 0.009, { long: 0, seed: i * 1.7 }));
      }
      // Built lying down and stood up; slight cupping keeps the painted panel from reading as a decal
      this.at([0, 0, 0], [HALF_PI, 0, 0], () => {
        const rows = [1.72, 1.531, 1.343, 1.154, 0.965].map((y) =>
          Array.from({ length: 9 }, (_, j) => v3(lerp(-0.925, 0.925, j / 8), 0.0265 + 0.0012 * Math.cos((j / 8) * 9), -y))
        );
        this.print.paint(0xffffff, 0.75).surface(rows, false, (i, j) => cellUv(SIGN_CELL, j / 8, 1 - i / 4));
      });
    }, 0.08);
    const c = Math.cos(yaw) * 0.86;
    const s = -Math.sin(yaw) * 0.86;
    this.mound(x + c, z + s, 0.4, 0.07);
    this.mound(x - c, z - s, 0.36, 0.06);
  }

  /** Slatted sand fence: wired pickets between posts, some missing or knocked sideways. */
  public sandFence(points: Array<[number, number]>, step: number): void {
    for (let k = 0; k < points.length - 1; k++) {
      const [ax, az] = points[k];
      const [bx, bz] = points[k + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const yaw = Math.atan2(-(bz - az), bx - ax);
      const wobble = (t: number): number => (noise2(t * len * 0.32 + k * 9, k) - 0.5) * 0.24;
      const place = (t: number): [number, number] => [ax + (bx - ax) * t + Math.sin(yaw) * wobble(t), az + (bz - az) * t + Math.cos(yaw) * wobble(t)];
      const count = Math.floor(len / step);
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const [x, z] = place(t);
        const gone = noise2(i * 0.35 + k * 31, 7) > 0.8 && this.rand() > 0.35;
        if (gone) continue;
        const h = 0.92 + (this.rand() - 0.5) * 0.09;
        this.at([x, this.ground(x, z) - 0.06, z], [(this.rand() - 0.5) * 0.09, yaw, (this.rand() - 0.5) * 0.1], () =>
          this.wood.paint(0xa2927c, 0.9, 0, 0.72 + this.rand() * 0.34).slat(0.037, h, 0.009, i)
        );
      }
      const posts = Math.max(1, Math.round(len / 2.7));
      for (let i = 0; i <= posts; i++) {
        const [x, z] = place(i / posts);
        this.at([x + Math.sin(yaw) * -0.055, this.ground(x, z) + 0.46, z + Math.cos(yaw) * -0.055], [(this.rand() - 0.5) * 0.1, this.rand() * 6, (this.rand() - 0.5) * 0.09], () => {
          this.wood.paint(WEATHERED, 0.9, 0, 0.66 + this.rand() * 0.16);
          this.wood.lathe([[0.045, -0.6], [0.043, 0.55], [0.036, 0.575], [0, 0.585]], this.seg(9, 6));
        });
        this.mound(x, z, 0.75 + this.rand() * 0.5, 0.09 + this.rand() * 0.09);
      }
      for (const y of [0.2, 0.68]) {
        const n = Math.max(2, Math.round(len / 0.7));
        const wire = Array.from({ length: n + 1 }, (_, i) => {
          const [x, z] = place(i / n);
          return v3(x + Math.sin(yaw) * 0.008, this.ground(x, z) + y, z + Math.cos(yaw) * 0.008);
        });
        this.hard.paint(0x6e665c, 0.6, 0.6).tube(wire, 0.003, 3, { caps: false });
      }
    }
  }

  /** Weathered posts joined by sagging rope. */
  public ropeLine(points: Array<[number, number]>): void {
    let prev: THREE.Vector3 | null = null;
    for (const [x, z] of points) {
      const y = this.ground(x, z);
      const lean: Vec3 = [(this.rand() - 0.5) * 0.14, this.rand() * 6, (this.rand() - 0.5) * 0.14];
      const top = v3(x, y + 0.62, z);
      this.at([x, y, z], lean, () => {
        this.wood.paint(WEATHERED, 0.9, 0, 0.66 + this.rand() * 0.2);
        this.wood.lathe([[0.062, -0.2], [0.06, 0.7], [0.052, 0.735], [0, 0.745]], this.seg(10, 7));
        this.at([0, 0.62, 0], [0, 0, 0], () => this.fabric.paint(0xb09a72).lathe([[0.06, -0.022], [0.078, -0.012], [0.078, 0.012], [0.06, 0.022]], 9));
      });
      if (prev) {
        const span = prev.distanceTo(top);
        const a = prev.clone();
        const pts = Array.from({ length: this.seg(11, 6) + 1 }, (_, i) => {
          const t = i / this.seg(11, 6);
          return a.clone().lerp(top, t).setY(lerp(a.y, top.y, t) - Math.sin(Math.PI * t) * span * 0.085);
        });
        this.fabric.paint(0xb09a72).tube(pts, 0.0135, 6, { caps: false });
      }
      prev = top;
      this.mound(x, z, 0.42, 0.07);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------------------

/** Inland edge: pickets behind the boardwalk with two openings, rope down both flanks. */
const FENCE_RUNS: Array<Array<[number, number]>> = [
  [[-33.2, -69.3], [-23.5, -69.45], [-12.6, -69.35], [-6.6, -69.5]],
  [[-3.2, -69.45], [7.5, -69.3], [15.6, -69.45]],
  [[18.6, -69.4], [26.5, -69.3], [34.4, -69.45]],
];
const ROPE_RUNS: Array<Array<[number, number]>> = [
  [[-35.4, -67.6], [-35.9, -64.4], [-35.7, -61.1], [-36.1, -57.9], [-35.8, -54.6], [-36, -51.4], [-35.6, -48.2], [-35.9, -45]],
  [[35.7, -67.4], [36, -64.2], [35.6, -61], [35.9, -57.8], [36.1, -54.5], [35.7, -51.3], [36, -48.1], [35.8, -44.9]],
];

function layoutProps(kit: PropKit, quality: Quality): void {
  const low = quality === 'low';

  // 1. Plaza gate, beside the drop-in spot: sign, bike rack, bins and a bench
  kit.parkSign(34.05, -15.75, -HALF_PI - 0.22);
  kit.slatBench(33.75, -7.9, -HALF_PI, true);
  kit.bin(33.35, -9.75, 0.3, false);
  if (!low) {
    kit.bin(33.4, -10.55, 1.2, true);
    const bikes: Array<[number, number, number, number, Parameters<PropKit['cruiser']>[5]]> = [
      [34.32, -14.0, 0.06, 0x2f7680, { fenders: true, cream: true, steer: 0.2 }],
      [34.42, -13.05, 0.0, 0xa8452f, { steer: -0.32 }],
      [34.3, -12.15, -0.05, 0xcdbf9f, { basket: true, fenders: true, steer: 0.26 }],
      [34.45, -11.3, 0.05, 0x26394a, { cream: true, steer: -0.16 }],
    ];
    bikes.forEach(([x, z, yaw, color, opts], i) => {
      if (quality === 'medium' && i === 3) return;
      kit.bikeHoop(x + 0.02, z - 0.13, yaw);
      kit.cruiser(x, z, yaw, -0.075, color, opts);
    });
    kit.backpack(33.72, sandY(33.72, -7.35) + 0.445, -7.35, -HALF_PI + 0.3, -0.12, 0x2d4a52, 0x6b4a2e);
    kit.skateboardOnGround(33.05, -8.35, HALF_PI + 0.35, 0, 0xc98a3a);
  }

  // 2. East lookout around the existing bench at (35.2, 2)
  if (!low) {
    kit.lyingBoard(35.6, 5.3, 0.35, 1.95, 4);
    kit.towel(34.2, 4.9, 0.12, 1, 2.3, 0.8);
    kit.backpack(34.25, null, 6.05, 2.6, -0.2, 0x8a4a34, 0x2b2623);
    kit.leaningSkateboard(34.72, 1.35, -HALF_PI, 0.3, 1, 0x3f8791);
  }

  // 3. South-east beach camp
  kit.plantedBoard(29.9, 24.0, 0.25, -0.13, 0.05, 2.05, 0);
  kit.plantedBoard(29.1, 24.35, -0.15, -0.1, -0.07, 2.72, 1, true);
  if (!low) {
    kit.plantedBoard(28.35, 23.95, 0.1, -0.16, 0.03, 1.95, 2);
    kit.towel(25.9, 23.85, 0.16, 0, 1.1, 0.75);
    kit.towel(24.6, 23.75, -0.1, 3, 5.4, 0.95);
    kit.cooler(26.95, 23.35, 0.5, 0x9c4632);
    kit.backpack(23.75, null, 23.2, 0.5, -0.16, 0x4a5a3c, 0x2b2623);
    kit.skateboardOnGround(25.3, 22.95, 0.25, 2, 0xb4533a);
  }

  // 4. South-west sitting wall facing the deep end, close to the lifeguard tower
  const wall: Array<[number, number, number, number]> = [
    [-28.4, 23.35, 0.05, 1.9],
    [-26.35, 23.28, 0.02, 1.9],
    [-24.3, 23.28, -0.03, 1.9],
  ];
  wall.forEach(([x, z, yaw, len], i) => kit.sittingWall(x, z, yaw, len, i + 1));
  if (!low) {
    kit.leaningSkateboard(-27.6, 22.93, Math.PI, 0.27, 3, 0xc98a3a);
    kit.leaningSkateboard(-25.75, 22.915, Math.PI, 0.3, 0, 0xcdbf9f);
    kit.backpack(-24.0, sandY(-24, 23.28) + 0.425, 23.28, 2.9, -0.05, 0x26394a, 0x9a5a34);
    kit.towel(-21.4, 23.95, -0.2, 2, 8.2, 0.85);
    kit.towel(-20.15, 24.05, 0.12, 1, 3.7, 0.65);
    kit.cooler(-22.6, 23.5, -0.35, 0x2f7480);
    kit.plantedBoard(-18.9, 23.75, -0.2, -0.12, -0.05, 2.1, 3);
  }

  // 5. West lounge between the palms
  kit.slatBench(-33.8, -1.9, HALF_PI, true);
  if (quality !== 'low') {
    kit.slatBench(-33.85, 1.0, HALF_PI + 0.04, false);
    kit.bin(-33.4, 2.75, 0.1, true);
    kit.bin(-33.45, 3.6, 0.8, false);
    kit.leaningSkateboard(-33.43, 0.55, HALF_PI, 0.34, 2, 0x3f8791);
    kit.leaningSkateboard(-33.41, 1.35, HALF_PI, 0.31, 1, 0xb4533a);
    kit.backpack(-33.85, sandY(-33.8, -2.5) + 0.445, -2.45, HALF_PI - 0.25, -0.14, 0x9a6a30, 0x2b2623);
    kit.towel(-35.3, 5.2, 0.3, 3, 6.6, 0.85);
  }

  // 6. North boardwalk above the long mini-ramp
  kit.sittingWall(-4.6, -65.75, 0.02, 1.9, 4);
  kit.sittingWall(-2.5, -65.72, -0.02, 1.9, 5);
  if (!low) {
    kit.sittingWall(-0.4, -65.76, 0.03, 1.9, 6);
    kit.leaningSkateboard(-3.95, -65.385, 0, 0.3, 1, 0xcdbf9f);
    kit.leaningSkateboard(-1.75, -65.385, 0, 0.27, 2, 0xc98a3a);
    kit.backpack(-0.1, sandY(-0.1, -65.76) + 0.425, -65.76, 0.3, -0.05, 0x3c4a42, 0x9a5a34);
    kit.bin(1.35, -65.75, 0.4, false);
    kit.bin(2.15, -65.7, 1.1, true);
    kit.cooler(-6.1, -65.7, 0.15, 0x35536b);
  }

  if (!low) {
    const step = quality === 'high' ? 0.095 : 0.16;
    for (const run of FENCE_RUNS) kit.sandFence(run, step);
    for (const run of ROPE_RUNS) kit.ropeLine(run);
  }
}

/** Places grass keeps away from: [x, z, radius]. Bystanders, truck, tower, towels, palms are fine to touch. */
const GRASS_KEEP_OUT: Array<[number, number, number]> = [
  [-33.8, -12, 1.1], [-33.8, -33.5, 1.1], [33.9, -31.2, 1.1], [33.9, -34, 1.1], [35.2, -35.5, 1.6],
  [37.8, -24.5, 4.4], [34.05, -15.75, 0.5], [34.2, -12.7, 1.9], [34.2, -8, 1.2], [33.4, -10.2, 0.8],
  [35.2, 2, 1.5], [34.9, 5.4, 1.6], [-33.8, 0, 3.0], [-35.3, 5.2, 1.2], [-33.4, 3.2, 1.0],
  [-36.8, 26.5, 3.4], [-37.2, 21.6, 1.6],
];

/** Clump centres: [x, z, spread, tufts, size] */
const GRASS_CLUMPS: Array<[number, number, number, number, number]> = [
  // East flank
  [34.6, -17.2, 0.55, 5, 0.85], [36.6, -10, 1.1, 10, 1], [38.4, -11.9, 0.9, 8, 1.05], [35.6, -5.6, 0.9, 8, 0.95], [34.1, -4.4, 0.7, 6, 0.8],
  [36.9, 0.2, 0.8, 7, 1], [33.9, 8.6, 0.8, 8, 0.85], [36.3, 9.4, 1.2, 12, 1.05], [38.6, 7.2, 0.8, 7, 1], [34.7, 13.4, 1.1, 12, 0.95], [37.2, 16.2, 1.2, 10, 1],
  [34.2, 18.7, 0.9, 8, 0.8], [37.4, 20.6, 0.8, 7, 0.9], [35.4, -37.8, 0.8, 7, 0.95], [39.1, -41.3, 1, 8, 1.05], [34.4, -41.2, 0.9, 9, 0.85],
  [35.1, -46.8, 0.9, 9, 0.95], [34.2, -52.7, 0.8, 8, 0.85], [35.2, -59.4, 1, 10, 1], [34.6, -64.9, 0.9, 9, 0.9], [37.4, -68.2, 1, 9, 1.1],
  // Inland edge along the fence
  [30.4, -69.6, 1.1, 11, 1], [22.6, -70.2, 1.1, 10, 1.05], [13.6, -69.7, 1.1, 10, 0.95], [6.2, -70, 1.2, 12, 1.05], [-1.2, -70.4, 1.1, 10, 1],
  [-9.6, -69.9, 1.2, 12, 1.05], [-18.2, -70.1, 1.2, 12, 1], [-27.4, -69.7, 1.2, 12, 1.05], [-34.8, -70, 1.2, 11, 1.1], [9.4, -65.9, 0.6, 6, 0.7],
  [-10.2, -65.8, 0.7, 7, 0.75], [20.8, -65.9, 0.7, 7, 0.75], [-20.6, -65.8, 0.6, 5, 0.7],
  // West flank
  [-34.4, -62.3, 0.9, 9, 0.9], [-34.8, -55.8, 1, 10, 0.95], [-34.2, -49.6, 0.8, 8, 0.85], [-35.4, -43.2, 1, 9, 1], [-38.7, -36.8, 1, 9, 1.05],
  [-34.5, -37.6, 0.8, 8, 0.85], [-35, -28.4, 1.1, 11, 0.95], [-34.1, -22.8, 0.8, 8, 0.8], [-36.2, -18.4, 1.2, 10, 1], [-38.6, -10.8, 1, 8, 1.05],
  [-34.5, -7, 0.8, 8, 0.85], [-36.9, -4.4, 0.9, 7, 1], [-36.6, 3.4, 0.9, 7, 1], [-34.2, 7, 0.8, 8, 0.85], [-38.4, 8.4, 0.9, 8, 1.05],
  [-35.2, 11.6, 1.1, 12, 0.95], [-34, 16.4, 0.8, 8, 0.85], [-40.4, 16.2, 1.1, 9, 1],
  // Beach side: sparse and low, the view to the water stays open
  [31.3, 23.1, 0.45, 5, 0.6], [21.6, 23, 0.5, 5, 0.55], [14.2, 23.05, 0.45, 4, 0.5], [-8.6, 23.05, 0.5, 5, 0.5], [-14.8, 23.1, 0.5, 5, 0.55], [-30.6, 23.1, 0.4, 4, 0.6],
];

// ---------------------------------------------------------------------------------------------------------
// Ground cover geometry
// ---------------------------------------------------------------------------------------------------------

/** One tuft of dune grass: arching, tapering, slightly folded blades plus a few seed stalks. */
function buildGrassTuft(blades: number, segments: number): THREE.BufferGeometry {
  const rand = createRandom(99);
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const bend: number[] = [];
  const idx: number[] = [];
  const base = new THREE.Color(0x6b5a35);
  const green = new THREE.Color(0x71753f);
  const straw = new THREE.Color(0xa98f55);
  const c = new THREE.Color();
  for (let b = 0; b < blades; b++) {
    const seed = b % 9 === 8;
    const az = b * 2.399963 + rand() * 0.6;
    const out = 0.015 + 0.075 * Math.sqrt(rand());
    const length = (seed ? 0.74 : 0.34 + rand() * 0.42) * (0.9 + rand() * 0.2);
    const tilt = seed ? 0.05 + rand() * 0.16 : 0.1 + rand() * 0.5;
    const arch = seed ? 0.25 : 0.7 + rand() * 1.35;
    const width = seed ? 0.0035 : 0.0058 + rand() * 0.0034;
    const twist = az + (rand() - 0.5) * 1.6;
    const sx = Math.cos(twist + HALF_PI);
    const sz = Math.sin(twist + HALF_PI);
    let x = Math.cos(az) * out;
    let z = Math.sin(az) * out;
    let y = -0.03;
    const dry = rand();
    const first = pos.length / 3;
    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      const angle = tilt + arch * t * t;
      let w = width * (1 - Math.pow(t, 1.7) * 0.92);
      if (seed && t > 0.66) w = 0.0085 * Math.sin(((t - 0.66) / 0.34) * Math.PI * 0.86 + 0.25);
      const nx = -Math.cos(az) * Math.cos(angle);
      const nz = -Math.sin(az) * Math.cos(angle);
      const ny = Math.sin(angle) + 0.35;
      c.copy(base).lerp(green, smooth5(t * 2.4)).lerp(straw, seed ? 0.8 : dry * 0.55 + t * t * 0.4).multiplyScalar(0.55 + 0.5 * Math.min(1, t * 2.2));
      for (const side of s === segments ? [0] : [-1, 1]) {
        pos.push(x + sx * w * side, y, z + sz * w * side);
        // Normals fan out across the blade, so it shades as a folded leaf rather than a flat strip
        nrm.push(nx + sx * side * 0.75, ny, nz + sz * side * 0.75);
        col.push(c.r, c.g, c.b);
        bend.push(t * t * length);
      }
      const stepLen = length / segments;
      x += Math.cos(az) * Math.sin(angle) * stepLen;
      z += Math.sin(az) * Math.sin(angle) * stepLen;
      y += Math.cos(angle) * stepLen;
    }
    for (let s = 0; s < segments; s++) {
      const a = first + s * 2;
      if (s === segments - 1) idx.push(a, a + 1, a + 2);
      else idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aBend', new THREE.Float32BufferAttribute(bend, 1));
  geo.setIndex(idx);
  geo.normalizeNormals();
  return geo;
}

interface Overlay {
  pos: number[];
  nrm: number[];
  uv: number[];
  col: number[];
  idx: number[];
}

const newOverlay = (): Overlay => ({ pos: [], nrm: [], uv: [], col: [], idx: [] });

function overlayGeometry(o: Overlay): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(o.uv, 2));
  if (o.col.length) geo.setAttribute('color', new THREE.Float32BufferAttribute(o.col, 4));
  geo.setIndex(o.idx);
  if (o.nrm.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(o.nrm, 3));
  else geo.computeVertexNormals();
  return geo;
}

/** Point on the rounded deck outline at arc length s, offset outwards by d. */
function rimPoint(s: number, d: number): [number, number] {
  const hx = DECK_HALF_X - DECK_CORNER;
  const hz = DECK_HALF_Z - DECK_CORNER;
  const arc = HALF_PI * DECK_CORNER;
  const legs = [2 * hz, arc, 2 * hx, arc, 2 * hz, arc, 2 * hx, arc];
  let rest = s;
  let i = 0;
  while (i < 7 && rest > legs[i]) rest -= legs[i++];
  const r = DECK_CORNER + d;
  const corner = (cx: number, cz: number, a0: number): [number, number] => {
    const a = a0 + rest / DECK_CORNER;
    return [cx + Math.cos(a) * r, cz + DECK_CENTER_Z + Math.sin(a) * r];
  };
  switch (i) {
    case 0: return [hx + r, DECK_CENTER_Z - hz + rest];
    case 1: return corner(hx, hz, 0);
    case 2: return [hx - rest, DECK_CENTER_Z + hz + r];
    case 3: return corner(-hx, hz, HALF_PI);
    case 4: return [-hx - r, DECK_CENTER_Z + hz - rest];
    case 5: return corner(-hx, -hz, Math.PI);
    case 6: return [-hx + rest, DECK_CENTER_Z - hz - r];
    default: return corner(hx, -hz, Math.PI * 1.5);
  }
}

/** Sand creeping over the rim in tongues, plus the mounds that seat the props. Alpha carries the coverage. */
function buildDrifts(mounds: PropKit['mounds'], step: number, across: number): THREE.BufferGeometry {
  const o = newOverlay();
  const count = Math.round(RIM_LENGTH / step);
  for (let i = 0; i <= count; i++) {
    const s = ((i % count) / count) * RIM_LENGTH;
    const profile = driftProfile(s);
    for (let j = 0; j <= across; j++) {
      const d = lerp(-profile.reach, profile.outer, j / across);
      const [x, z] = rimPoint(s, d);
      o.pos.push(x, groundY(x, z) + driftHeight(x, z, d, profile), z);
      o.uv.push(x / 6, z / 6);
      const inner = smooth5((d + profile.reach) / (profile.reach * 0.7 + 0.12));
      const outer = smooth5((profile.outer - d) / 0.9);
      o.col.push(1, 1, 1, Math.min(inner, outer));
      if (i < count && j < across) {
        const a = i * (across + 1) + j;
        const b = a + across + 1;
        o.idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  for (const [mx, mz, radius, height] of mounds) {
    const rings = 3;
    const spokes = 11;
    const first = o.pos.length / 3;
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      for (let a = 0; a < (r === 0 ? 1 : spokes); a++) {
        const ang = (a / spokes) * Math.PI * 2;
        const rr = radius * t * (0.78 + 0.5 * noise2(Math.cos(ang) * 1.5 + mx * 3, Math.sin(ang) * 1.5 + mz * 3));
        // Stretched downwind (inland)
        const x = mx + Math.cos(ang) * rr;
        const z = mz + Math.sin(ang) * rr * 1.2 - rr * 0.12;
        const fall = 0.5 + 0.5 * Math.cos(Math.PI * t);
        o.pos.push(x, sandY(x, z) + 0.004 + height * fall, z);
        o.uv.push(x / 6, z / 6);
        // Never spill onto the concrete further than the drift does
        o.col.push(1, 1, 1, smooth5((1 - t) * 1.9) * smooth5((deckDistance(x, z) + 0.7) / 0.6));
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let a = 0; a < spokes; a++) {
        const n = (a + 1) % spokes;
        const outer = first + 1 + r * spokes;
        if (r === 0) o.idx.push(first, outer + n, outer + a);
        else {
          const inner = outer - spokes;
          o.idx.push(inner + a, inner + n, outer + a, outer + a, inner + n, outer + n);
        }
      }
    }
  }
  return overlayGeometry(o);
}

function buildTracks(): THREE.BufferGeometry {
  const o = newOverlay();
  const rand = createRandom(31);
  const LIFT = 0.007;
  const push = (x: number, z: number, u: number, v: number): number => {
    o.pos.push(x, sandY(x, z) + LIFT, z);
    o.uv.push(u, v);
    return o.pos.length / 3 - 1;
  };
  const strip = (pts: THREE.Vector3[], width: number, u0: number, u1: number, tile: number): void => {
    let len = 0;
    let last: [number, number] | null = null;
    pts.forEach((p, i) => {
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, pts.length - 1)];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = -(b.z - a.z) / l;
      const nz = (b.x - a.x) / l;
      if (i) len += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      const left = push(p.x + nx * width * 0.5, p.z + nz * width * 0.5, u0, len / tile);
      const right = push(p.x - nx * width * 0.5, p.z - nz * width * 0.5, u1, len / tile);
      if (last) o.idx.push(last[0], left, last[1], last[1], left, right);
      last = [left, right];
    });
  };
  const steps = (pts: readonly (readonly [number, number])[], shoe: boolean): void => {
    const path = curve(pts.map((p) => [p[0], 0, p[1]] as Vec3), 60);
    let need = 0.2;
    let foot = 1;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const seg = a.distanceTo(b);
      const dx = (b.x - a.x) / seg;
      const dz = (b.z - a.z) / seg;
      while (need < seg) {
        const w = 0.062;
        const h = 0.15;
        const off = foot * 0.085 + (rand() - 0.5) * 0.03;
        const cx = a.x + dx * need - dz * off;
        const cz = a.z + dz * need + dx * off;
        const turn = foot * 0.13 + (rand() - 0.5) * 0.14;
        const fx = dx * Math.cos(turn) - dz * Math.sin(turn);
        const fz = dz * Math.cos(turn) + dx * Math.sin(turn);
        const left = shoe ? 0.752 : 0.502;
        const right = shoe ? 0.998 : 0.748;
        const [uL, uR] = foot > 0 ? [left, right] : [right, left];
        if (deckDistance(cx, cz) > 0.25) {
          // Toes sit at the top of the texture (v = 1)
          const q = [
            push(cx - fx * h + fz * w, cz - fz * h - fx * w, uL, 0.502),
            push(cx - fx * h - fz * w, cz - fz * h + fx * w, uR, 0.502),
            push(cx + fx * h - fz * w, cz + fz * h + fx * w, uR, 0.998),
            push(cx + fx * h + fz * w, cz + fz * h - fx * w, uL, 0.998),
          ];
          o.idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
        }
        foot = -foot;
        need += 0.62 + (rand() - 0.5) * 0.12;
      }
      need -= seg;
    }
  };

  // Lifeguard truck along the upper beach
  for (const side of [-0.78, 0.78]) {
    const pts = curve([[-33, 0, 29.3], [-22, 0, 27], [-4, 0, 26.2], [14, 0, 26.35], [34, 0, 26.2], [52, 0, 25], [70, 0, 24.2]], 130);
    const shifted = pts.map((p, i) => {
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, pts.length - 1)];
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      return v3(p.x - ((b.z - a.z) / l) * side, 0, p.z + ((b.x - a.x) / l) * side);
    });
    strip(shifted, 0.26, 0, 0.25, 1.15);
  }
  // Cruisers rolled in from the flank to the rack
  strip(curve([[46, 0, 9], [41.5, 0, 0.5], [37.6, 0, -6.6], [36.3, 0, -10.6], [35.3, 0, -12.15]], 60), 0.075, 0.25, 0.3125, 1.1);
  strip(curve([[47, 0, 8], [42.6, 0, -1.5], [38.2, 0, -8.6], [36.6, 0, -12.8], [35.5, 0, -14]], 60), 0.075, 0.25, 0.3125, 1.1);

  steps([[24.8, 22.4], [25.2, 25.2], [27.5, 27.4]], false);
  steps([[27.2, 22.4], [27.7, 23.1], [29.3, 25.4], [30.5, 27.6]], false);
  steps([[31.8, 22.8], [30.6, 23.2], [30.2, 25.6], [28.8, 27.4]], false);
  steps([[-20.7, 22.4], [-20.8, 25.4], [-19.2, 27.4]], false);
  steps([[-22.2, 22.4], [-22.2, 25.1], [-24.8, 27.2]], false);
  steps([[-29.7, 22.4], [-31.4, 23.6], [-34.4, 24.2]], true);
  steps([[7.4, 22.3], [6.2, 24.4], [8.2, 27.2]], false);
  steps([[-4.6, 27.4], [-5.6, 24.6], [-3.4, 22.3]], false);
  steps([[32.3, -5.9], [35.2, -4.2], [36.2, 0.6], [37.2, 6.2], [40.4, 13.5]], true);
  steps([[32.3, 3.4], [33.6, 3.6], [36.8, 4.1]], false);
  steps([[33, -16.6], [35.2, -17.4], [36.2, -20.4]], true);
  steps([[-32.3, -3.8], [-34.7, -3.4], [-35.3, 0.8], [-34.6, 4.7], [-32.3, 5.3]], true);
  steps([[-32.3, 12.8], [-35.5, 14.8], [-37.2, 18.8]], false);
  steps([[-5, -64.4], [-7.4, -66.4]], true);
  steps([[3, -66.4], [3.4, -64.3]], true);
  steps([[-4.9, -68.9], [-5.2, -71.8], [-7.6, -76.4]], true);
  steps([[17, -68.9], [16.6, -71.6], [18.4, -76.8]], true);
  return overlayGeometry(o);
}

// ---------------------------------------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------------------------------------

/**
 * Dissolves props that are close to the camera or stand between it and the skater. Dithered, so it
 * needs no sorting; the shadow pass has its own material and stays complete.
 */
const CLEAR_VIEW = /* glsl */ `#include <clipping_planes_fragment>
  {
    vec3 toPixel = -vViewPosition;
    float solid = smoothstep(0.9, 2.0, length(toPixel));
    vec3 toSkater = (viewMatrix * vec4(uSkater, 1.0)).xyz;
    // 0 at the camera, 1 at the skater
    float along = dot(toPixel, toSkater) / dot(toSkater, toSkater);
    if (along > 0.0 && along < 0.98) {
      float aside = length(toPixel / along - toSkater);
      solid = min(solid, max(smoothstep(1.05, 1.6, aside), smoothstep(0.9, 0.98, along)));
    }
    if (solid < 1.0 && solid <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
  }`;

export class PacificaDressing {
  private readonly root = new THREE.Group();
  private readonly time = { value: 0 };
  /** Middle of the skater's body. */
  private readonly skater = { value: new THREE.Vector3(0, 0.95, 0) };
  private readonly disposables: Array<{ dispose(): void }> = [];
  private quality: Quality = 'high';
  private enabled = false;
  private built = false;
  private disposed = false;

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'PacificaDressing';
    this.scene.add(this.root);
  }

  /** Builds on the first call after the park has loaded: the drifts borrow the park's own sand textures. */
  public setEnabled(enabled: boolean): void {
    if (this.disposed || enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) this.build();
    else this.clear();
  }

  public setQuality(quality: Quality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    if (this.built) {
      this.clear();
      this.build();
    }
  }

  public update(dt: number, skaterPosition: THREE.Vector3): void {
    if (!this.built) return;
    this.time.value = (this.time.value + dt) % 3600;
    this.skater.value.copy(skaterPosition);
    this.skater.value.y += 0.95;
  }

  private keepViewClear(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.uSkater = this.skater;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSkater;')
      .replace('#include <clipping_planes_fragment>', CLEAR_VIEW);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.enabled = false;
    this.disposed = true;
    this.root.removeFromParent();
  }

  private clear(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.root.clear();
    this.built = false;
  }

  private own<T extends { dispose(): void }>(item: T): T {
    this.disposables.push(item);
    return item;
  }

  private build(): void {
    this.built = true;
    const q = this.quality;
    const kit = new PropKit(q === 'high' ? 1 : 0.55, q === 'low');
    layoutProps(kit, q);

    const concrete = this.own(concreteTexture());
    const wood = this.own(woodTexture());
    this.addProps('Concrete', kit.concrete, { map: concrete, bumpMap: concrete, bumpScale: 1.1, roughness: 0.9 });
    this.addProps('Wood', kit.wood, { map: wood, bumpMap: wood, bumpScale: 1.4, roughness: 0.84 });
    const print = this.own(printTexture(q === 'high' ? 1024 : 512));
    this.addProps('Print', kit.print, { map: print }, true);
    this.addProps('Hard', kit.hard, {}, true);
    if (q === 'low') return;

    const weave = this.own(weaveTexture());
    this.addProps('Fabric', kit.fabric, { map: weave, bumpMap: weave, bumpScale: 0.7, roughness: 0.93, side: THREE.DoubleSide });
    this.addGrass(q === 'high');
    this.addDrifts(kit.mounds, concrete);
    this.addTracks();
  }

  private addProps(name: string, batch: Batch, params: THREE.MeshStandardMaterialParameters, perVertexSurface = false): void {
    const geometry = batch.build(perVertexSurface);
    if (!geometry) return;
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, envMapIntensity: 0.55, ...params });
    if (perVertexSurface) {
      material.metalness = 1;
      material.roughness = 1;
    }
    material.customProgramCacheKey = () => `pacifica_dressing_${perVertexSurface ? 'surface' : 'prop'}_v2`;
    material.onBeforeCompile = (shader) => {
      this.keepViewClear(shader);
      if (!perVertexSurface) return;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aSurface;\nvarying vec2 vSurface;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurface = aSurface;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vSurface;')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vSurface.x;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vSurface.y;');
    };
    const mesh = new THREE.Mesh(this.own(geometry), this.own(material));
    mesh.name = `PacificaDressing_${name}`;
    mesh.castShadow = this.quality !== 'low';
    mesh.onBeforeShadow = () => geometry.setDrawRange(0, geometry.userData.shadowCount as number);
    mesh.onAfterShadow = () => geometry.setDrawRange(0, Infinity);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.root.add(mesh);
  }

  private addGrass(high: boolean): void {
    const rand = createRandom(1234);
    const spots: Array<[number, number, number]> = [];
    for (const [cx, cz, spread, count, size] of GRASS_CLUMPS) {
      for (let i = 0; i < Math.ceil(count * (high ? 0.86 : 0.5)); i++) {
        const a = i * 2.399963 + rand() * 0.9;
        const r = spread * Math.pow((i + 0.15) / count, 0.75) * (0.7 + rand() * 0.6);
        const x = cx + Math.cos(a) * r;
        const z = cz + Math.sin(a) * r;
        const s = size * lerp(1.25, 0.5, r / (spread * 1.3)) * (0.75 + rand() * 0.45);
        // Blades arch out by up to about half a metre at full size
        if (reachDistance(x, z) < 0.3 + 0.45 * s) continue;
        if (GRASS_KEEP_OUT.some(([kx, kz, kr]) => Math.hypot(x - kx, z - kz) < kr)) continue;
        if (z < -66.6 && z > -68.7 && Math.abs(x) < 30.8) continue;
        spots.push([x, z, s]);
      }
    }
    const geometry = this.own(buildGrassTuft(high ? 16 : 13, 3));
    const material = this.own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, envMapIntensity: 0.5, side: THREE.DoubleSide }));
    material.customProgramCacheKey = () => 'pacifica_dressing_grass_v3';
    material.onBeforeCompile = (shader) => {
      this.keepViewClear(shader);
      shader.uniforms.uTime = this.time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aBend;\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
          vec2 root = instanceMatrix[3].xz;
          float gust = 0.55 + 0.45 * sin(uTime * 0.7 - root.x * 0.16 + root.y * 0.22);
          float flutter = sin(uTime * 3.1 + root.x * 2.7 + root.y * 1.9 + position.x * 21.0 + position.z * 17.0);
          vec3 wind = vec3(0.05, 0.0, -0.2) * gust + vec3(0.035, 0.0, 0.028) * flutter * gust;
          transformed += transpose(mat3(instanceMatrix)) * wind * aBend / dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz);`
        );
      // Thin blades let the low sun through; scales with the key light, so nothing glows at night
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          reflectedLight.directDiffuse += diffuseColor.rgb * RECIPROCAL_PI * directionalLights[0].color
            * (0.12 + 0.55 * saturate(dot(-normal, directionalLights[0].direction)));
        #endif`
      );
    };
    const mesh = new THREE.InstancedMesh(geometry, material, spots.length);
    mesh.name = 'PacificaDressing_Grass';
    const m = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const tint = new THREE.Color();
    spots.forEach(([x, z, s], i) => {
      euler.set((rand() - 0.5) * 0.22, rand() * Math.PI * 2, (rand() - 0.5) * 0.22);
      m.compose(v3(x, sandY(x, z), z), quat.setFromEuler(euler), v3(s, s * (0.88 + rand() * 0.24), s));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, tint.setHSL(0.11 + rand() * 0.05, 0.14, 0.78 + rand() * 0.16));
    });
    mesh.computeBoundingSphere();
    mesh.receiveShadow = true;
    this.own(mesh);
    this.root.add(mesh);
  }

  private addDrifts(mounds: PropKit['mounds'], grain: THREE.Texture): void {
    const high = this.quality === 'high';
    const geometry = this.own(buildDrifts(mounds, high ? 0.8 : 1.1, high ? 8 : 6));
    const material = this.own(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, envMapIntensity: 0.5, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
    );
    const sand = this.findParkSand();
    if (sand?.map) {
      // Clones share the GPU copy, so this costs nothing and can be freed independently of the park
      material.map = this.own(sand.map.clone());
      material.color.copy(sand.color);
      if (sand.normalMap) {
        material.normalMap = this.own(sand.normalMap.clone());
        material.normalScale.copy(sand.normalScale);
      }
    } else {
      material.color.setHex(0xc59c63);
    }
    material.customProgramCacheKey = () => 'pacifica_dressing_drift_v1';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uGrain = { value: grain };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround;\nuniform sampler2D uGrain;')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `#include <color_fragment>
          // Coverage breaks up into streaks and grains instead of fading out evenly
          float cover = vColor.a;
          float streak = texture2D(uGrain, vGround * vec2(0.55, 0.31)).g;
          float speck = texture2D(uGrain, vGround * 2.3).g;
          float threshold = clamp((streak * 0.65 + speck * 0.35 - 0.42) * 2.0, 0.0, 1.0);
          diffuseColor.a = smoothstep(threshold - 0.22, threshold + 0.22, cover * 1.5) * smoothstep(0.0, 0.12, cover);`
        );
    };
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'PacificaDressing_Drifts';
    // The park sand changes colour with the time of day
    if (sand?.map) mesh.onBeforeRender = () => material.color.copy(sand.color);
    mesh.receiveShadow = true;
    mesh.renderOrder = -2;
    this.root.add(mesh);
  }

  private addTracks(): void {
    const { map, normal } = trackTextures();
    const material = this.own(
      new THREE.MeshStandardMaterial({
        map: this.own(map), normalMap: this.own(normal), normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.95, envMapIntensity: 0.5, transparent: true, opacity: 0.72, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      })
    );
    const mesh = new THREE.Mesh(this.own(buildTracks()), material);
    mesh.name = 'PacificaDressing_Tracks';
    const sand = this.findParkSand();
    if (sand) {
      mesh.onBeforeRender = () => {
        const tint = sand.userData.moodTint as THREE.Color | undefined;
        if (tint) material.color.copy(tint);
      };
    }
    mesh.receiveShadow = true;
    mesh.renderOrder = -1;
    this.root.add(mesh);
  }

  private findParkSand(): THREE.MeshStandardMaterial | null {
    let found: THREE.MeshStandardMaterial | null = null;
    this.scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (found || !mat) return;
      for (const m of Array.isArray(mat) ? mat : [mat]) {
        if (m.name === 'Pacifica_Beach_Sand') found = m as THREE.MeshStandardMaterial;
      }
    });
    return found;
  }
}
