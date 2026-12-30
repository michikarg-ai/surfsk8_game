import * as THREE from 'three';

/** Visual pieces of the backyard encounters: dust, the quake and searchlight overlay, dog flap, saucer, sprinkler. */

type GroundY = (x: number, z: number) => number;

// ---------------------------------------------------------------------------
// Dust and hearts
// ---------------------------------------------------------------------------

const DUST_COUNT = 160;

export class DogtownDust {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly start: THREE.BufferAttribute;
  private readonly velocity: THREE.BufferAttribute;
  private readonly look: THREE.BufferAttribute;
  private next = 0;
  private time = 0;
  private until = 0;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry();
    const dyn = (size: number): THREE.BufferAttribute =>
      new THREE.BufferAttribute(new Float32Array(DUST_COUNT * size), size).setUsage(THREE.DynamicDrawUsage);
    this.start = dyn(3);
    this.velocity = dyn(3);
    // birth time, life, size, kind (0 dust, 1 heart)
    this.look = dyn(4);
    geo.setAttribute('position', this.start);
    geo.setAttribute('aVel', this.velocity);
    geo.setAttribute('aLook', this.look);
    this.points = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uPx: { value: 500 }, uTint: { value: new THREE.Color(0xc9ab84) } },
        vertexShader: `
          attribute vec3 aVel; attribute vec4 aLook;
          uniform float uTime, uPx;
          varying float vAge; varying float vKind;
          void main() {
            float age = uTime - aLook.x;
            vAge = age / max(aLook.y, 0.01);
            vKind = aLook.w;
            vec3 p = position;
            float drag = (1.0 - exp(-2.6 * max(age, 0.0))) / 2.6;
            p += aVel * mix(drag, age, vKind);
            p.y += mix(0.10 * age, 0.0, vKind);
            p.x += vKind * sin(age * 4.0 + aLook.x * 9.0) * 0.07;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float grow = mix(0.5 + 1.6 * sqrt(clamp(vAge, 0.0, 1.0)), min(1.0, vAge * 7.0), vKind);
            gl_PointSize = vAge < 0.0 || vAge > 1.0 ? 0.0 : aLook.z * grow * uPx / max(-mv.z, 0.2);
          }`,
        fragmentShader: `
          uniform vec3 uTint;
          varying float vAge; varying float vKind;
          void main() {
            if (vAge < 0.0 || vAge > 1.0) discard;
            vec2 q = gl_PointCoord * 2.0 - 1.0;
            if (vKind > 0.5) {
              vec2 h = vec2(q.x, -q.y * 1.1 + 0.18);
              float a = h.x * h.x + h.y * h.y - 0.42;
              float d = a * a * a - h.x * h.x * h.y * h.y * h.y * 1.1;
              float fill = smoothstep(0.012, -0.004, d);
              if (fill < 0.02) discard;
              vec3 c = mix(vec3(0.95, 0.10, 0.20), vec3(1.0, 0.55, 0.62), smoothstep(0.35, 0.0, length(q - vec2(-0.28, -0.32))));
              gl_FragColor = vec4(c, fill * smoothstep(1.0, 0.7, vAge));
            } else {
              float r = dot(q, q);
              float puff = exp(-r * 3.2) - 0.04;
              float a = puff * (1.0 - vAge) * smoothstep(0.0, 0.06, vAge) * 0.42;
              if (a < 0.004) discard;
              gl_FragColor = vec4(uTint, a);
            }
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
      })
    );
    this.points.name = 'Dogtown_Dust';
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    this.look.array.fill(-100);
    scene.add(this.points);
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, kind: number): void {
    const i = this.next;
    this.next = (this.next + 1) % DUST_COUNT;
    this.start.setXYZ(i, x, y, z);
    this.velocity.setXYZ(i, vx, vy, vz);
    this.look.setXYZW(i, this.time, life, size, kind);
    this.until = Math.max(this.until, this.time + life);
    this.start.needsUpdate = this.velocity.needsUpdate = this.look.needsUpdate = true;
  }

  public puff(x: number, y: number, z: number, count: number, spread: number, size: number): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = spread * (0.4 + Math.random());
      this.spawn(
        x + (Math.random() - 0.5) * 0.2, y + Math.random() * 0.08, z + (Math.random() - 0.5) * 0.2,
        Math.cos(a) * v, 0.25 + Math.random() * 0.7 * spread, Math.sin(a) * v,
        0.7 + Math.random() * 0.8, size * (0.6 + Math.random() * 0.8), 0
      );
    }
  }

  public hearts(x: number, y: number, z: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.spawn(
        x + (Math.random() - 0.5) * 0.5, y + Math.random() * 0.15, z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 0.25, 0.45 + Math.random() * 0.35, (Math.random() - 0.5) * 0.25,
        1.3 + Math.random() * 0.9, 0.13 + Math.random() * 0.09, 1
      );
    }
  }

  public update(dt: number, camera: THREE.Camera, night: boolean): void {
    this.time += dt;
    this.points.visible = this.time < this.until + 0.1;
    if (!this.points.visible) return;
    const u = this.points.material.uniforms;
    u.uTime.value = this.time;
    u.uPx.value = (window.innerHeight * 0.5) / Math.tan(((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360) || 500;
    (u.uTint.value as THREE.Color).setHex(night ? 0x4a5468 : 0xc9ab84);
  }

  public dispose(): void {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Overlay on pool and deck: quake wave and searchlight
// ---------------------------------------------------------------------------

export class DogtownYardOverlay {
  public readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly x0: number;
  private readonly columns: number;
  private readonly perColumn: number;

  constructor(scene: THREE.Scene, ground: GroundY) {
    const x0 = -17;
    const x1 = 15;
    const z0 = -10.5;
    const z1 = 10.5;
    const step = 0.25;
    const nx = Math.round((x1 - x0) / step);
    const nz = Math.round((z1 - z0) / step);
    const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
    const index: number[] = [];
    let k = 0;
    // Column by column along x, so that only the strip around the wave or the light has to be drawn
    this.x0 = x0;
    this.columns = nx;
    this.perColumn = nz * 6;
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= nz; j++) {
        const x = x0 + i * step;
        const z = z0 + j * step;
        pos[k++] = x;
        pos[k++] = ground(x, z) + 0.015;
        pos[k++] = z;
        if (i < nx && j < nz) {
          const q = i * (nz + 1) + j;
          index.push(q, q + 1, q + nz + 1, q + nz + 1, q + 1, q + nz + 2);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(index);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uWaveX: { value: -50 },
          uWave: { value: 0 },
          uBeam: { value: new THREE.Vector4(0, 0, 2.5, 0) },
          uNight: { value: 0 },
        },
        vertexShader: `
          uniform float uWaveX, uWave;
          varying vec3 vP;
          void main() {
            vP = position;
            vec3 p = position;
            // The crest stands up a little: seen flat along the wall it reads as a swell
            float d = p.x - uWaveX;
            float inPool = smoothstep(0.02, -0.5, p.y);
            p.y += 0.10 * uWave * inPool * exp(-d * d * 3.0);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: `
          uniform float uTime, uWaveX, uWave, uNight;
          uniform vec4 uBeam;
          varying vec3 vP;
          float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float n2(vec2 p) {
            vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h2(i), h2(i + vec2(1,0)), f.x), mix(h2(i + vec2(0,1)), h2(i + vec2(1,1)), f.x), f.y);
          }
          void main() {
            vec3 col = vec3(0.0);
            float a = 0.0;
            if (uWave > 0.001) {
              float inPool = smoothstep(0.03, -0.12, vP.y);
              float wob = (n2(vP.xz * 0.8 + uTime * 0.7) - 0.5) * 0.9;
              float d = vP.x - uWaveX + wob;
              // Bright lip in front, foam of dust behind it, two weaker followers
              float lip = exp(-d * d * 14.0);
              float body = smoothstep(-2.6, -0.1, d) * smoothstep(0.25, -0.05, d);
              float follow = exp(-pow(d + 1.5, 2.0) * 22.0) * 0.5 + exp(-pow(d + 2.6, 2.0) * 26.0) * 0.28;
              float grain = n2(vP.xz * vec2(7.0, 5.0) - vec2(uTime * 3.0, 0.0)) * 0.6 + n2(vP.xz * 17.0) * 0.4;
              float dust = body * smoothstep(0.25, 0.72, grain) * 0.8;
              float side = mix(0.28, 1.0, inPool);
              vec3 glow = mix(vec3(1.0, 0.56, 0.16) * 0.62, vec3(1.0, 0.60, 0.22) * 0.8, uNight);
              vec3 sand = mix(vec3(0.72, 0.58, 0.42), vec3(0.17, 0.16, 0.17), uNight);
              float g = (lip * (0.75 + 0.5 * grain) + follow) * side * uWave;
              float s = dust * side * uWave;
              col += sand * s + glow * g * 1.5;
              a = max(a, s + g * 0.55);
            }
            if (uBeam.w > 0.001) {
              float r = length(vP.xz - uBeam.xy) / uBeam.z;
              float disc = smoothstep(1.0, 0.82, r);
              float rim = exp(-pow((r - 0.92) * 13.0, 2.0));
              float caust = 0.82 + 0.18 * sin(r * 26.0 - uTime * 5.0);
              col += (vec3(0.42, 0.95, 0.80) * disc * 0.34 * caust + vec3(0.7, 1.0, 0.9) * rim * 0.55) * uBeam.w;
            }
            if (a < 0.003 && dot(col, col) < 0.00002) discard;
            // Premultiplied: dust covers, light adds
            gl_FragColor = vec4(col, a);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    );
    this.mesh.name = 'Dogtown_YardOverlay';
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  public setWave(x: number, strength: number): void {
    const u = this.mesh.material.uniforms;
    u.uWaveX.value = x;
    u.uWave.value = strength;
    if (strength > 0) this.show(x - 3.8, x + 1.1);
  }

  private show(from: number, to: number): void {
    const a = THREE.MathUtils.clamp(Math.floor((from - this.x0) / 0.25), 0, this.columns);
    const b = THREE.MathUtils.clamp(Math.ceil((to - this.x0) / 0.25), 0, this.columns);
    this.mesh.geometry.setDrawRange(a * this.perColumn, Math.max(0, b - a) * this.perColumn);
  }

  public setBeam(x: number, z: number, radius: number, strength: number): void {
    (this.mesh.material.uniforms.uBeam.value as THREE.Vector4).set(x, z, radius, strength);
    if (strength > 0) this.show(x - radius - 0.1, x + radius + 0.1);
  }

  public update(dt: number, night: boolean): void {
    const u = this.mesh.material.uniforms;
    u.uTime.value += dt;
    u.uNight.value = night ? 1 : 0;
    this.mesh.visible = u.uWave.value > 0.001 || (u.uBeam.value as THREE.Vector4).w > 0.001;
  }

  public dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Loose boards in the east fence
// ---------------------------------------------------------------------------

/** Where the dog comes through, on the inner face of the fence */
export const DOG_FLAP = { x: 20.52, z: -9.32, width: 0.86, height: 1.02 } as const;

export class DogtownFenceFlap {
  public readonly group = new THREE.Group();
  private readonly boards: THREE.InstancedMesh;
  private readonly hole: THREE.Mesh;
  private readonly pose = new THREE.Object3D();
  private still = false;
  private readonly swing: number[] = [];
  private readonly rate: number[] = [];
  private readonly geometry: THREE.BufferGeometry;
  private readonly holeGeo: THREE.PlaneGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly holeMat: THREE.MeshBasicMaterial;
  private readonly texture: THREE.CanvasTexture;

  constructor(scene: THREE.Scene) {
    const { x, z, width, height } = DOG_FLAP;
    this.group.name = 'Dogtown_DogFlap';
    this.group.position.set(x, 0, z);
    // Darkness of the neighbour's yard behind the gap; only seen while the boards swing
    this.holeGeo = new THREE.PlaneGeometry(width - 0.06, height - 0.02);
    this.holeMat = new THREE.MeshBasicMaterial({ color: 0x0b0d0a });
    const hole = new THREE.Mesh(this.holeGeo, this.holeMat);
    hole.rotation.y = -Math.PI / 2;
    hole.position.set(-0.012, height / 2, 0);
    this.group.add(hole);
    this.hole = hole;

    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 512;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#d9b083';
    ctx.fillRect(0, 0, 64, 512);
    for (let i = 0; i < 130; i++) {
      const gx = Math.random() * 64;
      ctx.strokeStyle = `rgba(${Math.random() < 0.6 ? '120,82,48' : '240,206,160'},${0.06 + Math.random() * 0.2})`;
      ctx.lineWidth = 0.5 + Math.random() * 1.8;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.bezierCurveTo(gx + (Math.random() - 0.5) * 9, 170, gx + (Math.random() - 0.5) * 9, 340, gx, 512);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(58,34,20,0.55)';
    for (const [kx, ky] of [[20, 130], [46, 360]]) {
      ctx.beginPath();
      ctx.ellipse(kx, ky, 5, 9, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#3c3a38';
    for (const nx of [18, 46]) {
      ctx.beginPath();
      ctx.arc(nx, 14, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    this.texture = new THREE.CanvasTexture(cv);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.86 });
    const n = 6;
    const w = width / n;
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2 + 0.006, 0);
    shape.lineTo(w / 2 - 0.006, 0);
    shape.lineTo(w / 2 - 0.006, -height + 0.02);
    shape.lineTo(-w / 2 + 0.006, -height + 0.02);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.014, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.003, bevelSegments: 1 });
    const p = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, 1 + p.getY(i) / height);
    this.geometry = geo;
    this.boards = new THREE.InstancedMesh(geo, this.material, n);
    this.boards.receiveShadow = true;
    this.boards.frustumCulled = true;
    this.pose.rotation.set(0, -Math.PI / 2, 0, 'YXZ');
    for (let i = 0; i < n; i++) {
      this.swing.push(0);
      this.rate.push(0);
    }
    this.place();
    this.group.add(this.boards);
    scene.add(this.group);
  }

  private place(): void {
    const { width, height } = DOG_FLAP;
    const n = this.swing.length;
    for (let i = 0; i < n; i++) {
      this.pose.position.set(-0.03 - (i % 2) * 0.006, height - (i % 3) * 0.012, ((i + 0.5) * width) / n - width / 2);
      this.pose.rotation.x = Math.min(1.75, this.swing[i]);
      this.pose.updateMatrix();
      this.boards.setMatrixAt(i, this.pose.matrix);
    }
    this.boards.instanceMatrix.needsUpdate = true;
  }

  /** Something hits the boards from behind (+1) or from the yard (-1). */
  public knock(power: number): void {
    this.still = false;
    for (let i = 0; i < this.swing.length; i++) {
      const mid = 1 - Math.abs(i - 2.5) / 4;
      this.rate[i] += power * mid * (7.5 + Math.random() * 2);
    }
  }

  /** Keeps the boards lifted while a body is in the gap. */
  public hold(angle: number): void {
    this.still = false;
    for (let i = 0; i < this.swing.length; i++) this.swing[i] += (angle * (0.85 + (i % 3) * 0.1) - this.swing[i]) * 0.35;
  }

  public update(dt: number): void {
    if (this.still || dt <= 0) return;
    const h = Math.min(dt, 0.033);
    let moving = 0;
    for (let i = 0; i < this.swing.length; i++) {
      this.rate[i] += (-this.swing[i] * (46 + i * 3) - this.rate[i] * 2.6) * h;
      this.swing[i] += this.rate[i] * h;
      // The fence behind stops them
      if (this.swing[i] < 0) {
        this.swing[i] = 0;
        this.rate[i] *= -0.32;
      }
      moving += Math.abs(this.swing[i]) + Math.abs(this.rate[i]) * 0.1;
    }
    if (moving < 0.01) {
      this.swing.fill(0);
      this.rate.fill(0);
      this.still = true;
    }
    this.hole.visible = !this.still;
    this.place();
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.boards.dispose();
    this.geometry.dispose();
    this.holeGeo.dispose();
    this.material.dispose();
    this.holeMat.dispose();
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------
// Flying saucer
// ---------------------------------------------------------------------------

export class DogtownSaucer {
  public readonly group = new THREE.Group();
  private readonly owned: Array<{ dispose: () => void }> = [];
  private readonly hull = new THREE.Group();
  private readonly time = { value: 0 };
  private readonly beamPower = { value: 0 };
  private readonly beam: THREE.Mesh;
  private readonly lights: THREE.InstancedMesh;
  private readonly color = new THREE.Color();
  private readonly up = new THREE.Vector3(0, -1, 0);
  private readonly dir = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.group.name = 'Dogtown_Saucer';
    this.group.visible = false;
    const own = <T extends { dispose: () => void }>(o: T): T => {
      this.owned.push(o);
      return o;
    };
    // Pressed metal plates with seams, rivets and heat marks
    const cv = document.createElement('canvas');
    cv.width = 1024;
    cv.height = 512;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#9ba3aa';
    ctx.fillRect(0, 0, 1024, 512);
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = `rgba(${Math.random() < 0.5 ? '40,46,54' : '232,240,246'},${Math.random() * 0.06})`;
      ctx.fillRect(Math.random() * 1024, 0, 1 + Math.random() * 3, 512);
    }
    ctx.strokeStyle = 'rgba(18,22,28,0.75)';
    ctx.lineWidth = 2.4;
    for (const [y0, y1, n] of [[0, 120, 12], [120, 236, 24], [276, 392, 24], [392, 512, 16]]) {
      ctx.beginPath();
      ctx.moveTo(0, y1);
      ctx.lineTo(1024, y1);
      for (let i = 0; i < n; i++) {
        ctx.moveTo((i / n) * 1024, y0);
        ctx.lineTo((i / n) * 1024, y1);
      }
      ctx.stroke();
      ctx.fillStyle = 'rgba(20,24,30,0.6)';
      for (let i = 0; i < n * 6; i++) {
        ctx.beginPath();
        ctx.arc((i / (n * 6)) * 1024, y1 - 7, 1.7, 0, 7);
        ctx.fill();
      }
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = `rgba(20,26,34,${Math.random() * 0.22})`;
        ctx.fillRect((i / n) * 1024, y0, 1024 / n, y1 - y0);
      }
    }
    const map = own(new THREE.CanvasTexture(cv));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.anisotropy = 4;
    const metal = own(
      new THREE.MeshStandardMaterial({ map, metalness: 0.86, roughness: 0.34, envMapIntensity: 2.2, emissive: 0x5d7180, emissiveMap: map, emissiveIntensity: 0.6 })
    );
    const profile: Array<[number, number]> = [
      [0.01, -0.44], [0.55, -0.44], [0.62, -0.40], [0.95, -0.36], [1.05, -0.31], [1.7, -0.23], [2.45, -0.10], [2.66, -0.045],
      [2.72, 0.0], [2.66, 0.045], [2.45, 0.09], [1.75, 0.22], [1.2, 0.34], [1.02, 0.40], [0.98, 0.46], [0.90, 0.48],
    ];
    const lathe = own(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 96));
    this.hull.add(new THREE.Mesh(lathe, metal));

    const glass = own(
      new THREE.MeshStandardMaterial({ color: 0x9fe8d8, metalness: 0.1, roughness: 0.06, transparent: true, opacity: 0.42, emissive: 0x2f8f7a, emissiveIntensity: 0.9, envMapIntensity: 2 })
    );
    const dome = own(new THREE.SphereGeometry(0.92, 48, 20, 0, Math.PI * 2, 0, Math.PI / 2));
    const domeMesh = new THREE.Mesh(dome, glass);
    domeMesh.position.y = 0.46;
    domeMesh.scale.y = 0.72;
    this.hull.add(domeMesh);
    // Somebody is at home: a warm core with two shapes against it
    const core = own(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.25, 0.75) }));
    const coreGeo = own(new THREE.CylinderGeometry(0.16, 0.30, 0.34, 24));
    const coreMesh = new THREE.Mesh(coreGeo, core);
    coreMesh.position.y = 0.60;
    this.hull.add(coreMesh);
    const pilotMat = own(new THREE.MeshStandardMaterial({ color: 0x1c2b26, roughness: 0.7 }));
    const headGeo = own(new THREE.SphereGeometry(0.13, 20, 16));
    for (const s of [-1, 1]) {
      const head = new THREE.Mesh(headGeo, pilotMat);
      head.scale.set(0.85, 1.2, 0.85);
      head.position.set(0.46 * s, 0.76, 0.12);
      this.hull.add(head);
      const neck = new THREE.Mesh(headGeo, pilotMat);
      neck.scale.set(0.9, 0.9, 0.7);
      neck.position.set(0.46 * s, 0.55, 0.12);
      this.hull.add(neck);
    }

    const bulb = own(new THREE.SphereGeometry(0.075, 12, 8));
    const bulbMat = own(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.lights = new THREE.InstancedMesh(bulb, bulbMat, 28);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 28; i++) {
      const outer = i < 20;
      const a = outer ? (i / 20) * Math.PI * 2 : ((i - 20) / 8) * Math.PI * 2;
      const r = outer ? 2.28 : 1.02;
      m.makeTranslation(Math.cos(a) * r, outer ? -0.135 : -0.35, Math.sin(a) * r);
      this.lights.setMatrixAt(i, m);
      this.lights.setColorAt(i, this.color.setRGB(1, 1, 1));
    }
    this.hull.add(this.lights);

    const glowMat = own(
      new THREE.ShaderMaterial({
        uniforms: { uPower: this.beamPower, uTime: this.time },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `uniform float uPower, uTime; varying vec2 vUv;
          void main(){ float r = length(vUv - 0.5) * 2.0;
            float g = exp(-r * r * 5.0) * (0.6 + 1.5 * uPower) + exp(-pow((r - 0.55) * 9.0, 2.0)) * 0.35;
            gl_FragColor = vec4(vec3(0.55, 1.0, 0.86) * g, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      })
    );
    const glowGeo = own(new THREE.PlaneGeometry(3.4, 3.4));
    const glow = new THREE.Mesh(glowGeo, glowMat);
    glow.rotation.x = Math.PI / 2;
    glow.position.y = -0.47;
    this.hull.add(glow);
    this.group.add(this.hull);

    // Unit cone from the belly (y 0) to the ground (y -1), radius 1 at the bottom
    const cone = own(new THREE.CylinderGeometry(0.2, 1, 1, 64, 1, true));
    cone.translate(0, -0.5, 0);
    const beamMat = own(
      new THREE.ShaderMaterial({
        uniforms: { uPower: this.beamPower, uTime: this.time },
        vertexShader: `varying float vH; varying vec3 vN; varying vec3 vV; varying vec3 vO;
          void main(){ vH = -position.y; vO = position; vec4 mv = modelViewMatrix * vec4(position,1.0);
            vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `uniform float uPower, uTime; varying float vH; varying vec3 vN; varying vec3 vV; varying vec3 vO;
          void main(){
            float face = pow(abs(dot(normalize(vN), normalize(vV))), 1.7);
            float a = atan(vO.z, vO.x);
            float rays = 0.78 + 0.22 * sin(a * 9.0 + uTime * 0.8) * sin(a * 5.0 - uTime * 0.5);
            float rings = 0.86 + 0.14 * sin(vH * 34.0 - uTime * 7.0);
            float g = face * rays * rings * mix(0.30, 0.085, smoothstep(0.0, 1.0, vH)) * uPower;
            gl_FragColor = vec4(vec3(0.45, 1.0, 0.82) * g, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      })
    );
    this.beam = new THREE.Mesh(cone, beamMat);
    this.beam.renderOrder = 5;
    this.beam.frustumCulled = false;
    this.group.add(this.beam);
    scene.add(this.group);
  }

  /** Beam points from the saucer to a spot on the ground. */
  public update(dt: number, power: number, tx: number, ty: number, tz: number, radius: number, tilt: number): void {
    this.time.value += dt;
    this.beamPower.value = power;
    const t = this.time.value;
    this.hull.rotation.set(Math.sin(t * 1.1) * 0.05 + tilt * 0.5, t * 0.55, Math.cos(t * 0.9) * 0.05 + tilt);
    for (let i = 0; i < 28; i++) {
      if (i < 20) {
        const chase = Math.pow(0.5 + 0.5 * Math.cos((i / 20) * Math.PI * 4 - t * 5), 3);
        this.color.setRGB(0.25 + 2.4 * chase, 0.12 + 1.15 * chase, 0.05 + 0.35 * chase);
      } else {
        const b = 0.6 + 1.5 * power * (0.7 + 0.3 * Math.sin(t * 9 + i));
        this.color.setRGB(0.35 * b, 1.1 * b, 0.9 * b);
      }
      this.lights.setColorAt(i, this.color);
    }
    this.lights.instanceColor!.needsUpdate = true;
    this.beam.visible = power > 0.01;
    this.dir.set(tx - this.group.position.x, ty - this.group.position.y + 0.42, tz - this.group.position.z);
    const len = this.dir.length();
    this.beam.position.set(0, -0.42, 0);
    this.beam.quaternion.setFromUnitVectors(this.up, this.dir.multiplyScalar(1 / Math.max(len, 0.01)));
    this.beam.scale.set(radius, len + 0.5, radius);
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.lights.dispose();
    for (const o of this.owned) o.dispose();
  }
}

// ---------------------------------------------------------------------------
// Lawn sprinkler with rainbow
// ---------------------------------------------------------------------------

const JETS = 3;

export const DOG_SPRINKLER = { x: -17.1, z: 11.2, reach: 8.2, spin: 0.9 } as const;

export class DogtownSprinkler {
  public readonly group = new THREE.Group();
  private readonly owned: Array<{ dispose: () => void }> = [];
  private readonly time = { value: 0 };
  private readonly power = { value: 0 };
  private readonly head = new THREE.Group();
  private readonly bow: THREE.Mesh;

  constructor(scene: THREE.Scene, ground: GroundY) {
    const { x, z, reach, spin } = DOG_SPRINKLER;
    this.group.name = 'Dogtown_Sprinkler';
    this.group.position.set(x, ground(x, z), z);
    this.group.visible = false;
    const own = <T extends { dispose: () => void }>(o: T): T => {
      this.owned.push(o);
      return o;
    };
    const brass = own(new THREE.MeshStandardMaterial({ color: 0xc59a45, metalness: 0.9, roughness: 0.32 }));
    const base = own(new THREE.LatheGeometry([[0.001, 0], [0.13, 0], [0.13, 0.012], [0.05, 0.03], [0.022, 0.05], [0.02, 0.20], [0.032, 0.205], [0.032, 0.235], [0.014, 0.25], [0.001, 0.255]].map(([r, y]) => new THREE.Vector2(r, y)), 32));
    this.group.add(new THREE.Mesh(base, brass));
    const pipe = own(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.12, 0.012, 0), new THREE.Vector3(0.17, 0.055, 0.02), new THREE.Vector3(0.19, 0.10, 0.045)]), 14, 0.0085, 8));
    for (let i = 0; i < JETS; i++) {
      const arm = new THREE.Mesh(pipe, brass);
      arm.rotation.y = (i / JETS) * Math.PI * 2;
      this.head.add(arm);
    }
    this.head.position.y = 0.222;
    this.group.add(this.head);

    // Every drop is a short streak; the vertex shader throws it, nothing is moved by the CPU
    const n = 1500;
    const seed = new Float32Array(n * 2 * 4);
    for (let i = 0; i < n; i++) {
      const s = [(i % JETS) / JETS, Math.random(), Math.random(), Math.random()];
      for (let e = 0; e < 2; e++) seed.set([s[0] + (e ? 10 : 0), s[1], s[2], s[3]], (i * 2 + e) * 4);
    }
    const geo = own(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const mat = own(
      new THREE.ShaderMaterial({
        uniforms: { uTime: this.time, uPower: this.power },
        vertexShader: `
          attribute vec4 aSeed; uniform float uTime, uPower; varying float vA;
          void main() {
            float end = step(5.0, aSeed.x);
            float jet = aSeed.x - end * 10.0;
            float flight = 1.28;
            float age = fract(aSeed.y + uTime / flight) * flight;
            float born = uTime - age;
            float ang = jet * 6.28318 + born * ${spin.toFixed(2)} + (aSeed.z - 0.5) * 0.10;
            float v = ${reach.toFixed(1)} / flight * (0.72 + 0.30 * aSeed.w) * sqrt(uPower);
            float t = age + end * 0.022;
            vec3 p = vec3(cos(ang) * (0.19 + v * t), 0.32 + 5.9 * (0.86 + 0.18 * aSeed.w) * t - 4.9 * t * t, sin(ang) * (0.19 + v * t));
            p.xz += (aSeed.zw - 0.5) * t * 0.55;
            vA = smoothstep(0.0, 0.03, uPower) * smoothstep(-0.05, 0.1, p.y) * (0.55 - 0.25 * age / flight);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(vec3(0.92, 0.97, 1.0), vA);\n#include <colorspace_fragment>\n}',
        transparent: true, depthWrite: false,
      })
    );
    const drops = new THREE.LineSegments(geo, mat);
    drops.frustumCulled = false;
    drops.renderOrder = 4;
    this.group.add(drops);

    const arc = own(new THREE.RingGeometry(2.7, 3.5, 72, 1, 0.12, Math.PI - 0.24));
    const bowMat = own(
      new THREE.ShaderMaterial({
        uniforms: { uPower: this.power },
        vertexShader: 'varying vec3 vO; void main(){ vO = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `uniform float uPower; varying vec3 vO;
          void main(){
            float h = clamp((length(vO.xy) - 2.75) / 0.7, 0.0, 1.0);
            vec3 c = clamp(vec3(abs((1.0 - h) * 0.80 * 6.0 - 3.0) - 1.0, 2.0 - abs((1.0 - h) * 0.80 * 6.0 - 2.0), 2.0 - abs((1.0 - h) * 0.80 * 6.0 - 4.0)), 0.0, 1.0);
            float edge = smoothstep(0.0, 0.22, h) * smoothstep(1.0, 0.78, h);
            float ends = smoothstep(0.1, 1.5, vO.y);
            gl_FragColor = vec4(c * edge * ends * 0.15 * uPower, 1.0);
            #include <colorspace_fragment>
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      })
    );
    this.bow = new THREE.Mesh(arc, bowMat);
    this.bow.renderOrder = 3;
    this.group.add(this.bow);
    scene.add(this.group);
  }

  public update(dt: number, power: number, camera: THREE.Camera): void {
    this.time.value += dt;
    this.power.value = power;
    this.group.visible = power > 0.005;
    this.head.rotation.y = -this.time.value * DOG_SPRINKLER.spin;
    // A rainbow always stands opposite the viewer
    const dx = camera.position.x - this.group.position.x;
    const dz = camera.position.z - this.group.position.z;
    this.bow.rotation.y = Math.atan2(dx, dz);
    const d = Math.hypot(dx, dz) || 1;
    this.bow.position.set((-dx / d) * 1.5, -0.4, (-dz / d) * 1.5);
  }

  /** Is this point under one of the turning jets? */
  public isWet(x: number, y: number, z: number): boolean {
    if (this.power.value < 0.6) return false;
    const { reach, spin } = DOG_SPRINKLER;
    const dx = x - this.group.position.x;
    const dz = z - this.group.position.z;
    const r = Math.hypot(dx, dz);
    if (r < 0.9 || r > reach || y - this.group.position.y > 2.4) return false;
    const born = this.time.value - (r / reach) * 1.28;
    const a = Math.atan2(dz, dx) - born * spin;
    const step = (Math.PI * 2) / JETS;
    const off = Math.abs(a - Math.round(a / step) * step) * r;
    return off < 0.65;
  }

  public dispose(): void {
    this.group.removeFromParent();
    for (const o of this.owned) o.dispose();
  }
}
