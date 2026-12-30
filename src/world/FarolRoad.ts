/**
 * FarolRoad: single source of the Estrada do Farol centreline (park `nazare_farol`).
 *
 * The level is designed in ROAD coordinates and bent into the world at the end:
 *   s = metres along the centreline (same numbers as the old straight road's z; -114 = top, 20 = plaza)
 *   d = metres sideways from the centreline, positive = +X side (hillside / skater's left going down)
 *
 * For s >= 20 the mapping is the identity (x = d, z = s): plaza, fort and pool never move.
 * For |d| <= 20 it is a Frenet warp (centreline + d * normal). Beyond that only x shifts, so the far
 * cliffs do not fold over themselves.
 *
 * scripts/generate_nazare_farol.py holds the same numbers (ROAD_BENDS, ROAD_GRADES, ...).
 * `node scripts/check_farol_road.mjs` compares the two.
 */

export interface RoadPoint {
  x: number;
  z: number;
  /** Game heading (radians, forward = (-sin h, -cos h)) of a skater rolling straight downhill here. */
  heading: number;
}

export interface RoadCoord {
  s: number;
  d: number;
}

/** [sStart, sEnd, change of direction in radians]; + turns towards +X (skater's left). */
const ROAD_BENDS: ReadonlyArray<readonly [number, number, number]> = [
  [-101.0, -71.0, -0.42],
  [-70.5, -10.5, 0.84],
  [-10.5, 19.5, -0.42],
];

/** Grade (drop per metre) at the very top, then [sStart, sEnd, new grade] blends going down. */
const ROAD_GRADE_TOP = 0.06;
const ROAD_GRADES: ReadonlyArray<readonly [number, number, number]> = [
  [-108.0, -94.0, 0.305], // drop in
  [-67.0, -58.0, 0.2], // mid slope: truck jump + sky-deck
  [-44.0, -37.0, 0.06], // breather with the rollers
  [-22.0, -14.0, 0.305], // second pitch: rescue gap
  [6.0, 20.0, 0.0855274508], // run-out, meets the untouched plaza approach
];
const ROAD_END_Y = 0.5053159884;

const FRENET_LIMIT = 20.0;
/** Banking: cross slope = BANK_GAIN * curvature near the middle, levelling off to the sides. */
const BANK_GAIN = 2.9;
const BANK_HALF = 7.5;

export const FAROL_ROAD = {
  /** Uphill end of the terrain. */
  sTop: -114.0,
  /** Player spawn. */
  sSpawn: -106.0,
  /** From here on the road is straight and identical to world coordinates. */
  sEnd: 20.0,
  /** Asphalt half width. */
  halfWidth: 6.0,
  /** Half width of the skateable corridor above the plaza. */
  corridorHalfWidth: 10.3,
} as const;

/** Obstacle positions in road coordinates, shared by gameplay detectors (mirrors the generator specs). */
export const FAROL_FEATURES = {
  truck: { d: 2.35, plankS0: -57.35, cabRampS0: -51.65, cabDeckS0: -48.75, cabDeckS1: -47.65, exitS: -45.2 },
  rescueGap: { d: -2.65, takeoffS0: -19.5, takeoffS1: -15.5, landingS0: -8.0, landingS1: -2.0 },
  skyDeck: { d0: -9.6, d1: -6.6, entryS: -66.5, deckS0: -60.5, deckS1: -48.0, exitS: -42.5 },
  speedTrap: { d: 6.15, s: 7.0, screenAboveRoad: 2.55 },
  rollers: { s0: -40.75, s1: -21.25 },
  arch: { s: -28.0 },
} as const;

function smooth3(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

/** Integral of smooth3 from -infinity to t. */
function smooth3Integral(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 0.5 + (t - 1);
  return t * t * t * (1 - 0.5 * t);
}

/**
 * Built lips that may throw a fast skater into the air, as [s0, s1, d0, d1]. The heightfield also has sloped
 * skirts beside these ramps that have no visible geometry; those must not launch anybody.
 */
const FAROL_LAUNCH_ZONES: ReadonlyArray<readonly [number, number, number, number]> = [
  [-90.0, -82.0, -8.3, -5.5], // upper van funbox
  [-60.5, -42.0, -9.6, -6.6], // sky-deck
  [-49.5, -46.6, 1.1, 3.6], // cab roof
  [-40.8, -31.5, 5.5, 8.5], // mid van funbox
  [-40.75, -20.5, -4.6, 4.6], // rollers
  [-16.5, -14.8, -3.9, -1.4], // rescue gap takeoff
  [11.0, 19.5, -8.5, -5.6], // lower van funbox
];

export function isFarolLaunchZone(s: number, d: number): boolean {
  return FAROL_LAUNCH_ZONES.some(([s0, s1, d0, d1]) => s >= s0 && s <= s1 && d >= d0 && d <= d1);
}

/** Direction of the road relative to +Z, radians; positive = towards +X. */
export function roadDirection(s: number): number {
  let th = 0;
  for (const [a, b, turn] of ROAD_BENDS) th += turn * smooth3((s - a) / (b - a));
  return th;
}

/** d(direction)/ds, 1/m. */
export function roadCurvature(s: number): number {
  let k = 0;
  for (const [a, b, turn] of ROAD_BENDS) {
    const t = (s - a) / (b - a);
    if (t > 0 && t < 1) k += (turn * 6 * t * (1 - t)) / (b - a);
  }
  return k;
}

// Centreline table, integrated uphill from the fixed point (0, 20) with Simpson's rule.
const TABLE_STEP = 0.25;
const TABLE_N = Math.round((FAROL_ROAD.sEnd - FAROL_ROAD.sTop) / TABLE_STEP);
const tableX = new Float64Array(TABLE_N + 1);
const tableZ = new Float64Array(TABLE_N + 1);
{
  const h = TABLE_STEP;
  let x = 0;
  let z = FAROL_ROAD.sEnd;
  tableX[0] = x;
  tableZ[0] = z;
  for (let i = 0; i < TABLE_N; i++) {
    const s = FAROL_ROAD.sEnd - i * h;
    const a = roadDirection(s);
    const m = roadDirection(s - h / 2);
    const b = roadDirection(s - h);
    x -= (h / 6) * (Math.sin(a) + 4 * Math.sin(m) + Math.sin(b));
    z -= (h / 6) * (Math.cos(a) + 4 * Math.cos(m) + Math.cos(b));
    tableX[i + 1] = x;
    tableZ[i + 1] = z;
  }
}

// Scratch results of centre(): module level, so the hot path allocates nothing.
let cx = 0;
let cz = 0;
let cSin = 0;
let cCos = 1;

/** Centreline position and direction at s < sEnd. */
function centre(s: number): void {
  const th = roadDirection(s);
  cSin = Math.sin(th);
  cCos = Math.cos(th);
  if (s <= FAROL_ROAD.sTop) {
    const e = s - FAROL_ROAD.sTop;
    cx = tableX[TABLE_N] + e * cSin;
    cz = tableZ[TABLE_N] + e * cCos;
    return;
  }
  // Second-order step from the nearest table entry (error < 1e-4 mm at 0.125 m)
  const i = Math.max(0, Math.min(TABLE_N, Math.round((FAROL_ROAD.sEnd - s) / TABLE_STEP)));
  const e = s - (FAROL_ROAD.sEnd - i * TABLE_STEP);
  const mid = roadDirection(s - e / 2);
  cx = tableX[i] + e * Math.sin(mid);
  cz = tableZ[i] + e * Math.cos(mid);
}

/** Road (s, d) to world (x, z) plus the downhill heading. Pass `out` to avoid allocating. */
export function roadToWorld(
  s: number,
  d: number,
  out: RoadPoint = { x: 0, z: 0, heading: 0 }
): RoadPoint {
  if (s >= FAROL_ROAD.sEnd) {
    out.x = d;
    out.z = s;
    out.heading = Math.PI;
    return out;
  }
  centre(s);
  const dn = d > FRENET_LIMIT ? FRENET_LIMIT : d < -FRENET_LIMIT ? -FRENET_LIMIT : d;
  out.x = cx + dn * cCos + (d - dn);
  out.z = cz - dn * cSin;
  out.heading = Math.PI + Math.atan2(cSin, cCos);
  return out;
}

/** World (x, z) to road (s, d). Exact inverse of roadToWorld. Pass `out` to avoid allocating. */
export function worldToRoad(x: number, z: number, out: RoadCoord = { s: 0, d: 0 }): RoadCoord {
  if (z >= FAROL_ROAD.sEnd) {
    out.s = z;
    out.d = x;
    return out;
  }
  let s = z;
  let d = 0;
  for (let i = 0; i < 12; i++) {
    centre(s);
    const along = (x - cx) * cSin + (z - cz) * cCos;
    d = (x - cx) * cCos - (z - cz) * cSin;
    const step = along / Math.max(0.35, 1 - roadCurvature(s) * d);
    s += step;
    if (Math.abs(step) < 1e-6) break;
  }
  if (d > FRENET_LIMIT || d < -FRENET_LIMIT) {
    // Outside the Frenet band only x is shifted: solve z for s, then read d off x
    const dn = d > 0 ? FRENET_LIMIT : -FRENET_LIMIT;
    for (let i = 0; i < 12; i++) {
      centre(s);
      const step = (z - (cz - dn * cSin)) / (cCos * Math.max(0.35, 1 - roadCurvature(s) * dn));
      s += step;
      if (Math.abs(step) < 1e-6) break;
    }
    centre(s);
    d = dn + (x - cx - dn * cCos);
  }
  out.s = s;
  out.d = d;
  return out;
}

/** Height of the bare road centreline at s (no crown, bank, rollers or ramps). Valid for s <= 20. */
export function roadGradeY(s: number): number {
  let g0 = ROAD_GRADE_TOP;
  let drop = ROAD_GRADE_TOP * (FAROL_ROAD.sEnd - s);
  for (const [a, b, g] of ROAD_GRADES) {
    const len = b - a;
    drop +=
      (g - g0) *
      len *
      (smooth3Integral((FAROL_ROAD.sEnd - a) / len) - smooth3Integral((s - a) / len));
    g0 = g;
  }
  return ROAD_END_Y + drop;
}

/** Extra height from banking at (s, d); outside of the bend is higher. */
export function roadBankY(s: number, d: number): number {
  if (s >= FAROL_ROAD.sEnd) return 0;
  return -BANK_GAIN * roadCurvature(s) * BANK_HALF * Math.tanh(d / BANK_HALF) * bankFade(d);
}

function bankFade(d: number): number {
  return 1 - smooth3((Math.abs(d) - 20) / 25);
}
