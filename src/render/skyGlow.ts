import * as THREE from 'three';

const WIDTH = 256;
const HEIGHT = 128;
const THRESHOLD = 0.82;
/** Three box blurs in a row are close to a Gaussian; a row covers half the angle of a column. */
const RADIUS_X = 2;
const RADIUS_Y = 4;

/** Black until `bakeSkyGlow` has run. */
export function createSkyGlow(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(WIDTH * HEIGHT * 4), WIDTH, HEIGHT);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The bright part of an equirectangular sky photo, blurred once at load. Added to the sky it does what the bloom
 * pass does on desktop (light spills over the trees in front of the sun) for one texture read.
 */
export function bakeSkyGlow(glow: THREE.DataTexture, image: CanvasImageSource): void {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  // Row 0 of a data texture is the bottom of the picture
  ctx.setTransform(1, 0, 0, -1, 0, HEIGHT);
  ctx.drawImage(image, 0, 0, WIDTH, HEIGHT);
  const { data } = ctx.getImageData(0, 0, WIDTH, HEIGHT);

  let light: Float32Array = new Float32Array(WIDTH * HEIGHT * 3);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const rgb = [0, 1, 2].map((k) => (data[i * 4 + k] / 255) ** 2.2);
    const luma = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    const share = Math.max(0, luma - THRESHOLD) / (1 - THRESHOLD);
    for (let k = 0; k < 3; k++) light[i * 3 + k] = rgb[k] * share;
  }
  for (let pass = 0; pass < 3; pass++) {
    light = blur(light, RADIUS_X, 0);
    light = blur(light, 0, RADIUS_Y);
  }
  const out = glow.image.data as Uint8Array;
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.round(light[i * 3 + k] * 255);
    out[i * 4 + 3] = 255;
  }
  glow.needsUpdate = true;
}

function blur(source: Float32Array, rx: number, ry: number): Float32Array {
  const out = new Float32Array(source.length);
  const steps = 2 * Math.max(rx, ry) + 1;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      for (let s = 0; s < steps; s++) {
        const sx = rx ? (x + s - rx + WIDTH) % WIDTH : x;
        const sy = ry ? Math.min(HEIGHT - 1, Math.max(0, y + s - ry)) : y;
        for (let k = 0; k < 3; k++) out[(y * WIDTH + x) * 3 + k] += source[(sy * WIDTH + sx) * 3 + k] / steps;
      }
    }
  }
  return out;
}
