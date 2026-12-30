// Compares src/world/FarolRoad.ts with the generator (scripts/generate_nazare_farol.py) and the shipped heightfield.
// Usage: node scripts/check_farol_road.mjs   (needs python3 with numpy; not Blender)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const js = buildSync({
  entryPoints: [resolve(root, 'src/world/FarolRoad.ts')],
  bundle: true,
  format: 'esm',
  write: false,
}).outputFiles[0].text;
const road = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const points = [];
for (let s = -114; s <= 60; s += 1.7) for (let d = -30; d <= 20; d += 2.5) points.push([s, d]);

// Run only the generator's constants and pure math (everything before the texture code), without Blender
const py = `
import json, sys, types
for name in ('bpy', 'bmesh', 'mathutils'):
    m = types.ModuleType(name); m.__getattr__ = lambda _n: object; sys.modules[name] = m
src = open(sys.argv[1]).read()
ns = {'__name__': 'farol', '__file__': sys.argv[1]}
exec(compile(src[:src.index('def _tileable_value_noise_2d')], sys.argv[1], 'exec'), ns)
out = []
for s, d in json.load(sys.stdin):
    x, z = ns['road_to_world'](s, d)[:2]
    y = float(ns['evaluate_road_base_y'](s)) + float(ns['road_bank_y'](s, d))
    out.append([float(x), float(z), y])
json.dump(out, sys.stdout)
`;
const expected = JSON.parse(
  execFileSync('python3', ['-c', py, resolve(root, 'scripts/generate_nazare_farol.py')], {
    input: JSON.stringify(points),
    maxBuffer: 1 << 26,
  }).toString()
);

let maxPos = 0;
let maxY = 0;
let maxBack = 0;
points.forEach(([s, d], i) => {
  const p = road.roadToWorld(s, d);
  const [x, z, y] = expected[i];
  maxPos = Math.max(maxPos, Math.hypot(p.x - x, p.z - z));
  if (s <= 20) maxY = Math.max(maxY, Math.abs(road.roadGradeY(s) + road.roadBankY(s, d) - y));
  const back = road.worldToRoad(p.x, p.z);
  maxBack = Math.max(maxBack, Math.hypot(back.s - s, back.d - d));
});

// Heightfield on the bare centreline (skipping the rollers and the truck) against the formula
const g = JSON.parse(readFileSync(resolve(root, 'public/models/nazare_farol_lidar.json'), 'utf8'));
const grid = g.grid.flat();
let maxField = 0;
for (let s = -108; s < 0; s += 0.5) {
  const { rollers, truck } = road.FAROL_FEATURES;
  if ((s > rollers.s0 - 1 && s < rollers.s1 + 1) || (s > truck.plankS0 - 1 && s < truck.exitS + 1)) continue;
  const p = road.roadToWorld(s, 0);
  const fx = ((p.x - g.xMin) / (g.xMax - g.xMin)) * (g.nx - 1);
  const fz = ((p.z - g.zMin) / (g.zMax - g.zMin)) * (g.nz - 1);
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
  const at = (a, b) => grid[b * g.nx + a];
  const h = (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  maxField = Math.max(maxField, Math.abs(h - road.roadGradeY(s) - road.roadBankY(s, 0)));
}

const mm = (v) => `${(v * 1000).toFixed(3)} mm`;
console.log(`${points.length} points: position ${mm(maxPos)}, height ${mm(maxY)}, round trip ${mm(maxBack)}`);
console.log(`heightfield vs formula on the centreline: ${mm(maxField)}`);
if (maxPos > 0.01 || maxY > 0.01 || maxBack > 0.01 || !(maxField < 0.06)) {
  console.error('FarolRoad.ts and the generated level do not match');
  process.exit(1);
}
