import * as THREE from 'three';

export interface SurfaceSample {
  height: number;
  normal: THREE.Vector3;
  slopeX: number;
  slopeZ: number;
  curvature: number;
  zoneName: string;
  isNearCoping: boolean;
  copingHeight: number;
}

import { resolveAssetUrl } from '../utils/assetUrl';
import { FAROL_FEATURES, worldToRoad } from '../world/FarolRoad';

export interface CopingSegment {
  name: string;
  points: THREE.Vector3[];
}

interface LidarGridPayload {
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  nx: number;
  nz: number;
  grid: number[][];
}

/**
 * 100% LiDAR & DOP20 Orthophoto-Calibrated C2 Surface Model of Skatepark "Im Gefilde"
 * (UTM32 E=697975.0, N=5329860.0, Munich-Neuperlach).
 * Mirrors `scripts/build_park.py` and loads `/models/im_gefilde_lidar.json`.
 */
export class ParkSurface {
  private static readonly PACIFICA_POOL_ZONES: ReadonlyArray<readonly [string, number, number]> = [
    ['Pacifica Deep End (-3.1m)', -18.6, 4.4],
    ['NW Clover Cradle', -7.8, -6.8],
    ['Mid-South Snake Bowl', -4.6, 9.8],
    ['Snake Bend Bowl', 7.4, 4.6],
    ['Entry Roll-In Pool', 14.0, -7.2],
  ];

  private static readonly PACIFICA_POOLS: ReadonlyArray<{
    id: string;
    x: number;
    z: number;
    r: number;
  }> = [
    { id: 'pool_1', x: 14.0, z: -7.2, r: 6.6 },
    { id: 'pool_2', x: 7.4, z: 4.6, r: 7.1 },
    { id: 'pool_3', x: -4.6, z: 9.8, r: 7.7 },
    { id: 'pool_4', x: -7.8, z: -6.8, r: 6.9 },
    { id: 'pool_5', x: -18.6, z: 4.4, r: 8.9 },
  ];

  public readonly copingSegments: CopingSegment[] = [];
  private lidarData: LidarGridPayload | null = null;
  private parkId: string = 'im_gefilde';
  private readonly roadCoord = { s: 0, d: 0 };

  constructor() {
    this.buildCopingSegments();
  }

  public getParkId(): string {
    return this.parkId;
  }

  public getBounds(): { xMin: number; xMax: number; zMin: number; zMax: number } | null {
    if (!this.lidarData) return null;
    const { xMin, xMax, zMin, zMax } = this.lidarData;
    return { xMin, xMax, zMin, zMax };
  }

  private lidarLoadToken = 0;

  public async loadLidarGrid(
    url: string = 'models/im_gefilde_lidar.json',
    parkId?: string
  ): Promise<void> {
    const token = ++this.lidarLoadToken;
    const targetParkId =
      parkId ||
      (url.includes('airport')
        ? 'airport_skatepark'
        : url.includes('pacifica')
          ? 'pacifica_bowl'
          : url.includes('dogtown')
            ? 'dogtown_pool'
            : url.includes('nazare')
              ? 'nazare_farol'
              : 'im_gefilde');
    try {
      const resp = await fetch(resolveAssetUrl(url));
      if (token !== this.lidarLoadToken) return;
      if (resp.ok) {
        const data = (await resp.json()) as LidarGridPayload;
        if (token !== this.lidarLoadToken) return;
        this.lidarData = data;
        this.parkId = targetParkId;
      }
    } catch (e) {
      if (token !== this.lidarLoadToken) return;
      this.parkId = targetParkId;
      console.warn('Using analytical C2 surface fallback for ' + url, e);
    }
  }

  public evaluateHeight(x: number, z: number): number {
    // 1. If the exact 3D photogrammetry + LiDAR heightmap is loaded,
    //    sample it directly via bilinear interpolation so the skater's wheels ride flush on the mesh!
    if (this.lidarData) {
      const { xMin, xMax, zMin, zMax, nx, nz, grid } = this.lidarData;
      const sx = this.parkId === 'im_gefilde' ? x : Math.max(xMin, Math.min(xMax, x));
      const sz = this.parkId === 'im_gefilde' ? z : Math.max(zMin, Math.min(zMax, z));
      if (sx >= xMin && sx <= xMax && sz >= zMin && sz <= zMax) {
        const u = ((sx - xMin) / (xMax - xMin)) * (nx - 1);
        const v = ((sz - zMin) / (zMax - zMin)) * (nz - 1);
        const ix0 = Math.max(0, Math.min(nx - 2, Math.floor(u)));
        const iz0 = Math.max(0, Math.min(nz - 2, Math.floor(v)));
        const du = u - ix0;
        const dv = v - iz0;
        const h00 = grid[iz0][ix0];
        const h10 = grid[iz0][ix0 + 1];
        const h01 = grid[iz0 + 1][ix0];
        const h11 = grid[iz0 + 1][ix0 + 1];
        return (
          (1 - du) * (1 - dv) * h00 +
          du * (1 - dv) * h10 +
          (1 - du) * dv * h01 +
          du * dv * h11
        );
      }
    }

    // Fallback analytical C2 surface before JSON finishes loading
    const ang = 0.488;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const dx = x - 3.0;
    const dz = z - 1.5;
    const lx = dx * ca + dz * sa;
    const lz = -dx * sa + dz * ca;

    let h = 0.0;

    // 1. Exact Multi-Lobe Scalloped Perimeter Rim (traced from DOP20 aerial orthophoto)
    const southScallop = lz > 2.0 ? 1.65 * Math.cos(lx * 0.48 - 0.3) : 0.0;
    const cradleLobe = lz < 0.0 ? 2.4 * Math.exp(-((lx + 14.5) ** 2) / 14.0) : 0.0;
    const effRx = lx / 19.8;
    const effRz = lz / (10.8 + southScallop + cradleLobe);
    const r = Math.hypot(effRx, effRz);

    if (r > 0.72) {
      const t = Math.min(1.0, (r - 0.72) / 0.40);
      const s = t * t * (2.2 - 1.2 * t);
      let rimH = 1.65;
      if (x < -1.0 && z < -8.0) {
        const wCradle = Math.exp(-(((x + 6.4) / 5.5) ** 2 + ((z + 14.8) / 5.5) ** 2));
        rimH += 1.85 * wCradle;
      }
      if (x > 14.0 && Math.abs(z - 4.6) < 9.0) {
        const wEast = Math.exp(-(((x - 21.5) / 5.0) ** 2 + ((z - 4.6) / 5.5) ** 2));
        rimH += 1.55 * wEast;
      }
      h += rimH * s;
    }

    // 2. Central Circular Volcano / "Fuck Scooters" Dome at (x = +7.6m, z = -0.8m)
    const dVolcano = ((x - 7.6) / 4.6) ** 2 + ((z + 0.8) / 4.6) ** 2;
    if (dVolcano < 1.0) {
      h += 1.32 * (1.0 - dVolcano) ** 3;
    }

    // 3. NW Parallel Elongated Roller 1 (Upper Spine Roller in DOP20) at (x = -5.5m, z = -7.0m)
    const r1X = (x + 5.5) * ca + (z + 7.0) * sa;
    const r1Z = -(x + 5.5) * sa + (z + 7.0) * ca;
    const dR1 = (r1X / 4.6) ** 2 + (r1Z / 2.5) ** 2;
    if (dR1 < 1.0) {
      h += 1.18 * (1.0 - dR1) ** 3;
    }

    // 4. NW Parallel Elongated Roller 2 (Lower Spine Roller in DOP20) at (x = -9.2m, z = -0.5m)
    const r2X = (x + 9.2) * ca + (z + 0.5) * sa;
    const r2Z = -(x + 9.2) * sa + (z + 0.5) * ca;
    const dR2 = (r2X / 4.5) ** 2 + (r2Z / 2.5) ** 2;
    if (dR2 < 1.0) {
      h += 0.96 * (1.0 - dR2) ** 3;
    }

    // 5. Southern Hip Spine between the South Clover Bowls at (x = +5.2m, z = +10.2m)
    const dHip = ((x - 5.2) / 3.4) ** 2 + ((z - 10.2) / 3.6) ** 2;
    if (dHip < 1.0) {
      h += 0.94 * (1.0 - dHip) ** 3;
    }

    // 6. Deep Carved Bowl Pockets (measured in Bavarian DGM1 LiDAR down to -0.54m)
    const pCradle = ((x + 6.0) / 4.2) ** 2 + ((z + 11.2) / 3.8) ** 2;
    if (pCradle < 1.0) {
      h -= 0.42 * (1.0 - pCradle) ** 3;
    }

    const pSouth = ((x - 0.8) / 4.2) ** 2 + ((z - 11.2) / 4.0) ** 2;
    if (pSouth < 1.0) {
      h -= 0.46 * (1.0 - pSouth) ** 3;
    }

    const pSe = ((x - 11.6) / 4.8) ** 2 + ((z - 14.2) / 4.5) ** 2;
    if (pSe < 1.0) {
      h -= 0.54 * (1.0 - pSe) ** 3;
    }

    const pEast = ((x - 16.8) / 4.2) ** 2 + ((z - 4.6) / 4.2) ** 2;
    if (pEast < 1.0) {
      h -= 0.38 * (1.0 - pEast) ** 3;
    }

    return h;
  }

  public sample(x: number, z: number): SurfaceSample {
    const eps = 0.42;
    const h = this.evaluateHeight(x, z);
    const hxP = this.evaluateHeight(x + eps, z);
    const hxM = this.evaluateHeight(x - eps, z);
    const hzP = this.evaluateHeight(x, z + eps);
    const hzM = this.evaluateHeight(x, z - eps);

    const slopeX = Math.max(-1.6, Math.min(1.6, (hxP - hxM) / (2 * eps)));
    const slopeZ = Math.max(-1.6, Math.min(1.6, (hzP - hzM) / (2 * eps)));

    const d2x = (hxP - 2 * h + hxM) / (eps * eps);
    const d2z = (hzP - 2 * h + hzM) / (eps * eps);
    const curvature = 0.5 * (d2x + d2z);

    const normal = new THREE.Vector3(-slopeX, 1.0, -slopeZ).normalize();
    const zoneName = this.getZoneName(x, z, h);

    const isNearCoping =
      this.parkId === 'im_gefilde'
        ? (Math.hypot(x + 6.4, z + 14.5) < 5.8 && h > 1.55) ||
          (Math.hypot(x - 16.5, z - 4.6) < 6.2 && h > 1.50) ||
          (Math.hypot(x - 0.8, z - 11.2) < 5.0 && h > 1.20) ||
          (Math.hypot(x - 11.6, z - 14.2) < 5.2 && h > 1.25)
        : this.parkId === 'pacifica_bowl'
          ? h > 0.55
          : this.parkId === 'dogtown_pool'
            ? (h < -0.05 && h > -0.55) || h > 0.55
            : this.parkId === 'nazare_farol'
              ? (z > 55.0 && h < -0.05 && h > -0.58) ||
                (z > 24.5 && z <= 50.0 && h > 1.15) ||
                (z <= 24.5 && Math.abs(worldToRoad(x, z, this.roadCoord).d) > 7.4)
              : h > 0.35;

    return {
      height: h,
      normal,
      slopeX,
      slopeZ,
      curvature,
      zoneName,
      isNearCoping,
      copingHeight: h > 1.8 ? 3.1 : 1.6,
    };
  }

  public getPacificaPoolId(x: number, z: number): string | null {
    if (this.parkId !== 'pacifica_bowl') return null;
    if (this.sample(x, z).height > -0.25) return null;

    let bestId: string | null = null;
    let bestDistSq = Infinity;
    for (const pool of ParkSurface.PACIFICA_POOLS) {
      const dx = x - pool.x;
      const dz = z - pool.z;
      const distSq = dx * dx + dz * dz;
      if (distSq <= pool.r * pool.r && distSq < bestDistSq) {
        bestDistSq = distSq;
        bestId = pool.id;
      }
    }
    return bestId;
  }

  private getZoneName(x: number, z: number, h: number): string {
    if (this.parkId === 'nazare_farol') {
      if (z > 55.2) return h < -0.15 ? 'Fort Courtyard Skate Pool' : 'Fort Courtyard Deck';
      if (z > 51.0) return 'Fort Stone Archway';
      if (z > 24.5) return 'Fort Plaza Bowl';
      // Everything above the plaza is laid out along the road: s = metres downhill, d = metres sideways
      const { s, d } = worldToRoad(x, z, this.roadCoord);
      const { skyDeck, rescueGap, rollers } = FAROL_FEATURES;
      if (d >= skyDeck.d0 - 0.6 && d <= skyDeck.d1 + 0.4 && s >= skyDeck.entryS - 0.5 && s <= skyDeck.exitS + 0.5) {
        return 'Cliffside Sky-Deck';
      }
      if (Math.abs(d - rescueGap.d) <= 1.45 && s >= rescueGap.takeoffS0 - 0.5 && s <= rescueGap.landingS1 + 0.5) {
        return 'Rescue Jet-Ski Kicker';
      }
      if (Math.abs(d) <= 5.0 && s >= rollers.s0 && s <= rollers.s1) return 'Estrada Pump Rollers';
      // 7 alternating roadside quarterpipes
      const inEastQP =
        d > 5.0 &&
        ((s >= -97.0 && s <= -85.0) ||
          (s >= -71.0 && s <= -59.0) ||
          (s >= -24.0 && s <= -12.0) ||
          (s >= 10.5 && s <= 21.5));
      const inWestQP =
        d < -5.0 &&
        ((s >= -82.3 && s <= -71.0) || (s >= -42.0 && s <= -30.0) || (s >= -6.0 && s <= 6.0));
      if (inEastQP || inWestQP) return 'Roadside Quarterpipe';
      const inUpperWest = d < -5.0 && s >= -91.5 && s < -82.3;
      const inMidEast = d > 5.0 && s >= -41.5 && s <= -30.5;
      const inLowerWest = d < -5.0 && s >= 10.5 && s <= 20.5;
      if (inUpperWest || inMidEast || inLowerWest) return 'Surf Van Pullout';
      if (Math.abs(d) > 5.8) return 'Limestone Rock Halfpipe';
      return 'Estrada do Farol';
    }
    if (this.parkId === 'dogtown_pool') {
      if (h < -0.15) {
        return x < 0.4 ? 'Dogtown Deep End (-3.15m)' : 'Dogtown Shallow End';
      }
      if (x > 2.5 && x < 10.5 && z < -9.0 && h > 0.08) return 'Porch Roll-In Ramp';
      if (x < -8.5 && z < -7.0 && h > 0.08) return 'DIY Plywood Kicker';
      if (x > -6.5 && x < 0.0 && z < -10.0 && h > 0.08) return 'Redwood Picnic Table';
      if (z > 10.5 && h > 0.08) return 'Brick Planter Bank';
      if (x > 14.0 && z > 2.0 && h > 0.08) return 'East Fence Wall-Bank';
      if (x > 14.0 && z <= 2.0 && h > 0.05) return 'Patio Manual Pad';
      return 'Dogtown Backyard Deck';
    }
    if (this.parkId === 'airport_skatepark') {
      if (z < -8.0) return 'Graffiti Wall & Bowl';
      if (h < -0.45) return 'Airport Deep Bowl';
      if (h > 0.25) return 'Quarterpipe & Banks';
      return 'Airport Street Plaza';
    }
    if (this.parkId === 'pacifica_bowl') {
      if (z < -47.0) {
        return 'Long Mini-Ramp';
      }
      if (z >= -45.5 && z <= -23.0) {
        return 'Pacifica Pumptrack';
      }
      if (h > 0.08 && x > 19.5 && z > -9.0 && z < 18.0) {
        return 'East Big Wave Wall';
      }
      if (x < -21.5 && z < -4.5 && z > -16.5) {
        return 'NW Surf-Wave Bank';
      }
      if (h < -0.12) {
        let bestName = 'Pacifica Boardwalk Plaza';
        let bestDistSq = Infinity;
        for (const [name, px, pz] of ParkSurface.PACIFICA_POOL_ZONES) {
          const dx = x - px;
          const dz = z - pz;
          const distSq = dx * dx + dz * dz;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestName = name;
          }
        }
        return bestName;
      }
      return 'Pacifica Boardwalk Plaza';
    }
    if (Math.hypot(x + 6.4, z + 13.5) < 6.0) return 'NW Over-Vert Cradle';
    if (Math.hypot(x - 18.5, z - 4.6) < 6.2) return 'East Sunset Palm Mural Wall';
    if (Math.hypot(x - 7.6, z + 0.8) < 4.5) return 'Central Volcano Dome';
    if (Math.hypot(x + 5.5, z + 7.0) < 4.5) return 'NW Upper Spine Roller';
    if (Math.hypot(x + 9.2, z + 0.5) < 4.5) return 'NW Lower Spine Roller';
    if (Math.hypot(x - 0.8, z - 11.2) < 4.8) return 'South Clover Bowl';
    if (Math.hypot(x - 11.6, z - 14.2) < 5.2) return 'SE Deep Bowl Pocket';
    if (h > 1.1) return 'Perimeter Quarterpipe';
    return 'Im Wiesengrund Flow Basin';
  }

  private buildCopingSegments(): void {
    const copingArcs: [string, number, number, number, number, number, number, number, number][] = [
      ['NW Cradle Over-Vert Lip', -6.4, -14.5, 4.82, Math.PI - 0.48 - 1.15, Math.PI - 0.48 + 1.15, 3.05, 0.75, -1.0],
      ['Sunset Palm Mural Coping', 16.5, 4.6, 5.38, 1.38 - 0.58, 1.38 + 0.58, 3.20, 0.0, 1.0],
      ['South Clover Bowl Coping', 0.8, 11.2, 4.35, -0.95, 0.95, 1.58, 0.0, 1.0],
      ['SE Deep Bowl Coping', 11.6, 14.2, 4.65, -0.85, 1.05, 1.62, 0.0, 1.0],
    ];

    for (const [name, cx, cz, rad, a0, a1, by, archY, fz] of copingArcs) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 28; i++) {
        const t = i / 28;
        const ang = a0 + (a1 - a0) * t;
        const x = cx + Math.sin(ang) * rad;
        const z = cz + fz * Math.cos(ang) * rad;
        const y = by + Math.cos((t - 0.5) * Math.PI) * archY;
        pts.push(new THREE.Vector3(x, y, z));
      }
      this.copingSegments.push({ name, points: pts });
    }
  }
}
