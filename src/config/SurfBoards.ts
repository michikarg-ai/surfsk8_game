import type { TranslationKey } from '../i18n/i18n';

export type SurfBoardId =
  | 'the_spiral'
  | 'isar_swallowtail'
  | 'sunset_cruiser'
  | 'golden_pretzel';

export type SurfBoardTailShape = 'squash' | 'swallowtail' | 'pintail' | 'pool_squash';

export interface BoardUnlockProgress {
  rankLevel: number;
  totalCompletedMissions: number;
  bestSessionScore: number;
}

export interface SurfBoardSvgColors {
  woodStops: [string, string, string, string];
  deckStroke: string;
  pinstripe: string;
  accent: string;
  wheelStops: [string, string, string, string];
  wheelStroke: string;
}

export interface SurfBoardSpec {
  id: SurfBoardId;
  name: string;
  taglineKey: TranslationKey;
  stats: {
    carve: number;
    speed: number;
    pop: number;
  };
  physics: {
    carveScale: number;
    speedScale: number;
    pumpScale: number;
    popScale: number;
  };
  wheelColor: string;
  deckScale: {
    x: number;
    z: number;
  };
  tailShape: SurfBoardTailShape;
  goldTrail: boolean;
  metallic?: boolean;
  unlockKey?: TranslationKey;
  svgColors: SurfBoardSvgColors;
}

export const BOARD_STORAGE_KEY = 'surfsk8.selectedBoard';
export const DEFAULT_BOARD_ID: SurfBoardId = 'the_spiral';

export const SURF_BOARDS: SurfBoardSpec[] = [
  {
    id: 'the_spiral',
    name: 'THE SPIRAL - 32"',
    taglineKey: 'board.the_spiral.tagline',
    stats: { carve: 88, speed: 86, pop: 86 },
    physics: { carveScale: 1.0, speedScale: 1.0, pumpScale: 1.0, popScale: 1.0 },
    wheelColor: '#ff6b1a',
    deckScale: { x: 1.0, z: 1.0 },
    tailShape: 'squash',
    goldTrail: false,
    svgColors: {
      woodStops: ['#f6d3ab', '#e2ab70', '#c68a4b', '#996024'],
      deckStroke: '#78350f',
      pinstripe: '#fef08a',
      accent: '#ff6b1a',
      wheelStops: ['#ff9e58', '#ff6b1a', '#c2410c', '#7c2d12'],
      wheelStroke: '#9a3412',
    },
  },
  {
    id: 'isar_swallowtail',
    name: 'ISAR SWALLOWTAIL - 29"',
    taglineKey: 'board.isar_swallowtail.tagline',
    stats: { carve: 96, speed: 84, pop: 90 },
    physics: { carveScale: 1.1, speedScale: 0.98, pumpScale: 1.05, popScale: 1.04 },
    wheelColor: '#00e5d4',
    deckScale: { x: 0.96, z: 0.92 },
    tailShape: 'swallowtail',
    goldTrail: false,
    unlockKey: 'board.unlockSwallowtail',
    svgColors: {
      woodStops: ['#ccfbf1', '#5eead4', '#0d9488', '#115e59'],
      deckStroke: '#134e4a',
      pinstripe: '#99f6e4',
      accent: '#00e5d4',
      wheelStops: ['#a5f3fc', '#00e5d4', '#0891b2', '#164e63'],
      wheelStroke: '#0e7490',
    },
  },
  {
    id: 'sunset_cruiser',
    name: 'SUNSET CARVER - 35"',
    taglineKey: 'board.sunset_cruiser.tagline',
    stats: { carve: 85, speed: 96, pop: 92 },
    physics: { carveScale: 0.95, speedScale: 1.08, pumpScale: 1.07, popScale: 1.06 },
    wheelColor: '#ff3d8a',
    deckScale: { x: 1.04, z: 1.09 },
    tailShape: 'pintail',
    goldTrail: false,
    unlockKey: 'board.unlockSunset',
    svgColors: {
      woodStops: ['#fde68a', '#fb923c', '#ec4899', '#831843'],
      deckStroke: '#701a75',
      pinstripe: '#fcd34d',
      accent: '#ff3d8a',
      wheelStops: ['#f9a8d4', '#ff3d8a', '#be185d', '#831843'],
      wheelStroke: '#9d174d',
    },
  },
  {
    id: 'golden_pretzel',
    name: 'GOLDEN PRETZEL PRO',
    taglineKey: 'board.golden_pretzel.tagline',
    stats: { carve: 95, speed: 95, pop: 96 },
    physics: { carveScale: 1.06, speedScale: 1.06, pumpScale: 1.06, popScale: 1.06 },
    wheelColor: '#ffd54a',
    deckScale: { x: 1.02, z: 1.02 },
    tailShape: 'pool_squash',
    goldTrail: true,
    metallic: true,
    unlockKey: 'board.unlockGolden',
    svgColors: {
      woodStops: ['#fef9c3', '#ffd54a', '#d97706', '#78350f'],
      deckStroke: '#92400e',
      pinstripe: '#fef08a',
      accent: '#ffd54a',
      wheelStops: ['#fef9c3', '#ffd54a', '#eab308', '#a16207'],
      wheelStroke: '#ca8a04',
    },
  },
];

export function isBoardUnlocked(board: SurfBoardSpec, progress: BoardUnlockProgress): boolean {
  switch (board.id) {
    case 'the_spiral':
      return true;
    case 'isar_swallowtail':
      return progress.rankLevel >= 2 || progress.totalCompletedMissions >= 3;
    case 'sunset_cruiser':
      return progress.rankLevel >= 3 || progress.totalCompletedMissions >= 6;
    case 'golden_pretzel':
      return progress.rankLevel >= 4 || progress.bestSessionScore >= 25000;
  }
}

export function getBoardById(id: string | null | undefined): SurfBoardSpec {
  return SURF_BOARDS.find((b) => b.id === id) ?? SURF_BOARDS[0];
}

export function getSelectedBoardId(): SurfBoardId {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(BOARD_STORAGE_KEY);
      if (saved && SURF_BOARDS.some((b) => b.id === saved)) {
        return saved as SurfBoardId;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_BOARD_ID;
}

export function setSelectedBoardId(id: SurfBoardId): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BOARD_STORAGE_KEY, id);
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Exact 2D deck half-width samples [zMeters, halfWidthMeters] extracted directly
 * from the in-game 3D DeckMesh in public/models/skater.glb (+Z = nose, -Z = tail).
 */
export const IN_GAME_DECK_NOSE_CHEST_SAMPLES: ReadonlyArray<[number, number]> = [
  [0.420, 0.0000],
  [0.416, 0.0228],
  [0.406, 0.0449],
  [0.388, 0.0656],
  [0.364, 0.0844],
  [0.333, 0.1006],
  [0.297, 0.1139],
  [0.256, 0.1240],
  [0.210, 0.1308],
  [0.161, 0.1346],
  [0.109, 0.1359],
  [0.082, 0.1360],
  [0.027, 0.1349],
];

const SQUASH_TAIL_SAMPLES: ReadonlyArray<[number, number]> = [
  [-0.027, 0.1331],
  [-0.082, 0.1309],
  [-0.135, 0.1283],
  [-0.186, 0.1256],
  [-0.233, 0.1229],
  [-0.277, 0.1202],
  [-0.316, 0.1177],
  [-0.349, 0.1154],
  [-0.377, 0.1135],
  [-0.398, 0.1121],
  [-0.412, 0.1097],
  [-0.420, 0.1027],
  [-0.424, 0.0660],
  [-0.425, 0.0000],
];

const SWALLOWTAIL_AFT_SAMPLES: ReadonlyArray<[number, number]> = [
  [-0.027, 0.1331],
  [-0.082, 0.1308],
  [-0.135, 0.1282],
  [-0.186, 0.1255],
  [-0.233, 0.1228],
  [-0.277, 0.1201],
  [-0.316, 0.1174],
  [-0.354, 0.1145],
  [-0.390, 0.1112],
  [-0.418, 0.1060],
  [-0.425, 0.0980],
  // Crisp swallowtail V-notch to centerline
  [-0.356, 0.0000],
];

const PINTAIL_HALF_OUTLINE: ReadonlyArray<[number, number]> = [
  // Sleek 35" surfskate pintail (~3.6:1 length-to-width): gently tapered surf nose,
  // slightly wider over the front surf-truck, flowing along slender rails into a classic pintail.
  [0.422, 0.0000],
  [0.416, 0.0222],
  [0.403, 0.0425],
  [0.379, 0.0629],
  [0.344, 0.0826],
  [0.300, 0.1005],
  [0.250, 0.1134],
  [0.191, 0.1208],
  [0.124, 0.1233],
  [0.053, 0.1227],
  [-0.024, 0.1193],
  [-0.100, 0.1128],
  [-0.176, 0.1023],
  [-0.250, 0.0875],
  [-0.318, 0.0678],
  [-0.371, 0.0462],
  [-0.404, 0.0284],
  [-0.422, 0.0142],
  [-0.428, 0.0000],
];

const POOL_SQUASH_AFT_SAMPLES: ReadonlyArray<[number, number]> = [
  [-0.027, 0.1338],
  [-0.082, 0.1322],
  [-0.135, 0.1304],
  [-0.186, 0.1285],
  [-0.233, 0.1266],
  [-0.277, 0.1246],
  [-0.316, 0.1227],
  [-0.349, 0.1208],
  [-0.377, 0.1188],
  [-0.398, 0.1165],
  [-0.413, 0.1118],
  [-0.421, 0.0990],
  [-0.4245, 0.0580],
  [-0.425, 0.0000],
];

function getHalfOutline(tailShape: SurfBoardTailShape): ReadonlyArray<[number, number]> {
  switch (tailShape) {
    case 'pintail':
      return PINTAIL_HALF_OUTLINE;
    case 'swallowtail':
      return [...IN_GAME_DECK_NOSE_CHEST_SAMPLES, ...SWALLOWTAIL_AFT_SAMPLES];
    case 'pool_squash':
      return [...IN_GAME_DECK_NOSE_CHEST_SAMPLES, ...POOL_SQUASH_AFT_SAMPLES];
    case 'squash':
    default:
      return [...IN_GAME_DECK_NOSE_CHEST_SAMPLES, ...SQUASH_TAIL_SAMPLES];
  }
}

export interface SurfBoardSvgGeometry {
  deckPath: string;
  insetPath: string;
  noseX: number;
  tailX: number;
  centerX: number;
  centerY: number;
  maxHalfHeight: number;
  frontPivotX: number;
  frontAxleX: number;
  rearPivotX: number;
  rearAxleX: number;
  wheelCenterOffsetY: number;
  wheelHalfLen: number;
  wheelHalfThick: number;
  axleLocknutY: number;
  swallowWingTipX: number;
  swallowWingTipYTop: number;
  swallowWingTipYBot: number;
  swallowNotchVertexX: number;
}

function buildSmoothClosedSvgPath(
  pts: ReadonlyArray<[number, number]>,
  sharpIndices?: Set<number>
): string {
  const n = pts.length;
  if (n < 3) return '';
  const fmt = (v: number) => v.toFixed(1);
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    if (sharpIndices && (sharpIndices.has(i) || sharpIndices.has((i + 1) % n))) {
      d += ` L${fmt(p2[0])} ${fmt(p2[1])}`;
      continue;
    }
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  return `${d} Z`;
}

/**
 * Compute exact 1:1 2D bottom-up surfskate SVG geometry in viewBox 320x100
 * directly from the 3D in-game deck contour, deckScale, and SkaterVisuals truck/wheel offsets.
 */
export function buildSurfBoardSvgGeometry(board: SurfBoardSpec): SurfBoardSvgGeometry {
  const scale = 312;
  const centerX = 160;
  const centerY = 50;
  const sx = board.deckScale.x;
  const sz = board.deckScale.z;

  const halfOutline = getHalfOutline(board.tailShape);

  const buildPath = (insetX: number, insetZ: number): string => {
    // Top rail: nose tip -> tail tip
    const topPts: [number, number][] = halfOutline.map(([z, w]) => {
      const zm = z * sz;
      const wm = Math.max(0, w * sx - insetX);
      const adjZ = wm === 0 ? zm - Math.sign(zm) * insetZ : zm;
      return [centerX - adjZ * scale, centerY - wm * scale];
    });
    // Bottom rail: reverse excluding shared centerline endpoints
    const botPts: [number, number][] = [];
    for (let i = halfOutline.length - 2; i >= 1; i--) {
      const [z, w] = halfOutline[i];
      const zm = z * sz;
      const wm = Math.max(0, w * sx - insetX);
      botPts.push([centerX - zm * scale, centerY + wm * scale]);
    }
    const allPts = [...topPts, ...botPts];

    let sharpIndices: Set<number> | undefined;
    if (board.tailShape === 'swallowtail') {
      // Keep crisp V-notch edges between wingtip -> notch vertex -> lower wingtip
      const tailWingTopIdx = halfOutline.length - 2;
      const notchIdx = halfOutline.length - 1;
      const tailWingBotIdx = halfOutline.length;
      sharpIndices = new Set([tailWingTopIdx, notchIdx, tailWingBotIdx]);
    }
    return buildSmoothClosedSvgPath(allPts, sharpIndices);
  };

  const noseZ = halfOutline[0][0] * sz;
  const tailZ = Math.min(...halfOutline.map(([z]) => z)) * sz;
  const maxHalfW = Math.max(...halfOutline.map(([, w]) => w)) * sx;

  // Match SkaterVisuals.ts: FrontTruckPivot at +0.25*sz (axle -0.030m aft), RearTruckPivot at -0.25*sz
  const frontPivotZ = 0.25 * sz;
  const frontAxleZ = frontPivotZ - 0.030;
  const rearPivotZ = -0.25 * sz;
  const rearAxleZ = rearPivotZ;

  // Match skater.glb wheel bounds: center ±0.090m, radius 0.035m, half-thickness 0.025m, locknut ±0.119m
  const wheelCenterOffsetY = 0.090 * scale;
  const wheelHalfLen = 0.035 * scale;
  const wheelHalfThick = 0.024 * scale;
  const axleLocknutY = 0.119 * scale;

  const wingTipSample = halfOutline[halfOutline.length - 2];
  const notchSample = halfOutline[halfOutline.length - 1];

  return {
    deckPath: buildPath(0, 0),
    insetPath: buildPath(0.011, 0.014),
    noseX: centerX - noseZ * scale,
    tailX: centerX - tailZ * scale,
    centerX,
    centerY,
    maxHalfHeight: maxHalfW * scale,
    frontPivotX: centerX - frontPivotZ * scale,
    frontAxleX: centerX - frontAxleZ * scale,
    rearPivotX: centerX - rearPivotZ * scale,
    rearAxleX: centerX - rearAxleZ * scale,
    wheelCenterOffsetY,
    wheelHalfLen,
    wheelHalfThick,
    axleLocknutY,
    swallowWingTipX: centerX - wingTipSample[0] * sz * scale,
    swallowWingTipYTop: centerY - wingTipSample[1] * sx * scale,
    swallowWingTipYBot: centerY + wingTipSample[1] * sx * scale,
    swallowNotchVertexX: centerX - notchSample[0] * sz * scale,
  };
}
