import * as THREE from 'three';
import type { SunShadows } from './SunShadows';

/** Other geometries a mesh may be drawn with later (detail levels). */
const alternatives = new WeakMap<THREE.Object3D, readonly THREE.BufferGeometry[]>();

export function registerDetailLevels(mesh: THREE.Object3D, geometries: readonly THREE.BufferGeometry[]): void {
  alternatives.set(mesh, geometries);
}

const absent = new WeakMap<THREE.Object3D, () => THREE.Object3D[]>();

/** For a group that takes its children out of the scene while nobody sees them. */
export function registerAbsent(group: THREE.Object3D, list: () => THREE.Object3D[]): void {
  absent.set(group, list);
}

/** Things that stay in the scene, hidden, while another park is loaded. */
const ONLY_IN: Record<string, readonly string[]> = {
  Pacifica_SkyDome_360: ['pacifica_bowl', 'dogtown_pool'],
  Nazare_Atlantic_SkyDome: ['nazare_farol'],
  AirportFlyoverRoot: ['airport_skatepark'],
  PacificPelicanFlyoverRoot: ['pacifica_bowl'],
  PacificDolphinPodRoot: ['pacifica_bowl', 'nazare_farol'],
  PacificSwellSeaSpray: ['pacifica_bowl'],
  PacificBeachLifeRoot: ['pacifica_bowl'],
  Pacifica_TacoChefQuest_Root: ['pacifica_bowl'],
  Dogtown_NeighborEvent_Root: ['dogtown_pool'],
  NazareBigWavesRoot: ['nazare_farol'],
  ScooterRiderNPC: ['im_gefilde'],
  ParkCrewEncounters: ['airport_skatepark', 'im_gefilde', 'pacifica_bowl', 'aschheim'],
};
const ONLY_AT_NIGHT = 'AfterHoursWanted';

/**
 * Draws everything of this park once into a single pixel, hidden things and all detail levels included. A phone
 * uploads textures and vertices and finishes compiling when something is first drawn; in the middle of a ride that is
 * a visible hitch, here it is part of loading.
 */
export function prewarm(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  parkId: string,
  isNight: boolean,
  textures: readonly THREE.Texture[],
  sunShadows: SunShadows
): void {
  if (renderer.getContext().isContextLost()) return;
  for (const texture of textures) renderer.initTexture(texture);

  const undo: Array<() => void> = [];
  const levels: Array<{ mesh: THREE.Mesh; list: readonly THREE.BufferGeometry[] }> = [];
  const others: THREE.Object3D[] = [];

  const visit = (o: THREE.Object3D, wasShown: boolean): void => {
    const shown = wasShown && o.visible;
    if ((o as THREE.Light).isLight) {
      // The number of lights is part of every shader: it has to stay what it is during the ride
      if (!shown && o.visible) {
        o.visible = false;
        undo.push(() => (o.visible = true));
      }
      return;
    }
    if (!o.visible) {
      o.visible = true;
      undo.push(() => (o.visible = false));
    }
    const drawn = o as THREE.Mesh;
    if (drawn.isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints || (o as THREE.Line).isLine) {
      const culled = o.frustumCulled;
      o.frustumCulled = false;
      if (culled) undo.push(() => (o.frustumCulled = true));
      const list = alternatives.get(o);
      if (list) levels.push({ mesh: drawn, list });
      else others.push(o);
    }
    for (const child of absent.get(o)?.() ?? []) {
      if (child.parent) continue;
      o.add(child);
      undo.push(() => o.remove(child));
    }
    for (const child of o.children) visit(child, shown);
  };
  for (const o of scene.children) {
    const foreign = ONLY_IN[o.name] && !ONLY_IN[o.name].includes(parkId);
    if (foreign || o.name === 'PostFX_CoverageReset' || (o.name === ONLY_AT_NIGHT && !isNight)) continue;
    visit(o, true);
  }

  const { autoUpdate } = renderer.shadowMap;
  const viewport = renderer.getViewport(new THREE.Vector4());
  const scissor = renderer.getScissor(new THREE.Vector4());
  const scissorTest = renderer.getScissorTest();
  const { mask } = camera.layers;
  try {
    renderer.shadowMap.autoUpdate = false;
    renderer.setViewport(0, 0, 1, 1);
    renderer.setScissor(0, 0, 1, 1);
    renderer.setScissorTest(true);
    camera.layers.enableAll(); // people out of the picture sit on the shadow layer
    renderer.compile(scene, camera);
    sunShadows.warmUp();
    renderer.render(scene, camera);

    // The remaining detail levels, without drawing the rest again
    for (const o of others) {
      const before = o.layers.mask;
      o.layers.mask = 0;
      undo.push(() => (o.layers.mask = before));
    }
    const count = Math.max(0, ...levels.map((l) => l.list.length));
    for (const { mesh } of levels) {
      const { geometry } = mesh;
      const before = mesh.layers.mask;
      undo.push(() => {
        mesh.geometry = geometry;
        mesh.layers.mask = before;
      });
    }
    for (let i = 0; i < count; i++) {
      for (const { mesh, list } of levels) {
        if (list[i]) mesh.geometry = list[i];
        else mesh.layers.mask = 0;
      }
      renderer.render(scene, camera);
    }
  } finally {
    camera.layers.mask = mask;
    renderer.setScissorTest(scissorTest);
    renderer.setScissor(scissor);
    renderer.setViewport(viewport);
    renderer.shadowMap.autoUpdate = autoUpdate;
    for (let i = undo.length - 1; i >= 0; i--) undo[i]();
  }
}
