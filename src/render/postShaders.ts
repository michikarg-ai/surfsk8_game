/** GLSL for the post stage. All passes draw one full-screen triangle. */

export const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Scene colour is stored display-encoded (ACES + sRGB, see PostFX.ts). These helpers go back to
 * exposed scene-linear light and forward again. The curve and matrices are the exact inverse of
 * three's ACESFilmicToneMapping; "scene" values include exposure / 0.6.
 */
export const TONE_GLSL = /* glsl */ `
  const mat3 ACES_IN = mat3(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777
  );
  const mat3 ACES_OUT = mat3(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602
  );
  const mat3 ACES_IN_INV = mat3(
    1.7647410, -0.1470279, -0.0363368,
    -0.6757777, 1.1602515, -0.1624364,
    -0.0889633, -0.0132237, 1.1987733
  );
  const mat3 ACES_OUT_INV = mat3(
    0.6430382, 0.0592687, 0.0059619,
    0.3111868, 0.9314365, 0.0639290,
    0.0457755, 0.0092949, 0.9301184
  );

  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

  vec3 srgbToLinear(vec3 c) {
    return mix(pow(c * 0.9478672986 + 0.0521327014, vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045))));
  }
  vec3 linearToSrgb(vec3 c) {
    return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  }

  vec3 displayToScene(vec3 display) {
    vec3 y = clamp(ACES_OUT_INV * srgbToLinear(clamp(display, 0.0, 1.0)), 0.0, 1.0);
    vec3 a = 1.0 - 0.983729 * y;
    vec3 b = 0.0245786 - 0.4329510 * y;
    vec3 c = -0.000090537 - 0.238081 * y;
    return ACES_IN_INV * ((-b + sqrt(b * b - 4.0 * a * c)) / (2.0 * a));
  }
  vec3 sceneToDisplay(vec3 scene) {
    vec3 v = max(ACES_IN * scene, 0.0);
    v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
    return linearToSrgb(clamp(ACES_OUT * v, 0.0, 1.0));
  }
`;

const DEPTH_GLSL = /* glsl */ `
  uniform highp sampler2D tDepth;
  uniform vec2 uNearFar;
  float viewDistance(float d) {
    return uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
  }
  float distanceAt(ivec2 p) {
    return viewDistance(texelFetch(tDepth, clamp(p, ivec2(0), textureSize(tDepth, 0) - 1), 0).r);
  }
`;

/** Half resolution. Output: r = visibility, g = view distance in metres. */
export const AO_FRAGMENT = /* glsl */ `
  ${DEPTH_GLSL}
  uniform vec2 uTanHalfFov;
  uniform float uRadius;
  uniform float uIntensity;
  uniform float uFogDensity;
  varying vec2 vUv;

  const int SAMPLES = 9;
  const float TURNS = 4.0;
  const float MAX_DISTANCE = 60.0;

  vec3 positionAt(ivec2 p) {
    vec2 ndc = (vec2(p) + 0.5) / vec2(textureSize(tDepth, 0)) * 2.0 - 1.0;
    float z = distanceAt(p);
    return vec3(ndc * uTanHalfFov * z, -z);
  }

  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy) * 2;
    vec3 P = positionAt(p);
    float z = -P.z;
    float fog = uFogDensity * z;
    float fade = (1.0 - smoothstep(MAX_DISTANCE * 0.5, MAX_DISTANCE, z)) * exp(-fog * fog);
    vec2 fullSize = vec2(textureSize(tDepth, 0));
    float radiusPx = min(uRadius * 0.5 * fullSize.y / (uTanHalfFov.y * z), fullSize.y * 0.12);
    if (fade < 0.01 || radiusPx < 3.0) {
      gl_FragColor = vec4(1.0, z, 0.0, 1.0);
      return;
    }

    // Normal from depth: per axis take the neighbour on the same surface (smaller depth step)
    vec3 l = P - positionAt(p - ivec2(1, 0));
    vec3 r = positionAt(p + ivec2(1, 0)) - P;
    vec3 b = P - positionAt(p - ivec2(0, 1));
    vec3 t = positionAt(p + ivec2(0, 1)) - P;
    vec3 N = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));

    float angle = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float r2 = uRadius * uRadius;
    float bias = 0.012 + 0.0015 * z;
    float sum = 0.0;
    for (int i = 0; i < SAMPLES; i++) {
      float a = (float(i) + 0.5) / float(SAMPLES);
      float phi = a * TURNS * 6.2831853 + angle;
      ivec2 q = p + ivec2(vec2(cos(phi), sin(phi)) * a * radiusPx);
      vec3 v = positionAt(q) - P;
      float vv = dot(v, v);
      // Falls to zero at the radius, so a skater far in front of a wall casts no halo onto it
      float f = max(r2 - vv, 0.0) / r2;
      sum += f * f * max(dot(v, N) - bias, 0.0) / (sqrt(vv) + 0.01);
    }
    float ao = clamp(1.0 - uIntensity * sum / float(SAMPLES), 0.0, 1.0);
    gl_FragColor = vec4(mix(1.0, ao, fade), z, 0.0, 1.0);
  }
`;

/** Separable depth-aware blur at half resolution. */
export const AO_BLUR_FRAGMENT = /* glsl */ `
  uniform highp sampler2D tAO;
  uniform vec2 uDirection;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 last = textureSize(tAO, 0) - 1;
    vec2 centre = texelFetch(tAO, p, 0).rg;
    float sum = centre.r * 0.30;
    float weight = 0.30;
    float tolerance = 1.0 / (0.05 + 0.04 * centre.g);
    for (int i = -3; i <= 3; i++) {
      if (i == 0) continue;
      vec2 s = texelFetch(tAO, clamp(p + ivec2(uDirection) * i, ivec2(0), last), 0).rg;
      float w = (0.26 - 0.05 * abs(float(i))) * max(0.0, 1.0 - abs(s.g - centre.g) * tolerance);
      sum += s.r * w;
      weight += w;
    }
    gl_FragColor = vec4(sum / weight, centre.g, 0.0, 1.0);
  }
`;

/** Full to quarter resolution: keeps only real highlights of opaque surfaces and the sky. */
export const BLOOM_BRIGHT_FRAGMENT = /* glsl */ `
  uniform sampler2D tScene;
  uniform float uThreshold;
  varying vec2 vUv;
  ${TONE_GLSL}
  void main() {
    vec2 texel = 1.0 / vec2(textureSize(tScene, 0));
    vec3 sum = vec3(0.0);
    float weight = 0.0;
    for (int i = 0; i < 4; i++) {
      vec2 o = vec2(i % 2 == 0 ? -1.0 : 1.0, i < 2 ? -1.0 : 1.0);
      vec4 s = texture2D(tScene, vUv + o * texel);
      vec3 c = min(max(displayToScene(s.rgb), 0.0), 12.0);
      // Luminance, not the peak channel: a deep blue sky is saturated, not bright
      float l = luma(c);
      c *= max(l - uThreshold, 0.0) / max(l, 0.001);
      // Alpha holds transparent coverage: labels, flares and spray must not glow a second time
      c *= 1.0 - clamp(s.a, 0.0, 1.0);
      // Weighting by brightness keeps single sparkling pixels from flickering
      float w = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
      sum += c * w;
      weight += w;
    }
    gl_FragColor = vec4(sum / weight, 1.0);
  }
`;

export const BLOOM_DOWN_FRAGMENT = /* glsl */ `
  uniform sampler2D tInput;
  varying vec2 vUv;
  void main() {
    vec2 o = 1.0 / vec2(textureSize(tInput, 0));
    gl_FragColor = 0.25 * (
      texture2D(tInput, vUv + vec2(-o.x, -o.y)) + texture2D(tInput, vUv + vec2(o.x, -o.y)) +
      texture2D(tInput, vUv + vec2(-o.x, o.y)) + texture2D(tInput, vUv + vec2(o.x, o.y)));
  }
`;

/** 3x3 tent, blended additively onto the next larger level. */
export const BLOOM_UP_FRAGMENT = /* glsl */ `
  uniform sampler2D tInput;
  varying vec2 vUv;
  void main() {
    vec2 o = 1.0 / vec2(textureSize(tInput, 0));
    vec3 c = texture2D(tInput, vUv).rgb * 4.0;
    c += 2.0 * (texture2D(tInput, vUv + vec2(o.x, 0.0)).rgb + texture2D(tInput, vUv - vec2(o.x, 0.0)).rgb
      + texture2D(tInput, vUv + vec2(0.0, o.y)).rgb + texture2D(tInput, vUv - vec2(0.0, o.y)).rgb);
    c += texture2D(tInput, vUv + o).rgb + texture2D(tInput, vUv - o).rgb
      + texture2D(tInput, vUv + vec2(o.x, -o.y)).rgb + texture2D(tInput, vUv + vec2(-o.x, o.y)).rgb;
    gl_FragColor = vec4(c / 16.0, 1.0);
  }
`;

/** AO + bloom + grade + tone curve + sRGB + dither in one full-resolution pass. */
export const FINAL_FRAGMENT = /* glsl */ `
  uniform sampler2D tScene;
  #ifdef USE_AO
    uniform highp sampler2D tAO;
    ${DEPTH_GLSL}
  #endif
  #ifdef USE_BLOOM
    uniform sampler2D tBloom;
    uniform float uBloomStrength;
  #endif
  #ifdef USE_GRADE
    uniform float uExposure;
    uniform float uContrast;
    uniform float uSaturation;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uVignette;
  #endif
  varying vec2 vUv;
  ${TONE_GLSL}

  #ifdef USE_AO
    float upsampledAO(ivec2 p) {
      float z = distanceAt(p);
      ivec2 last = textureSize(tAO, 0) - 1;
      ivec2 base = p / 2;
      vec2 f = vec2(p - base * 2) * 0.5;
      float tolerance = 1.0 / (0.05 + 0.04 * z);
      float sum = 0.0;
      float weight = 0.0;
      for (int i = 0; i < 4; i++) {
        ivec2 o = ivec2(i % 2, i / 2);
        vec2 s = texelFetch(tAO, min(base + o, last), 0).rg;
        vec2 bw = mix(1.0 - f, f, vec2(o));
        float w = bw.x * bw.y * max(0.0, 1.0 - abs(s.g - z) * tolerance);
        sum += s.r * w;
        weight += w;
      }
      // No half-resolution sample on this surface (thin edge): leave the pixel unoccluded
      return weight > 0.01 ? sum / weight : 1.0;
    }
  #endif

  void main() {
    vec4 src = texture2D(tScene, vUv);
    vec3 display = clamp(src.rgb, 0.0, 1.0);

    #if defined(USE_AO) || defined(USE_BLOOM) || defined(USE_GRADE)
      vec3 scene = displayToScene(display);
      vec3 lit = scene;
      #ifdef USE_AO
        float ao = upsampledAO(ivec2(gl_FragCoord.xy));
        // Occlusion belongs to ambient light: hold it back on brightly lit surfaces, and drop it
        // where transparent objects (water, sprites, particles, holograms) cover the surface
        ao = mix(ao, 1.0, 0.6 * smoothstep(0.5, 2.5, luma(scene)));
        ao = mix(ao, 1.0, clamp(src.a, 0.0, 1.0));
        lit *= ao;
      #endif
      #ifdef USE_GRADE
        lit *= uExposure;
      #endif
      #ifdef USE_BLOOM
        lit += texture2D(tBloom, vUv).rgb * uBloomStrength;
      #endif
      // Apply the change, not the round trip: untouched pixels stay bit-exact, even saturated
      // colours outside the range the tone curve can produce
      display = clamp(display + sceneToDisplay(lit) - sceneToDisplay(scene), 0.0, 1.0);
    #endif

    #ifdef USE_GRADE
      display += uContrast * 4.0 * (display - 0.4) * display * (1.0 - display);
      float l = luma(display);
      display = mix(vec3(l), display, uSaturation);
      display *= mix(uShadowTint, uHighlightTint, smoothstep(0.0, 1.0, l));
      vec2 q = vUv - 0.5;
      display *= 1.0 - uVignette * smoothstep(0.12, 0.5, dot(q, q));
    #endif

    #ifdef VIEW_AO
      display = vec3(upsampledAO(ivec2(gl_FragCoord.xy)));
    #endif
    #ifdef VIEW_BLOOM
      display = sceneToDisplay(texture2D(tBloom, vUv).rgb);
    #endif
    #ifdef VIEW_COVERAGE
      display = vec3(src.a);
    #endif

    #ifdef USE_DITHER
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      display += (n - 0.5) / 255.0;
    #endif
    gl_FragColor = vec4(display, 1.0);
  }
`;
