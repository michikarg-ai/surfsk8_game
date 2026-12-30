import * as THREE from 'three';
import { roadToWorld, worldToRoad } from './FarolRoad';
import { formatNum, getLang, onLangChange, t } from '../i18n/i18n';

/**
 * Timed downhill race on Estrada do Farol: start gantry, three checkpoint gates and a finish banner at the
 * plaza entrance. Rolling over the start line starts the clock; there is no menu and nothing to collide with.
 *
 * The clock runs on the time the board simulation really advanced (`simDt`). At normal speed that is seconds
 * as seen by the player; it slows down together with the board in trick slow motion and below 30 fps, so
 * tricks and slow machines cost nothing. Line crossings are interpolated inside the frame.
 */

export type FarolRaceMedal = 'gold' | 'silver' | 'bronze';

export interface FarolRaceResult {
  time: number;
  medal: FarolRaceMedal | null;
  /** Best time before this run, null on the first finish */
  previousBest: number | null;
  isNewBest: boolean;
  /** Medal reward plus new-best extra, before any swell multiplier */
  points: number;
}

export interface FarolRaceUpdateOptions {
  /** Real gameplay: no open menu, no tutorial or drill */
  isActive: boolean;
  isBailing: boolean;
}

export interface FarolDownhillRaceOptions {
  scene: THREE.Scene;
  sampleGroundY: (x: number, z: number) => number;
  onStart?: () => void;
  onCheckpoint?: (index: number, deltaToBest: number | null) => void;
  onMissedCheckpoint?: () => void;
  onFinish?: (result: FarolRaceResult) => void;
}

export interface FarolDownhillRaceHandle {
  group: THREE.Group;
  update: (
    elapsed: number,
    simDt: number,
    skaterPos: THREE.Vector3,
    opts: FarolRaceUpdateOptions
  ) => void;
  isRunning: () => boolean;
  getTime: () => number;
  getBest: () => number | null;
  /** New session: cancels a run and makes every medal pay in full again. */
  resetSession: () => void;
  dispose: () => void;
}

export const FAROL_RACE = {
  startS: -101,
  checkpointS: [-74, -43, -10],
  finishS: 25,
  /** Sideways reach of a checkpoint, wider than its flags so the sky-deck line counts */
  checkpointHalfWidth: 9,
  startHalfWidth: 10.4,
  finishHalfWidth: 6.9,
  /**
   * Seconds, from simulated clean rides: tucked and pushing 12.1, tucked only 12.3, pushing upright 13.4,
   * just rolling 13.8, carving 14.5-15.5, braking all the way down 22-35
   */
  medalTimes: { gold: 12.7, silver: 16, bronze: 36 },
  medalPoints: { gold: 2000, silver: 1000, bronze: 500 },
  repeatPoints: 100,
  newBestPoints: 250,
} as const;

const STORAGE_KEY = 'surfsk8.farolRace';
const GATE_COUNT = FAROL_RACE.checkpointS.length;
/** The board controller never advances more than this per frame */
const MAX_SIM_STEP = 0.033;
/** A longer hop between two frames is a respawn, not riding */
const TELEPORT_M = 6;
const UPHILL_CANCEL_M = 6;
const STALL_CANCEL_SEC = 6;
const MAX_RUN_SEC = 120;
const CARD_RESULT_SEC = 4;
const CARD_HINT_SEC = 6;
const CARD_MISSED_SEC = 3;
const SPLIT_SHOW_SEC = 2.6;

// ---------------------------------------------------------------------------
// Best run
// ---------------------------------------------------------------------------

interface BestRun {
  time: number;
  splits: number[];
}

function loadBest(): BestRun | null {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<BestRun> | null;
    if (!raw || typeof raw !== 'object') return null;
    const { time, splits } = raw;
    if (typeof time !== 'number' || !(time > 3 && time <= MAX_RUN_SEC)) return null;
    let last = 0;
    const splitsOk =
      Array.isArray(splits) &&
      splits.length === GATE_COUNT &&
      splits.every((v) => {
        const ok = typeof v === 'number' && v > last && v < time;
        last = v;
        return ok;
      });
    // A good time with damaged splits still counts as best; it just has nothing to compare at the gates
    return { time, splits: splitsOk ? [...splits] : [] };
  } catch {
    return null;
  }
}

function saveBest(best: BestRun): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(best));
  } catch {
    // Private mode or full storage: the best time lives until the page closes
  }
}

function medalFor(time: number): FarolRaceMedal | null {
  const { gold, silver, bronze } = FAROL_RACE.medalTimes;
  return time <= gold ? 'gold' : time <= silver ? 'silver' : time <= bronze ? 'bronze' : null;
}

const MEDAL_ICON: Record<FarolRaceMedal, string> = { gold: '🥇', silver: '🥈', bronze: '🥉' };

/** Truncated like a real race clock, so a shown time never beats the medal limit it missed. */
export function formatRaceTime(sec: number): string {
  const s = (Math.floor(sec * 100 + 1e-6) / 100).toFixed(2);
  return getLang() === 'de' ? s.replace('.', ',') : s;
}

function formatLimit(sec: number): string {
  const s = String(sec);
  return getLang() === 'de' ? s.replace('.', ',') : s;
}

function formatDelta(sec: number): string {
  const s = Math.abs(sec).toFixed(2);
  const text = getLang() === 'de' ? s.replace('.', ',') : s;
  return `${sec <= 0 ? '−' : '+'}${text}`;
}

// ---------------------------------------------------------------------------
// HUD clock (sits in the HUD's right-hand column, below the Garage / Tricks buttons)
// ---------------------------------------------------------------------------

const UI_STYLE_ID = 'farol-race-styles';

const UI_CSS = `
  .farol-race-hud {
    display: none;
    flex-direction: column;
    align-items: flex-end;
    align-self: flex-end;
    box-sizing: border-box;
    width: 172px;
    margin-top: 6px;
    padding: 5px 14px 6px;
    background: rgba(18, 16, 14, 0.86);
    border-right: 3px solid var(--orange);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
    transform: skewX(var(--skew));
    font-family: var(--font-hud);
    text-transform: uppercase;
    pointer-events: none;
  }
  .farol-race-hud.visible { display: flex; }
  .farol-race-hud > * { transform: skewX(calc(var(--skew) * -1)); }
  .farol-race-main {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    width: 100%;
  }
  .farol-race-label {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.09em;
    color: var(--muted);
    white-space: nowrap;
  }
  .farol-race-time {
    font-size: 30px;
    font-weight: 900;
    line-height: 1;
    color: #fff;
    font-variant-numeric: tabular-nums;
  }
  .farol-race-sub {
    width: 100%;
    margin-top: 2px;
    font-size: 13px;
    font-weight: 800;
    line-height: 1.15;
    letter-spacing: 0.04em;
    color: rgba(245, 245, 245, 0.82);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .farol-race-hud.ahead .farol-race-sub { color: #4ade80; }
  .farol-race-hud.behind .farol-race-sub { color: #fb7185; }
  .farol-race-hud.done { border-right-color: var(--yellow); }
  .farol-race-hud.done .farol-race-time { color: var(--yellow); }
  .farol-race-hud.missed { border-right-color: #f43f5e; }
  .farol-race-hud:not(.hint) .farol-race-sub { white-space: nowrap; }
  .farol-race-hud.done .farol-race-label { font-size: 20px; line-height: 1; }
  .farol-race-hud.hint .farol-race-main { display: none; }
  .farol-race-hud.hint .farol-race-sub { color: #a5f3fc; margin: 3px 0; }
  body.farol-race-on .farol-quest-card { top: 176px; }
  @media (max-width: 960px), (max-height: 540px) {
    .farol-race-hud { width: 146px; margin-top: 4px; padding: 3px 11px 4px; }
    .farol-race-label { font-size: 9.5px; }
    .farol-race-time { font-size: 23px; }
    .farol-race-sub { margin-top: 1px; font-size: 11.5px; }
    body.farol-race-on .farol-quest-card { top: 134px; }
  }
  /* Portrait phones: stay above the centred hint pill */
  @media (max-width: 600px) and (orientation: portrait) {
    .farol-race-hud { margin-top: 0; padding: 1px 10px 2px; }
    .farol-race-time { font-size: 20px; }
    .farol-race-sub { margin-top: 0; font-size: 11px; line-height: 1.05; }
    .farol-race-hud.hint .farol-race-sub { margin: 2px 0; }
  }
`;

type CardMode = 'hidden' | 'running' | 'result' | 'hint' | 'missed';

interface RaceHud {
  setMode: (mode: CardMode) => void;
  setTone: (tone: '' | 'ahead' | 'behind') => void;
  setTime: (text: string) => void;
  setSub: (text: string) => void;
  /** Small text left of the time; the medal at the finish */
  setLabel: (text: string) => void;
  dispose: () => void;
}

function mountHud(): RaceHud | null {
  const column = document.querySelector('.hud-top-right-stack');
  if (!column) return null;
  document.getElementById(UI_STYLE_ID)?.remove();
  const style = document.createElement('style');
  style.id = UI_STYLE_ID;
  style.textContent = UI_CSS;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'farol-race-hud';
  root.className = 'farol-race-hud';
  const main = document.createElement('div');
  main.className = 'farol-race-main';
  const label = document.createElement('span');
  label.className = 'farol-race-label';
  const time = document.createElement('span');
  time.className = 'farol-race-time';
  main.append(label, time);
  const sub = document.createElement('div');
  sub.className = 'farol-race-sub';
  root.append(main, sub);
  column.appendChild(root);

  let mode: CardMode = 'hidden';
  let tone = '';
  const syncClass = (): void => {
    const modeClass = { hidden: '', running: 'visible', result: 'visible done', hint: 'visible hint', missed: 'visible missed' }[mode];
    root.className = `farol-race-hud ${modeClass} ${tone}`.trim();
    document.body.classList.toggle('farol-race-on', mode !== 'hidden');
  };
  let lastTime = '';
  let lastSub = '';
  return {
    setMode: (next) => {
      if (next === mode) return;
      mode = next;
      syncClass();
    },
    setTone: (next) => {
      if (next === tone) return;
      tone = next;
      syncClass();
    },
    setTime: (text) => {
      if (text !== lastTime) time.textContent = lastTime = text;
    },
    setSub: (text) => {
      if (text !== lastSub) sub.textContent = lastSub = text;
    },
    setLabel: (text) => {
      label.textContent = text;
    },
    dispose: () => {
      document.body.classList.remove('farol-race-on');
      root.remove();
      style.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// Scenery: gantries, checkpoint flags, painted lines
// ---------------------------------------------------------------------------

const ATLAS_W = 2048;
const ATLAS_H = 1024;
const BANNER_PX_H = 160;
const FLAG_PX_W = 256;
const FLAG_PX_H = 640;
const FLAG_PX_Y = ATLAS_H - FLAG_PX_H;

const NAVY = '#0a1d37';
const ORANGE = '#f97316';
const WHITE = '#f8fafc';
const HUD_FONT = '"Barlow Condensed", "Arial Black", system-ui, sans-serif';

function drawChecker(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, size: number): void {
  ctx.fillStyle = WHITE;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#10151d';
  for (let r = 0; r * size < h; r++) {
    for (let c = 0; c * size < w; c++) if ((r + c) % 2 === 0) ctx.fillRect(x + c * size, y + r * size, size, size);
  }
}

function drawBanner(ctx: CanvasRenderingContext2D, y: number, title: string, sub: string, checkered: boolean): void {
  const h = BANNER_PX_H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, y, ATLAS_W, h);
  ctx.clip();
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, y, ATLAS_W, h);
  if (checkered) {
    drawChecker(ctx, 0, y, 320, h, 40);
    drawChecker(ctx, ATLAS_W - 320, y, 320, h, 40);
  }
  // Slanted contest ribbons, the same orange and white as the feather flags
  for (const side of [0, 1]) {
    const x0 = side ? ATLAS_W - 470 : 330;
    const slant = (x: number, w: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x + 40, y);
      ctx.lineTo(x + 40 + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.fill();
    };
    slant(x0, 60, ORANGE);
    slant(x0 + 72, 18, WHITE);
  }
  if (!checkered) {
    ctx.fillStyle = ORANGE;
    ctx.fillRect(0, y, 300, h);
    ctx.fillRect(ATLAS_W - 300, y, 300, h);
    ctx.fillStyle = WHITE;
    for (const x of [70, ATLAS_W - 70]) {
      // Downhill arrows
      ctx.beginPath();
      ctx.moveTo(x - 34, y + 48);
      ctx.lineTo(x + 34, y + 48);
      ctx.lineTo(x, y + 116);
      ctx.fill();
    }
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = WHITE;
  ctx.font = `900 108px ${HUD_FONT}`;
  ctx.fillText(title, ATLAS_W / 2, y + 62);
  ctx.fillStyle = '#fb923c';
  ctx.font = `800 36px ${HUD_FONT}`;
  ctx.fillText(sub, ATLAS_W / 2, y + 134);
  ctx.restore();
}

/** `poleRight`: the pole sleeve is on the right edge. The outline is mirrored, the text is not. */
function drawCheckpointFlag(ctx: CanvasRenderingContext2D, index: number, poleRight: boolean): void {
  const x = (index + (poleRight ? GATE_COUNT : 0)) * FLAG_PX_W;
  const y = FLAG_PX_Y;
  const w = FLAG_PX_W;
  const h = FLAG_PX_H;
  ctx.save();
  if (poleRight) {
    ctx.translate(2 * x + w, 0);
    ctx.scale(-1, 1);
  }
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y);
  ctx.bezierCurveTo(x + w * 0.5, y, x + w, y + h * 0.03, x + w * 0.98, y + h * 0.16);
  ctx.lineTo(x + w * 0.9, y + h * 0.9);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = NAVY;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = ORANGE;
  ctx.fillRect(x, y + h * 0.66, w, h);
  ctx.fillStyle = WHITE;
  ctx.fillRect(x, y + h * 0.64, w, h * 0.025);
  ctx.fillStyle = '#141921';
  ctx.fillRect(x, y, 14, h);
  if (poleRight) {
    // Clip stays mirrored, the lettering goes back to normal
    ctx.translate(2 * x + w, 0);
    ctx.scale(-1, 1);
  }
  ctx.fillStyle = WHITE;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 270px ${HUD_FONT}`;
  ctx.fillText(String(index + 1), x + w * 0.5, y + h * 0.36);
  ctx.font = `900 64px ${HUD_FONT}`;
  ctx.fillText('CHECK', x + w * 0.5, y + h * 0.79);
  ctx.restore();
}

function paintAtlas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, ATLAS_W, ATLAS_H);
  drawBanner(ctx, 0, t('race.bannerStart'), 'ESTRADA DO FAROL • DOWNHILL', false);
  drawBanner(ctx, BANNER_PX_H + 8, t('race.bannerFinish'), 'FAROL GIGANTE • NAZARÉ', true);
  for (let i = 0; i < GATE_COUNT; i++) {
    drawCheckpointFlag(ctx, i, false);
    drawCheckpointFlag(ctx, i, true);
  }
}

/** Collects quads with atlas uv, a sway direction and how freely each corner may sway. */
class ClothBuilder {
  private readonly pos: number[] = [];
  private readonly uv: number[] = [];
  private readonly sway: number[] = [];
  private readonly index: number[] = [];

  /**
   * Cloth grid spanned by `along` and `down` from `origin`. The front is the side from which `along` points to
   * the right. Each side has its own faces and picture (u at the
   * start and end of `along`), so the text reads correctly from both directions.
   */
  addCloth(
    origin: THREE.Vector3,
    along: THREE.Vector3,
    down: THREE.Vector3,
    front: [u0: number, u1: number],
    behind: [u0: number, u1: number],
    v: [top: number, bottom: number],
    segments: [number, number],
    freedom: (a: number, b: number) => number
  ): void {
    const [nu, nv] = segments;
    const normal = new THREE.Vector3().crossVectors(down, along).normalize();
    const p = new THREE.Vector3();
    for (const back of [false, true]) {
      const base = this.pos.length / 3;
      for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
          const a = i / nu;
          const b = j / nv;
          p.copy(origin).addScaledVector(along, a).addScaledVector(down, b);
          this.pos.push(p.x, p.y, p.z);
          const u = back ? behind : front;
          this.uv.push(u[0] + (u[1] - u[0]) * a, v[0] + (v[1] - v[0]) * b);
          this.sway.push(normal.x, normal.z, freedom(a, b));
        }
      }
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const q = base + j * (nu + 1) + i;
          const r = q + nu + 1;
          if (back) this.index.push(q, q + 1, r, q + 1, r + 1, r);
          else this.index.push(q, r, q + 1, q + 1, r, r + 1);
        }
      }
    }
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 3));
    geo.setIndex(this.index);
    return geo;
  }
}

function createClothMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    fog: true,
    side: THREE.FrontSide,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { uMap: { value: null }, uTime: { value: 0 } },
    ]),
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      attribute vec3 aSway;
      uniform float uTime;
      varying vec2 vUv;
      varying float vFold;
      void main() {
        vUv = uv;
        float ph = position.x * 1.9 + position.z * 1.4 + position.y * 1.1;
        float w = sin(ph - uTime * 5.2) * 0.6 + sin(ph * 2.3 - uTime * 8.7) * 0.4;
        vec3 p = position;
        p.xz += aSway.xy * w * 0.11 * aSway.z;
        vFold = w * aSway.z;
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying float vFold;
      void main() {
        vec4 tex = texture2D(uMap, vUv);
        if (tex.a < 0.5) discard;
        // Unlit like the contest feather flags: stays readable at night
        gl_FragColor = vec4(tex.rgb * (0.88 + vFold * 0.14), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
  });
  // Set after the merge, which would clone the texture
  mat.uniforms.uMap.value = map;
  return mat;
}

interface Scenery {
  group: THREE.Group;
  clothMat: THREE.ShaderMaterial;
  /** Gate order: start, checkpoints, finish */
  setGateState: (gate: number, state: 'idle' | 'next' | 'passed' | 'missed') => void;
  redrawTexts: () => void;
  dispose: () => void;
}

const POST_D = 6.45;
const GANTRY_D = 6.9;
const POST_H = 2.75;
const BANNER_BOTTOM = 3.85;
const BANNER_H = 1.02;

const GATE_COLORS = {
  idle: new THREE.Color(1.0, 0.42, 0.06),
  next: new THREE.Color(0.25, 1.35, 1.6),
  passed: new THREE.Color(0.2, 1.5, 0.45),
  missed: new THREE.Color(1.7, 0.1, 0.16),
};

function buildScenery(sampleGroundY: (x: number, z: number) => number): Scenery {
  const group = new THREE.Group();
  group.name = 'Farol_DownhillRace';

  const ground = (s: number, d: number): THREE.Vector3 => {
    const p = roadToWorld(s, d);
    const y = sampleGroundY(p.x, p.z);
    return new THREE.Vector3(p.x, Number.isFinite(y) ? y : 0, p.z);
  };

  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 8;
  const redrawTexts = (): void => {
    paintAtlas(canvas);
    atlas.needsUpdate = true;
  };
  redrawTexts();

  // One unit box / cylinder instanced for every pole, beam, foot and light strip
  const up = new THREE.Vector3(0, 1, 0);
  const quat = new THREE.Quaternion();
  const mid = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const rods: THREE.Matrix4[] = [];
  const rodBetween = (a: THREE.Vector3, b: THREE.Vector3, r: number): THREE.Matrix4 => {
    dir.subVectors(b, a);
    const len = dir.length();
    quat.setFromUnitVectors(up, dir.normalize());
    return new THREE.Matrix4().compose(mid.addVectors(a, b).multiplyScalar(0.5), quat, scale.set(r, len, r));
  };
  const at = (p: THREE.Vector3, y: number): THREE.Vector3 => new THREE.Vector3(p.x, p.y + y, p.z);

  const lights: { matrix: THREE.Matrix4; gate: number }[] = [];
  const cloth = new ClothBuilder();
  const down = new THREE.Vector3();
  const along = new THREE.Vector3();

  // Start and finish gantries: two slim masts, two rails, a cloth banner between the rails
  const gantry = (gate: number, s: number, row: number): void => {
    // Seen by a rider coming down the hill, +d is on the left
    const left = ground(s, GANTRY_D);
    const right = ground(s, -GANTRY_D);
    const midY = ground(s, 0).y;
    const lowY = midY + BANNER_BOTTOM;
    const highY = lowY + BANNER_H + 0.16;
    const on = (p: THREE.Vector3, y: number): THREE.Vector3 => new THREE.Vector3(p.x, y, p.z);
    for (const foot of [left, right]) {
      rods.push(rodBetween(on(foot, foot.y - 0.3), on(foot, highY + 0.14), 0.065));
      rods.push(rodBetween(at(foot, 0), at(foot, 0.07), 0.34));
      lights.push({ gate, matrix: rodBetween(at(foot, 0.5), on(foot, lowY - 0.25), 0.078) });
    }
    rods.push(rodBetween(on(left, highY), on(right, highY), 0.045));
    rods.push(rodBetween(on(left, lowY), on(right, lowY), 0.03));
    along.subVectors(right, left).setY(0);
    const inset = 0.035;
    const origin = on(left, highY - 0.06).addScaledVector(along, inset);
    const v0 = 1 - (row * (BANNER_PX_H + 8)) / ATLAS_H;
    cloth.addCloth(
      origin,
      along.multiplyScalar(1 - 2 * inset),
      down.set(0, -BANNER_H, 0),
      [0, 1],
      [1, 0],
      [v0, v0 - BANNER_PX_H / ATLAS_H],
      [40, 4],
      // Laced to both rails, free in between
      (a, b) => Math.sin(Math.PI * b) * Math.min(1, 6 * Math.min(a, 1 - a))
    );
  };
  gantry(0, FAROL_RACE.startS, 0);
  gantry(GATE_COUNT + 1, FAROL_RACE.finishS, 1);

  // Checkpoints: a numbered feather flag on each road edge, flying away from the road
  FAROL_RACE.checkpointS.forEach((s, i) => {
    for (const side of [1, -1]) {
      const foot = ground(s, side * POST_D);
      rods.push(rodBetween(at(foot, -0.3), at(foot, POST_H), 0.028));
      rods.push(rodBetween(at(foot, 0), at(foot, 0.05), 0.22));
      lights.push({ gate: i + 1, matrix: rodBetween(at(foot, 0.25), at(foot, 0.82), 0.045) });
      along.subVectors(ground(s, side * (POST_D + 0.8)), foot).setY(0);
      const u = (slot: number): number => (slot * FLAG_PX_W) / ATLAS_W;
      const poleLeft: [number, number] = [u(i), u(i + 1)];
      const poleRight: [number, number] = [u(i + GATE_COUNT + 1), u(i + GATE_COUNT)];
      const v: [number, number] = [1 - FLAG_PX_Y / ATLAS_H, 0];
      // `along` leads away from the pole, so the pole is on the left of the front and on the right of the back
      cloth.addCloth(at(foot, POST_H - 0.02), along, down.set(0, -1.85, 0), poleLeft, poleRight, v, [8, 6], (a) => a * 0.9);
    }
  });

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const rodGeo = new THREE.CylinderGeometry(1, 1, 1, 10);
  const rodMat = new THREE.MeshStandardMaterial({ color: 0x1e242c, roughness: 0.42, metalness: 0.48 });
  const rodMesh = new THREE.InstancedMesh(rodGeo, rodMat, rods.length);
  rods.forEach((m, i) => rodMesh.setMatrixAt(i, m));
  rodMesh.castShadow = true;

  const lightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lightMesh = new THREE.InstancedMesh(rodGeo, lightMat, lights.length);
  lights.forEach(({ matrix }, i) => {
    lightMesh.setMatrixAt(i, matrix);
    lightMesh.setColorAt(i, GATE_COLORS.idle);
  });

  const clothGeo = cloth.build();
  const clothMat = createClothMaterial(atlas);
  const clothMesh = new THREE.Mesh(clothGeo, clothMat);

  // Painted lines, draped on the road square by square
  const paintPos: number[] = [];
  const paintCol: number[] = [];
  const paintIdx: number[] = [];
  const square = (s: number, ds: number, d0: number, d1: number, c: THREE.Color): void => {
    const base = paintPos.length / 3;
    for (const [a, b] of [[s, d0], [s, d1], [s + ds, d0], [s + ds, d1]]) {
      const p = ground(a, b);
      paintPos.push(p.x, p.y + 0.022, p.z);
      paintCol.push(c.r, c.g, c.b);
    }
    paintIdx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  };
  const white = new THREE.Color(0xd9dcd8);
  const black = new THREE.Color(0x14171b);
  const orange = new THREE.Color(0xe8701c);
  const checkerLine = (s: number, rows: number, size: number): void => {
    const cols = Math.round((2 * 5.6) / size);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        square(s + r * size, size, -5.6 + c * size, -5.6 + (c + 1) * size, (r + c) % 2 ? black : white);
      }
    }
  };
  checkerLine(FAROL_RACE.startS, 2, 0.4);
  checkerLine(FAROL_RACE.finishS, 4, 0.4);
  for (const s of FAROL_RACE.checkpointS) {
    for (let c = 0; c < 14; c++) if (c % 2 === 0 || c === 13) square(s, 0.35, -5.6 + c * 0.8, -5.6 + (c + 1) * 0.8, orange);
  }
  const paintGeo = new THREE.BufferGeometry();
  paintGeo.setAttribute('position', new THREE.Float32BufferAttribute(paintPos, 3));
  paintGeo.setAttribute('color', new THREE.Float32BufferAttribute(paintCol, 3));
  paintGeo.setIndex(paintIdx);
  paintGeo.computeVertexNormals();
  const paintMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const paintMesh = new THREE.Mesh(paintGeo, paintMat);
  paintMesh.receiveShadow = true;

  geometries.push(rodGeo, clothGeo, paintGeo);
  materials.push(rodMat, lightMat, clothMat, paintMat);
  group.add(rodMesh, lightMesh, clothMesh, paintMesh);

  return {
    group,
    clothMat,
    setGateState: (gate, state) => {
      lights.forEach((l, i) => {
        if (l.gate === gate) lightMesh.setColorAt(i, GATE_COLORS[state]);
      });
      if (lightMesh.instanceColor) lightMesh.instanceColor.needsUpdate = true;
    },
    redrawTexts,
    dispose: () => {
      rodMesh.dispose();
      lightMesh.dispose();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      atlas.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Race logic
// ---------------------------------------------------------------------------

export function createFarolDownhillRace(options: FarolDownhillRaceOptions): FarolDownhillRaceHandle {
  const { scene, sampleGroundY, onStart, onCheckpoint, onMissedCheckpoint, onFinish } = options;

  const scenery = buildScenery(sampleGroundY);
  const { group } = scenery;
  scene.add(group);
  const hud = mountHud();
  hud?.setLabel(t('race.label'));

  let best = loadBest();
  const medalsPaid = new Set<FarolRaceMedal>();

  let disposed = false;
  let running = false;
  let time = 0;
  let nextGate = 0;
  const splits: number[] = [];
  let maxS = 0;
  let stallTimer = 0;
  let splitTimer = 0;
  let cardTimer = 0;
  let card: CardMode = 'hidden';
  let hasPrev = false;
  const prev = { s: 0, d: 0 };
  const cur = { s: 0, d: 0 };

  const showCard = (mode: CardMode, seconds = 0): void => {
    card = mode;
    cardTimer = seconds;
    hud?.setMode(mode);
  };
  /** Best time and the next medal to go for */
  const bestLine = (): string => {
    const reached = best ? medalFor(best.time) : null;
    const next: FarolRaceMedal | null =
      reached === 'gold' ? null : reached === 'silver' ? 'gold' : reached ? 'silver' : 'bronze';
    const goal = next ? `${MEDAL_ICON[next]} ${formatLimit(FAROL_RACE.medalTimes[next])}` : '';
    if (!best) return t('race.goal', { goal });
    const line = t('race.best', { time: formatRaceTime(best.time) });
    return goal ? `${line} · ${goal}` : line;
  };
  const resetGates = (next: number): void => {
    for (let g = 0; g <= GATE_COUNT + 1; g++) scenery.setGateState(g, g === next ? 'next' : 'idle');
  };

  const cancel = (): void => {
    running = false;
    hud?.setTone('');
    showCard('hidden');
    resetGates(0);
  };

  const start = (timeInFrame: number): void => {
    running = true;
    time = timeInFrame;
    nextGate = 0;
    splits.length = 0;
    maxS = FAROL_RACE.startS;
    stallTimer = 0;
    splitTimer = 0;
    hud?.setTone('');
    hud?.setLabel(t('race.label'));
    hud?.setSub(bestLine());
    showCard('running');
    resetGates(1);
    scenery.setGateState(0, 'passed');
    onStart?.();
  };

  const passCheckpoint = (at: number): void => {
    splits.push(at);
    const ref = best?.splits[nextGate];
    const delta = ref === undefined ? null : at - ref;
    scenery.setGateState(nextGate + 1, 'passed');
    scenery.setGateState(nextGate + 2, 'next');
    hud?.setTone(delta === null ? '' : delta <= 0 ? 'ahead' : 'behind');
    hud?.setSub(
      t('race.split', { n: nextGate + 1, delta: delta === null ? formatRaceTime(at) : formatDelta(delta) })
    );
    splitTimer = SPLIT_SHOW_SEC;
    nextGate++;
    onCheckpoint?.(nextGate, delta);
  };

  const miss = (): void => {
    running = false;
    hud?.setTone('');
    hud?.setTime(formatRaceTime(time));
    hud?.setSub(t('race.missed'));
    showCard('missed', CARD_MISSED_SEC);
    resetGates(0);
    scenery.setGateState(nextGate + 1, 'missed');
    onMissedCheckpoint?.();
  };

  const finish = (at: number): void => {
    running = false;
    time = at;
    const medal = medalFor(at);
    const previousBest = best?.time ?? null;
    const isNewBest = previousBest === null || at < previousBest;
    let points: number = FAROL_RACE.repeatPoints;
    if (medal && !medalsPaid.has(medal)) {
      medalsPaid.add(medal);
      points = FAROL_RACE.medalPoints[medal];
    }
    if (isNewBest && previousBest !== null) points += FAROL_RACE.newBestPoints;
    if (isNewBest) {
      best = { time: at, splits: [...splits] };
      saveBest(best);
    }
    scenery.setGateState(GATE_COUNT + 1, 'passed');
    hud?.setTone(previousBest === null ? '' : isNewBest ? 'ahead' : 'behind');
    hud?.setTime(formatRaceTime(at));
    hud?.setSub(
      previousBest === null
        ? t('race.firstBest')
        : t(isNewBest ? 'race.newBest' : 'race.offBest', { delta: formatDelta(at - previousBest) })
    );
    hud?.setLabel(medal ? MEDAL_ICON[medal] : '🏁');
    showCard('result', CARD_RESULT_SEC);
    onFinish?.({ time: at, medal, previousBest, isNewBest, points });
  };

  /** Seconds into this frame at which the line was crossed downhill, or -1. */
  const crossing = (line: number, dt: number): number => {
    if (!(prev.s < line && cur.s >= line)) return -1;
    return (dt * (line - prev.s)) / (cur.s - prev.s);
  };
  const sideAt = (line: number): number =>
    Math.abs(prev.d + ((cur.d - prev.d) * (line - prev.s)) / Math.max(1e-6, cur.s - prev.s));

  const updateCard = (dt: number): void => {
    if (cardTimer <= 0) return;
    cardTimer -= dt;
    if (cardTimer > 0) return;
    if (card === 'result') {
      hud?.setTone('');
      hud?.setSub(t('race.hintTop'));
      showCard('hint', CARD_HINT_SEC);
    } else {
      showCard('hidden');
      resetGates(0);
    }
  };

  const update = (
    elapsed: number,
    simDt: number,
    skaterPos: THREE.Vector3,
    opts: FarolRaceUpdateOptions
  ): void => {
    if (disposed) return;
    scenery.clothMat.uniforms.uTime.value = elapsed % 1000;
    const dt = Number.isFinite(simDt) ? Math.min(Math.max(simDt, 0), MAX_SIM_STEP) : 0;

    worldToRoad(skaterPos.x, skaterPos.z, cur);
    const jumped = !hasPrev || Math.abs(cur.s - prev.s) > TELEPORT_M || Math.abs(cur.d - prev.d) > TELEPORT_M;
    if (!opts.isActive) {
      // Paused, or a menu over the still rolling board: the clock holds and nothing counts. Coasting on
      // behind a menu voids the run, or it would be a free ride.
      if (running && (jumped || cur.s - prev.s > 1)) cancel();
      if (!running || !hasPrev) {
        prev.s = cur.s;
        prev.d = cur.d;
        hasPrev = true;
      }
      return;
    }

    updateCard(dt);
    if (jumped) {
      if (running) cancel();
    } else if (running) {
      const before = time;
      time += dt;
      // Gates in riding order; a very long frame could cross two
      while (running) {
        const isFinish = nextGate === GATE_COUNT;
        const line = isFinish ? FAROL_RACE.finishS : FAROL_RACE.checkpointS[nextGate];
        const at = crossing(line, dt);
        if (at < 0) break;
        const reach = isFinish ? FAROL_RACE.finishHalfWidth : FAROL_RACE.checkpointHalfWidth;
        if (sideAt(line) > reach) miss();
        else if (isFinish) finish(before + at);
        else passCheckpoint(before + at);
      }
      if (running) {
        if (cur.s > maxS + 0.05) {
          maxS = cur.s;
          stallTimer = 0;
        } else {
          stallTimer += dt;
        }
        if (cur.s < maxS - UPHILL_CANCEL_M || stallTimer > STALL_CANCEL_SEC || time > MAX_RUN_SEC) {
          cancel();
        } else {
          hud?.setTime(formatRaceTime(time));
          if (splitTimer > 0 && (splitTimer -= dt) <= 0) {
            hud?.setTone('');
            hud?.setSub(bestLine());
          }
        }
      }
    } else if (!opts.isBailing) {
      const at = crossing(FAROL_RACE.startS, dt);
      if (at >= 0 && sideAt(FAROL_RACE.startS) <= FAROL_RACE.startHalfWidth) start(dt - at);
    }
    prev.s = cur.s;
    prev.d = cur.d;
    hasPrev = true;
  };

  resetGates(0);
  const stopLang = onLangChange(() => {
    scenery.redrawTexts();
    if (card !== 'result') hud?.setLabel(t('race.label'));
    if (card === 'running' && splitTimer <= 0) hud?.setSub(bestLine());
  });
  // The HUD font may still be loading when the signs are painted
  void document.fonts?.load?.('900 100px "Barlow Condensed"').then(
    () => {
      if (!disposed) scenery.redrawTexts();
    },
    () => {}
  );

  return {
    group,
    update,
    isRunning: () => running,
    getTime: () => time,
    getBest: () => best?.time ?? null,
    resetSession: () => {
      medalsPaid.clear();
      hasPrev = false;
      cancel();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopLang();
      hud?.dispose();
      scene.remove(group);
      scenery.dispose();
    },
  };
}

/** Banner text for the finish: medal, time and points. */
export function farolRaceFinishText(result: FarolRaceResult, points: number): string {
  const key = result.medal ? (`race.${result.medal}` as const) : ('race.finished' as const);
  return t(key, { time: formatRaceTime(result.time), pts: formatNum(points) });
}
