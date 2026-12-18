import * as THREE from 'three';

export interface NazareBigWavesUpdateResult {
  justTriggeredLoopPad: boolean;
}

interface WaveSpec {
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  width: number;
  peakHeight: number;
  cycleSec: number;
  initialPhase: number;
  hasSurfer: boolean;
  surferBoardColor: number;
  surferStripeColor: number;
  surferSeed: number;
}

interface SurferActor {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wakePositions: Float32Array;
  wakeGeometry: THREE.BufferGeometry;
  wakeMesh: THREE.Mesh;
  trailHistory: THREE.Vector3[];
  trailCursor: number;
  seed: number;
}

interface WaveInstance {
  spec: WaveSpec;
  root: THREE.Group;
  waveMesh: THREE.Mesh;
  foamCrestMesh: THREE.Mesh;
  foamBaseMesh: THREE.Mesh;
  yaw: number;
  phase: number;
  currentHeight: number;
  currentScaleY: number;
  surfer: SurferActor | null;
}

/**
 * NazareBigWaves
 *
 * Exclusive to `nazare_farol` (100% hidden & zero-cost on all other parks).
 * Renders:
 *  1. 3 colossal, sculptural curling 22-33m Atlantic Monster Barrel Waves
 *     breaking in staggered loops right beside & behind Forte de São Miguel Arcanjo.
 *  2. Animated 3D Big-Wave Surfers (dark wetsuit + bright neon tow-in gun surfboard)
 *     carving diagonal S-turns down the giant teal wave faces with whitewater spray wakes.
 *  3. Rising animated sea-spray plume particles blowing off the curling wave lips.
 *  4. 1 high-vis orange/yellow Nazaré rescue/tow-in jet ski cruising the wave shoulder.
 *  5. Glowing cyan "BACK TO TOP" Loop Pad at the Fortress Turnaround Plaza
 *     so players can endlessly bomb down Estrada do Farol.
 */
export class NazareBigWaves {
  public static readonly OCEAN_Y = -18.0;
  public static readonly LOOP_PAD_X = -7.2;
  public static readonly LOOP_PAD_Z = 31.0;
  public static readonly LOOP_PAD_Y = 0.03;
  public static readonly LOOP_PAD_RADIUS = 1.6;
  public static readonly LOOP_PAD_TRIGGER_RADIUS = 1.2;

  private static readonly SPRAY_POOL_SIZE = 240;
  private static readonly WAKE_SEGMENTS = 18;
  private static readonly JETSKI_WAKE_SEGMENTS = 14;

  private static readonly WAVE_SPECS: readonly WaveSpec[] = [
    // 1. Hero Main Peak — towering right beside the red Farol da Nazaré lighthouse!
    {
      startX: -116,
      startZ: 136,
      endX: -56,
      endZ: 74,
      width: 78,
      peakHeight: 30.0,
      cycleSec: 18.0,
      initialPhase: 0.44,
      hasSurfer: true,
      surferBoardColor: 0xffe600, // High-vis neon rescue yellow gun
      surferStripeColor: 0xe62418,
      surferSeed: 0.0,
    },
    // 2. Outer Colossal Set Wave — looming dramatically behind Forte de São Miguel Arcanjo!
    {
      startX: -58,
      startZ: 192,
      endX: -10,
      endZ: 126,
      width: 94,
      peakHeight: 33.5,
      cycleSec: 22.0,
      initialPhase: 0.62,
      hasSurfer: true,
      surferBoardColor: 0xff5a00, // Fluorescent tow-in orange gun
      surferStripeColor: 0xffffff,
      surferSeed: 2.3,
    },
    // 3. Inner Praia do Norte Wedge — dramatic close-up break along the right side of Estrada do Farol!
    {
      startX: -108,
      startZ: 72,
      endX: -66,
      endZ: 34,
      width: 58,
      peakHeight: 23.0,
      cycleSec: 15.5,
      initialPhase: 0.25,
      hasSurfer: false,
      surferBoardColor: 0xffe600,
      surferStripeColor: 0xe62418,
      surferSeed: 4.1,
    },
  ];

  private readonly rootGroup = new THREE.Group();
  private readonly waves: WaveInstance[] = [];
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly trackedTextures: THREE.Texture[] = [];

  // Pre-allocated sea-spray plume particle pool (zero GC)
  private readonly sprayPositions = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE * 3);
  private readonly spraySizes = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayAlphas = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayVelX = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayVelY = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayVelZ = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayAge = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayLife = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayBaseSize = new Float32Array(NazareBigWaves.SPRAY_POOL_SIZE);
  private readonly sprayPosAttr: THREE.BufferAttribute;
  private readonly spraySizeAttr: THREE.BufferAttribute;
  private readonly sprayAlphaAttr: THREE.BufferAttribute;
  private readonly sprayPoints: THREE.Points;
  private sprayCursor = 0;
  private sprayEmitAccum = 0;

  // Rescue / Tow-in Jet Ski
  private readonly jetskiGroup = new THREE.Group();
  private readonly jetskiWakePositions = new Float32Array((NazareBigWaves.JETSKI_WAKE_SEGMENTS + 1) * 2 * 3);
  private readonly jetskiWakeGeo: THREE.BufferGeometry;
  private readonly jetskiHistory: THREE.Vector3[] = [];
  private jetskiAngle = 0.6;

  // Back-to-Top Loop Pad at Fort Plaza
  private readonly loopPadGroup = new THREE.Group();
  private readonly loopPadOuterRing: THREE.Mesh;
  private readonly loopPadRiseRings: THREE.Mesh[] = [];
  private readonly loopPadSignMesh: THREE.Mesh;
  private loopPadCooldown = 0;

  private enabled = false;
  private disposed = false;
  private elapsed = 0;

  // Reusable temporaries (zero per-frame GC)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpVecD = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();

  constructor(private scene: THREE.Scene) {
    this.rootGroup.name = 'NazareBigWavesRoot';
    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);

    // 1. Build 3 Colossal Curling Nazaré Monster Waves + Animated Big-Wave Surfers
    const waveTexture = this.buildOceanWaveTexture();
    const waveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: waveTexture,
        vertexColors: true,
        roughness: 0.2,
        metalness: 0.08,
        emissive: new THREE.Color(0x063848),
        emissiveIntensity: 0.24,
        side: THREE.DoubleSide,
      })
    );

    const foamMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf6fcff,
        roughness: 0.58,
        metalness: 0.0,
        emissive: new THREE.Color(0xd8f0fa),
        emissiveIntensity: 0.32,
        transparent: true,
        opacity: 0.94,
      })
    );

    const baseFoamMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeef9ff,
        roughness: 0.65,
        metalness: 0.0,
        emissive: new THREE.Color(0xbce8f7),
        emissiveIntensity: 0.26,
        transparent: true,
        opacity: 0.76,
        depthWrite: false,
      })
    );

    for (const spec of NazareBigWaves.WAVE_SPECS) {
      const waveInst = this.buildWaveInstance(spec, waveMat, foamMat, baseFoamMat);
      this.waves.push(waveInst);
      this.rootGroup.add(waveInst.root);
    }

    // 2. Build Rising Sea-Spray Plume Particle System
    const spraySetup = this.buildSprayParticles();
    this.sprayPosAttr = spraySetup.posAttr;
    this.spraySizeAttr = spraySetup.sizeAttr;
    this.sprayAlphaAttr = spraySetup.alphaAttr;
    this.sprayPoints = spraySetup.points;
    this.rootGroup.add(this.sprayPoints);

    // 3. Build Nazaré Rescue / Tow-In Jet Ski + Whitewater Wake
    this.jetskiWakeGeo = this.buildJetskiAndWake();
    this.rootGroup.add(this.jetskiGroup);

    // 4. Build Back-to-Top Loop Pad at the Fort Plaza
    const padSetup = this.buildLoopPad();
    this.loopPadOuterRing = padSetup.outerRing;
    this.loopPadSignMesh = padSetup.signMesh;
    this.rootGroup.add(this.loopPadGroup);

    // Initialize wave transforms immediately so first frame is already dramatic
    this.updateWavesAndSurfers(0);
    this.updateJetski(0);
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.rootGroup.visible = enabled;
    if (enabled) {
      this.loopPadCooldown = 0;
      this.updateWavesAndSurfers(0);
      this.updateJetski(0);
      // Pre-seed a few lip spray plumes so the first frame already looks alive
      for (let i = 0; i < 45; i++) {
        this.emitLipSprayParticle();
        this.updateSprayParticles(0.06);
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public update(
    dt: number,
    skaterPos: THREE.Vector3,
    isGameplayActive: boolean,
    currentParkId?: string
  ): NazareBigWavesUpdateResult {
    const result: NazareBigWavesUpdateResult = { justTriggeredLoopPad: false };
    if (this.disposed) return result;

    const parkMatches = currentParkId === undefined || currentParkId === 'nazare_farol';
    if (!this.enabled || !parkMatches) {
      if (this.rootGroup.visible) {
        this.rootGroup.visible = false;
      }
      return result;
    }

    this.rootGroup.visible = true;
    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsed += clampedDt;

    this.updateWavesAndSurfers(clampedDt);
    this.updateSprayParticles(clampedDt);
    this.updateJetski(clampedDt);
    this.updateLoopPadVisuals(clampedDt);

    if (this.loopPadCooldown > 0) {
      this.loopPadCooldown = Math.max(0, this.loopPadCooldown - clampedDt);
    }

    if (isGameplayActive && this.loopPadCooldown <= 0) {
      const dx = skaterPos.x - NazareBigWaves.LOOP_PAD_X;
      const dz = skaterPos.z - NazareBigWaves.LOOP_PAD_Z;
      const distSq = dx * dx + dz * dz;
      const dy = Math.abs(skaterPos.y - NazareBigWaves.LOOP_PAD_Y);
      if (
        distSq <= NazareBigWaves.LOOP_PAD_TRIGGER_RADIUS * NazareBigWaves.LOOP_PAD_TRIGGER_RADIUS &&
        dy <= 1.65
      ) {
        this.loopPadCooldown = 2.0;
        result.justTriggeredLoopPad = true;
      }
    }

    return result;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootGroup.visible = false;
    this.scene.remove(this.rootGroup);
    for (const g of this.trackedGeometries) g.dispose();
    for (const m of this.trackedMaterials) m.dispose();
    for (const t of this.trackedTextures) t.dispose();
    this.trackedGeometries.length = 0;
    this.trackedMaterials.length = 0;
    this.trackedTextures.length = 0;
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.trackedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.trackedMaterials.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.trackedTextures.push(tex);
    return tex;
  }

  /**
   * Procedural Atlantic Ocean Wave Face & Lacy Foam Texture (512x512).
   * UV.x = along wave crest width, UV.y = v cross-section (0=back, 0.38=sharp lip, 0.45..1.0=concave face).
   */
  private buildOceanWaveTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Base rich Atlantic gradient along V (y = 0..512)
      const grad = ctx.createLinearGradient(0, 0, 0, 512);
      grad.addColorStop(0.0, '#072a3e');
      grad.addColorStop(0.28, '#0c5266');
      grad.addColorStop(0.37, '#1daea8'); // Translucent backlit lip right before break
      grad.addColorStop(0.43, '#f2fbff'); // Crisp breaking whitewater lip edge
      grad.addColorStop(0.54, '#189ea0'); // Hollow emerald-turquoise upper wall
      grad.addColorStop(0.76, '#0a5e70'); // Deep steep concave wave face
      grad.addColorStop(1.0, '#052d42'); // Deep Atlantic trough
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 512);

      // Vertical water draw-up streaks on the steep concave face (v = 0.46..1.0)
      for (let i = 0; i < 160; i++) {
        const x = (i / 160) * 512 + Math.sin(i * 1.7) * 4;
        const w = 1.2 + (i % 4) * 0.9;
        const alpha = 0.06 + (i % 5) * 0.025;
        ctx.fillStyle = i % 2 === 0 ? `rgba(180, 248, 245, ${alpha})` : `rgba(4, 34, 52, ${alpha})`;
        ctx.fillRect(x, 220, w, 292);
      }

      // Organic choppy horizontal wind ripples on the wave wall
      for (let i = 0; i < 90; i++) {
        const y = 240 + Math.random() * 260;
        const x = Math.random() * 480;
        const len = 16 + Math.random() * 55;
        ctx.fillStyle = `rgba(140, 235, 238, ${0.04 + Math.random() * 0.08})`;
        ctx.fillRect(x, y, len, 1.8);
      }

      // Lacy, irregular frothy whitewater foam crest & cascading foam fingers around v = 0.37..0.52
      // Concentrated strongest on the breaking peak (u in 0.14..0.56) and tapering down the open shoulder!
      for (let i = 0; i < 260; i++) {
        const uNorm = Math.random();
        const peakWeight = Math.exp(-Math.pow((uNorm - 0.38) / 0.24, 2));
        if (Math.random() > 0.25 + 0.75 * peakWeight) continue;

        const cx = uNorm * 512;
        const cy = 188 + (Math.random() - 0.25) * (28 + 65 * peakWeight);
        const rx = 5 + Math.random() * (14 * peakWeight + 4);
        const ry = 3 + Math.random() * (9 * peakWeight + 3);
        ctx.fillStyle = `rgba(246, 252, 255, ${0.35 + 0.55 * peakWeight})`;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, (Math.random() - 0.5) * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cascading frothy foam tendrils dripping down the breaking peak face
      for (let i = 0; i < 75; i++) {
        const uNorm = 0.16 + Math.random() * 0.36;
        const x = uNorm * 512;
        const len = 30 + Math.random() * 95;
        const g2 = ctx.createLinearGradient(x, 210, x, 210 + len);
        g2.addColorStop(0, 'rgba(245, 252, 255, 0.78)');
        g2.addColorStop(1, 'rgba(245, 252, 255, 0.0)');
        ctx.fillStyle = g2;
        ctx.fillRect(x - 2, 210, 3 + Math.random() * 5, len);
      }
    }
    const tex = this.trackTex(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  /**
   * Evaluates a point on the sharp, sculptural asymmetric Nazaré curling wave surface:
   *   u in [0, 1] across width (-width/2 .. +width/2), peak skewed to u = 0.38 for dramatic A-frame peel
   *   v in [0, 1] along cross-section:
   *     0.00..0.36: steep back swell slope climbing to razor-sharp peak
   *     0.36..0.50: sharp, thin overhanging curling lip throwing forward (+Z)
   *     0.50..1.00: deep, concave emerald-teal hollow face sweeping into forward trough
   */
  private evaluateWavePoint(
    u: number,
    v: number,
    width: number,
    peakHeight: number,
    out: THREE.Vector3
  ): THREE.Vector3 {
    const x = (u - 0.5) * width;
    // Asymmetric Nazaré Canyon A-frame peak: steeper on left (u < 0.38), long peeling wall on right (u > 0.38)
    const peakU = 0.38;
    const dist = u < peakU ? (peakU - u) / peakU : (u - peakU) / (1.0 - peakU);
    const triPeak = Math.pow(Math.max(0, 1.0 - dist), 1.35);
    // Natural choppy ocean ridge jaggedness along the crest
    const chop =
      0.045 * Math.sin(u * Math.PI * 9.0 + 0.4) +
      0.025 * Math.cos(u * Math.PI * 17.0 - 0.8);
    const h = peakHeight * (0.08 + 0.92 * triPeak) * (1.0 + chop);

    // Sweeping angled peel-back so the wave looks like a real refracting Atlantic swell wedge
    const crestBowZ = -0.18 * width * dist * dist;

    // Breaking curl intensity peaks around the A-frame apex (u in 0.18..0.58)
    const barrelStrength = Math.exp(-Math.pow((u - 0.36) / 0.24, 2));

    let y = 0;
    let z = 0;

    if (v <= 0.36) {
      // Steep back swell climbing sharply to the knife-edge crest
      const t = v / 0.36;
      const steep = Math.pow(t, 1.35);
      y = -1.6 + (h + 1.6) * steep;
      z = -h * 1.15 * (1.0 - t);
    } else if (v <= 0.50) {
      // Sharp, thin overhanging barrel lip throwing forward (+Z) like a real pitching wave!
      const t = (v - 0.36) / 0.14;
      const throwLen = h * (0.14 + 0.22 * barrelStrength);
      const dropLen = h * (0.08 + 0.16 * barrelStrength);
      // Forward arc then sharp downward hook at lip tip
      z = Math.sin(t * Math.PI * 0.62) * throwLen;
      y = h - Math.pow(t, 1.85) * dropLen + Math.sin(t * Math.PI) * h * 0.04;
    } else {
      // Deep, steep concave hollow face sweeping down from under the pitching lip into the trough
      const t = (v - 0.50) / 0.50;
      const throwLen = h * (0.14 + 0.22 * barrelStrength);
      const dropLen = h * (0.08 + 0.16 * barrelStrength);
      const lipEndZ = Math.sin(Math.PI * 0.62) * throwLen;
      const lipEndY = h - dropLen;

      // Tuck deep inward beneath the lip to carve a dramatic hollow barrel shadow, then flare out into trough
      const hollowTuck = Math.sin(Math.pow(t, 0.72) * Math.PI) * h * (0.14 + 0.24 * barrelStrength);
      const easeY = Math.pow(1.0 - t, 1.45);
      y = -1.2 + (lipEndY + 1.2) * easeY;
      z = THREE.MathUtils.lerp(lipEndZ * 0.65, h * 0.92, Math.pow(t, 1.2)) - hollowTuck;
    }

    return out.set(x, y, z + crestBowZ);
  }

  private buildWaveInstance(
    spec: WaveSpec,
    waveMat: THREE.MeshStandardMaterial,
    foamMat: THREE.MeshStandardMaterial,
    baseFoamMat: THREE.MeshStandardMaterial
  ): WaveInstance {
    const root = new THREE.Group();
    const dx = spec.endX - spec.startX;
    const dz = spec.endZ - spec.startZ;
    const yaw = Math.atan2(dx, dz);
    root.rotation.y = yaw;

    // 1. Main Sculptural Curling Wave Geometry with UVs & Atlantic Vertex Colors
    const segsU = 44;
    const segsV = 28;
    const vertCount = (segsU + 1) * (segsV + 1);
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    const deepShade = new THREE.Color(0x52889c);
    const midShade = new THREE.Color(0x98d8d8);
    const brightLip = new THREE.Color(0xffffff);
    const barrelShadow = new THREE.Color(0x467b8c);
    const tmpCol = new THREE.Color();
    const pt = new THREE.Vector3();

    let ptr = 0;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      for (let iu = 0; iu <= segsU; iu++) {
        const u = iu / segsU;
        this.evaluateWavePoint(u, v, spec.width, spec.peakHeight, pt);
        positions[ptr * 3] = pt.x;
        positions[ptr * 3 + 1] = pt.y;
        positions[ptr * 3 + 2] = pt.z;
        uvs[ptr * 2] = u;
        uvs[ptr * 2 + 1] = 1.0 - v;

        const barrelW = Math.exp(-Math.pow((u - 0.36) / 0.25, 2));
        if (v < 0.34) {
          tmpCol.copy(deepShade).lerp(midShade, v / 0.34);
        } else if (v < 0.50) {
          // Sunlit glowing translucent lip & breaking whitewater peak
          tmpCol.copy(midShade).lerp(brightLip, 0.55 + 0.45 * barrelW);
        } else if (v < 0.72) {
          // Deep shaded hollow pocket under the pitching barrel, brighter emerald on open shoulder!
          const pocket = (v - 0.50) / 0.22;
          tmpCol.copy(barrelShadow).lerp(midShade, (1.0 - barrelW * 0.65) * 0.65 + pocket * 0.35);
        } else {
          tmpCol.copy(midShade).lerp(deepShade, (v - 0.72) / 0.28);
        }

        colors[ptr * 3] = tmpCol.r;
        colors[ptr * 3 + 1] = tmpCol.g;
        colors[ptr * 3 + 2] = tmpCol.b;
        ptr++;
      }
    }

    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = iv * (segsU + 1) + iu;
        const b = a + 1;
        const c = a + (segsU + 1);
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const waveGeo = this.trackGeo(new THREE.BufferGeometry());
    waveGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    waveGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    waveGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    waveGeo.setIndex(indices);
    waveGeo.computeVertexNormals();

    const waveMesh = new THREE.Mesh(waveGeo, waveMat);
    waveMesh.frustumCulled = false;
    root.add(waveMesh);

    // 2. Jagged Breaking Whitewater Foam Plume concentrated on the pitching A-frame peak (u = 0.16..0.56)
    const crestPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 18; i++) {
      const u = 0.15 + (i / 18) * 0.44;
      const p = this.evaluateWavePoint(u, 0.46, spec.width, spec.peakHeight, new THREE.Vector3());
      p.y += 0.25 + Math.sin(i * 1.9) * 0.45;
      p.z += 0.5;
      crestPts.push(p);
    }
    const crestCurve = new THREE.CatmullRomCurve3(crestPts);
    const crestGeo = this.trackGeo(new THREE.TubeGeometry(crestCurve, 26, 1.35, 7, false));
    const cPos = crestGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < cPos.count; i++) {
      const vx = cPos.getX(i);
      const vy = cPos.getY(i);
      const lump = 0.72 + 0.55 * Math.abs(Math.sin(vx * 0.35 + vy * 0.5));
      cPos.setY(i, vy + (lump - 0.9) * 1.1);
    }
    crestGeo.computeVertexNormals();
    const foamCrestMesh = new THREE.Mesh(crestGeo, foamMat);
    foamCrestMesh.frustumCulled = false;
    root.add(foamCrestMesh);

    // 3. Churning Whitewater Base Foam Apron at the foot of the breaking barrel
    const baseFoamGeo = this.trackGeo(new THREE.PlaneGeometry(spec.width * 0.92, spec.peakHeight * 0.65, 16, 4));
    baseFoamGeo.rotateX(-Math.PI / 2);
    const bfPos = baseFoamGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bfPos.count; i++) {
      const bx = bfPos.getX(i);
      const bz = bfPos.getZ(i);
      const uNorm = Math.abs(bx) / (spec.width * 0.46);
      const edgeCurve = Math.max(0, 1.0 - uNorm * uNorm);
      bfPos.setY(i, 0.35 + 0.65 * edgeCurve + 0.3 * Math.sin(bx * 0.25 + bz * 0.3));
    }
    baseFoamGeo.computeVertexNormals();
    const foamBaseMesh = new THREE.Mesh(baseFoamGeo, baseFoamMat);
    foamBaseMesh.position.set(0, 0.2, spec.peakHeight * 0.52);
    foamBaseMesh.frustumCulled = false;
    root.add(foamBaseMesh);

    // 4. Optional Animated 3D Big-Wave Surfer carving down the giant wave face
    let surfer: SurferActor | null = null;
    if (spec.hasSurfer) {
      surfer = this.buildBigWaveSurfer(spec.surferBoardColor, spec.surferStripeColor, spec.surferSeed);
      root.add(surfer.root);
      root.add(surfer.wakeMesh);
    }

    return {
      spec,
      root,
      waveMesh,
      foamCrestMesh,
      foamBaseMesh,
      yaw,
      phase: spec.initialPhase,
      currentHeight: spec.peakHeight,
      currentScaleY: 1.0,
      surfer,
    };
  }

  private buildBigWaveSurfer(boardColor: number, stripeColor: number, seed: number): SurferActor {
    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    // Heroic 2.75x visibility scale so surfer silhouette + neon tow-in gun pop unmistakably from Estrada do Farol!
    bodyGroup.scale.setScalar(2.75);
    root.add(bodyGroup);

    const boardMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: boardColor,
        roughness: 0.2,
        metalness: 0.08,
        emissive: new THREE.Color(boardColor),
        emissiveIntensity: 0.28,
      })
    );
    const stripeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: stripeColor,
        roughness: 0.25,
        emissive: new THREE.Color(stripeColor),
        emissiveIntensity: 0.2,
      })
    );
    const wetsuitMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x111827,
        roughness: 0.62,
        metalness: 0.05,
      })
    );
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9a074,
        roughness: 0.55,
      })
    );

    // Sleek Pointed Big-Wave Tow-In Gun Surfboard (along local +Z)
    const boardShape = new THREE.Shape();
    boardShape.moveTo(0, 1.35); // Pointed gun nose
    boardShape.quadraticCurveTo(0.32, 0.55, 0.28, -0.35);
    boardShape.quadraticCurveTo(0.22, -1.05, 0.0, -1.32); // Pin tail
    boardShape.quadraticCurveTo(-0.22, -1.05, -0.28, -0.35);
    boardShape.quadraticCurveTo(-0.32, 0.55, 0, 1.35);

    const boardGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(boardShape, {
        depth: 0.08,
        bevelEnabled: true,
        bevelThickness: 0.025,
        bevelSize: 0.025,
        bevelSegments: 2,
      })
    );
    boardGeo.rotateX(Math.PI / 2);
    const boardMesh = new THREE.Mesh(boardGeo, boardMat);
    boardMesh.position.y = 0.06;
    bodyGroup.add(boardMesh);

    // Racing stripe down the center of the gun surfboard
    const stripeGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.03, 2.15));
    const stripeMesh = new THREE.Mesh(stripeGeo, stripeMat);
    stripeMesh.position.set(0, 0.09, 0.02);
    bodyGroup.add(stripeMesh);

    // Crouched Big-Wave Surfer in dark neoprene wetsuit
    const legGeo = this.trackGeo(new THREE.CapsuleGeometry(0.11, 0.55, 4, 8));
    const frontLeg = new THREE.Mesh(legGeo, wetsuitMat);
    frontLeg.position.set(0.06, 0.44, 0.34);
    frontLeg.rotation.set(-0.32, 0, -0.12);
    bodyGroup.add(frontLeg);

    const backLeg = new THREE.Mesh(legGeo, wetsuitMat);
    backLeg.position.set(-0.08, 0.42, -0.32);
    backLeg.rotation.set(0.38, 0, 0.14);
    bodyGroup.add(backLeg);

    const torsoGeo = this.trackGeo(new THREE.CapsuleGeometry(0.19, 0.52, 5, 8));
    const torso = new THREE.Mesh(torsoGeo, wetsuitMat);
    torso.position.set(0.0, 0.96, 0.04);
    torso.rotation.set(0.28, 0.35, -0.14);
    bodyGroup.add(torso);

    // Bright rescue-vest chest accent for extra silhouette contrast
    const vestGeo = this.trackGeo(new THREE.BoxGeometry(0.38, 0.32, 0.34));
    const vest = new THREE.Mesh(vestGeo, stripeMat);
    vest.position.set(0.0, 1.02, 0.08);
    vest.rotation.set(0.24, 0.35, -0.12);
    bodyGroup.add(vest);

    const headGeo = this.trackGeo(new THREE.SphereGeometry(0.16, 10, 8));
    const head = new THREE.Mesh(headGeo, skinMat);
    head.position.set(0.04, 1.44, 0.16);
    bodyGroup.add(head);

    // Outstretched surfing arms for dynamic balance silhouette
    const armGeo = this.trackGeo(new THREE.CapsuleGeometry(0.08, 0.56, 4, 8));
    const leadArm = new THREE.Mesh(armGeo, wetsuitMat);
    leadArm.position.set(0.38, 1.14, 0.36);
    leadArm.rotation.set(0.55, 0.2, -1.15);
    bodyGroup.add(leadArm);

    const trailArm = new THREE.Mesh(armGeo, wetsuitMat);
    trailArm.position.set(-0.42, 1.06, -0.26);
    trailArm.rotation.set(-0.4, -0.2, 1.25);
    bodyGroup.add(trailArm);

    // Crisp Whitewater Spray Wake Ribbon trailing behind the surfer on the wave face
    const segs = NazareBigWaves.WAKE_SEGMENTS;
    const wakePositions = new Float32Array((segs + 1) * 2 * 3);
    const wakeColors = new Float32Array((segs + 1) * 2 * 3);
    const wakeIndices: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const fade = 1.0 - i / segs;
      const c = 0.85 + 0.15 * fade;
      for (let side = 0; side < 2; side++) {
        const idx = (i * 2 + side) * 3;
        wakeColors[idx] = c;
        wakeColors[idx + 1] = 0.96;
        wakeColors[idx + 2] = 1.0;
      }
      if (i < segs) {
        const a = i * 2;
        const b = a + 1;
        const cIdx = a + 2;
        const d = a + 3;
        wakeIndices.push(a, cIdx, b, b, cIdx, d);
      }
    }
    const wakeGeometry = this.trackGeo(new THREE.BufferGeometry());
    wakeGeometry.setAttribute('position', new THREE.BufferAttribute(wakePositions, 3));
    wakeGeometry.setAttribute('color', new THREE.BufferAttribute(wakeColors, 3));
    wakeGeometry.setIndex(wakeIndices);

    const wakeMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        color: 0xffffff,
        transparent: true,
        opacity: 0.86,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const wakeMesh = new THREE.Mesh(wakeGeometry, wakeMat);
    wakeMesh.frustumCulled = false;

    const trailHistory: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      trailHistory.push(new THREE.Vector3(0, -100, 0));
    }

    return {
      root,
      bodyGroup,
      wakePositions,
      wakeGeometry,
      wakeMesh,
      trailHistory,
      trailCursor: 0,
      seed,
    };
  }

  private buildSprayParticles(): {
    posAttr: THREE.BufferAttribute;
    sizeAttr: THREE.BufferAttribute;
    alphaAttr: THREE.BufferAttribute;
    points: THREE.Points;
  } {
    const geo = this.trackGeo(new THREE.BufferGeometry());
    const posAttr = new THREE.BufferAttribute(this.sprayPositions, 3);
    const sizeAttr = new THREE.BufferAttribute(this.spraySizes, 1);
    const alphaAttr = new THREE.BufferAttribute(this.sprayAlphas, 1);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aSize', sizeAttr);
    geo.setAttribute('aAlpha', alphaAttr);

    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uColor: { value: new THREE.Color(0xf4fbff) },
        },
        vertexShader: `
          attribute float aSize;
          attribute float aAlpha;
          varying float vAlpha;
          void main() {
            vAlpha = aAlpha;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(aSize * (360.0 / max(1.0, -mvPosition.z)), 2.0, 56.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          varying float vAlpha;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c);
            if (d > 0.5) discard;
            float soft = smoothstep(0.5, 0.08, d);
            gl_FragColor = vec4(uColor, vAlpha * soft);
          }
        `,
      })
    );

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    return { posAttr, sizeAttr, alphaAttr, points };
  }

  private buildJetskiAndWake(): THREE.BufferGeometry {
    const orangeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff5500,
        roughness: 0.25,
        metalness: 0.12,
        emissive: new THREE.Color(0xd93800),
        emissiveIntensity: 0.28,
      })
    );
    const yellowMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffdf00,
        roughness: 0.28,
        emissive: new THREE.Color(0xd4a800),
        emissiveIntensity: 0.22,
      })
    );
    const darkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x151d29,
        roughness: 0.65,
      })
    );

    const craft = new THREE.Group();
    craft.scale.setScalar(1.45);
    this.jetskiGroup.add(craft);

    // PWC Hull
    const hull = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.15, 0.55, 3.1)), orangeMat);
    hull.position.y = 0.28;
    craft.add(hull);

    // Pointed bow cowl
    const bow = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.62, 1.25, 4)), yellowMat);
    bow.rotation.x = Math.PI / 2;
    bow.rotation.y = Math.PI / 4;
    bow.position.set(0, 0.34, 2.05);
    craft.add(bow);

    // Seat & Handlebars
    const seat = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.55, 0.38, 1.3)), darkMat);
    seat.position.set(0, 0.66, -0.2);
    craft.add(seat);

    // Rescue Sled towed behind the jet ski
    const sled = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.05, 0.14, 1.85)), yellowMat);
    sled.position.set(0, 0.14, -2.55);
    craft.add(sled);

    // Rider in wetsuit + high-vis orange helmet
    const riderBody = new THREE.Mesh(this.trackGeo(new THREE.CapsuleGeometry(0.24, 0.55, 4, 8)), darkMat);
    riderBody.position.set(0, 1.15, -0.1);
    riderBody.rotation.x = 0.22;
    craft.add(riderBody);

    const helmet = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.21, 10, 8)), orangeMat);
    helmet.position.set(0, 1.65, 0.05);
    craft.add(helmet);

    // Jet ski whitewater V-wake ribbon
    const segs = NazareBigWaves.JETSKI_WAKE_SEGMENTS;
    const indices: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, c, b, b, c, d);
    }
    const wakeGeo = this.trackGeo(new THREE.BufferGeometry());
    wakeGeo.setAttribute('position', new THREE.BufferAttribute(this.jetskiWakePositions, 3));
    wakeGeo.setIndex(indices);
    const wakeMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf4fbff,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
    wakeMesh.frustumCulled = false;
    this.rootGroup.add(wakeMesh);

    for (let i = 0; i <= segs; i++) {
      this.jetskiHistory.push(new THREE.Vector3(-56, NazareBigWaves.OCEAN_Y + 0.4, 82));
    }
    return wakeGeo;
  }

  private buildLoopPad(): { outerRing: THREE.Mesh; signMesh: THREE.Mesh } {
    this.loopPadGroup.position.set(
      NazareBigWaves.LOOP_PAD_X,
      NazareBigWaves.LOOP_PAD_Y,
      NazareBigWaves.LOOP_PAD_Z
    );

    // Glowing cyan ground pad disc (radius 1.6m)
    const padDiscGeo = this.trackGeo(new THREE.CircleGeometry(NazareBigWaves.LOOP_PAD_RADIUS, 36));
    padDiscGeo.rotateX(-Math.PI / 2);
    const padDiscMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x06d6e8,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const padDisc = new THREE.Mesh(padDiscGeo, padDiscMat);
    this.loopPadGroup.add(padDisc);

    // Crisp inner trigger zone ring (1.2m)
    const innerRingGeo = this.trackGeo(
      new THREE.RingGeometry(
        NazareBigWaves.LOOP_PAD_TRIGGER_RADIUS - 0.08,
        NazareBigWaves.LOOP_PAD_TRIGGER_RADIUS,
        36
      )
    );
    innerRingGeo.rotateX(-Math.PI / 2);
    const innerRingMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xa5f3fc,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
    innerRing.position.y = 0.02;
    this.loopPadGroup.add(innerRing);

    // Pulsing outer neon cyan ring (1.6m)
    const outerRingGeo = this.trackGeo(
      new THREE.RingGeometry(NazareBigWaves.LOOP_PAD_RADIUS - 0.14, NazareBigWaves.LOOP_PAD_RADIUS, 40)
    );
    outerRingGeo.rotateX(-Math.PI / 2);
    const outerRingMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
    outerRing.position.y = 0.03;
    this.loopPadGroup.add(outerRing);

    // 3 Rising animated energy rings
    const riseGeo = this.trackGeo(new THREE.TorusGeometry(1.15, 0.035, 8, 32));
    riseGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const rMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: 0x67e8f9,
          transparent: true,
          opacity: 0.6,
          depthWrite: false,
        })
      );
      const rMesh = new THREE.Mesh(riseGeo, rMat);
      rMesh.position.y = 0.25 + i * 0.65;
      this.loopPadRiseRings.push(rMesh);
      this.loopPadGroup.add(rMesh);
    }

    // Floating Beacon Sign: "⬆️ BACK TO TOP" / "ESTRADA DO FAROL"
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // Rounded dark glass pill with bright cyan border
      ctx.fillStyle = 'rgba(7, 24, 38, 0.88)';
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.roundRect(14, 14, 484, 164, 30);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#67e8f9';
      ctx.font = '900 50px "Barlow Condensed", "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⬆ BACK TO TOP', 256, 76);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Condensed", Arial, sans-serif';
      ctx.fillText('ESTRADA DO FAROL SHUTTLE', 256, 134);
    }

    const signTex = this.trackTex(new THREE.CanvasTexture(canvas));
    signTex.colorSpace = THREE.SRGBColorSpace;
    const signGeo = this.trackGeo(new THREE.PlaneGeometry(3.2, 1.2));
    const signMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: signTex,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const signMesh = new THREE.Mesh(signGeo, signMat);
    signMesh.position.set(0, 2.55, 0);
    // Angled toward the Fort Plaza center & Estrada do Farol approach
    signMesh.rotation.y = Math.PI * 0.85;
    this.loopPadGroup.add(signMesh);

    return { outerRing, signMesh };
  }

  private updateWavesAndSurfers(dt: number): void {
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      w.phase = (w.phase + dt / w.spec.cycleSec) % 1.0;

      // Smooth swell envelope: rises cleanly from Atlantic, peaks dramatically in the middle, softens at shore
      const env = Math.sin(w.phase * Math.PI);
      const scaleY = 0.42 + 0.62 * Math.pow(env, 0.55);
      w.currentScaleY = scaleY;
      w.currentHeight = w.spec.peakHeight * scaleY;

      const wx = THREE.MathUtils.lerp(w.spec.startX, w.spec.endX, w.phase);
      const wz = THREE.MathUtils.lerp(w.spec.startZ, w.spec.endZ, w.phase);
      w.root.position.set(wx, NazareBigWaves.OCEAN_Y, wz);
      w.waveMesh.scale.set(1.0, scaleY, 0.85 + 0.2 * env);
      w.foamCrestMesh.scale.set(1.0, scaleY, 0.85 + 0.2 * env);
      // Subtle rolling churn on the lip foam
      w.foamCrestMesh.position.y = Math.sin(this.elapsed * 3.2 + i * 2.1) * 0.35;
      w.foamBaseMesh.scale.set(0.85 + 0.25 * env, 1.0, 0.7 + 0.5 * w.phase);

      // Update Big-Wave Surfer carving diagonal S-turns down the concave face!
      if (w.surfer) {
        this.updateSurferOnWave(w, w.surfer);
      }
    }
  }

  private updateSurferOnWave(w: WaveInstance, surfer: SurferActor): void {
    const t = this.elapsed * 0.55 + surfer.seed;
    // Carve diagonally across the sunlit upper-mid emerald-teal face right beside the breaking peak!
    const u = 0.48 + 0.14 * Math.sin(t * 0.82);
    const duDt = 0.14 * 0.82 * Math.cos(t * 0.82);
    // High-line S-turns on the exposed upper concave face (v in [0.54, 0.70]) well above the cliff horizon!
    const v = 0.60 + 0.065 * Math.sin(t * 1.64 + 0.6);
    const dvDt = 0.065 * 1.64 * Math.cos(t * 1.64 + 0.6);

    const scaleY = w.currentScaleY;
    const scaleZ = 0.85 + 0.2 * Math.sin(w.phase * Math.PI);

    const sampleScaled = (su: number, sv: number, out: THREE.Vector3) => {
      this.evaluateWavePoint(su, sv, w.spec.width, w.spec.peakHeight, out);
      out.y *= scaleY;
      out.z *= scaleZ;
      return out;
    };

    const p0 = sampleScaled(u, v, this.tmpVecA);
    const pu = sampleScaled(Math.min(0.98, u + 0.015), v, this.tmpVecB).sub(p0);
    const pv = sampleScaled(u, Math.min(0.99, v + 0.015), this.tmpVecC).sub(p0);

    // Outward normal facing toward the skater / shoreward
    this.tmpNormal.crossVectors(pv, pu).normalize();
    if (this.tmpNormal.z < 0) this.tmpNormal.negate();

    // Tangent along surfer's carving direction
    this.tmpForward
      .set(0, 0, 0)
      .addScaledVector(pu, duDt * 8.0)
      .addScaledVector(pv, dvDt * 5.0 + 0.35)
      .normalize();
    this.tmpRight.crossVectors(this.tmpNormal, this.tmpForward).normalize();
    this.tmpForward.crossVectors(this.tmpRight, this.tmpNormal).normalize();

    // Place surfer slightly proud of the wave face so board never z-fights
    surfer.root.position.copy(p0).addScaledVector(this.tmpNormal, 0.42);
    this.tmpMat4.makeBasis(this.tmpRight, this.tmpNormal, this.tmpForward);
    surfer.root.quaternion.setFromRotationMatrix(this.tmpMat4);
    // Dynamic rail carve lean into the turn
    surfer.bodyGroup.rotation.z = THREE.MathUtils.clamp(-duDt * 2.2, -0.45, 0.45);

    // Update whitewater spray wake ribbon along the surfer's S-turn history
    const segs = NazareBigWaves.WAKE_SEGMENTS;
    for (let k = segs; k >= 1; k--) {
      // Shift history points slightly down & back along the wave face for natural spray drift
      surfer.trailHistory[k].copy(surfer.trailHistory[k - 1]);
      surfer.trailHistory[k].y -= 0.06;
    }
    surfer.trailHistory[0].copy(surfer.root.position).addScaledVector(this.tmpForward, -1.6);

    // If first frame (uninitialized), seed the ribbon along the carving curve so screenshot 1 has a crisp spray wake!
    if (surfer.trailHistory[segs].y < -50) {
      for (let k = 0; k <= segs; k++) {
        const backT = t - k * 0.105;
        const bu = 0.48 + 0.14 * Math.sin(backT * 0.82);
        const bv = 0.60 + 0.065 * Math.sin(backT * 1.64 + 0.6);
        sampleScaled(bu, bv, surfer.trailHistory[k]);
        surfer.trailHistory[k].z += 0.85;
      }
    }

    const wp = surfer.wakePositions;
    for (let k = 0; k <= segs; k++) {
      const hp = surfer.trailHistory[k];
      const frac = k / segs;
      const halfW = 0.75 + frac * 1.95; // Bold bright whitewater spray arc slicing across the dark emerald wall!
      const idxL = k * 2 * 3;
      const idxR = (k * 2 + 1) * 3;
      wp[idxL] = hp.x - halfW * 0.5;
      wp[idxL + 1] = hp.y + halfW * 0.7;
      wp[idxL + 2] = hp.z + 0.35;

      wp[idxR] = hp.x + halfW * 0.5;
      wp[idxR + 1] = hp.y - halfW * 0.45;
      wp[idxR + 2] = hp.z + 0.35;
    }
    (surfer.wakeGeometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private emitLipSprayParticle(): void {
    const wave = this.waves[Math.floor(Math.random() * this.waves.length)];
    const u = 0.16 + Math.random() * 0.68;
    const localPt = this.evaluateWavePoint(u, 0.50, wave.spec.width, wave.spec.peakHeight, this.tmpVecD);
    localPt.y *= wave.currentScaleY;
    localPt.z *= 0.85 + 0.2 * Math.sin(wave.phase * Math.PI);

    // Transform local wave lip point to world space
    const cosY = Math.cos(wave.yaw);
    const sinY = Math.sin(wave.yaw);
    const wx = wave.root.position.x + localPt.x * cosY + localPt.z * sinY;
    const wy = wave.root.position.y + localPt.y + 0.8;
    const wz = wave.root.position.z - localPt.x * sinY + localPt.z * cosY;

    const idx = this.sprayCursor;
    this.sprayCursor = (this.sprayCursor + 1) % NazareBigWaves.SPRAY_POOL_SIZE;
    const i3 = idx * 3;
    this.sprayPositions[i3] = wx + (Math.random() - 0.5) * 2.5;
    this.sprayPositions[i3 + 1] = wy;
    this.sprayPositions[i3 + 2] = wz + (Math.random() - 0.5) * 2.5;

    // Offshore Nazaré wind blows spray plumes up & slightly seaward off the crest!
    this.sprayVelX[idx] = -sinY * (5.5 + Math.random() * 5.0) + (Math.random() - 0.5) * 2.5;
    this.sprayVelY[idx] = 4.2 + Math.random() * 5.2;
    this.sprayVelZ[idx] = -cosY * (5.5 + Math.random() * 5.0) + (Math.random() - 0.5) * 2.5;

    this.sprayAge[idx] = 0;
    this.sprayLife[idx] = 1.4 + Math.random() * 1.4;
    this.sprayBaseSize[idx] = 4.5 + Math.random() * 6.5;
    this.spraySizes[idx] = this.sprayBaseSize[idx];
    this.sprayAlphas[idx] = 0.0;
  }

  private updateSprayParticles(dt: number): void {
    this.sprayEmitAccum += dt * 75.0;
    while (this.sprayEmitAccum >= 1.0) {
      this.sprayEmitAccum -= 1.0;
      this.emitLipSprayParticle();
    }

    for (let i = 0; i < NazareBigWaves.SPRAY_POOL_SIZE; i++) {
      const life = this.sprayLife[i];
      if (life <= 0) continue;

      const age = this.sprayAge[i] + dt;
      if (age >= life) {
        this.sprayLife[i] = 0;
        this.sprayAlphas[i] = 0;
        continue;
      }

      this.sprayAge[i] = age;
      const frac = age / life;
      const i3 = i * 3;

      this.sprayVelY[i] -= 3.2 * dt; // Misty floaty gravity
      this.sprayPositions[i3] += this.sprayVelX[i] * dt;
      this.sprayPositions[i3 + 1] += this.sprayVelY[i] * dt;
      this.sprayPositions[i3 + 2] += this.sprayVelZ[i] * dt;

      const fadeIn = Math.min(1.0, frac / 0.14);
      const fadeOut = 1.0 - Math.max(0, (frac - 0.35) / 0.65);
      this.sprayAlphas[i] = 0.68 * fadeIn * fadeOut;
      this.spraySizes[i] = this.sprayBaseSize[i] * (1.0 + frac * 1.15);
    }

    this.sprayPosAttr.needsUpdate = true;
    this.spraySizeAttr.needsUpdate = true;
    this.sprayAlphaAttr.needsUpdate = true;
  }

  private updateJetski(dt: number): void {
    this.jetskiAngle += dt * 0.28;
    const cx = -50.0;
    const cz = 86.0;
    const rx = 14.5;
    const rz = 17.5;

    const x = cx + Math.cos(this.jetskiAngle) * rx;
    const z = cz + Math.sin(this.jetskiAngle) * rz;
    const vx = -Math.sin(this.jetskiAngle) * rx;
    const vz = Math.cos(this.jetskiAngle) * rz;
    const yaw = Math.atan2(vx, vz);
    const swellBob = Math.sin(this.elapsed * 2.4) * 0.42;

    this.jetskiGroup.position.set(x, NazareBigWaves.OCEAN_Y + 0.55 + swellBob, z);
    this.jetskiGroup.rotation.set(
      Math.cos(this.elapsed * 2.4) * 0.08,
      yaw,
      -0.16
    );

    const segs = NazareBigWaves.JETSKI_WAKE_SEGMENTS;
    for (let k = segs; k >= 1; k--) {
      this.jetskiHistory[k].copy(this.jetskiHistory[k - 1]);
    }
    this.jetskiHistory[0].set(x - Math.sin(yaw) * 3.8, NazareBigWaves.OCEAN_Y + 0.35, z - Math.cos(yaw) * 3.8);

    const wp = this.jetskiWakePositions;
    const perpX = Math.cos(yaw);
    const perpZ = -Math.sin(yaw);
    for (let k = 0; k <= segs; k++) {
      const hp = this.jetskiHistory[k];
      const halfW = 0.6 + (k / segs) * 2.4;
      const idxL = k * 2 * 3;
      const idxR = (k * 2 + 1) * 3;
      wp[idxL] = hp.x - perpX * halfW;
      wp[idxL + 1] = hp.y;
      wp[idxL + 2] = hp.z - perpZ * halfW;

      wp[idxR] = hp.x + perpX * halfW;
      wp[idxR + 1] = hp.y;
      wp[idxR + 2] = hp.z + perpZ * halfW;
    }
    (this.jetskiWakeGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateLoopPadVisuals(dt: number): void {
    const pulse = 1.0 + 0.06 * Math.sin(this.elapsed * 3.6);
    this.loopPadOuterRing.scale.setScalar(pulse);
    this.loopPadSignMesh.position.y = 2.55 + Math.sin(this.elapsed * 2.5) * 0.14;

    for (let i = 0; i < this.loopPadRiseRings.length; i++) {
      const ring = this.loopPadRiseRings[i];
      ring.position.y += dt * 0.85;
      if (ring.position.y > 2.2) {
        ring.position.y -= 2.1;
      }
      const norm = ring.position.y / 2.2;
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.sin(norm * Math.PI) * 0.65;
      ring.scale.setScalar(0.85 + norm * 0.35);
    }
  }
}
