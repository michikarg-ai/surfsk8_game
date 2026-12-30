import * as THREE from 'three';
import { TONE_GLSL } from './postShaders';

/**
 * Global additions to three's shader chunks. Import this module before the first material is compiled.
 *
 * 1. Lamps with zero intensity (camera flashes, floodlights by day) are skipped in the fragment shader.
 *    They can stay in the scene, so the light count never changes and nothing recompiles during play.
 *    A plain loop instead of one copy of the lighting code per lamp makes the programs compile much faster.
 *    Shadows and projected maps of point and spot lights are left out: the game has none.
 * 2. `BasicShadowMap` means "hardware filtered depth texture" (see SunShadows.ts): four filtered fetches
 *    give exactly the kernel for which PCFSoftShadowMap needs sixteen. The other types are untouched.
 * 3. The colour grade can run at the end of every material, without any full-screen pass (see PostFX.ts).
 */

/** x: on, contrast, saturation, vignette | shadow tint, exposure | highlight tint | 1 / drawing buffer size. */
export const gradeUniform = new Float32Array(16);

const GRADE_PARS = /* glsl */ `
  uniform vec4 srGrade[4];
  vec3 srApplyGrade(vec3 c) {
    if (srGrade[0].x > 0.5) {
      c = clamp(c, 0.0, 1.0);
      c += srGrade[0].y * 4.0 * (c - 0.4) * c * (1.0 - c);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, srGrade[0].z);
      c *= mix(srGrade[1].rgb, srGrade[2].rgb, smoothstep(0.0, 1.0, l));
      vec2 q = gl_FragCoord.xy * srGrade[3].xy - 0.5;
      c *= 1.0 - srGrade[0].w * smoothstep(0.12, 0.5, dot(q, q));
    }
    return c;
  }
`;

const GRADE_MAIN = /* glsl */ `
#ifdef TONE_MAPPING
  gl_FragColor.rgb = srApplyGrade(gl_FragColor.rgb);
#endif
`;

/** Raw shaders that write display colours never saw the renderer's exposure: same step as in FINAL_FRAGMENT. */
const RAW_EXPOSURE = /* glsl */ `
#ifdef TONE_MAPPING
  if (srGrade[0].x > 0.5) {
    vec3 srScene = displayToScene(gl_FragColor.rgb);
    gl_FragColor.rgb += sceneToDisplay(srScene * srGrade[1].w) - sceneToDisplay(srScene);
  }
#endif
`;

const HARDWARE_SHADOW = /* glsl */ `
  #if defined( SHADOWMAP_TYPE_BASIC ) && NUM_DIR_LIGHT_SHADOWS > 0
  float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
    vec3 p = shadowCoord.xyz / shadowCoord.w;
    p.z += shadowBias;
    float shadow = 1.0;
    if ( p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0 && p.z <= 1.0 ) {
      vec2 texel = 1.0 / shadowMapSize;
      vec2 f = fract( p.xy * shadowMapSize + 0.5 );
      vec2 base = p.xy - f * texel;
      // Weights (1 - f, 1, 1, f) per axis, taken as two filtered pairs
      vec2 wa = 2.0 - f;
      vec2 wb = 1.0 + f;
      vec2 a = base + ( 1.0 / wa - 1.0 ) * texel;
      vec2 b = base + ( 1.0 + f / wb ) * texel;
      shadow = ( wa.y * ( wa.x * texture( shadowMap, vec3( a, p.z ) ) + wb.x * texture( shadowMap, vec3( b.x, a.y, p.z ) ) )
        + wb.y * ( wa.x * texture( shadowMap, vec3( a.x, b.y, p.z ) ) + wb.x * texture( shadowMap, vec3( b, p.z ) ) ) ) / 9.0;
    }
    return mix( 1.0, shadow, shadowIntensity );
  }
  #endif
`;

function replaceOnce(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw new Error(`three shader chunk changed: ${from.slice(0, 60)}`);
  return source.replace(from, () => to);
}

function patchLamps(): void {
  let src = THREE.ShaderChunk.lights_fragment_begin;
  for (const [kind, count] of [['point', 'NUM_POINT_LIGHTS'], ['spot', 'NUM_SPOT_LIGHTS']]) {
    const Kind = kind[0].toUpperCase() + kind.slice(1);
    const loop = src.indexOf(`for ( int i = 0; i < ${count}; i ++ ) {`);
    const start = src.lastIndexOf('#pragma unroll_loop_start', loop);
    const stop = '#pragma unroll_loop_end';
    const end = src.indexOf(stop, loop);
    if (loop < 0 || start < 0 || end < 0) throw new Error(`three shader chunk changed: ${kind} lights`);
    src = `${src.slice(0, start)}for ( int i = 0; i < ${count}; i ++ ) {
      ${kind}Light = ${kind}Lights[ i ];
      if ( ${kind}Light.color.r + ${kind}Light.color.g + ${kind}Light.color.b > 0.0 ) {
        get${Kind}LightInfo( ${kind}Light, geometryPosition, directLight );
        if ( directLight.visible ) RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
      }
    }${src.slice(end + stop.length)}`;
  }
  THREE.ShaderChunk.lights_fragment_begin = src;
}

function patchShadows(): void {
  let src = THREE.ShaderChunk.shadowmap_pars_fragment;
  src = replaceOnce(
    src,
    'uniform sampler2D directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];',
    `#ifdef SHADOWMAP_TYPE_BASIC
      uniform sampler2DShadow directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
    #else
      uniform sampler2D directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
    #endif`
  );
  src = replaceOnce(src, 'vec2 texture2DDistribution(', `${HARDWARE_SHADOW}\n\tvec2 texture2DDistribution(`);
  THREE.ShaderChunk.shadowmap_pars_fragment = src;
}

function patchGrade(): void {
  THREE.ShaderChunk.tonemapping_pars_fragment += GRADE_PARS;
  // Fog is the last colour step of every built-in material that is tone mapped
  THREE.ShaderChunk.fog_fragment += GRADE_MAIN;
  for (const lib of Object.values(THREE.ShaderLib)) {
    // A typed array is shared by reference when three clones the uniforms per material
    lib.uniforms.srGrade = { value: gradeUniform };
  }
  // Raw shaders (skies, water, particles): same step at their very end
  THREE.ShaderMaterial.prototype.onBeforeCompile = function (shader) {
    if (this.toneMapped === false) return;
    shader.uniforms.srGrade = { value: gradeUniform };
    const hasFog = /#include\s+<fog_fragment>/.test(shader.fragmentShader);
    const isRaw = !/#include\s+<tonemapping_fragment>/.test(shader.fragmentShader) && !this.transparent;
    if (isRaw) shader.fragmentShader = TONE_GLSL + shader.fragmentShader;
    if (isRaw && hasFog) shader.fragmentShader = shader.fragmentShader.replace(/#include\s+<fog_fragment>/, `${RAW_EXPOSURE}$&`);
    if (hasFog) return;
    // Wrapped, not appended: some of them return early
    shader.fragmentShader = `${shader.fragmentShader.replace(/void\s+main\s*\(\s*(void)?\s*\)/, 'void srMain()')}
      void main() {
        srMain();
        ${isRaw ? RAW_EXPOSURE : ''}${GRADE_MAIN}
      }`;
  };
}

patchLamps();
patchShadows();
patchGrade();
