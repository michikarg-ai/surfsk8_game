import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { acquireFarolPeopleModels, FarolPeopleModels, FarolPerson, FarolPersonLook } from './FarolPeople';

/**
 * Everything in Dogtown Backyard that moves or is painted: fence art, laundry, barbecue smoke, falling jacaranda
 * petals, birds on the power line, butterflies, a cat, the TV and record player, the glow of the string lights,
 * and the friends who hang out (two of them jamming in the garage).
 *
 * The still objects these belong to come from scripts/generate_dogtown_pool.py; positions below follow that file.
 * ImGefildeScene owns the one instance: attach() after loading the park, clear() when leaving it.
 */

type Quality = 'high' | 'medium' | 'low';

const BBQ = new THREE.Vector3(-19.2, 1.12, -15.2);
const TV = new THREE.Vector3(-1.72, 1.04, -22.21);
const RECORD = new THREE.Vector3(-6.4, 0.756, -18.35);
const POOL_LAMP = new THREE.Vector3(-9.95, -0.86, 0.5);
/** Between the front paws of the cat; `CAT_AT` in the generator */
const CAT = new THREE.Vector3(11.9, 1.68, 16.63);
const GARAGE_BULB = new THREE.Vector3(-15.2, 2.06, -20.4);
/** Outermost wire of the span south-west of the yard, see `poles` in the generator */
const WIRE = { a: new THREE.Vector3(-24.6, 9.3, 27.3), b: new THREE.Vector3(0.4, 9.3, 26.5), sag: 0.62 };

const FENCE_ART_W = 2048;
const FENCE_ART_H = 1024;

type GlslPatch = (shader: THREE.WebGLProgramParametersWithUniforms) => void;

const UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

/** Small repeatable random numbers, so the yard looks the same on every visit */
function randomizer(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function canvas2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function tinted(geo: THREE.BufferGeometry, hex: number, extra?: { name: string; value: number }): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  g.deleteAttribute('uv');
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (extra) g.setAttribute(extra.name, new THREE.BufferAttribute(new Float32Array(n).fill(extra.value), 1));
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return g;
}

// ---------------------------------------------------------------------------------------------------------------
// Painted things
// ---------------------------------------------------------------------------------------------------------------

/** Upper part: the mural. Lower part: sign, posters, small lettering. All names are invented. */
function paintFenceArt(): HTMLCanvasElement {
  const [cv, x] = canvas2d(FENCE_ART_W, FENCE_ART_H);
  const rnd = randomizer(75);
  const W = FENCE_ART_W;
  const H = 432;

  x.save();
  x.beginPath();
  // Brushed outline instead of a hard rectangle
  x.moveTo(10, 26);
  for (let i = 0; i <= 40; i++) x.lineTo(10 + (i / 40) * (W - 20), 12 + rnd() * 12);
  for (let i = 0; i <= 10; i++) x.lineTo(W - 8 - rnd() * 12, 20 + (i / 10) * (H - 40));
  for (let i = 40; i >= 0; i--) x.lineTo(10 + (i / 40) * (W - 20), H - 12 - rnd() * 12);
  x.closePath();
  x.clip();
  x.fillStyle = '#f3e3bf';
  x.fillRect(0, 0, W, H);
  // Sun with stripes running out of it into a wave
  const sun = { x: 1500, y: 300 };
  const rings = ['#f6c453', '#f19a3e', '#e4652f', '#c73e3a', '#7f2f4c'];
  for (let i = rings.length - 1; i >= 0; i--) {
    x.fillStyle = rings[i];
    x.beginPath();
    x.arc(sun.x, sun.y, 96 + i * 46, 0, Math.PI * 2);
    x.fill();
  }
  const band = (off: number, w: number, color: string): void => {
    x.strokeStyle = color;
    x.lineWidth = w;
    x.lineCap = 'butt';
    x.beginPath();
    x.moveTo(-40, 330 + off);
    x.bezierCurveTo(260, 330 + off, 360, 150 + off * 0.9, 640, 170 + off);
    x.bezierCurveTo(930, 190 + off, 980, 372 + off * 0.8, 1300, 356 + off * 0.8);
    x.bezierCurveTo(1580, 342 + off * 0.8, 1800, 300 + off, 2100, 330 + off);
    x.stroke();
  };
  [['#1f6f78', 0], ['#2f9c95', 34], ['#79c7b5', 68], ['#f3e3bf', 96], ['#e4652f', 122], ['#f6c453', 152], ['#1f6f78', 186], ['#184d5b', 222]].forEach(
    ([c, o]) => band(o as number, 36, c as string)
  );
  // A skater leaning into the wave: deep crouch, one hand down
  x.save();
  x.translate(742, 128);
  x.rotate(0.10);
  x.fillStyle = x.strokeStyle = '#1b1e2b';
  x.lineCap = x.lineJoin = 'round';
  const limb = (w: number, ...pts: number[]): void => {
    x.lineWidth = w;
    x.beginPath();
    x.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 4) x.quadraticCurveTo(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
    x.stroke();
  };
  limb(26, -8, -8, 44, -22, 42, 18); // front leg
  limb(16, 42, 14, 46, 26, 44, 40);
  limb(26, -8, -8, -58, -18, -46, 16); // back leg
  limb(16, -46, 14, -48, 28, -44, 40);
  limb(36, -10, -12, -8, -44, 18, -66); // back
  limb(14, 18, -68, 58, -78, 92, -104); // leading arm
  limb(14, 10, -62, -34, -58, -62, -22); // trailing arm
  x.beginPath();
  x.ellipse(36, -92, 17, 20, 0.35, 0, Math.PI * 2);
  x.fill();
  x.beginPath(); // hair in the wind
  x.moveTo(44, -112);
  x.quadraticCurveTo(4, -122, -22, -96);
  x.quadraticCurveTo(0, -100, 20, -78);
  x.fill();
  x.lineWidth = 9;
  x.beginPath();
  x.moveTo(-86, 36);
  x.quadraticCurveTo(-74, 50, -60, 50);
  x.lineTo(62, 50);
  x.quadraticCurveTo(76, 50, 90, 38);
  x.stroke();
  x.fillStyle = '#e4652f';
  for (const wx of [-46, 46]) {
    x.beginPath();
    x.arc(wx, 62, 10, 0, Math.PI * 2);
    x.fill();
  }
  x.restore();
  // Lettering, brushed
  x.textBaseline = 'alphabetic';
  x.lineJoin = 'round';
  const word = (t: string, px: number, py: number, size: number, rot: number, fill: string): void => {
    x.save();
    x.translate(px, py);
    x.rotate(rot);
    x.font = `italic 900 ${size}px "Barlow Condensed", "Arial Narrow", Impact, sans-serif`;
    x.lineWidth = size * 0.17;
    x.strokeStyle = '#1b1e2b';
    x.strokeText(t, 0, 0);
    x.fillStyle = fill;
    x.fillText(t, 0, 0);
    x.restore();
  };
  word('NO WATER?', 60, 150, 142, -0.05, '#f6c453');
  word('NO PROBLEM!', 1015, 190, 150, -0.03, '#fbf1d8');
  x.restore();

  // --- Lower half ---
  const wood = (px: number, py: number, w: number, h: number, base: string): void => {
    x.fillStyle = base;
    x.fillRect(px, py, w, h);
    for (let i = 0; i < 90; i++) {
      x.fillStyle = `rgba(90,60,30,${0.03 + rnd() * 0.06})`;
      x.fillRect(px, py + rnd() * h, w, 1 + rnd() * 2);
    }
  };
  // NO SKATING, corrected by hand
  wood(20, 470, 620, 420, '#f2ead8');
  x.strokeStyle = '#b3261e';
  x.lineWidth = 16;
  x.strokeRect(42, 492, 576, 376);
  x.fillStyle = '#b3261e';
  x.textAlign = 'center';
  x.font = '900 150px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  x.fillText('NO', 160, 640);
  x.fillText('SKATING', 330, 780);
  x.font = '700 42px "Barlow Condensed", "Arial Narrow", sans-serif';
  x.fillText('THIS MEANS YOU — THE NEIGHBOR', 330, 840);
  x.strokeStyle = '#1a5fb0';
  x.lineCap = 'round';
  x.lineWidth = 22;
  x.beginPath();
  x.moveTo(72, 646);
  x.bezierCurveTo(130, 580, 180, 610, 252, 520);
  x.stroke();
  x.beginPath();
  x.moveTo(70, 528);
  x.bezierCurveTo(130, 570, 190, 600, 256, 644);
  x.stroke();
  x.save();
  x.translate(432, 622);
  x.rotate(-0.1);
  x.font = 'italic 900 112px "Barlow Condensed", "Comic Sans MS", cursive';
  x.fillStyle = '#1a5fb0';
  x.fillText('LOTS OF', 0, 0);
  x.restore();

  const poster = (px: number, bg: string, draw: () => void): void => {
    x.save();
    x.translate(px, 470);
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(300, 0);
    x.lineTo(300, 340);
    x.lineTo(262, 420); // torn, folded corner
    x.lineTo(0, 420);
    x.closePath();
    x.clip();
    x.fillStyle = bg;
    x.fillRect(0, 0, 300, 420);
    draw();
    x.globalAlpha = 0.16; // folds and sun bleach
    x.fillStyle = '#ffffff';
    x.fillRect(148, 0, 3, 420);
    x.fillRect(0, 208, 300, 3);
    x.fillStyle = '#fff3d0';
    x.fillRect(0, 0, 300, 420);
    x.restore();
    x.fillStyle = 'rgba(255,255,250,0.95)';
    x.beginPath();
    x.moveTo(px + 300, 810);
    x.lineTo(px + 262, 890);
    x.lineTo(px + 254, 816);
    x.fill();
  };
  const head = (t: string, y: number, size: number, c: string): void => {
    x.font = `900 ${size}px "Barlow Condensed", "Arial Narrow", Impact, sans-serif`;
    x.fillStyle = c;
    x.fillText(t, 150, y);
  };
  poster(680, '#3b2454', () => {
    for (let i = 9; i > 0; i--) {
      x.strokeStyle = ['#f6c453', '#e4652f', '#d8437c'][i % 3];
      x.lineWidth = 12;
      x.beginPath();
      for (let k = 0; k <= 60; k++) {
        const a = (k / 60) * Math.PI * 2;
        const r = i * 15 + 9 * Math.sin(a * 5 + i * 0.5);
        x.lineTo(150 + Math.cos(a) * r, 225 + Math.sin(a) * r);
      }
      x.stroke();
    }
    head('THE DRY', 62, 62, '#fbf1d8');
    head('DEEP ENDS', 116, 62, '#fbf1d8');
    head('LIVE IN THE GARAGE', 398, 34, '#f6c453');
  });
  poster(1000, '#f0b63a', () => {
    x.fillStyle = '#d2492a';
    x.beginPath();
    x.arc(150, 250, 105, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#1b1e2b';
    x.beginPath(); // a lone palm
    x.moveTo(140, 400);
    x.quadraticCurveTo(160, 290, 146, 212);
    x.lineTo(154, 212);
    x.quadraticCurveTo(172, 300, 160, 400);
    x.fill();
    for (let k = 0; k < 9; k++) {
      const a = -Math.PI + (k / 8) * Math.PI;
      x.beginPath();
      x.moveTo(150, 212);
      x.quadraticCurveTo(150 + Math.cos(a) * 60, 172 + Math.sin(a) * 40, 150 + Math.cos(a) * 92, 222 + Math.sin(a) * 34);
      x.quadraticCurveTo(150 + Math.cos(a) * 52, 192 + Math.sin(a) * 30, 150, 220);
      x.fill();
    }
    head('SUNDOWN', 66, 68, '#1b1e2b');
    head('BACKYARD JAM', 112, 44, '#1b1e2b');
  });
  poster(1320, '#e8dfc8', () => {
    x.strokeStyle = '#1f6f78';
    x.lineWidth = 10;
    x.beginPath();
    x.ellipse(105, 250, 62, 52, 0, 0, Math.PI * 2);
    x.ellipse(200, 258, 46, 40, 0, 0, Math.PI * 2);
    x.stroke();
    x.fillStyle = '#79c7b5';
    x.fill();
    head('EMPTY POOL', 68, 60, '#c73e3a');
    head('WANTED', 128, 72, '#c73e3a');
    head('ASK FOR RITA', 372, 40, '#1b1e2b');
    head('BRING BROOMS', 404, 30, '#1b1e2b');
  });
  // Chalked tally and arrow
  x.textAlign = 'left';
  x.fillStyle = 'rgba(250,246,232,0.92)';
  x.font = 'italic 900 96px "Barlow Condensed", "Arial Narrow", sans-serif';
  x.fillText('DEEP END', 1660, 560);
  x.lineWidth = 14;
  x.strokeStyle = 'rgba(250,246,232,0.92)';
  x.beginPath();
  x.moveTo(1670, 620);
  x.quadraticCurveTo(1840, 660, 1990, 610);
  x.moveTo(1940, 580);
  x.lineTo(1994, 608);
  x.lineTo(1952, 656);
  x.stroke();

  // Paint worn off where the boards are rough, and the gaps between the pickets of the mural
  x.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 700; i++) {
    x.fillStyle = `rgba(0,0,0,${0.2 + rnd() * 0.5})`;
    x.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 6 + rnd() * 42);
  }
  x.fillStyle = 'rgba(0,0,0,0.75)';
  const gaps = 9.5 / 0.142;
  for (let i = 0; i <= gaps; i++) x.fillRect((i / gaps) * W - 1, 0, 2.4, H);
  x.globalCompositeOperation = 'source-over';
  return cv;
}

/** Cloths side by side: towel, T-shirt, flowered sheet, jeans, socks. Transparent outside their outline. */
function paintLaundry(): HTMLCanvasElement {
  const [cv, x] = canvas2d(1024, 512);
  const rnd = randomizer(9);
  // Towel 0..170
  ['#f4ecd8', '#e4652f', '#f4ecd8', '#f6c453', '#f4ecd8', '#2f9c95'].forEach((c, i) => {
    x.fillStyle = c;
    for (let y = 0; y < 6; y++) x.fillRect(4, i * 14 + y * 84, 160, 14);
  });
  // T-shirt 180..420
  x.fillStyle = '#e9d9b4';
  x.beginPath();
  x.moveTo(240, 4);
  x.quadraticCurveTo(300, 40, 360, 4);
  x.lineTo(418, 50);
  x.lineTo(384, 122);
  x.lineTo(358, 100);
  x.lineTo(362, 380);
  x.lineTo(238, 380);
  x.lineTo(242, 100);
  x.lineTo(216, 122);
  x.lineTo(182, 50);
  x.closePath();
  x.fill();
  x.save();
  x.clip();
  ['#c73e3a', '#e4652f', '#f6c453'].forEach((c, i) => {
    x.fillStyle = c;
    x.fillRect(180, 160 + i * 22, 240, 16);
  });
  x.restore();
  // Sheet 430..760
  x.fillStyle = '#f6f1e4';
  x.fillRect(432, 4, 326, 480);
  for (let i = 0; i < 46; i++) {
    const cx = 446 + rnd() * 300;
    const cy = 18 + rnd() * 452;
    const c = ['#e4a53a', '#d8744a', '#79a7a0'][i % 3];
    for (let k = 0; k < 6; k++) {
      x.fillStyle = c;
      x.beginPath();
      x.arc(cx + Math.cos((k * Math.PI) / 3) * 11, cy + Math.sin((k * Math.PI) / 3) * 11, 8, 0, Math.PI * 2);
      x.fill();
    }
    x.fillStyle = '#7a4a2a';
    x.beginPath();
    x.arc(cx, cy, 6, 0, Math.PI * 2);
    x.fill();
  }
  // Jeans 770..920
  x.fillStyle = '#4a6a96';
  x.beginPath();
  x.moveTo(790, 4);
  x.lineTo(900, 4);
  x.lineTo(912, 200);
  x.lineTo(922, 480);
  x.lineTo(858, 480);
  x.lineTo(846, 180);
  x.lineTo(832, 480);
  x.lineTo(768, 480);
  x.lineTo(778, 200);
  x.closePath();
  x.fill();
  x.strokeStyle = '#d9a452';
  x.lineWidth = 2.5;
  x.stroke();
  x.fillStyle = '#6f8fb6';
  x.fillRect(796, 120, 30, 220);
  x.fillRect(866, 120, 30, 220);
  // Socks 930..1020
  for (const [sx, c] of [[934, '#c73e3a'], [980, '#2f9c95']] as [number, string][]) {
    x.fillStyle = '#f6f1e4';
    x.beginPath();
    x.moveTo(sx, 4);
    x.lineTo(sx + 26, 4);
    x.lineTo(sx + 26, 150);
    x.quadraticCurveTo(sx + 42, 176, sx + 20, 190);
    x.quadraticCurveTo(sx - 2, 176, sx, 150);
    x.closePath();
    x.fill();
    x.fillStyle = c;
    x.fillRect(sx, 18, 26, 9);
    x.fillRect(sx, 34, 26, 9);
  }
  return cv;
}

function softDot(): THREE.CanvasTexture {
  const [cv, x] = canvas2d(64, 64);
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.14)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

// ---------------------------------------------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------------------------------------------

type Role = 'lounge' | 'sit' | 'dangle' | 'drums' | 'guitar' | 'photo';

interface FriendSpec {
  role: Role;
  /** Place of the hips (seated) or feet (standing), and the way they face */
  x: number;
  z: number;
  yaw: number;
  /** Height of the seat */
  seat: number;
  look: FarolPersonLook;
}

const look = (o: Partial<FarolPersonLook> & Pick<FarolPersonLook, 'sex' | 'top' | 'pants' | 'hair'>): FarolPersonLook => ({
  height: o.sex === 'male' ? 1.79 : 1.68,
  topAccent: o.top,
  shoes: 0xe8e2d2,
  skin: 0xd6a07c,
  padding: 0,
  hat: 'none',
  prop: 'none',
  ...o,
});

/** Each person is about 40,000 triangles, so only the first few of the list below are there */
const FRIEND_COUNT: Record<Quality, number> = { high: 3, medium: 2, low: 0 };

// Most important first. Lighter people for the distance could bring in the rest.
const FRIENDS: readonly FriendSpec[] = [
  { role: 'dangle', x: -9.7, z: 16.72, yaw: Math.PI, seat: 1.68, look: look({ sex: 'female', top: 0xe8b040, pants: 0x4a6a96, hair: 0x7a4a26 }) },
  { role: 'drums', x: -15.15, z: -21.66, yaw: 0, seat: 0.55, look: look({ sex: 'male', top: 0xc8452e, pants: 0x35507a, hair: 0x4a2f1c }) },
  { role: 'guitar', x: -16.35, z: -19.55, yaw: 0.25, seat: 0, look: look({ sex: 'female', top: 0x2d7f86, pants: 0x7a3b2a, hair: 0xb98a4e, skin: 0xe0b08c }) },
  { role: 'lounge', x: -18.9 - 0.25 * 0.909, z: 14.0 + 0.25 * 0.416, yaw: 2.0, seat: 0.335, look: look({ sex: 'male', top: 0xf1e6cd, topAccent: 0x2f9c95, pants: 0x8a6a48, hair: 0xc79a5a, hat: 'cap', hatColor: 0xd8542e }) },
  { role: 'photo', x: -16.3, z: 12.3, yaw: 2.45, seat: 0, look: look({ sex: 'male', top: 0x6d8f62, pants: 0x3a4658, hair: 0x20160f, skin: 0x9a6a48, prop: 'camera' }) },
];

/** The parts of FarolPerson this file drives itself, because FarolPerson only knows how to stand and walk. */
interface PersonRig {
  pelvisY: number;
  time: number;
  chestYaw: number;
  headYaw: number;
  headPitch: number;
  solve(dt: number): void;
}

class Friend {
  readonly person: FarolPerson;
  private readonly rig: PersonRig;
  private readonly props: THREE.Object3D[] = [];
  private readonly owned: { dispose: () => void }[] = [];
  private headYaw = 0;
  private headPitch = 0;
  private shot = 0;
  readonly eye: THREE.Vector3;

  constructor(models: FarolPeopleModels, readonly spec: FriendSpec, private readonly phase: number, parent: THREE.Object3D) {
    this.person = new FarolPerson(models, spec.look, `Dogtown_Friend_${spec.role}`);
    this.rig = this.person as unknown as PersonRig;
    this.person.place(spec.x, spec.z, spec.yaw, () => 0);
    parent.add(this.person.root);
    this.eye = new THREE.Vector3(spec.x, spec.seat + (spec.seat > 0 ? 0.75 : 1.6), spec.z);
    if (spec.role === 'drums') this.addSticks(parent);
    if (spec.role === 'guitar') this.addGuitar();
  }

  private own<T extends { dispose: () => void }>(o: T): T {
    this.owned.push(o);
    return o;
  }

  private addSticks(parent: THREE.Object3D): void {
    const geo = this.own(new THREE.CylinderGeometry(0.004, 0.0075, 0.4, 6));
    geo.translate(0, 0.13, 0);
    const mat = this.own(new THREE.MeshStandardMaterial({ color: 0xe2c08a, roughness: 0.6 }));
    for (let i = 0; i < 2; i++) {
      const stick = new THREE.Mesh(geo, mat);
      this.props.push(stick);
      parent.add(stick);
    }
  }

  private addGuitar(): void {
    const s = new THREE.Shape();
    s.moveTo(0, -0.2);
    s.bezierCurveTo(0.13, -0.21, 0.19, -0.14, 0.17, -0.05);
    s.bezierCurveTo(0.16, 0, 0.12, 0.02, 0.13, 0.08);
    s.bezierCurveTo(0.15, 0.15, 0.14, 0.2, 0.09, 0.21);
    s.bezierCurveTo(0.06, 0.18, 0.05, 0.13, 0, 0.13);
    s.bezierCurveTo(-0.05, 0.13, -0.05, 0.2, -0.1, 0.2);
    s.bezierCurveTo(-0.15, 0.17, -0.14, 0.1, -0.12, 0.06);
    s.bezierCurveTo(-0.11, 0.0, -0.16, -0.02, -0.17, -0.07);
    s.bezierCurveTo(-0.18, -0.15, -0.12, -0.21, 0, -0.2);
    const body = new THREE.ExtrudeGeometry(s, { depth: 0.026, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 3, curveSegments: 10 });
    body.translate(0, 0, -0.013);
    const box = (w: number, h: number, d: number, y: number, z: number, c: number): THREE.BufferGeometry =>
      tinted(new THREE.BoxGeometry(w, h, d).translate(0, y, z), c);
    const geo = this.own(
      merged([
        tinted(body, 0xb3301f),
        box(0.13, 0.2, 0.004, -0.03, 0.023, 0xf3ecd8),
        box(0.075, 0.018, 0.008, -0.1, 0.028, 0x1a1a1a),
        box(0.075, 0.018, 0.008, -0.02, 0.028, 0x1a1a1a),
        box(0.045, 0.62, 0.024, 0.42, 0.02, 0x6b4126),
        box(0.075, 0.15, 0.016, 0.8, 0.012, 0xcda068),
      ])
    );
    const mat = this.own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28 }));
    const g = new THREE.Mesh(geo, mat);
    g.castShadow = true;
    this.person.root.add(g);
    this.props.push(g);
  }

  /** `cheer` 0..1, `beat` in quarter notes, `watch` = where the action is. */
  update(dt: number, time: number, beat: number, cheer: number, watch: THREE.Vector3): void {
    const { person: p, rig, spec } = this;
    const role = spec.role;
    const nod = Math.max(0, Math.sin(beat * Math.PI * 2 + this.phase)) ** 2;
    const toYaw = Math.atan2(watch.x - spec.x, watch.z - spec.z);
    const dist = Math.hypot(watch.x - spec.x, watch.z - spec.z);
    let want = THREE.MathUtils.euclideanModulo(toYaw - spec.yaw + Math.PI, Math.PI * 2) - Math.PI;
    want = Math.abs(want) > 2.2 ? 0 : THREE.MathUtils.clamp(want, -1.15, 1.15);
    const busy = role === 'drums' || role === 'guitar';
    if (busy) want = want * 0.35 + 0.25 * Math.sin(time * 0.4 + this.phase);
    const pitch = THREE.MathUtils.clamp(Math.atan2(this.eye.y - watch.y, Math.max(1, dist)), -0.4, 0.5);
    const ease = 1 - Math.exp(-dt * 4);
    this.headYaw += (want - this.headYaw) * ease;
    this.headPitch += ((busy ? 0.22 : pitch) - this.headPitch) * ease;

    if (role === 'photo') {
      // Follows the skater with the camera at the eye every now and then
      const t = (time * 0.09 + this.phase) % 1;
      const aim = t < 0.45 && dist < 24 ? 1 : 0;
      this.shot += (aim - this.shot) * (1 - Math.exp(-dt * 3));
      p.yaw += (THREE.MathUtils.euclideanModulo(toYaw - p.yaw + Math.PI, Math.PI * 2) - Math.PI) * (1 - Math.exp(-dt * 0.8));
      p.lookYaw = toYaw;
      p.lookPitch = pitch + 0.05 * nod;
      p.shoot = this.shot * (1 - cheer);
      p.startle = cheer;
      p.update(dt, () => 0);
      return;
    }

    rig.time += dt;
    rig.headYaw = this.headYaw;
    rig.chestYaw = this.headYaw * 0.3;
    rig.headPitch = this.headPitch + nod * (busy ? 0.2 : 0.11);
    const k = p.k;
    const sin = Math.sin(spec.yaw);
    const cos = Math.cos(spec.yaw);
    const wave = Math.sin(time * 9 + this.phase);
    const swing = Math.sin(time * 1.3 + this.phase);
    // World height of the soles, how far they are in front of the hips, and the lean of the back
    let soleY = 0;
    let ahead = 0.42 * k;
    let half = 0.14 * k;
    let lean = 0.06;
    if (role === 'lounge') {
      soleY = spec.seat + 0.03;
      ahead = 0.8 * k;
      half = 0.1;
      lean = -0.6 + 0.35 * cheer;
    } else if (role === 'dangle') {
      soleY = spec.seat - 0.46 * k;
      ahead = 0.33 * k;
    } else if (role === 'drums') {
      ahead = 0.36 * k;
      half = 0.24;
      lean = 0.16 + nod * 0.05;
    } else if (role === 'guitar') {
      ahead = 0;
      half = 0.17;
      lean = 0.05 + nod * 0.05;
    }
    p.lean = lean;
    p.x = spec.x;
    p.z = spec.z;
    p.yaw = spec.yaw;
    p.groundY = soleY;
    p.root.position.set(spec.x, soleY, spec.z);
    p.root.rotation.y = spec.yaw;
    for (let i = 0; i < 2; i++) {
      const f = p.feet[i];
      const side = i === 0 ? 1 : -1;
      const a = ahead + (role === 'dangle' ? 0.05 * Math.sin(time * 1.6 + i * 2.4 + this.phase) : 0);
      f.x = spec.x + sin * a + cos * side * half;
      f.z = spec.z + cos * a - sin * side * half;
      f.y = soleY + (role === 'drums' && i === 1 ? 0.02 * nod : 0);
      f.yaw = spec.yaw + side * 0.18;
      f.nx = f.nz = 0;
      f.ny = 1;
      f.swing = -1;
      f.lift = 0;
      f.heel = role === 'guitar' && i === 1 ? 0.22 * nod : 0;
      if (role === 'lounge') {
        // Toes up, heels on the webbing
        f.nx = -sin * 0.85;
        f.nz = -cos * 0.85;
        f.ny = 0.53;
      } else if (role === 'dangle') {
        f.nx = -sin * 0.25;
        f.nz = -cos * 0.25;
        f.ny = 0.97;
      }
    }
    // With dt = 0 the solver keeps the hip height it is given and bends the knees to match
    rig.pelvisY = role === 'guitar' ? 0.945 * k - 0.02 * nod : spec.seat - soleY + 0.095 * k;

    const hand = (i: number, x: number, y: number, z: number, w = 1): void => {
      p.holdPos[i].set(spec.x + cos * x + sin * z, soleY + y, spec.z - sin * x + cos * z);
      p.hold[i] = w;
    };
    const seat = spec.seat - soleY;
    if (role === 'drums') {
      const hat = Math.abs(Math.sin(beat * Math.PI * 2)) ** 0.6;
      const snare = Math.abs(Math.sin(beat * Math.PI)) ** 0.5;
      hand(1, -0.2 + 0.02 * wave, 0.88 + 0.17 * hat, 0.40);
      hand(0, 0.3, 0.80 + 0.22 * snare, 0.36);
    } else if (role === 'guitar') {
      hand(1, -0.14, 1.02 + 0.045 * Math.sin(beat * Math.PI * 4), 0.27);
      hand(0, 0.42 + 0.05 * Math.sin(beat * Math.PI * 0.5), 1.27, 0.25);
      const g = this.props[0];
      g.position.set(-0.06, 1.04 - 0.02 * nod, 0.2);
      g.rotation.set(0.05, 0.12, -1.13);
    } else if (cheer > 0.01) {
      hand(0, 0.3 + 0.06 * wave, seat + 1.12, 0.12, cheer);
      hand(1, -0.3 + 0.06 * wave, seat + 1.12, 0.12, cheer);
    } else if (role === 'lounge') {
      hand(0, 0.33, seat + 0.24, 0.08);
      hand(1, -0.33, seat + 0.24, 0.08);
    } else {
      hand(0, 0.26, seat + 0.03, 0.03 + 0.01 * swing);
      hand(1, -0.13, seat + 0.17, 0.30);
    }
    rig.solve(0);
    if (role === 'drums') {
      for (let i = 0; i < 2; i++) {
        const st = this.props[i];
        st.position.copy(p.holdPos[i]);
        _p.set((i === 0 ? 0.05 : -0.3) - 0, i === 0 ? -0.30 : -0.12, 1).normalize();
        st.quaternion.setFromUnitVectors(UP, _p);
      }
    }
  }

  dispose(): void {
    this.person.dispose();
    for (const o of this.props) o.removeFromParent();
    for (const o of this.owned) o.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------

interface Bird {
  perch: THREE.Vector3;
  yaw: number;
  /** Seconds into the flight, negative = sitting */
  t: number;
  radius: number;
  phase: number;
  size: number;
}

export class DogtownYardLife {
  private group: THREE.Group | null = null;
  private readonly mats = new Map<string, THREE.MeshStandardMaterial>();
  private readonly owned = new Set<{ dispose: () => void }>();
  private readonly uTime = { value: 0 };
  private readonly uLight = { value: new THREE.Color(1, 1, 1) };
  private readonly uGlow = { value: 0.25 };
  private readonly backAmount = { value: 1 };
  private readonly uNight = { value: 0 };
  private readonly camera = new THREE.Vector3(12, 2, -8);
  private readonly watch = new THREE.Vector3();
  private night = false;
  private quality: Quality = 'high';
  private last = -1;
  private frame = 0;
  private cheerUntil = -1;
  private cheerLevel = 0;
  private time = 0;

  private birds: Bird[] = [];
  private birdMesh: THREE.InstancedMesh | null = null;
  private birdFlap: THREE.InstancedBufferAttribute | null = null;
  private birdsNext = 25;
  private butterflies: THREE.InstancedMesh | null = null;
  private butterflyFlap: THREE.InstancedBufferAttribute | null = null;
  private petals: THREE.InstancedMesh | null = null;
  private record: THREE.Mesh | null = null;
  private readonly uCatHead = { value: 0 };
  private lease: { ready: Promise<FarolPeopleModels | null>; release: () => void } | null = null;
  private friends: Friend[] = [];
  private models: FarolPeopleModels | null = null;

  /** Only the yard itself and the palm trunks cast shadows: far, small, thin and transparent things do not. */
  static castsShadow(mesh: THREE.Mesh): boolean {
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name ?? '';
    // glTF primitives arrive as children named after their mesh
    if (/Pool_Tiles|Dogtown_Far|Dogtown_Hood|Dogtown_StringLights|Dogtown_Driveway|Dogtown_Vines|Dogtown_Trees|Palm_Fronds|Palm_Thatch/.test(`${mesh.name} ${mesh.parent?.name ?? ''}`)) return false;
    return !/Glass|Window|EdisonBulb|Interior|Lawn|PoolLight|Pool_Tiles|Cat|Gloss|Metal|Shingle|PatioSlab|Palm_Fronds|Palm_?Thatch/.test(mat);
  }

  attach(parent: THREE.Object3D, quality: Quality, anisotropy: number, sunDir: { value: THREE.Vector3 }): void {
    this.clear();
    this.quality = quality;
    this.patchMaterials(parent, sunDir);
    this.patchCat();
    const bulbs = this.findBulbs(parent);
    const group = new THREE.Group();
    group.name = 'Dogtown_YardLife';
    parent.add(group);
    this.group = group;
    this.buildFenceArt(group, anisotropy);
    this.buildLaundry(group);
    this.buildGlow(group, bulbs);
    this.buildSmoke(group);
    this.buildTvAndRecord(group);
    this.buildPetals(group);
    this.buildBirds(group);
    this.buildButterflies(group);
    this.setNight(this.night);
    this.applyQuality();
  }

  /** Friends throw their arms up; for a big air or a finished challenge. */
  cheer(seconds = 2.2): void {
    this.cheerUntil = this.time + seconds;
  }

  setCamera(camera: THREE.Camera): void {
    camera.getWorldPosition(this.camera);
    // The skater rolls about four metres in front of the camera
    camera.getWorldDirection(this.watch);
    this.watch.multiplyScalar(4).add(this.camera);
  }

  setQuality(quality: Quality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    if (this.group) this.applyQuality();
  }

  setNight(night: boolean): void {
    this.night = night;
    this.backAmount.value = night ? 0.05 : 1;
    this.uNight.value = night ? 1 : 0;
    this.uGlow.value = night ? 1 : 0.22;
    this.uLight.value.setHex(night ? 0x39465f : 0xffd2a4);
    const set = (name: string, hex: number, intensity: number): void => {
      const m = this.mats.get(name);
      if (!m) return;
      m.emissive.setHex(hex);
      m.emissiveIntensity = intensity;
    };
    set('Dogtown_Interior_Mat', 0xffc890, night ? 0.8 : 0.16);
    set('Dogtown_Window_Mat', 0xffffff, night ? 1.25 : 0.14);
    set('Dogtown_EdisonBulb_Mat', 0xffffff, night ? 4.5 : 1.7);
    set('Dogtown_PoolLight_Mat', 0xc8fff4, night ? 3.2 : 0.3);
    set('Dogtown_PoolPlaster_Mat', 0x0e7f92, night ? 0.3 : 0);
  }

  clear(): void {
    this.lease?.release();
    this.lease = null;
    this.models = null;
    this.friends.forEach((f) => f.dispose());
    this.friends = [];
    this.group?.removeFromParent();
    this.group = null;
    this.birdMesh?.dispose();
    this.butterflies?.dispose();
    this.petals?.dispose();
    this.birdMesh = this.butterflies = this.petals = null;
    this.birdFlap = this.butterflyFlap = null;
    this.record = null;
    this.birds = [];
    for (const o of this.owned) o.dispose();
    this.owned.clear();
    this.mats.clear();
    this.last = -1;
    this.cheerUntil = -1;
    this.cheerLevel = 0;
  }

  update(timeSec: number): void {
    if (!this.group) return;
    const dt = this.last < 0 ? 0.016 : THREE.MathUtils.clamp(timeSec - this.last, 0, 0.1);
    this.last = timeSec;
    this.time += dt;
    const t = this.time;
    this.frame++;
    this.uTime.value = t;
    if (this.record) this.record.rotation.y = -t * 3.49; // 33 1/3 rpm
    // The cat follows the skater with its head
    const turn = Math.atan2(this.watch.x - CAT.x, this.watch.z - CAT.z) - Math.PI;
    const look = THREE.MathUtils.clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -0.95, 0.95);
    this.uCatHead.value += (look - this.uCatHead.value) * Math.min(1, dt * 2.5);
    if (this.quality !== 'low') {
      this.updateBirds(dt, t);
      this.updateButterflies(t);
    }
    this.updateFriends(dt, t);
  }

  // --- Static park materials -----------------------------------------------------------------------------------

  private own<T extends { dispose: () => void }>(o: T): T {
    this.owned.add(o);
    return o;
  }

  private patch(mat: THREE.Material, key: string, fn: GlslPatch): void {
    mat.onBeforeCompile = fn;
    mat.customProgramCacheKey = () => `dogtown-${key}`;
  }

  private patchMaterials(root: THREE.Object3D, sunDir: { value: THREE.Vector3 }): void {
    root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.name) return;
      this.mats.set(m.name, m);
      // Every group sits at the origin, so three.js cannot sort them by distance: near things first, then what
      // the fence and the house mostly hide
      const where = `${o.name} ${o.parent?.name ?? ''}`;
      o.renderOrder = /Dogtown_Far/.test(where) ? 4 : /Dogtown_Hood/.test(where) ? 3 : /Trees|Palm|Vines/.test(where) ? 2 : /Yard/.test(where) ? 1 : 0;
    });
    // Lamps and rooms glow in their own vertex colour
    for (const name of ['Dogtown_Interior_Mat', 'Dogtown_Window_Mat', 'Dogtown_EdisonBulb_Mat']) {
      const m = this.mats.get(name);
      if (m)
        this.patch(m, 'glow', (s) => {
          s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= diffuseColor.rgb;');
        });
    }
    const glass = this.mats.get('Dogtown_Glass_Mat');
    if (glass) glass.depthWrite = false;
    const leaf = this.mats.get('Dogtown_Foliage_Mat');
    if (leaf) {
      // Leaves against the sun light up; the wind moves them a little
      this.patch(leaf, 'foliage', (s) => {
        s.uniforms.uBackSun = sunDir;
        s.uniforms.uBackAmount = this.backAmount;
        s.uniforms.uTime = this.uTime;
        s.uniforms.uNight = this.uNight;
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            float amp = 0.012 + 0.0035 * clamp(position.y, 0.0, 9.0);
            float w = uTime * 1.3 + dot(position.xz, vec2(0.6, 0.45));
            transformed.x += amp * (sin(w) + 0.5 * sin(w * 2.7 + position.y * 3.0));
            transformed.z += amp * 0.7 * cos(w * 1.2 + position.y * 2.0);
          }`
        );
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uBackSun;\nuniform float uBackAmount;\nuniform float uNight;')
          .replace(
            '#include <alphatest_fragment>',
            `#include <alphatest_fragment>
            {
              // Moonlight takes the colour out of blossoms, which would otherwise look lit from inside
              vec3 c = diffuseColor.rgb;
              float blossom = smoothstep(0.02, 0.35, (max(c.r, c.b) - c.g) / max(0.001, max(c.r, c.b)));
              float grey = dot(c, vec3(0.30, 0.59, 0.11));
              diffuseColor.rgb = mix(c, mix(vec3(grey) * vec3(1.05, 0.98, 0.90), c, 0.34) * 0.62, blossom * uNight);
            }`
          )
          .replace(
            '#include <lights_fragment_end>',
            `#include <lights_fragment_end>
            {
              vec3 sunView = normalize((viewMatrix * vec4(uBackSun, 0.0)).xyz);
              float through = pow(max(dot(-sunView, geometryViewDir), 0.0), 2.5);
              reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.0, 0.80, 0.50) * through * 0.75 * uBackAmount;
            }`
          );
      });
    }
  }

  /**
   * Fur of the cat. The model brings vertex colours as data: red = pale fur, green = metres along the body for the
   * stripes, blue = how open the spot is. Stripes, hairs, eyes and nose are drawn from the position at rest.
   */
  private patchCat(): void {
    const mat = this.mats.get('Dogtown_Cat_Mat');
    if (!mat) return;
    mat.envMapIntensity = 0.5;
    this.patch(mat, 'cat', (s) => {
      s.uniforms.uTime = this.uTime;
      s.uniforms.uNight = this.uNight;
      s.uniforms.uCatHead = this.uCatHead;
      s.uniforms.uCat = { value: CAT };
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime; uniform float uCatHead; uniform vec3 uCat;
          varying vec3 vCat; varying vec3 vCatN;
          mat2 catTurn(float y) {
            float a = uCatHead * smoothstep(0.245, 0.315, y);
            return mat2(cos(a), -sin(a), sin(a), cos(a));
          }`
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          vCat = position - uCat; vCatN = normal;
          objectNormal.xz = catTurn(vCat.y) * objectNormal.xz;`
        )
        .replace(
          '#include <begin_vertex>',
          `vec3 transformed = vCat;
          transformed.xz += normal.xz * 0.0022 * sin(uTime * 2.1) * smoothstep(0.05, 0.12, vCat.y) * smoothstep(0.27, 0.2, vCat.y);
          transformed.xz = catTurn(vCat.y) * (transformed.xz - vec2(0.0, -0.05)) + vec2(0.0, -0.05);
          transformed += uCat;`
        );
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uNight; varying vec3 vCat; varying vec3 vCatN;
          float catH(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
          float catNoise(vec3 p) {
            vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(mix(catH(i), catH(i + vec3(1,0,0)), f.x), mix(catH(i + vec3(0,1,0)), catH(i + vec3(1,1,0)), f.x), f.y),
                       mix(mix(catH(i + vec3(0,0,1)), catH(i + vec3(1,0,1)), f.x), mix(catH(i + vec3(0,1,1)), catH(i + vec3(1,1,1)), f.x), f.y), f.z);
          }
          float catHair, catGloss;`
        )
        .replace(
          '#include <color_fragment>',
          `{
            vec3 p = vCat; float ax = abs(p.x);
            float pix = max(length(dFdx(p)), length(dFdy(p)));
            float fine = 1.0 - smoothstep(0.0010, 0.0034, pix);
            float head = smoothstep(0.285, 0.305, p.y);
            float soft = catNoise(p * 60.0 + 7.0), mid = catNoise(p * vec3(230.0, 90.0, 230.0) + 3.0);
            // Hairs run down the body and back from the nose
            vec3 hp = mix(p * vec3(1250.0, 170.0, 1250.0), p * vec3(1300.0, 1300.0, 260.0), head);
            catHair = mix(0.5, 0.65 * catNoise(hp) + 0.35 * catNoise(hp * 1.9 + 11.0), fine);
            float w = 0.010 * (soft - 0.5) + 0.006 * (mid - 0.5);
            float stripe = smoothstep(0.15, 0.75, sin((vColor.g + w) * 6.2832 / 0.031)) * (0.55 + 0.45 * soft);
            float brow = smoothstep(0.347, 0.360, p.y) * smoothstep(0.10, 0.75, cos((ax - 0.0 + w * 0.5) * 6.2832 / 0.0155));
            float cheek = smoothstep(0.024, 0.032, ax) * smoothstep(0.350, 0.338, p.y) * smoothstep(0.15, 0.8, sin((p.y + (p.z + 0.09) * 0.45 + w) * 6.2832 / 0.0145));
            stripe = mix(stripe, max(brow, cheek) * 0.9, head);
            float pale = smoothstep(0.30, 0.75, vColor.r + 0.35 * (mid - 0.5));
            vec3 fur = mix(vec3(0.300, 0.165, 0.080), vec3(0.420, 0.250, 0.125), soft);
            fur = mix(fur, vec3(0.085, 0.042, 0.022), stripe * 0.80);
            fur = mix(fur, vec3(0.62, 0.52, 0.41), pale);
            float ring = length(vec2((ax - 0.0205) / 0.0165, (p.y - 0.342) / 0.0135));
            if (p.z < -0.085) fur = mix(fur, vec3(0.56, 0.42, 0.29), 0.7 * smoothstep(1.15, 0.9, ring));
            fur *= 0.55 + 0.90 * catHair;
            // Ear lining
            float lining = smoothstep(0.366, 0.374, p.y) * smoothstep(0.35, 0.75, dot(normalize(vCatN), normalize(vec3(sign(p.x) * 0.42, 0.0, -1.0)))) * smoothstep(0.402, 0.390, p.y);
            fur = mix(fur, vec3(0.40, 0.20, 0.155) * (0.7 + 0.6 * catHair), lining * 0.8);
            catGloss = 0.0;
            if (p.z < -0.085 && p.y > 0.300) {
              // Eyes: slanted almond, dark lid line, iris, slit by day and wide by night
              vec2 e = vec2(ax - 0.0205, p.y - 0.3415); e.y -= 0.22 * e.x;
              float lid = length(vec2(e.x / 0.0092, e.y / (0.0064 * (1.0 - 0.25 * e.x / 0.0098))));
              float aa = clamp(pix / 0.0085, 0.02, 0.5);
              fur = mix(fur, vec3(0.018, 0.012, 0.010), smoothstep(1.24 + aa, 1.14 - aa, lid));
              float r = length(e) / 0.0090;
              vec3 iris = mix(vec3(0.42, 0.40, 0.07), vec3(0.20, 0.26, 0.06), smoothstep(0.35, 0.9, r)) * (0.85 + 0.3 * mid);
              iris *= smoothstep(1.15, 0.85, r) * (0.65 + 0.35 * smoothstep(0.006, -0.002, e.y));
              float wide = mix(0.0017, 0.0052, uNight);
              iris = mix(iris, vec3(0.006), smoothstep(1.0 + aa, 1.0 - aa, length(vec2(e.x / wide, e.y / 0.0068))));
              float open = smoothstep(1.0 + aa, 1.0 - aa, lid);
              fur = mix(fur, iris, open);
              catGloss = open;
              // Nose and mouth
              float ny = (p.y - 0.3205) / 0.0085;
              float nose = smoothstep(0.0, 0.12, ny) * smoothstep(1.0, 0.8, ny) * smoothstep(1.1, 0.8, ax / (0.0014 + 0.0060 * ny)) * step(p.z, -0.115);
              fur = mix(fur, vec3(0.36, 0.135, 0.105), nose);
              float lip = smoothstep(0.0010 + pix, 0.0002, ax) * step(p.y, 0.3215) * step(0.3135, p.y);
              lip = max(lip, smoothstep(0.0011 + pix, 0.0002, abs(p.y - 0.3130 + 0.28 * ax)) * step(ax, 0.0095));
              fur = mix(fur, vec3(0.05, 0.025, 0.02), 0.5 * lip * step(p.z, -0.095));
            }
            // Toes
            if (p.y < 0.022 && p.z < -0.098) {
              float toe = abs(abs(ax - 0.0255) - 0.0050);
              fur *= 1.0 - 0.6 * smoothstep(0.0014 + pix, 0.0003, toe) * smoothstep(-0.098, -0.106, p.z);
            }
            diffuseColor.rgb = fur * mix(0.30, 1.0, vColor.b);
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.95, 0.12, catGloss);'
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          normal = normalize(normal + (1.0 - catGloss) * 0.7 * (catHair - 0.5) * vec3(0.8, 0.6, 0.0));`
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          // Light caught in the outermost hairs
          reflectedLight.directDiffuse += diffuseColor.rgb * (1.0 - catGloss) * pow(1.0 - saturate(dot(normal, geometryViewDir)), 2.5) * (0.5 + catHair) * mix(1.3, 0.12, uNight);`
        );
    });
  }

  /** Bulb positions straight from the park model: every bulb is one small run of vertices. */
  private findBulbs(root: THREE.Object3D): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh.material as THREE.Material).name !== 'Dogtown_EdisonBulb_Mat') return;
      const pos = mesh.geometry.attributes.position;
      const seen = new Set<string>();
      let start = -1;
      for (let i = 0; i < pos.count; i++) {
        _p.fromBufferAttribute(pos, i);
        if (start >= 0 && _p.distanceTo(out[start]) < 0.5) continue;
        const key = `${Math.round(_p.x * 2)}|${Math.round(_p.y * 2)}|${Math.round(_p.z * 2)}`;
        start = out.length;
        if (seen.has(key)) {
          start = out.length - 1;
          continue;
        }
        seen.add(key);
        out.push(_p.clone());
      }
    });
    return out;
  }

  // --- Painted fence, laundry ----------------------------------------------------------------------------------

  private buildFenceArt(group: THREE.Group, anisotropy: number): void {
    const tex = this.own(new THREE.CanvasTexture(paintFenceArt()));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = anisotropy;
    const quad = (px: number[], w: number, h: number, pos: [number, number, number], rotY: number, tilt = 0): THREE.BufferGeometry => {
      const g = new THREE.PlaneGeometry(w, h);
      const uv = g.attributes.uv;
      const [x0, y0, x1, y1] = px;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (x0 + (x1 - x0) * uv.getX(i)) / FENCE_ART_W, 1 - (y1 + (y0 - y1) * uv.getY(i)) / FENCE_ART_H);
      }
      g.rotateZ(tilt).rotateY(rotY).translate(...pos);
      return g;
    };
    const E = -Math.PI / 2; // on the east fence, looking west
    const W = Math.PI / 2;
    const geo = this.own(
      merged([
        quad([0, 0, FENCE_ART_W, 432], 9.5, 2.0, [-20.575, 1.17, -8.4], W),
        quad([20, 470, 640, 890], 1.5, 1.02, [20.565, 1.45, -1.4], E, 0.03),
        quad([680, 470, 980, 890], 0.62, 0.87, [20.57, 1.42, -3.7], E, -0.04),
        quad([1000, 470, 1300, 890], 0.62, 0.87, [20.572, 1.36, -4.5], E, 0.05),
        quad([1320, 470, 1620, 890], 0.62, 0.87, [-12.9, 1.32, 18.585], Math.PI, 0.04),
        quad([680, 470, 980, 890], 0.62, 0.87, [-12.15, 1.36, 18.582], Math.PI, -0.03),
        quad([1650, 470, 2010, 670], 1.7, 0.95, [-10.6, 1.8, 18.585], Math.PI, 0.02),
      ])
    );
    const mat = this.own(
      new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, envMapIntensity: 0.45 })
    );
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'Dogtown_FenceArt';
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  private buildLaundry(group: THREE.Group): void {
    const tex = this.own(new THREE.CanvasTexture(paintLaundry()));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const cloth = (px0: number, px1: number, h: number, x: number, w: number, z: number): THREE.BufferGeometry => {
      const g = new THREE.PlaneGeometry(w, h, 8, 10);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, (px0 + (px1 - px0) * uv.getX(i)) / 1024);
      g.translate(x, 2.07 - h / 2, z);
      return g;
    };
    const geo = this.own(
      merged([
        cloth(430, 760, 1.65, 18.9, 1.35, 16.85),
        cloth(180, 420, 0.95, 17.45, 0.80, 16.85),
        cloth(0, 168, 1.15, 16.45, 0.62, 16.85),
        cloth(766, 924, 1.15, 15.6, 0.44, 17.35),
        cloth(928, 1024, 0.75, 16.6, 0.34, 17.35),
        cloth(0, 168, 1.15, 19.5, 0.62, 17.85),
        cloth(430, 760, 1.65, 17.9, 1.35, 17.85),
      ])
    );
    const mat = this.own(new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9, envMapIntensity: 0.5 }));
    this.patch(mat, 'laundry', (s) => {
      s.uniforms.uTime = this.uTime;
      s.uniforms.uBackAmount = this.backAmount;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float hang = clamp(2.07 - position.y, 0.0, 2.0);
          float gust = 0.55 + 0.45 * sin(uTime * 0.37 + position.x * 0.5);
          float w = uTime * 1.7 + position.x * 2.1 + position.z;
          transformed.z += hang * gust * (0.10 + 0.09 * sin(w) + 0.035 * sin(w * 2.3 + hang * 4.0));
          transformed.x += hang * 0.02 * sin(w * 0.8);
          transformed.z += 0.03 * sin(position.x * 17.0) * smoothstep(0.0, 0.4, hang);
          transformed.y += hang * gust * 0.015;
        }`
      );
      // Thin cotton lets the low sun through
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uBackAmount;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.6) * 0.22 * uBackAmount;');
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'Dogtown_Laundry';
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  // --- Light and air -------------------------------------------------------------------------------------------

  private buildGlow(group: THREE.Group, bulbs: THREE.Vector3[]): void {
    const pos: number[] = [];
    const col: number[] = [];
    const size: number[] = [];
    const add = (p: THREE.Vector3, hex: number, s: number, k = 1): void => {
      pos.push(p.x, p.y, p.z);
      const c = new THREE.Color(hex);
      col.push(c.r * k, c.g * k, c.b * k);
      size.push(s);
    };
    for (const b of bulbs) add(b, 0xffb25a, b.y > 3 ? 0.62 : 1.3, 0.9);
    add(GARAGE_BULB, 0xffb25a, 1.8, 0.6);
    add(POOL_LAMP, 0x8ffbe8, 3.4, 0.55);
    const geo = this.own(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
    const map = this.own(softDot());
    const mat = this.own(
      new THREE.ShaderMaterial({
        uniforms: { map: { value: map }, uGlow: this.uGlow, uTime: this.uTime },
        vertexShader: /* glsl */ `
          attribute float size; attribute vec3 color; varying vec3 vC; uniform float uTime;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vC = color * (0.94 + 0.06 * sin(uTime * 5.0 + position.x * 9.0));
            gl_Position = projectionMatrix * mv;
            gl_PointSize = min(220.0, size * projectionMatrix[1][1] * 420.0 / max(0.4, -mv.z));
            gl_Position.z -= 0.0006 * gl_Position.w;
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D map; uniform float uGlow; varying vec3 vC;
          void main() {
            float a = texture2D(map, gl_PointCoord).a;
            gl_FragColor = vec4(vC * a * uGlow, 1.0);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const pts = new THREE.Points(geo, mat);
    pts.name = 'Dogtown_BulbGlow';
    pts.frustumCulled = false;
    pts.renderOrder = 6;
    group.add(pts);
  }

  private buildSmoke(group: THREE.Group): void {
    const n = 9;
    const geo = this.own(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('seed', new THREE.Float32BufferAttribute(Array.from({ length: n }, (_, i) => i / n), 1));
    geo.boundingSphere = new THREE.Sphere(BBQ.clone(), 4);
    const map = this.own(softDot());
    const mat = this.own(
      new THREE.ShaderMaterial({
        uniforms: { map: { value: map }, uTime: this.uTime, uLight: this.uLight, uOrigin: { value: BBQ } },
        vertexShader: /* glsl */ `
          attribute float seed; uniform float uTime; uniform vec3 uOrigin; varying float vA;
          void main() {
            float t = fract(uTime * 0.14 + seed);
            vec3 p = uOrigin + vec3(0.0, 2.5 * t, 0.0);
            float s = seed * 40.0;
            p.x += t * (0.55 + 0.22 * sin(uTime * 0.5 + s)) + 0.09 * sin(uTime * 1.1 + s + t * 6.0);
            p.z += t * 0.25 * sin(uTime * 0.6 + s * 1.7);
            vA = smoothstep(0.0, 0.1, t) * pow(1.0 - t, 1.6) * 0.34;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = min(300.0, (0.22 + 1.1 * t) * projectionMatrix[1][1] * 520.0 / max(0.5, -mv.z));
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D map; uniform vec3 uLight; varying float vA;
          void main() {
            float a = texture2D(map, gl_PointCoord).a;
            gl_FragColor = vec4(mix(vec3(0.62), uLight, 0.45), sqrt(a) * a * vA * 2.9);
          }`,
        transparent: true,
        depthWrite: false,
      })
    );
    const pts = new THREE.Points(geo, mat);
    pts.name = 'Dogtown_BarbecueSmoke';
    pts.renderOrder = 5;
    group.add(pts);
  }

  private buildTvAndRecord(group: THREE.Group): void {
    const geo = this.own(new THREE.PlaneGeometry(0.56, 0.42));
    const mat = this.own(
      new THREE.ShaderMaterial({
        uniforms: { uTime: this.uTime },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: /* glsl */ `
          uniform float uTime; varying vec2 vUv;
          float h(float n) { return fract(sin(n * 91.7) * 4373.5); }
          void main() {
            // An old surf film: cuts every few seconds, horizon, a rolling wave, scan lines
            float cut = floor(uTime * 0.45);
            vec2 q = vUv + vec2(0.02 * sin(uTime * 1.3), 0.0);
            float wave = 0.36 + 0.16 * h(cut) + 0.10 * sin(q.x * (4.0 + 5.0 * h(cut + 3.0)) + uTime * 1.4);
            vec3 sky = mix(vec3(0.55, 0.72, 0.85), vec3(0.95, 0.72, 0.42), h(cut + 1.0));
            vec3 c = mix(vec3(0.08, 0.30, 0.42) + 0.25 * smoothstep(0.05, 0.0, wave - q.y), sky, step(wave, q.y));
            c *= 0.82 + 0.18 * sin(vUv.y * 240.0);
            c *= 0.85 + 0.25 * h(floor(uTime * 14.0));
            vec2 e = abs(vUv - 0.5) * 2.0;
            c *= 1.0 - smoothstep(0.80, 1.0, max(e.x, e.y) + 0.12 * e.x * e.y);
            gl_FragColor = vec4(c * 1.5, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      })
    );
    const tv = new THREE.Mesh(geo, mat);
    tv.name = 'Dogtown_TV';
    tv.position.copy(TV);
    group.add(tv);

    const disc = tinted(new THREE.CylinderGeometry(0.148, 0.148, 0.003, 40), 0x141416);
    const shine = [0, Math.PI].map((a) => tinted(new THREE.CircleGeometry(0.143, 6, a, 0.45).rotateX(-Math.PI / 2).translate(0, 0.0019, 0), 0x3a3a40));
    const label = tinted(new THREE.CylinderGeometry(0.05, 0.05, 0.0044, 24), 0xe4652f);
    const spot = tinted(new THREE.CircleGeometry(0.012, 10).rotateX(-Math.PI / 2).translate(0.03, 0.0026, 0), 0xf6ecd0);
    const rec = new THREE.Mesh(this.own(merged([disc, ...shine, label, spot])), this.own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3 })));
    rec.name = 'Dogtown_Record';
    rec.position.copy(RECORD);
    group.add(rec);
    this.record = rec;
  }

  // --- Animals and petals --------------------------------------------------------------------------------------

  private buildPetals(group: THREE.Group): void {
    const n = 60;
    const g = this.own(new THREE.PlaneGeometry(0.05, 0.03, 2, 1));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, Math.abs(p.getX(i)) * 0.45);
    const rnd = randomizer(4);
    const seeds = new Float32Array(n * 4);
    for (let i = 0; i < n * 4; i++) seeds[i] = rnd();
    g.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
    const mat = this.own(
      new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        uniforms: { uTime: this.uTime, uLight: this.uLight },
        vertexShader: /* glsl */ `
          attribute vec4 seed; uniform float uTime; varying float vS;
          void main() {
            float t = fract(uTime * (0.055 + 0.03 * seed.z) + seed.w);
            // From the crown of the south-west jacaranda, carried across the yard
            vec3 o = vec3(-23.8 + 5.5 * (seed.x - 0.5), 7.4 + 1.6 * seed.z, 12.6 + 5.5 * (seed.y - 0.5));
            float far = 3.0 + 15.0 * seed.y * seed.y;
            o += vec3(far * t, 0.0, -far * 0.8 * t);
            float fall = o.y * t;
            o.y = max(0.03, o.y - fall * 1.12);
            float air = step(0.05, o.y);
            o.x += air * 0.35 * sin(uTime * 1.4 + seed.x * 30.0);
            o.z += air * 0.35 * cos(uTime * 1.1 + seed.y * 30.0);
            float a = air * uTime * (2.0 + 3.0 * seed.x) + seed.y * 6.28, b = air * uTime * 2.3 * seed.z + seed.x * 6.28;
            vec3 q = position;
            q.yz = mat2(cos(a), sin(a), -sin(a), cos(a)) * q.yz;
            q.xz = mat2(cos(b), sin(b), -sin(b), cos(b)) * q.xz;
            vS = 0.75 + 0.5 * seed.z;
            gl_Position = projectionMatrix * viewMatrix * vec4(o + q * smoothstep(1.0, 0.93, t), 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uLight; varying float vS;
          void main() {
            gl_FragColor = vec4(vec3(0.38, 0.23, 0.68) * uLight * vS, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      })
    );
    const mesh = new THREE.InstancedMesh(g, mat, n);
    mesh.name = 'Dogtown_Petals';
    mesh.frustumCulled = false;
    this.petals = mesh;
    group.add(mesh);
  }

  /** Wings turn about the long axis by the per-instance attribute `flap`; vertices carry their side in `wing`. */
  private flapMaterial(color: THREE.MeshStandardMaterialParameters, key: string): THREE.MeshStandardMaterial {
    const mat = this.own(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.85, ...color }));
    this.patch(mat, key, (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float wing;\nattribute float flap;').replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        if (wing != 0.0) {
          float a = flap * wing;
          transformed.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * transformed.xy;
        }`
      );
    });
    return mat;
  }

  private buildBirds(group: THREE.Group): void {
    const slate = 0x5a626e;
    const w = (geo: THREE.BufferGeometry, c: number, wing = 0): THREE.BufferGeometry => tinted(geo, c, { name: 'wing', value: wing });
    const wingGeo = (side: number): THREE.BufferGeometry => {
      const s = new THREE.Shape();
      s.moveTo(0, 0.05);
      s.quadraticCurveTo(0.12, 0.09, 0.2, 0.045);
      s.quadraticCurveTo(0.27, 0.0, 0.31, -0.07);
      s.quadraticCurveTo(0.18, -0.065, 0.1, -0.075);
      s.quadraticCurveTo(0.04, -0.09, 0, -0.07);
      const g = new THREE.ShapeGeometry(s, 5).rotateX(Math.PI / 2).scale(side, 1, -1).translate(side * 0.025, 0.02, 0);
      g.computeVertexNormals();
      return g;
    };
    const geo = this.own(
      merged([
        w(new THREE.SphereGeometry(0.062, 10, 6).scale(0.82, 0.86, 1.65), slate),
        w(new THREE.SphereGeometry(0.036, 8, 6).translate(0, 0.045, 0.1), 0x3e4a56),
        w(new THREE.ConeGeometry(0.011, 0.034, 6).rotateX(Math.PI / 2).translate(0, 0.042, 0.146), 0x2a2622),
        w(new THREE.ConeGeometry(0.046, 0.13, 6).rotateX(-Math.PI / 2 + Math.PI).scale(1, 0.3, 1).translate(0, -0.012, -0.14), 0x3a424c),
        w(wingGeo(1), 0x6e7783, 1),
        w(wingGeo(-1), 0x6e7783, -1),
      ])
    );
    const n = 9;
    const rnd = randomizer(21);
    const ts = [0.5, 0.515, 0.545, 0.56, 0.61, 0.66, 0.672, 0.74, 0.44];
    this.birds = ts.map((t) => ({
      perch: new THREE.Vector3().lerpVectors(WIRE.a, WIRE.b, t).add(_p.set(0, -WIRE.sag * 4 * t * (1 - t) + 0.066, 0)),
      yaw: rnd() < 0.7 ? Math.PI + (rnd() - 0.5) * 0.7 : (rnd() - 0.5) * 0.7,
      t: -1 - rnd(),
      radius: 9 + rnd() * 7,
      phase: rnd() * 6,
      size: 0.95 + rnd() * 0.25,
    }));
    this.birdFlap = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    geo.setAttribute('flap', this.birdFlap);
    this.birdMesh = new THREE.InstancedMesh(geo, this.flapMaterial({ envMapIntensity: 0.5 }, 'flap'), n);
    this.birdMesh.name = 'Dogtown_Birds';
    this.birdMesh.frustumCulled = false;
    group.add(this.birdMesh);
  }

  private updateBirds(dt: number, time: number): void {
    const mesh = this.birdMesh;
    if (!mesh || !this.birdFlap) return;
    this.birdsNext -= dt;
    // Startled by a skater right below the wire, or just restless
    const near = Math.abs(this.camera.x + 11) < 9 && this.camera.z > 14 && this.camera.y > 2.6;
    if (this.birdsNext <= 0 || (near && this.birdsNext < 40)) {
      this.birdsNext = 45 + 30 * Math.random();
      for (const b of this.birds) if (b.t < 0 && Math.random() < 0.8) b.t = -Math.random() * 0.7 - 0.001;
      for (const b of this.birds) if (b.t > -0.71 && b.t < 0) b.t = -b.t * -1;
    }
    const total = 15;
    this.birds.forEach((b, i) => {
      if (b.t > -0.75 && b.t < total) {
        b.t += dt;
        if (b.t >= total) b.t = -1;
      }
      if (b.t < 0) {
        // Sitting: looks about, shuffles
        const turn = 0.35 * Math.sin(time * 0.3 + b.phase) * Math.sin(time * 0.17 + b.phase * 2);
        _q.setFromEuler(_e.set(-0.42 + 0.05 * Math.sin(time * 0.9 + b.phase), b.yaw + turn, 0, 'YXZ'));
        _m.compose(b.perch, _q, _s.set(0.42 * b.size, b.size, b.size)); // wings folded against the body
        this.birdFlap!.setX(i, -1.35);
      } else {
        const u = b.t / total;
        const a = u * Math.PI * 2 * 1.5 + b.phase * 0.08;
        const out = Math.sin(Math.min(1, u) * Math.PI) ** 0.7;
        const at = (uu: number, v: THREE.Vector3): THREE.Vector3 => {
          const aa = a + uu;
          return v.set(
            b.perch.x + out * (b.radius * (1 - Math.cos(aa)) * 0.9 + 2 * Math.sin(b.phase)),
            b.perch.y + out * (3.5 + 1.2 * Math.sin(aa * 1.3 + b.phase)),
            b.perch.z - out * b.radius * 1.5 * Math.sin(aa * 0.5)
          );
        };
        const p1 = at(0.05, new THREE.Vector3());
        at(0, _p);
        const d = p1.sub(_p);
        _q.setFromEuler(_e.set(-Math.atan2(d.y, Math.hypot(d.x, d.z)) * 0.6, Math.atan2(d.x, d.z), 0.35, 'YXZ'));
        _m.compose(_p, _q, _s.setScalar(b.size * 1.05));
        const glide = Math.sin(time * 0.9 + b.phase) > 0.55 ? 0.15 : 1;
        this.birdFlap!.setX(i, 0.12 + 0.75 * glide * Math.sin(time * 24 + b.phase * 3));
      }
      mesh.setMatrixAt(i, _m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    this.birdFlap.needsUpdate = true;
  }

  private buildButterflies(group: THREE.Group): void {
    const s = new THREE.Shape();
    s.moveTo(0, 0.004);
    s.quadraticCurveTo(0.012, 0.045, 0.045, 0.042);
    s.quadraticCurveTo(0.05, 0.015, 0.024, 0.0);
    s.quadraticCurveTo(0.04, -0.02, 0.026, -0.035);
    s.quadraticCurveTo(0.008, -0.034, 0, -0.008);
    const wing = (side: number): THREE.BufferGeometry =>
      tinted(new THREE.ShapeGeometry(s, 5).rotateX(Math.PI / 2).scale(side, 1, -1), 0xf08a2c, { name: 'wing', value: side });
    const geo = this.own(merged([wing(1), wing(-1), tinted(new THREE.CapsuleGeometry(0.0028, 0.03, 3, 6).rotateX(Math.PI / 2), 0x1c1814, { name: 'wing', value: 0 })]));
    this.butterflyFlap = new THREE.InstancedBufferAttribute(new Float32Array(5), 1);
    geo.setAttribute('flap', this.butterflyFlap);
    this.butterflies = new THREE.InstancedMesh(geo, this.flapMaterial({}, 'flap'), 5);
    this.butterflies.name = 'Dogtown_Butterflies';
    this.butterflies.frustumCulled = false;
    group.add(this.butterflies);
  }

  private updateButterflies(time: number): void {
    const mesh = this.butterflies;
    if (!mesh || !this.butterflyFlap) return;
    mesh.visible = !this.night;
    if (this.night) return;
    // Two over the planter, two at the west bougainvillea, one in the lounge corner
    const home = [[-3, 2.25, 17], [8.5, 2.2, 16.9], [-19.7, 1.9, 0.5], [-19.6, 2.3, -1.6], [-17.5, 1.1, 14.6]];
    home.forEach(([hx, hy, hz], i) => {
      const f = time * 0.5 + i * 7.3;
      _p.set(hx + 0.8 * Math.sin(f * 1.1) + 0.25 * Math.sin(f * 3.1), hy + 0.28 * Math.sin(f * 1.9) + 0.05 * Math.sin(f * 11), hz + 0.45 * Math.cos(f * 0.9));
      _q.setFromEuler(_e.set(-0.2, f * 0.9 + Math.sin(f * 2.2), 0, 'YXZ'));
      mesh.setMatrixAt(i, _m.compose(_p, _q, _s.setScalar(1.25)));
      this.butterflyFlap!.setX(i, 0.55 + 0.75 * Math.sin(time * 19 + i));
    });
    mesh.instanceMatrix.needsUpdate = true;
    this.butterflyFlap.needsUpdate = true;
  }

  // --- Friends -------------------------------------------------------------------------------------------------

  private applyQuality(): void {
    const q = this.quality;
    if (this.birdMesh) this.birdMesh.visible = q !== 'low';
    if (this.butterflies) this.butterflies.visible = q !== 'low';
    if (this.petals) {
      this.petals.count = q === 'high' ? 60 : 30;
      this.petals.visible = q !== 'low';
    }
    const want = FRIEND_COUNT[q];
    while (this.friends.length > want) this.friends.pop()!.dispose();
    if (want === 0) {
      this.lease?.release();
      this.lease = null;
      this.models = null;
      return;
    }
    if (!this.lease) {
      const lease = acquireFarolPeopleModels();
      this.lease = lease;
      void lease.ready.then((models) => {
        if (this.lease !== lease || !models) return;
        this.models = models;
        this.fillFriends();
      });
    } else {
      this.fillFriends();
    }
  }

  private fillFriends(): void {
    if (!this.models || !this.group) return;
    const want = FRIEND_COUNT[this.quality];
    for (let i = this.friends.length; i < want; i++) this.friends.push(new Friend(this.models, FRIENDS[i], i * 1.7, this.group));
  }

  private updateFriends(dt: number, time: number): void {
    const up = time < this.cheerUntil ? 1 : 0;
    this.cheerLevel += (up - this.cheerLevel) * (1 - Math.exp(-dt * 7));
    this.friends.forEach((f, i) => {
      const d = this.camera.distanceTo(f.eye);
      f.person.setDistance(d, d < 12 && f.spec.role !== 'drums');
      // Far away every third frame is enough
      const step = d > 20 ? 4 : d > 11 ? 2 : 1;
      if ((this.frame + i) % step !== 0) return;
      f.update(dt * step, time, time * 1.9, this.cheerLevel < 0.01 ? 0 : this.cheerLevel, this.watch);
    });
  }
}
