import * as THREE from 'three';
import { ParkSurface } from '../physics/ParkSurface';
import { roadToWorld } from './FarolRoad';

export interface HotSpotDefinition {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
}

/** Farol spots are written in road coordinates (x = d, z = s) and bent into the world here. */
function farolToWorld(spots: HotSpotDefinition[]): HotSpotDefinition[] {
  return spots.map((spot) => {
    const { x, z } = roadToWorld(spot.z, spot.x);
    return { ...spot, x, z };
  });
}

const HOT_SPOTS_BY_PARK: Record<string, HotSpotDefinition[]> = {
  im_gefilde: [
    { id: 'palm_wall', name: '🌴 SUNSET PALM WALL', x: 13.5, z: 4.5, radius: 5.5 },
    { id: 'volcano', name: '🌋 CENTRAL VOLCANO', x: 3.5, z: 1.5, radius: 5.5 },
    { id: 'cradle', name: '🌊 NW OVER-VERT CRADLE', x: -11.0, z: 5.5, radius: 5.5 },
    { id: 'south_pocket', name: '🥨 DEEP SOUTH POCKET', x: 6.5, z: 16.5, radius: 5.5 },
  ],
  airport_skatepark: [
    { id: 'runway_spine', name: '✈️ RUNWAY SPINE', x: 0.0, z: 2.0, radius: 5.5 },
    { id: 'terminal_bowl', name: '🛫 TERMINAL BOWL', x: -6.5, z: -4.5, radius: 5.5 },
    { id: 'tower_ext', name: '🔥 TOWER EXTENSION', x: 6.5, z: -3.0, radius: 5.5 },
    { id: 'gate_hip', name: '⚡ GATE TRANSFER HIP', x: -2.0, z: 8.0, radius: 5.5 },
  ],
  pacifica_bowl: [
    { id: 'deep_end', name: '🌊 DEEP END (-3.1m)', x: -18.6, z: 4.4, radius: 5.5 },
    { id: 'east_wave', name: '🏄 EAST BIG WAVE', x: 28.0, z: 2.2, radius: 5.5 },
    { id: 'south_pool', name: '🔥 MID-SOUTH SNAKE BOWL', x: -4.6, z: 9.8, radius: 5.5 },
    { id: 'clover_cradle', name: '🌴 NW CLOVER CRADLE', x: -7.8, z: -6.8, radius: 5.5 },
    { id: 'pumptrack_flow', name: '⚡ PUMPTRACK FLOW', x: 0.0, z: -33.75, radius: 5.5 },
    { id: 'mini_ramp', name: '🔥 LONG MINI-RAMP', x: 0.0, z: -54.5, radius: 5.5 },
  ],
  dogtown_pool: [
    { id: 'dt_deep_end', name: '🌊 DOGTOWN DEEP END (-3.15m)', x: -5.2, z: 0.5, radius: 5.2 },
    { id: 'dt_shallow_end', name: '🏄 SHALLOW END WATERFALL', x: 5.8, z: 1.6, radius: 4.8 },
    { id: 'dt_porch_rollin', name: '🏠 PORCH ROLL-IN RAMP', x: 6.4, z: -13.5, radius: 4.5 },
    { id: 'dt_brick_bank', name: '🧱 BRICK PLANTER BANK', x: 1.0, z: 14.5, radius: 5.0 },
    { id: 'dt_diy_kicker', name: '⚡ DIY PLYWOOD KICKER', x: -12.4, z: -10.2, radius: 4.2 },
  ],
  nazare_farol: farolToWorld([
    { id: 'nz_upper_qp', name: '🪵 UPPER EAST QUARTERPIPE', x: 7.4, z: -91.0, radius: 5.2 },
    { id: 'nz_west_qp', name: '⚡ CLIFFSIDE WEST QUARTERPIPE', x: -7.4, z: -77.0, radius: 5.2 },
    { id: 'nz_mid_van', name: '🚐 MID-HILL SURF VAN KICKER', x: 7.0, z: -36.0, radius: 5.0 },
    { id: 'nz_lower_qp', name: '🪵 LOWER WEST QUARTERPIPE', x: -7.4, z: 0.0, radius: 5.2 },
    { id: 'nz_fort_plaza', name: '🏰 FORTE DE SÃO MIGUEL BOWL', x: 0.0, z: 39.5, radius: 6.2 },
  ]),
};

export class HotSpotZone {
  public readonly group = new THREE.Group();
  public activeSpot: HotSpotDefinition | null = null;
  public activeTimer = 0;
  public isSkaterInZone = false;

  private sessionElapsed = 0;
  private nextSpawnTime = 15.0; // First Hot-Spot after 15s, then every 30s
  private readonly spawnInterval = 30.0;
  private readonly activeDuration = 18.0;
  private lastPickedIdx = -1;
  private enabled = true;
  private parkId = 'im_gefilde';

  private outerRingMesh: THREE.Mesh;
  private innerRingMesh: THREE.Mesh;
  private cylinderMesh: THREE.Mesh;
  private labelSprite: THREE.Sprite;

  private outerRingMat: THREE.MeshBasicMaterial;
  private innerRingMat: THREE.MeshBasicMaterial;
  private cylinderMat: THREE.ShaderMaterial;
  private spriteMat: THREE.SpriteMaterial;
  /** One finished label per spot of the park: drawing and uploading one in mid-ride is a hitch on phones. */
  private labels: THREE.CanvasTexture[] = [];
  private labelsOf = '';

  public onHotSpotActivated?: (spot: HotSpotDefinition, durationSec: number) => void;
  public onHotSpotEnded?: () => void;

  constructor(
    private scene: THREE.Scene,
    private parkSurface: ParkSurface
  ) {
    this.group.name = 'HotSpotZoneGroup';
    this.group.visible = false;

    // 1. Terrain-projected Outer & Inner Glowing Rings (subtle warm-gold translucency)
    const outerGeo = new THREE.RingGeometry(4.85, 5.5, 48, 1);
    outerGeo.rotateX(-Math.PI / 2);
    this.outerRingMat = new THREE.MeshBasicMaterial({
      color: 0xd99b38,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.outerRingMesh = new THREE.Mesh(outerGeo, this.outerRingMat);
    this.group.add(this.outerRingMesh);

    const innerGeo = new THREE.RingGeometry(3.8, 4.15, 48, 1);
    innerGeo.rotateX(-Math.PI / 2);
    this.innerRingMat = new THREE.MeshBasicMaterial({
      color: 0xe8c76b,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.18,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.innerRingMesh = new THREE.Mesh(innerGeo, this.innerRingMat);
    this.group.add(this.innerRingMesh);

    // 2. Transparent Light Cylinder Beacon with smooth upward alpha fade (zero sharp top rim)
    const cylGeo = new THREE.CylinderGeometry(5.35, 5.35, 3.2, 40, 1, true);
    this.cylinderMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xd99b38) },
        uOpacity: { value: 0.22 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          // Fade smoothly from ground (vUv.y = 0) to 0.0 before reaching the top edge
          float h = clamp(vUv.y / 0.88, 0.0, 1.0);
          float fade = pow(1.0 - h, 2.0);
          gl_FragColor = vec4(uColor, uOpacity * fade);
        }
      `,
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.cylinderMesh = new THREE.Mesh(cylGeo, this.cylinderMat);
    this.group.add(this.cylinderMesh);

    // 3. Floating 3D Sprite ("🔥 2X HOT SPOT!")
    this.prepareLabels();
    this.spriteMat = new THREE.SpriteMaterial({
      map: this.labels[0],
      transparent: true,
      opacity: 0.65,
      depthTest: false,
      depthWrite: false,
    });
    this.labelSprite = new THREE.Sprite(this.spriteMat);
    this.labelSprite.scale.set(4.4, 1.37, 1);
    this.group.add(this.labelSprite);

    this.scene.add(this.group);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.deactivate();
    }
  }

  public setPark(parkId: string): void {
    this.parkId = parkId;
    this.prepareLabels();
    if (this.activeSpot) {
      this.confromGeometryToSurface(this.activeSpot);
    }
  }

  /** For the warm-up: these are not in the scene until their spot is active. */
  public get textures(): readonly THREE.Texture[] {
    return this.labels;
  }

  private get spots(): HotSpotDefinition[] {
    return HOT_SPOTS_BY_PARK[this.parkId] || HOT_SPOTS_BY_PARK.im_gefilde;
  }

  private prepareLabels(): void {
    if (this.labelsOf === this.parkId) return;
    this.labelsOf = this.parkId;
    for (const label of this.labels) label.dispose();
    this.labels = this.spots.map((spot) => createLabel('🔥 2X HOT SPOT!', spot.name));
    if (this.spriteMat) this.spriteMat.map = this.labels[0];
  }

  public reset(): void {
    this.sessionElapsed = 0;
    this.nextSpawnTime = 15.0;
    this.activeTimer = 0;
    this.activeSpot = null;
    this.isSkaterInZone = false;
    this.group.visible = false;
  }

  private deactivate(): void {
    if (this.activeSpot) {
      this.activeSpot = null;
      this.activeTimer = 0;
      this.isSkaterInZone = false;
      this.group.visible = false;
      this.onHotSpotEnded?.();
    }
  }

  public isSkaterInside(pos: THREE.Vector3): boolean {
    if (!this.enabled || !this.activeSpot || this.activeTimer <= 0) {
      return false;
    }
    const distXZ = Math.hypot(pos.x - this.activeSpot.x, pos.z - this.activeSpot.z);
    return distXZ <= this.activeSpot.radius;
  }

  public update(dt: number, timeSec: number, skaterPos: THREE.Vector3, parkId?: string): void {
    if (parkId && parkId !== this.parkId) {
      this.parkId = parkId;
    }

    if (!this.enabled) {
      this.isSkaterInZone = false;
      return;
    }

    this.sessionElapsed += dt;

    // Trigger next Hot-Spot every 30s (first at 15s)
    if (this.sessionElapsed >= this.nextSpawnTime) {
      this.nextSpawnTime += this.spawnInterval;
      this.spawnRandomHotSpot();
    }

    if (!this.activeSpot || this.activeTimer <= 0) {
      this.isSkaterInZone = false;
      return;
    }

    this.activeTimer = Math.max(0, this.activeTimer - dt);
    if (this.activeTimer <= 0) {
      this.deactivate();
      return;
    }

    this.isSkaterInZone = this.isSkaterInside(skaterPos);

    // Pulse animation (soft, translucent warm-gold glow)
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 6.5);
    const urgentBlink = this.activeTimer < 4.0 ? (Math.sin(timeSec * 18.0) > 0 ? 1.0 : 0.45) : 1.0;

    this.outerRingMat.color.setHex(this.isSkaterInZone ? 0x2dd4bf : 0xd99b38);
    this.innerRingMat.color.setHex(this.isSkaterInZone ? 0x99f6e4 : 0xe8c76b);
    this.cylinderMat.uniforms.uColor.value.setHex(this.isSkaterInZone ? 0x2dd4bf : 0xd99b38);

    this.outerRingMat.opacity = (0.3 + 0.1 * pulse) * urgentBlink;
    this.innerRingMat.opacity = (0.15 + 0.07 * (1 - pulse)) * urgentBlink;
    this.cylinderMat.uniforms.uOpacity.value =
      (this.isSkaterInZone ? 0.26 : 0.18 + 0.06 * pulse) * urgentBlink;
    this.spriteMat.opacity = 0.65 * urgentBlink;

    const baseH = this.parkSurface.evaluateHeight(this.activeSpot.x, this.activeSpot.z);
    this.labelSprite.position.set(
      this.activeSpot.x,
      baseH + 2.75 + Math.sin(timeSec * 3.2) * 0.18,
      this.activeSpot.z
    );
    const scaleBoost = this.isSkaterInZone ? 1.08 : 1.0 + 0.03 * pulse;
    this.labelSprite.scale.set(4.4 * scaleBoost, 1.37 * scaleBoost, 1);
  }

  private spawnRandomHotSpot(): void {
    this.prepareLabels();
    const { spots } = this;
    if (!spots || spots.length === 0) return;

    let idx = Math.floor(Math.random() * spots.length);
    if (spots.length > 1 && idx === this.lastPickedIdx) {
      idx = (idx + 1) % spots.length;
    }
    this.lastPickedIdx = idx;

    this.activeSpot = spots[idx];
    this.activeTimer = this.activeDuration;
    this.group.visible = true;

    this.confromGeometryToSurface(this.activeSpot);
    this.spriteMat.map = this.labels[idx];
    this.onHotSpotActivated?.(this.activeSpot, this.activeDuration);
  }

  private confromGeometryToSurface(spot: HotSpotDefinition): void {
    // Project ring vertices onto ParkSurface so the ring hugs bowl transitions & volcano domes
    const projectRing = (mesh: THREE.Mesh, rMin: number, rMax: number, yOffset: number) => {
      const geo = new THREE.RingGeometry(rMin, rMax, 48, 1);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i);
        const lz = pos.getZ(i);
        const wx = spot.x + lx;
        const wz = spot.z + lz;
        const wy = this.parkSurface.evaluateHeight(wx, wz) + yOffset;
        pos.setXYZ(i, wx, wy, wz);
      }
      replaceVertices(mesh, geo);
      mesh.position.set(0, 0, 0);
    };

    projectRing(this.outerRingMesh, spot.radius - 0.55, spot.radius, 0.07);
    projectRing(this.innerRingMesh, spot.radius - 1.45, spot.radius - 1.15, 0.08);

    // Also conform cylinder bottom/top to surface height
    const cylGeo = new THREE.CylinderGeometry(spot.radius - 0.15, spot.radius - 0.15, 2.8, 40, 1, true);
    const cPos = cylGeo.attributes.position;
    for (let i = 0; i < cPos.count; i++) {
      const lx = cPos.getX(i);
      const ly = cPos.getY(i); // -1.4 .. +1.4
      const lz = cPos.getZ(i);
      const wx = spot.x + lx;
      const wz = spot.z + lz;
      const groundY = this.parkSurface.evaluateHeight(wx, wz);
      const isTop = ly > 0;
      cPos.setXYZ(i, wx, groundY + (isTop ? 2.5 : 0.05), wz);
    }
    replaceVertices(this.cylinderMesh, cylGeo);
    this.cylinderMesh.position.set(0, 0, 0);
  }
}

/** Same topology, new positions: keeps the buffers that are already on the graphics chip. */
function replaceVertices(mesh: THREE.Mesh, from: THREE.BufferGeometry): void {
  const target = mesh.geometry.attributes.position as THREE.BufferAttribute;
  (target.array as Float32Array).set(from.attributes.position.array as Float32Array);
  target.needsUpdate = true;
  mesh.geometry.computeBoundingSphere();
}

function createLabel(headline: string, subline: string): THREE.CanvasTexture {
  const w = 512;
  const h = 160;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Skewed dark badge background with fiery orange-gold border
  ctx.save();
  ctx.transform(1, 0, -0.18, 1, 24, 0);

  const grad = ctx.createLinearGradient(0, 16, 0, h - 16);
  grad.addColorStop(0, 'rgba(24, 18, 14, 0.78)');
  grad.addColorStop(1, 'rgba(45, 22, 10, 0.78)');
  ctx.fillStyle = grad;
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.82)';
  ctx.lineWidth = 3.5;

  ctx.beginPath();
  ctx.roundRect(24, 18, w - 76, h - 36, 10);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'italic 900 44px "Barlow Condensed", Impact, sans-serif';
  ctx.fillStyle = '#fbbf24';
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(242, 116, 31, 0.85)';
  ctx.shadowBlur = 12;
  ctx.fillText(headline, (w - 28) / 2, 76);

  ctx.font = '800 26px "Barlow Condensed", Impact, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.shadowBlur = 4;
  ctx.fillText(subline, (w - 28) / 2, 116);

  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  return texture;
}
