import * as THREE from 'three';

export interface PacificSwellFrameState {
  /** Smooth 0..1 swell intensity driving Ocean Shader & Ocean Audio */
  swellFactor: number;
  /** True during the ~12s peak Big Swell stunt window */
  isPeakWindow: boolean;
  /** True on the exact frame the Big Swell starts (for HUD alert) */
  justStarted: boolean;
  /** Extra tailwind speed/flow multiplier (1.0 normally, up to 1.15 during peak swell) */
  tailwindMultiplier: number;
  /** True if the once-per-swell PACIFIC BARREL slow-mo stunt is still available */
  barrelAvailable: boolean;
}

function smoothstep01(t: number): number {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  return smoothstep01((x - edge0) / (edge1 - edge0));
}

/**
 * PacificSwellEvent
 *
 * Signature coastal dynamic event exclusively for `pacifica_bowl`.
 * Periodically sends dramatic California Big-Wave Swell sets toward the shoreline,
 * coordinating:
 * - Smooth 0..1 `swellFactor` for Ocean Shader wave surge & Ocean Audio swell dynamics
 * - Onshore coastal tailwind boost (up to 1.15x flow/speed during peak swell)
 * - Once-per-swell `PACIFIC BARREL` stunt window (`isPeakWindow` / `consumeBarrelStunt()`)
 * - 140 GPU-rendered golden sunlit sea-spray & wind-mist particles sweeping
 *   shore-to-inland (-Z with gentle diagonal Pacific breeze) across the skatepark.
 *
 * Strictly active only for `pacifica_bowl`, completely hidden and zero-cost
 * (no idle GPU uploads or per-frame allocations) on all Munich skateparks.
 */
export class PacificSwellEvent {
  public static readonly INITIAL_DELAY_MIN_SEC = 28;
  public static readonly INITIAL_DELAY_MAX_SEC = 36;
  public static readonly REPEAT_INTERVAL_MIN_SEC = 68;
  public static readonly REPEAT_INTERVAL_MAX_SEC = 88;

  public static readonly RAMP_IN_SEC = 2.5;
  public static readonly PEAK_DURATION_SEC = 11.0;
  public static readonly RAMP_OUT_SEC = 2.5;
  public static readonly TOTAL_DURATION_SEC =
    PacificSwellEvent.RAMP_IN_SEC +
    PacificSwellEvent.PEAK_DURATION_SEC +
    PacificSwellEvent.RAMP_OUT_SEC;
  public static readonly PEAK_TAILWIND_MULTIPLIER = 1.15;

  public static readonly PARTICLE_COUNT = 140;
  private static readonly VOLUME_X_MIN = -32.0;
  private static readonly VOLUME_X_MAX = 32.0;
  private static readonly VOLUME_Z_MIN = -16.0;
  private static readonly VOLUME_Z_MAX = 26.0;
  private static readonly VOLUME_Y_MIN = 0.3;
  private static readonly VOLUME_Y_MAX = 6.5;
  private static readonly VOLUME_SPAN_X =
    PacificSwellEvent.VOLUME_X_MAX - PacificSwellEvent.VOLUME_X_MIN;
  private static readonly VOLUME_SPAN_Z =
    PacificSwellEvent.VOLUME_Z_MAX - PacificSwellEvent.VOLUME_Z_MIN;

  private readonly sprayGeometry: THREE.BufferGeometry;
  private readonly sprayMaterial: THREE.ShaderMaterial;
  private readonly sprayPoints: THREE.Points;
  private readonly positionAttr: THREE.BufferAttribute;

  private readonly positions: Float32Array;
  private readonly particleBaseY: Float32Array;
  private readonly particleSpeedZ: Float32Array;
  private readonly particleDriftX: Float32Array;
  private readonly particlePhases: Float32Array;

  private readonly uSwellOpacity = { value: 0.0 };
  private readonly uScale = { value: 580.0 };

  // Reused return struct so per-frame update performs zero heap allocations
  private readonly frameState: PacificSwellFrameState = {
    swellFactor: 0,
    isPeakWindow: false,
    justStarted: false,
    tailwindMultiplier: 1.0,
    barrelAvailable: false,
  };

  private enabled = false;
  private disposed = false;
  private swellActive = false;
  private isFirstSwell = true;
  private waitTimer = 0;
  private nextDelaySec = 32;
  private swellElapsed = 0;
  private gustClock = 0;
  private barrelConsumed = false;
  private pendingJustStarted = false;

  constructor(private scene: THREE.Scene) {
    const count = PacificSwellEvent.PARTICLE_COUNT;
    this.positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const baseAlphas = new Float32Array(count);

    this.particleBaseY = new Float32Array(count);
    this.particleSpeedZ = new Float32Array(count);
    this.particleDriftX = new Float32Array(count);
    this.particlePhases = new Float32Array(count);

    // Golden-sunlit coastal spray mixed with cool translucent seafoam mist
    const goldenSprayR = 1.0;
    const goldenSprayG = 0.87;
    const goldenSprayB = 0.66;
    const coolMistR = 0.86;
    const coolMistG = 0.96;
    const coolMistB = 0.98;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const x = this.randomRange(PacificSwellEvent.VOLUME_X_MIN, PacificSwellEvent.VOLUME_X_MAX);
      const y = this.randomRange(PacificSwellEvent.VOLUME_Y_MIN, PacificSwellEvent.VOLUME_Y_MAX);
      const z = this.randomRange(PacificSwellEvent.VOLUME_Z_MIN, PacificSwellEvent.VOLUME_Z_MAX);

      this.positions[i3] = x;
      this.positions[i3 + 1] = y;
      this.positions[i3 + 2] = z;

      this.particleBaseY[i] = y;
      // ~30% broader translucent sea-mist wisps, ~70% finer sunlit sea-spray motes
      const isMistWisp = i % 3 === 0;
      this.particleSpeedZ[i] = isMistWisp
        ? this.randomRange(6.2, 9.2)
        : this.randomRange(8.8, 13.8);
      // Gentle diagonal onshore Pacific breeze (+X drift as waves roll toward -Z)
      this.particleDriftX[i] = this.randomRange(1.5, 3.2);
      this.particlePhases[i] = Math.random() * Math.PI * 2;

      const warmMix = isMistWisp ? this.randomRange(0.35, 0.72) : this.randomRange(0.55, 0.96);
      colors[i3] = THREE.MathUtils.lerp(coolMistR, goldenSprayR, warmMix);
      colors[i3 + 1] = THREE.MathUtils.lerp(coolMistG, goldenSprayG, warmMix);
      colors[i3 + 2] = THREE.MathUtils.lerp(coolMistB, goldenSprayB, warmMix);

      sizes[i] = isMistWisp ? this.randomRange(1.15, 1.95) : this.randomRange(0.34, 0.68);
      baseAlphas[i] = isMistWisp ? this.randomRange(0.11, 0.19) : this.randomRange(0.22, 0.38);
    }

    this.sprayGeometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.sprayGeometry.setAttribute('position', this.positionAttr);
    this.sprayGeometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    this.sprayGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.sprayGeometry.setAttribute('aBaseAlpha', new THREE.BufferAttribute(baseAlphas, 1));

    this.sprayMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uScale: this.uScale,
        uSwellOpacity: this.uSwellOpacity,
      },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aBaseAlpha;

        uniform float uScale;
        uniform float uSwellOpacity;

        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float camDist = max(0.5, -mv.z);

          // Soft spatial fade near all 6 bounds of the skatepark spray volume so particles never pop
          float fadeX = smoothstep(-32.0, -27.2, position.x) * (1.0 - smoothstep(27.2, 32.0, position.x));
          float fadeZ = smoothstep(-16.0, -11.5, position.z) * (1.0 - smoothstep(21.5, 26.0, position.z));
          float fadeY = smoothstep(0.3, 1.05, position.y) * (1.0 - smoothstep(5.3, 6.5, position.y));
          float nearCamFade = smoothstep(0.5, 2.6, -mv.z);

          vColor = aColor;
          vAlpha = aBaseAlpha * uSwellOpacity * fadeX * fadeZ * fadeY * nearCamFade;

          gl_PointSize = clamp(aSize * uScale / camDist, 1.5, 88.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          if (vAlpha <= 0.002) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float r2 = dot(uv, uv) * 4.0;
          if (r2 > 1.0) discard;

          float mist = exp(-r2 * 3.4) * (1.0 - r2);
          float core = exp(-r2 * 9.0);
          vec3 col = mix(vColor, vec3(1.0, 0.95, 0.86), core * 0.35);
          gl_FragColor = vec4(col, mist * vAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.sprayPoints = new THREE.Points(this.sprayGeometry, this.sprayMaterial);
    this.sprayPoints.name = 'PacificSwellSeaSpray';
    this.sprayPoints.frustumCulled = false;
    this.sprayPoints.renderOrder = 4;
    this.sprayPoints.visible = false;
    this.scene.add(this.sprayPoints);

    this.nextDelaySec = this.randomRange(
      PacificSwellEvent.INITIAL_DELAY_MIN_SEC,
      PacificSwellEvent.INITIAL_DELAY_MAX_SEC
    );
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled === this.enabled) return;

    this.enabled = enabled;
    this.resetToInitialState();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isActive(): boolean {
    return this.swellActive;
  }

  /**
   * Immediately triggers a Big Swell event (useful for QA validation and testing).
   */
  public triggerSwellNow(): void {
    if (this.disposed) return;
    if (!this.enabled) {
      this.enabled = true;
    }
    this.startSwell(true);
  }

  /**
   * Marks the once-per-swell `PACIFIC BARREL` stunt as claimed so it triggers
   * at most once per Big Swell wave.
   */
  public consumeBarrelStunt(): boolean {
    if (this.disposed || !this.enabled || !this.swellActive || this.barrelConsumed) {
      return false;
    }
    const inPeakWindow =
      this.swellElapsed >= PacificSwellEvent.RAMP_IN_SEC &&
      this.swellElapsed < PacificSwellEvent.RAMP_IN_SEC + PacificSwellEvent.PEAK_DURATION_SEC;
    if (!inPeakWindow) {
      return false;
    }
    this.barrelConsumed = true;
    this.frameState.barrelAvailable = false;
    return true;
  }

  public update(dt: number, skaterPos: THREE.Vector3, isPacifica: boolean): PacificSwellFrameState {
    if (this.disposed || !this.enabled || !isPacifica) {
      if (this.swellActive || this.sprayPoints.visible || !this.isFirstSwell || this.waitTimer > 0) {
        this.resetToInitialState();
      }
      return this.setIdleFrameState();
    }

    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    let justStarted = false;

    if (!this.swellActive) {
      if (clampedDt > 0) {
        this.waitTimer += clampedDt;
        if (this.waitTimer >= this.nextDelaySec) {
          this.startSwell(false);
          justStarted = true;
        }
      }
      if (!this.swellActive) {
        this.sprayPoints.visible = false;
        return this.setIdleFrameState();
      }
    } else {
      if (this.pendingJustStarted) {
        justStarted = true;
        this.pendingJustStarted = false;
      }
      this.swellElapsed += clampedDt;
    }

    if (this.swellElapsed >= PacificSwellEvent.TOTAL_DURATION_SEC) {
      this.endSwell();
      return this.setIdleFrameState();
    }

    const rampInEnd = PacificSwellEvent.RAMP_IN_SEC;
    const peakEnd = rampInEnd + PacificSwellEvent.PEAK_DURATION_SEC;

    let swellFactor: number;
    let isPeakWindow = false;
    if (this.swellElapsed < rampInEnd) {
      swellFactor = smoothstep01(this.swellElapsed / rampInEnd);
    } else if (this.swellElapsed < peakEnd) {
      swellFactor = 1.0;
      isPeakWindow = true;
    } else {
      const outProgress = (this.swellElapsed - peakEnd) / PacificSwellEvent.RAMP_OUT_SEC;
      swellFactor = smoothstep01(1.0 - outProgress);
    }

    // Golden Coastal Sea-Spray & Wind-Mist GPU Points: zero idle GPU uploads when <= 0.01
    if (swellFactor <= 0.01) {
      this.sprayPoints.visible = false;
      this.uSwellOpacity.value = 0.0;
    } else if (swellFactor > 0.05 || this.sprayPoints.visible) {
      this.sprayPoints.visible = true;
      this.uSwellOpacity.value = smoothstepRange(0.03, 0.30, swellFactor);
      if (clampedDt > 0) {
        this.updateParticles(clampedDt, swellFactor, skaterPos);
      }
    }

    this.frameState.swellFactor = swellFactor;
    this.frameState.isPeakWindow = isPeakWindow;
    this.frameState.justStarted = justStarted;
    this.frameState.tailwindMultiplier =
      1.0 + (PacificSwellEvent.PEAK_TAILWIND_MULTIPLIER - 1.0) * swellFactor;
    this.frameState.barrelAvailable = isPeakWindow && !this.barrelConsumed;
    return this.frameState;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.swellActive = false;
    this.sprayPoints.visible = false;
    this.scene.remove(this.sprayPoints);
    this.sprayGeometry.dispose();
    this.sprayMaterial.dispose();
  }

  private startSwell(triggeredExternally: boolean): void {
    this.swellActive = true;
    this.isFirstSwell = false;
    this.waitTimer = 0;
    this.swellElapsed = 0;
    this.barrelConsumed = false;
    this.pendingJustStarted = triggeredExternally;
  }

  private endSwell(): void {
    this.swellActive = false;
    this.swellElapsed = 0;
    this.waitTimer = 0;
    this.barrelConsumed = false;
    this.pendingJustStarted = false;
    this.sprayPoints.visible = false;
    this.uSwellOpacity.value = 0.0;
    this.nextDelaySec = this.randomRange(
      PacificSwellEvent.REPEAT_INTERVAL_MIN_SEC,
      PacificSwellEvent.REPEAT_INTERVAL_MAX_SEC
    );
  }

  private resetToInitialState(): void {
    this.swellActive = false;
    this.isFirstSwell = true;
    this.waitTimer = 0;
    this.swellElapsed = 0;
    this.barrelConsumed = false;
    this.pendingJustStarted = false;
    this.sprayPoints.visible = false;
    this.uSwellOpacity.value = 0.0;
    this.nextDelaySec = this.randomRange(
      PacificSwellEvent.INITIAL_DELAY_MIN_SEC,
      PacificSwellEvent.INITIAL_DELAY_MAX_SEC
    );
    this.setIdleFrameState();
  }

  private setIdleFrameState(): PacificSwellFrameState {
    this.frameState.swellFactor = 0;
    this.frameState.isPeakWindow = false;
    this.frameState.justStarted = false;
    this.frameState.tailwindMultiplier = 1.0;
    this.frameState.barrelAvailable = false;
    return this.frameState;
  }

  private updateParticles(dt: number, swellFactor: number, skaterPos: THREE.Vector3): void {
    this.gustClock += dt;
    const windScale = 0.65 + 0.45 * swellFactor;
    const count = PacificSwellEvent.PARTICLE_COUNT;
    const sx = skaterPos.x;
    const sy = skaterPos.y;
    const sz = skaterPos.z;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const phase = this.particlePhases[i];
      const gustSin = Math.sin(this.gustClock * 1.45 + phase);
      const gustCos = Math.cos(this.gustClock * 0.95 + phase * 1.3);

      let x = this.positions[i3] + (this.particleDriftX[i] + gustCos * 0.65) * windScale * dt;
      let z = this.positions[i3 + 2] - this.particleSpeedZ[i] * windScale * dt;
      let y = this.particleBaseY[i] + gustSin * 0.42;

      // Subtle aerodynamic swirl if sea mist passes close to the skater
      const dx = x - sx;
      const dy = y - (sy + 0.9);
      const dz = z - sz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > 0.04 && dSq < 20.25) {
        const invDist = 1.0 / Math.sqrt(dSq);
        const eddy = (1.0 - dSq / 20.25) * 1.8 * dt;
        x += dx * invDist * eddy;
        y += 0.6 * eddy;
      }

      if (z < PacificSwellEvent.VOLUME_Z_MIN) {
        z += PacificSwellEvent.VOLUME_SPAN_Z;
      } else if (z > PacificSwellEvent.VOLUME_Z_MAX) {
        z -= PacificSwellEvent.VOLUME_SPAN_Z;
      }

      if (x > PacificSwellEvent.VOLUME_X_MAX) {
        x -= PacificSwellEvent.VOLUME_SPAN_X;
      } else if (x < PacificSwellEvent.VOLUME_X_MIN) {
        x += PacificSwellEvent.VOLUME_SPAN_X;
      }

      if (y < PacificSwellEvent.VOLUME_Y_MIN) {
        y = PacificSwellEvent.VOLUME_Y_MIN;
      } else if (y > PacificSwellEvent.VOLUME_Y_MAX) {
        y = PacificSwellEvent.VOLUME_Y_MAX;
      }

      this.positions[i3] = x;
      this.positions[i3 + 1] = y;
      this.positions[i3 + 2] = z;
    }

    this.positionAttr.needsUpdate = true;
  }

  private randomRange(min: number, max: number): number {
    return min + Math.random() * (max - min);
  }
}
