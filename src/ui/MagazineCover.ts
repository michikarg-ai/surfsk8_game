import { formatNum, getLang, t, type TranslationKey } from '../i18n/i18n';
import type { TrickPhotoPixels } from '../render/TrickPhoto';
import { resolveAssetUrl } from '../utils/assetUrl';
import type { FarolCoverChallengeId } from '../world/FarolEventsAndQuest';

/** Everything printed on a cover comes from the run that earned it. */
export interface CoverStory {
  challenge: FarolCoverChallengeId;
  trick: string;
  tricks: readonly string[];
  speedKmh: number;
  airSec: number | null;
  rewardPts: number;
  rider: string;
  night: boolean;
  swellRush: boolean;
  bailed: boolean;
  date: Date;
}

/** Where the photographer puts the skater, so that every layout has room for its text. */
export const COVER_FRAMES: Record<
  FarolCoverChallengeId,
  { x: number; top: number; height: number; width: number }
> = {
  CAB_ROOF_JUMP: { x: 0.58, top: 0.13, height: 0.5, width: 0.72 },
  FORT_POOL_TRICKS: { x: 0.5, top: 0.15, height: 0.48, width: 0.72 },
  RESCUE_GAP: { x: 0.42, top: 0.13, height: 0.48, width: 0.72 },
};

const W = 1500;
const H = 2000;
const HEAD = 'Barlow Condensed';
const HAND = 'SRFSK8 Marker';
const ISSUE_KEY = 'surfsk8.coverIssue.v1';
const JPEG_QUALITY = 0.94;

let markerFont: Promise<unknown> | null = null;

/** The page uses Barlow already; the marker font ships with the game and is only loaded for a cover. */
export async function loadCoverFonts(): Promise<void> {
  if (!document.fonts) return;
  markerFont ??= new FontFace(HAND, `url(${resolveAssetUrl('fonts/PermanentMarker.woff2')})`)
    .load()
    .then((f) => document.fonts.add(f));
  const all = Promise.allSettled([
    markerFont,
    ...['600', '700', '800', '900', 'italic 800', 'italic 900'].map((w) => document.fonts.load(`${w} 40px "${HEAD}"`, 'AÄß€')),
  ]);
  await Promise.race([all, new Promise((r) => window.setTimeout(r, 2500))]);
}

type Ctx = CanvasRenderingContext2D;

const face = (weight: string, size: number, family = HEAD): string => `${weight} ${size}px "${family}", Impact, sans-serif`;

/** Largest size up to `max` at which the text fits `width`. */
function fitSize(ctx: Ctx, text: string, weight: string, width: number, max: number, family = HEAD): number {
  ctx.font = face(weight, 100, family);
  return Math.min(max, (width / Math.max(1, ctx.measureText(text).width)) * 100);
}

/** Letter-spaced single line; returns its width. `anchor` 0 = left, 0.5 = centre, 1 = right. */
function tracked(ctx: Ctx, text: string, x: number, y: number, spacing: number, anchor = 0): number {
  const chars = [...text];
  let width = -spacing;
  for (const ch of chars) width += ctx.measureText(ch).width + spacing;
  let cx = x - width * anchor;
  const align = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const ch of chars) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
  ctx.textAlign = align;
  return width;
}

/** Greedy word wrap at the current font. */
function wrap(ctx: Ctx, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Splits a headline into the lines that allow the biggest type inside width x height. */
function setHeadline(
  ctx: Ctx,
  text: string,
  weight: string,
  width: number,
  height: number,
  leading: number,
  family = HEAD
): { lines: string[]; size: number } {
  const words = text.split(' ');
  let best = { lines: [text], size: 0 };
  for (let mask = 0; mask < 1 << (words.length - 1); mask++) {
    const lines = [words[0]];
    for (let i = 1; i < words.length; i++) {
      if (mask & (1 << (i - 1))) lines.push(words[i]);
      else lines[lines.length - 1] += ` ${words[i]}`;
    }
    if (lines.length > 3 || (lines.length > 1 && lines.some((l) => l.length < 3))) continue;
    const size = Math.min(
      height / (lines.length * leading),
      ...lines.map((l) => fitSize(ctx, l, weight, width, 1000, family))
    );
    if (size > best.size * 1.04) best = { lines, size };
  }
  return best;
}

interface Photo {
  full: HTMLCanvasElement;
  rider: HTMLCanvasElement;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  return [c, ctx];
}

function freeCanvas(c: HTMLCanvasElement): void {
  c.width = c.height = 0;
}

/** Tone curve that lifts a dark photo (night, shaded pool) towards print brightness; keeps black black. */
function darkroom(data: Uint8Array): Uint8Array {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4 * 97) {
    sum += data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
    n++;
  }
  const mean = Math.max(0.04, sum / n / 255);
  const gamma = Math.min(1, Math.max(0.66, Math.log(0.38) / Math.log(mean)));
  const curve = new Uint8Array(256);
  for (let i = 0; i < 256; i++) curve[i] = Math.round(255 * (i / 255) ** gamma);
  return curve;
}

/** Turns the GPU copy into the photo and a cut-out of the skater. */
function developPhoto({ data, width, height }: TrickPhotoPixels): Photo {
  const [full, fctx] = makeCanvas(width, height);
  const [rider, rctx] = makeCanvas(width, height);
  const image = fctx.createImageData(width, height);
  const cut = rctx.createImageData(width, height);
  const src = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const a = new Uint32Array(image.data.buffer);
  const b = new Uint32Array(cut.data.buffer);
  const lift = darkroom(data);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width;
    const to = y * width;
    for (let x = 0; x < width; x++) {
      const raw = src[from + x];
      const alpha = raw >>> 24;
      const px = lift[raw & 255] | (lift[(raw >>> 8) & 255] << 8) | (lift[(raw >>> 16) & 255] << 16);
      a[to + x] = px | 0xff000000;
      // Trim the outermost edge pixels: they carry the background's colour
      if (alpha > 90) b[to + x] = px | (Math.min(255, (alpha - 90) * 1.6) << 24);
    }
  }
  fctx.putImageData(image, 0, 0);
  rctx.putImageData(cut, 0, 0);
  return { full, rider };
}

function shade(ctx: Ctx, y0: number, y1: number, rgb: string, a0: number, a1: number): void {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  // Eased stops: no visible edge where the shade begins
  for (let i = 0; i <= 8; i++) {
    const k = i / 8;
    g.addColorStop(k, `rgba(${rgb},${(a0 + (a1 - a0) * k * k * (3 - 2 * k)).toFixed(3)})`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
}

function shadeSide(ctx: Ctx, x0: number, x1: number, y: number, h: number, alpha: number): void {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, `rgba(8,12,18,${alpha})`);
  g.addColorStop(0.45, `rgba(8,12,18,${alpha * 0.62})`);
  g.addColorStop(1, 'rgba(8,12,18,0)');
  ctx.save();
  ctx.fillStyle = g;
  // Row by row, so that it also fades out at the top and bottom instead of ending in a hard edge
  const fade = 260;
  for (let row = 0; row < h; row += 2) {
    const k = Math.min(1, row / fade, (h - row) / fade);
    ctx.globalAlpha = k * k * (3 - 2 * k);
    ctx.fillRect(Math.min(x0, x1), y + row, Math.abs(x1 - x0), 2);
  }
  ctx.restore();
}

const MAST = 'GIGANTE';
const CAP = 0.7; // cap height of Barlow Condensed

/** Masthead stretched to an exact width; returns the baseline. */
function masthead(ctx: Ctx, x: number, top: number, width: number, height: number, color: string): number {
  const size = height / CAP;
  ctx.save();
  ctx.font = face('900', size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const natural = ctx.measureText(MAST);
  const ink = natural.actualBoundingBoxRight + natural.actualBoundingBoxLeft;
  ctx.translate(x, top + height);
  ctx.scale(width / ink, 1);
  ctx.fillStyle = color;
  ctx.fillText(MAST, natural.actualBoundingBoxLeft, 0);
  ctx.restore();
  return top + height;
}

function drawRiderOver(ctx: Ctx, photo: Photo, x: number, y: number, w: number, h: number, clipTop: number, clipBottom: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, clipTop, W, clipBottom - clipTop);
  ctx.clip();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 8;
  ctx.drawImage(photo.rider, x, y, w, h);
  ctx.restore();
}

function barcode(ctx: Ctx, x: number, y: number, issue: number): void {
  const w = 214;
  const h = 128;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#111111';
  let seed = 7919 * (issue + 3);
  let cx = x + 16;
  while (cx < x + w - 20) {
    seed = (seed * 48271) % 2147483647;
    const bar = 2 + (seed % 3) * 2;
    ctx.fillRect(cx, y + 12, bar, h - 42);
    cx += bar + 2 + ((seed >> 5) % 3) * 2;
  }
  ctx.font = face('600', 22);
  ctx.textAlign = 'left';
  tracked(ctx, `4 208 025 0${String(issue).padStart(2, '0')}`, x + w / 2, y + h - 9, 2.5, 0.5);
}

interface CoverLine {
  title: string;
  sub: string;
}

const PERFECT = /^PERFECT /;

/** "INDY AIR, SNAP x2" in the order they were ridden. */
function trickList(tricks: readonly string[]): string {
  const count = new Map<string, number>();
  for (const raw of tricks) {
    const name = raw
      .replace(PERFECT, '')
      .toLowerCase()
      .replace(/(^|[ -])\p{L}/gu, (m) => m.toUpperCase())
      .replace('Fs ', 'FS ');
    count.set(name, (count.get(name) ?? 0) + 1);
  }
  const names = [...count].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
  return names.slice(-4).join(', ');
}

function coverLines(s: CoverStory): CoverLine[] {
  const line = (key: string, vars?: Record<string, string | number>): CoverLine => ({
    title: t(`cover.${key}T` as TranslationKey, vars),
    sub: t(`cover.${key}S` as TranslationKey, vars),
  });
  const own = { CAB_ROOF_JUMP: 'cab1', FORT_POOL_TRICKS: 'pool1', RESCUE_GAP: 'gap1' }[s.challenge];
  const filler = { CAB_ROOF_JUMP: 'gulls', FORT_POOL_TRICKS: 'bush', RESCUE_GAP: 'push' }[s.challenge];
  const lines = [line(own)];
  if (s.bailed) lines.push(line('bail'));
  if (s.swellRush) lines.push(line('swell'));
  else if (s.night) lines.push(line('night'));
  lines.push(line('fee', { pts: formatNum(s.rewardPts) }), line(filler));
  return lines.slice(0, 3);
}

function deckText(s: CoverStory): string {
  const num = (n: number): string => n.toLocaleString(getLang() === 'de' ? 'de-DE' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (s.challenge === 'FORT_POOL_TRICKS') {
    return s.tricks.length > 0
      ? t('cover.poolDeck', { tricks: trickList(s.tricks) })
      : t('cover.poolDeckNone', { speed: s.speedKmh });
  }
  if (s.airSec !== null) return t('cover.jumpDeck', { speed: s.speedKmh, air: num(s.airSec) });
  return t(s.challenge === 'CAB_ROOF_JUMP' ? 'cover.jumpDeckNoAir' : 'cover.gapDeckNoAir', { speed: s.speedKmh });
}

const dateLine = (s: CoverStory): string =>
  s.date.toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-GB', { month: 'long', year: 'numeric' }).toUpperCase();

/** Stacked cover lines beside the skater. */
function sideColumn(ctx: Ctx, lines: CoverLine[], x: number, y: number, width: number, align: 'left' | 'right', accent: string): void {
  ctx.textAlign = align;
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 16;
  let cy = y;
  for (const l of lines) {
    ctx.fillStyle = accent;
    ctx.font = face('900', 62);
    for (const row of wrap(ctx, l.title.toUpperCase(), width)) {
      ctx.fillText(row, x, cy);
      cy += 56;
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = face('600', 38);
    cy -= 10;
    for (const row of wrap(ctx, l.sub, width)) {
      ctx.fillText(row, x, cy);
      cy += 40;
    }
    cy += 52;
  }
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
}

/** Full-bleed photo, yellow masthead, huge italic headline at the bottom left. */
function layoutCab(ctx: Ctx, photo: Photo, s: CoverStory, issue: number): void {
  const yellow = '#ffd21c';
  ctx.drawImage(photo.full, 0, 0, W, H);
  shade(ctx, 0, 460, '6,14,28', 0.62, 0);
  shade(ctx, 1080, H, '6,10,16', 0, 0.9);
  shadeSide(ctx, 0, 620, 300, 1200, 0.5);

  ctx.fillStyle = '#ffffff';
  ctx.font = face('700', 34);
  tracked(ctx, t('cover.tagline').toUpperCase(), 66, 74, 5);
  tracked(ctx, `FAROL  ·  ${t('cover.issue', { n: issue }).toUpperCase()}  ·  ${dateLine(s)}`, W - 66, 74, 4, 1);
  const base = masthead(ctx, 60, 100, W - 120, 300, yellow);
  drawRiderOver(ctx, photo, 0, 0, W, H, 96, base + 6);

  sideColumn(ctx, coverLines(s), 66, 560, 404, 'left', yellow);

  const head = setHeadline(ctx, s.trick, 'italic 900', W - 150, 430, 0.8);
  const deckY = H - 92;
  const headBase = deckY - 96;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = face('italic 900', head.size);
  head.lines.forEach((l, i) => ctx.fillText(l, 62, headBase - (head.lines.length - 1 - i) * head.size * 0.8));
  const top = headBase - (head.lines.length - 1) * head.size * 0.8 - head.size * CAP;
  ribbon(ctx, t('cover.cabKicker', { rider: s.rider }).toUpperCase(), 66, top - 96, yellow, '#101418');
  ctx.fillStyle = '#ffffff';
  ctx.font = face('700', fitSize(ctx, deckText(s), '700', W - 390, 52));
  ctx.textAlign = 'left';
  ctx.fillText(deckText(s), 66, deckY);
  priceLine(ctx, 66, H - 40, '#ffffff', 'left');
  barcode(ctx, W - 66 - 214, H - 46 - 128, issue);
}

/** Skewed label like the game's own banners. */
function ribbon(ctx: Ctx, text: string, x: number, y: number, bg: string, ink: string, maxWidth = W - 160): void {
  const size = fitSize(ctx, text, 'italic 900', maxWidth - 48, 58);
  ctx.font = face('italic 900', size);
  const w = ctx.measureText(text).width + 48;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.moveTo(x + 14, y);
  ctx.lineTo(x + w + 14, y);
  ctx.lineTo(x + w, y + 74);
  ctx.lineTo(x, y + 74);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.textAlign = 'left';
  ctx.fillText(text, x + 26, y + 37 + size * 0.35);
}

function priceLine(ctx: Ctx, x: number, y: number, color: string, align: 'left' | 'right' | 'center'): void {
  ctx.fillStyle = color;
  ctx.font = face('600', 28);
  ctx.textAlign = align;
  ctx.fillText(t('cover.price'), x, y);
}

/** Paper border, coral masthead and a hand-lettered headline, with the stories in a strip below. */
function layoutPool(ctx: Ctx, photo: Photo, s: CoverStory, issue: number): void {
  const paper = '#f6efe0';
  const ink = '#191613';
  const coral = '#e8412a';
  const m = 54;
  const photoTop = 96;
  const photoBottom = 1640;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, W, H);
  const pw = W - 2 * m;
  const scale = pw / W;
  const ph = H * scale;
  const py = photoTop - 40;
  ctx.save();
  ctx.beginPath();
  ctx.rect(m, photoTop, pw, photoBottom - photoTop);
  ctx.clip();
  ctx.drawImage(photo.full, m, py, pw, ph);
  shade(ctx, photoTop, 460, '10,20,30', 0.4, 0);
  shade(ctx, 1080, photoBottom, '12,10,8', 0, 0.82);
  ctx.restore();

  ctx.fillStyle = ink;
  ctx.font = face('700', 32);
  tracked(ctx, `FAROL  ·  ${t('cover.tagline').toUpperCase()}`, m, 68, 5);
  tracked(ctx, `${t('cover.issue', { n: issue }).toUpperCase()}  ·  ${dateLine(s)}`, W - m, 68, 4, 1);

  const base = masthead(ctx, m + 26, photoTop + 28, pw - 52, 270, paper);
  ctx.save();
  ctx.beginPath();
  ctx.rect(m, photoTop, pw, photoBottom - photoTop);
  ctx.clip();
  drawRiderOver(ctx, photo, m, py, pw, ph, photoTop, base + 6);
  ctx.restore();

  // Headline written across the picture
  const words = s.trick.replace('°', '');
  const head = setHeadline(ctx, words, '400', pw - 130, 290, 0.98, HAND);
  ctx.save();
  ctx.translate(W / 2, 1484);
  ctx.rotate(-0.045);
  ctx.textAlign = 'center';
  ctx.font = face('400', head.size, HAND);
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 24;
  head.lines.forEach((l, i) => {
    const y = -(head.lines.length - 1 - i) * head.size * 0.98;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(l, 0, y);
  });
  ctx.shadowBlur = 0;
  ctx.restore();

  const kicker = t('cover.poolKicker', { rider: s.rider }).toUpperCase();
  ribbon(ctx, kicker, m + 40, photoBottom - 104, coral, '#ffffff', pw * 0.9);

  // Three stories on paper
  const deck = deckText(s);
  ctx.fillStyle = ink;
  ctx.textAlign = 'left';
  ctx.font = face('800', fitSize(ctx, deck, '800', pw, 56));
  ctx.fillText(deck, m, 1716);
  ctx.fillRect(m, 1740, pw, 4);
  const cols = coverLines(s).slice(0, 2);
  const colW = (pw - 214 - 80) / 2;
  cols.forEach((l, i) => {
    const x = m + i * (colW + 40);
    ctx.fillStyle = coral;
    let size = 54;
    ctx.font = face('900', size);
    while (size > 36 && wrap(ctx, l.title.toUpperCase(), colW - 10).length > 1) ctx.font = face('900', (size -= 2));
    let y = 1808;
    for (const row of wrap(ctx, l.title.toUpperCase(), colW - 10)) {
      ctx.fillText(row, x, y);
      y += size * 0.92;
    }
    ctx.fillStyle = ink;
    ctx.font = face('600', 36);
    y -= 6;
    for (const row of wrap(ctx, l.sub, colW - 10)) {
      ctx.fillText(row, x, y);
      y += 38;
    }
  });
  priceLine(ctx, m, H - 60, ink, 'left');
  barcode(ctx, W - m - 214, 1782, issue);
}

/** White masthead, slanted teal block with the headline in dark ink, stories on the right. */
function layoutGap(ctx: Ctx, photo: Photo, s: CoverStory, issue: number): void {
  const teal = '#19d3c0';
  const ink = '#08211f';
  const orange = '#ff7a1c';
  ctx.drawImage(photo.full, 0, 0, W, H);
  shade(ctx, 0, 470, '4,26,36', 0.62, 0);
  shadeSide(ctx, W, W - 620, 300, 1300, 0.5);
  shade(ctx, 1000, 1500, '4,20,26', 0, 0.45);

  ctx.fillStyle = teal;
  ctx.fillRect(0, 0, W, 78);
  ctx.fillStyle = ink;
  ctx.font = face('800', 36);
  tracked(ctx, `FAROL  ·  ${t('cover.tagline').toUpperCase()}`, 66, 52, 5);
  tracked(ctx, `${t('cover.issue', { n: issue }).toUpperCase()}  ·  ${dateLine(s)}`, W - 66, 52, 4, 1);
  const base = masthead(ctx, 60, 112, W - 120, 300, '#ffffff');
  drawRiderOver(ctx, photo, 0, 0, W, H, 78, base + 6);

  sideColumn(ctx, coverLines(s), W - 66, 580, 404, 'right', teal);

  const blockTop = 1500;
  ctx.fillStyle = teal;
  ctx.beginPath();
  ctx.moveTo(0, blockTop + 70);
  ctx.lineTo(W, blockTop - 40);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.fill();

  const head = setHeadline(ctx, s.trick, 'italic 900', W - 150, 232, 0.8);
  const headBase = head.lines.length === 1 ? 1806 : 1814;
  ctx.fillStyle = ink;
  ctx.textAlign = 'left';
  ctx.font = face('italic 900', head.size);
  head.lines.forEach((l, i) => ctx.fillText(l, 62, headBase - (head.lines.length - 1 - i) * head.size * 0.8));

  const deck = deckText(s);
  ctx.font = face('700', fitSize(ctx, deck, '700', W - 390, 52));
  ctx.fillText(deck, 66, H - 92);
  priceLine(ctx, 66, H - 40, ink, 'left');
  barcode(ctx, W - 66 - 214, H - 46 - 128, issue);

  ctx.save();
  ctx.translate(0, blockTop + 70);
  ctx.rotate(Math.atan2(-110, W));
  ribbon(ctx, t('cover.gapKicker', { rider: s.rider }).toUpperCase(), 66, -58, orange, '#ffffff');
  ctx.restore();
}

/** Paper: fine grain, a soft sheen and the shade along the spine. */
function printFinish(ctx: Ctx): void {
  const [noise, nctx] = makeCanvas(256, 256);
  const img = nctx.createImageData(256, 256);
  let seed = 20250;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    const v = 96 + (seed % 64);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  nctx.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(noise, 'repeat');
  if (pattern) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  freeCanvas(noise);
  const spine = ctx.createLinearGradient(0, 0, 46, 0);
  spine.addColorStop(0, 'rgba(0,0,0,0.34)');
  spine.addColorStop(0.3, 'rgba(0,0,0,0.05)');
  spine.addColorStop(0.42, 'rgba(255,255,255,0.16)');
  spine.addColorStop(0.62, 'rgba(0,0,0,0.12)');
  spine.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spine;
  ctx.fillRect(0, 0, 46, H);
  const sheen = ctx.createLinearGradient(0, 0, W, H * 0.7);
  sheen.addColorStop(0, 'rgba(255,255,255,0.07)');
  sheen.addColorStop(0.45, 'rgba(255,255,255,0)');
  sheen.addColorStop(1, 'rgba(255,255,255,0.035)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, W, H);
}

export function drawCover(pixels: TrickPhotoPixels, story: CoverStory, issue: number, width: number): HTMLCanvasElement {
  const photo = developPhoto(pixels);
  const [canvas, ctx] = makeCanvas(width, Math.round((width * H) / W));
  ctx.scale(width / W, width / W);
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';
  const layout = { CAB_ROOF_JUMP: layoutCab, FORT_POOL_TRICKS: layoutPool, RESCUE_GAP: layoutGap }[story.challenge];
  layout(ctx, photo, story, issue);
  printFinish(ctx);
  freeCanvas(photo.full);
  freeCanvas(photo.rider);
  return canvas;
}

function nextIssue(): number {
  let n = 1;
  try {
    n = Math.max(0, Math.floor(Number(localStorage.getItem(ISSUE_KEY)) || 0)) + 1;
    localStorage.setItem(ISSUE_KEY, String(n));
  } catch {
    // Private mode: every issue is the first
  }
  return n;
}

function fileName(s: CoverStory): string {
  const slug = s.trick.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const d = s.date;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `farol-cover-${slug}-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.jpg`;
}

const CSS = `
.mag-overlay {
  position: absolute; inset: 0; z-index: 9700; display: flex; align-items: center; justify-content: center;
  gap: clamp(14px, 4%, 52px); outline: none;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
    max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: radial-gradient(ellipse at 50% 40%, rgba(24, 26, 32, 0.86), rgba(5, 6, 9, 0.95));
  container-type: size; font-family: var(--font-hud); animation: mag-fade 0.25s ease-out;
}
.mag-page {
  flex: 0 1 auto; min-width: 0; min-height: 0; height: min(100cqh - 32px, 133.33cqw * 0.62); aspect-ratio: 3 / 4;
  border-radius: 2px 5px 5px 2px; box-shadow: 0 26px 70px rgba(0, 0, 0, 0.75), 3px 3px 0 -1px #d9d4c8, 5px 5px 0 -1px #a8a397;
  transform: rotate(-1.2deg); animation: mag-land 0.55s cubic-bezier(0.2, 1.1, 0.35, 1);
}
.mag-page canvas { display: block; width: 100%; height: 100%; border-radius: inherit; }
.mag-side { position: relative; z-index: 1; flex: 0 1 300px; min-width: 190px; display: flex; flex-direction: column; gap: 12px; animation: mag-rise 0.35s 0.2s ease-out backwards; }
.mag-title {
  font-size: clamp(26px, 6cqh, 46px); font-weight: 900; font-style: italic; line-height: 0.95; text-transform: uppercase;
  color: var(--yellow); margin-bottom: 6px;
}
.mag-actions { display: flex; flex-direction: column; gap: 12px; }
.mag-actions .summary-btn { flex: 0 0 auto; min-height: 48px; }
.mag-actions .summary-btn:focus-visible { outline: 3px solid var(--yellow); outline-offset: 3px; }
.mag-status { min-height: 1.3em; font-size: 14px; font-weight: 600; color: #cfd3da; overflow-wrap: anywhere; }
@container (max-aspect-ratio: 1 / 1) {
  .mag-side { flex: 0 0 auto; width: min(100%, 460px); min-width: 0; gap: 8px; text-align: center; }
  .mag-page { height: auto; width: min(94cqw, (100cqh - 236px) * 0.75); flex: 0 0 auto; }
  .mag-title { font-size: clamp(24px, 7cqw, 38px); margin: 0; }
  .mag-actions { flex-flow: row wrap; gap: 10px; }
  .mag-actions .summary-btn { flex: 1 1 40%; padding: 10px 12px; }
  .mag-actions .summary-btn-primary { flex-basis: 100%; }
  .mag-actions.has-share .summary-btn-primary { flex-basis: 40%; }
  .mag-actions.has-share .mag-keep { flex-basis: 100%; }
}
.mag-overlay.is-tall { flex-direction: column; gap: 14px; }
@container (max-height: 460px) {
  .mag-side { gap: 8px; }
  .mag-actions { gap: 8px; }
  .mag-actions .summary-btn { min-height: 44px; padding: 8px 12px; }
}
/* Quest card, stamp and flash live outside the frame and would lie on top */
.mag-cover-open .farol-ui-root, .mag-cover-open #farol-race-hud { display: none !important; }
@keyframes mag-fade { from { opacity: 0; } }
@keyframes mag-land { from { opacity: 0; transform: translateY(-9%) rotate(7deg) scale(1.22); } }
@keyframes mag-rise { from { opacity: 0; transform: translateY(14px); } }
@media (prefers-reduced-motion: reduce) {
  .mag-page, .mag-side { animation: none; }
}`;

const KEY_GUARD_MS = 500;

/** Shows the printed cover over the frozen game. The canvas on screen is the file that gets saved. */
export class MagazineCover {
  private root: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private status: HTMLElement | null = null;
  private blob: Promise<Blob> | null = null;
  private file = '';
  private openedAt = 0;
  private observer: ResizeObserver | null = null;

  constructor(
    private readonly parent: HTMLElement,
    private readonly printWidth: number,
    private readonly onClosed: () => void
  ) {}

  public open(pixels: TrickPhotoPixels, story: CoverStory, sessionOver: boolean): void {
    this.close(true);
    const canvas = drawCover(pixels, story, nextIssue(), this.printWidth);
    this.canvas = canvas;
    this.file = fileName(story);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('cover.aria', { headline: story.trick, rider: story.rider }));

    if (!document.getElementById('mag-cover-style')) {
      const style = document.createElement('style');
      style.id = 'mag-cover-style';
      style.textContent = CSS;
      document.head.append(style);
    }
    const root = document.createElement('div');
    root.className = 'mag-overlay';
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'mag-title');

    const page = document.createElement('div');
    page.className = 'mag-page';
    page.append(canvas);
    const side = document.createElement('div');
    side.className = 'mag-side';
    const title = document.createElement('div');
    title.className = 'mag-title';
    title.id = 'mag-title';
    title.textContent = t('cover.title');
    const actions = document.createElement('div');
    actions.className = 'mag-actions';
    const button = (label: string, variant: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `summary-btn ${variant}`;
      const span = document.createElement('span');
      span.textContent = label;
      b.append(span);
      b.addEventListener('click', () => {
        // A thumb still tapping tricks must not hit a button that has just appeared
        if (performance.now() - this.openedAt >= KEY_GUARD_MS) run();
      });
      actions.append(b);
      return b;
    };
    button(t('cover.download'), 'summary-btn-primary', () => void this.download());
    if (this.canShare()) {
      actions.classList.add('has-share');
      button(t('cover.share'), 'summary-btn-secondary', () => void this.share());
    }
    button(t(sessionOver ? 'cover.results' : 'cover.keep'), 'summary-btn-secondary mag-keep', () => this.close());
    const status = document.createElement('div');
    status.className = 'mag-status';
    status.setAttribute('role', 'status');
    side.append(title, actions, status);
    root.append(page, side);
    // Neither the camera nor the touch controls below may see these
    for (const type of ['pointerdown', 'touchstart', 'mousedown', 'wheel']) {
      root.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    }

    this.status = status;
    this.root = root;
    this.openedAt = performance.now();
    this.parent.append(root);
    document.body.classList.add('mag-cover-open');
    this.observer = new ResizeObserver(() => root.classList.toggle('is-tall', root.clientHeight >= root.clientWidth));
    this.observer.observe(root);
    root.classList.toggle('is-tall', root.clientHeight >= root.clientWidth);
    root.focus({ preventScroll: true });

    // Encoded ahead, so that sharing still counts as the direct result of the tap
    this.blob = new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', JPEG_QUALITY);
    });
    this.blob.catch(() => {});
  }

  /** Closes and frees everything; `silent` when the game itself takes the cover away. */
  public close(silent = false): void {
    if (!this.root) return;
    this.observer?.disconnect();
    this.observer = null;
    this.root.remove();
    document.body.classList.remove('mag-cover-open');
    this.root = null;
    this.status = null;
    if (this.canvas) freeCanvas(this.canvas);
    this.canvas = null;
    this.blob = null;
    if (!silent) this.onClosed();
  }

  /** Swallows every key while open. Keys held since the ride only repeat and therefore do nothing. */
  public handleKeyDown(e: KeyboardEvent): boolean {
    const root = this.root;
    if (!root) return false;
    const fresh = !e.repeat && performance.now() - this.openedAt >= KEY_GUARD_MS;
    const focused = document.activeElement;
    const buttons = [...root.querySelectorAll('button')];
    const onButton = buttons.some((b) => b === focused);
    if (e.code === 'Tab') {
      e.preventDefault();
      const i = buttons.findIndex((b) => b === focused);
      const next = i < 0 ? (e.shiftKey ? buttons.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next].focus();
    } else if (e.code === 'Escape') {
      e.preventDefault();
      if (fresh) this.close();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') {
      if (!fresh || !onButton) e.preventDefault();
    } else if (!e.metaKey && !e.ctrlKey) {
      e.preventDefault();
    }
    return true;
  }

  private canShare(): boolean {
    if (!window.matchMedia?.('(pointer: coarse)').matches || !navigator.canShare) return false;
    try {
      return navigator.canShare({ files: [new File([new Uint8Array(1)], 'cover.jpg', { type: 'image/jpeg' })] });
    } catch {
      return false;
    }
  }

  private async download(): Promise<void> {
    const { blob, file } = this;
    if (!blob) return;
    try {
      const url = URL.createObjectURL(await blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      a.style.display = 'none';
      this.parent.append(a);
      a.click();
      a.remove();
      // Browsers read the file after the click returns
      window.setTimeout(() => URL.revokeObjectURL(url), 20000);
      if (this.status) this.status.textContent = t('cover.saved', { file });
    } catch {
      if (this.status) this.status.textContent = t('cover.failed');
    }
  }

  private async share(): Promise<void> {
    const { blob, file } = this;
    if (!blob) return;
    try {
      const data = await blob;
      await navigator.share({ files: [new File([data], file, { type: 'image/jpeg' })] });
    } catch (err) {
      // Closing the share sheet is no error
      if ((err as Error).name !== 'AbortError' && this.status) this.status.textContent = t('cover.failed');
    }
  }
}
