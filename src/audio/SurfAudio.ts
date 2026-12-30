import { SurfskateController } from '../physics/SurfskateController';
import { resolveAssetUrl } from '../utils/assetUrl';

/**
 * Procedural Web Audio synthesizer for urethane wheel roll on smooth concrete,
 * S-turn pump whoosh, Bert slide / lip snap urethane screech, coping grind sparks,
 * and THPS-style maneuver combo chimes.
 */
export class SurfAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rollGain: GainNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private slideGain: GainNode | null = null;
  private whiteNoise: AudioBuffer | null = null;
  private brownNoise: AudioBuffer | null = null;

  // 3-layer procedural surfskate physics audio nodes (roll hum, rail carve, urethane slide)
  private surfRollFilter: BiquadFilterNode | null = null;
  private surfRollGain: GainNode | null = null;
  private surfCarveFilter: BiquadFilterNode | null = null;
  private surfCarveGain: GainNode | null = null;
  private surfSlideFilter: BiquadFilterNode | null = null;
  private surfSlideGritOsc: OscillatorNode | null = null;
  private surfSlideGritFilter: BiquadFilterNode | null = null;
  private surfSlideGritGain: GainNode | null = null;
  private surfSlideGain: GainNode | null = null;
  private surfNodesReady = false;

  // Throttle resume attempts and gate redundant AudioParam automation events
  private lastResumeAttemptMs = 0;
  private surfLayersSilenced = true;
  private surfSlideSilenced = true;
  private legacyAudioSilenced = true;
  private lastLegacyRollFreq = -1;
  private lastLegacyRollGain = -1;
  private lastLegacySlideGain = -1;
  private lastSurfRollFreq = -1;
  private lastSurfRollGain = -1;
  private lastSurfCarveFreq = -1;
  private lastSurfCarveQ = -1;
  private lastSurfCarveGain = -1;
  private lastSurfSlideFreq = -1;
  private lastSurfGritFreq = -1;
  private lastSurfGritOscFreq = -1;
  private lastSurfSlideGain = -1;

  // Spatial Pacific ocean surf soundscape nodes (Pacifica Bowl only)
  private oceanBodyFilter: BiquadFilterNode | null = null;
  private oceanBodyGain: GainNode | null = null;
  private oceanFoamFilter: BiquadFilterNode | null = null;
  private oceanFoamGain: GainNode | null = null;
  private oceanNodesReady = false;
  private oceanSilenced = true;
  private oceanLfoPhase1 = 0.35; // ~0.11 Hz primary Pacific swell LFO
  private oceanLfoPhase2 = 1.85; // ~0.17 Hz incommensurate secondary swell LFO
  private lastOceanBodyFreq = -1;
  private lastOceanBodyGain = -1;
  private lastOceanFoamFreq = -1;
  private lastOceanFoamGain = -1;

  private isMuted = false;
  private isPaused = true;

  // High-energy background soundtrack playlist
  private playlist: string[] = [
    'audio/surfskate_anthem_1.mp3',
    'audio/surfskate_anthem_2.mp3',
    'audio/surfskate_anthem_3.mp3',
    'audio/Concrete_Waves.mp3',
    'audio/Four_Wheeled_Freedom.mp3',
    'audio/Sunlight_Underfoot.mp3',
  ];
  private trackTitles: string[] = [
    'Surfskate Anthem 1',
    'Surfskate Anthem 2',
    'Surfskate Anthem 3',
    'Concrete Waves',
    'Four Wheeled Freedom',
    'Sunlight Underfoot',
  ];
  private currentTrackIndex = Math.floor(Math.random() * this.playlist.length);
  private music: HTMLAudioElement | null = null;
  private garageMusic: HTMLAudioElement | null = null;
  private isGarageMode = true; // Starts in garage mode (LandingPage)
  private isMusicMuted = false;
  private musicVolume = 0.38;
  private garageVolume = 0.35;
  private duckTimer: number | null = null;

  public onTrackChange?: (trackIndex: number) => void;

  private resolveUrl(relPath: string): string {
    return resolveAssetUrl(relPath);
  }

  private getTrackUrl(index: number): string {
    const safeIndex = ((index % this.playlist.length) + this.playlist.length) % this.playlist.length;
    return this.resolveUrl(this.playlist[safeIndex]);
  }

  public initOnFirstGesture(): void {
    if (!this.garageMusic) {
      try {
        this.garageMusic = new Audio(this.resolveUrl('audio/garage_theme.mp3'));
        this.garageMusic.loop = true;
        this.garageMusic.volume = this.garageVolume;
        this.garageMusic.preload = 'auto';
      } catch {
        // Audio element not supported
      }
    }

    if (!this.music) {
      try {
        this.music = new Audio(this.getTrackUrl(this.currentTrackIndex));
        this.music.loop = false; // Alternating playlist: play next track on ended
        this.music.volume = this.musicVolume;
        this.music.preload = 'auto';

        this.music.addEventListener('ended', () => {
          this.playNextTrack();
        });
      } catch {
        // Audio element not supported
      }
    }

    // Play appropriate music on initial gesture depending on mode
    if (this.isGarageMode) {
      if (!this.isMusicMuted && !this.isMuted && this.garageMusic) {
        this.garageMusic.play().catch(() => {});
      }
    } else {
      if (!this.isPaused && !this.isMusicMuted && !this.isMuted && this.music) {
        this.music.play().catch(() => {});
      }
    }

    if (this.ctx) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isPaused ? 0.0 : 1.0;
      this.masterGain.connect(this.ctx.destination);

      // White noise buffer for airy swooshes (SNAP)
      this.whiteNoise = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
      const wn = this.whiteNoise.getChannelData(0);
      for (let i = 0; i < wn.length; i++) wn[i] = Math.random() * 2 - 1;

      // Pink/brown noise buffer for concrete urethane wheel roll & slide
      const bufferSize = this.ctx.sampleRate * 2;
      const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const out = noiseBuffer.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.04 * white) / 1.04;
        lastOut = out[i];
        out[i] *= 2.5;
      }
      this.brownNoise = noiseBuffer;

      // 1. Concrete Rolling Loop
      const rollSource = this.ctx.createBufferSource();
      rollSource.buffer = noiseBuffer;
      rollSource.loop = true;

      this.rollFilter = this.ctx.createBiquadFilter();
      this.rollFilter.type = 'bandpass';
      this.rollFilter.frequency.value = 180;
      this.rollFilter.Q.value = 1.4;

      this.rollGain = this.ctx.createGain();
      this.rollGain.gain.value = 0.0;

      rollSource.connect(this.rollFilter);
      this.rollFilter.connect(this.rollGain);
      this.rollGain.connect(this.masterGain);
      rollSource.start();

      // 2. Bert Slide / Lip Slash / Coping Grind Loop
      const slideSource = this.ctx.createBufferSource();
      slideSource.buffer = noiseBuffer;
      slideSource.loop = true;

      const slideFilter = this.ctx.createBiquadFilter();
      slideFilter.type = 'bandpass';
      slideFilter.frequency.value = 1350;
      slideFilter.Q.value = 2.5;

      this.slideGain = this.ctx.createGain();
      this.slideGain.gain.value = 0.0;

      slideSource.connect(slideFilter);
      slideFilter.connect(this.slideGain);
      this.slideGain.connect(this.masterGain);
      slideSource.start();

      this.ensureSurfskateNodes();
    } catch {
      // Web Audio not available or blocked
    }
  }

  public pause(): void {
    this.isPaused = true;
    if (this.duckTimer !== null) {
      window.clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
    if (this.music) {
      this.music.pause();
    }
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.rampSurfskateLayersToZero(now, 0.015);
    this.rampOceanToZero(now, 0.015);
    if (this.oceanBodyGain) {
      this.oceanBodyGain.gain.cancelScheduledValues(now);
      this.oceanBodyGain.gain.setValueAtTime(0, now);
      this.oceanBodyGain.gain.value = 0;
    }
    if (this.oceanFoamGain) {
      this.oceanFoamGain.gain.cancelScheduledValues(now);
      this.oceanFoamGain.gain.setValueAtTime(0, now);
      this.oceanFoamGain.gain.value = 0;
    }
    this.oceanSilenced = true;
    this.lastOceanBodyGain = 0;
    this.lastOceanFoamGain = 0;
    if (this.rollGain) {
      this.rollGain.gain.cancelScheduledValues(now);
      this.rollGain.gain.setValueAtTime(0, now);
      this.rollGain.gain.value = 0;
    }
    if (this.slideGain) {
      this.slideGain.gain.cancelScheduledValues(now);
      this.slideGain.gain.setValueAtTime(0, now);
      this.slideGain.gain.value = 0;
    }
    this.legacyAudioSilenced = true;
    this.lastLegacyRollGain = 0;
    this.lastLegacySlideGain = 0;
    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(0, now);
      this.masterGain.gain.value = 0;
    }
    if (this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  public playGarageMusic(): void {
    this.isGarageMode = true;
    if (this.music) {
      this.music.pause();
    }
    this.initOnFirstGesture();
    if (this.garageMusic) {
      this.garageMusic.volume = this.garageVolume;
      if (!this.isMusicMuted && !this.isMuted) {
        this.garageMusic.play().catch(() => {});
      }
    }
  }

  public stopGarageMusic(): void {
    this.isGarageMode = false;
    if (this.garageMusic) {
      this.garageMusic.pause();
    }
  }

  public resume(): void {
    this.isPaused = false;
    const startingFromGarage = this.isGarageMode;
    this.stopGarageMusic();
    this.initOnFirstGesture();
    if (startingFromGarage) {
      this.currentTrackIndex = Math.floor(Math.random() * this.playlist.length);
      if (this.music) {
        this.music.src = this.getTrackUrl(this.currentTrackIndex);
        this.music.currentTime = 0;
      }
      this.onTrackChange?.(this.currentTrackIndex);
    }
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(1.0, now);
      this.masterGain.gain.value = 1.0;
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.music) {
      this.music.volume = this.musicVolume;
      if (!this.isMusicMuted && !this.isMuted) {
        this.music.play().catch(() => {});
      }
    }
  }

  private tryAutoResume(): void {
    if (!this.ctx || this.ctx.state !== 'suspended' || this.isPaused || this.isMuted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastResumeAttemptMs < 1000) return;
    this.lastResumeAttemptMs = nowMs;
    this.ctx.resume().catch(() => {});
  }

  private setParamTarget(
    param: AudioParam,
    target: number,
    now: number,
    timeConstant: number,
    lastValue: number,
    eps: number
  ): number {
    if (Math.abs(target - lastValue) <= eps) {
      return lastValue;
    }
    param.setTargetAtTime(target, now, timeConstant);
    return target;
  }

  public update(ctrl: SurfskateController): void {
    if (!this.ctx || !this.rollGain || !this.rollFilter || !this.slideGain || this.isMuted || this.isPaused) return;

    if (this.ctx.state !== 'running') {
      this.tryAutoResume();
      return;
    }
    if (this.masterGain && this.masterGain.gain.value < 0.5) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setValueAtTime(1.0, this.ctx.currentTime);
    }

    const now = this.ctx.currentTime;
    const groundedFactor = ctrl.isGrounded ? 1.0 : 0.0;
    const speedNorm = Math.min(1.0, ctrl.speed / 12.0);
    const carveBoost = 1.0 + Math.abs(ctrl.leanAngle) * 0.9;

    const targetRollFreq = 110 + speedNorm * 290 * carveBoost;
    const targetRollGain = groundedFactor * speedNorm * 0.14;
    const targetSlideGain = ctrl.isGrinding ? 0.22 : ctrl.sprayIntensity * 0.18;

    this.lastLegacyRollFreq = this.setParamTarget(
      this.rollFilter.frequency,
      targetRollFreq,
      now,
      0.05,
      this.lastLegacyRollFreq,
      1.0
    );
    this.lastLegacyRollGain = this.setParamTarget(
      this.rollGain.gain,
      targetRollGain,
      now,
      0.05,
      this.lastLegacyRollGain,
      0.002
    );
    this.lastLegacySlideGain = this.setParamTarget(
      this.slideGain.gain,
      targetSlideGain,
      now,
      0.04,
      this.lastLegacySlideGain,
      0.002
    );
    this.legacyAudioSilenced = targetRollGain <= 0.001 && targetSlideGain <= 0.001;
  }

  private ensureSurfskateNodes(): boolean {
    if (this.surfNodesReady) return true;
    if (!this.ctx || !this.masterGain) return false;

    const ctx = this.ctx;
    if (!this.whiteNoise) {
      this.whiteNoise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const wn = this.whiteNoise.getChannelData(0);
      for (let i = 0; i < wn.length; i++) wn[i] = Math.random() * 2 - 1;
    }
    if (!this.brownNoise) {
      const bufferSize = ctx.sampleRate * 2;
      this.brownNoise = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = this.brownNoise.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.04 * white) / 1.04;
        lastOut = out[i];
        out[i] *= 2.5;
      }
    }

    // 1. Subtle Concrete Roll Hum (lowpass-filtered brown/pink noise bed)
    const rollSource = ctx.createBufferSource();
    rollSource.buffer = this.brownNoise;
    rollSource.loop = true;

    this.surfRollFilter = ctx.createBiquadFilter();
    this.surfRollFilter.type = 'lowpass';
    this.surfRollFilter.frequency.value = 110;
    this.surfRollFilter.Q.value = 0.75;

    this.surfRollGain = ctx.createGain();
    this.surfRollGain.gain.value = 0.0;

    rollSource.connect(this.surfRollFilter);
    this.surfRollFilter.connect(this.surfRollGain);
    this.surfRollGain.connect(this.masterGain);
    rollSource.start(0, 0.13);

    // 2. Urethane Rail-Grip Carve Sound (~450-1100 Hz bandpass)
    const carveSource = ctx.createBufferSource();
    carveSource.buffer = this.whiteNoise;
    carveSource.loop = true;

    this.surfCarveFilter = ctx.createBiquadFilter();
    this.surfCarveFilter.type = 'bandpass';
    this.surfCarveFilter.frequency.value = 480;
    this.surfCarveFilter.Q.value = 2.1;

    this.surfCarveGain = ctx.createGain();
    this.surfCarveGain.gain.value = 0.0;

    carveSource.connect(this.surfCarveFilter);
    this.surfCarveFilter.connect(this.surfCarveGain);
    this.surfCarveGain.connect(this.masterGain);
    carveSource.start(0, 0.37);

    // 3. Urethane Slide Screech (~1200-2400 Hz resonant bandpass + gritty harmonic texture)
    const slideSource = ctx.createBufferSource();
    slideSource.buffer = this.whiteNoise;
    slideSource.loop = true;

    this.surfSlideFilter = ctx.createBiquadFilter();
    this.surfSlideFilter.type = 'bandpass';
    this.surfSlideFilter.frequency.value = 1450;
    this.surfSlideFilter.Q.value = 4.2;

    this.surfSlideGain = ctx.createGain();
    this.surfSlideGain.gain.value = 0.0;

    slideSource.connect(this.surfSlideFilter);
    this.surfSlideFilter.connect(this.surfSlideGain);
    this.surfSlideGain.connect(this.masterGain);
    slideSource.start(0, 0.91);

    this.surfSlideGritOsc = ctx.createOscillator();
    this.surfSlideGritOsc.type = 'sawtooth';
    this.surfSlideGritOsc.frequency.value = 240;

    this.surfSlideGritFilter = ctx.createBiquadFilter();
    this.surfSlideGritFilter.type = 'bandpass';
    this.surfSlideGritFilter.frequency.value = 1550;
    this.surfSlideGritFilter.Q.value = 3.0;

    this.surfSlideGritGain = ctx.createGain();
    this.surfSlideGritGain.gain.value = 0.18;

    this.surfSlideGritOsc.connect(this.surfSlideGritFilter);
    this.surfSlideGritFilter.connect(this.surfSlideGritGain);
    this.surfSlideGritGain.connect(this.surfSlideGain);
    this.surfSlideGritOsc.start();

    this.surfNodesReady = true;
    return true;
  }

  private rampSurfskateLayersToZero(now: number, timeConstant: number): void {
    if (this.surfLayersSilenced || !this.ctx || this.ctx.state !== 'running') return;
    if (this.surfRollGain) {
      this.surfRollGain.gain.setTargetAtTime(0, now, timeConstant);
    }
    if (this.surfCarveGain) {
      this.surfCarveGain.gain.setTargetAtTime(0, now, timeConstant);
    }
    if (this.surfSlideGain && !this.surfSlideSilenced) {
      this.surfSlideGain.gain.setTargetAtTime(0, now, timeConstant);
    }
    this.surfLayersSilenced = true;
    this.surfSlideSilenced = true;
    this.lastSurfRollGain = 0;
    this.lastSurfCarveGain = 0;
    this.lastSurfSlideGain = 0;
  }

  /**
   * Continuous 3-layer procedural WebAudio surfskate physics soundscape:
   *  1. Subtle warm lowpass concrete roll hum
   *  2. Urethane rail-grip carve hiss (~450-1100 Hz)
   *  3. Resonant urethane slide screech (~1200-2400 Hz + harmonic grit)
   */
  public updateSurfskateAudio(
    speed: number,
    leanAbs: number,
    isGrounded: boolean,
    isSliding: boolean,
    railDrift: number
  ): void {
    if (!this.ctx || !this.masterGain) return;
    if (!this.ensureSurfskateNodes()) return;

    if (this.ctx.state !== 'running') {
      this.tryAutoResume();
      return;
    }

    const now = this.ctx.currentTime;

    if (this.isMuted || this.isPaused) {
      this.rampSurfskateLayersToZero(now, 0.02);
      return;
    }

    if (this.masterGain.gain.value < 0.5) {
      this.masterGain.gain.setTargetAtTime(1.0, now, 0.02);
    }

    const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
    const safeLean = Number.isFinite(leanAbs) ? Math.max(0, leanAbs) : 0;
    const safeDrift = Number.isFinite(railDrift) ? Math.max(0, railDrift) : 0;

    if (!isGrounded || safeSpeed < 0.3) {
      this.rampSurfskateLayersToZero(now, 0.025);
      return;
    }

    this.surfLayersSilenced = false;

    const speedNorm = Math.min(1, Math.max(0, (safeSpeed - 0.3) / 9.2));
    const leanNorm = Math.min(1, safeLean / 0.7);
    const driftNorm = Math.min(1, safeDrift);

    // 1. Subtle Concrete Roll Hum
    if (this.surfRollFilter && this.surfRollGain) {
      const rollFreq = 95 + speedNorm * 230 + leanNorm * 45;
      const rollTarget = 0.016 + speedNorm * 0.055;
      this.lastSurfRollFreq = this.setParamTarget(
        this.surfRollFilter.frequency,
        rollFreq,
        now,
        0.055,
        this.lastSurfRollFreq,
        1.0
      );
      this.lastSurfRollGain = this.setParamTarget(
        this.surfRollGain.gain,
        rollTarget,
        now,
        0.05,
        this.lastSurfRollGain,
        0.001
      );
    }

    // 2. Urethane Rail-Grip Carve Sound
    if (this.surfCarveFilter && this.surfCarveGain) {
      const carveLoad = Math.min(1, leanNorm * 0.78 + driftNorm * 0.42);
      const carveFreq = 450 + carveLoad * 520 + speedNorm * 130;
      const carveQ = 1.8 + driftNorm * 1.1;
      const carveTarget = speedNorm * Math.pow(carveLoad, 1.35) * 0.11;
      this.lastSurfCarveFreq = this.setParamTarget(
        this.surfCarveFilter.frequency,
        carveFreq,
        now,
        0.05,
        this.lastSurfCarveFreq,
        1.5
      );
      this.lastSurfCarveQ = this.setParamTarget(
        this.surfCarveFilter.Q,
        carveQ,
        now,
        0.05,
        this.lastSurfCarveQ,
        0.02
      );
      this.lastSurfCarveGain = this.setParamTarget(
        this.surfCarveGain.gain,
        carveTarget,
        now,
        0.045,
        this.lastSurfCarveGain,
        0.001
      );
    }

    // 3. Urethane Slide Screech (Bert Slide / Layback / Snap)
    if (this.surfSlideFilter && this.surfSlideGain && this.surfSlideGritOsc && this.surfSlideGritFilter) {
      if (isSliding) {
        this.surfSlideSilenced = false;
        const slideEnergy = Math.min(1, 0.45 + speedNorm * 0.4 + driftNorm * 0.35);
        const slideFreq = Math.min(2400, 1250 + speedNorm * 750 + driftNorm * 380);
        const gritOscFreq = 210 + speedNorm * 130 + leanNorm * 40;
        this.lastSurfSlideFreq = this.setParamTarget(
          this.surfSlideFilter.frequency,
          slideFreq,
          now,
          0.03,
          this.lastSurfSlideFreq,
          2.0
        );
        this.lastSurfGritFreq = this.setParamTarget(
          this.surfSlideGritFilter.frequency,
          Math.min(2400, slideFreq * 1.05),
          now,
          0.03,
          this.lastSurfGritFreq,
          2.0
        );
        this.lastSurfGritOscFreq = this.setParamTarget(
          this.surfSlideGritOsc.frequency,
          gritOscFreq,
          now,
          0.04,
          this.lastSurfGritOscFreq,
          1.0
        );
        this.lastSurfSlideGain = this.setParamTarget(
          this.surfSlideGain.gain,
          slideEnergy * 0.16,
          now,
          0.015,
          this.lastSurfSlideGain,
          0.001
        );
      } else if (!this.surfSlideSilenced) {
        // ~80ms smooth fade-out when slide ends
        this.surfSlideSilenced = true;
        this.lastSurfSlideGain = 0;
        this.surfSlideGain.gain.setTargetAtTime(0, now, 0.025);
      }
    }
  }

  /**
   * Immediately ramps all continuous roll/carve/slide and ocean ambience gains smoothly to 0
   * (used for pause, landing page, or summary modal transitions).
   */
  public stopSurfskateAudio(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (this.surfLayersSilenced && this.legacyAudioSilenced && this.oceanSilenced) return;
    const now = this.ctx.currentTime;
    this.rampSurfskateLayersToZero(now, 0.015);
    this.rampOceanToZero(now, 0.025);
    if (!this.legacyAudioSilenced) {
      if (this.rollGain) {
        this.rollGain.gain.setTargetAtTime(0, now, 0.015);
      }
      if (this.slideGain) {
        this.slideGain.gain.setTargetAtTime(0, now, 0.015);
      }
      this.legacyAudioSilenced = true;
      this.lastLegacyRollGain = 0;
      this.lastLegacySlideGain = 0;
    }
  }

  /**
   * Tactile rail-switch / wall-pump whoosh-snap (~160-220ms):
   * sweeping bandpass noise + warm subtle low-mid board-compression thump.
   */
  public playPumpWhoosh(intensity = 0.8, isWallPump = false): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (!this.whiteNoise) {
      this.whiteNoise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const wn = this.whiteNoise.getChannelData(0);
      for (let i = 0; i < wn.length; i++) wn[i] = Math.random() * 2 - 1;
    }

    const now = ctx.currentTime;
    const master = this.masterGain;
    const amp = Number.isFinite(intensity) ? Math.min(1.25, Math.max(0.2, intensity)) : 0.8;
    const dur = isWallPump ? 0.215 : 0.165;

    // 1. Sweeping bandpass noise whoosh-snap
    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = isWallPump ? 1.9 : 1.6;
    bp.frequency.setValueAtTime(isWallPump ? 420 : 380, now);
    bp.frequency.exponentialRampToValueAtTime(isWallPump ? 2200 : 1550, now + dur * 0.35);
    bp.frequency.exponentialRampToValueAtTime(isWallPump ? 780 : 680, now + dur);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime((isWallPump ? 0.22 : 0.17) * amp, now + 0.022);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(master);
    src.start(now, Math.random() * 1.0);
    src.stop(now + dur + 0.02);

    // 2. Warm subtle low-mid thump
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(isWallPump ? 135 : 155, now);
    thump.frequency.exponentialRampToValueAtTime(isWallPump ? 54 : 78, now + dur * 0.72);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.exponentialRampToValueAtTime((isWallPump ? 0.24 : 0.16) * amp, now + 0.012);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.8);

    thump.connect(thumpGain);
    thumpGain.connect(master);
    thump.start(now);
    thump.stop(now + dur * 0.85);
  }

  /**
   * Subtle procedural shoe-on-concrete kick-push scuff + urethane wheel roll-off (~190ms),
   * triggered when the pushing back foot contacts the concrete.
   */
  public playKickPush(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (!this.whiteNoise) {
      this.whiteNoise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const wn = this.whiteNoise.getChannelData(0);
      for (let i = 0; i < wn.length; i++) wn[i] = Math.random() * 2 - 1;
    }
    if (!this.brownNoise) {
      const bufferSize = ctx.sampleRate * 2;
      this.brownNoise = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = this.brownNoise.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.04 * white) / 1.04;
        lastOut = out[i];
        out[i] *= 2.5;
      }
    }

    const now = ctx.currentTime;
    const master = this.masterGain;

    // 1. Crisp rubber-sole scuff on concrete (~135ms bandpass noise sweep)
    const scuff = ctx.createBufferSource();
    scuff.buffer = this.whiteNoise;
    const scuffBp = ctx.createBiquadFilter();
    scuffBp.type = 'bandpass';
    scuffBp.Q.value = 1.8;
    scuffBp.frequency.setValueAtTime(1050, now);
    scuffBp.frequency.exponentialRampToValueAtTime(520, now + 0.135);

    const scuffGain = ctx.createGain();
    scuffGain.gain.setValueAtTime(0.0001, now);
    scuffGain.gain.exponentialRampToValueAtTime(0.14, now + 0.018);
    scuffGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    scuff.connect(scuffBp);
    scuffBp.connect(scuffGain);
    scuffGain.connect(master);
    scuff.start(now, Math.random() * 0.9);
    scuff.stop(now + 0.155);

    // 2. Soft shoe-plant concrete thud (~85ms)
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(112, now);
    thud.frequency.exponentialRampToValueAtTime(46, now + 0.08);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.exponentialRampToValueAtTime(0.15, now + 0.01);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

    thud.connect(thudGain);
    thudGain.connect(master);
    thud.start(now);
    thud.stop(now + 0.095);

    // 3. Brief urethane wheel roll-off swell (~190ms)
    const roll = ctx.createBufferSource();
    roll.buffer = this.brownNoise;
    const rollLp = ctx.createBiquadFilter();
    rollLp.type = 'lowpass';
    rollLp.frequency.setValueAtTime(140, now + 0.015);
    rollLp.frequency.exponentialRampToValueAtTime(340, now + 0.19);

    const rollGain = ctx.createGain();
    rollGain.gain.setValueAtTime(0.0001, now + 0.015);
    rollGain.gain.exponentialRampToValueAtTime(0.09, now + 0.07);
    rollGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.20);

    roll.connect(rollLp);
    rollLp.connect(rollGain);
    rollGain.connect(master);
    roll.start(now + 0.015, Math.random() * 0.8);
    roll.stop(now + 0.215);
  }

  public playManeuverChime(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.16);

    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  /**
   * Airy surf "swoosh" for the SNAP: band-passed white noise whose centre frequency sweeps
   * up and back down (like a board carving through the lip), layered with a soft low
   * "whoomp" of moving air and a short urethane-on-concrete hiss. No tonal beeps.
   */
  public playSnapSwoosh(perfect = false): void {
    this.duckMusic(0.95);
    if (!this.ctx || !this.whiteNoise || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const now = ctx.currentTime;
    const dur = perfect ? 0.95 : 0.8; // stretched to match the slow-motion moment

    // 1. Main swoosh: band-pass sweep 350 Hz -> 2.4 kHz -> 600 Hz
    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(350, now);
    bp.frequency.exponentialRampToValueAtTime(2400, now + dur * 0.35);
    bp.frequency.exponentialRampToValueAtTime(600, now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.32, now + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    // Gentle stereo movement (left -> right) if supported
    let tail: AudioNode = g;
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(-0.6, now);
      pan.pan.linearRampToValueAtTime(0.6, now + dur);
      g.connect(pan);
      tail = pan;
    }
    src.connect(bp);
    bp.connect(g);
    tail.connect(master);
    src.start(now);
    src.stop(now + dur + 0.05);

    // 2. Low "whoomp" of displaced air
    const air = ctx.createBufferSource();
    air.buffer = this.whiteNoise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(220, now);
    lp.frequency.exponentialRampToValueAtTime(120, now + dur * 0.8);
    const ag = ctx.createGain();
    ag.gain.setValueAtTime(0.0001, now);
    ag.gain.exponentialRampToValueAtTime(0.45, now + dur * 0.25);
    ag.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.85);
    air.connect(lp);
    lp.connect(ag);
    ag.connect(master);
    air.start(now, 0.5);
    air.stop(now + dur);

    // 3. Short urethane hiss as the wheels bite and release
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.whiteNoise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3800;
    const hg = ctx.createGain();
    const t0 = now + dur * 0.22;
    hg.gain.setValueAtTime(0.0001, now);
    hg.gain.setValueAtTime(0.0001, t0);
    hg.gain.exponentialRampToValueAtTime(perfect ? 0.09 : 0.06, t0 + 0.05);
    hg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
    hiss.connect(hp);
    hp.connect(hg);
    hg.connect(master);
    hiss.start(now, 1.0);
    hiss.stop(t0 + 0.35);
  }

  /**
   * Big cinematic trick "SWOOSH" for every scoring trick (SNAP, LAYBACK, BERTSLIDE, FS REVERSE 360).
   * Built purely from filtered noise (no beeps):
   *  1. a rising suck-in whoosh (like air being pulled in before the move),
   *  2. the main release sweep flying across the stereo field,
   *  3. a deep sub "boom" of displaced air,
   *  4. a long airy shimmer tail through a feedback delay (cheap reverb).
   * Each trick gets its own pitch/length/pan character.
   */
  public playTrickSwoosh(
    trick: 'SNAP' | 'LAYBACK' | 'BERTSLIDE' | 'REVERSE360' | 'INDYGRAB',
    perfect = false
  ): void {
    this.duckMusic(1.2);
    if (!this.ctx || !this.whiteNoise || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const now = ctx.currentTime;

    const profile = {
      SNAP: { pre: 0.18, main: 0.75, top: 2600, low: 420, pan: 1, boom: 70 },
      LAYBACK: { pre: 0.28, main: 1.05, top: 1900, low: 300, pan: -1, boom: 55 },
      BERTSLIDE: { pre: 0.22, main: 0.95, top: 3200, low: 520, pan: 1, boom: 60 },
      REVERSE360: { pre: 0.3, main: 1.2, top: 2800, low: 350, pan: -1, boom: 50 },
      INDYGRAB: { pre: 0.14, main: 1.15, top: 3400, low: 340, pan: 0, boom: 75 },
    }[trick];
    const vol = perfect ? 1.0 : 0.85;
    const tHit = now + profile.pre;

    // Shared "room": feedback delay with low-pass damping for the airy tail
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.11;
    const fb = ctx.createGain();
    fb.gain.value = 0.42;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2600;
    wet.connect(delay);
    delay.connect(damp);
    damp.connect(fb);
    fb.connect(delay);
    damp.connect(master);

    const panNode = (from: number, to: number, t0: number, t1: number): AudioNode | null => {
      if (typeof ctx.createStereoPanner !== 'function') return null;
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(from, t0);
      p.pan.linearRampToValueAtTime(to, t1);
      return p;
    };

    const noiseVoice = (
      filterType: BiquadFilterType,
      q: number,
      freqs: [number, number][],
      gains: [number, number][],
      start: number,
      stop: number,
      pan: AudioNode | null,
      sendWet = true
    ): void => {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoise;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.Q.value = q;
      f.frequency.setValueAtTime(freqs[0][0], start);
      for (let i = 1; i < freqs.length; i++) f.frequency.exponentialRampToValueAtTime(freqs[i][0], freqs[i][1]);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      for (const [v, t] of gains) g.gain.exponentialRampToValueAtTime(Math.max(0.0001, v * vol), t);
      src.connect(f);
      f.connect(g);
      const out: AudioNode = pan ? (g.connect(pan), pan) : g;
      out.connect(master);
      if (sendWet) out.connect(wet);
      src.start(start, Math.random() * 1.0);
      src.stop(stop + 0.05);
    };

    // 1. Suck-in: rising band-pass noise into the hit
    noiseVoice(
      'bandpass',
      1.4,
      [[180, now], [profile.top * 0.8, tHit]],
      [[0.22, tHit - 0.02], [0.0001, tHit + 0.06]],
      now,
      tHit + 0.08,
      panNode(-0.8 * profile.pan, 0, now, tHit)
    );

    // 2. Main release sweep: loud, wide, flying across the stereo field
    const mainEnd = tHit + profile.main;
    noiseVoice(
      'bandpass',
      0.9,
      [[profile.top, tHit], [profile.low, mainEnd]],
      [[0.5, tHit + 0.04], [0.18, tHit + profile.main * 0.45], [0.0001, mainEnd]],
      tHit,
      mainEnd,
      panNode(0, 0.9 * profile.pan, tHit, mainEnd)
    );
    // Layered low body of the swoosh
    noiseVoice(
      'lowpass',
      0.7,
      [[900, tHit], [160, mainEnd]],
      [[0.38, tHit + 0.05], [0.0001, tHit + profile.main * 0.8]],
      tHit,
      mainEnd,
      null
    );

    // 3. Deep sub boom of displaced air (very low sine, felt more than heard)
    const boom = ctx.createOscillator();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(profile.boom * 2, tHit);
    boom.frequency.exponentialRampToValueAtTime(profile.boom * 0.6, tHit + 0.45);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, tHit);
    bg.gain.exponentialRampToValueAtTime(0.55 * vol, tHit + 0.02);
    bg.gain.exponentialRampToValueAtTime(0.0001, tHit + 0.55);
    boom.connect(bg);
    bg.connect(master);
    boom.start(tHit);
    boom.stop(tHit + 0.6);

    // 4. Airy shimmer / urethane spray tail
    noiseVoice(
      'highpass',
      0.5,
      [[4200, tHit], [6500, mainEnd + 0.3]],
      [[perfect ? 0.11 : 0.08, tHit + 0.08], [0.0001, mainEnd + 0.3]],
      tHit,
      mainEnd + 0.3,
      panNode(0.5 * profile.pan, -0.5 * profile.pan, tHit, mainEnd + 0.3)
    );

    // Tear down the delay network once everything has rung out
    window.setTimeout(() => {
      try {
        fb.disconnect();
        damp.disconnect();
      } catch {
        /* already gone */
      }
    }, (profile.pre + profile.main + 2.5) * 1000);
  }

  private duckMusic(durationSec = 1.1): void {
    if (!this.music || this.isMusicMuted || this.isPaused) return;
    if (this.duckTimer !== null) {
      window.clearTimeout(this.duckTimer);
    }
    this.music.volume = this.musicVolume * 0.55;
    this.duckTimer = window.setTimeout(() => {
      if (this.music && !this.isMusicMuted) {
        this.music.volume = this.musicVolume;
      }
      this.duckTimer = null;
    }, durationSec * 1000);
  }

  public toggleMusic(): boolean {
    this.isMusicMuted = !this.isMusicMuted;
    if (this.isGarageMode) {
      if (this.garageMusic) {
        if (this.isMusicMuted) {
          this.garageMusic.pause();
        } else {
          this.garageMusic.play().catch(() => {});
        }
      }
    } else {
      if (this.music) {
        if (this.isMusicMuted) {
          this.music.pause();
        } else if (!this.isPaused) {
          this.music.play().catch(() => {});
        }
      }
    }
    return !this.isMusicMuted;
  }

  public playNextTrack(): void {
    this.currentTrackIndex = (this.currentTrackIndex + 1) % this.playlist.length;
    if (this.music) {
      this.music.src = this.getTrackUrl(this.currentTrackIndex);
      this.music.currentTime = 0;
      if (!this.isGarageMode && !this.isPaused && !this.isMusicMuted && !this.isMuted) {
        this.music.play().catch(() => {});
      }
    }
    this.onTrackChange?.(this.currentTrackIndex);
  }

  public handleVisibilityChange(visible: boolean): void {
    if (!visible) {
      if (this.garageMusic) this.garageMusic.pause();
      if (this.music) this.music.pause();
    } else {
      if (!this.isMusicMuted && !this.isMuted) {
        if (this.isGarageMode) {
          this.garageMusic?.play().catch(() => {});
        } else if (!this.isPaused) {
          this.music?.play().catch(() => {});
        }
      }
    }
  }

  public get trackInfo(): { current: number; total: number; currentSrc: string; currentTitle: string } {
    return {
      current: this.currentTrackIndex + 1,
      total: this.playlist.length,
      currentSrc: this.getTrackUrl(this.currentTrackIndex),
      currentTitle: this.trackTitles[this.currentTrackIndex] || `Track ${this.currentTrackIndex + 1}`,
    };
  }

  public get isMusicActive(): boolean {
    return !this.isMusicMuted;
  }

  /**
   * Rewarding Munich pretzel pickup sound:
   * Single pretzel: bright rising bell chime (D5 -> A5).
   * All 5 collected: triumphant Bavarian victory arpeggio fanfare (C5 -> E5 -> G5 -> C6).
   */
  /**
   * Sound of wiping out / falling off the skateboard:
   * Low concrete impact thud + harsh wheel bite / slide screech.
   */
  public playBailSound(): void {
    this.duckMusic(1.1);
    if (!this.ctx || !this.whiteNoise || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const now = ctx.currentTime;

    // 1. Heavy low impact "THUD" (falling onto ground)
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.28);
    oscGain.gain.setValueAtTime(0.42, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(oscGain);
    oscGain.connect(master);
    osc.start(now);
    osc.stop(now + 0.33);

    // 2. Concrete slide & wheel-bite scrape (white noise through resonant bandpass)
    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 2.5;
    bp.frequency.setValueAtTime(1400, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.42);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.35, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    src.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(master);
    src.start(now);
    src.stop(now + 0.49);
  }

  public playPretzelPickup(isAllCollected = false): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const master = this.masterGain;

    const notes = isAllCollected
      ? [523.25, 659.25, 783.99, 1046.5] // C5, E5, G5, C6
      : [587.33, 880.0];                 // D5, A5 bell chime

    const noteStep = isAllCollected ? 0.09 : 0.07;
    const duration = isAllCollected ? 0.45 : 0.28;

    notes.forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      const t0 = now + idx * noteStep;

      osc.type = isAllCollected ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(isAllCollected ? 0.22 : 0.16, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      osc.connect(gain);
      gain.connect(master);

      osc.start(t0);
      osc.stop(t0 + duration + 0.05);
    });
  }

  /**
   * Heavy commercial twin-engine passenger jet flyover sound effect for the Airport Skatepark.
   * Procedural Web Audio synthesis featuring:
   * - Resonant lowpass-filtered aerodynamic jet roar & air displacement with Doppler sweep (950 Hz -> 220 Hz)
   * - Dual-oscillator harmonic turbine blade whine with characteristic Doppler pitch drop (265 Hz -> 165 Hz)
   * - Sub-bass engine rumble (38 - 62 Hz)
   * - Smooth stereo panning across the airspace and background music ducking
   */
  public playJetFlyover(durationSec = 12): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const master = this.masterGain;
    const now = ctx.currentTime;
    const end = now + durationSec;
    const tPeak = now + durationSec * 0.42; // Closest Point of Approach (CPA)

    this.duckMusic(durationSec);

    // Dynamic stereo panning across the airspace
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(-0.85, now);
      panner.pan.linearRampToValueAtTime(0.85, end);
    }
    const sfxOut: AudioNode = panner ? (panner.connect(master), panner) : master;

    // 1. Aerodynamic exhaust roar & air displacement (Filtered noise)
    let noiseBuf = this.whiteNoise;
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.Q.value = 1.6;
    // Doppler shift: higher approach cutoff, steep drop after CPA, deep rumble tail
    noiseFilter.frequency.setValueAtTime(950, now);
    noiseFilter.frequency.setValueAtTime(920, tPeak - 0.5);
    noiseFilter.frequency.exponentialRampToValueAtTime(220, end);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.46, tPeak);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, end);

    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(sfxOut);

    noiseSrc.start(now);
    noiseSrc.stop(end + 0.1);

    // 2. Twin-engine turbine compressor blade whines (Doppler-shifted oscillators)
    // Fundamental whine (~265 Hz -> ~165 Hz)
    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(265, now);
    osc1.frequency.setValueAtTime(255, tPeak - 0.4);
    osc1.frequency.exponentialRampToValueAtTime(165, end);

    const osc1Filter = ctx.createBiquadFilter();
    osc1Filter.type = 'bandpass';
    osc1Filter.Q.value = 4.2;
    osc1Filter.frequency.setValueAtTime(265, now);
    osc1Filter.frequency.setValueAtTime(255, tPeak - 0.4);
    osc1Filter.frequency.exponentialRampToValueAtTime(165, end);

    const osc1Gain = ctx.createGain();
    osc1Gain.gain.setValueAtTime(0.0001, now);
    osc1Gain.gain.exponentialRampToValueAtTime(0.18, tPeak);
    osc1Gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc1.connect(osc1Filter);
    osc1Filter.connect(osc1Gain);
    osc1Gain.connect(sfxOut);

    osc1.start(now);
    osc1.stop(end + 0.1);

    // Overtone whine (blade passing frequency shimmer: ~680 Hz -> ~420 Hz)
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(680, now);
    osc2.frequency.setValueAtTime(650, tPeak - 0.4);
    osc2.frequency.exponentialRampToValueAtTime(420, end);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.setValueAtTime(0.0001, now);
    osc2Gain.gain.exponentialRampToValueAtTime(0.12, tPeak);
    osc2Gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc2.connect(osc2Gain);
    osc2Gain.connect(sfxOut);

    osc2.start(now);
    osc2.stop(end + 0.1);

    // 3. Deep sub-bass engine roar (felt in headphones/speakers)
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(62, now);
    subOsc.frequency.exponentialRampToValueAtTime(38, end);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.exponentialRampToValueAtTime(0.32, tPeak);
    subGain.gain.exponentialRampToValueAtTime(0.0001, end);

    subOsc.connect(subGain);
    subGain.connect(sfxOut);

    subOsc.start(now);
    subOsc.stop(end + 0.1);
  }

  private ensureNoiseBuffers(ctx: AudioContext): void {
    if (!this.whiteNoise) {
      this.whiteNoise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const wn = this.whiteNoise.getChannelData(0);
      for (let i = 0; i < wn.length; i++) wn[i] = Math.random() * 2 - 1;
    }
    if (!this.brownNoise) {
      const bufferSize = ctx.sampleRate * 2;
      this.brownNoise = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = this.brownNoise.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.04 * white) / 1.04;
        lastOut = out[i];
        out[i] *= 2.5;
      }
    }
  }

  private ensureOceanNodes(): boolean {
    if (this.oceanNodesReady) return true;
    if (!this.ctx || !this.masterGain) return false;

    const ctx = this.ctx;
    this.ensureNoiseBuffers(ctx);
    if (!this.brownNoise) return false;

    // 1. Primary Pacific surf body (shared brown/pink noise -> lowpass 180-950 Hz)
    const bodySource = ctx.createBufferSource();
    bodySource.buffer = this.brownNoise;
    bodySource.loop = true;

    this.oceanBodyFilter = ctx.createBiquadFilter();
    this.oceanBodyFilter.type = 'lowpass';
    this.oceanBodyFilter.frequency.value = 260;
    this.oceanBodyFilter.Q.value = 0.78;

    this.oceanBodyGain = ctx.createGain();
    this.oceanBodyGain.gain.value = 0.0;

    bodySource.connect(this.oceanBodyFilter);
    this.oceanBodyFilter.connect(this.oceanBodyGain);
    this.oceanBodyGain.connect(this.masterGain);
    bodySource.start(0, 0.29);

    // 2. Secondary shore-fizz / whitewater foam hiss (bandpass 1400-2600 Hz)
    const foamSource = ctx.createBufferSource();
    foamSource.buffer = this.brownNoise;
    foamSource.loop = true;

    this.oceanFoamFilter = ctx.createBiquadFilter();
    this.oceanFoamFilter.type = 'bandpass';
    this.oceanFoamFilter.frequency.value = 1750;
    this.oceanFoamFilter.Q.value = 1.1;

    this.oceanFoamGain = ctx.createGain();
    this.oceanFoamGain.gain.value = 0.0;

    foamSource.connect(this.oceanFoamFilter);
    this.oceanFoamFilter.connect(this.oceanFoamGain);
    this.oceanFoamGain.connect(this.masterGain);
    foamSource.start(0, 1.17);

    this.oceanNodesReady = true;
    return true;
  }

  private rampOceanToZero(now: number, timeConstant: number): void {
    if (this.oceanSilenced || !this.ctx || this.ctx.state !== 'running') return;
    if (this.oceanBodyGain) {
      this.oceanBodyGain.gain.setTargetAtTime(0, now, timeConstant);
    }
    if (this.oceanFoamGain) {
      this.oceanFoamGain.gain.setTargetAtTime(0, now, timeConstant);
    }
    this.oceanSilenced = true;
    this.lastOceanBodyGain = 0;
    this.lastOceanFoamGain = 0;
  }

  /**
   * Spatial Pacific Ocean surf soundscape (active ONLY in Pacifica Bowl):
   * - Synthesized from shared brown/pink noise through a 180-950 Hz lowpass
   *   modulated by two slow incommensurate LFOs (~0.11 Hz and ~0.17 Hz)
   * - Secondary softer 1400-2600 Hz bandpass shore-fizz/foam hiss peaking
   *   just after each wave crest
   * - Spatial proximity scaling from North Boardwalk (z = -18m, ~0.06) to
   *   South Promenade / Deep End (z = +22m, ~0.18), plus +0.12 swell & wider
   *   cutoff during Big Swell Sets
   */
  public updateOceanAmbience(
    dt: number,
    active: boolean,
    skaterZ: number,
    bigSwellFactor: number
  ): void {
    if (!this.ctx || !this.masterGain) return;

    if (!active) {
      if (this.oceanNodesReady && this.ctx.state === 'running') {
        this.rampOceanToZero(this.ctx.currentTime, 0.08);
      }
      return;
    }

    if (this.isMuted || this.isPaused) {
      if (this.oceanNodesReady && this.ctx.state === 'running') {
        this.rampOceanToZero(this.ctx.currentTime, 0.04);
      }
      return;
    }

    if (this.ctx.state !== 'running') {
      this.tryAutoResume();
      return;
    }

    if (!this.ensureOceanNodes()) return;

    const now = this.ctx.currentTime;
    if (this.masterGain.gain.value < 0.5) {
      this.masterGain.gain.setTargetAtTime(1.0, now, 0.02);
    }

    const safeDt = Number.isFinite(dt) ? Math.min(0.1, Math.max(0, dt)) : 0;
    const TWO_PI = Math.PI * 2;
    this.oceanLfoPhase1 = (this.oceanLfoPhase1 + safeDt * 0.11 * TWO_PI) % TWO_PI;
    this.oceanLfoPhase2 = (this.oceanLfoPhase2 + safeDt * 0.17 * TWO_PI) % TWO_PI;

    const rawSwell =
      0.5 +
      0.5 * (0.58 * Math.sin(this.oceanLfoPhase1) + 0.42 * Math.sin(this.oceanLfoPhase2));
    const waveCrest = Math.pow(rawSwell, 1.35);

    // Delayed whitewater foam hiss peaking right after each wave crest
    const rawFoam =
      0.5 +
      0.5 *
        (0.58 * Math.sin(this.oceanLfoPhase1 - 0.85) +
          0.42 * Math.sin(this.oceanLfoPhase2 - 0.85));
    const foamCrest = Math.pow(rawFoam, 2.0);

    const safeZ = Number.isFinite(skaterZ) ? skaterZ : 0;
    const proximity = Math.min(1, Math.max(0, (safeZ + 18) / 40));
    const safeSwell = Number.isFinite(bigSwellFactor)
      ? Math.min(1, Math.max(0, bigSwellFactor))
      : 0;

    const spatialGain = 0.06 + proximity * 0.12 + safeSwell * 0.12;
    const bodyGainTarget = spatialGain * (0.68 + 0.32 * waveCrest);
    const bodyFreqTarget = Math.min(
      950,
      180 + waveCrest * (480 + proximity * 120) + safeSwell * (140 + waveCrest * 150)
    );

    const foamFreqTarget = Math.min(2600, 1400 + foamCrest * 850 + safeSwell * 350);
    const foamGainTarget = spatialGain * (0.06 + 0.52 * foamCrest);

    this.oceanSilenced = false;

    if (this.oceanBodyFilter && this.oceanBodyGain) {
      this.lastOceanBodyFreq = this.setParamTarget(
        this.oceanBodyFilter.frequency,
        bodyFreqTarget,
        now,
        0.12,
        this.lastOceanBodyFreq,
        3.0
      );
      this.lastOceanBodyGain = this.setParamTarget(
        this.oceanBodyGain.gain,
        bodyGainTarget,
        now,
        0.1,
        this.lastOceanBodyGain,
        0.0015
      );
    }

    if (this.oceanFoamFilter && this.oceanFoamGain) {
      this.lastOceanFoamFreq = this.setParamTarget(
        this.oceanFoamFilter.frequency,
        foamFreqTarget,
        now,
        0.1,
        this.lastOceanFoamFreq,
        8.0
      );
      this.lastOceanFoamGain = this.setParamTarget(
        this.oceanFoamGain.gain,
        foamGainTarget,
        now,
        0.09,
        this.lastOceanFoamGain,
        0.0012
      );
    }
  }

  /**
   * Distant California coastal gull / seabird cry:
   * 2-3 short descending FM formant chirps (1450 Hz -> 920 Hz) through an airy
   * vocal bandpass filter with a soft stereo delay tail.
   * Safe no-op if audio is locked or muted.
   */
  public playPelicanCall(): void {
    if (!this.ctx || !this.masterGain || this.isMuted || this.isPaused) return;
    if (this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    this.ensureNoiseBuffers(ctx);
    const master = this.masterGain;
    const now = ctx.currentTime;

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.36;

    const delay = ctx.createDelay(0.6);
    delay.delayTime.value = 0.145;

    const fb = ctx.createGain();
    fb.gain.value = 0.34;

    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1450;

    let callOut: AudioNode = master;
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime((Math.random() * 2 - 1) * 0.75, now);
      pan.connect(master);
      callOut = pan;
    }

    wetGain.connect(delay);
    delay.connect(damp);
    damp.connect(fb);
    fb.connect(delay);
    damp.connect(callOut);

    const chirpCount = Math.random() < 0.55 ? 3 : 2;
    const pitchJitter = 0.94 + Math.random() * 0.12;
    let cursor = now + 0.02;

    for (let i = 0; i < chirpCount; i++) {
      const chirpDur = (0.17 + Math.random() * 0.06) * (i === chirpCount - 1 ? 1.15 : 1.0);
      const t0 = cursor;
      const tPeak = t0 + 0.028;
      const tEnd = t0 + chirpDur;

      const fStart = 1340 * pitchJitter;
      const fPeak = 1450 * pitchJitter * (1 - i * 0.03);
      const fEnd = 920 * pitchJitter * (1 - i * 0.04);

      const carrier = ctx.createOscillator();
      carrier.type = 'sawtooth';
      carrier.frequency.setValueAtTime(fStart, t0);
      carrier.frequency.exponentialRampToValueAtTime(fPeak, tPeak);
      carrier.frequency.exponentialRampToValueAtTime(fEnd, tEnd);

      const mod = ctx.createOscillator();
      mod.type = 'sine';
      mod.frequency.setValueAtTime(26 + Math.random() * 8, t0);
      const modGain = ctx.createGain();
      modGain.gain.setValueAtTime(38, t0);
      modGain.gain.exponentialRampToValueAtTime(16, tEnd);
      mod.connect(modGain);
      modGain.connect(carrier.frequency);

      const formant = ctx.createBiquadFilter();
      formant.type = 'bandpass';
      formant.Q.value = 3.4;
      formant.frequency.setValueAtTime(fStart * 1.04, t0);
      formant.frequency.exponentialRampToValueAtTime(fPeak * 1.05, tPeak);
      formant.frequency.exponentialRampToValueAtTime(fEnd * 1.06, tEnd);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.036, tPeak);
      env.gain.exponentialRampToValueAtTime(0.024, t0 + chirpDur * 0.55);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      carrier.connect(formant);
      formant.connect(env);
      env.connect(callOut);
      env.connect(wetGain);

      carrier.start(t0);
      carrier.stop(tEnd + 0.02);
      mod.start(t0);
      mod.stop(tEnd + 0.02);

      if (this.whiteNoise) {
        const breath = ctx.createBufferSource();
        breath.buffer = this.whiteNoise;
        const breathBp = ctx.createBiquadFilter();
        breathBp.type = 'bandpass';
        breathBp.Q.value = 2.4;
        breathBp.frequency.setValueAtTime(fPeak * 1.25, t0);
        breathBp.frequency.exponentialRampToValueAtTime(fEnd * 1.15, tEnd);

        const breathGain = ctx.createGain();
        breathGain.gain.setValueAtTime(0.0001, t0);
        breathGain.gain.exponentialRampToValueAtTime(0.009, tPeak);
        breathGain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

        breath.connect(breathBp);
        breathBp.connect(breathGain);
        breathGain.connect(callOut);
        breathGain.connect(wetGain);

        breath.start(t0, Math.random() * 1.0);
        breath.stop(tEnd + 0.02);
      }

      cursor = tEnd + 0.09 + Math.random() * 0.08;
    }

    const cleanupDelayMs = (cursor - now + 1.6) * 1000;
    window.setTimeout(() => {
      try {
        fb.disconnect();
        damp.disconnect();
        delay.disconnect();
        wetGain.disconnect();
      } catch {
        // already disconnected
      }
    }, cleanupDelayMs);
  }

  /**
   * Venice Beach swimming-pool urethane-over-ceramic-tile "clack-clack-clack-shhh" slash:
   * 3-4 rapid micro-staggered (22-38ms) high-Q resonant ceramic taps (1650 Hz, 2180 Hz, 2740 Hz,
   * 18ms decay) layered over a crisp 110ms urethane wheel-bark burst.
   * Safe no-op if audio is locked or muted.
   */
  public playTileClack(intensity = 0.85): void {
    if (!this.ctx || !this.masterGain || this.isMuted || this.isPaused) return;
    if (this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    this.ensureNoiseBuffers(ctx);
    if (!this.whiteNoise) return;

    const master = this.masterGain;
    const now = ctx.currentTime;
    const amp = Number.isFinite(intensity) ? Math.min(1.25, Math.max(0.25, intensity)) : 0.85;

    // 1. Parallel high-Q ceramic tile resonator bank (1650 Hz, 2180 Hz, 2740 Hz)
    const tapBus = ctx.createGain();
    tapBus.gain.value = 1.0;

    const ceramicModes: Array<{ freq: number; q: number; weight: number }> = [
      { freq: 1650, q: 12.0, weight: 0.34 },
      { freq: 2180, q: 15.0, weight: 0.38 },
      { freq: 2740, q: 18.0, weight: 0.28 },
    ];

    for (const mode of ceramicModes) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(mode.freq, now);
      bp.Q.value = mode.q;

      const modeGain = ctx.createGain();
      modeGain.gain.value = mode.weight;

      tapBus.connect(bp);
      bp.connect(modeGain);
      modeGain.connect(master);
    }

    // 2. 3-4 rapid micro-staggered (22-38ms) tile-grout taps with 18ms ceramic decay
    const tapCount = amp >= 0.7 ? 4 : 3;
    const pingModeOrder = [1, 0, 2, 1];
    let tapTime = now;

    for (let i = 0; i < tapCount; i++) {
      const tapDecay = 0.018;
      const tapScale = (i <= 1 ? 1.0 : i === 2 ? 0.88 : 0.74) * amp;

      const tapSrc = ctx.createBufferSource();
      tapSrc.buffer = this.whiteNoise;

      const tapEnv = ctx.createGain();
      tapEnv.gain.setValueAtTime(0.0001, tapTime);
      tapEnv.gain.exponentialRampToValueAtTime(0.85 * tapScale, tapTime + 0.002);
      tapEnv.gain.exponentialRampToValueAtTime(0.0001, tapTime + tapDecay);

      tapSrc.connect(tapEnv);
      tapEnv.connect(tapBus);
      tapSrc.start(tapTime, Math.random() * 1.0);
      tapSrc.stop(tapTime + tapDecay + 0.005);

      const baseMode = ceramicModes[pingModeOrder[i % pingModeOrder.length]].freq;
      const pingFreq = baseMode * (0.97 + Math.random() * 0.06);
      const ping = ctx.createOscillator();
      ping.type = 'triangle';
      ping.frequency.setValueAtTime(pingFreq * 1.04, tapTime);
      ping.frequency.exponentialRampToValueAtTime(pingFreq * 0.96, tapTime + tapDecay);

      const pingGain = ctx.createGain();
      pingGain.gain.setValueAtTime(0.0001, tapTime);
      pingGain.gain.exponentialRampToValueAtTime(0.065 * tapScale, tapTime + 0.0015);
      pingGain.gain.exponentialRampToValueAtTime(0.0001, tapTime + tapDecay);

      ping.connect(pingGain);
      pingGain.connect(master);
      ping.start(tapTime);
      ping.stop(tapTime + tapDecay + 0.004);

      tapTime += 0.022 + Math.random() * 0.016; // 22-38ms spacing
    }

    // 3. Crisp 110ms urethane wheel-bark burst ("shhh") layered over the tile clacks
    const barkStart = now + 0.012;
    const barkDur = 0.11;
    const barkEnd = barkStart + barkDur;

    const barkSrc = ctx.createBufferSource();
    barkSrc.buffer = this.whiteNoise;

    const barkFilter = ctx.createBiquadFilter();
    barkFilter.type = 'bandpass';
    barkFilter.Q.value = 2.6;
    barkFilter.frequency.setValueAtTime(1480, barkStart);
    barkFilter.frequency.exponentialRampToValueAtTime(2150, barkStart + barkDur * 0.35);
    barkFilter.frequency.exponentialRampToValueAtTime(1250, barkEnd);

    const barkGain = ctx.createGain();
    barkGain.gain.setValueAtTime(0.0001, barkStart);
    barkGain.gain.exponentialRampToValueAtTime(0.16 * amp, barkStart + 0.022);
    barkGain.gain.exponentialRampToValueAtTime(0.0001, barkEnd);

    barkSrc.connect(barkFilter);
    barkFilter.connect(barkGain);
    barkGain.connect(master);
    barkSrc.start(barkStart, Math.random() * 1.0);
    barkSrc.stop(barkEnd + 0.01);
  }

  /**
   * A big swell runs in, breaks on the cliff after `leadSec` and falls back as hissing spray (Farol Gigante).
   * `nearness` 0..1 sets how close it sounds.
   */
  public playWaveBreak(leadSec: number, nearness: number): void {
    if (!this.ctx || !this.masterGain || this.isMuted || this.isPaused) return;
    if (this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    this.ensureNoiseBuffers(ctx);
    if (!this.whiteNoise || !this.brownNoise) return;
    const now = ctx.currentTime;
    const hit = now + leadSec;
    const near = Math.min(1, Math.max(0, nearness));
    const amp = 0.22 + 0.78 * near;

    const noise = (
      buffer: AudioBuffer,
      type: BiquadFilterType,
      from: number,
      to: number,
      sweep: [f0: number, f1: number, f2: number],
      peak: number,
      peakAt: number
    ): void => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(sweep[0], from);
      filter.frequency.exponentialRampToValueAtTime(sweep[1], peakAt);
      filter.frequency.exponentialRampToValueAtTime(sweep[2], to);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * amp), peakAt);
      gain.gain.exponentialRampToValueAtTime(0.0001, to);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain!);
      src.start(from, Math.random());
      src.stop(to + 0.05);
    };
    // Rumble growing under the feet, the crash, then drops raining on the road
    noise(this.brownNoise, 'lowpass', now, hit + 0.9, [70, 210, 90], 0.5, hit);
    noise(this.whiteNoise, 'lowpass', hit - 0.05, hit + 2.1, [500, 2600, 420], 0.3, hit + 0.12);
    noise(this.whiteNoise, 'highpass', hit + 0.5, hit + 3.2, [2600, 3800, 5200], 0.055 * near + 0.0003, hit + 1.2);

    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(78, hit);
    thump.frequency.exponentialRampToValueAtTime(30, hit + 0.55);
    thumpGain.gain.setValueAtTime(0.0001, hit);
    thumpGain.gain.exponentialRampToValueAtTime(0.5 * amp, hit + 0.03);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, hit + 0.7);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thump.start(hit);
    thump.stop(hit + 0.75);
  }

  /**
   * Crisp stainless-steel taco truck service counter bell ("DING-DING!")
   * played when Chef Mateo rings up a new "Chef's Special" order.
   */
  public playTacoOrderBell(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const master = this.masterGain;
    const now = ctx.currentTime;

    const strikes = [0, 0.14];
    const partials: Array<{ freq: number; amp: number; decay: number }> = [
      { freq: 2217.5, amp: 0.22, decay: 0.58 }, // C#7 fundamental
      { freq: 4445.0, amp: 0.12, decay: 0.36 }, // bright metallic 2nd partial
      { freq: 6280.0, amp: 0.06, decay: 0.20 }, // crisp striker shimmer
    ];

    for (const offset of strikes) {
      const t0 = now + offset;
      for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(p.amp, t0 + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + p.decay);
        osc.connect(gain);
        gain.connect(master);
        osc.start(t0);
        osc.stop(t0 + p.decay + 0.02);
      }
    }
  }

  /**
   * Celebratory fiesta fanfare + service bell triumph played when the rider
   * completes Chef Mateo's "Chef's Special" Trick Quest (+2,500 PTS).
   */
  public playTacoQuestComplete(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const master = this.masterGain;
    const now = ctx.currentTime;

    // Bright upbeat brass/chime fanfare (G4 -> B4 -> D5 -> G5 -> B5)
    const notes: Array<{ freq: number; t: number; dur: number; amp: number }> = [
      { freq: 392.0, t: 0.0, dur: 0.14, amp: 0.16 },
      { freq: 493.88, t: 0.08, dur: 0.14, amp: 0.17 },
      { freq: 587.33, t: 0.16, dur: 0.16, amp: 0.18 },
      { freq: 783.99, t: 0.25, dur: 0.34, amp: 0.22 },
      { freq: 987.77, t: 0.34, dur: 0.42, amp: 0.20 },
    ];

    for (const n of notes) {
      const t0 = now + n.t;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(n.freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(n.amp, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + n.dur + 0.04);
    }

    // Sparkly order-up bell accent on the final chord
    const bellT0 = now + 0.34;
    const bellOsc = ctx.createOscillator();
    const bellGain = ctx.createGain();
    bellOsc.type = 'sine';
    bellOsc.frequency.setValueAtTime(2637.0, bellT0);
    bellGain.gain.setValueAtTime(0.0001, bellT0);
    bellGain.gain.exponentialRampToValueAtTime(0.16, bellT0 + 0.005);
    bellGain.gain.exponentialRampToValueAtTime(0.0001, bellT0 + 0.52);
    bellOsc.connect(bellGain);
    bellGain.connect(master);
    bellOsc.start(bellT0);
    bellOsc.stop(bellT0 + 0.56);
  }

  /**
   * Grumpy 1970s neighbor double-honk / megaphone alert ("HEY!!") when Mr. Henderson
   * spots you peeking into his drained Dogtown backyard pool.
   */
  public playNeighborHeyAlert(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const master = this.masterGain;
    const now = ctx.currentTime;

    const bursts: Array<{ t: number; fStart: number; fEnd: number; dur: number }> = [
      { t: 0.0, fStart: 310, fEnd: 245, dur: 0.13 },
      { t: 0.16, fStart: 365, fEnd: 270, dur: 0.19 },
    ];
    for (const b of bursts) {
      const t0 = now + b.t;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(b.fStart, t0);
      osc.frequency.exponentialRampToValueAtTime(b.fEnd, t0 + b.dur);
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(920, t0);
      filter.Q.setValueAtTime(2.6, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.20, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + b.dur);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + b.dur + 0.03);
    }
  }

  /**
   * Retro 1970s Dogtown victory horn + triumphant chime played when the rider
   * beats Mr. Henderson's backyard challenge ("DOGTOWN LEGEND! +2,500 PTS").
   */
  public playDogtownVictoryHorn(): void {
    if (!this.ctx || this.isMuted || this.isPaused || !this.masterGain) return;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const master = this.masterGain;
    const now = ctx.currentTime;

    // Groovy 1970s brass horn riff (E4 -> G4 -> A4 -> B4 -> E5)
    const notes: Array<{ freq: number; t: number; dur: number; amp: number }> = [
      { freq: 329.63, t: 0.0, dur: 0.13, amp: 0.15 },
      { freq: 392.0, t: 0.09, dur: 0.13, amp: 0.16 },
      { freq: 440.0, t: 0.18, dur: 0.14, amp: 0.17 },
      { freq: 493.88, t: 0.27, dur: 0.18, amp: 0.18 },
      { freq: 659.25, t: 0.37, dur: 0.46, amp: 0.21 },
    ];
    for (const n of notes) {
      const t0 = now + n.t;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(n.freq, t0);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2100, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(n.amp, t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + n.dur + 0.04);
    }

    // Crisp victory shimmer chime
    const chimeT0 = now + 0.37;
    const chimeOsc = ctx.createOscillator();
    const chimeGain = ctx.createGain();
    chimeOsc.type = 'triangle';
    chimeOsc.frequency.setValueAtTime(1975.53, chimeT0);
    chimeGain.gain.setValueAtTime(0.0001, chimeT0);
    chimeGain.gain.exponentialRampToValueAtTime(0.16, chimeT0 + 0.008);
    chimeGain.gain.exponentialRampToValueAtTime(0.0001, chimeT0 + 0.50);
    chimeOsc.connect(chimeGain);
    chimeGain.connect(master);
    chimeOsc.start(chimeT0);
    chimeOsc.stop(chimeT0 + 0.54);
  }

  // --- Dogtown Backyard: garden things and surprises ---------------------------------------------------------

  private dogtownLoops: Partial<Record<'saucer' | 'sprinkler', { gain: GainNode; stop: () => void }>> = {};

  /** One filtered burst of noise */
  private noiseHit(at: number, dur: number, freq: number, q: number, amp: number, type: BiquadFilterType = 'bandpass'): void {
    if (!this.ctx || !this.masterGain || !this.whiteNoise) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), at + Math.min(0.012, dur * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(at, Math.random() * 1.5);
    src.stop(at + dur + 0.02);
  }

  private ringHit(at: number, freq: number, dur: number, amp: number, type: OscillatorType = 'sine', to = freq): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), at + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(gain).connect(this.masterGain);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  private dogtownReady(): number | null {
    if (!this.ctx || !this.masterGain || this.isMuted || this.isPaused || this.ctx.state !== 'running') return null;
    this.ensureNoiseBuffers(this.ctx);
    return this.ctx.currentTime;
  }

  /** Something in the garden is hit: clay, metal bin, thin tin, plastic or fence boards. */
  public playDogtownKnock(kind: 'clay' | 'metal' | 'plastic' | 'tin' | 'wood', strength: number): void {
    const now = this.dogtownReady();
    if (now === null) return;
    const a = Math.min(1, Math.max(0.1, strength));
    const d = 0.92 + Math.random() * 0.16;
    if (kind === 'clay') {
      this.noiseHit(now, 0.05, 1500 * d, 1.2, 0.3 * a);
      this.ringHit(now, 610 * d, 0.11, 0.13 * a);
      this.ringHit(now, 1130 * d, 0.07, 0.08 * a);
    } else if (kind === 'metal') {
      this.noiseHit(now, 0.12, 900 * d, 0.8, 0.32 * a);
      for (const [f, len, g] of [[214, 0.5, 0.15], [391, 0.42, 0.11], [687, 0.34, 0.08], [1210, 0.24, 0.05], [2130, 0.16, 0.03]]) {
        this.ringHit(now, f * d, len, g * a, 'triangle');
      }
    } else if (kind === 'tin') {
      this.noiseHit(now, 0.05, 2600 * d, 1.4, 0.22 * a);
      for (const [f, len, g] of [[720, 0.24, 0.1], [1490, 0.18, 0.07], [2570, 0.12, 0.04]]) this.ringHit(now, f * d, len, g * a);
    } else if (kind === 'plastic') {
      this.noiseHit(now, 0.045, 1900 * d, 2, 0.24 * a);
      this.ringHit(now, 340 * d, 0.09, 0.15 * a, 'triangle', 250 * d);
    } else {
      const n = a > 0.7 ? 7 : 4;
      for (let i = 0; i < n; i++) {
        const at = now + i * (0.03 + Math.random() * 0.035);
        const k = a * (1 - i / (n + 2));
        this.noiseHit(at, 0.06, 620 * (0.7 + Math.random() * 0.8), 2.2, 0.5 * k);
        this.ringHit(at, 170 * (0.8 + Math.random() * 0.5), 0.08, 0.2 * k, 'triangle', 110);
      }
    }
  }

  /** Two short woofs of a middle-sized dog */
  public playDogBark(pitch = 1, level = 0.8): void {
    const now = this.dogtownReady();
    if (now === null || !this.ctx || !this.masterGain) return;
    const count = Math.random() < 0.5 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const at = now + i * 0.23;
      const dur = 0.15;
      const f = 330 * pitch * (0.95 + Math.random() * 0.1);
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f * 0.8, at);
      osc.frequency.linearRampToValueAtTime(f * 1.5, at + 0.035);
      osc.frequency.exponentialRampToValueAtTime(f * 0.62, at + dur);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.5 * level, at + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      // Two formants of an opening and closing muzzle
      for (const [freq, q, g] of [[760, 3.2, 1], [1650, 4.5, 0.55]]) {
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = q;
        bp.frequency.setValueAtTime(freq * 0.7 * pitch, at);
        bp.frequency.linearRampToValueAtTime(freq * 1.2 * pitch, at + 0.04);
        bp.frequency.exponentialRampToValueAtTime(freq * 0.6 * pitch, at + dur);
        const w = this.ctx.createGain();
        w.gain.value = g;
        osc.connect(bp).connect(w).connect(gain);
      }
      gain.connect(this.masterGain);
      osc.start(at);
      osc.stop(at + dur + 0.02);
      this.noiseHit(at, 0.11, 1200 * pitch, 1, 0.14 * level);
    }
  }

  /** Bell for a pool spot; every step sits higher on a pentatonic scale. */
  public playDogtownSpot(step: number, level = 1): void {
    const now = this.dogtownReady();
    if (now === null) return;
    const scale = [0, 3, 5, 7, 10, 12, 15, 17];
    const f = 523.25 * Math.pow(2, scale[Math.max(0, Math.min(7, Math.round(step)))] / 12);
    this.ringHit(now, f, 0.7, 0.16 * level);
    this.ringHit(now, f * 2, 0.45, 0.07 * level);
    this.ringHit(now + 0.07, f * 1.5, 0.6, 0.09 * level);
  }

  public playQuakeRumble(seconds: number): void {
    const now = this.dogtownReady();
    if (now === null || !this.ctx || !this.masterGain || !this.brownNoise) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.brownNoise;
    src.loop = true;
    const low = this.ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 95;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.85, now + 2);
    gain.gain.setValueAtTime(0.85, now + seconds - 3);
    gain.gain.linearRampToValueAtTime(0.0001, now + seconds);
    src.connect(low).connect(gain).connect(this.masterGain);
    src.start(now);
    src.stop(now + seconds + 0.05);
    this.quakeStop?.();
    this.quakeStop = () => {
      gain.gain.cancelScheduledValues(0);
      gain.gain.value = 0;
      try {
        src.stop();
      } catch {
        // Already over
      }
      this.quakeStop = null;
    };
    src.onended = () => gain.disconnect();
  }

  private quakeStop: (() => void) | null = null;

  /** The swell that runs through the pool */
  public playQuakeWave(): void {
    const now = this.dogtownReady();
    if (now === null) return;
    this.ringHit(now, 62, 1.2, 0.4, 'sine', 38);
    this.noiseHit(now, 1.5, 420, 0.6, 0.14, 'lowpass');
  }

  public playSaucerZip(): void {
    const now = this.dogtownReady();
    if (now === null) return;
    this.ringHit(now + 0.55, 260, 0.55, 0.14, 'sine', 3400);
    this.ringHit(now + 0.55, 390, 0.5, 0.06, 'triangle', 5100);
    this.noiseHit(now + 0.75, 0.4, 3000, 0.7, 0.12, 'highpass');
  }

  public playSplash(): void {
    const now = this.dogtownReady();
    if (now === null) return;
    this.noiseHit(now, 0.35, 2400, 0.7, 0.3);
    this.noiseHit(now + 0.05, 0.5, 5200, 0.8, 0.16);
  }

  /** Running sounds of an encounter; level 0 ends one. */
  public setDogtownLoop(kind: 'saucer' | 'sprinkler', level: number): void {
    const running = this.dogtownLoops[kind];
    if (level <= 0.001) {
      if (running) {
        running.stop();
        delete this.dogtownLoops[kind];
      }
      return;
    }
    const now = this.dogtownReady();
    if (now === null || !this.ctx || !this.masterGain) return;
    if (running) {
      running.gain.gain.setTargetAtTime(level * (kind === 'saucer' ? 0.11 : 0.1), now, 0.12);
      return;
    }
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.masterGain);
    const sources: AudioScheduledSourceNode[] = [];
    if (kind === 'saucer') {
      // Theremin over a soft hum
      for (const [f, type, g, rate, depth] of [[88, 'sine', 1, 0.35, 3], [132.5, 'triangle', 0.35, 0.5, 2], [587, 'sine', 0.16, 5.2, 14]] as const) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = f;
        const lfo = ctx.createOscillator();
        lfo.frequency.value = rate;
        const d = ctx.createGain();
        d.gain.value = depth;
        lfo.connect(d).connect(osc.frequency);
        const w = ctx.createGain();
        w.gain.value = g;
        osc.connect(w).connect(gain);
        sources.push(osc, lfo);
      }
    } else if (this.whiteNoise) {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoise;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 4200;
      bp.Q.value = 0.7;
      const chop = ctx.createGain();
      chop.gain.value = 0.7;
      const lfo = ctx.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 6.5;
      const d = ctx.createGain();
      d.gain.value = 0.3;
      lfo.connect(d).connect(chop.gain);
      src.connect(bp).connect(chop).connect(gain);
      sources.push(src, lfo);
    }
    for (const s of sources) s.start();
    this.dogtownLoops[kind] = {
      gain,
      stop: () => {
        for (const s of sources) s.stop();
        gain.disconnect();
      },
    };
  }

  public stopDogtownLoops(): void {
    this.setDogtownLoop('saucer', 0);
    this.setDogtownLoop('sprinkler', 0);
    this.quakeStop?.();
  }
}
