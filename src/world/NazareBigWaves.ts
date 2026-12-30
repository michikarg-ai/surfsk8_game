import * as THREE from 'three';
import { resolveAssetUrl } from '../utils/assetUrl';

export interface NazareBigWavesUpdateResult {
  justTriggeredLoopPad: boolean;
}

interface VideoArcSpec {
  radius: number;
  height: number;
  thetaStart: number;
  thetaLength: number;
  centerX: number;
  centerZ: number;
  bottomY: number;
  opacity: number;
  flipU: boolean;
  uOffset: number;
  renderOrder: number;
}

/**
 * NazareBigWaves
 *
 * Exclusive to `nazare_farol` (100% hidden & zero-cost on all other parks).
 * Renders:
 *  1. Seamless, feathered curved panoramic Atlantic Monster Wave video backdrop
 *     (`THREE.VideoTexture` from `textures/nazare_wave_loop.mp4`) mounted on wide
 *     open-ended `CylinderGeometry` cinema arcs offshore behind & beside
 *     Forte de São Miguel Arcanjo, blending smoothly into the 360° stormy Atlantic
 *     skybox and `Nazare_Ocean_Water` with zero hard edges.
 *  2. Glowing cyan "BACK TO TOP" Loop Pad at the Fortress Turnaround Plaza
 *     (`(-7.2, 0.03, 31.0)`) so players can endlessly bomb down Estrada do Farol.
 */
export class NazareBigWaves {
  public static readonly OCEAN_Y = -18.0;
  public static readonly LOOP_PAD_X = -7.2;
  public static readonly LOOP_PAD_Z = 31.0;
  public static readonly LOOP_PAD_Y = 0.03;
  public static readonly LOOP_PAD_RADIUS = 1.6;
  public static readonly LOOP_PAD_TRIGGER_RADIUS = 1.2;

  private static readonly VIDEO_ARC_SPECS: readonly VideoArcSpec[] = [
    // 1. Hero Main Monster Wave Arc — unobstructed colossal breaking wave right beside & behind Forte de São Miguel Arcanjo
    {
      radius: 126,
      height: 52,
      thetaStart: -0.80,
      thetaLength: 0.96,
      centerX: 0,
      centerZ: 24,
      bottomY: -6.5,
      opacity: 1.0,
      flipU: false,
      uOffset: 0.0,
      renderOrder: 1,
    },
    // 2. Secondary Outer Praia do Norte Swell Arc — continues live Atlantic surf along the seaward right flank
    {
      radius: 146,
      height: 50,
      thetaStart: -1.52,
      thetaLength: 0.90,
      centerX: 0,
      centerZ: 20,
      bottomY: -7.5,
      opacity: 0.85,
      flipU: true,
      uOffset: 0.0,
      renderOrder: 0,
    },
  ];

  private readonly rootGroup = new THREE.Group();
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly trackedTextures: THREE.Texture[] = [];

  // Video backdrop resources
  private readonly videoElement: HTMLVideoElement;
  private readonly videoTexture: THREE.VideoTexture;
  /** 0 until the video has delivered a picture, then fades in. Without a video the arcs stay invisible. */
  private readonly readyUniform = { value: 0 };
  private readonly nightUniform = { value: 0 };
  private gestureUnlockBound: (() => void) | null = null;

  // Back-to-Top Loop Pad at Fort Plaza
  private readonly loopPadGroup = new THREE.Group();
  private readonly loopPadOuterRing: THREE.Mesh;
  private readonly loopPadRiseRings: THREE.Mesh[] = [];
  private readonly loopPadSignMesh: THREE.Mesh;
  private loopPadCooldown = 0;

  private enabled = false;
  private disposed = false;
  private elapsed = 0;

  constructor(private scene: THREE.Scene) {
    this.rootGroup.name = 'NazareBigWavesRoot';
    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);

    // 1. Create hidden looping HTMLVideoElement + THREE.VideoTexture
    const video = document.createElement('video');
    video.src = resolveAssetUrl('textures/nazare_wave_loop.mp4');
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.playbackRate = 1.05;
    this.videoElement = video;

    const videoTex = this.trackTex(new THREE.VideoTexture(video));
    videoTex.colorSpace = THREE.SRGBColorSpace;
    videoTex.minFilter = THREE.LinearFilter;
    videoTex.magFilter = THREE.LinearFilter;
    videoTex.generateMipmaps = false;
    videoTex.wrapS = THREE.ClampToEdgeWrapping;
    videoTex.wrapT = THREE.ClampToEdgeWrapping;
    this.videoTexture = videoTex;

    // 2. Mount VideoTexture on curved panoramic cinema arcs, video sky keyed out
    for (let i = 0; i < NazareBigWaves.VIDEO_ARC_SPECS.length; i++) {
      const spec = NazareBigWaves.VIDEO_ARC_SPECS[i];
      const arcMesh = this.buildVideoWaveArc(spec, i);
      this.rootGroup.add(arcMesh);
    }

    // 3. Build Back-to-Top Loop Pad at the Fort Plaza
    const padSetup = this.buildLoopPad();
    this.loopPadOuterRing = padSetup.outerRing;
    this.loopPadSignMesh = padSetup.signMesh;
    this.loopPadGroup.name = 'Farol_LoopPad';
    this.rootGroup.add(this.loopPadGroup);
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.disposed ? null : this.videoElement;
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.rootGroup.visible = enabled;
    if (enabled) {
      this.loopPadCooldown = 0;
      this.tryPlayVideo();
    } else {
      this.unregisterGestureUnlock();
      if (!this.videoElement.paused) {
        this.videoElement.pause();
      }
    }
  }

  public setNight(isNight: boolean): void {
    this.nightUniform.value = isNight ? 1 : 0;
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
      if (!this.videoElement.paused) {
        this.videoElement.pause();
      }
      return result;
    }

    this.rootGroup.visible = true;
    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsed += clampedDt;

    if (this.videoElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      // Upload each of the 24 pictures per second once, not one per drawn frame
      // VideoTexture uploads by itself, once per picture of the video
      this.readyUniform.value = Math.min(1, this.readyUniform.value + clampedDt / 1.5);
    } else if (this.videoElement.error) {
      this.readyUniform.value = 0;
    }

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
    this.enabled = false;
    this.unregisterGestureUnlock();
    this.videoElement.pause();
    this.videoElement.removeAttribute('src');
    this.videoElement.load();
    this.rootGroup.visible = false;
    this.scene.remove(this.rootGroup);
    for (const g of this.trackedGeometries) g.dispose();
    for (const m of this.trackedMaterials) m.dispose();
    for (const t of this.trackedTextures) t.dispose();
    this.trackedGeometries.length = 0;
    this.trackedMaterials.length = 0;
    this.trackedTextures.length = 0;
  }

  private tryPlayVideo(): void {
    if (this.disposed || !this.enabled) return;
    this.videoElement.muted = true;
    const playPromise = this.videoElement.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          this.unregisterGestureUnlock();
        })
        .catch(() => {
          this.registerGestureUnlock();
        });
    }
  }

  private registerGestureUnlock(): void {
    if (this.gestureUnlockBound || this.disposed) return;
    const unlock = () => {
      this.unregisterGestureUnlock();
      if (this.enabled && !this.disposed && this.videoElement.paused) {
        this.videoElement.play().catch(() => {});
      }
    };
    this.gestureUnlockBound = unlock;
    window.addEventListener('pointerdown', unlock, { passive: true, once: true });
    window.addEventListener('keydown', unlock, { passive: true, once: true });
    window.addEventListener('touchstart', unlock, { passive: true, once: true });
  }

  private unregisterGestureUnlock(): void {
    if (!this.gestureUnlockBound) return;
    window.removeEventListener('pointerdown', this.gestureUnlockBound);
    window.removeEventListener('keydown', this.gestureUnlockBound);
    window.removeEventListener('touchstart', this.gestureUnlockBound);
    this.gestureUnlockBound = null;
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
   * Builds a gently curved open-ended cylindrical cinema arc displaying the looping
   * Nazaré monster wave video. Only the water is shown: the video's sky is keyed out per pixel, so no
   * straight edge remains wherever the camera is and whatever the sky behind looks like.
   */
  private buildVideoWaveArc(spec: VideoArcSpec, index: number): THREE.Mesh {
    const geo = this.trackGeo(
      new THREE.CylinderGeometry(
        spec.radius,
        spec.radius,
        spec.height,
        48,
        1,
        true,
        spec.thetaStart,
        spec.thetaLength
      )
    );

    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        fog: false,
        uniforms: {
          uVideoTex: { value: this.videoTexture },
          uOpacity: { value: spec.opacity },
          uFlipU: { value: spec.flipU ? 1.0 : 0.0 },
          uUOffset: { value: spec.uOffset },
          uReady: this.readyUniform,
          uNight: this.nightUniform,
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uVideoTex;
          uniform float uOpacity;
          uniform float uFlipU;
          uniform float uUOffset;
          uniform float uReady;
          uniform float uNight;
          varying vec2 vUv;

          void main() {
            // The swell sinks away towards both ends of the arc, so its silhouette is a hill of water
            float e = abs(vUv.x - 0.5) * 2.0;
            float v = vUv.y + 0.46 * e * e;
            float sampleU = clamp(mix(vUv.x, 1.0 - vUv.x, uFlipU) + uUOffset, 0.0, 1.0);
            vec3 col = texture2D(uVideoTex, vec2(sampleU, min(v, 0.995))).rgb;
            // three.js leaves video textures sRGB encoded in custom shaders: key on that, then decode
            float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = pow(col, vec3(2.2));

            // Cut the video's own sky out. It is a flat mid grey: foam is brighter, the wave face below
            // the crest is darker. What is neither stays invisible.
            float below = 1.0 - smoothstep(0.44, 0.56, v);
            float deep = 1.0 - smoothstep(0.20, 0.42, v);
            float foam = smoothstep(mix(0.700, 0.610, deep), mix(0.785, 0.740, deep), luma);
            foam *= 1.0 - smoothstep(0.70, 0.80, v);
            float face = below * (1.0 - smoothstep(0.52, 0.66, luma)) * 0.72;

            float ends = 1.0 - smoothstep(0.45, 0.96, e);
            float foot = smoothstep(0.02, 0.30, vUv.y) * smoothstep(0.06, 0.34, v);
            float alpha = max(foam, face) * ends * foot * uOpacity * uReady;
            if (alpha < 0.006) discard;

            // Day: cool Atlantic grade with some haze. Night: the same moonlit tint as the sky dome,
            // foam a touch brighter than the clouds behind it.
            vec3 day = col * mix(vec3(0.80, 0.92, 0.98), vec3(1.20, 1.18, 1.14), foam);
            day = mix(day, vec3(0.16, 0.21, 0.25), 0.15);
            vec3 night = day * mix(vec3(0.10, 0.19, 0.32), vec3(0.15, 0.22, 0.34), foam);
            gl_FragColor = vec4(mix(day, night, uNight), alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
      })
    );

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `Nazare_VideoWaveArc_${index}`;
    mesh.position.set(spec.centerX, spec.bottomY + spec.height * 0.5, spec.centerZ);
    mesh.renderOrder = spec.renderOrder;
    mesh.frustumCulled = false;
    return mesh;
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
