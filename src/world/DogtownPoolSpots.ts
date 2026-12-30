import * as THREE from 'three';

/**
 * The named spots of a backyard pool, as skaters call them. Carving high on the wall over one lights it up;
 * all four make the round. Every further round adds a small twist: a given order, then a time limit.
 */

export const POOL_SPOT_IDS = ['light', 'stairs', 'deathbox', 'coping'] as const;
export type PoolSpotId = (typeof POOL_SPOT_IDS)[number];
export type PoolRoundMode = 'free' | 'order' | 'timed';

export const DOGTOWN_SPOTS = {
  points: [200, 300, 400, 600],
  kingPoints: { free: 1500, order: 2000, timed: 2000 },
  timeLimitSec: 40,
  /** Rounds per session that pay in full; later ones pay a tenth */
  fullRounds: 3,
  spotFlow: 8,
  kingFlow: 30,
} as const;

interface SpotDef {
  /** Centre of the pool end the wall belongs to, its radius and the direction of the spot seen from there */
  cx: number;
  cz: number;
  radius: number;
  angle: number;
  /** Half the width of the zone along the wall, metres */
  half: number;
  /** Wheels at least this high (deck = 0) */
  minY: number;
  /** Centre of the painted sign below the coping, metres of wall */
  paintAt: number;
}

const DEEP = { cx: -5.2, cz: 0.5, radius: 6.55 };
const SHALLOW = { cx: 5.8, cz: 1.6, radius: 5.35 };

/** Same anchors as the lamp, steps, skimmer and coping built by `generate_dogtown_pool.py` */
const SPOTS: Record<PoolSpotId, SpotDef> = {
  light: { ...DEEP, angle: Math.PI, half: 1.7, minY: -1.35, paintAt: 3.25 },
  stairs: { ...SHALLOW, angle: 0, half: 1.8, minY: -0.72, paintAt: 2.35 },
  deathbox: { ...DEEP, angle: Math.PI / 2, half: 1.7, minY: -1.35, paintAt: 2.05 },
  coping: { ...DEEP, angle: Math.PI + 0.835, half: 1.8, minY: -1.35, paintAt: 2.05 },
};

export interface PoolSpotEvent {
  id: PoolSpotId;
  points: number;
  /** 0..3: which one of this round */
  step: number;
}

export interface DogtownPoolSpotsOptions {
  scene: THREE.Scene;
  sampleGroundY: (x: number, z: number) => number;
  names: Record<PoolSpotId, string>;
  onSpot: (ev: PoolSpotEvent) => void;
  onKing: (mode: PoolRoundMode, points: number, next: PoolRoundMode) => void;
  onTimeUp: () => void;
  /** Something the HUD shows has changed */
  onChange: () => void;
}

const CELL_W = 512;
const CELL_H = 320;

function drawIcon(ctx: CanvasRenderingContext2D, id: PoolSpotId, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.lineWidth = 0.17;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = (...pts: number[]): void => {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.stroke();
  };
  if (id === 'light') {
    ctx.beginPath();
    ctx.arc(0, 0, 0.38, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      line(Math.cos(a) * 0.62, Math.sin(a) * 0.62, Math.cos(a) * 0.92, Math.sin(a) * 0.92);
    }
  } else if (id === 'stairs') {
    line(-0.95, 0.8, -0.95, 0.35, -0.35, 0.35, -0.35, -0.15, 0.25, -0.15, 0.25, -0.65, 0.95, -0.65);
  } else if (id === 'deathbox') {
    // Skull over the skimmer slot
    ctx.beginPath();
    ctx.arc(0, -0.28, 0.58, Math.PI * 0.85, Math.PI * 2.15);
    ctx.lineTo(0.34, 0.42);
    ctx.lineTo(-0.34, 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    for (const [ex, ey, r] of [[-0.23, -0.25, 0.16], [0.23, -0.25, 0.16], [0, 0.05, 0.07]]) {
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 0.05;
    for (const lx of [-0.14, 0, 0.14]) line(lx, 0.22, lx, 0.42);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillRect(-0.95, 0.62, 1.9, 0.26);
  } else {
    // Wheel on the coping
    ctx.beginPath();
    ctx.arc(-0.05, -0.38, 0.42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-0.05, -0.38, 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-0.95, 0.12);
    ctx.lineTo(0.3, 0.12);
    ctx.quadraticCurveTo(0.42, 0.75, 0.95, 0.9);
    ctx.stroke();
  }
  ctx.restore();
}

/** Two rows: the painted wall signs, then the round floating badges. */
function paintAtlas(canvas: HTMLCanvasElement, names: Record<PoolSpotId, string>): void {
  canvas.width = CELL_W * 4;
  canvas.height = CELL_H * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  let seed = 7;
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  POOL_SPOT_IDS.forEach((id, i) => {
    const x0 = i * CELL_W;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, 0, CELL_W, CELL_H);
    ctx.clip();
    ctx.fillStyle = ctx.strokeStyle = '#ffffff';
    ctx.shadowColor = 'rgba(255,255,255,0.55)';
    ctx.shadowBlur = 9;
    drawIcon(ctx, id, x0 + CELL_W / 2, 108, 74);
    // Hand-cut stencil letters
    let size = 84;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    do {
      size -= 4;
      ctx.font = `900 ${size}px "Barlow Condensed", "Arial Narrow", Impact, sans-serif`;
    } while (ctx.measureText(names[id]).width > CELL_W - 44 && size > 30);
    ctx.fillText(names[id], x0 + CELL_W / 2, 250);
    ctx.shadowBlur = 0;
    // Worn paint: scratches and specks the wheels have taken away
    ctx.globalCompositeOperation = 'destination-out';
    for (let k = 0; k < 420; k++) {
      ctx.globalAlpha = 0.25 + rnd() * 0.65;
      ctx.beginPath();
      ctx.arc(x0 + rnd() * CELL_W, rnd() * CELL_H, 0.6 + rnd() * rnd() * 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineCap = 'round';
    for (let k = 0; k < 26; k++) {
      ctx.globalAlpha = 0.2 + rnd() * 0.5;
      ctx.lineWidth = 0.8 + rnd() * 2.6;
      const sx = x0 + rnd() * CELL_W;
      const sy = rnd() * CELL_H;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(sx + 60, sy + (rnd() - 0.5) * 50, sx + 90 + rnd() * 120, sy + (rnd() - 0.5) * 90);
      ctx.stroke();
    }
    ctx.restore();

    // Badge
    const bx = x0 + CELL_W / 2;
    const by = CELL_H * 1.5;
    ctx.save();
    ctx.fillStyle = 'rgba(16,20,26,0.80)';
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(bx, by - 22, 104, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.moveTo(bx - 34, by + 92);
    ctx.lineTo(bx + 34, by + 92);
    ctx.lineTo(bx, by + 138);
    ctx.fill();
    ctx.fillStyle = ctx.strokeStyle = '#fff7d6';
    const badge = document.createElement('canvas');
    badge.width = badge.height = 200;
    const bctx = badge.getContext('2d')!;
    bctx.fillStyle = bctx.strokeStyle = '#fff7d6';
    drawIcon(bctx, id, 100, 100, 60);
    ctx.drawImage(badge, bx - 100, by - 122);
    ctx.restore();
  });
}

const DECAL_VERT = `
attribute float aSpot;
varying vec2 vUv;
varying float vSpot;
void main() {
  vUv = uv;
  vSpot = aSpot;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const DECAL_FRAG = `
uniform sampler2D uAtlas;
uniform vec4 uLit;
uniform vec4 uWant;
uniform float uTime;
uniform float uNight;
varying vec2 vUv;
varying float vSpot;
void main() {
  int i = int(vSpot + 0.5);
  float lit = i == 0 ? uLit.x : i == 1 ? uLit.y : i == 2 ? uLit.z : uLit.w;
  float want = i == 0 ? uWant.x : i == 1 ? uWant.y : i == 2 ? uWant.z : uWant.w;
  vec2 uv = vec2((vUv.x + vSpot) * 0.25, 0.5 + vUv.y * 0.5);
  float paint = texture2D(uAtlas, uv).a;
  vec2 q = (vUv - 0.5) * vec2(1.0, 1.15);
  float halo = smoothstep(0.62, 0.05, length(q));
  float pulse = 0.5 + 0.5 * sin(uTime * 3.2);
  vec3 cream = mix(vec3(0.92, 0.88, 0.76), vec3(0.40, 0.44, 0.50), uNight);
  vec3 gold = vec3(1.9, 1.25, 0.32);
  float on = max(lit, want * (0.25 + 0.4 * pulse));
  vec3 col = mix(cream, gold, on);
  float a = paint * mix(0.62, 0.96, on) + halo * (lit * 0.24 + want * pulse * 0.10);
  gl_FragColor = vec4(mix(gold * 0.75, col, clamp(paint * 1.2, 0.0, 1.0)), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class DogtownPoolSpots {
  public readonly group = new THREE.Group();
  private readonly texture: THREE.CanvasTexture;
  private readonly canvas = document.createElement('canvas');
  private readonly decal: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly badges: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly badgePos: THREE.Vector3[] = [];
  private readonly badgeLook = Array.from({ length: 4 }, () => new THREE.Vector2(0.5, 0));

  private mode: PoolRoundMode = 'free';
  private round = 0;
  private readonly lit = [false, false, false, false];
  private order: number[] = [0, 1, 2, 3];
  private step = 0;
  private timeLeft = 0;
  private lowest = 0;
  private glow = [0, 0, 0, 0];
  private celebrate = 0;
  private time = 0;

  constructor(private readonly opts: DogtownPoolSpotsOptions) {
    this.group.name = 'Dogtown_PoolSpots';
    paintAtlas(this.canvas, opts.names);
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;

    this.decal = new THREE.Mesh(
      this.buildDecals(),
      new THREE.ShaderMaterial({
        uniforms: {
          uAtlas: { value: this.texture },
          uLit: { value: new THREE.Vector4() },
          uWant: { value: new THREE.Vector4() },
          uTime: { value: 0 },
          uNight: { value: 0 },
        },
        vertexShader: DECAL_VERT,
        fragmentShader: DECAL_FRAG,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      })
    );
    this.decal.renderOrder = 2;
    this.group.add(this.decal);

    const quad: number[] = [];
    const badgeUv: number[] = [];
    const index: number[] = [];
    POOL_SPOT_IDS.forEach((id, i) => {
      const s = SPOTS[id];
      const pos = new THREE.Vector3(
        s.cx + Math.cos(s.angle) * (s.radius + 0.35),
        1.05,
        s.cz + Math.sin(s.angle) * (s.radius + 0.35)
      );
      this.badgePos.push(pos);
      const half = CELL_H / CELL_W / 2;
      for (const [qx, qy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        quad.push(qx * 0.5, qy * 0.5, i);
        badgeUv.push(0.25 * (i + 0.5 + qx * half), 0.25 + qy * 0.25);
      }
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const badgeGeo = new THREE.BufferGeometry();
    badgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3));
    badgeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(badgeUv, 2));
    badgeGeo.setIndex(index);
    this.badges = new THREE.Mesh(
      badgeGeo,
      new THREE.ShaderMaterial({
        uniforms: { uAtlas: { value: this.texture }, uAt: { value: this.badgePos }, uLook: { value: this.badgeLook } },
        vertexShader: `
          uniform vec3 uAt[4]; uniform vec2 uLook[4];
          varying vec2 vUv; varying float vA;
          void main() {
            int i = int(position.z + 0.5);
            vUv = uv;
            vA = uLook[i].y;
            vec4 mv = viewMatrix * vec4(uAt[i], 1.0);
            mv.xy += position.xy * uLook[i].x * step(0.02, vA);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: `
          uniform sampler2D uAtlas; varying vec2 vUv; varying float vA;
          void main() {
            vec4 c = texture2D(uAtlas, vUv);
            gl_FragColor = vec4(c.rgb, c.a * vA);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
      })
    );
    this.badges.frustumCulled = false;
    this.badges.renderOrder = 3;
    this.group.add(this.badges);
    opts.scene.add(this.group);
  }

  /** Signs that lie on the curved plaster, measured along the wall from the coping down. */
  private buildDecals(): THREE.BufferGeometry {
    const cols = 22;
    const rows = 14;
    const width = 1.9;
    const height = width * (CELL_H / CELL_W);
    const pos: number[] = [];
    const uv: number[] = [];
    const spot: number[] = [];
    const index: number[] = [];
    const ground = this.opts.sampleGroundY;
    POOL_SPOT_IDS.forEach((id, k) => {
      const s = SPOTS[id];
      const base = pos.length / 3;
      for (let i = 0; i <= cols; i++) {
        const u = i / cols;
        // Seen from inside the pool, +angle runs to the right
        const a = s.angle + ((u - 0.5) * width) / (s.radius - s.paintAt * 0.7);
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        let along = 0;
        let r = s.radius;
        let y = ground(s.cx + cos * r, s.cz + sin * r);
        for (let j = 0; j <= rows; j++) {
          const goal = s.paintAt - height / 2 + (j / rows) * height;
          while (along < goal) {
            const r2 = r - 0.01;
            const y2 = ground(s.cx + cos * r2, s.cz + sin * r2);
            along += Math.hypot(0.01, y2 - y);
            r = r2;
            y = y2;
          }
          pos.push(s.cx + cos * r, y + 0.012, s.cz + sin * r);
          uv.push(u, 1 - j / rows);
          spot.push(k);
          if (i < cols && j < rows) {
            const q = base + i * (rows + 1) + j;
            index.push(q, q + 1, q + rows + 1, q + 1, q + rows + 2, q + rows + 1);
          }
        }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aSpot', new THREE.Float32BufferAttribute(spot, 1));
    geo.setIndex(index);
    return geo;
  }

  public setNames(names: Record<PoolSpotId, string>): void {
    paintAtlas(this.canvas, names);
    this.texture.needsUpdate = true;
  }

  public setNight(night: boolean): void {
    this.decal.material.uniforms.uNight.value = night ? 1 : 0;
  }

  public getState(): { lit: readonly boolean[]; mode: PoolRoundMode; next: number; timeLeft: number; running: boolean } {
    return {
      lit: this.lit,
      mode: this.mode,
      next: this.mode === 'order' ? this.order[this.step] : -1,
      timeLeft: this.timeLeft,
      running: this.mode === 'timed' && this.step > 0,
    };
  }

  /** Which spot, if any, the wheels are over */
  private spotAt(x: number, y: number, z: number): number {
    for (let i = 0; i < 4; i++) {
      const s = SPOTS[POOL_SPOT_IDS[i]];
      const dx = x - s.cx;
      const dz = z - s.cz;
      const r = Math.hypot(dx, dz);
      if (r < s.radius * 0.55 || r > s.radius + 0.15) continue;
      const da = Math.atan2(dz, dx) - s.angle;
      const side = Math.abs(Math.atan2(Math.sin(da), Math.cos(da))) * r;
      // Down and up again: just dropping in over a spot is no carve
      if (side <= s.half && y >= s.minY && y < 0.6 && this.lowest < s.minY - 0.4) return i;
    }
    return -1;
  }

  public update(dt: number, skater: THREE.Vector3, camera: THREE.Camera, isScoring: boolean): void {
    this.time += dt;
    if (skater.y > -0.03 && this.opts.sampleGroundY(skater.x, skater.z) > -0.04) this.lowest = 0;
    else this.lowest = Math.min(this.lowest, skater.y);

    if (isScoring) {
      const i = this.spotAt(skater.x, skater.y, skater.z);
      if (i >= 0 && !this.lit[i] && (this.mode !== 'order' || this.order[this.step] === i)) this.light(i);
      if (this.mode === 'timed' && this.step > 0) {
        const before = Math.ceil(this.timeLeft);
        this.timeLeft -= dt;
        if (Math.ceil(this.timeLeft) !== before) this.opts.onChange();
        if (this.timeLeft <= 0) {
          this.clearRound();
          this.opts.onTimeUp();
          this.opts.onChange();
        }
      }
    }

    this.celebrate = Math.max(0, this.celebrate - dt);
    const u = this.decal.material.uniforms;
    u.uTime.value = this.time;
    const lit = u.uLit.value as THREE.Vector4;
    const want = u.uWant.value as THREE.Vector4;
    for (let i = 0; i < 4; i++) {
      const party = this.celebrate > 0 ? 0.5 + 0.5 * Math.sin(this.time * 14 - i * 1.6) : 0;
      this.glow[i] += ((this.lit[i] ? 1 : party) - this.glow[i]) * Math.min(1, dt * 10);
      lit.setComponent(i, this.glow[i]);
      const isNext = this.mode === 'order' ? this.order[this.step] === i : !this.lit[i];
      want.setComponent(i, isNext ? 1 : 0);
      const at = this.badgePos[i];
      const look = this.badgeLook[i];
      const near = Math.hypot(skater.x - at.x, skater.z - at.z);
      const target = (this.lit[i] ? 0 : this.mode === 'order' && !isNext ? 0.22 : 0.9) * THREE.MathUtils.smoothstep(near, 2.2, 4.5);
      look.y += (target - look.y) * Math.min(1, dt * 6);
      at.y = 1.05 + Math.sin(this.time * 2.4 + i) * 0.05;
      // Stays readable from the far end without growing into a balloon close by
      look.x = THREE.MathUtils.clamp(camera.position.distanceTo(at) * 0.052, 0.4, 1.15) * (isNext ? 1 : 0.85);
    }
  }

  private light(i: number): void {
    const pays = this.round < DOGTOWN_SPOTS.fullRounds;
    const scale = pays ? 1 : 0.1;
    if (this.mode === 'timed' && this.step === 0) this.timeLeft = DOGTOWN_SPOTS.timeLimitSec;
    this.lit[i] = true;
    this.opts.onSpot({ id: POOL_SPOT_IDS[i], points: DOGTOWN_SPOTS.points[this.step] * scale, step: this.step });
    this.step++;
    if (this.step >= 4) {
      const done = this.mode;
      this.round++;
      this.mode = this.round % 2 === 1 ? 'order' : 'timed';
      this.clearRound();
      this.celebrate = 2.6;
      this.opts.onKing(done, DOGTOWN_SPOTS.kingPoints[done] * scale, this.mode);
    }
    this.opts.onChange();
  }

  private clearRound(): void {
    this.lit.fill(false);
    this.step = 0;
    this.timeLeft = DOGTOWN_SPOTS.timeLimitSec;
    if (this.mode === 'order') {
      // Neighbouring walls first or not: every order is rideable, the shuffle keeps it fresh
      for (let i = 3; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
      }
    }
  }

  public resetSession(): void {
    this.mode = 'free';
    this.round = 0;
    this.lowest = 0;
    this.celebrate = 0;
    this.clearRound();
    this.opts.onChange();
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.decal.geometry.dispose();
    this.decal.material.dispose();
    this.badges.geometry.dispose();
    this.badges.material.dispose();
    this.texture.dispose();
  }
}
