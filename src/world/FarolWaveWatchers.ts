import * as THREE from 'three';
import {
  acquireFarolPeopleModels,
  angleDelta,
  FarolContactShadows,
  FarolPerson,
  FarolPersonLook,
} from './FarolPeople';
import { registerAbsent } from '../render/prewarm';
import { roadDirection, roadToWorld, worldToRoad } from './FarolRoad';

/**
 * Visitors who have come to see the waves of Nazaré. Couples, friends and a father with his child stroll down the
 * seaward edge of Estrada do Farol, stop where the sea opens up, point at the breakers, take pictures and end up
 * at the lookout before the plaza. Two more groups stand at the railings all day.
 *
 * Everybody keeps to the lane between the skaters' line and the ramps, sees the skater coming and moves over.
 * Somebody who has finished looking goes back to the top of the road only while nobody can see it.
 */

export type FarolWatchersQuality = 'high' | 'medium' | 'low';

export interface FarolWaveWatchersOptions {
  scene: THREE.Scene;
  camera: THREE.Camera;
  sampleGroundY: (x: number, z: number) => number;
  quality: FarolWatchersQuality;
}

export interface FarolWaveWatchersUpdate {
  /** Seconds relative to the impact of the burst beside the road, null between bursts */
  burstTime: number | null;
  /** 0..1 from the monster swell cycle */
  swellIntensity: number;
}

export interface FarolWatcherState {
  readonly name: string;
  readonly s: number;
  readonly d: number;
  readonly person: FarolPerson | null;
  readonly startled: number;
}

export interface FarolWaveWatchersHandle {
  group: THREE.Group;
  update: (dt: number, skaterPos: THREE.Vector3, world: FarolWaveWatchersUpdate) => void;
  /** Guides the skater around people; call after `update` while riding. */
  resolveCollision: (pos: THREE.Vector3) => void;
  setQuality: (quality: FarolWatchersQuality) => void;
  /** Read only, for tests */
  people: readonly FarolWatcherState[];
  dispose: () => void;
}

// ---------------------------------------------------------------------------------------------------------------
// Where people may be (road coordinates, d is negative towards the sea)
// ---------------------------------------------------------------------------------------------------------------

/** [s, nearest, furthest] distance from the centre line; clear of ramps, their skirts, flags and markers. */
const LANE: ReadonlyArray<readonly [number, number, number]> = [
  [-112.0, 4.6, 6.0],
  [-105.0, 4.6, 5.9],
  [-103.8, 4.4, 5.05], // azulejo marker
  [-98.0, 4.4, 5.3],
  [-92.5, 4.4, 5.0],
  [-91.0, 4.32, 4.48], // upper van ramp
  [-81.8, 4.32, 4.48],
  [-81.0, 4.32, 4.85], // quarterpipe
  [-72.5, 4.32, 4.95],
  [-71.0, 4.4, 5.35],
  [-68.0, 4.4, 5.2],
  [-66.5, 4.4, 4.85], // sky-deck
  [-42.5, 4.4, 4.85],
  [-41.0, 4.68, 4.95], // rollers and quarterpipe
  [-31.5, 4.68, 4.95],
  [-30.0, 4.68, 5.6],
  [-21.0, 4.68, 5.6],
  [-20.2, 5.12, 5.7], // rescue gap
  [-5.5, 5.12, 5.6],
  [-4.2, 5.1, 5.25], // quarterpipe
  [-1.5, 5.1, 5.25],
  [-0.4, 4.4, 4.95],
  [4.3, 4.4, 4.95],
  [5.4, 4.4, 5.8],
  [8.5, 4.4, 5.6],
  [10.4, 4.32, 4.58], // lower van ramp
  [19.5, 4.32, 4.58],
];

/** From the end of the lane to the lookout, round the finish gantry post (24.9, -7) and the parapet end: [s, d] */
const LAST_BIT: ReadonlyArray<readonly [number, number]> = [
  [19.5, -4.45],
  [22.4, -4.75],
  [24.8, -5.8],
  [25.95, -6.9],
  [26.02, -9.6],
];
const LAST_BIT_LENGTH = LAST_BIT.reduce(
  (sum, p, i) => (i ? sum + Math.hypot(p[0] - LAST_BIT[i - 1][0], p[1] - LAST_BIT[i - 1][1]) : 0),
  0
);
const PATH_START = -110.5;
const LANE_END = 19.5;
const PATH_END = LANE_END + LAST_BIT_LENGTH;
/** Nobody starts on the last bit, which crosses the landing of the lower van ramp, with a skater on his way */
const CROSSING_WAIT = 18.6;

type WaveId = 'near' | 'far';

/** The two big breakers of the wave panorama, seen past the lighthouse and straight out to sea. */
const WAVES: Record<WaveId, { x: number; y: number; z: number }> = {
  near: { x: -29, y: 9, z: 147 },
  far: { x: -130, y: 9, z: 72 },
};

/** Room to stop with a clear view: [s from, s to, nearest, furthest, wave seen from there] */
const STOPS: ReadonlyArray<readonly [number, number, number, number, WaveId]> = [
  [-106.6, -104.6, 5.1, 5.8, 'far'],
  [-23.2, -21.4, 5.0, 5.5, 'near'],
  [-17.6, -13.0, 5.5, 6.0, 'near'],
  [5.8, 7.4, 5.0, 5.7, 'far'],
];

/** Standing room at the lookout for two groups: [s, d] of the first person, the others line up seaward */
const LOOKOUT: ReadonlyArray<readonly [number, number]> = [
  [25.9, -11.7],
  [25.8, -9.6],
];

// ---------------------------------------------------------------------------------------------------------------
// Who is there
// ---------------------------------------------------------------------------------------------------------------

interface MemberSpec {
  look: FarolPersonLook;
  /** Side by side: metres ahead of the group, 0..1 across the lane (1 = sea side) */
  ahead: number;
  across: number;
}

interface GroupSpec {
  name: string;
  /** Shown from this quality up: 0 = low, 1 = medium, 2 = high */
  tier: 0 | 1 | 2;
  pace: number;
  start: number;
  /** Standing groups: own place per member as [s, d] */
  stand?: ReadonlyArray<readonly [number, number]>;
  waves?: ReadonlyArray<WaveId>;
  handInHand?: boolean;
  members: MemberSpec[];
}

const SKIN = { fair: 0xffeadc, light: 0xf6d9c4, olive: 0xdcb394, brown: 0xa9785a };

const GROUPS: readonly GroupSpec[] = [
  {
    name: 'Couple',
    tier: 0,
    pace: 1.08,
    start: -79,
    members: [
      {
        ahead: 0.12,
        across: 0,
        look: {
          sex: 'male', height: 1.84, top: 0xa88530, topAccent: 0x2b3138, pants: 0x3c4452, shoes: 0x2d2824,
          skin: SKIN.light, hair: 0x3a2a1c, padding: 1, hat: 'beanie', hatColor: 0x39434d, hood: true,
          backpack: 0x3a4a42, prop: 'camera',
        },
      },
      {
        ahead: -0.12,
        across: 1,
        look: {
          sex: 'female', height: 1.69, top: 0x7d2f2e, topAccent: 0x7d2f2e, pants: 0x232a35, shoes: 0x3b2f28,
          skin: SKIN.fair, hair: 0x4a2e1c, padding: 1, hat: 'beanie', hatColor: 0xc9bfa6, prop: 'phone',
        },
      },
    ],
  },
  {
    name: 'Solo',
    tier: 0,
    pace: 1.2,
    start: -14,
    members: [
      {
        ahead: 0,
        across: 0.5,
        look: {
          sex: 'female', height: 1.73, top: 0x3f5c55, topAccent: 0x2c403c, pants: 0x4a4238, shoes: 0x23201d,
          skin: SKIN.olive, hair: 0x1c1512, padding: 0.8, hat: 'cap', hatColor: 0x23303d, shortHair: true,
          backpack: 0x54412e, prop: 'camera',
        },
      },
    ],
  },
  {
    name: 'Railing',
    tier: 0,
    pace: 1,
    start: 0,
    stand: [
      [-17.4, -10.0],
      [-16.5, -10.12],
      [-14.9, -10.05],
    ],
    waves: ['near', 'far'],
    members: [
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'male', height: 1.79, top: 0x4d5a63, topAccent: 0x39434b, pants: 0x2a2c30, shoes: 0x18191b,
          skin: SKIN.brown, hair: 0x15110e, padding: 0.9, hat: 'none', hood: true, prop: 'camera',
        },
      },
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'female', height: 1.65, top: 0xb7a98d, topAccent: 0xb7a98d, pants: 0x2f3b4c, shoes: 0x6b5a48,
          skin: SKIN.light, hair: 0x7a5230, padding: 0.8, hat: 'none', prop: 'none',
        },
      },
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'male', height: 1.73, top: 0x2f4660, topAccent: 0x2f4660, pants: 0x55504a, shoes: 0x332b25,
          skin: SKIN.fair, hair: 0x6b4a2a, padding: 0.25, hat: 'cap', hatColor: 0x7a2e2a, prop: 'phone',
        },
      },
    ],
  },
  {
    name: 'Friends',
    tier: 1,
    pace: 1.15,
    start: -50,
    members: [
      {
        ahead: -0.1,
        across: 0,
        look: {
          sex: 'male', height: 1.76, top: 0x8c9499, topAccent: 0x8c9499, pants: 0x252a33, shoes: 0xb9b4a8,
          skin: SKIN.olive, hair: 0x1b1512, padding: 0.2, hat: 'cap', hatColor: 0x1d2c40, prop: 'phone',
        },
      },
      {
        ahead: 0.15,
        across: 1,
        look: {
          sex: 'male', height: 1.87, top: 0x8a4a2c, topAccent: 0x33383d, pants: 0x3b4a3f, shoes: 0x28241f,
          skin: SKIN.fair, hair: 0x8a6236, padding: 1, hat: 'beanie', hatColor: 0x2c4a50, hood: true, prop: 'none',
        },
      },
    ],
  },
  {
    name: 'Family',
    tier: 2,
    pace: 0.92,
    start: -106,
    handInHand: true,
    members: [
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'male', height: 1.8, top: 0x35506b, topAccent: 0x24384c, pants: 0x5a5246, shoes: 0x3a2f27,
          skin: SKIN.light, hair: 0x2a1f18, padding: 0.9, hat: 'beanie', hatColor: 0x8a8f94, hood: true, prop: 'none',
        },
      },
      {
        ahead: 0.05,
        across: 0.85,
        look: {
          sex: 'male', height: 1.21, headScale: 1.24, top: 0xb8942f, topAccent: 0xb8942f, pants: 0x33485c,
          shoes: 0x7d3a33, skin: SKIN.fair, hair: 0x9c7440, padding: 0.9, hat: 'beanie', hatColor: 0x964438,
          hood: true, prop: 'none',
        },
      },
    ],
  },
  {
    name: 'Village',
    tier: 2,
    pace: 1,
    start: 0,
    stand: [
      [-96.4, -10.2],
      [-95.55, -10.3],
    ],
    waves: ['far'],
    members: [
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'male', height: 1.75, top: 0x4a5240, topAccent: 0x4a5240, pants: 0x44403a, shoes: 0x2b2420,
          skin: SKIN.light, hair: 0x9a9a98, padding: 0.7, hat: 'none', hood: false, prop: 'none',
        },
      },
      {
        ahead: 0,
        across: 0,
        look: {
          sex: 'female', height: 1.63, top: 0x5b4a66, topAccent: 0x5b4a66, pants: 0x2b2e36, shoes: 0x2d2926,
          skin: SKIN.fair, hair: 0x8d867c, padding: 0.9, hat: 'none', shortHair: true, prop: 'phone',
        },
      },
    ],
  },
];

const TIER: Record<FarolWatchersQuality, number> = { low: 0, medium: 1, high: 2 };
const VIEW_DISTANCE: Record<FarolWatchersQuality, number> = { low: 90, medium: 120, high: 170 };

const BODY_RADIUS = 0.66; // person plus skater
const STILL_RADIUS = 0.55;
/** Most the skater is moved sideways in one update */
const MAX_NUDGE = 0.14;

type Action = 'look' | 'point' | 'shoot' | 'talk' | 'stroll';
type Mode = 'walk' | 'stop' | 'lookout' | 'stand';

interface Member {
  spec: MemberSpec;
  name: string;
  person: FarolPerson | null;
  s: number;
  d: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  yawRate: number;
  /** Place to be, world */
  goalX: number;
  goalZ: number;
  goalVx: number;
  goalVz: number;
  slotS: number;
  slotD: number;
  action: Action;
  timer: number;
  wave: WaveId;
  point: number;
  shoot: number;
  alarm: number;
  startled: number;
  aside: number;
  notice: number;
  aimSpread: number;
  pending: number;
  shown: boolean;
}

interface Group {
  spec: GroupSpec;
  members: Member[];
  mode: Mode;
  /** Path coordinate: s on the road, then metres along the last bit */
  u: number;
  speed: number;
  timer: number;
  nextStop: number;
  stopAt: number;
  wave: WaveId;
  lookout: number;
  waited: number;
  /** Side on which the skater passes this group: -1, 1, or 0 while he is not near */
  passSide: number;
}

const clamp = THREE.MathUtils.clamp;
const mix = THREE.MathUtils.lerp;
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function createFarolWaveWatchers(options: FarolWaveWatchersOptions): FarolWaveWatchersHandle {
  const { scene, camera, sampleGroundY } = options;
  const group = new THREE.Group();
  group.name = 'FarolWaveWatchers';
  scene.add(group);

  let quality = options.quality;
  let disposed = false;
  let models: Awaited<ReturnType<typeof acquireFarolPeopleModels>['ready']> = null;
  const lease = acquireFarolPeopleModels();
  const shadows = new FarolContactShadows(GROUPS.reduce((n, g) => n + g.members.length, 0));
  group.add(shadows.mesh);

  // Scratch (nothing is allocated per frame)
  const road = { s: 0, d: 0 };
  const spot = { x: 0, z: 0, heading: 0 };
  const pathOut = { s: 0, d: 0 };
  const laneOut = { near: 0, far: 0 };
  const aim = { yaw: 0, pitch: 0, x: 0, y: 0, z: 0 };
  const frustum = new THREE.Frustum();
  const viewProjection = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const cameraPos = new THREE.Vector3();

  const lane = (s: number): void => {
    let i = 1;
    while (i < LANE.length - 1 && LANE[i][0] < s) i++;
    const a = LANE[i - 1];
    const b = LANE[i];
    const t = clamp((s - a[0]) / (b[0] - a[0]), 0, 1);
    laneOut.near = mix(a[1], b[1], t);
    laneOut.far = mix(a[2], b[2], t);
  };

  /** Path coordinate and place across the lane (0 = road side, 1 = sea side) to road coordinates. */
  const pathPoint = (u: number, across: number): void => {
    if (u <= LANE_END) {
      lane(u);
      // Two abreast need 0.6 m; more than 0.75 m apart looks like strangers
      const width = Math.min(laneOut.far - laneOut.near, 0.75);
      pathOut.s = u;
      pathOut.d = -(laneOut.near + width * across);
      return;
    }
    let rest = u - LANE_END;
    for (let i = 1; i < LAST_BIT.length; i++) {
      const [s0, d0] = LAST_BIT[i - 1];
      const [s1, d1] = LAST_BIT[i];
      const len = Math.hypot(s1 - s0, d1 - d0);
      if (rest <= len || i === LAST_BIT.length - 1) {
        const t = Math.min(1, rest / len);
        pathOut.s = mix(s0, s1, t);
        pathOut.d = mix(d0, d1, t);
        return;
      }
      rest -= len;
    }
  };

  const groups: Group[] = GROUPS.map((spec) => ({
    spec,
    mode: spec.stand ? 'stand' : 'walk',
    u: spec.start,
    speed: 0,
    timer: 0,
    nextStop: 0,
    stopAt: Infinity,
    wave: spec.waves?.[0] ?? 'far',
    lookout: -1,
    waited: 0,
    passSide: 0,
    members: spec.members.map((m, i) => ({
      spec: m,
      name: `Farol_Watcher_${spec.name}_${i}`,
      person: null,
      s: 0, d: 0, x: 0, z: 0, vx: 0, vz: 0, yaw: 0, yawRate: 0,
      goalX: 0, goalZ: 0, goalVx: 0, goalVz: 0, slotS: 0, slotD: 0,
      action: 'look' as Action,
      timer: 1 + Math.random() * 3,
      wave: spec.waves?.[0] ?? 'far',
      point: 0, shoot: 0, alarm: 0, startled: 0, aside: 0, notice: 0,
      aimSpread: (Math.random() - 0.5) * 0.12,
      pending: 0,
      shown: false,
    })),
  }));
  const members: Member[] = groups.flatMap((g) => g.members);

  const isActive = (g: Group): boolean => g.spec.tier <= TIER[quality];
  /** On Low only the first two of the group at the railing */
  const memberActive = (g: Group, i: number): boolean => isActive(g) && !(quality === 'low' && i > 1);

  const memberU = (g: Group, i: number): number => {
    const m = g.members[i];
    lane(Math.min(g.u, LANE_END));
    // A child at the hand needs less room than two adults abreast
    const room = laneOut.far - laneOut.near + (g.spec.handInHand ? 0.18 : 0);
    // Also one behind the other while they make way, as everybody moves to the same edge
    const file = Math.max(1 - smooth(0.42, 0.62, room), m.aside);
    const inFile = (g.members.length - 1) * 0.55 - i * 1.1;
    return g.u + mix(m.spec.ahead, inFile, g.u > LANE_END ? 1 : file);
  };

  const planStop = (g: Group): void => {
    g.stopAt = Infinity;
    while (g.nextStop < STOPS.length) {
      const [a, b] = STOPS[g.nextStop];
      if (b > g.u && Math.random() < 0.75) {
        g.stopAt = Math.max(g.u, a + Math.random() * (b - a));
        return;
      }
      g.nextStop++;
    }
  };

  const placeGroup = (g: Group): void => {
    g.speed = 0;
    g.lookout = -1;
    g.waited = 0;
    g.nextStop = 0;
    if (g.spec.stand) {
      g.members.forEach((m, i) => {
        [m.slotS, m.slotD] = g.spec.stand![i];
        putMember(m, m.slotS, m.slotD);
        aimAt(m, g.wave);
        m.yaw = aim.yaw;
        m.person?.place(m.x, m.z, m.yaw, sampleGroundY);
      });
      return;
    }
    g.mode = 'walk';
    planStop(g);
    g.members.forEach((m, i) => {
      pathPoint(memberU(g, i), m.spec.across);
      putMember(m, pathOut.s, pathOut.d);
      m.action = 'stroll';
      m.yaw = roadDirection(m.s);
      m.person?.place(m.x, m.z, m.yaw, sampleGroundY);
    });
  };

  const putMember = (m: Member, s: number, d: number): void => {
    roadToWorld(s, d, spot);
    m.s = s;
    m.d = d;
    m.x = m.goalX = spot.x;
    m.z = m.goalZ = spot.z;
    m.vx = m.vz = m.goalVx = m.goalVz = m.yawRate = 0;
    m.point = m.shoot = m.alarm = m.startled = m.aside = m.notice = 0;
  };

  /** Direction from the eyes of `m` to a wave (or to the burst beside the road) into `aim`. */
  const aimAt = (m: Member, wave: WaveId): void => {
    const w = WAVES[wave];
    aim.x = w.x;
    aim.y = w.y;
    aim.z = w.z;
    if (burstSeen && m.s > -112 && m.s < -52) {
      roadToWorld(-64.5, -13, spot);
      aim.x = spot.x;
      aim.y = sampleGroundY(spot.x, spot.z) + 5;
      aim.z = spot.z;
    }
    const dx = aim.x - m.x;
    const dz = aim.z - m.z;
    const eye = (m.person?.groundY ?? sampleGroundY(m.x, m.z)) + 1.62;
    aim.yaw = Math.atan2(dx, dz) + (Math.hypot(dx, dz) > 40 ? m.aimSpread : 0);
    aim.pitch = -Math.atan2(aim.y - eye, Math.hypot(dx, dz));
  };
  let burstSeen = false;

  const build = (): void => {
    if (!models) return;
    for (const g of groups) {
      let fresh = false;
      g.members.forEach((m, i) => {
        if (m.person || !memberActive(g, i)) return;
        m.person = new FarolPerson(models!, m.spec.look, m.name);
        fresh = true;
      });
      if (fresh) {
        for (const m of g.members) m.person?.place(m.x, m.z, m.yaw, sampleGroundY);
      }
    }
  };

  groups.forEach(placeGroup);
  registerAbsent(group, () => groups.flatMap((g) => g.members.flatMap((m) => (m.person ? [m.person.root] : []))));
  void lease.ready.then((loaded) => {
    if (disposed || !loaded) return;
    models = loaded;
    build();
  });

  // --- The skater as people see him ------------------------------------------------------------------------------
  let seen = false;
  let lastX = 0;
  let lastZ = 0;
  let skX = 0;
  let skY = 0;
  let skZ = 0;
  let skVx = 0;
  let skVz = 0;
  let skSpeed = 0;
  let skS = 0;
  let skD = 0;
  let skVs = 0;
  let skVd = 0;

  const watchSkater = (pos: THREE.Vector3, dt: number): void => {
    if (dt > 0) {
      let vx = seen ? (pos.x - lastX) / dt : 0;
      let vz = seen ? (pos.z - lastZ) / dt : 0;
      if (vx * vx + vz * vz > 700) vx = vz = 0; // respawn or shuttle
      const f = Math.min(1, dt * 14);
      skVx += (vx - skVx) * f;
      skVz += (vz - skVz) * f;
      seen = true;
    }
    lastX = skX = pos.x;
    lastZ = skZ = pos.z;
    skY = pos.y;
    skSpeed = Math.hypot(skVx, skVz);
    worldToRoad(pos.x, pos.z, road);
    skS = road.s;
    skD = road.d;
    const th = road.s < LANE_END ? roadDirection(road.s) : 0;
    skVs = skVx * Math.sin(th) + skVz * Math.cos(th);
    skVd = skVx * Math.cos(th) - skVz * Math.sin(th);
  };

  /** Will the skater come past close by within the next seconds? */
  const isThreat = (m: Member): boolean => {
    const ds = m.s - skS;
    if (Math.abs(skVs) < 2.2) {
      const dx = m.x - skX;
      const dz = m.z - skZ;
      return skSpeed > 1.5 && dx * dx + dz * dz < 6 && dx * skVx + dz * skVz > 0;
    }
    const t = ds / skVs;
    if (t < -0.12 || t > 2.6) return false;
    const reach = 1.55 + Math.min(1, t) * 0.7;
    const at = clamp(skD + skVd * Math.min(t, 0.9), -10.3, 10.3);
    return Math.abs(at - m.d) < reach || Math.abs(skD - m.d) < 1.2;
  };

  const inView = (x: number, y: number, z: number, r: number): boolean => {
    sphere.center.set(x, y, z);
    sphere.radius = r;
    return frustum.intersectsSphere(sphere);
  };

  const canRecycle = (g: Group): boolean => {
    for (let i = 0; i < g.members.length; i++) {
      const m = g.members[i];
      const dist = Math.hypot(m.x - cameraPos.x, m.z - cameraPos.z);
      if (dist < 12 || inView(m.x, sampleGroundY(m.x, m.z) + 1, m.z, 3)) return false;
    }
    roadToWorld(PATH_START, -5, spot);
    const top = Math.hypot(spot.x - cameraPos.x, spot.z - cameraPos.z);
    if (top < 14 || inView(spot.x, sampleGroundY(spot.x, spot.z) + 1, spot.z, 4)) return false;
    for (const o of groups) {
      if (o !== g && isActive(o) && !o.spec.stand && o.u < PATH_START + 6) return false;
    }
    return true;
  };

  // --- Groups ----------------------------------------------------------------------------------------------------

  const startStop = (g: Group, wave: WaveId, seconds: number): void => {
    g.wave = wave;
    g.timer = seconds;
    g.members.forEach((m, i) => {
      m.wave = wave;
      m.action = 'look';
      m.timer = 0.8 + Math.random() * 1.6 + i * 0.5;
    });
  };

  const updateGroup = (g: Group, dt: number): void => {
    const n = g.members.length;
    let alarmed = false;
    let lag = 0;
    let blocked = false;
    for (const m of g.members) {
      if (m.alarm > 0) alarmed = true;
      lag = Math.max(lag, Math.hypot(m.goalX - m.x, m.goalZ - m.z));
      const ahead = skS - m.s;
      if (skSpeed < 2.2 && ahead > -0.3 && ahead < 2.2 && Math.abs(skD - m.d) < 1.0 && Math.abs(skY - sampleGroundY(m.x, m.z)) < 1.5)
        blocked = true;
    }

    if (g.mode === 'walk') {
      let pace = g.spec.pace * (1 - 0.14 * smooth(0.2, 0.3, slopeAt(g.u)));
      if (alarmed || blocked) pace = 0;
      pace *= clamp(1.7 - lag * 1.6, 0, 1);
      // Room behind the group in front
      for (const o of groups) {
        if (o === g || o.spec.stand || !isActive(o)) continue;
        const gap = o.u - g.u;
        if (gap > 0 && gap < 4.6 && o.lookout < 0) pace = 0;
      }
      if (g.u >= CROSSING_WAIT && g.u < LANE_END) {
        const coming = skVs > 1.5 && skS > -48 && skS < 30;
        if (coming || (g.lookout < 0 && !claimLookout(g))) pace = 0;
      }
      g.speed += clamp(pace - g.speed, -2.4 * dt, 1.1 * dt);
      g.u = Math.min(g.u + g.speed * dt, PATH_END);

      if (g.u >= g.stopAt - 0.25) {
        const stop = STOPS[g.nextStop];
        g.mode = 'stop';
        g.speed = 0;
        g.members.forEach((m, i) => {
          m.slotS = g.stopAt + (0.5 * (n - 1) - i) * 0.95;
          m.slotD = -mix(stop[2], stop[3], n > 1 ? 0.25 + 0.6 * m.spec.across : 0.5);
        });
        startStop(g, stop[4], 10 + Math.random() * 9);
      } else if (g.u >= PATH_END - 0.05 && g.lookout >= 0) {
        g.mode = 'lookout';
        const [s, d] = LOOKOUT[g.lookout];
        g.members.forEach((m, i) => {
          m.slotS = s + i * 0.03; // the flat bottom of the dip is narrow
          m.slotD = d - (g.lookout === 0 ? i * 0.85 : -i * 0.85) * 0.95;
        });
        startStop(g, 'near', 22 + Math.random() * 10);
      }
    } else if (g.mode === 'stop') {
      g.timer -= dt;
      if (g.timer <= 0 && !alarmed && !blocked && !(excited > 0.5 && g.timer > -8)) {
        g.u = g.stopAt;
        g.mode = 'walk';
        g.nextStop++;
        planStop(g);
        for (const m of g.members) {
          m.action = 'stroll';
          m.timer = 3 + Math.random() * 5;
        }
      }
    } else if (g.mode === 'lookout') {
      g.timer -= dt;
      if (g.timer <= 0) {
        g.waited -= dt;
        if (g.waited <= 0) {
          g.waited = 0.4;
          if (canRecycle(g)) {
            g.u = PATH_START;
            placeGroup(g);
          }
        }
      }
    }
  };

  const claimLookout = (g: Group): boolean => {
    for (let i = 0; i < LOOKOUT.length; i++) {
      if (!groups.some((o) => o !== g && isActive(o) && o.lookout === i)) {
        g.lookout = i;
        return true;
      }
    }
    return false;
  };

  const slopeAt = (u: number): number => {
    if (u > LANE_END) return 0;
    roadToWorld(u - 0.5, -4.6, spot);
    const a = sampleGroundY(spot.x, spot.z);
    roadToWorld(u + 0.5, -4.6, spot);
    return a - sampleGroundY(spot.x, spot.z);
  };

  // --- One person ------------------------------------------------------------------------------------------------

  let excited = 0;

  const chooseAction = (g: Group, m: Member): void => {
    const roll = Math.random();
    const prop = m.spec.look.prop;
    if (g.mode === 'walk') {
      // On the way: mostly look ahead, now and then out to sea, sometimes point while walking on
      const canPoint = prop !== 'phone' && g.u > -104 && g.u < 17;
      if (m.action !== 'stroll' || roll > 0.55) {
        m.action = 'stroll';
        m.timer = 3 + Math.random() * 5;
      } else {
        m.wave = g.u > -43 && g.u < -12 ? 'near' : 'far';
        m.action = canPoint && roll < 0.3 && armFree(g, m) ? 'point' : 'look';
        m.timer = 2 + Math.random() * 2;
        if (m.action === 'point') followPointer(g, m);
      }
      return;
    }
    if (g.spec.waves && Math.random() < 0.35) {
      m.wave = g.spec.waves[Math.floor(Math.random() * g.spec.waves.length)];
    }
    const pointing = g.members.some((o) => o !== m && o.action === 'point');
    const keen = excited > 0.5;
    if (prop !== 'none' && roll < (keen ? 0.75 : 0.42) && m.action !== 'shoot') {
      m.action = 'shoot';
      m.timer = 4 + Math.random() * 4;
    } else if (!pointing && roll < (prop === 'none' ? (keen ? 0.85 : 0.6) : 0.66) && m.action !== 'point' && armFree(g, m)) {
      m.action = 'point';
      m.timer = 2.6 + Math.random() * 2.2;
      followPointer(g, m);
    } else if (!keen && roll > 0.86 && g.members.length > 1) {
      m.action = 'talk';
      m.timer = 1.6 + Math.random() * 1.4;
    } else {
      m.action = 'look';
      m.timer = 1.8 + Math.random() * 2.6;
    }
  };

  /** Is there room for an outstretched arm, or does somebody of the group stand in the way? */
  const armFree = (g: Group, m: Member): boolean => {
    aimAt(m, m.wave);
    return !g.members.some((o) => {
      if (o === m) return false;
      const dx = o.x - m.x;
      const dz = o.z - m.z;
      return Math.hypot(dx, dz) < 1.3 && Math.abs(angleDelta(aim.yaw, Math.atan2(dx, dz))) < 0.75;
    });
  };

  /** The others look where somebody points. */
  const followPointer = (g: Group, m: Member): void => {
    for (const o of g.members) {
      if (o === m) continue;
      o.wave = m.wave;
      if (o.action === 'talk' || o.action === 'stroll') {
        o.action = 'look';
        o.timer = m.timer + 0.6;
      }
    }
  };

  const updateMember = (g: Group, m: Member, i: number, dt: number): void => {
    // Reaction to the skater
    if (isThreat(m)) m.alarm = 0.7;
    else m.alarm = Math.max(0, m.alarm - dt);
    m.startled = Math.max(0, m.startled - dt);
    const dxS = skX - m.x;
    const dzS = skZ - m.z;
    const distS = Math.hypot(dxS, dzS);
    const passing = distS < 15 && skSpeed > 4 && (m.s - skS) * skVs > -8 * skSpeed;
    m.notice += ((m.alarm > 0 || m.startled > 0 || (passing && m.shoot < 0.4) || distS < 2.2 ? 1 : 0) - m.notice) * Math.min(1, dt * 5);

    // Where to be
    let s: number;
    let d: number;
    let ps = 0;
    if (g.mode === 'walk') {
      pathPoint(memberU(g, i), m.spec.across);
      s = pathOut.s;
      d = pathOut.d;
      pathPoint(memberU(g, i) + 0.2, m.spec.across);
      roadToWorld(pathOut.s, pathOut.d, spot);
      const x1 = spot.x;
      const z1 = spot.z;
      roadToWorld(s, d, spot);
      const l = Math.hypot(x1 - spot.x, z1 - spot.z) || 1;
      m.goalVx = ((x1 - spot.x) / l) * g.speed;
      m.goalVz = ((z1 - spot.z) / l) * g.speed;
      ps = g.speed;
    } else {
      s = m.slotS;
      d = m.slotD;
      m.goalVx = m.goalVz = 0;
    }
    // Over to the edge while the skater comes by, back at leisure
    const onLane = g.mode === 'walk' || g.mode === 'stop';
    m.aside += clamp((m.alarm > 0 ? 1 : 0) - m.aside, -0.5 * dt, 3.5 * dt);
    if (onLane && s < LANE_END) {
      lane(s);
      const edge = -Math.max(laneOut.far, g.mode === 'stop' ? -d + 0.25 : 0);
      d = mix(d, Math.min(d, edge), m.aside);
    }
    roadToWorld(s, d, spot);
    m.goalX = spot.x;
    m.goalZ = spot.z;

    // Keep an arm's length from a skater who stands among them
    if (skSpeed < 2.5 && distS < 1.0 && distS > 0.01 && Math.abs(skY - (m.person?.groundY ?? skY)) < 1.4) {
      const push = 1.0 - distS;
      m.goalX = m.x - (dxS / distS) * push;
      m.goalZ = m.z - (dzS / distS) * push;
      if (onLane && m.s < LANE_END) {
        // ... but never onto the skaters' line
        worldToRoad(m.goalX, m.goalZ, road);
        lane(road.s);
        roadToWorld(road.s, clamp(road.d, -laneOut.far - 0.05, -laneOut.near), spot);
        m.goalX = spot.x;
        m.goalZ = spot.z;
      }
      m.goalVx = m.goalVz = 0;
    }

    const ex = m.goalX - m.x;
    const ez = m.goalZ - m.z;
    const err = Math.hypot(ex, ez);
    // Standing people do not shuffle for a few centimetres
    const still = ps < 0.05 && err < 0.07 && Math.hypot(m.vx, m.vz) < 0.12;
    let wx = still ? 0 : m.goalVx + ex * 1.9;
    let wz = still ? 0 : m.goalVz + ez * 1.9;
    const want = Math.hypot(wx, wz);
    const top = m.alarm > 0 || m.startled > 0 ? 1.7 : g.mode === 'walk' ? 1.5 : 0.9;
    if (want > top) {
      wx *= top / want;
      wz *= top / want;
    }
    const ax = wx - m.vx;
    const az = wz - m.vz;
    const a = Math.hypot(ax, az);
    const aMax = (m.alarm > 0 ? 5 : 2.6) * dt;
    const f = a > aMax ? aMax / a : 1;
    m.vx += ax * f;
    m.vz += az * f;
    m.x += m.vx * dt;
    m.z += m.vz * dt;
    worldToRoad(m.x, m.z, road);
    m.s = road.s;
    m.d = road.d;
    const speed = Math.hypot(m.vx, m.vz);

    // What to do
    m.timer -= dt;
    if (m.timer <= 0) chooseAction(g, m);
    if (excited > 0.8 && g.mode !== 'walk' && m.spec.look.prop !== 'none' && m.action !== 'shoot' && m.timer > 0.7) {
      m.timer = Math.random() * 0.7;
    }
    const settled = g.mode === 'walk' ? m.alarm <= 0 : err < 0.35 && m.alarm <= 0;
    aimAt(m, m.wave);
    const turnedTo = Math.abs(angleDelta(m.yaw, aim.yaw)) < (g.mode === 'walk' ? 1.35 : 0.6);
    const wantPoint = m.action === 'point' && settled && turnedTo && m.startled <= 0 ? 1 : 0;
    const wantShoot = m.action === 'shoot' && settled && turnedTo && m.startled <= 0 && g.mode !== 'walk' ? 1 : 0;
    m.point += clamp(wantPoint - m.point, -dt / 0.6, dt / 0.65);
    m.shoot += clamp(wantShoot - m.shoot, -dt / 0.8, dt / 0.95);

    // Which way to face
    let face = m.yaw;
    const travelling = speed > 0.3 && (g.mode === 'walk' ? m.aside < 0.3 || speed > 0.8 : err > 0.55);
    if (travelling) face = Math.atan2(m.vx, m.vz);
    else if (g.mode === 'walk') face = m.alarm > 0 ? m.yaw : roadDirection(Math.min(m.s, LANE_END));
    else face = aim.yaw + (m.action === 'talk' ? 0.35 * (i % 2 ? -1 : 1) : 0);
    const turn = clamp(angleDelta(m.yaw, face) * 3.4, -2.7, 2.7);
    m.yawRate += (turn - m.yawRate) * Math.min(1, dt * 7);
    m.yaw += m.yawRate * dt;

    const p = m.person;
    if (!p) return;
    p.x = m.x;
    p.z = m.z;
    p.vx = m.vx;
    p.vz = m.vz;
    p.yaw = m.yaw;
    p.point = m.point;
    p.pointYaw = aim.yaw;
    p.pointPitch = aim.pitch;
    p.shoot = m.shoot;
    p.startle += clamp((m.startled > 0 ? 1 : 0) - p.startle, -2 * dt, 6 * dt);

    // Eyes
    let lookYaw = aim.yaw;
    let lookPitch = aim.pitch;
    let follow = 0.45;
    if (m.action === 'stroll') {
      lookYaw = m.yaw + 0.22 * Math.sin(m.timer * 0.9 + i * 2);
      lookPitch = 0.1;
      follow = 0.2;
    } else if (m.action === 'talk') {
      const o = g.members[(i + 1) % g.members.length];
      lookYaw = Math.atan2(o.x - m.x, o.z - m.z);
      lookPitch = Math.atan2(m.spec.look.height - o.spec.look.height, 1) * 0.6;
    }
    if (m.notice > 0.5 && m.shoot < 0.4) {
      lookYaw = Math.atan2(dxS, dzS);
      lookPitch = clamp(Math.atan2(p.groundY + m.spec.look.height * 0.92 - (skY + 1.3), Math.max(1, distS)), -0.4, 0.4);
      follow = 0.4;
      if (Math.abs(angleDelta(m.yaw, lookYaw)) > 2.2) lookYaw = m.yaw + Math.sign(angleDelta(m.yaw, lookYaw)) * 1.5;
    }
    p.lookYaw = lookYaw;
    p.lookPitch = lookPitch;
    p.chestFollow = follow;
    // Downhill people lean back a little
    p.lean = -0.09 * smooth(0.1, 0.8, speed) * smooth(0.05, 0.3, slopeAt(Math.min(m.s, LANE_END)));
  };

  /** Father and child, or a couple: hands meet halfway as long as they walk close together. */
  const holdHands = (g: Group, dt: number): void => {
    const [a, b] = g.members;
    if (!a.person || !b.person) return;
    const gap = Math.hypot(a.x - b.x, a.z - b.z);
    const together = gap < 0.74 && gap > 0.3 && g.mode === 'walk' && a.point + b.point < 0.05 && a.startled + b.startled <= 0;
    // The sea side member walks to the right of the other one
    const side = Math.cos(a.yaw) * (b.x - a.x) - Math.sin(a.yaw) * (b.z - a.z) < -0.25;
    const w = clamp(a.person.hold[1] + (together && side ? dt / 0.6 : -dt / 0.4), 0, 1);
    a.person.hold[1] = b.person.hold[0] = w;
    if (w <= 0) return;
    const ya = a.person.groundY;
    const yb = b.person.groundY;
    const t = 0.46;
    const y = mix(ya, yb, 0.5) + 0.8 + 0.012 * Math.sin(a.s * 5);
    a.person.holdPos[1].set(mix(a.x, b.x, t), y, mix(a.z, b.z, t));
    b.person.holdPos[0].copy(a.person.holdPos[1]);
  };

  let frame = 0;

  const show = (g: Group, m: Member, i: number, index: number, dt: number): void => {
    const p = m.person;
    if (!p) return;
    const active = memberActive(g, i);
    const dist = Math.hypot(m.x - cameraPos.x, m.z - cameraPos.z);
    const visible = active && dist < VIEW_DISTANCE[quality] && inView(m.x, p.groundY + 0.9, m.z, 1.8);
    if (visible !== m.shown) {
      // Taken out of the scene graph altogether: 60 bones less to update
      m.shown = visible;
      if (visible) group.add(p.root);
      else group.remove(p.root);
      if (visible) m.pending += 1e-4;
    }
    if (!active) return;
    m.pending += dt;
    const every = !visible ? 6 : dist < 24 ? 1 : dist < 55 ? 2 : 3;
    const forced = visible && p.root.position.distanceToSquared(sphere.center.set(m.x, p.groundY, m.z)) > 0.04;
    if (forced || (frame + index) % every === 0) {
      p.update(Math.min(m.pending, 0.12), sampleGroundY);
      m.pending = 0;
      if (visible) p.setDistance(dist, quality !== 'low');
    }
    if (visible) shadows.add(p);
  };

  const update = (rawDt: number, skaterPos: THREE.Vector3, world: FarolWaveWatchersUpdate): void => {
    if (disposed) return;
    const dt = clamp(rawDt, 0, 0.1);
    frame++;
    watchSkater(skaterPos, dt);
    burstSeen = world.burstTime !== null && world.burstTime > -1.6 && world.burstTime < 2.6;
    const thrill = burstSeen || world.swellIntensity > 0.55 ? 1 : 0;
    excited += clamp(thrill - excited, -dt / 3, dt / 0.5);

    camera.getWorldPosition(cameraPos);
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection);
    shadows.begin();
    let index = 0;
    for (const g of groups) {
      if (!isActive(g)) {
        for (let i = 0; i < g.members.length; i++) show(g, g.members[i], i, index++, 0);
        continue;
      }
      if (dt > 0) {
        updateGroup(g, dt);
        for (let i = 0; i < g.members.length; i++) updateMember(g, g.members[i], i, dt);
        if (g.spec.handInHand) holdHands(g, dt);
      }
      for (let i = 0; i < g.members.length; i++) show(g, g.members[i], i, index++, dt);
    }
  };

  const resolveCollision = (pos: THREE.Vector3): void => {
    let nudge = 0;
    for (const g of groups) {
      let engaged = false;
      for (let i = 0; i < g.members.length; i++) {
        const m = g.members[i];
        if (!m.person || !memberActive(g, i)) continue;
        const rx = pos.x - m.x;
        const rz = pos.z - m.z;
        const dist = Math.hypot(rx, rz);
        if (dist > 3) continue;
        const above = pos.y - m.person.groundY;
        if (above > m.spec.look.height - 0.1 || above < -1.7) continue;

        if (skSpeed > 1.6) {
          // Slide past sideways, starting before the contact, so speed and direction stay
          const fx = skVx / skSpeed;
          const fz = skVz / skSpeed;
          const ahead = -(rx * fx + rz * fz);
          const side = rx * fz - rz * fx; // + = skater passes on his left of the person
          if (ahead < -0.8 || ahead > 2.6) continue;
          const need = BODY_RADIUS * (ahead > 0.45 ? 1 - smooth(0.45, 2.6, ahead) : 1 - smooth(0.35, 0.8, -ahead));
          if (Math.abs(side) >= need) continue;
          const th = m.s < LANE_END ? roadDirection(m.s) : 0;
          const inwards = (Math.cos(th) * fz + Math.sin(th) * fx) * (m.d < 0 ? 1 : -1) >= 0 ? 1 : -1;
          // One side for the whole group, or two people would push him back and forth
          if (g.passSide === 0) g.passSide = Math.abs(side) > 0.22 ? Math.sign(side) : inwards;
          engaged = true;
          const shift = clamp(need * g.passSide - side, -MAX_NUDGE - nudge, MAX_NUDGE - nudge);
          nudge += shift;
          pos.x += fz * shift;
          pos.z -= fx * shift;
          if (dist < 1.05 && skSpeed > 2.5) m.startled = 1.5;
        } else if (dist < STILL_RADIUS && dist > 1e-3) {
          const k = STILL_RADIUS / dist;
          pos.x = m.x + rx * k;
          pos.z = m.z + rz * k;
        }
      }
      if (!engaged) g.passSide = 0;
    }
    lastX = pos.x;
    lastZ = pos.z;
  };

  return {
    group,
    update,
    resolveCollision,
    setQuality: (q) => {
      if (q === quality) return;
      quality = q;
      build();
    },
    people: members,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      scene.remove(group);
      for (const m of members) m.person?.dispose();
      shadows.dispose();
      lease.release();
    },
  };
}
