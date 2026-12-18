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
  renderOrder: number;
  foamPuffCount: number;
}

interface SurferActor {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wakePositions: Float32Array;
  wakeUvs: Float32Array;
  wakeGeometry: THREE.BufferGeometry;
  wakeMesh: THREE.Mesh;
  trailHistory: THREE.Vector3[];
  trailNormals: THREE.Vector3[];
  seed: number;
}

interface FoamPuffSlot {
  waveIndex: number;
  uBase: number;
  vBase: number;
  isMist: boolean;
  baseSize: number;
  baseOpacity: number;
  seed: number;
  speed: number;
  phaseOffset: number;
  liftHeight: number;
  driftBack: number;
  jitterZ: number;
}

interface WaveInstance {
  spec: WaveSpec;
  root: THREE.Group;
  waveMesh: THREE.Mesh;
  foamBaseMesh: THREE.Mesh;
  yaw: number;
  phase: number;
  currentHeight: number;
  currentScaleY: number;
  currentScaleZ: number;
  surfer: SurferActor | null;
}

/**
 * NazareBigWaves
 *
 * Exclusive to `nazare_farol` (100% hidden & zero-cost on all other parks).
 * Renders:
 *  1. 3 colossal, wide (96–136m) seamless stormy-Atlantic monster wave walls
 *     with custom GLSL stormy slate-teal / sea-green shading, animated FBM lacy foam streaks,
 *     and softly feathered edges melting seamlessly into the Atlantic Ocean.
 *  2. 180 instanced volumetric billowing whitewater explosion & wind-blown mist cloud puffs
 *     plus churning FBM-feathered whitewater base foam aprons.
 *  3. 2 scale-accurate animated Big-Wave Surfers carving long diagonal lines down the giant
 *     wave faces with crisp, glowing whitewater spray wakes.
 *  4. Rising animated fine sea-spray plume particles blowing off the breaking lips.
 *  5. 1 Nazaré rescue/tow-in jet ski cruising the wave shoulder.
 *  6. Glowing cyan "BACK TO TOP" Loop Pad at the Fortress Turnaround Plaza
 *     so players can endlessly bomb down Estrada do Farol.
 */
export class NazareBigWaves {
  public static readonly OCEAN_Y = -18.0;
  public static readonly LOOP_PAD_X = -7.2;
  public static readonly LOOP_PAD_Z = 31.0;
  public static readonly LOOP_PAD_Y = 0.03;
  public static readonly LOOP_PAD_RADIUS = 1.6;
  public static readonly LOOP_PAD_TRIGGER_RADIUS = 1.2;

  private static readonly SPRAY_POOL_SIZE = 140;
  private static readonly WAKE_SEGMENTS = 30;
  private static readonly JETSKI_WAKE_SEGMENTS = 14;

  private static readonly WAVE_SPECS: readonly WaveSpec[] = [
    // 1. Hero Main Peak — wide 118m Atlantic wall towering right beside Forte de São Miguel Arcanjo!
    {
      startX: -120,
      startZ: 128,
      endX: -68,
      endZ: 74,
      width: 118,
      peakHeight: 28.5,
      cycleSec: 19.0,
      initialPhase: 0.46,
      hasSurfer: true,
      surferBoardColor: 0xffe600, // High-vis rescue yellow gun
      surferStripeColor: 0xe62418,
      surferSeed: 0.35,
      renderOrder: 3,
      foamPuffCount: 92,
    },
    // 2. Outer Colossal Set Wave — massive 138m rolling wall looming behind the Fort!
    {
      startX: -58,
      startZ: 196,
      endX: -12,
      endZ: 134,
      width: 138,
      peakHeight: 33.5,
      cycleSec: 23.0,
      initialPhase: 0.60,
      hasSurfer: true,
      surferBoardColor: 0xff5a00, // Fluorescent tow-in orange gun
      surferStripeColor: 0xffffff,
      surferSeed: 2.35,
      renderOrder: 2,
      foamPuffCount: 92,
    },
    // 3. Inner Praia do Norte Wedge — broad 98m outer-right break along Praia do Norte!
    {
      startX: -138,
      startZ: 68,
      endX: -96,
      endZ: 28,
      width: 98,
      peakHeight: 21.5,
      cycleSec: 16.5,
      initialPhase: 0.30,
      hasSurfer: false,
      surferBoardColor: 0xffe600,
      surferStripeColor: 0xe62418,
      surferSeed: 4.1,
      renderOrder: 4,
      foamPuffCount: 56,
    },
  ];

  private readonly rootGroup = new THREE.Group();
  private readonly waves: WaveInstance[] = [];
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly trackedTextures: THREE.Texture[] = [];

  // Shared shader time uniforms
  private readonly uTimeUniform = { value: 0 };

  // Instanced Volumetric Billowing Whitewater Explosion & Mist Plumes (180 puffs)
  private readonly foamPuffSlots: FoamPuffSlot[] = [];
  private readonly foamCloudMesh: THREE.InstancedMesh;
  private readonly foamOffsetAttr: THREE.InstancedBufferAttribute;
  private readonly foamParamsAttr: THREE.InstancedBufferAttribute;
  private readonly foamOffsets: Float32Array;
  private readonly foamParams: Float32Array;

  // Pre-allocated fine sea-spray plume particle pool (zero GC)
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

    // 1. Build 3 Wide, Seamless Stormy-Atlantic Monster Wave Walls + Animated Big-Wave Surfers
    const waveMat = this.buildWaveShaderMaterial();
    const baseFoamMat = this.buildBaseFoamShaderMaterial();

    for (const spec of NazareBigWaves.WAVE_SPECS) {
      const waveInst = this.buildWaveInstance(spec, waveMat, baseFoamMat);
      this.waves.push(waveInst);
      this.rootGroup.add(waveInst.root);
    }

    // 2. Build 180 Volumetric Billowing Whitewater Explosion & Mist Plume Billboards
    const foamSetup = this.buildVolumetricFoamClouds();
    this.foamCloudMesh = foamSetup.mesh;
    this.foamOffsetAttr = foamSetup.offsetAttr;
    this.foamParamsAttr = foamSetup.paramsAttr;
    this.foamOffsets = foamSetup.offsets;
    this.foamParams = foamSetup.params;
    this.rootGroup.add(this.foamCloudMesh);

    // 3. Build Rising Fine Sea-Spray Plume Particle System
    const spraySetup = this.buildSprayParticles();
    this.sprayPosAttr = spraySetup.posAttr;
    this.spraySizeAttr = spraySetup.sizeAttr;
    this.sprayAlphaAttr = spraySetup.alphaAttr;
    this.sprayPoints = spraySetup.points;
    this.rootGroup.add(this.sprayPoints);

    // 4. Build Nazaré Rescue / Tow-In Jet Ski + Whitewater Wake
    this.jetskiWakeGeo = this.buildJetskiAndWake();
    this.rootGroup.add(this.jetskiGroup);

    // 5. Build Back-to-Top Loop Pad at the Fort Plaza
    const padSetup = this.buildLoopPad();
    this.loopPadOuterRing = padSetup.outerRing;
    this.loopPadSignMesh = padSetup.signMesh;
    this.rootGroup.add(this.loopPadGroup);

    // Initialize wave transforms immediately so first frame is already dramatic
    this.updateWavesAndSurfers(0);
    this.updateVolumetricFoamClouds();
    this.updateJetski(0);
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.rootGroup.visible = enabled;
    if (enabled) {
      this.loopPadCooldown = 0;
      this.updateWavesAndSurfers(0);
      this.updateVolumetricFoamClouds();
      this.updateJetski(0);
      // Pre-seed fine lip spray plumes so the first frame already looks alive
      for (let i = 0; i < 48; i++) {
        this.emitLipSprayParticle();
        this.updateSprayParticles(0.05);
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
    this.uTimeUniform.value = this.elapsed;

    this.updateWavesAndSurfers(clampedDt);
    this.updateVolumetricFoamClouds();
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
   * Custom GLSL ShaderMaterial for the wide, seamless stormy-Atlantic monster wave wall.
   * Features:
   *  - Authentic stormy Atlantic palette (#162c34 trough -> #2b5258 mid-face -> #78a39e backlit crest)
   *  - Multi-octave animated FBM lacy whitewater streaks cascading down the steep face
   *  - Subtle Fresnel coastal sky reflection & choppy micro-ripples
   *  - Smooth alpha feathering along shoulders and bottom skirt (alpha -> 0 at y = OCEAN_Y)
   */
  private buildWaveShaderMaterial(): THREE.ShaderMaterial {
    return this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: this.uTimeUniform,
          uSunDir: { value: new THREE.Vector3(-0.55, 0.72, 0.42).normalize() },
        },
        vertexShader: /* glsl */ `
          attribute float aBreakMask;
          varying vec2 vUv;
          varying float vLocalY;
          varying float vBreakMask;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;

          void main() {
            vUv = uv;
            vLocalY = position.y;
            vBreakMask = aBreakMask;

            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uSunDir;

          varying vec2 vUv;
          varying float vLocalY;
          varying float vBreakMask;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.53);
            return fract(p.x * p.y);
          }

          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.5;
            mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
            for (int i = 0; i < 4; i++) {
              v += a * vnoise(p);
              p = rot * p * 2.04;
              a *= 0.5;
            }
            return v;
          }

          void main() {
            // vUv.x = u across width [0..1], vUv.y = v cross-section [0=back, 0.42=crest, 1.0=front trough]
            float u = vUv.x;
            float v = vUv.y;

            // Seamless feathered alpha along left/right shoulders and bottom ocean skirt
            float sideFade = smoothstep(0.0, 0.14, u) * smoothstep(1.0, 0.86, u);
            float backFade = smoothstep(0.0, 0.13, v);
            float frontFade = smoothstep(1.0, 0.84, v);
            float heightFade = smoothstep(-0.35, 2.6, vLocalY);
            float alpha = sideFade * backFade * frontFade * mix(0.18, 1.0, heightFade);
            if (alpha < 0.015) discard;

            // Authentic stormy Atlantic Ocean palette
            vec3 deepTrough = vec3(0.086, 0.173, 0.204);      // #162c34
            vec3 midFace = vec3(0.169, 0.322, 0.345);         // #2b5258
            vec3 crestTranslucent = vec3(0.471, 0.639, 0.620); // #78a39e
            vec3 foamBright = vec3(0.92, 0.955, 0.975);
            vec3 foamShade = vec3(0.66, 0.75, 0.80);
            vec3 skyReflCol = vec3(0.54, 0.68, 0.78);

            // Subtle choppy ocean micro-ripples on the water wall
            vec2 rippleUv = vec2(u * 28.0, v * 16.0 - uTime * 0.28);
            float rip1 = fbm(rippleUv);
            float rip2 = fbm(rippleUv * 2.1 + vec2(3.7, -uTime * 0.45));
            float swellGrain = rip1 * 0.65 + rip2 * 0.35;

            // Base vertical water color gradient across cross-section v
            vec3 waterCol = deepTrough;
            if (v < 0.42) {
              // Broad rolling back swell
              float tBack = smoothstep(0.05, 0.42, v);
              waterCol = mix(deepTrough, midFace * 0.90, tBack);
            } else {
              // Steep concave stormy Atlantic slate-teal / sea-green face
              float tFace = smoothstep(0.42, 0.94, v);
              waterCol = mix(midFace * 1.08, deepTrough * 0.92, pow(tFace, 0.80));
            }

            // Pale sunlit sea-foam green translucency glowing near the thin upper crest (#78a39e)
            float crestBand = exp(-pow((v - 0.46) / 0.10, 2.0));
            waterCol = mix(waterCol, crestTranslucent, crestBand * (0.62 + 0.22 * swellGrain));

            // Deep hollow barrel shadow tucked under the breaking lip
            float hollowShadow = exp(-pow((v - 0.56) / 0.14, 2.0)) * vBreakMask;
            waterCol *= (1.0 - 0.28 * hollowShadow);

            // Directional Atlantic sunlight + subtle Fresnel sky reflection
            vec3 N = normalize(vWorldNormal);
            if (!gl_FrontFacing) N = -N;
            vec3 V = normalize(cameraPosition - vWorldPos);
            float ndl = max(0.0, dot(N, uSunDir));
            float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.4);

            waterCol *= (0.74 + 0.36 * ndl + 0.14 * (swellGrain - 0.5));
            waterCol = mix(waterCol, skyReflCol, fresnel * 0.30 * (1.0 - 0.55 * vBreakMask));

            // Animated turbulent lacy whitewater streaks streaming vertically down the steep face!
            // High horizontal frequency for crisp vertical Nazaré water-draw curtains (leaving dark green wall visible!)
            float streakNoiseA = fbm(vec2(u * 58.0 + rip1 * 0.65, v * 5.2 - uTime * 0.58));
            float streakNoiseB = fbm(vec2(u * 116.0 - rip2 * 0.5, v * 9.5 - uTime * 0.92));
            float lacyPattern = streakNoiseA * 0.60 + streakNoiseB * 0.40;

            // Crisp frothy lip cap + lacy vertical streaks streaming down the breaking zone
            float lipFoamZone = exp(-pow((v - 0.44) / 0.055, 2.0)) * (0.22 + 0.78 * vBreakMask);
            float cascadeZone = smoothstep(0.41, 0.49, v) * smoothstep(0.90, 0.52, v) * vBreakMask;
            float shoulderLace = smoothstep(0.45, 0.62, v) * smoothstep(0.94, 0.70, v) * (1.0 - vBreakMask);

            float foamAmount = 0.0;
            foamAmount += smoothstep(0.36, 0.68, lacyPattern + lipFoamZone * 0.42) * lipFoamZone * 0.98;
            // Lacy vertical curtains — high threshold so rich stormy green-teal water shines through!
            foamAmount += smoothstep(0.54, 0.76, lacyPattern) * cascadeZone * 0.72;
            // Delicate wind-drawn water lines on the open dark surfer shoulder
            foamAmount += smoothstep(0.64, 0.80, lacyPattern) * shoulderLace * 0.22;
            foamAmount = clamp(foamAmount, 0.0, 0.95);

            // Shade foam with subtle cool-grey crevices so it has real turbulent texture
            vec3 foamCol = mix(foamShade, foamBright, smoothstep(0.30, 0.78, lacyPattern) * (0.65 + 0.35 * ndl));
            vec3 finalCol = mix(waterCol, foamCol, foamAmount);

            // Subtle coastal marine atmospheric perspective for distant waves
            float dist = length(cameraPosition - vWorldPos);
            float haze = 1.0 - exp(-dist * dist * 0.0000042);
            vec3 coastalHazeCol = vec3(0.56, 0.69, 0.80);
            finalCol = mix(finalCol, coastalHazeCol, clamp(haze, 0.0, 0.36));

            gl_FragColor = vec4(finalCol, alpha);
          }
        `,
      })
    );
  }

  /**
   * Custom GLSL ShaderMaterial for the churning whitewater foam apron at the base of each wave.
   * Feathers smoothly to alpha = 0 at all edges so there are zero rectangular seams on the ocean.
   */
  private buildBaseFoamShaderMaterial(): THREE.ShaderMaterial {
    return this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: this.uTimeUniform,
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          varying vec2 vUv;
          varying vec3 vWorldPos;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.53);
            return fract(p.x * p.y);
          }

          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.5;
            for (int i = 0; i < 4; i++) {
              v += a * vnoise(p);
              p *= 2.06;
              a *= 0.5;
            }
            return v;
          }

          void main() {
            // Centered elliptical mask skewed slightly toward breaking peak (u ~ 0.38)
            vec2 centered = (vUv - vec2(0.42, 0.5)) * vec2(2.15, 2.1);
            float radial = length(centered);
            float edgeMask = smoothstep(1.0, 0.22, radial);
            if (edgeMask < 0.01) discard;

            float n1 = fbm(vec2(vUv.x * 16.0, vUv.y * 8.0 - uTime * 0.55));
            float n2 = fbm(vec2(vUv.x * 32.0 + 4.1, vUv.y * 14.0 - uTime * 0.85));
            float churn = n1 * 0.65 + n2 * 0.35;

            float foamAlpha = smoothstep(0.26, 0.68, churn + edgeMask * 0.34) * edgeMask * 0.86;
            if (foamAlpha < 0.01) discard;

            vec3 col = mix(vec3(0.72, 0.82, 0.86), vec3(0.95, 0.975, 0.99), smoothstep(0.32, 0.78, churn));
            float dist = length(cameraPosition - vWorldPos);
            float haze = 1.0 - exp(-dist * dist * 0.0000048);
            col = mix(col, vec3(0.56, 0.69, 0.80), clamp(haze, 0.0, 0.42));

            gl_FragColor = vec4(col, foamAlpha);
          }
        `,
      })
    );
  }

  /**
   * Evaluates a point on the wide, massive, seamless Nazaré rolling Atlantic monster wave:
   *   u in [0, 1] across width (-width/2 .. +width/2):
   *     Broad rolling plateau across u in [0.22..0.72] (NO pointy triangle!),
   *     smoothly tapering to y = 0 along wide parabolic ocean shoulders at u -> 0 and u -> 1.
   *   v in [0, 1] along cross-section:
   *     0.00..0.40: broad smooth parabolic Atlantic swell back rising from y = -0.35 to crest
   *     0.40..0.54: heavy pitching breaking lip (strongest on breaking peak u in 0.16..0.60)
   *     0.54..1.00: deep, steep concave stormy slate-teal face sweeping smoothly to y = -0.35
   */
  private evaluateWavePoint(
    u: number,
    v: number,
    width: number,
    peakHeight: number,
    out: THREE.Vector3
  ): THREE.Vector3 {
    const x = (u - 0.5) * width;

    // Broad, realistic Nazaré monster wall envelope (smooth wide shoulders, NOT a pointy triangle!)
    const leftShoulder = THREE.MathUtils.smoothstep(u, 0.0, 0.28);
    const rightShoulder = THREE.MathUtils.smoothstep(1.0 - u, 0.0, 0.34);
    const broadWall = Math.pow(leftShoulder * rightShoulder, 0.68);
    // Subtle asymmetric swell dome peaking slightly left-of-center (u = 0.38) with long surfable right wall
    const dome = 0.80 + 0.20 * Math.exp(-Math.pow((u - 0.38) / 0.30, 2));
    // Natural choppy Atlantic crest ridge undulation
    const chop =
      0.032 * Math.sin(u * Math.PI * 7.0 + 0.5) +
      0.018 * Math.cos(u * Math.PI * 13.0 - 0.7);
    const h = peakHeight * broadWall * dome * (1.0 + chop);

    // Sweeping angled refraction bow along the width
    const centeredU = u - 0.42;
    const crestBowZ = -0.14 * width * centeredU * centeredU;

    // Breaking intensity concentrated on the massive left/mid peak (u in 0.14..0.58),
    // leaving a clean, dark, steep open shoulder on the right (u in 0.58..0.88) for the big-wave surfer!
    const barrelStrength = this.evaluateBreakMask(u);

    let y = 0;
    let z = 0;

    if (v <= 0.42) {
      // Broad smooth parabolic Atlantic swell back rising seamlessly from the ocean to a crisp crest ridge
      const t = v / 0.42;
      const rise = Math.sin(t * Math.PI * 0.5);
      const backDepth = h * 1.65 + 6.0;
      y = -0.35 + (h + 0.35) * Math.pow(rise, 1.25);
      z = -backDepth * (1.0 - t);
    } else if (v <= 0.49) {
      // Crisp, taut pitching Nazaré crest lip (C2-smooth transition, zero kinks!)
      const t = (v - 0.42) / 0.07;
      const throwLen = h * (0.05 + 0.13 * barrelStrength);
      const dropLen = h * (0.03 + 0.08 * barrelStrength);
      z = Math.sin(t * Math.PI * 0.58) * throwLen;
      y = h - Math.pow(t, 1.65) * dropLen + Math.sin(t * Math.PI) * h * 0.018;
    } else {
      // Tall, steep, smoothly concave stormy slate-teal Atlantic wall sweeping into the ocean trough
      const t = (v - 0.49) / 0.51;
      const throwLen = h * (0.05 + 0.13 * barrelStrength);
      const dropLen = h * (0.03 + 0.08 * barrelStrength);
      const lipEndZ = Math.sin(Math.PI * 0.58) * throwLen;
      const lipEndY = h - dropLen;
      const frontDepth = h * 1.15 + 5.0;

      const hollowTuck = Math.sin(Math.pow(t, 0.72) * Math.PI) * h * (0.06 + 0.14 * barrelStrength);
      const easeY = Math.pow(1.0 - t, 1.38);
      y = -0.35 + (lipEndY + 0.35) * easeY;
      z = THREE.MathUtils.lerp(lipEndZ * 0.75, frontDepth, Math.pow(t, 1.15)) - hollowTuck;
    }

    return out.set(x, y, z + crestBowZ);
  }

  /**
   * Returns [0..1] breaking whitewater intensity along wave width u.
   * Broad breaking wall across u = 0.44..0.88 (ocean side), leaving a clean, dark, steep
   * open surfable shoulder on u = 0.16..0.44 (lighthouse/cliff side) so the Big-Wave Surfer
   * is 100% unobstructed from Estrada do Farol & Forte de São Miguel Arcanjo!
   */
  private evaluateBreakMask(u: number): number {
    const leftEdge = THREE.MathUtils.smoothstep(u, 0.36, 0.56);
    const rightEdge = THREE.MathUtils.smoothstep(1.0 - u, 0.08, 0.24);
    return leftEdge * rightEdge;
  }

  private buildWaveInstance(
    spec: WaveSpec,
    waveMat: THREE.ShaderMaterial,
    baseFoamMat: THREE.ShaderMaterial
  ): WaveInstance {
    const root = new THREE.Group();
    const dx = spec.endX - spec.startX;
    const dz = spec.endZ - spec.startZ;
    const yaw = Math.atan2(dx, dz);
    root.rotation.y = yaw;

    // 1. Wide, High-Resolution Rolling Atlantic Wave Geometry
    const segsU = 64;
    const segsV = 34;
    const vertCount = (segsU + 1) * (segsV + 1);
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const breakMasks = new Float32Array(vertCount);
    const indices: number[] = [];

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
        uvs[ptr * 2 + 1] = v;
        breakMasks[ptr] = this.evaluateBreakMask(u);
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
    waveGeo.setAttribute('aBreakMask', new THREE.BufferAttribute(breakMasks, 1));
    waveGeo.setIndex(indices);
    waveGeo.computeVertexNormals();

    const waveMesh = new THREE.Mesh(waveGeo, waveMat);
    waveMesh.renderOrder = spec.renderOrder;
    waveMesh.frustumCulled = false;
    root.add(waveMesh);

    // 2. Churning Whitewater Base Foam Apron at the foot of the breaking wall (FBM-feathered, zero seams)
    const baseFoamGeo = this.trackGeo(new THREE.PlaneGeometry(spec.width * 0.95, spec.peakHeight * 1.05, 18, 6));
    baseFoamGeo.rotateX(-Math.PI / 2);
    const bfPos = baseFoamGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bfPos.count; i++) {
      const bx = bfPos.getX(i);
      const bz = bfPos.getZ(i);
      const uNorm = Math.abs(bx) / (spec.width * 0.48);
      const domeY = Math.max(0, 1.0 - uNorm * uNorm);
      bfPos.setY(i, 0.25 + 0.55 * domeY + 0.22 * Math.sin(bx * 0.22 + bz * 0.28));
    }
    baseFoamGeo.computeVertexNormals();
    const foamBaseMesh = new THREE.Mesh(baseFoamGeo, baseFoamMat);
    foamBaseMesh.position.set(-spec.width * 0.04, 0.22, spec.peakHeight * 0.72);
    foamBaseMesh.renderOrder = 5;
    foamBaseMesh.frustumCulled = false;
    root.add(foamBaseMesh);

    // 3. Optional Scale-Accurate Animated Big-Wave Surfer carving long diagonal lines down the giant wall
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
      foamBaseMesh,
      yaw,
      phase: spec.initialPhase,
      currentHeight: spec.peakHeight,
      currentScaleY: 1.0,
      currentScaleZ: 1.0,
      surfer,
    };
  }

  /**
   * Builds 180 instanced, camera-facing volumetric billowing whitewater avalanche & mist cloud puffs.
   * Each billboard uses procedural FBM cloud-noise alpha & vertical sunlit/cool-shadow shading
   * to recreate the massive, soft whitewater explosions & wind-blown mist plumes of real Nazaré waves.
   */
  private buildVolumetricFoamClouds(): {
    mesh: THREE.InstancedMesh;
    offsetAttr: THREE.InstancedBufferAttribute;
    paramsAttr: THREE.InstancedBufferAttribute;
    offsets: Float32Array;
    params: Float32Array;
  } {
    // Deterministic seeded PRNG so the wave explosions look lush & balanced on every load
    let rngState = 133742;
    const rand = () => {
      rngState = (rngState * 1664525 + 1013904223) >>> 0;
      return rngState / 4294967296;
    };

    for (let wi = 0; wi < this.waves.length; wi++) {
      const count = this.waves[wi].spec.foamPuffCount;
      const avalancheCount = Math.floor(count * 0.62);

      // Layer A: Dense rolling whitewater avalanche tumbling off the breaking lip & down the face (ocean side u = 0.44..0.88)
      for (let i = 0; i < avalancheCount; i++) {
        const frac = i / Math.max(1, avalancheCount - 1);
        const uBase = 0.44 + frac * 0.44 + (rand() - 0.5) * 0.03;
        const vBase = 0.42 + rand() * 0.22; // Tight along the breaking lip & cascading whitewater wall
        this.foamPuffSlots.push({
          waveIndex: wi,
          uBase: THREE.MathUtils.clamp(uBase, 0.42, 0.90),
          vBase,
          isMist: false,
          baseSize: 6.4 + rand() * 5.8,
          baseOpacity: 0.56 + rand() * 0.24,
          seed: rand() * 100.0,
          speed: 0.26 + rand() * 0.28,
          phaseOffset: rand(),
          liftHeight: 0.8 + rand() * 2.6,
          driftBack: 0.0,
          jitterZ: 0.3 + rand() * 1.6,
        });
      }

      // Layer B: Massive soft wind-blown offshore mist plumes billowing high above the breaking crest!
      const mistCount = count - avalancheCount;
      for (let i = 0; i < mistCount; i++) {
        const frac = i / Math.max(1, mistCount - 1);
        const uBase = 0.38 + frac * 0.50 + (rand() - 0.5) * 0.04;
        this.foamPuffSlots.push({
          waveIndex: wi,
          uBase: THREE.MathUtils.clamp(uBase, 0.36, 0.92),
          vBase: 0.42 + rand() * 0.04,
          isMist: true,
          baseSize: 13.5 + rand() * 11.5,
          baseOpacity: 0.24 + rand() * 0.20,
          seed: rand() * 100.0,
          speed: 0.16 + rand() * 0.18,
          phaseOffset: rand(),
          liftHeight: 3.2 + rand() * 11.0,
          driftBack: 2.5 + rand() * 10.0,
          jitterZ: (rand() - 0.5) * 2.5,
        });
      }
    }

    const total = this.foamPuffSlots.length;
    const baseGeo = this.trackGeo(new THREE.PlaneGeometry(1, 1));
    const offsets = new Float32Array(total * 3);
    const params = new Float32Array(total * 4);
    const offsetAttr = new THREE.InstancedBufferAttribute(offsets, 3);
    const paramsAttr = new THREE.InstancedBufferAttribute(params, 4);
    offsetAttr.setUsage(THREE.DynamicDrawUsage);
    paramsAttr.setUsage(THREE.DynamicDrawUsage);
    baseGeo.setAttribute('aOffset', offsetAttr);
    baseGeo.setAttribute('aParams', paramsAttr);

    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: this.uTimeUniform,
        },
        vertexShader: /* glsl */ `
          attribute vec3 aOffset;
          attribute vec4 aParams; // x=size, y=opacity, z=seed, w=isMist (0 or 1)
          uniform float uTime;

          varying vec2 vUv;
          varying float vOpacity;
          varying float vSeed;
          varying float vIsMist;
          varying float vDist;

          void main() {
            vUv = uv;
            vOpacity = aParams.y;
            vSeed = aParams.z;
            vIsMist = aParams.w;

            vec4 mvCenter = modelViewMatrix * vec4(aOffset, 1.0);
            vDist = max(1.0, -mvCenter.z);

            // Gentle billowing rotation per puff
            float rotSpeed = mix(0.14, 0.06, vIsMist);
            float angle = vSeed * 0.628 + uTime * rotSpeed * (mod(floor(vSeed), 2.0) > 0.5 ? 1.0 : -1.0);
            float ca = cos(angle);
            float sa = sin(angle);
            vec2 localPos = position.xy;
            vec2 rotPos = vec2(localPos.x * ca - localPos.y * sa, localPos.x * sa + localPos.y * ca);

            // Stretch mist plumes slightly wider horizontally for wind-sheared Atlantic spray look
            float aspectX = mix(1.18, 1.48, vIsMist);
            mvCenter.xy += vec2(rotPos.x * aspectX, rotPos.y) * aParams.x;

            gl_Position = projectionMatrix * mvCenter;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;

          varying vec2 vUv;
          varying float vOpacity;
          varying float vSeed;
          varying float vIsMist;
          varying float vDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.53);
            return fract(p.x * p.y);
          }

          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.52;
            mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
            for (int i = 0; i < 3; i++) {
              v += a * vnoise(p);
              p = rot * p * 2.05;
              a *= 0.48;
            }
            return v;
          }

          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p);
            if (r > 1.0) discard;

            // Procedural billowing cloud silhouette via strong 4-octave-style FBM distortion (zero round circles!)
            vec2 nUv = vUv * mix(3.8, 2.8, vIsMist) + vec2(vSeed * 1.37, -uTime * 0.24 + vSeed * 0.71);
            float cloudA = fbm(nUv);
            float cloudB = fbm(nUv * 2.15 + vec2(4.3, -2.1));
            float cloud = cloudA * 0.68 + cloudB * 0.32;

            // Organic ragged cumulus-like sea-foam silhouette with wispy feathered edges
            float distortedR = r + (0.50 - cloud) * 0.76;
            float radialFalloff = smoothstep(0.96, mix(0.14, 0.04, vIsMist), distortedR);
            float density = smoothstep(0.14, 0.72, cloud * 0.58 + radialFalloff * 0.76) * radialFalloff;
            float alpha = density * vOpacity;
            if (alpha < 0.01) discard;

            // Volumetric sunlit-top / cool Atlantic-slate-underside shading
            float topLight = clamp(vUv.y * 0.75 + cloud * 0.42, 0.0, 1.0);
            vec3 brightTop = mix(vec3(0.95, 0.975, 0.99), vec3(0.91, 0.945, 0.97), vIsMist);
            vec3 coolUnder = mix(vec3(0.68, 0.76, 0.82), vec3(0.79, 0.86, 0.91), vIsMist);
            vec3 col = mix(coolUnder, brightTop, smoothstep(0.15, 0.88, topLight));

            // Subtle coastal haze blending
            float haze = 1.0 - exp(-vDist * vDist * 0.0000048);
            col = mix(col, vec3(0.56, 0.69, 0.80), clamp(haze, 0.0, 0.36));

            gl_FragColor = vec4(col, alpha);
          }
        `,
      })
    );

    const mesh = new THREE.InstancedMesh(baseGeo, mat, total);
    mesh.renderOrder = 6;
    mesh.frustumCulled = false;

    // Identity instance matrices (actual positions come from aOffset in vertex shader)
    const identity = new THREE.Matrix4();
    for (let i = 0; i < total; i++) {
      mesh.setMatrixAt(i, identity);
    }
    mesh.instanceMatrix.needsUpdate = true;

    return { mesh, offsetAttr, paramsAttr, offsets, params };
  }

  private updateVolumetricFoamClouds(): void {
    const slots = this.foamPuffSlots;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const w = this.waves[s.waveIndex];
      const env = Math.sin(w.phase * Math.PI);
      const cosY = Math.cos(w.yaw);
      const sinY = Math.sin(w.yaw);

      // Continuous cyclic billowing animation
      const cycle = (this.elapsed * s.speed + s.phaseOffset) % 1.0;

      let localU = s.uBase;
      let localV = s.vBase;
      let extraY = 0;
      let extraZ = s.jitterZ;
      let sizeScale = 1.0;
      let opacityScale = 1.0;

      if (s.isMist) {
        // Wind-blown offshore mist plumes rise high off the breaking lip and drift slightly seaward (-Z)
        extraY = s.liftHeight * (0.25 + 0.95 * Math.pow(cycle, 0.82));
        extraZ -= s.driftBack * cycle;
        localU += Math.sin(this.elapsed * 0.35 + s.seed) * 0.015;
        sizeScale = 0.85 + 0.72 * cycle;
        const fadeIn = Math.min(1.0, cycle / 0.18);
        const fadeOut = 1.0 - Math.max(0.0, (cycle - 0.42) / 0.58);
        opacityScale = fadeIn * fadeOut * (0.65 + 0.45 * env);
      } else {
        // Dense whitewater avalanche tumbles forward & down the breaking face
        localV = THREE.MathUtils.clamp(s.vBase + cycle * 0.24, 0.40, 0.88);
        extraY = s.liftHeight * (1.0 - cycle * 0.75) + Math.sin(this.elapsed * 2.2 + s.seed) * 0.45;
        extraZ += cycle * 3.8;
        sizeScale = 0.82 + 0.45 * Math.sin(cycle * Math.PI);
        const fadeIn = Math.min(1.0, cycle / 0.14);
        const fadeOut = 1.0 - Math.max(0.0, (cycle - 0.62) / 0.38);
        opacityScale = fadeIn * fadeOut * (0.72 + 0.35 * env);
      }

      const localPt = this.evaluateWavePoint(
        localU,
        localV,
        w.spec.width,
        w.spec.peakHeight,
        this.tmpVecD
      );
      localPt.y = localPt.y * w.currentScaleY + extraY;
      localPt.z = localPt.z * w.currentScaleZ + extraZ;

      // Transform wave-local puff position into world space
      const wx = w.root.position.x + localPt.x * cosY + localPt.z * sinY;
      const wy = w.root.position.y + localPt.y;
      const wz = w.root.position.z - localPt.x * sinY + localPt.z * cosY;

      const i3 = i * 3;
      this.foamOffsets[i3] = wx;
      this.foamOffsets[i3 + 1] = wy;
      this.foamOffsets[i3 + 2] = wz;

      const i4 = i * 4;
      this.foamParams[i4] = s.baseSize * sizeScale * (0.78 + 0.32 * w.currentScaleY);
      this.foamParams[i4 + 1] = s.baseOpacity * opacityScale;
      this.foamParams[i4 + 2] = s.seed;
      this.foamParams[i4 + 3] = s.isMist ? 1.0 : 0.0;
    }

    this.foamOffsetAttr.needsUpdate = true;
    this.foamParamsAttr.needsUpdate = true;
  }

  private buildBigWaveSurfer(boardColor: number, stripeColor: number, seed: number): SurferActor {
    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    // Realistic human-scale big-wave surfer (~2.1m tall against a 29–33m monster Atlantic wall!)
    // Clearly readable thanks to the high-vis tow-in gun & long glowing whitewater spray wake!
    bodyGroup.scale.setScalar(1.32);
    root.add(bodyGroup);

    const boardMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: boardColor,
        roughness: 0.22,
        metalness: 0.08,
        emissive: new THREE.Color(boardColor),
        emissiveIntensity: 0.24,
      })
    );
    const stripeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: stripeColor,
        roughness: 0.25,
        emissive: new THREE.Color(stripeColor),
        emissiveIntensity: 0.18,
      })
    );
    const wetsuitMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0f1620,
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
    boardShape.moveTo(0, 1.38); // Pointed gun nose
    boardShape.quadraticCurveTo(0.30, 0.55, 0.26, -0.35);
    boardShape.quadraticCurveTo(0.20, -1.05, 0.0, -1.34); // Pin tail
    boardShape.quadraticCurveTo(-0.20, -1.05, -0.26, -0.35);
    boardShape.quadraticCurveTo(-0.30, 0.55, 0, 1.38);

    const boardGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(boardShape, {
        depth: 0.075,
        bevelEnabled: true,
        bevelThickness: 0.022,
        bevelSize: 0.022,
        bevelSegments: 2,
      })
    );
    boardGeo.rotateX(Math.PI / 2);
    const boardMesh = new THREE.Mesh(boardGeo, boardMat);
    boardMesh.position.y = 0.06;
    bodyGroup.add(boardMesh);

    // Racing stripe down the center of the gun surfboard
    const stripeGeo = this.trackGeo(new THREE.BoxGeometry(0.10, 0.03, 2.2));
    const stripeMesh = new THREE.Mesh(stripeGeo, stripeMat);
    stripeMesh.position.set(0, 0.09, 0.02);
    bodyGroup.add(stripeMesh);

    // Crouched Big-Wave Surfer in dark neoprene wetsuit
    const legGeo = this.trackGeo(new THREE.CapsuleGeometry(0.105, 0.54, 4, 8));
    const frontLeg = new THREE.Mesh(legGeo, wetsuitMat);
    frontLeg.position.set(0.06, 0.42, 0.34);
    frontLeg.rotation.set(-0.34, 0, -0.12);
    bodyGroup.add(frontLeg);

    const backLeg = new THREE.Mesh(legGeo, wetsuitMat);
    backLeg.position.set(-0.08, 0.40, -0.32);
    backLeg.rotation.set(0.40, 0, 0.14);
    bodyGroup.add(backLeg);

    const torsoGeo = this.trackGeo(new THREE.CapsuleGeometry(0.18, 0.50, 5, 8));
    const torso = new THREE.Mesh(torsoGeo, wetsuitMat);
    torso.position.set(0.0, 0.92, 0.04);
    torso.rotation.set(0.32, 0.35, -0.14);
    bodyGroup.add(torso);

    // High-vis rescue impact vest chest accent
    const vestGeo = this.trackGeo(new THREE.BoxGeometry(0.36, 0.30, 0.32));
    const vest = new THREE.Mesh(vestGeo, stripeMat);
    vest.position.set(0.0, 0.98, 0.08);
    vest.rotation.set(0.28, 0.35, -0.12);
    bodyGroup.add(vest);

    const headGeo = this.trackGeo(new THREE.SphereGeometry(0.15, 10, 8));
    const head = new THREE.Mesh(headGeo, skinMat);
    head.position.set(0.04, 1.38, 0.16);
    bodyGroup.add(head);

    // Outstretched surfing arms for dynamic balance silhouette
    const armGeo = this.trackGeo(new THREE.CapsuleGeometry(0.075, 0.54, 4, 8));
    const leadArm = new THREE.Mesh(armGeo, wetsuitMat);
    leadArm.position.set(0.36, 1.10, 0.34);
    leadArm.rotation.set(0.55, 0.2, -1.15);
    bodyGroup.add(leadArm);

    const trailArm = new THREE.Mesh(armGeo, wetsuitMat);
    trailArm.position.set(-0.40, 1.02, -0.26);
    trailArm.rotation.set(-0.4, -0.2, 1.25);
    bodyGroup.add(trailArm);

    // Long, Crisp, Glowing Whitewater Spray Wake Ribbon slicing diagonally across the dark stormy face!
    const segs = NazareBigWaves.WAKE_SEGMENTS;
    const wakePositions = new Float32Array((segs + 1) * 2 * 3);
    const wakeUvs = new Float32Array((segs + 1) * 2 * 2);
    const wakeIndices: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const frac = i / segs;
      wakeUvs[i * 4] = 0.0;
      wakeUvs[i * 4 + 1] = frac;
      wakeUvs[i * 4 + 2] = 1.0;
      wakeUvs[i * 4 + 3] = frac;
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
    wakeGeometry.setAttribute('uv', new THREE.BufferAttribute(wakeUvs, 2));
    wakeGeometry.setIndex(wakeIndices);

    const wakeMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: this.uTimeUniform,
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          varying vec2 vUv;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.53);
            return fract(p.x * p.y);
          }

          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          void main() {
            // Crisp bright core right behind the gun surfboard, feathering softly along edges & tail
            float crossDist = abs(vUv.x - 0.5) * 2.0;
            float crossSoft = smoothstep(1.0, 0.12, crossDist);
            float tailFade = smoothstep(1.0, 0.08, vUv.y);
            float headSoft = smoothstep(0.0, 0.04, vUv.y);

            float sprayNoise = vnoise(vec2(vUv.x * 6.0, vUv.y * 18.0 - uTime * 3.5));
            float coreLine = exp(-crossDist * crossDist * 5.0) * (1.0 - vUv.y * 0.65);

            float alpha = clamp((crossSoft * (0.55 + 0.45 * sprayNoise) + coreLine * 0.65) * tailFade * headSoft, 0.0, 0.94);
            if (alpha < 0.01) discard;

            vec3 col = mix(vec3(0.84, 0.94, 0.97), vec3(0.98, 0.995, 1.0), clamp(coreLine + 0.35, 0.0, 1.0));
            gl_FragColor = vec4(col, alpha);
          }
        `,
      })
    );
    const wakeMesh = new THREE.Mesh(wakeGeometry, wakeMat);
    wakeMesh.renderOrder = 5;
    wakeMesh.frustumCulled = false;

    const trailHistory: THREE.Vector3[] = [];
    const trailNormals: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      trailHistory.push(new THREE.Vector3(0, -100, 0));
      trailNormals.push(new THREE.Vector3(0, 0, 1));
    }

    return {
      root,
      bodyGroup,
      wakePositions,
      wakeUvs,
      wakeGeometry,
      wakeMesh,
      trailHistory,
      trailNormals,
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
          uColor: { value: new THREE.Color(0xeef5f9) },
        },
        vertexShader: /* glsl */ `
          attribute float aSize;
          attribute float aAlpha;
          varying float vAlpha;
          void main() {
            vAlpha = aAlpha;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(aSize * (180.0 / max(1.0, -mvPosition.z)), 1.5, 22.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying float vAlpha;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c);
            if (d > 0.5) discard;
            float soft = smoothstep(0.5, 0.0, d);
            gl_FragColor = vec4(uColor, vAlpha * soft * soft * soft * 0.65);
          }
        `,
      })
    );

    const points = new THREE.Points(geo, mat);
    points.renderOrder = 7;
    points.frustumCulled = false;
    return { posAttr, sizeAttr, alphaAttr, points };
  }

  private buildJetskiAndWake(): THREE.BufferGeometry {
    const orangeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff5500,
        roughness: 0.28,
        metalness: 0.12,
        emissive: new THREE.Color(0xd93800),
        emissiveIntensity: 0.22,
      })
    );
    const yellowMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffdf00,
        roughness: 0.30,
        emissive: new THREE.Color(0xd4a800),
        emissiveIntensity: 0.18,
      })
    );
    const darkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x151d29,
        roughness: 0.65,
      })
    );

    const craft = new THREE.Group();
    // Scale-accurate Nazaré rescue / tow-in jet ski
    craft.scale.setScalar(1.05);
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
        color: 0xeef6fa,
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
    wakeMesh.renderOrder = 5;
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

    // Floating Beacon Sign: "⬆ BACK TO TOP" / "ESTRADA DO FAROL SHUTTLE"
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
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
    signMesh.rotation.y = Math.PI * 0.85;
    this.loopPadGroup.add(signMesh);

    return { outerRing, signMesh };
  }

  private updateWavesAndSurfers(dt: number): void {
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      w.phase = (w.phase + dt / w.spec.cycleSec) % 1.0;

      // Smooth swell envelope: rises seamlessly from Atlantic, peaks dramatically mid-canyon, softens toward shore
      const env = Math.sin(w.phase * Math.PI);
      const scaleY = 0.45 + 0.58 * Math.pow(env, 0.55);
      const scaleZ = 0.88 + 0.18 * env;
      w.currentScaleY = scaleY;
      w.currentScaleZ = scaleZ;
      w.currentHeight = w.spec.peakHeight * scaleY;

      const wx = THREE.MathUtils.lerp(w.spec.startX, w.spec.endX, w.phase);
      const wz = THREE.MathUtils.lerp(w.spec.startZ, w.spec.endZ, w.phase);
      w.root.position.set(wx, NazareBigWaves.OCEAN_Y, wz);
      w.waveMesh.scale.set(1.0, scaleY, scaleZ);
      w.foamBaseMesh.scale.set(0.86 + 0.24 * env, 1.0, 0.72 + 0.48 * w.phase);

      if (w.surfer) {
        this.updateSurferOnWave(w, w.surfer);
      }
    }
  }

  private updateSurferOnWave(w: WaveInstance, surfer: SurferActor): void {
    const t = this.elapsed * 0.42 + surfer.seed;
    // Carve long sweeping diagonal lines across the open dark stormy slate-green shoulder (u in 0.22..0.42)
    // right beside Forte de São Miguel Arcanjo & the exploding whitewater avalanche!
    const u = 0.32 + 0.09 * Math.sin(t * 0.78);
    const duDt = 0.09 * 0.78 * Math.cos(t * 0.78);
    const v = 0.60 + 0.075 * Math.sin(t * 1.35 + 0.4);
    const dvDt = 0.075 * 1.35 * Math.cos(t * 1.35 + 0.4);

    const scaleY = w.currentScaleY;
    const scaleZ = w.currentScaleZ;

    const sampleScaled = (su: number, sv: number, out: THREE.Vector3) => {
      this.evaluateWavePoint(su, sv, w.spec.width, w.spec.peakHeight, out);
      out.y *= scaleY;
      out.z *= scaleZ;
      return out;
    };

    const p0 = sampleScaled(u, v, this.tmpVecA);
    const pu = sampleScaled(Math.min(0.98, u + 0.014), v, this.tmpVecB).sub(p0);
    const pv = sampleScaled(u, Math.min(0.99, v + 0.014), this.tmpVecC).sub(p0);

    // Outward normal facing shoreward / toward viewer
    this.tmpNormal.crossVectors(pv, pu).normalize();
    if (this.tmpNormal.z < 0) this.tmpNormal.negate();

    // Tangent along surfer's carving direction
    this.tmpForward
      .set(0, 0, 0)
      .addScaledVector(pu, duDt * 9.0)
      .addScaledVector(pv, dvDt * 5.5 + 0.45)
      .normalize();
    this.tmpRight.crossVectors(this.tmpNormal, this.tmpForward).normalize();
    this.tmpForward.crossVectors(this.tmpRight, this.tmpNormal).normalize();

    // Place surfer cleanly on the wave face
    surfer.root.position.copy(p0).addScaledVector(this.tmpNormal, 0.28);
    this.tmpMat4.makeBasis(this.tmpRight, this.tmpNormal, this.tmpForward);
    surfer.root.quaternion.setFromRotationMatrix(this.tmpMat4);
    surfer.bodyGroup.rotation.z = THREE.MathUtils.clamp(-duDt * 2.6, -0.48, 0.48);

    // Update long, crisp whitewater spray wake ribbon along the surfer's diagonal carve!
    const segs = NazareBigWaves.WAKE_SEGMENTS;
    for (let k = segs; k >= 1; k--) {
      surfer.trailHistory[k].copy(surfer.trailHistory[k - 1]);
      surfer.trailNormals[k].copy(surfer.trailNormals[k - 1]);
      surfer.trailHistory[k].y -= 0.04;
    }
    surfer.trailHistory[0].copy(surfer.root.position).addScaledVector(this.tmpForward, -1.05);
    surfer.trailNormals[0].copy(this.tmpNormal);

    // Seed long dramatic diagonal spray line on first frame so frame 1 is immediately cinematic!
    if (surfer.trailHistory[segs].y < -50) {
      for (let k = 0; k <= segs; k++) {
        const backT = t - k * 0.105;
        const bu = 0.32 + 0.09 * Math.sin(backT * 0.78);
        const bv = 0.60 + 0.075 * Math.sin(backT * 1.35 + 0.4);
        sampleScaled(bu, bv, surfer.trailHistory[k]);
        surfer.trailHistory[k].z += 0.55;
        surfer.trailNormals[k].copy(this.tmpNormal);
      }
    }

    const wp = surfer.wakePositions;
    for (let k = 0; k <= segs; k++) {
      const hp = surfer.trailHistory[k];
      const frac = k / segs;
      // Crisp, glowing whitewater spray arc slicing diagonally across the dark stormy emerald wall
      const halfW = 0.48 + frac * 1.85;
      const idxL = k * 2 * 3;
      const idxR = (k * 2 + 1) * 3;
      wp[idxL] = hp.x - halfW * 0.48;
      wp[idxL + 1] = hp.y + halfW * 0.72;
      wp[idxL + 2] = hp.z + 0.35;

      wp[idxR] = hp.x + halfW * 0.48;
      wp[idxR + 1] = hp.y - halfW * 0.48;
      wp[idxR + 2] = hp.z + 0.35;
    }
    (surfer.wakeGeometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private emitLipSprayParticle(): void {
    const wave = this.waves[Math.floor(Math.random() * this.waves.length)];
    const u = 0.12 + Math.random() * 0.56;
    const localPt = this.evaluateWavePoint(u, 0.44, wave.spec.width, wave.spec.peakHeight, this.tmpVecD);
    localPt.y *= wave.currentScaleY;
    localPt.z *= wave.currentScaleZ;

    // Transform local wave lip point to world space
    const cosY = Math.cos(wave.yaw);
    const sinY = Math.sin(wave.yaw);
    const wx = wave.root.position.x + localPt.x * cosY + localPt.z * sinY;
    const wy = wave.root.position.y + localPt.y + 1.0;
    const wz = wave.root.position.z - localPt.x * sinY + localPt.z * cosY;

    const idx = this.sprayCursor;
    this.sprayCursor = (this.sprayCursor + 1) % NazareBigWaves.SPRAY_POOL_SIZE;
    const i3 = idx * 3;
    this.sprayPositions[i3] = wx + (Math.random() - 0.5) * 3.5;
    this.sprayPositions[i3 + 1] = wy;
    this.sprayPositions[i3 + 2] = wz + (Math.random() - 0.5) * 3.5;

    // Offshore Nazaré wind blows fine spray mist high up & seaward off the crest
    this.sprayVelX[idx] = -sinY * (6.0 + Math.random() * 6.5) + (Math.random() - 0.5) * 2.8;
    this.sprayVelY[idx] = 4.8 + Math.random() * 6.2;
    this.sprayVelZ[idx] = -cosY * (6.0 + Math.random() * 6.5) + (Math.random() - 0.5) * 2.8;

    this.sprayAge[idx] = 0;
    this.sprayLife[idx] = 1.6 + Math.random() * 1.6;
    this.sprayBaseSize[idx] = 5.2 + Math.random() * 7.8;
    this.spraySizes[idx] = this.sprayBaseSize[idx];
    this.sprayAlphas[idx] = 0.0;
  }

  private updateSprayParticles(dt: number): void {
    this.sprayEmitAccum += dt * 70.0;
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

      this.sprayVelY[i] -= 2.8 * dt;
      this.sprayPositions[i3] += this.sprayVelX[i] * dt;
      this.sprayPositions[i3 + 1] += this.sprayVelY[i] * dt;
      this.sprayPositions[i3 + 2] += this.sprayVelZ[i] * dt;

      const fadeIn = Math.min(1.0, frac / 0.16);
      const fadeOut = 1.0 - Math.max(0, (frac - 0.32) / 0.68);
      this.sprayAlphas[i] = 0.54 * fadeIn * fadeOut;
      this.spraySizes[i] = this.sprayBaseSize[i] * (1.0 + frac * 1.25);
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
    this.jetskiHistory[0].set(x - Math.sin(yaw) * 3.2, NazareBigWaves.OCEAN_Y + 0.32, z - Math.cos(yaw) * 3.2);

    const wp = this.jetskiWakePositions;
    const perpX = Math.cos(yaw);
    const perpZ = -Math.sin(yaw);
    for (let k = 0; k <= segs; k++) {
      const hp = this.jetskiHistory[k];
      const halfW = 0.45 + (k / segs) * 2.1;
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
