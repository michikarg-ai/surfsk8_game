import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { IS_PHONE } from '../utils/device';
import { gradeUniform } from './shaderPatches';
import { ColorGrade, getColorGrade, NEUTRAL_GRADE } from './colorGrades';
import {
  AO_BLUR_FRAGMENT,
  AO_FRAGMENT,
  BLOOM_BRIGHT_FRAGMENT,
  BLOOM_DOWN_FRAGMENT,
  BLOOM_UP_FRAGMENT,
  FINAL_FRAGMENT,
  FULLSCREEN_VERTEX,
} from './postShaders';

type Quality = 'high' | 'medium' | 'low';
type View = 'final' | 'ao' | 'bloom' | 'coverage';

const BLOOM_LEVELS = 4;
const MSAA_SAMPLES = 4;

function createPass(
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.NoBlending,
  });
}

/**
 * Post stage: half-resolution AO, bloom, colour grade (High), bloom and grade (Medium), grade (Low).
 *
 * Phones have tile-based GPUs, where every extra full-screen target is written to and read back from slow
 * shared memory. They draw straight to the canvas and the materials apply the grade themselves
 * (see shaderPatches.ts): same colour mood, no bloom, no additional pass at any level.
 *
 * The scene target is flagged like a WebXR target, so three applies tone mapping and sRGB in the
 * materials exactly as it does for the canvas. That keeps every blend, every raw ShaderMaterial and
 * every compiled program identical to the direct path. The half-float target holds the ACES curve
 * precisely enough to invert it, so AO and bloom still work on scene-linear light.
 */
export class PostFX {
  /** Console switches for A/B comparison. */
  public enabled = true;
  public readonly toggles = { ao: true, bloom: true, grade: true, dither: true };
  public view: View = 'final';
  /** Live-tunable strengths. */
  public readonly params = {
    aoRadius: 0.9,
    aoIntensity: 4,
    bloomThreshold: 2.6,
    bloomStrength: 0.09,
  };

  private quality: Quality = 'high';
  private readonly supported: boolean;
  private grade: ColorGrade = NEUTRAL_GRADE;
  private lookKey = '';

  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  private aoTargets: THREE.WebGLRenderTarget[] = [];
  private bloomTargets: THREE.WebGLRenderTarget[] = [];
  private readonly size = new THREE.Vector2();
  private readonly quad = new FullScreenQuad();
  private lastScene: THREE.Scene | null = null;
  private lastCamera: THREE.PerspectiveCamera | null = null;

  private readonly nearFar = { value: new THREE.Vector2() };
  private readonly depth: THREE.IUniform = { value: null };
  private readonly sceneColor: THREE.IUniform = { value: null };

  private readonly aoMat = createPass(AO_FRAGMENT, {
    tDepth: this.depth,
    uNearFar: this.nearFar,
    uTanHalfFov: { value: new THREE.Vector2() },
    uRadius: { value: 0 },
    uIntensity: { value: 0 },
    uFogDensity: { value: 0 },
  });
  private readonly aoBlurMat = createPass(AO_BLUR_FRAGMENT, {
    tAO: { value: null },
    uDirection: { value: new THREE.Vector2(1, 0) },
  });
  private readonly brightMat = createPass(BLOOM_BRIGHT_FRAGMENT, {
    tScene: this.sceneColor,
    uThreshold: { value: 0 },
  });
  private readonly downMat = createPass(BLOOM_DOWN_FRAGMENT, { tInput: { value: null } });
  private readonly upMat = createPass(BLOOM_UP_FRAGMENT, { tInput: { value: null } });
  private readonly finalMat = createPass(FINAL_FRAGMENT, {
    tScene: this.sceneColor,
    tAO: { value: null },
    tDepth: this.depth,
    uNearFar: this.nearFar,
    tBloom: { value: null },
    uBloomStrength: { value: 0 },
    uExposure: { value: 1 },
    uContrast: { value: 0 },
    uSaturation: { value: 1 },
    uShadowTint: { value: new THREE.Vector3(1, 1, 1) },
    uHighlightTint: { value: new THREE.Vector3(1, 1, 1) },
    uVignette: { value: 0 },
  });

  /** Clears alpha between the opaque and the transparent objects, so alpha ends up as coverage. */
  private readonly coverageReset = new THREE.Group();

  /** `offscreen`: for pictures, which need the full post stage on phones too. */
  constructor(private readonly renderer: THREE.WebGLRenderer, scene: THREE.Scene, offscreen = false) {
    this.supported = (offscreen || !IS_PHONE) && this.probeFloatTargets();

    this.upMat.blending = THREE.CustomBlending;
    this.upMat.blendSrc = THREE.OneFactor;
    this.upMat.blendDst = THREE.OneFactor;

    const resetMat = createPass('void main() { gl_FragColor = vec4(0.0); }', {});
    resetMat.transparent = true;
    resetMat.blending = THREE.CustomBlending;
    resetMat.blendSrc = THREE.ZeroFactor;
    resetMat.blendDst = THREE.OneFactor;
    resetMat.blendSrcAlpha = THREE.ZeroFactor;
    resetMat.blendDstAlpha = THREE.ZeroFactor;
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
    triangle.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
    const resetMesh = new THREE.Mesh(triangle, resetMat);
    resetMesh.frustumCulled = false;
    // A Group's renderOrder sorts before every mesh renderOrder: first of all transparent objects
    this.coverageReset.name = 'PostFX_CoverageReset';
    this.coverageReset.renderOrder = -1e9;
    this.coverageReset.visible = false;
    this.coverageReset.add(resetMesh);
    scene.add(this.coverageReset);
  }

  public setQuality(quality: Quality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.disposeTargets();
  }

  /** Cheap to call every frame; only a changed park or mood does work. */
  public setLook(parkId: string, mood: 'golden_hour' | 'night'): void {
    const key = `${parkId}/${mood}`;
    if (key === this.lookKey) return;
    this.lookKey = key;
    this.setGrade(getColorGrade(parkId, mood));
  }

  /** Overrides the grade until the next park or mood change (console tuning). */
  public setGrade(grade: Partial<ColorGrade>): void {
    this.grade = { ...this.grade, ...grade };
    const u = this.finalMat.uniforms;
    u.uExposure.value = this.grade.exposure;
    u.uContrast.value = this.grade.contrast;
    u.uSaturation.value = this.grade.saturation;
    u.uShadowTint.value.fromArray(this.grade.shadowTint);
    u.uHighlightTint.value.fromArray(this.grade.highlightTint);
    u.uVignette.value = this.grade.vignette;
  }

  public get activePath(): string {
    if (!this.isActive()) return this.enabled && this.toggles.grade ? 'graded in the materials' : 'direct';
    if (this.usesAO()) return 'high (AO + bloom + grade)';
    return this.usesBloom() ? 'medium (bloom + grade)' : 'low (grade)';
  }

  public render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    this.lastScene = scene;
    this.lastCamera = camera;
    if (!this.isActive()) {
      this.renderGraded(scene, camera);
      return;
    }

    const { renderer } = this;
    const useAO = this.usesAO();
    const useBloom = this.usesBloom();
    const target = this.ensureTargets(useAO);
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevInfoReset = renderer.info.autoReset;

    this.coverageReset.visible = true;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    this.coverageReset.visible = false;

    // Keep the scene's draw calls in renderer.info and add the few post draws to them
    renderer.info.autoReset = false;
    this.sceneColor.value = target.texture;
    if (useAO) this.renderAO(scene, camera, target);
    if (useBloom) this.renderBloom();
    this.renderFinal(useAO, useBloom, prevTarget);

    renderer.autoClear = prevAutoClear;
    renderer.info.autoReset = prevInfoReset;
  }

  /** Runs `compile` with the scene's real render target bound: programs differ between it and the canvas. */
  public withSceneTarget(compile: () => void): void {
    const { renderer } = this;
    const previous = renderer.getRenderTarget();
    if (this.isActive()) renderer.setRenderTarget(this.ensureTargets(this.usesAO()));
    try {
      compile();
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  /** One pass to the canvas; the grade runs at the end of each material. */
  private renderGraded(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const { renderer, grade } = this;
    const on = this.enabled && this.toggles.grade;
    const exposure = renderer.toneMappingExposure;
    if (on) {
      renderer.getDrawingBufferSize(this.size);
      renderer.toneMappingExposure = exposure * grade.exposure;
      gradeUniform.set([1, grade.contrast, grade.saturation, grade.vignette]);
      gradeUniform.set(grade.shadowTint, 4);
      gradeUniform[7] = grade.exposure;
      gradeUniform.set(grade.highlightTint, 8);
      gradeUniform[12] = 1 / this.size.x;
      gradeUniform[13] = 1 / this.size.y;
    }
    renderer.render(scene, camera);
    renderer.toneMappingExposure = exposure;
    gradeUniform[0] = 0;
  }

  private isActive(): boolean {
    return this.enabled && this.supported;
  }

  private usesAO(): boolean {
    return this.quality === 'high' && this.toggles.ao && !IS_PHONE;
  }

  private usesBloom(): boolean {
    return this.quality !== 'low' && this.toggles.bloom;
  }

  private renderAO(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    target: THREE.WebGLRenderTarget
  ): void {
    this.depth.value = target.depthTexture;
    this.nearFar.value.set(camera.near, camera.far);
    const u = this.aoMat.uniforms;
    u.uTanHalfFov.value.set(
      camera.projectionMatrixInverse.elements[0],
      camera.projectionMatrixInverse.elements[5]
    );
    u.uRadius.value = this.params.aoRadius;
    u.uIntensity.value = this.params.aoIntensity;
    u.uFogDensity.value = scene.fog instanceof THREE.FogExp2 ? scene.fog.density : 0;

    const [a, b] = this.aoTargets;
    this.draw(this.aoMat, a);
    const blur = this.aoBlurMat.uniforms;
    blur.tAO.value = a.texture;
    blur.uDirection.value.set(1, 0);
    this.draw(this.aoBlurMat, b);
    blur.tAO.value = b.texture;
    blur.uDirection.value.set(0, 1);
    this.draw(this.aoBlurMat, a);
  }

  private renderBloom(): void {
    const levels = this.bloomTargets;
    this.brightMat.uniforms.uThreshold.value = this.params.bloomThreshold;
    this.draw(this.brightMat, levels[0]);
    for (let i = 1; i < levels.length; i++) {
      this.downMat.uniforms.tInput.value = levels[i - 1].texture;
      this.draw(this.downMat, levels[i]);
    }
    for (let i = levels.length - 1; i > 0; i--) {
      this.upMat.uniforms.tInput.value = levels[i].texture;
      this.draw(this.upMat, levels[i - 1], false);
    }
  }

  private renderFinal(
    useAO: boolean,
    useBloom: boolean,
    output: THREE.WebGLRenderTarget | null
  ): void {
    const u = this.finalMat.uniforms;
    u.tAO.value = useAO ? this.aoTargets[0].texture : null;
    u.tBloom.value = useBloom ? this.bloomTargets[0].texture : null;
    u.uBloomStrength.value =
      this.params.bloomStrength * (this.toggles.grade ? this.grade.bloom : 1);

    const defines: Record<string, string> = {};
    if (useAO) defines.USE_AO = '';
    if (useBloom) defines.USE_BLOOM = '';
    if (this.toggles.grade) defines.USE_GRADE = '';
    if (this.toggles.dither) defines.USE_DITHER = '';
    if (this.view === 'ao' && useAO) defines.VIEW_AO = '';
    if (this.view === 'bloom' && useBloom) defines.VIEW_BLOOM = '';
    if (this.view === 'coverage') defines.VIEW_COVERAGE = '';
    if (Object.keys(defines).join() !== Object.keys(this.finalMat.defines).join()) {
      this.finalMat.defines = defines;
      this.finalMat.needsUpdate = true;
    }
    this.draw(this.finalMat, output);
  }

  private draw(
    material: THREE.ShaderMaterial,
    target: THREE.WebGLRenderTarget | null,
    clear = true
  ): void {
    this.renderer.autoClear = clear;
    this.renderer.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(this.renderer);
  }

  private ensureTargets(useAO: boolean): THREE.WebGLRenderTarget {
    // Read every frame: covers window resize, 9:16 mode and every pixel-ratio change
    this.renderer.getDrawingBufferSize(this.size);
    const { x: w, y: h } = this.size;
    if (
      this.sceneTarget &&
      this.sceneTarget.width === w &&
      this.sceneTarget.height === h &&
      Boolean(this.sceneTarget.depthTexture) === useAO
    ) {
      return this.sceneTarget;
    }
    this.disposeTargets();

    const target = this.createSceneTarget(w, h, useAO);
    this.sceneTarget = target;
    if (useAO) {
      for (let i = 0; i < 2; i++) {
        this.aoTargets.push(
          new THREE.WebGLRenderTarget(Math.ceil(w / 2), Math.ceil(h / 2), {
            format: THREE.RGFormat,
            type: THREE.HalfFloatType,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            depthBuffer: false,
          })
        );
      }
    }
    for (let i = 0; i < (this.quality === 'low' ? 0 : BLOOM_LEVELS); i++) {
      const div = 4 << i;
      this.bloomTargets.push(
        new THREE.WebGLRenderTarget(Math.ceil(w / div), Math.ceil(h / div), {
          type: THREE.HalfFloatType,
          depthBuffer: false,
        })
      );
    }
    return target;
  }

  private createSceneTarget(w: number, h: number, withDepth: boolean): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      colorSpace: THREE.SRGBColorSpace,
      samples: Math.min(MSAA_SAMPLES, this.renderer.capabilities.maxSamples),
      resolveDepthBuffer: withDepth,
      depthTexture: withDepth ? new THREE.DepthTexture(w, h, THREE.UnsignedIntType) : undefined,
    });
    // Makes three tone-map and encode in the materials, with the canvas' own shader programs
    (target as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    return target;
  }

  private probeFloatTargets(): boolean {
    const { renderer } = this;
    if (
      !renderer.extensions.has('EXT_color_buffer_float') &&
      !renderer.extensions.has('EXT_color_buffer_half_float')
    ) {
      return false;
    }
    const gl = renderer.getContext();
    const prev = renderer.getRenderTarget();
    const probe = this.createSceneTarget(4, 4, true);
    renderer.setRenderTarget(probe);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    renderer.setRenderTarget(prev);
    probe.depthTexture?.dispose();
    probe.dispose();
    return ok;
  }

  private disposeTargets(): void {
    this.sceneTarget?.depthTexture?.dispose();
    this.sceneTarget?.dispose();
    this.sceneTarget = null;
    for (const t of [...this.aoTargets, ...this.bloomTargets]) t.dispose();
    this.aoTargets = [];
    this.bloomTargets = [];
    this.depth.value = null;
    this.sceneColor.value = null;
  }

  // --- Console helpers -----------------------------------------------------------------------

  /**
   * Milliseconds per frame for each stage at the current quality, camera and size. Blocks while it
   * runs; variants are interleaved over several rounds and the median is reported.
   */
  public measure(frames = 20, rounds = 7): Record<string, number> {
    const off = { ao: false, bloom: false, grade: false, dither: true };
    const variants: Array<[string, boolean, Partial<PostFX['toggles']>]> = [
      ['direct', false, {}],
      ['scene target only', true, off],
      ['+ ao', true, { ...off, ao: true }],
      ['+ bloom', true, { ...off, bloom: true }],
      ['+ grade', true, { ...off, grade: true }],
      ['all', true, { ao: true, bloom: true, grade: true, dither: true }],
    ];
    const times = variants.map(() => [] as number[]);
    this.withRestoredState(() => {
      for (let r = 0; r < rounds; r++) {
        variants.forEach(([, enabled, toggles], i) => {
          this.enabled = enabled;
          Object.assign(this.toggles, toggles);
          this.renderLast();
          this.readPixels(1, 1);
          const start = performance.now();
          for (let f = 0; f < frames; f++) this.renderLast();
          this.readPixels(1, 1);
          times[i].push((performance.now() - start) / frames);
        });
      }
    });
    const result: Record<string, number> = {};
    variants.forEach(([name], i) => {
      const sorted = times[i].sort((a, b) => a - b);
      result[name] = Number(sorted[sorted.length >> 1].toFixed(2));
    });
    return result;
  }

  /** Pixel difference (0..255) between the direct path and the untouched scene-target path. */
  public compareWithDirect(): { mean: number; max: number; over2: number } {
    let direct: Uint8Array = new Uint8Array();
    let routed: Uint8Array = new Uint8Array();
    this.withRestoredState(() => {
      this.renderer.getDrawingBufferSize(this.size);
      const { x, y } = this.size;
      this.enabled = false;
      this.renderLast();
      direct = this.readPixels(x, y);
      this.enabled = true;
      this.view = 'final';
      Object.assign(this.toggles, { ao: false, bloom: false, grade: false, dither: false });
      this.renderLast();
      routed = this.readPixels(x, y);
    });
    let sum = 0;
    let max = 0;
    let over2 = 0;
    for (let i = 0; i < direct.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(direct[i] - routed[i]);
      sum += d;
      max = Math.max(max, d);
      if (d > 2) over2++;
    }
    const n = (direct.length / 4) * 3;
    return { mean: sum / n, max, over2: over2 / n };
  }

  private withRestoredState(run: () => void): void {
    const saved = { enabled: this.enabled, view: this.view, toggles: { ...this.toggles } };
    try {
      run();
    } finally {
      this.enabled = saved.enabled;
      this.view = saved.view;
      Object.assign(this.toggles, saved.toggles);
      this.renderLast();
    }
  }

  private renderLast(): void {
    if (this.lastScene && this.lastCamera) this.render(this.lastScene, this.lastCamera);
  }

  private readPixels(w: number, h: number): Uint8Array {
    const gl = this.renderer.getContext();
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }
}
