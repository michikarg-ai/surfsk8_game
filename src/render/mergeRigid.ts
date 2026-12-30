import * as THREE from 'three';

interface Bucket {
  meshes: THREE.Mesh[];
  material: THREE.Material;
  palette: boolean;
}

/** One material for all plain painted parts: colour, roughness, metalness and glow sit in the vertices. */
const palettes = new Map<string, THREE.MeshStandardMaterial>();

function palette(side: THREE.Side, flat: boolean): THREE.MeshStandardMaterial {
  const key = `${side}|${flat}`;
  let material = palettes.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ vertexColors: true, side, flatShading: flat });
    material.name = 'Merged_Paint';
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aGloss;\nattribute vec3 aGlow;\nvarying vec2 vGloss;\nvarying vec3 vGlow;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGloss = aGloss;\nvGlow = aGlow;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGloss;\nvarying vec3 vGlow;')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vGloss.x;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vGloss.y;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vGlow;');
    };
    material.customProgramCacheKey = () => 'merged-paint';
    palettes.set(key, material);
  }
  return material;
}

function isPlain(m: THREE.Material): m is THREE.MeshStandardMaterial {
  const s = m as THREE.MeshStandardMaterial;
  return (
    m.type === 'MeshStandardMaterial' &&
    !Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile') &&
    !m.transparent &&
    m.alphaTest === 0 &&
    m.depthWrite &&
    !m.polygonOffset &&
    !s.wireframe &&
    ![s.map, s.normalMap, s.bumpMap, s.roughnessMap, s.metalnessMap, s.emissiveMap, s.aoMap, s.alphaMap, s.envMap, s.lightMap].some(Boolean)
  );
}

/**
 * Joins the meshes below `root` that never move against each other. `pivots` are objects that are animated: their
 * parts are joined among themselves. Meshes for which `keep` is true, hidden, skinned and instanced ones stay.
 */
export function mergeRigid(
  root: THREE.Object3D,
  pivots: readonly THREE.Object3D[] = [],
  keep: (mesh: THREE.Mesh) => boolean = () => false
): void {
  root.updateMatrixWorld(true);
  for (const pivot of [root, ...pivots]) {
    const buckets = new Map<string, Bucket>();
    const collect = (o: THREE.Object3D): void => {
      if (o !== pivot && (pivots.includes(o) || !o.visible)) return;
      const mesh = o as THREE.Mesh;
      const special = (o as THREE.SkinnedMesh).isSkinnedMesh || (o as THREE.InstancedMesh).isInstancedMesh;
      if (o !== pivot && mesh.isMesh && !special && !Array.isArray(mesh.material) && !keep(mesh)) {
        const { material } = mesh;
        const plain = isPlain(material);
        const key = plain
          ? `${material.side}|${material.flatShading}`
          : `${material.uuid}|${Object.keys(mesh.geometry.attributes).sort()}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { meshes: [], material: plain ? palette(material.side, material.flatShading) : material, palette: plain };
          buckets.set(key, bucket);
        }
        bucket.meshes.push(mesh);
      }
      o.children.forEach(collect);
    };
    collect(pivot);

    const toPivot = pivot.matrixWorld.clone().invert();
    for (const { meshes, material, palette: plain } of buckets.values()) {
      if (meshes.length < 2) continue;
      const fused = new THREE.Mesh(fuse(meshes, toPivot, plain), material);
      fused.name = 'Merged';
      fused.castShadow = meshes.some((m) => m.castShadow);
      fused.receiveShadow = meshes.some((m) => m.receiveShadow);
      fused.renderOrder = meshes[0].renderOrder;
      for (const mesh of meshes) {
        // Something may still hang below the mesh, so only an empty one leaves the tree
        if (mesh.children.length === 0) mesh.removeFromParent();
        else mesh.layers.disableAll();
      }
      pivot.add(fused);
    }
  }
}

function fuse(meshes: THREE.Mesh[], toPivot: THREE.Matrix4, plain: boolean): THREE.BufferGeometry {
  const names = plain ? ['position', 'normal'] : Object.keys(meshes[0].geometry.attributes);
  const total = meshes.reduce((n, m) => n + m.geometry.attributes.position.count, 0);
  const data = new Map(names.map((n) => [n, new Float32Array(total * meshes[0].geometry.attributes[n].itemSize)]));
  const color = new Float32Array(plain ? total * 3 : 0);
  const gloss = new Float32Array(plain ? total * 2 : 0);
  const glow = new Float32Array(plain ? total * 3 : 0);
  const index: number[] = [];
  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const tint = new THREE.Color();
  const vertex = new THREE.Color();
  let base = 0;
  for (const mesh of meshes) {
    const { geometry } = mesh;
    const { count } = geometry.attributes.position;
    matrix.multiplyMatrices(toPivot, mesh.matrixWorld);
    normalMatrix.getNormalMatrix(matrix);
    for (const name of names) {
      const from = geometry.attributes[name];
      const to = data.get(name)!;
      const size = from.itemSize;
      for (let i = 0; i < count; i++) {
        if (name === 'position' || name === 'normal') {
          v.fromBufferAttribute(from, i);
          if (name === 'position') v.applyMatrix4(matrix);
          else v.applyMatrix3(normalMatrix).normalize();
          v.toArray(to, (base + i) * 3);
        } else {
          for (let k = 0; k < size; k++) to[(base + i) * size + k] = from.getComponent(i, k);
        }
      }
    }
    if (plain) {
      const m = mesh.material as THREE.MeshStandardMaterial;
      const e = m.emissive.clone().multiplyScalar(m.emissiveIntensity);
      for (let i = base; i < base + count; i++) {
        tint.copy(m.color);
        if (m.vertexColors && geometry.attributes.color) tint.multiply(vertex.fromBufferAttribute(geometry.attributes.color, i - base));
        tint.toArray(color, i * 3);
        gloss[i * 2] = m.roughness;
        gloss[i * 2 + 1] = m.metalness;
        e.toArray(glow, i * 3);
      }
    }
    const mirrored = matrix.determinant() < 0;
    const n = geometry.index?.count ?? count;
    for (let i = 0; i < n; i += 3) {
      const at = (k: number): number => base + (geometry.index ? geometry.index.getX(i + k) : i + k);
      index.push(at(0), at(mirrored ? 2 : 1), at(mirrored ? 1 : 2));
    }
    base += count;
  }
  const out = new THREE.BufferGeometry();
  for (const name of names) {
    out.setAttribute(name, new THREE.BufferAttribute(data.get(name)!, meshes[0].geometry.attributes[name].itemSize));
  }
  if (plain) {
    out.setAttribute('color', new THREE.BufferAttribute(color, 3));
    out.setAttribute('aGloss', new THREE.BufferAttribute(gloss, 2));
    out.setAttribute('aGlow', new THREE.BufferAttribute(glow, 3));
  }
  out.setIndex(index);
  return out;
}

/**
 * Draws several animated copies of the same small rig with one call per part. The rigs stay in the tree as matrices;
 * call the returned function after they were posed.
 */
export function instanceRigs(group: THREE.Object3D, rigs: readonly THREE.Object3D[]): () => void {
  const partsOf = (rig: THREE.Object3D): THREE.Mesh[] => {
    const parts: THREE.Mesh[] = [];
    rig.traverse((o) => (o as THREE.Mesh).isMesh && parts.push(o as THREE.Mesh));
    return parts;
  };
  const rigParts = rigs.map(partsOf);
  const drawn = rigParts[0].map((part, p) => {
    const mesh = new THREE.InstancedMesh(part.geometry, part.material, rigs.length);
    mesh.name = 'Merged';
    mesh.frustumCulled = false;
    rigParts.forEach((parts) => {
      if (parts[p].geometry !== part.geometry) parts[p].geometry.dispose();
      parts[p].layers.disableAll();
    });
    group.add(mesh);
    return mesh;
  });
  const toGroup = new THREE.Matrix4();
  const matrix = new THREE.Matrix4();
  return () => {
    group.updateWorldMatrix(true, false);
    toGroup.copy(group.matrixWorld).invert();
    rigs.forEach((rig, r) => {
      rig.updateMatrixWorld(true);
      rigParts[r].forEach((part, p) => drawn[p].setMatrixAt(r, matrix.multiplyMatrices(toGroup, part.matrixWorld)));
    });
    for (const mesh of drawn) mesh.instanceMatrix.needsUpdate = true;
  };
}

/** Frees the joined geometries below `root`; their owners only know the original parts. */
export function disposeMerged(root: THREE.Object3D): void {
  root.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh && o.name === 'Merged') (o as THREE.InstancedMesh).dispose();
    if ((o as THREE.Mesh).isMesh && o.name === 'Merged') (o as THREE.Mesh).geometry.dispose();
  });
}
