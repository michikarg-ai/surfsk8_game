import * as THREE from 'three';
import { disposeMerged, instanceRigs, mergeRigid } from '../render/mergeRigid';
import { worldToRoad } from './FarolRoad';

export interface FarolSpeedTrapConfig {
  x: number;
  y: number;
  z: number;
  /** Facing (rotation.y); default looks straight up the old -Z road */
  yaw?: number;
  /** Trigger line across the road, road coordinate s (see FarolRoad.ts) */
  triggerS: number;
  /** Recessed LED screen width in meters when mounted onto an existing gantry bezel (default 1.06m) */
  width?: number;
  /** Recessed LED screen height in meters when mounted onto an existing gantry bezel (default 0.62m) */
  height?: number;
}

export interface FarolFlagSpec {
  x: number;
  z: number;
  style: 'contest' | 'warning';
  /** Optional explicit yaw rotation (radians); defaults to prevailing Atlantic onshore wind */
  yaw?: number;
}

export interface FarolAtmosphereOptions {
  scene: THREE.Scene;
  renderer?: THREE.WebGLRenderer;
  sampleGroundY: (x: number, z: number) => number;
  lighthousePos: THREE.Vector3;
  speedTrapPos: FarolSpeedTrapConfig;
  flagPositions: Array<FarolFlagSpec>;
  onSpeedTrapTriggered?: (kmh: number, isRecord: boolean) => void;
}

export interface FarolAtmosphereHandle {
  group: THREE.Group;
  update: (
    elapsed: number,
    dt: number,
    skaterPos?: THREE.Vector3,
    skaterSpeedKmh?: number,
    swellIntensity?: number,
  ) => void;
  triggerSpeedFlash: () => void;
  getTopSpeedKmh: () => number;
  resetSpeedTrap: () => void;
  dispose: () => void;
}

interface ResourceTracker {
  trackGeo: <T extends THREE.BufferGeometry>(geo: T) => T;
  trackMat: <T extends THREE.Material>(mat: T) => T;
  trackTex: <T extends THREE.Texture>(tex: T) => T;
  disposeAll: () => void;
}

function createResourceTracker(): ResourceTracker {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  return {
    trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
      geometries.push(geo);
      return geo;
    },
    trackMat<T extends THREE.Material>(mat: T): T {
      materials.push(mat);
      return mat;
    },
    trackTex<T extends THREE.Texture>(tex: T): T {
      textures.push(tex);
      return tex;
    },
    disposeAll(): void {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
      geometries.length = 0;
      materials.length = 0;
      textures.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Volumetric Rotating Farol Lighthouse Beacon
// ---------------------------------------------------------------------------

interface LighthouseBeaconRig {
  group: THREE.Group;
  rotor: THREE.Group;
  haloSprite: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  coreLight: THREE.PointLight;
  beamUniforms: Array<{
    uTime: { value: number };
    uSwell: { value: number };
  }>;
  angle: number;
}

function createLighthouseHaloTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size * 0.5;

  ctx.clearRect(0, 0, size, size);

  // Outer warm amber lighthouse corona
  const corona = ctx.createRadialGradient(c, c, 0, c, c, c);
  corona.addColorStop(0.0, 'rgba(255, 252, 232, 1.0)');
  corona.addColorStop(0.14, 'rgba(255, 236, 180, 0.92)');
  corona.addColorStop(0.36, 'rgba(255, 220, 145, 0.36)');
  corona.addColorStop(0.68, 'rgba(255, 200, 110, 0.08)');
  corona.addColorStop(1.0, 'rgba(255, 190, 95, 0.0)');
  ctx.fillStyle = corona;
  ctx.fillRect(0, 0, size, size);

  // Subtle optical horizontal Fresnel anamorphic flare streak
  ctx.save();
  ctx.translate(c, c);
  const streakGrad = ctx.createLinearGradient(-c, 0, c, 0);
  streakGrad.addColorStop(0.0, 'rgba(255, 224, 160, 0.0)');
  streakGrad.addColorStop(0.35, 'rgba(255, 234, 185, 0.28)');
  streakGrad.addColorStop(0.5, 'rgba(255, 250, 230, 0.72)');
  streakGrad.addColorStop(0.65, 'rgba(255, 234, 185, 0.28)');
  streakGrad.addColorStop(1.0, 'rgba(255, 224, 160, 0.0)');
  ctx.fillStyle = streakGrad;
  ctx.beginPath();
  ctx.ellipse(0, 0, c * 0.94, 8.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildLighthouseBeacon(
  lighthousePos: THREE.Vector3,
  tracker: ResourceTracker,
): LighthouseBeaconRig {
  const group = new THREE.Group();
  group.name = 'Farol_LighthouseBeacon';
  group.position.copy(lighthousePos);

  // Glowing Fresnel glass lens core
  const lensGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.42, 0.42, 0.86, 20, 1, false));
  const lensMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xfff3cc,
      transparent: true,
      opacity: 0.94,
      fog: false,
    }),
  );
  const lensMesh = new THREE.Mesh(lensGeo, lensMat);
  group.add(lensMesh);

  // Subtle brass Fresnel prism rings around lens core
  const prismRingGeo = tracker.trackGeo(new THREE.TorusGeometry(0.44, 0.025, 8, 24));
  prismRingGeo.rotateX(Math.PI * 0.5);
  const prismRingMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffe0a0,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  for (const ry of [-0.26, 0.0, 0.26]) {
    const ring = new THREE.Mesh(prismRingGeo, prismRingMat);
    ring.position.y = ry;
    group.add(ring);
  }

  // Additive Fresnel corona sprite
  const haloTex = tracker.trackTex(createLighthouseHaloTexture());
  const haloMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: haloTex,
      color: 0xffe0a0,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  const haloSprite = new THREE.Sprite(haloMat);
  haloSprite.scale.set(6.8, 6.8, 1.0);
  group.add(haloSprite);

  // Local warm lantern glow illuminating the red lighthouse dome & railing
  const coreLight = new THREE.PointLight(0xffe0a0, 3.6, 18, 1.45);
  group.add(coreLight);

  // Twin opposed soft volumetric light cones (inner focused core + outer atmospheric mist scatter)
  const rotor = new THREE.Group();
  rotor.name = 'Farol_BeaconRotor';
  group.add(rotor);

  const beamUniforms: Array<{ uTime: { value: number }; uSwell: { value: number } }> = [];

  const createVolumetricConeLayer = (
    radiusStart: number,
    radiusEnd: number,
    length: number,
    baseOpacity: number,
    edgePower: number,
    distPower: number,
  ): THREE.Mesh => {
    const geo = tracker.trackGeo(
      new THREE.CylinderGeometry(radiusStart, radiusEnd, length, 28, 12, true),
    );
    // Shift apex (radiusStart, uv.y=1) to origin, wide tip (radiusEnd, uv.y=0) to -Y, then rotate to +Z
    geo.translate(0, -length * 0.5, 0);
    geo.rotateX(-Math.PI * 0.5);

    const uTime = { value: 0 };
    const uSwell = { value: 0 };
    beamUniforms.push({ uTime, uSwell });

    const mat = tracker.trackMat(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime,
          uSwell,
          uColor: { value: new THREE.Color(0xffd67a) },
          uCoreColor: { value: new THREE.Color(0xfff8dc) },
          uBaseOpacity: { value: baseOpacity },
          uEdgePower: { value: edgePower },
          uDistPower: { value: distPower },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;

          void main() {
            vUv = uv;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            vViewNormal = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPosition.xyz);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uSwell;
          uniform vec3 uColor;
          uniform vec3 uCoreColor;
          uniform float uBaseOpacity;
          uniform float uEdgePower;
          uniform float uDistPower;

          varying vec2 vUv;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;

          void main() {
            // along = 0.0 at Fresnel lens, 1.0 at far edge of cone
            float along = clamp(1.0 - vUv.y, 0.0, 1.0);

            // Smooth start right outside lens & smooth exponential fade into Atlantic mist
            float entryFade = smoothstep(0.0, 0.04, along);
            float distFade = pow(1.0 - along, uDistPower);

            // View-dependent Fresnel edge softness — zero harsh geometric cone silhouette!
            float ndotv = abs(dot(normalize(vViewNormal), normalize(vViewDir)));
            float edgeSoft = pow(clamp(ndotv, 0.0, 1.0), uEdgePower);

            // Subtle moving Atlantic sea-mist shimmer inside the light beam
            float mistWave1 = sin(along * 16.0 - uTime * (1.6 + uSwell * 2.2) + vUv.x * 12.56637);
            float mistWave2 = cos(along * 9.5 + uTime * 0.95 - vUv.x * 6.28318);
            float mistMod = 0.88 + 0.08 * mistWave1 + 0.04 * mistWave2;

            float swellBoost = 1.0 + uSwell * 0.72;
            float alpha = entryFade * distFade * edgeSoft * mistMod * uBaseOpacity * swellBoost;
            if (alpha <= 0.002) discard;

            vec3 col = mix(uCoreColor, uColor, smoothstep(0.0, 0.42, along));
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 6;
    mesh.frustumCulled = false;
    return mesh;
  };

  for (const dirYaw of [0, Math.PI]) {
    const arm = new THREE.Group();
    arm.rotation.y = dirYaw;

    // Slight downward tilt (~4.6°) so beams skim across the Fort, cliff mist, and breaking monster swell
    const innerBeam = createVolumetricConeLayer(0.46, 5.8, 64.0, 0.46, 1.75, 1.45);
    innerBeam.rotation.x = 0.08;
    arm.add(innerBeam);

    const outerHaze = createVolumetricConeLayer(0.68, 11.8, 76.0, 0.24, 2.25, 1.65);
    outerHaze.rotation.x = 0.08;
    arm.add(outerHaze);

    rotor.add(arm);
  }

  return {
    group,
    rotor,
    haloSprite,
    haloMat,
    coreLight,
    beamUniforms,
    angle: 0.4,
  };
}

// ---------------------------------------------------------------------------
// 2. Wind-Snapping Surf Contest Beachflags & Red Storm Warning Flags
// ---------------------------------------------------------------------------

interface AnimatedFlagEntry {
  root: THREE.Group;
  uniforms: {
    uTime: { value: number };
    uSwell: { value: number };
  };
  phase: number;
}

function createSoftShadowDiscTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(6, 10, 16, 0.50)');
  grad.addColorStop(0.5, 'rgba(6, 10, 16, 0.24)');
  grad.addColorStop(1.0, 'rgba(6, 10, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createContestFeatherFlagTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Clip to authentic surfer feather-flag silhouette (curved top arch, tapered graceful lower tail)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, h * 0.94);
  ctx.lineTo(0, h * 0.06);
  ctx.bezierCurveTo(w * 0.06, h * 0.0, w * 0.66, h * 0.0, w * 0.96, h * 0.14);
  ctx.bezierCurveTo(w * 1.0, h * 0.38, w * 0.96, h * 0.68, w * 0.86, h * 0.88);
  ctx.bezierCurveTo(w * 0.68, h * 0.96, w * 0.30, h * 0.92, 0, h * 0.94);
  ctx.closePath();
  ctx.clip();

  // Deep coastal Atlantic navy base
  const bgGrad = ctx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0.0, '#0a1d37');
  bgGrad.addColorStop(0.55, '#102a4c');
  bgGrad.addColorStop(1.0, '#08182e');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Dynamic surf-contest diagonal coastal orange & crisp white graphic ribbons
  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.0);
  ctx.lineTo(w, h * 0.0);
  ctx.lineTo(w, h * 0.26);
  ctx.lineTo(0, h * 0.15);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.15);
  ctx.lineTo(w, h * 0.26);
  ctx.lineTo(w, h * 0.31);
  ctx.lineTo(0, h * 0.20);
  ctx.closePath();
  ctx.fill();

  // Lower contest orange accent swoosh
  ctx.fillStyle = '#ea580c';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.78);
  ctx.lineTo(w, h * 0.71);
  ctx.lineTo(w, h * 1.0);
  ctx.lineTo(0, h * 1.0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.76);
  ctx.lineTo(w, h * 0.69);
  ctx.lineTo(w, h * 0.715);
  ctx.lineTo(0, h * 0.785);
  ctx.closePath();
  ctx.fill();

  // Stylized Nazaré Big-Wave curl emblem near top
  ctx.save();
  ctx.translate(w * 0.54, h * 0.13);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 6, 46, Math.PI * 0.95, Math.PI * 2.15, false);
  ctx.stroke();
  ctx.strokeStyle = '#fef08a';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(4, 10, 26, Math.PI * 1.05, Math.PI * 2.05, false);
  ctx.stroke();
  ctx.restore();

  // Crisp vertical contest typography: FAROL GIGANTE • BIG WAVE
  ctx.save();
  ctx.translate(w * 0.44, h * 0.49);
  ctx.rotate(-Math.PI * 0.5);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 72px "Barlow Condensed", "Arial Black", system-ui, sans-serif';
  ctx.fillText('FAROL GIGANTE', 0, -28);

  ctx.fillStyle = '#fb923c';
  ctx.font = '800 38px "Barlow Condensed", "Arial Black", system-ui, sans-serif';
  ctx.fillText('• BIG WAVE •', 0, 38);
  ctx.restore();

  // Bottom horizontal badge
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 44px "Barlow Condensed", "Arial Black", system-ui, sans-serif';
  ctx.fillText('NAZARÉ', w * 0.46, h * 0.855);
  ctx.restore();

  // Reinforced matte-black pole sleeve along left edge (uv.x = 0)
  ctx.fillStyle = '#141921';
  ctx.fillRect(0, 0, 34, h);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(32, 0, 4, h);

  // Subtle nylon ripstop crosshatch micro-texture
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 1;
  for (let y = 0; y < h; y += 16) {
    ctx.beginPath();
    ctx.moveTo(34, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createWarningStormFlagTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Vivid Atlantic storm warning red field
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0.0, '#dc2626');
  grad.addColorStop(0.55, '#b91c1c');
  grad.addColorStop(1.0, '#991b1b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Top & bottom thin high-visibility white maritime stripe borders
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fillRect(32, 16, w - 48, 10);
  ctx.fillRect(32, h - 26, w - 48, 10);

  // Crisp White Double-Diamond Atlantic Danger Emblem
  const cx = w * 0.54;
  const cy = h * 0.50;
  const drawDiamond = (rx: number, ry: number, lineW: number, strokeStyle: string, fillStyle?: string) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx - rx, cy);
    ctx.closePath();
    if (fillStyle) {
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
    ctx.lineWidth = lineW;
    ctx.strokeStyle = strokeStyle;
    ctx.stroke();
  };

  drawDiamond(136, 128, 14, '#ffffff', 'rgba(127, 29, 29, 0.45)');
  drawDiamond(104, 96, 8, '#ffffff');

  // Bold stylized Atlantic wave crest + warning peak inside the double diamond
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 56, cy + 28);
  ctx.bezierCurveTo(cx - 34, cy - 38, cx + 16, cy - 58, cx + 38, cy - 26);
  ctx.bezierCurveTo(cx + 48, cy - 10, cx + 26, cy + 4, cx + 14, cy - 10);
  ctx.stroke();

  // Foam base crest line
  ctx.beginPath();
  ctx.moveTo(cx - 60, cy + 36);
  ctx.quadraticCurveTo(cx - 20, cy + 16, cx + 10, cy + 34);
  ctx.quadraticCurveTo(cx + 38, cy + 48, cx + 62, cy + 28);
  ctx.stroke();
  ctx.restore();

  // Dark canvas grommet pole sleeve on left edge (uv.x = 0)
  ctx.fillStyle = '#181c22';
  ctx.fillRect(0, 0, 32, h);
  ctx.fillStyle = '#9ca3af';
  for (const gy of [42, h * 0.5, h - 42]) {
    ctx.beginPath();
    ctx.arc(16, gy, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createCurvedContestBannerGeometry(poleCurve: THREE.CatmullRomCurve3): THREE.BufferGeometry {
  // Build high-subdivision cloth mesh whose uv.x = 0 edge conforms EXACTLY to the upper curved fiberglass pole!
  const segU = 18;
  const segV = 28;
  const geo = new THREE.PlaneGeometry(1, 1, segU, segV);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const pt = new THREE.Vector3();

  // Banner runs along pole curve parameter t in [0.22, 0.99]
  const tMin = 0.22;
  const tMax = 0.99;

  for (let i = 0; i < pos.count; i++) {
    const u = uv.getX(i); // 0 = pinned on pole sleeve, 1 = free trailing edge
    const v = uv.getY(i); // 0 = bottom of banner, 1 = top arch tip
    const t = THREE.MathUtils.lerp(tMin, tMax, v);
    poleCurve.getPoint(t, pt);

    // Taper width gently at very top arch so it wraps cleanly inside the curved pole tip
    const widthScale = 0.92 * (1.0 - 0.55 * Math.pow(Math.max(0, (v - 0.72) / 0.28), 1.6));
    const x = pt.x + u * widthScale;
    const y = pt.y - u * 0.14 * Math.pow(v, 2.0);
    pos.setXYZ(i, x, y, 0);
  }
  geo.computeVertexNormals();
  return geo;
}

function createWarningBannerGeometry(poleCurve: THREE.CatmullRomCurve3): THREE.BufferGeometry {
  const segU = 20;
  const segV = 14;
  const geo = new THREE.PlaneGeometry(1, 1, segU, segV);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const pt = new THREE.Vector3();

  // Flag pinned near top of flexible fiberglass pole t in [0.74, 0.99]
  const tMin = 0.74;
  const tMax = 0.99;
  const flagWidth = 1.28;

  for (let i = 0; i < pos.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    const t = THREE.MathUtils.lerp(tMin, tMax, v);
    poleCurve.getPoint(t, pt);
    pos.setXYZ(i, pt.x + u * flagWidth, pt.y, 0);
  }
  geo.computeVertexNormals();
  return geo;
}

function createClothFlutterMaterial(
  texture: THREE.Texture,
  phase: number,
  isWarning: boolean,
  tracker: ResourceTracker,
): { mat: THREE.ShaderMaterial; uniforms: { uTime: { value: number }; uSwell: { value: number } } } {
  const uTime = { value: 0 };
  const uSwell = { value: 0 };

  const mat = tracker.trackMat(
    new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        uTime,
        uSwell,
        uPhase: { value: phase },
        uGustAmp: { value: isWarning ? 1.25 : 1.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSwell;
        uniform float uPhase;
        uniform float uGustAmp;

        varying vec2 vUv;
        varying float vFoldShade;

        void main() {
          vUv = uv;
          vec3 p = position;

          // Pinned strictly at pole sleeve (uv.x = 0), whipping energetically toward free edge (uv.x = 1)
          float pin = smoothstep(0.0, 0.14, uv.x);
          float whip = pow(uv.x, 1.32) * pin;

          float freqScale = mix(1.0, 1.82, uSwell);
          float ampScale = mix(1.0, 1.72, uSwell) * uGustAmp;

          // Multi-harmonic Atlantic gale traveling cloth waves
          float w1Arg = uv.x * 5.4 - uTime * (6.4 * freqScale) + uPhase + uv.y * 1.35;
          float w2Arg = uv.x * 11.8 - uTime * (12.2 * freqScale) + uPhase * 1.73 - uv.y * 2.55;
          float w3Arg = uv.x * 19.5 - uTime * (19.0 * freqScale) + uPhase * 2.41 + uv.y * 4.20;

          float dispZ =
            (sin(w1Arg) * 0.115 +
             sin(w2Arg) * 0.044 +
             sin(w3Arg) * 0.018 * pow(uv.x, 1.8)) * whip * ampScale;

          float dispY =
            (cos(w1Arg * 0.85) * 0.028 + sin(w2Arg) * 0.012) * whip * ampScale;

          // Preserve approximate cloth arc length when billowing
          float pullX = -abs(dispZ) * 0.24 * whip;

          p.z += dispZ;
          p.y += dispY;
          p.x += pullX;

          // Approximate horizontal ripple slope for crisp dynamic cloth lighting folds
          float dZdu =
            (cos(w1Arg) * 0.62 + cos(w2Arg) * 0.52) * whip * ampScale;
          vFoldShade = clamp(dZdu, -1.0, 1.0);

          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vFoldShade;

        void main() {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < 0.12) discard;

          // Realistic Atlantic coastal fabric fold shading + subtle sunlit nylon translucency
          float lightFactor = 0.88 + vFoldShade * 0.20;
          // Slight subtle darkening near pole sleeve seam for physical depth
          float seamAO = mix(0.84, 1.0, smoothstep(0.0, 0.09, vUv.x));
          vec3 col = tex.rgb * lightFactor * seamAO;

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      side: THREE.DoubleSide,
      transparent: false,
    }),
  );

  return { mat, uniforms: { uTime, uSwell } };
}

function buildWindFlags(
  flagPositions: Array<FarolFlagSpec>,
  sampleGroundY: (x: number, z: number) => number,
  maxAnisotropy: number,
  tracker: ResourceTracker,
): { group: THREE.Group; flags: AnimatedFlagEntry[] } {
  const group = new THREE.Group();
  group.name = 'Farol_WindFlags';
  const flags: AnimatedFlagEntry[] = [];

  if (flagPositions.length === 0) {
    return { group, flags };
  }

  const contestTex = tracker.trackTex(createContestFeatherFlagTexture(maxAnisotropy));
  const warningTex = tracker.trackTex(createWarningStormFlagTexture(maxAnisotropy));
  const shadowTex = tracker.trackTex(createSoftShadowDiscTexture());

  const poleMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.42,
      metalness: 0.48,
    }),
  );
  const baseMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2a313a,
      roughness: 0.65,
      metalness: 0.55,
    }),
  );
  const shadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const shadowGeo = tracker.trackGeo(new THREE.CircleGeometry(0.46, 18));
  shadowGeo.rotateX(-Math.PI * 0.5);

  const basePlateGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.22, 0.28, 0.055, 12));

  // Shared curved fiberglass pole curves & geometries
  const contestPoleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, 0.0, 0.0),
    new THREE.Vector3(0.0, 1.5, 0.0),
    new THREE.Vector3(0.04, 2.75, 0.0),
    new THREE.Vector3(0.22, 3.52, 0.0),
    new THREE.Vector3(0.58, 3.92, 0.0),
    new THREE.Vector3(0.92, 3.84, 0.0),
  ]);
  const contestPoleGeo = tracker.trackGeo(new THREE.TubeGeometry(contestPoleCurve, 28, 0.022, 8, false));
  const contestBannerGeo = tracker.trackGeo(createCurvedContestBannerGeometry(contestPoleCurve));

  const warningPoleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, 0.0, 0.0),
    new THREE.Vector3(0.01, 1.35, 0.0),
    new THREE.Vector3(0.07, 2.55, 0.0),
    new THREE.Vector3(0.20, 3.40, 0.0),
    new THREE.Vector3(0.32, 3.82, 0.0),
  ]);
  const warningPoleGeo = tracker.trackGeo(new THREE.TubeGeometry(warningPoleCurve, 20, 0.021, 8, false));
  const warningBannerGeo = tracker.trackGeo(createWarningBannerGeometry(warningPoleCurve));

  flagPositions.forEach((spec, idx) => {
    const root = new THREE.Group();
    root.name = `Farol_Flag_${spec.style}_${idx}`;
    const gy = sampleGroundY(spec.x, spec.z);
    root.position.set(spec.x, Number.isFinite(gy) ? gy : 0, spec.z);

    // Prevailing Atlantic onshore breeze blowing from Praia do Norte (-X) inland/downhill (+X/+Z)
    // Gives a crisp three-quarter banner silhouette from the downhill Estrada do Farol chase camera!
    const defaultWindYaw = -0.68 + Math.sin(idx * 2.17 + spec.x * 0.13) * 0.14;
    root.rotation.y = spec.yaw !== undefined ? spec.yaw : defaultWindYaw;

    // Ground contact shadow + heavy weighted base plate
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.position.set(0, 0.015, 0);
    root.add(shadow);

    const basePlate = new THREE.Mesh(basePlateGeo, baseMat);
    basePlate.position.set(0, 0.028, 0);
    basePlate.castShadow = true;
    basePlate.receiveShadow = true;
    root.add(basePlate);

    const isWarning = spec.style === 'warning';
    const poleMesh = new THREE.Mesh(isWarning ? warningPoleGeo : contestPoleGeo, poleMat);
    poleMesh.castShadow = true;
    root.add(poleMesh);

    const phase = idx * 1.93 + spec.z * 0.07;
    const { mat, uniforms } = createClothFlutterMaterial(
      isWarning ? warningTex : contestTex,
      phase,
      isWarning,
      tracker,
    );
    const bannerMesh = new THREE.Mesh(isWarning ? warningBannerGeo : contestBannerGeo, mat);
    bannerMesh.castShadow = true;
    root.add(bannerMesh);

    group.add(root);
    flags.push({ root, uniforms, phase });
  });
  mergeRigid(group);

  return { group, flags };
}

// ---------------------------------------------------------------------------
// 3. Soaring Coastal Seagulls (9 Animated Birds)
// ---------------------------------------------------------------------------

interface SeagullInstance {
  root: THREE.Group;
  leftInnerWing: THREE.Group;
  leftOuterWing: THREE.Group;
  rightInnerWing: THREE.Group;
  rightOuterWing: THREE.Group;
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  baseY: number;
  verticalAmp: number;
  angularSpeed: number;
  phase: number;
  figureEightMix: number;
  flapCycleOffset: number;
  flapFreq: number;
  scale: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  lastVx: number;
  lastVz: number;
  currentBank: number;
  currentPitch: number;
}

function createGullWingHalfGeometry(
  side: -1 | 1,
  innerLen: number,
  outerLen: number,
  tracker: ResourceTracker,
): { innerGeo: THREE.BufferGeometry; outerGeo: THREE.BufferGeometry } {
  // Inner arm wing: swept gently forward & arched like a coastal gull
  const innerShape = new THREE.Shape();
  innerShape.moveTo(0, 0.14);
  innerShape.quadraticCurveTo(innerLen * 0.5, 0.17, innerLen, 0.11);
  innerShape.lineTo(innerLen, -0.09);
  innerShape.quadraticCurveTo(innerLen * 0.5, -0.14, 0, -0.11);
  innerShape.closePath();

  const innerGeo = tracker.trackGeo(new THREE.ShapeGeometry(innerShape, 6));
  innerGeo.rotateX(-Math.PI * 0.5);
  if (side < 0) {
    innerGeo.scale(-1, 1, 1);
  }
  innerGeo.computeVertexNormals();

  // Tapered primary outer wingtip swept slightly backward
  const outerShape = new THREE.Shape();
  outerShape.moveTo(0, 0.11);
  outerShape.quadraticCurveTo(outerLen * 0.55, 0.08, outerLen, -0.06);
  outerShape.lineTo(outerLen * 0.88, -0.12);
  outerShape.quadraticCurveTo(outerLen * 0.42, -0.11, 0, -0.09);
  outerShape.closePath();

  const outerGeo = tracker.trackGeo(new THREE.ShapeGeometry(outerShape, 6));
  outerGeo.rotateX(-Math.PI * 0.5);
  if (side < 0) {
    outerGeo.scale(-1, 1, 1);
  }
  outerGeo.computeVertexNormals();

  return { innerGeo, outerGeo };
}

function buildSeagulls(tracker: ResourceTracker): { group: THREE.Group; birds: SeagullInstance[]; showBirds: () => void } {
  const group = new THREE.Group();
  group.name = 'Farol_CoastalSeagulls';

  const bodyMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.72,
      metalness: 0.02,
      side: THREE.DoubleSide,
    }),
  );
  const mantleMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdbe4ee,
      roughness: 0.76,
      metalness: 0.02,
      side: THREE.DoubleSide,
    }),
  );
  const tipMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1f2733,
      roughness: 0.78,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }),
  );
  const beakMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xeab308,
      roughness: 0.52,
      metalness: 0.05,
      side: THREE.DoubleSide,
    }),
  );

  const bodyGeo = tracker.trackGeo(new THREE.SphereGeometry(0.11, 10, 8));
  bodyGeo.scale(0.85, 0.72, 2.75);

  const tailGeo = tracker.trackGeo(new THREE.ConeGeometry(0.12, 0.24, 5));
  tailGeo.rotateX(Math.PI * 0.5);
  tailGeo.scale(1.15, 0.22, 1.0);

  const beakGeo = tracker.trackGeo(new THREE.ConeGeometry(0.028, 0.14, 6));
  beakGeo.rotateX(-Math.PI * 0.5);

  const innerLen = 0.44;
  const outerLen = 0.46;
  const rightWingGeos = createGullWingHalfGeometry(1, innerLen, outerLen, tracker);
  const leftWingGeos = createGullWingHalfGeometry(-1, innerLen, outerLen, tracker);

  // 9 birds soaring organically across Estrada do Farol, Fort Plaza & Praia do Norte cliff thermals (y ≈ 14–34m)
  const specs = [
    { cx: -6, cz: -58, rx: 22, rz: 26, y: 33.0, va: 2.2, spd: 0.26, ph: 0.2, fig: 0.18, sc: 1.08 },
    { cx: 4, cz: -24, rx: 19, rz: 28, y: 25.5, va: 2.6, spd: -0.23, ph: 1.4, fig: 0.12, sc: 0.96 },
    { cx: -10, cz: 10, rx: 24, rz: 22, y: 17.8, va: 1.9, spd: 0.29, ph: 2.7, fig: 0.22, sc: 1.04 },
    { cx: 8, cz: 34, rx: 18, rz: 20, y: 15.6, va: 1.6, spd: -0.27, ph: 3.9, fig: 0.10, sc: 0.92 },
    { cx: -4, cz: 52, rx: 26, rz: 22, y: 22.8, va: 2.8, spd: 0.22, ph: 5.1, fig: 0.25, sc: 1.12 },
    { cx: 2, cz: 66, rx: 20, rz: 18, y: 28.4, va: 3.1, spd: -0.21, ph: 0.9, fig: 0.16, sc: 1.05 },
    { cx: -14, cz: 42, rx: 28, rz: 25, y: 31.5, va: 2.4, spd: 0.19, ph: 2.1, fig: 0.20, sc: 1.16 },
    { cx: 10, cz: -6, rx: 23, rz: 24, y: 26.2, va: 2.1, spd: -0.25, ph: 4.5, fig: 0.14, sc: 1.00 },
    { cx: -2, cz: 22, rx: 16, rz: 30, y: 19.2, va: 2.0, spd: 0.31, ph: 5.8, fig: 0.08, sc: 0.94 },
  ];

  const birds: SeagullInstance[] = specs.map((sp, idx) => {
    const root = new THREE.Group();
    root.name = `Farol_Seagull_${idx}`;
    root.scale.setScalar(sp.sc);

    const body = new THREE.Mesh(bodyGeo, bodyMat);
    root.add(body);

    const tail = new THREE.Mesh(tailGeo, bodyMat);
    tail.position.set(0, 0.01, -0.34);
    root.add(tail);

    const beak = new THREE.Mesh(beakGeo, beakMat);
    beak.position.set(0, -0.005, 0.34);
    root.add(beak);

    // Right curved gull wing (inner + angled black-tipped outer primary)
    const rightInnerWing = new THREE.Group();
    rightInnerWing.position.set(0.06, 0.025, 0.02);
    rightInnerWing.add(new THREE.Mesh(rightWingGeos.innerGeo, mantleMat));

    const rightOuterWing = new THREE.Group();
    rightOuterWing.position.set(innerLen, 0, 0);
    rightOuterWing.add(new THREE.Mesh(rightWingGeos.outerGeo, tipMat));
    rightInnerWing.add(rightOuterWing);
    root.add(rightInnerWing);

    // Left curved gull wing
    const leftInnerWing = new THREE.Group();
    leftInnerWing.position.set(-0.06, 0.025, 0.02);
    leftInnerWing.add(new THREE.Mesh(leftWingGeos.innerGeo, mantleMat));

    const leftOuterWing = new THREE.Group();
    leftOuterWing.position.set(-innerLen, 0, 0);
    leftOuterWing.add(new THREE.Mesh(leftWingGeos.outerGeo, tipMat));
    leftInnerWing.add(leftOuterWing);
    root.add(leftInnerWing);

    mergeRigid(root, [rightInnerWing, rightOuterWing, leftInnerWing, leftOuterWing]);
    group.add(root);

    return {
      root,
      leftInnerWing,
      leftOuterWing,
      rightInnerWing,
      rightOuterWing,
      centerX: sp.cx,
      centerZ: sp.cz,
      radiusX: sp.rx,
      radiusZ: sp.rz,
      baseY: sp.y,
      verticalAmp: sp.va,
      angularSpeed: sp.spd,
      phase: sp.ph,
      figureEightMix: sp.fig,
      flapCycleOffset: idx * 2.37,
      flapFreq: 4.8 + (idx % 3) * 0.45,
      scale: sp.sc,
      prevX: sp.cx + Math.cos(sp.ph) * sp.rx,
      prevY: sp.y,
      prevZ: sp.cz + Math.sin(sp.ph) * sp.rz,
      lastVx: 0,
      lastVz: 1,
      currentBank: 0,
      currentPitch: 0,
    };
  });

  return { group, birds, showBirds: instanceRigs(group, birds.map((b) => b.root)) };
}

// ---------------------------------------------------------------------------
// 4. Live Roadside LED Speed-Trap Display
// ---------------------------------------------------------------------------

interface SpeedTrapRig {
  group: THREE.Group;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  strobeSprite: THREE.Sprite;
  strobeMat: THREE.SpriteMaterial;
  strobeLight: THREE.PointLight;
  triggerS: number;
  d: number;
  topSpeedKmh: number;
  lastCapturedKmh: number;
  lastCaptureWasRecord: boolean;
  displayHoldTimer: number;
  strobeTimer: number;
  cooldownTimer: number;
  armed: boolean;
  prevSkaterS: number | null;
  lastRenderKey: string;
}

function createStrobeBurstTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.18, 'rgba(255, 250, 240, 0.94)');
  grad.addColorStop(0.45, 'rgba(255, 224, 175, 0.34)');
  grad.addColorStop(1.0, 'rgba(255, 200, 140, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(half, half);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.beginPath();
  ctx.ellipse(0, 0, half * 0.96, 3.0, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, 0, 3.0, half * 0.96, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function renderSpeedTrapLedCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: 'idle' | 'approach' | 'triggered',
  speedKmh: number,
  topSpeedKmh: number,
  isRecord: boolean,
  blinkOn: boolean,
): void {
  // Deep smoked acrylic LED matrix cabinet background
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, w, h);

  // Subtle dark LED dot-matrix perforation grid
  ctx.fillStyle = 'rgba(255, 170, 60, 0.045)';
  for (let y = 12; y < h - 10; y += 12) {
    for (let x = 12; x < w - 10; x += 12) {
      ctx.fillRect(x, y, 4, 4);
    }
  }

  // Crisp amber/red inner bezel line
  ctx.strokeStyle =
    mode === 'triggered'
      ? isRecord
        ? '#facc15'
        : '#ef4444'
      : 'rgba(245, 158, 11, 0.55)';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  // Header bar
  ctx.fillStyle =
    mode === 'triggered' && isRecord && blinkOn
      ? 'rgba(250, 204, 21, 0.26)'
      : 'rgba(245, 158, 11, 0.12)';
  ctx.fillRect(14, 14, w - 28, 48);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (mode === 'triggered') {
    const headline = isRecord ? '★ NEW RECORD! ★' : '⚡ RADAR SPEED ⚡';
    ctx.fillStyle = isRecord ? (blinkOn ? '#fef08a' : '#f59e0b') : '#fca5a5';
    ctx.font = '900 30px "Barlow Condensed", "Arial Black", monospace';
    ctx.fillText(headline, w * 0.5, 39);
  } else {
    ctx.fillStyle = blinkOn ? '#fbbf24' : 'rgba(251, 191, 36, 0.58)';
    ctx.font = '900 28px "Barlow Condensed", "Arial Black", monospace';
    ctx.fillText(mode === 'approach' ? '◉ RADAR LOCKED' : '◎ RADAR ACTIVE', w * 0.5, 39);
  }

  // Main giant glowing matrix LED speed readout
  ctx.save();
  if (mode === 'idle') {
    const mainColor = blinkOn ? '#f59e0b' : '#b45309';
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = blinkOn ? 24 : 10;
    ctx.fillStyle = mainColor;
    ctx.font = '900 120px "Courier New", "Barlow Condensed", monospace';
    ctx.fillText('---', w * 0.5, h * 0.50);

    ctx.shadowBlur = 10;
    ctx.fillStyle = blinkOn ? '#fcd34d' : 'rgba(252, 211, 77, 0.58)';
    ctx.font = '900 30px "Barlow Condensed", "Arial Black", sans-serif';
    ctx.fillText('RADAR • KM/H', w * 0.5, h * 0.77);
  } else if (mode === 'approach') {
    const rounded = Math.max(0, Math.round(speedKmh));
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 22;
    ctx.fillStyle = '#fbbf24';
    ctx.font = '900 126px "Barlow Condensed", "Arial Black", monospace';
    ctx.fillText(`${rounded}`, w * 0.5, h * 0.49);

    ctx.shadowBlur = 10;
    ctx.fillStyle = '#fde68a';
    ctx.font = '900 34px "Barlow Condensed", "Arial Black", sans-serif';
    ctx.fillText('KM/H', w * 0.5, h * 0.76);
  } else {
    // Triggered flash display: blazing bright red/amber digits + KM/H!
    const rounded = Math.max(1, Math.round(speedKmh));
    const isHot = rounded >= 35 || isRecord;
    const digitColor = blinkOn
      ? isRecord
        ? '#fef08a'
        : isHot
          ? '#ff5a36'
          : '#fbbf24'
      : isHot
        ? '#ef4444'
        : '#f59e0b';
    ctx.shadowColor = isRecord ? '#facc15' : '#ff3b1f';
    ctx.shadowBlur = blinkOn ? 36 : 18;
    ctx.fillStyle = digitColor;
    ctx.font = '900 146px "Barlow Condensed", "Arial Black", monospace';
    ctx.fillText(`${rounded}`, w * 0.5, h * 0.47);

    ctx.shadowBlur = 16;
    ctx.fillStyle = blinkOn ? '#ffffff' : '#fde047';
    ctx.font = '900 44px "Barlow Condensed", "Arial Black", sans-serif';
    ctx.fillText('KM/H!', w * 0.5, h * 0.76);
  }
  ctx.restore();

  // Footer strip showing session record
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fillRect(14, h - 44, w - 28, 30);
  ctx.fillStyle = topSpeedKmh > 0 ? '#fde68a' : 'rgba(226, 232, 240, 0.58)';
  ctx.font = '800 20px "Barlow Condensed", Arial, sans-serif';
  ctx.fillText(
    topSpeedKmh > 0
      ? `TOP SPEED: ${Math.round(topSpeedKmh)} KM/H`
      : 'ESTRADA DO FAROL SPEED TRAP',
    w * 0.5,
    h - 28,
  );
}

function buildSpeedTrap(
  config: FarolSpeedTrapConfig,
  sampleGroundY: (x: number, z: number) => number,
  maxAnisotropy: number,
  tracker: ResourceTracker,
): SpeedTrapRig {
  const groundRaw = sampleGroundY(config.x, config.z);
  const groundY = Number.isFinite(groundRaw) ? groundRaw : config.y;
  // When config.y sits well above groundY, mount the recessed LED panel directly into the sculpted GLB gantry bezel!
  const mountedOnGlbGantry = Number.isFinite(config.y) && config.y > groundY + 0.6;
  const screenW = config.width ?? (mountedOnGlbGantry ? 1.06 : 1.50);
  const screenH = config.height ?? (mountedOnGlbGantry ? 0.62 : 1.02);

  const group = new THREE.Group();
  group.name = 'Farol_RoadsideSpeedTrap';
  // Face uphill so skaters bombing down the road read it head-on
  group.rotation.y = config.yaw ?? Math.PI;

  const cabinetGroup = new THREE.Group();
  group.add(cabinetGroup);

  const cabinetMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x141921,
      roughness: 0.48,
      metalness: 0.46,
    }),
  );

  let screenLocalZ = 0.014;
  let strobeLocalX = screenW * 0.38;
  let strobeLocalY = screenH * 0.5 + 0.12;

  if (mountedOnGlbGantry) {
    // Exact flush bezel mount onto Worker A's Blender radar gantry cabinet (1.06m W x 0.62m H facing -Z)
    group.position.set(config.x, config.y, config.z);

    // Slim recessed inner bezel frame anchoring the LED matrix cleanly into the GLB cabinet
    const bezel = new THREE.Mesh(
      tracker.trackGeo(new THREE.BoxGeometry(screenW + 0.06, screenH + 0.06, 0.024)),
      cabinetMat,
    );
    bezel.position.set(0, 0, 0);
    cabinetGroup.add(bezel);
    screenLocalZ = 0.015;
    strobeLocalX = screenW * 0.36;
    strobeLocalY = screenH * 0.5 + 0.16;
  } else {
    // Standalone freestanding pole + weatherproof cabinet fallback
    const cabinetCenterY = groundY + 2.45;
    const postHeight = Math.max(0.4, cabinetCenterY - groundY - 0.52);
    group.position.set(config.x, groundY, config.z);
    cabinetGroup.position.set(0, cabinetCenterY - groundY, 0);

    const shadowTex = tracker.trackTex(createSoftShadowDiscTexture());
    const shadowMat = tracker.trackMat(
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    const shadowGeo = tracker.trackGeo(new THREE.CircleGeometry(0.55, 18));
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.position.set(0, 0.015, 0);
    group.add(shadow);

    const steelMat = tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8f9aa6,
        roughness: 0.42,
        metalness: 0.74,
      }),
    );
    const safetyTrimMat = tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.38,
        metalness: 0.18,
      }),
    );

    const flange = new THREE.Mesh(
      tracker.trackGeo(new THREE.CylinderGeometry(0.18, 0.22, 0.08, 12)),
      steelMat,
    );
    flange.position.set(0, 0.04, 0);
    flange.castShadow = true;
    group.add(flange);

    const pole = new THREE.Mesh(
      tracker.trackGeo(new THREE.CylinderGeometry(0.068, 0.078, postHeight, 12)),
      steelMat,
    );
    pole.position.set(0, postHeight * 0.5, 0);
    pole.castShadow = true;
    group.add(pole);

    const boxW = screenW + 0.12;
    const boxH = screenH + 0.12;
    const boxD = 0.24;

    const housing = new THREE.Mesh(
      tracker.trackGeo(new THREE.BoxGeometry(boxW, boxH, boxD)),
      cabinetMat,
    );
    housing.castShadow = true;
    housing.receiveShadow = true;
    cabinetGroup.add(housing);

    const trimTop = new THREE.Mesh(
      tracker.trackGeo(new THREE.BoxGeometry(boxW + 0.05, 0.055, boxD + 0.02)),
      safetyTrimMat,
    );
    trimTop.position.set(0, boxH * 0.5 + 0.02, 0.01);
    cabinetGroup.add(trimTop);

    const hood = new THREE.Mesh(
      tracker.trackGeo(new THREE.BoxGeometry(boxW + 0.06, 0.045, 0.26)),
      cabinetMat,
    );
    hood.position.set(0, boxH * 0.5 + 0.05, boxD * 0.5 + 0.10);
    hood.rotation.x = 0.12;
    cabinetGroup.add(hood);

    screenLocalZ = boxD * 0.5 + 0.008;
    strobeLocalX = boxW * 0.34;
    strobeLocalY = boxH * 0.5 + 0.14;
  }

  // Crisp CanvasTexture matrix LED panel on front (+Z local -> -Z world facing uphill)
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  renderSpeedTrapLedCanvas(ctx, canvas.width, canvas.height, 'idle', 0, 0, false, true);

  const texture = tracker.trackTex(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;

  const ledScreen = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(screenW, screenH)),
    tracker.trackMat(
      new THREE.MeshBasicMaterial({
        map: texture,
        toneMapped: false,
      }),
    ),
  );
  ledScreen.position.set(0, 0, screenLocalZ);
  cabinetGroup.add(ledScreen);

  // White radar strobe flash burst sprite + local PointLight
  const strobeTex = tracker.trackTex(createStrobeBurstTexture());
  const strobeMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: strobeTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  const strobeSprite = new THREE.Sprite(strobeMat);
  strobeSprite.position.set(strobeLocalX, strobeLocalY, screenLocalZ + 0.14);
  strobeSprite.scale.set(2.4, 2.4, 1.0);
  strobeSprite.visible = false;
  cabinetGroup.add(strobeSprite);

  const strobeLight = new THREE.PointLight(0xfff7e6, 0, 16, 1.6);
  strobeLight.position.set(strobeLocalX, strobeLocalY, screenLocalZ + 0.5);
  cabinetGroup.add(strobeLight);

  return {
    group,
    canvas,
    ctx,
    texture,
    strobeSprite,
    strobeMat,
    strobeLight,
    triggerS: config.triggerS,
    d: worldToRoad(config.x, config.z).d,
    topSpeedKmh: 0,
    lastCapturedKmh: 0,
    lastCaptureWasRecord: false,
    displayHoldTimer: 0,
    strobeTimer: 0,
    cooldownTimer: 0,
    armed: true,
    prevSkaterS: null,
    lastRenderKey: '',
  };
}

// ---------------------------------------------------------------------------
// Public Factory: createFarolAtmosphere
// ---------------------------------------------------------------------------

export function createFarolAtmosphere(options: FarolAtmosphereOptions): FarolAtmosphereHandle {
  const {
    scene,
    renderer,
    sampleGroundY,
    lighthousePos,
    speedTrapPos,
    flagPositions,
    onSpeedTrapTriggered,
  } = options;

  const tracker = createResourceTracker();
  const maxAnisotropy = renderer
    ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
    : 4;

  const group = new THREE.Group();
  group.name = 'FarolAtmosphere';
  scene.add(group);

  // 1. Volumetric Rotating Lighthouse Beacon
  const beacon = buildLighthouseBeacon(lighthousePos, tracker);
  group.add(beacon.group);

  // 2. Wind-Snapping Surf Contest & Storm Warning Flags
  const { group: flagsGroup, flags } = buildWindFlags(
    flagPositions,
    sampleGroundY,
    maxAnisotropy,
    tracker,
  );
  group.add(flagsGroup);

  // 3. Soaring Coastal Seagulls
  const { group: gullsGroup, birds, showBirds } = buildSeagulls(tracker);
  group.add(gullsGroup);

  // 4. Live Roadside LED Speed-Trap Display
  const speedTrap = buildSpeedTrap(speedTrapPos, sampleGroundY, maxAnisotropy, tracker);
  group.add(speedTrap.group);

  let disposed = false;
  let internalClock = 0;
  const roadCoord = { s: 0, d: 0 };

  const triggerSpeedFlash = (capturedKmh?: number, isRecordOverride?: boolean): void => {
    if (disposed) return;
    const kmh =
      capturedKmh !== undefined
        ? Math.max(1, Math.round(capturedKmh))
        : Math.max(38, Math.round(speedTrap.lastCapturedKmh || 42));
    const isRecord =
      isRecordOverride !== undefined ? isRecordOverride : kmh > speedTrap.topSpeedKmh;
    if (kmh > speedTrap.topSpeedKmh) {
      speedTrap.topSpeedKmh = kmh;
    }
    speedTrap.lastCapturedKmh = kmh;
    speedTrap.lastCaptureWasRecord = isRecord;
    speedTrap.displayHoldTimer = 4.6;
    speedTrap.strobeTimer = 0.34;
    speedTrap.lastRenderKey = '';
  };

  const update = (
    elapsed: number,
    rawDt: number,
    skaterPos?: THREE.Vector3,
    skaterSpeedKmh?: number,
    swellIntensity = 0,
  ): void => {
    if (disposed) return;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    const t = Number.isFinite(elapsed) ? elapsed : (internalClock += dt);
    const swell = THREE.MathUtils.clamp(swellIntensity, 0, 1);

    // --- 1. Update Volumetric Lighthouse Beacon ---
    // Rotates smoothly at ~0.55 rad/s normally, accelerating cleanly to ~1.60 rad/s during Swell Rush
    const angularVel = THREE.MathUtils.lerp(0.55, 1.60, swell);
    beacon.angle = (beacon.angle + angularVel * dt) % (Math.PI * 2);
    beacon.rotor.rotation.y = beacon.angle;

    const haloPulse = 1.0 + Math.sin(t * (2.6 + swell * 3.2)) * 0.06;
    const haloScale = (6.6 + swell * 2.8) * haloPulse;
    beacon.haloSprite.scale.set(haloScale, haloScale, 1.0);
    beacon.haloMat.opacity = Math.min(1.0, 0.84 + swell * 0.16);
    beacon.coreLight.intensity = 3.4 + swell * 2.6;

    for (let i = 0; i < beacon.beamUniforms.length; i++) {
      beacon.beamUniforms[i].uTime.value = t;
      beacon.beamUniforms[i].uSwell.value = swell;
    }

    // --- 2. Update GLSL Cloth-Flutter Surf & Storm Flags ---
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      f.uniforms.uTime.value = t;
      f.uniforms.uSwell.value = swell;
    }

    // --- 3. Update Soaring Coastal Seagulls ---
    const windDriftX = Math.sin(t * 0.22) * (1.8 + swell * 4.2) + swell * 3.5;
    const windLiftY = swell * 2.4;

    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      const orbitT = t * b.angularSpeed * (1.0 + swell * 0.22) + b.phase;
      const nx =
        b.centerX +
        Math.cos(orbitT) * b.radiusX +
        Math.sin(orbitT * 2.0) * (b.radiusX * b.figureEightMix) +
        windDriftX;
      const nz = b.centerZ + Math.sin(orbitT) * b.radiusZ;
      const ny =
        b.baseY +
        windLiftY +
        Math.sin(orbitT * 1.5 + b.flapCycleOffset) * b.verticalAmp +
        Math.cos(t * 0.7 + i) * (0.45 + swell * 0.65);

      const invDt = dt > 1e-4 ? 1.0 / dt : 60.0;
      const vx = (nx - b.prevX) * invDt;
      const vy = (ny - b.prevY) * invDt;
      const vz = (nz - b.prevZ) * invDt;
      const horizSpeed = Math.hypot(vx, vz);

      if (horizSpeed > 0.05) {
        const yaw = Math.atan2(vx, vz);
        b.root.rotation.y = yaw;

        // Lateral turn acceleration drives natural aerodynamic wing banking
        const ax = (vx - b.lastVx) * invDt;
        const az = (vz - b.lastVz) * invDt;
        const fwdX = vx / horizSpeed;
        const fwdZ = vz / horizSpeed;
        const rightX = -fwdZ;
        const rightZ = fwdX;
        const latAccel = ax * rightX + az * rightZ;
        const targetBank = THREE.MathUtils.clamp(-latAccel * 0.14, -0.58, 0.58);
        const targetPitch = THREE.MathUtils.clamp(-vy / (horizSpeed + 2.5), -0.32, 0.32);

        const blend = Math.min(1, dt * 4.5);
        b.currentBank += (targetBank - b.currentBank) * blend;
        b.currentPitch += (targetPitch - b.currentPitch) * blend;
        b.root.rotation.x = b.currentPitch;
        b.root.rotation.z = b.currentBank;

        b.lastVx = vx;
        b.lastVz = vz;
      }

      b.root.position.set(nx, ny, nz);
      b.prevX = nx;
      b.prevY = ny;
      b.prevZ = nz;

      // Smooth flapping + gliding cycle (more energetic flaps when climbing or during Atlantic swell gusts)
      const cyclePos = (t * 0.24 + b.flapCycleOffset) % 1.0;
      const glideBias = swell * 0.16 + Math.max(0, vy) * 0.08;
      const flapWindow = Math.min(0.68, 0.34 + glideBias);
      let flapBlend = 0.0;
      if (cyclePos < flapWindow) {
        const u = cyclePos / Math.max(0.05, flapWindow);
        flapBlend = Math.sin(u * Math.PI);
      }

      const flapPhase = t * b.flapFreq * (1.0 + swell * 0.25) + b.flapCycleOffset * 3.1;
      const flapWave = Math.sin(flapPhase);
      const outerLag = Math.sin(flapPhase - 0.72);

      // Gliding dihedral: subtle iconic gull M-shape (inner slightly up, outer slightly bowed down)
      const glideInner = 0.16 + Math.sin(t * 1.4 + i) * 0.03;
      const glideOuter = -0.22;

      const innerAngle = THREE.MathUtils.lerp(glideInner, flapWave * 0.56 + 0.08, flapBlend);
      const outerAngle = THREE.MathUtils.lerp(glideOuter, outerLag * 0.44 - 0.12, flapBlend);

      b.rightInnerWing.rotation.z = innerAngle;
      b.rightOuterWing.rotation.z = outerAngle;
      b.leftInnerWing.rotation.z = -innerAngle;
      b.leftOuterWing.rotation.z = -outerAngle;
    }
    showBirds();

    // --- 4. Update Roadside LED Speed-Trap Display ---
    if (speedTrap.cooldownTimer > 0) {
      speedTrap.cooldownTimer = Math.max(0, speedTrap.cooldownTimer - dt);
    }
    if (speedTrap.displayHoldTimer > 0) {
      speedTrap.displayHoldTimer = Math.max(0, speedTrap.displayHoldTimer - dt);
    }

    let approachSpeed = 0;
    let isApproaching = false;

    if (skaterPos) {
      const { s, d } = worldToRoad(skaterPos.x, skaterPos.z, roadCoord);
      const prevS = speedTrap.prevSkaterS;
      const kmh = skaterSpeedKmh !== undefined && Number.isFinite(skaterSpeedKmh) ? skaterSpeedKmh : 0;

      // Immediately re-arm if skater shuttles or climbs well uphill of triggerS
      if (s < speedTrap.triggerS - 16.0) {
        speedTrap.armed = true;
        speedTrap.cooldownTimer = 0;
      }

      // Check downhill pass across triggerS (s grows downhill)
      const movingDownhill = prevS !== null ? s > prevS + 0.01 : kmh > 4;
      const crossedLine =
        prevS !== null &&
        prevS < speedTrap.triggerS &&
        s >= speedTrap.triggerS &&
        Math.abs(d - speedTrap.d) < 16.5;

      const insideTriggerBand =
        movingDownhill &&
        s >= speedTrap.triggerS - 0.5 &&
        s <= speedTrap.triggerS + 3.2 &&
        Math.abs(d - speedTrap.d) < 16.5;

      if (speedTrap.armed && speedTrap.cooldownTimer <= 0 && kmh >= 6 && (crossedLine || insideTriggerBand)) {
        const roundedKmh = Math.max(1, Math.round(kmh));
        const isRecord = roundedKmh > speedTrap.topSpeedKmh;
        if (isRecord) {
          speedTrap.topSpeedKmh = roundedKmh;
        }
        speedTrap.armed = false;
        speedTrap.cooldownTimer = 7.5;
        triggerSpeedFlash(roundedKmh, isRecord);
        onSpeedTrapTriggered?.(roundedKmh, isRecord);
      } else if (
        speedTrap.displayHoldTimer <= 0 &&
        s < speedTrap.triggerS &&
        speedTrap.triggerS - s < 28.0 &&
        kmh >= 8 &&
        Math.abs(d - speedTrap.d) < 16.0
      ) {
        isApproaching = true;
        approachSpeed = kmh;
      }

      speedTrap.prevSkaterS = s;
    }

    // Crisp double-pop white strobe flash decay
    if (speedTrap.strobeTimer > 0) {
      speedTrap.strobeTimer = Math.max(0, speedTrap.strobeTimer - dt);
      const u = speedTrap.strobeTimer / 0.34; // 1 -> 0
      // Double camera/radar flash envelope
      const primary = Math.pow(Math.max(0, (u - 0.45) / 0.55), 1.6);
      const secondary = Math.sin(THREE.MathUtils.clamp(u / 0.45, 0, 1) * Math.PI) * 0.65;
      const flash = Math.max(primary, secondary);
      speedTrap.strobeSprite.visible = flash > 0.02;
      speedTrap.strobeMat.opacity = Math.min(1.0, flash * 1.15);
      const s = 1.6 + flash * 2.6;
      speedTrap.strobeSprite.scale.set(s, s, 1.0);
      speedTrap.strobeLight.intensity = flash * 9.5;
    } else if (speedTrap.strobeSprite.visible) {
      speedTrap.strobeSprite.visible = false;
      speedTrap.strobeMat.opacity = 0;
      speedTrap.strobeLight.intensity = 0;
    }

    // Throttled LED CanvasTexture redraw (only when visible state or blink tick changes)
    const mode: 'idle' | 'approach' | 'triggered' =
      speedTrap.displayHoldTimer > 0
        ? 'triggered'
        : isApproaching
          ? 'approach'
          : 'idle';
    const blinkHz = mode === 'triggered' ? 6.5 : 1.6;
    // The screen faces uphill: it only blinks for someone who can see it
    const { prevSkaterS, triggerS } = speedTrap;
    const isSeen = prevSkaterS === null || (prevSkaterS > triggerS - 45 && prevSkaterS < triggerS + 5);
    const blinkOn = (mode === 'idle' && !isSeen) || Math.floor(t * blinkHz) % 2 === 0;
    const shownKmh =
      mode === 'triggered'
        ? speedTrap.lastCapturedKmh
        : mode === 'approach'
          ? Math.round(approachSpeed)
          : 0;
    const renderKey = `${mode}|${shownKmh}|${Math.round(speedTrap.topSpeedKmh)}|${speedTrap.lastCaptureWasRecord ? 1 : 0}|${blinkOn ? 1 : 0}`;
    if (renderKey !== speedTrap.lastRenderKey) {
      speedTrap.lastRenderKey = renderKey;
      renderSpeedTrapLedCanvas(
        speedTrap.ctx,
        speedTrap.canvas.width,
        speedTrap.canvas.height,
        mode,
        shownKmh,
        speedTrap.topSpeedKmh,
        speedTrap.lastCaptureWasRecord,
        blinkOn,
      );
      speedTrap.texture.needsUpdate = true;
    }
  };

  const resetSpeedTrap = (): void => {
    speedTrap.topSpeedKmh = 0;
    speedTrap.lastCapturedKmh = 0;
    speedTrap.lastCaptureWasRecord = false;
    speedTrap.displayHoldTimer = 0;
    speedTrap.strobeTimer = 0;
    speedTrap.cooldownTimer = 0;
    speedTrap.armed = true;
    speedTrap.prevSkaterS = null;
    speedTrap.lastRenderKey = '';
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    scene.remove(group);
    disposeMerged(group);
    tracker.disposeAll();
  };

  // Seed initial frame cleanly
  update(0, 0, undefined, 0, 0);

  return {
    group,
    update,
    triggerSpeedFlash: () => triggerSpeedFlash(),
    getTopSpeedKmh: () => speedTrap.topSpeedKmh,
    resetSpeedTrap,
    dispose,
  };
}
