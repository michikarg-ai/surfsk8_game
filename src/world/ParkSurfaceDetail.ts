import * as THREE from 'three';
import { resolveAssetUrl } from '../utils/assetUrl';

export type SurfaceDetailQuality = 'high' | 'medium' | 'low';

const VERTEX_PARS = /* glsl */ `#include <common>
  varying vec3 vDetailWorldPos;`;

const VERTEX_MAIN = /* glsl */ `#include <begin_vertex>
  vDetailWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`;

const FRAGMENT_PARS = /* glsl */ `#include <common>
  varying vec3 vDetailWorldPos;
  uniform sampler2D uDetailTex;

  // World-space tilt (xyz) and signed grain (w) of the detail layers, shared by the chunks below.
  vec4 parkDetail = vec4(0.0);

  // rot = (cos, sin) turns the plane coordinates; the tilt is turned back afterwards.
  vec3 parkDetailTap(vec2 p, vec2 dx, vec2 dy, vec2 rot, float freq) {
    mat2 m = mat2(rot.x, rot.y, -rot.y, rot.x);
    vec3 t = textureGrad(uDetailTex, m * p * freq, m * dx * freq, m * dy * freq).rgb - 0.5;
    return vec3(t.xy * m, t.z);
  }

  vec4 parkDetailTriplanar(vec3 p, vec3 dx, vec3 dy, vec3 w, vec2 rot, float freq) {
    vec4 sum = vec4(0.0);
    if (w.y > 0.01) {
      vec3 t = parkDetailTap(p.xz, dx.xz, dy.xz, rot, freq);
      sum += w.y * vec4(t.x, 0.0, t.y, t.z);
    }
    if (w.x > 0.01) {
      vec3 t = parkDetailTap(p.zy, dx.zy, dy.zy, rot, freq);
      sum += w.x * vec4(0.0, t.y, t.x, t.z);
    }
    if (w.z > 0.01) {
      vec3 t = parkDetailTap(p.xy, dx.xy, dy.xy, rot, freq);
      sum += w.z * vec4(t.x, t.y, 0.0, t.z);
    }
    return sum;
  }`;

const FRAGMENT_ALBEDO = /* glsl */ `#include <map_fragment>
  {
    float dist = length(vViewPosition);
    float nearFade = 1.0 - smoothstep(5.0, 24.0, dist);
    float farFade = 1.0 - smoothstep(16.0, 55.0, dist);
    vec3 dpx = dFdx(vDetailWorldPos);
    vec3 dpy = dFdy(vDetailWorldPos);

    #ifdef PARK_DETAIL_HIGH
      // Unsharp mask against a blurrier mip. Clamped, so scan chart borders cannot ring.
      vec3 soft = texture2D(map, vMapUv, 1.6).rgb;
      diffuseColor.rgb += clamp((sampledDiffuseColor.rgb - soft) * 0.55, -0.045, 0.045) * farFade;
    #endif

    if (farFade > 0.0) {
      vec3 w = pow(abs(inverseTransformDirection(normalize(vNormal), viewMatrix)), vec3(4.0));
      w /= w.x + w.y + w.z;

      // Grass and leaf litter are saturated or dark; bare concrete is grey. Paint keeps its hue
      // because the grain only scales brightness.
      vec3 scan = sampledDiffuseColor.rgb;
      float hi = max(scan.r, max(scan.g, scan.b));
      float lo = min(scan.r, min(scan.g, scan.b));
      float bare = (1.0 - smoothstep(0.25, 0.7, (hi - lo) / max(hi, 0.02))) * smoothstep(0.015, 0.08, hi);
      float amount = mix(0.35, 1.0, bare);

      // Broad layer: 5.3 m tile, turned 37 degrees against the fine one so neither repeat shows.
      vec4 d = parkDetailTriplanar(vDetailWorldPos, dpx, dpy, w, vec2(0.7986, 0.6018), 0.1887)
             * vec4(0.55, 0.55, 0.55, 0.8) * farFade;
      #ifdef PARK_DETAIL_HIGH
        // Fine layer: 1.9 m tile, about 2 mm per texel.
        if (nearFade > 0.0) {
          d += parkDetailTriplanar(vDetailWorldPos, dpx, dpy, w, vec2(0.9925, 0.1219), 0.5263)
             * vec4(1.0, 1.0, 1.0, 0.9) * nearFade;
        }
      #endif
      parkDetail = d * amount;
      diffuseColor.rgb *= clamp(1.0 + parkDetail.w * 0.55, 0.7, 1.3);
    }
  }`;

const FRAGMENT_ROUGHNESS = /* glsl */ `#include <roughnessmap_fragment>
  // Pores and pits (dark grain) are rougher than the trowelled skin.
  roughnessFactor = clamp(roughnessFactor - parkDetail.w * 0.45, 0.35, 1.0);`;

const FRAGMENT_NORMAL = /* glsl */ `#include <normal_fragment_maps>
  {
    vec3 tilt = (viewMatrix * vec4(parkDetail.xyz, 0.0)).xyz;
    normal = normalize(normal + (tilt - normal * dot(tilt, normal)) * 0.95);
  }`;

/**
 * World-space concrete grain for the photo-scanned parks, whose materials only have a colour map.
 *
 * One packed 1024 px texture (scripts/extract_concrete_detail.py) is projected triplanar, because
 * the scan UVs are fragmented. 'high' uses two layers plus map sharpening, 'medium' the broad layer
 * only, and 'low' restores the stock shader and frees the texture.
 */
export class ParkSurfaceDetail {
  private materials: THREE.MeshStandardMaterial[] = [];
  private texture: THREE.Texture | null = null;
  private loading = false;
  private quality: SurfaceDetailQuality = 'high';
  private token = 0;
  private maxAnisotropy = 1;
  private readonly uniform: THREE.IUniform<THREE.Texture | null> = { value: null };

  /** Takes over the materials of the park that has just been attached. */
  public attach(materials: THREE.MeshStandardMaterial[], quality: SurfaceDetailQuality, maxAnisotropy: number): void {
    this.clear();
    this.materials = materials.slice();
    this.quality = quality;
    this.maxAnisotropy = maxAnisotropy;
    this.refresh();
  }

  public setQuality(quality: SurfaceDetailQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.refresh();
  }

  /** Drops the texture and the material references. The park owner disposes the materials. */
  public clear(): void {
    this.materials = [];
    this.releaseTexture();
  }

  private releaseTexture(): void {
    this.token++;
    this.loading = false;
    this.texture?.dispose();
    this.texture = null;
    this.uniform.value = null;
  }

  private refresh(): void {
    if (this.materials.length === 0) return;
    if (this.quality === 'low') {
      for (const mat of this.materials) this.restore(mat);
      this.releaseTexture();
      return;
    }
    if (this.texture) {
      for (const mat of this.materials) this.patch(mat);
      return;
    }
    if (this.loading) return;
    this.loading = true;
    const token = ++this.token;
    new THREE.TextureLoader()
      .loadAsync(resolveAssetUrl('textures/concrete_detail_1024.jpg?v=1'))
      .then((tex) => {
        if (token !== this.token) {
          tex.dispose();
          return;
        }
        this.loading = false;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.NoColorSpace;
        tex.anisotropy = Math.min(4, this.maxAnisotropy);
        this.texture = tex;
        this.uniform.value = tex;
        for (const mat of this.materials) this.patch(mat);
      })
      .catch((err) => {
        // The park simply keeps its plain scan material.
        if (token === this.token) this.loading = false;
        console.warn('Concrete detail texture unavailable', err);
      });
  }

  private patch(mat: THREE.MeshStandardMaterial): void {
    const high = this.quality === 'high';
    mat.defines = mat.defines ?? {};
    if (high) mat.defines.PARK_DETAIL_HIGH = '';
    else delete mat.defines.PARK_DETAIL_HIGH;
    mat.customProgramCacheKey = () => 'park_surface_detail_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uDetailTex = this.uniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', VERTEX_PARS)
        .replace('#include <begin_vertex>', VERTEX_MAIN);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', FRAGMENT_PARS)
        .replace('#include <map_fragment>', FRAGMENT_ALBEDO)
        .replace('#include <roughnessmap_fragment>', FRAGMENT_ROUGHNESS)
        .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL);
    };
    mat.needsUpdate = true;
  }

  private restore(mat: THREE.MeshStandardMaterial): void {
    if (mat.defines) delete mat.defines.PARK_DETAIL_HIGH;
    mat.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
    mat.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
    mat.needsUpdate = true;
  }
}
