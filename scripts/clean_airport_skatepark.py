#!/usr/bin/env python3
"""
scripts/clean_airport_skatepark.py

Removes photogrammetry junk from the Airport Skatepark game mesh and rebuilds the
physics height grid. Works on the already baked `airport_skatepark_game.glb`,
because the raw scan used by `bake_airport_skatepark.py` is not in the repo.

    /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/clean_airport_skatepark.py
    optional: -- --input <original.glb> --out-glb <path> --out-json <path>

The script is NOT meant to run on its own output, so by default the uncleaned mesh
is read from git (blob SOURCE_BLOB).

Steps (coordinates are Three.js metres: x east, y up, z south):
 1. Cut everything outside KEEP_OUTLINE (saw-tooth scan border, torn hedge, tree remains).
 2. Cut the shards, posts and holes listed in PATCHES.
 3. Fill all interior holes with ground: constrained Delaunay + harmonic heights from
    the hole border, UVs borrowed from a clean donor area of the same surface type.
 4. Continue the grass from the scan border outwards and let it sink below the
    game's outer ground disc (y = -1.5), so there is no cliff at the edge.
 5. Rebuild the torn hedge on the east side as one closed hedge, textured from the
    intact parts of the scanned hedge.
 6. Write the GLB (untouched vertices, material and embedded image stay bit-identical)
    and raycast `airport_skatepark_lidar.json` exactly like the bake script does.
"""

import json
import math
import os
import struct
import subprocess
import sys

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import delaunay_2d_cdt

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MODELS = os.path.join(ROOT_DIR, "public", "models")
SOURCE_BLOB = "9e678175f845892ac24bcc1be5b7906af89575ce"

INF = 100.0
# Scan area worth keeping. South of z=20 the scan border is already smooth, so it is left alone.
KEEP_OUTLINE = [
    (-23.0, INF), (-23.0, -26.6), (-21.2, -28.4), (13.0, -28.4), (16.5, -29.2), (21.6, -29.2), (22.6, -28.2), (22.6, -12.6),
    (18.3, -12.0), (18.3, -3.9), (20.4, -3.2), (20.4, 14.2), (18.8, 14.8), (18.8, 19.6),
    (20.3, 20.2), (20.3, 24.0), (19.2, 25.4), (19.0, INF),
]

# Clean grass areas (x0, x1, z0, z1). Lookups are mirror-folded into them, so they tile seamlessly.
GRASS_WEST = (-22.5, -17.0, -12.0, 18.0)
GRASS_NORTH_EAST = (14.3, 17.0, -28.0, -23.6)
GRASS_EAST = (13.6, 16.2, 14.9, 18.2)
GRASS_BOWL_EAST = (14.6, 17.4, -11.2, -5.0)


def fold(area):
    x0, x1, z0, z1 = area

    def axis(v, lo, hi):
        t = (v - lo) % (2.0 * (hi - lo))
        return (lo + t, 1.0) if t <= hi - lo else (2.0 * hi - lo - t, -1.0)

    def donor(x, z):
        dx, sx = axis(x, x0, x1)
        dz, sz = axis(z, z0, z1)
        return dx, dz, sx, sz

    return donor


def shift(ox, oz):
    return lambda x, z: (x + ox, z + oz, 1.0, 1.0)


def skirt_donor(x, z, ox=0.0, oz=0.0):
    """Grass that matches the neighbouring scan border."""
    if x > 9.0 and z > -1.0:
        return fold(GRASS_EAST)(x + ox, z + oz)
    if x > 12.0 and z > -13.5:
        return fold(GRASS_BOWL_EAST)(x + ox, z + oz)
    if x > 12.0 and z < -13.5:
        return fold(GRASS_NORTH_EAST)(x + ox, z + oz)
    return fold(GRASS_WEST)(x + ox, z + oz)


def bag_donor(x, z):
    if x < 13.25:
        return shift(0.0, -4.0)(x, z)  # block paving
    if z > 19.6 and x < 16.1:
        return shift(0.0, 2.64)(x, z)  # grass pavers
    return fold(GRASS_EAST)(x, z)


# name, (x0, x1, z0, z1), donor, height cap applied to the surroundings before cutting
PATCHES = [
    ("flat rail stubs near spawn", (3.7, 4.7, 5.6, 13.9), lambda x, z: (9.4 - x, z, -1.0, 1.0), None),
    ("west quarterpipe deck spikes", (-13.45, -10.75, -1.85, -0.72), shift(6.2, -6.9), 0.70),
    ("post west", (-16.0, -14.5, 4.2, 5.8), shift(0.0, 2.4), None),
    ("tree trunk north-west", (-14.9, -12.1, -21.4, -19.3), shift(-3.2, 0.0), None),
    ("tree stub and hole north-east", (17.6, 21.5, -27.7, -24.8), fold(GRASS_NORTH_EAST), None),
    ("hole north-east", (12.0, 14.3, -26.5, -24.2), fold(GRASS_NORTH_EAST), None),
    ("scooter", (10.75, 11.75, 18.3, 20.2), shift(0.0, -4.0), None),
    ("bags and post", (12.15, 18.15, 18.4, 22.2), bag_donor, None),
    ("bollard", (16.3, 17.7, 15.0, 16.8), shift(-2.0, 0.0), None),
]
# Pale smears of misprojected colour on the grass beside the bowl: only the UVs are replaced.
RESKIN = [((-3.6, 0.2, -17.6, -15.0), 95, shift(-2.7, 0.0)), ((6.6, 11.4, -17.6, -11.4), 95, shift(3.6, 0.0))]

GRID = dict(x_min=-24.5, x_max=24.5, z_min=-31.0, z_max=31.0, nx=201, nz=253)
SKIRT_WIDTH = 16.0


def arg(name, default):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def inside(points, poly):
    """Vectorised even-odd point-in-polygon test in plan view."""
    pts, poly = np.asarray(points, float), np.asarray(poly, float)
    x, z = pts[:, 0], pts[:, 1]
    res = np.zeros(len(pts), bool)
    a, b = poly, np.roll(poly, -1, axis=0)
    for (ax, az), (bx, bz) in zip(a, b):
        if az == bz:
            continue
        cross = (az > z) != (bz > z)
        res ^= cross & (x < (bx - ax) * (z - az) / (bz - az) + ax)
    return res


def border_loops(faces):
    """Directed border edges (as used by the faces) chained into closed loops."""
    e = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    known = set(map(tuple, e.tolist()))
    nxt = {}
    for a, b in e.tolist():
        if (b, a) not in known:
            nxt.setdefault(a, []).append(b)
    loops = []
    while nxt:
        start = next(iter(nxt))
        loop, cur = [start], start
        while True:
            opts = nxt[cur]
            nb = opts.pop()
            if not opts:
                del nxt[cur]
            cur = nb
            if cur == start:
                break
            loop.append(cur)
        # split figure-eights at repeated vertices
        seen, path = {}, []
        for v in loop:
            if v in seen:
                k = seen[v]
                loops.append(path[k:])
                for w in path[k + 1:]:
                    del seen[w]
                path = path[: k + 1]
            else:
                seen[v] = len(path)
                path.append(v)
        loops.append(path)
    return [l for l in loops if len(l) > 2]


def loop_area(xz):
    n = np.roll(xz, -1, axis=0)
    return abs(0.5 * np.sum(xz[:, 0] * n[:, 1] - n[:, 0] * xz[:, 1]))


def drop_small_islands(faces, n_vert):
    parent = np.arange(n_vert)
    while True:  # label propagation with pointer jumping
        m = parent[faces].min(axis=1)
        new = parent.copy()
        for c in range(3):
            np.minimum.at(new, faces[:, c], m)
        new = new[new]
        if np.array_equal(new, parent):
            break
        parent = new
    lab = parent[faces[:, 0]]
    ids, cnt = np.unique(lab, return_counts=True)
    keep = ids[np.argmax(cnt)]
    print(f"  dropped {int((lab != keep).sum())} faces in {len(ids) - 1} loose islands")
    return faces[lab == keep]


def harmonic(n, faces, fixed, values, iters=6000):
    e = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    e = np.unique(np.sort(e, axis=1), axis=0)
    s, d = np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]]
    deg = np.maximum(np.bincount(s, minlength=n), 1)
    v = values.copy()
    v[~fixed] = values[fixed].mean()
    # successive over-relaxation style momentum on Jacobi iterations
    prev = v.copy()
    for i in range(iters):
        avg = np.bincount(s, weights=v[d], minlength=n) / deg
        new = np.where(fixed, values, avg + 0.97 * (avg - prev) * (i > 0) * 0.5)
        if i > 50 and np.abs(new - v).max() < 1e-6:
            break
        prev, v = v, new
    return v


class Scan:
    """Ray lookups of height and UV on the untouched scan."""

    def __init__(self, pos, uv, faces):
        self.pos, self.uv, self.faces = pos, uv, faces
        self.bvh = BVHTree.FromPolygons(pos.tolist(), faces.tolist())
        parent = np.arange(len(pos))
        while True:
            m = parent[faces].min(axis=1)
            new = parent.copy()
            for c in range(3):
                np.minimum.at(new, faces[:, c], m)
            new = new[new]
            if np.array_equal(new, parent):
                break
            parent = new
        self.chart = parent[faces[:, 0]]

    def affine_uv(self, tri, p, axes):
        a, b, c = self.pos[self.faces[tri]][:, axes]
        m = np.array([b - a, c - a]).T
        if abs(np.linalg.det(m)) < 1e-10:
            return self.uv[self.faces[tri][0]]
        s, t = np.linalg.solve(m, np.asarray(p) - a)
        ua, ub, uc = self.uv[self.faces[tri]]
        return ua + s * (ub - ua) + t * (uc - ua)

    def tri_uv(self, corners, centre, origin, direction, axes):
        """UVs of one new triangle. `corners`/`centre` are donor points in the plane `axes`."""
        hit = self.bvh.ray_cast(origin(centre), direction)[2]
        if hit is None:
            return None
        centre, chart = np.asarray(centre, float), self.chart[hit]
        # Shrink towards the centre until all corners lie on one UV chart, so nothing bleeds in.
        for scale in (1.0, 0.7, 0.45, 0.25, 0.1, 0.0):
            pts = centre + (np.asarray(corners) - centre) * scale
            hits = [self.bvh.ray_cast(origin(p), direction)[2] for p in pts]
            if all(h is not None and self.chart[h] == chart for h in hits):
                break
        self.last_scale = scale
        out = [self.affine_uv(h if h is not None else hit, p, axes) for h, p in zip(hits, pts)]
        return np.array(out)


DOWN = Vector((0, -1, 0))


def ground_uv(scan, tri_xz, donor):
    c = tri_xz.mean(axis=0)
    dx, dz, sx, sz = donor(*c)
    corners = np.array([dx, dz]) + (tri_xz - c) * np.array([sx, sz])
    return scan.tri_uv(corners, (dx, dz), lambda p: Vector((p[0], 20.0, p[1])), DOWN, [0, 2])


def grass_uv(scan, tri_xz):
    """Like ground_uv, but steps aside when the donor triangle would straddle a UV chart border."""
    best = None
    for ox, oz in ((0, 0), (0, 1.1), (1.1, 0), (0, -1.1), (-1.1, 0), (1.7, 1.7), (-1.7, 1.7), (0, 2.6), (2.6, 0), (3.1, 3.1)):
        uv = ground_uv(scan, tri_xz, lambda x, z: skirt_donor(x, z, ox, oz))
        if uv is not None and (best is None or scan.last_scale > best[0]):
            best = (scan.last_scale, uv)
        if best and best[0] == 1.0:
            break
    return best and best[1]


def grid_points(x0, x1, z0, z1, step):
    pts, row, z = [], 0, z0
    while z <= z1:
        x = x0 + (step * 0.5 if row % 2 else 0.0)
        while x <= x1:
            pts.append((x, z))
            x += step
        z += step * 0.866
        row += 1
    return np.array(pts).reshape(-1, 2)


def border_distance(pts, xz):
    a, b = xz, np.roll(xz, -1, axis=0)
    best = np.full(len(pts), 1e9)
    for p, q in zip(a, b):
        d = q - p
        t = np.clip(((pts - p) @ d) / max(d @ d, 1e-12), 0, 1)
        best = np.minimum(best, np.linalg.norm(pts - (p + t[:, None] * d), axis=1))
    return best


def triangulate(loops_xz, extra):
    """CDT that must keep all border points; returns faces indexing [loops..., extra]."""
    pts, edges, k = [], [], 0
    for l in loops_xz:
        n = len(l)
        pts += [Vector(p) for p in l]
        edges += [(k + i, k + (i + 1) % n) for i in range(n)]
        k += n
    pts += [Vector(p) for p in extra]
    co, _, faces, orig, _, _ = delaunay_2d_cdt(pts, edges, [], 0, 1e-7)
    remap, crossings = [], 0
    for i, o in enumerate(orig):
        if o:
            remap.append(o[0])
        else:
            crossings += 1
            remap.append(-1)
    if crossings:
        # The border folds over itself in plan view: snap the crossing to the nearest input point.
        arr = np.array([p[:] for p in pts])
        for i, r in enumerate(remap):
            if r < 0:
                remap[i] = int(np.argmin(np.linalg.norm(arr - np.array(co[i][:]), axis=1)))
        print(f"    note: {crossings} folded border crossings snapped")
    f = np.array([[remap[v] for v in face] for face in faces if len(face) == 3], int)
    return f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]


def face_up(faces, xz):
    a, b, c = xz[faces[:, 0]], xz[faces[:, 1]], xz[faces[:, 2]]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    faces = faces.copy()
    flip = area > 0
    faces[flip] = faces[flip][:, [0, 2, 1]]
    return faces[np.abs(area) > 1e-9]


def build_hedge(scan, ground):
    """Closed, slightly irregular hedge along the line of the torn scan."""
    hedge = np.array([
        i for i, f in enumerate(scan.faces)
        if scan.pos[f][:, 0].mean() > 20.5 and scan.pos[f][:, 1].mean() > 0.0
    ])
    front = Scan(scan.pos, scan.uv, scan.faces[hedge])
    rng = np.random.default_rng(7)
    z0, z1, dz, width, height = -3.4, 25.2, 0.2, 1.05, 2.45
    zs = np.arange(z0, z1 + 1e-6, dz)
    # cross-section from the front foot over the rounded top to the back foot: (across, up) in 0..1
    side = np.linspace(0.0, 0.88, 13)
    arc = np.linspace(0, math.pi, 9)
    prof = [(0.0, t) for t in side]
    prof += [(0.5 - 0.5 * math.cos(a), 0.9 + 0.1 * math.sin(a)) for a in arc[1:-1]]
    prof += [(1.0, t) for t in side[::-1]]
    prof = np.array(prof)
    ph = rng.uniform(0, 6.28, 8)

    def wob(z, t, k):
        return (math.sin(z * 0.9 + ph[k]) * 0.4 + math.sin(z * 2.3 + t * 5 + ph[k + 1]) * 0.35
                + math.sin(z * 5.1 - t * 9 + ph[k + 2]) * 0.25)

    # Texture height follows the arc length around the profile, mirrored inside the intact band.
    arcs = np.r_[0, np.cumsum(np.hypot(np.diff(prof[:, 0]) * width, np.diff(prof[:, 1]) * height))]
    band = (0.1, 1.75)
    verts, param = [], []
    for z in zs:
        end = min(z - z0, z1 - z)
        taper = math.sqrt(max(0.0, 1.0 - max(0.0, 1.0 - end / 0.55) ** 2)) * 0.96 + 0.04
        cx = 21.72 - 0.024 * z + width * 0.5
        base = ground(cx, z) - 0.2
        h = (height + 0.10 * wob(z, 0, 0)) * (0.82 + 0.18 * taper)
        for (a, t), s in zip(prof, arcs):
            w = (width + 0.16 * wob(z, t, 2)) * taper * (1.06 - 0.12 * t)
            jit = rng.normal(0, 0.018, 3)
            verts.append((cx + (a - 0.5) * w + jit[0], base + t * h + (jit[1] if t > 0 else 0), z + jit[2]))
            param.append((z, s * 0.72 + 0.1))
    verts, param = np.array(verts), np.array(param)
    m, faces = len(prof), []
    for i in range(len(zs) - 1):
        for j in range(m - 1):
            a, b, c, d = i * m + j, i * m + j + 1, (i + 1) * m + j + 1, (i + 1) * m + j
            faces += [(a, c, b), (a, d, c)]
    for i, rev in ((0, False), (len(zs) - 1, True)):  # end caps
        for j in range(1, m - 1):
            t = (i * m, i * m + j, i * m + j + 1)
            faces.append(t[::-1] if rev else t)
    faces = np.array(faces)
    good_a, good_b = fold((-1.4, 5.4, *band)), fold((9.8, 14.3, *band))
    origin = lambda p: Vector((20.55, p[1], p[0]))
    uvs, miss = [], 0
    last = None
    for f in faces:
        c = param[f].mean(axis=0)
        dz_, dy, sz, sy = (good_a if c[0] < 9.5 else good_b)(c[0], c[1])
        corners = (param[f] - c) * np.array([sz, sy]) + np.array([dz_, dy])
        uv = front.tri_uv(corners, (dz_, dy), origin, Vector((1, 0, 0)), [2, 1])
        if uv is None:
            miss += 1
            uv = last
        last = uv
        uvs.append(uv)
    print(f"  hedge: {len(faces)} triangles, {miss} without direct donor")
    return verts, faces, np.array(uvs)


def raycast_grid(pos, faces):
    """Same sampling, clipping, filling and filtering as bake_airport_skatepark.py step 5."""
    g = GRID
    bvh = BVHTree.FromPolygons(pos.tolist(), faces.tolist())
    raw = np.zeros((g["nz"], g["nx"]), np.float32)
    hit = np.zeros_like(raw, bool)
    for iz in range(g["nz"]):
        z = g["z_min"] + (g["z_max"] - g["z_min"]) * (iz / (g["nz"] - 1))
        for ix in range(g["nx"]):
            x = g["x_min"] + (g["x_max"] - g["x_min"]) * (ix / (g["nx"] - 1))
            loc = bvh.ray_cast(Vector((x, 10.0, z)), DOWN)[0]
            if loc is not None:
                raw[iz, ix] = float(np.clip(loc.y, -2.5, 3.8))
                hit[iz, ix] = True
    for _ in range(40):
        p = np.pad(raw, 1, mode="edge")
        avg = 0.25 * (p[1:-1, :-2] + p[1:-1, 2:] + p[:-2, 1:-1] + p[2:, 1:-1])
        raw = np.where(hit, raw, avg)
    for _ in range(2):
        p = np.pad(raw, 1, mode="edge")
        nb = (0.20 * raw + 0.12 * (p[1:-1, :-2] + p[1:-1, 2:] + p[:-2, 1:-1] + p[2:, 1:-1])
              + 0.08 * (p[:-2, :-2] + p[:-2, 2:] + p[2:, :-2] + p[2:, 2:]))
        raw = raw + 0.35 * (nb - raw)
    return raw, hit


def write_grid(path, raw):
    g = GRID
    payload = {
        "park": "Airport Skatepark (Hallbergmoos)",
        "xMin": g["x_min"], "xMax": g["x_max"], "zMin": g["z_min"], "zMax": g["z_max"],
        "nx": g["nx"], "nz": g["nz"],
        "grid": [[round(float(v), 4) for v in row] for row in raw],
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))


def read_glb(data):
    n = struct.unpack("<I", data[12:16])[0]
    doc, blob = json.loads(data[20:20 + n]), data[28 + n:]

    def acc(i, dtype, comps):
        a = doc["accessors"][i]
        off = doc["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(blob, dtype, a["count"] * comps, off).reshape(-1, comps)

    at = doc["meshes"][0]["primitives"][0]
    i = at["attributes"]
    img = doc["bufferViews"][doc["images"][0]["bufferView"]]
    image = blob[img.get("byteOffset", 0):img.get("byteOffset", 0) + img["byteLength"]]
    return (doc, image, acc(i["POSITION"], "<f4", 3), acc(i["NORMAL"], "<f4", 3),
            acc(i["TEXCOORD_0"], "<f4", 2), acc(at["indices"], "<u4", 1).reshape(-1, 3))


def write_glb(path, doc, image, pos, nor, uv, faces):
    parts = [pos.astype("<f4").tobytes(), nor.astype("<f4").tobytes(), uv.astype("<f4").tobytes(),
             faces.astype("<u4").tobytes(), image]
    blob, views = b"", []
    for i, p in enumerate(parts):
        view = {"buffer": 0, "byteLength": len(p), "byteOffset": len(blob)}
        if i < 4:
            view["target"] = 34963 if i == 3 else 34962
        views.append(view)
        blob += p + b"\0" * (-len(p) % 4)
    doc["bufferViews"], doc["buffers"] = views, [{"byteLength": len(blob)}]
    for i in range(3):
        doc["accessors"][i]["count"] = len(pos)
    doc["accessors"][3]["count"] = faces.size
    p32 = pos.astype("<f4")
    doc["accessors"][0]["min"], doc["accessors"][0]["max"] = p32.min(0).tolist(), p32.max(0).tolist()
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(blob)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        f.write(struct.pack("<II", len(blob), 0x004E4942) + blob)


def reskin(scan, wp, wf, wuv):
    """Re-point pale smeared grass triangles to clean grass nearby."""
    import bpy

    img = bpy.data.images.load(os.path.join(ROOT_DIR, "public", "textures", "airport_skatepark_tex0.jpg"))
    w, h = img.size
    px = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)[..., :3] * 255.0
    total = 0
    centre = wp[wf].mean(axis=1)
    for (x0, x1, z0, z1), limit, donor in RESKIN:
        sel = np.where((centre[:, 0] > x0) & (centre[:, 0] < x1) & (centre[:, 2] > z0) & (centre[:, 2] < z1))[0]
        pale = set()
        for f in sel:
            uv = np.vstack([wuv[f], wuv[f].mean(axis=0)])
            col = px[np.clip(((1 - uv[:, 1]) * h).astype(int), 0, h - 1), np.clip((uv[:, 0] * w).astype(int), 0, w - 1)]
            if np.any((col.mean(axis=1) > limit) & (np.ptp(col, axis=1) < 32)) and is_grass_side(*centre[f][[0, 2]]):
                pale.add(int(f))
        verts = set(wf[list(pale)].ravel().tolist()) if pale else set()
        grow = [f for f in sel if any(int(v) in verts for v in wf[f]) and is_grass_side(*centre[f][[0, 2]])]
        for f in grow:
            uv = ground_uv(scan, wp[wf[f]][:, [0, 2]], donor)
            if uv is not None:
                wuv[f] = uv
                total += 1
    print(f"  reskinned {total} smeared grass triangles")


# Outer edge of the bowl's concrete apron, traced from the top view (north part only).
APRON = [(-3.05, -13.0), (-2.1, -14.9), (-1.3, -15.85), (-0.25, -16.5), (1.45, -16.92), (5.7, -16.8), (7.2, -16.35),
         (8.25, -15.38), (9.5, -13.8), (10.4, -12.2), (11.0, -11.05), (13.0, -7.5), (13.0, 0.0), (-4.0, 0.0)]


def is_grass_side(x, z):
    return not inside([(x, z)], APRON)[0]


def main():
    src = arg("--input", None)
    if src:
        data = open(src, "rb").read()
    else:
        data = subprocess.run(["git", "-C", ROOT_DIR, "cat-file", "blob", SOURCE_BLOB],
                              check=True, capture_output=True).stdout
    out_glb = arg("--out-glb", os.path.join(MODELS, "airport_skatepark_game.glb"))
    out_json = arg("--out-json", os.path.join(MODELS, "airport_skatepark_lidar.json"))

    doc, image, pos, nor, uv, faces = read_glb(data)
    print(f"input: {len(pos)} vertices, {len(faces)} triangles")
    scan = Scan(pos.astype(float), uv.astype(float), faces.astype(int))

    # Weld UV seams; UVs and original corner ids are carried per triangle corner.
    _, first, inv = np.unique(np.round(pos * 1e4).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    wp, wf, wuv = pos[first].astype(float), inv[faces].astype(int), uv[faces].astype(float)
    wn, corner = nor[first].astype(float), faces.astype(int)
    moved = np.zeros(len(wp), bool)

    reskin(scan, wp, wf, wuv)
    corner[np.any(np.abs(wuv - uv[faces]) > 1e-7, axis=(1, 2))] = -1

    # 1 + 2: cut
    drop_v = ~inside(wp[:, [0, 2]], KEEP_OUTLINE)
    for name, (x0, x1, z0, z1), _, cap in PATCHES:
        inbox = (wp[:, 0] > x0) & (wp[:, 0] < x1) & (wp[:, 2] > z0) & (wp[:, 2] < z1)
        if cap is not None:
            near = (wp[:, 0] > x0 - 0.5) & (wp[:, 0] < x1 + 0.5) & (wp[:, 2] > z0 - 0.5) & (wp[:, 2] < z1 + 0.5)
            low = near & (wp[:, 1] > cap)
            wp[low, 1] = cap
            moved |= low
        drop_v |= inbox
        print(f"  cut '{name}': {int(inbox.sum())} vertices")
    keep = ~drop_v[wf].any(axis=1)
    # drop_small_islands works on the kept subset; map back through a view of the rows
    sub = np.where(keep)[0]
    kept = drop_small_islands(wf[sub], len(wp))
    alive = {tuple(t) for t in kept.tolist()}
    sub = np.array([i for i in sub if tuple(wf[i]) in alive])
    wf, wuv, corner = wf[sub], wuv[sub], corner[sub]

    # 3: fill
    loops = border_loops(wf)
    loops.sort(key=lambda l: -loop_area(wp[l][:, [0, 2]]))
    outer, holes = loops[0], loops[1:]
    new_p, new_f, new_uv = [wp], [wf], [wuv]
    count, changed = len(wp), [set(l) for l in loops]

    def add(points, tris, tri_uv):
        nonlocal count
        new_p.append(points)
        new_f.append(tris)
        new_uv.append(tri_uv)
        count += len(points)

    for loop in holes:
        xz = wp[loop][:, [0, 2]]
        c = xz.mean(axis=0)
        name, donor = "existing pinhole", None
        for n, (x0, x1, z0, z1), d, _ in PATCHES:
            if x0 - 0.3 < c[0] < x1 + 0.3 and z0 - 0.3 < c[1] < z1 + 0.3:
                name, donor = n, d
        if donor is None:
            donor = shift(0.6, 0.0)
        lo, hi = xz.min(0), xz.max(0)
        g = grid_points(lo[0], hi[0], lo[1], hi[1], 0.15)
        if len(g):
            g = g[inside(g, xz)]
        if len(g):
            g = g[border_distance(g, xz) > 0.08]
        tris = triangulate([xz], g)
        allxz = np.vstack([xz, g]) if len(g) else xz
        tris = tris[inside(allxz[tris].mean(axis=1), xz)]
        tris = face_up(tris, allxz)
        fixed = np.arange(len(allxz)) < len(loop)
        y = harmonic(len(allxz), tris, fixed, np.r_[wp[loop][:, 1], np.zeros(len(g))])
        ids = np.r_[np.array(loop), count + np.arange(len(g))].astype(int)
        uvs = [ground_uv(scan, allxz[t], donor) for t in tris]
        bad = sum(u is None for u in uvs)
        fallback = np.tile(scan.uv[scan.faces[0]][:1], (3, 1))
        uvs = np.array([fallback if u is None else u for u in uvs])
        print(f"  filled '{name}' at ({c[0]:.1f}, {c[1]:.1f}): border {len(loop)}, {len(tris)} triangles, "
              f"heights {y.min():.2f}..{y.max():.2f}, no donor {bad}")
        add(np.c_[allxz[len(loop):, 0], y[len(loop):], allxz[len(loop):, 1]], ids[tris], uvs)

    # 4: grass skirt
    xz = wp[outer][:, [0, 2]]
    g = GRID
    w = SKIRT_WIDTH
    X0, X1, Z0, Z1 = g["x_min"] - w, g["x_max"] + w, g["z_min"] - w, g["z_max"] + w
    r, ring = 14.0, []
    for cx, cz, a0 in ((X1 - r, Z1 - r, 0), (X0 + r, Z1 - r, 90), (X0 + r, Z0 + r, 180), (X1 - r, Z0 + r, 270)):
        ring += [(cx + r * math.cos(math.radians(a0 + k)), cz + r * math.sin(math.radians(a0 + k))) for k in range(0, 90, 4)]
    ring = np.array(ring)

    def outside_dist(p):
        dx = np.maximum(np.maximum(g["x_min"] - p[:, 0], p[:, 0] - g["x_max"]), 0)
        dz = np.maximum(np.maximum(g["z_min"] - p[:, 1], p[:, 1] - g["z_max"]), 0)
        return np.hypot(dx, dz)

    fine = grid_points(g["x_min"] - 0.6, g["x_max"] + 0.6, g["z_min"] - 0.6, g["z_max"] + 0.6, 0.38)
    fine = fine[~inside(fine, xz)]
    fine = fine[border_distance(fine, xz) > 0.2]
    far = grid_points(X0, X1, Z0, Z1, 0.95)
    far = far[(outside_dist(far) > 1.1) & inside(far, ring)]
    far = far[border_distance(far, ring) > 0.4]
    extra = np.vstack([fine, far])
    tris = triangulate([xz, ring], extra)
    allxz = np.vstack([xz, ring, extra])
    cen = allxz[tris].mean(axis=1)
    tris = face_up(tris[~inside(cen, xz) & inside(cen, ring)], allxz)
    fixed = np.arange(len(allxz)) < len(outer)
    y = harmonic(len(allxz), tris, fixed, np.r_[wp[outer][:, 1], np.zeros(len(allxz) - len(outer))])
    t = np.clip((outside_dist(allxz) - 1.5) / (w - 2.5), 0, 1)
    t = t * t * (3 - 2 * t)
    y = np.where(fixed, y, y * (1 - t) - 1.7 * t)
    ids = np.r_[np.array(outer), count + np.arange(len(allxz) - len(outer))].astype(int)
    uvs = [grass_uv(scan, allxz[f]) for f in tris]
    if any(u is None for u in uvs):
        raise RuntimeError("grass donor area has holes")
    n = len(outer)
    print(f"  grass skirt: border {n}, {len(tris)} triangles, near-border heights "
          f"{wp[outer][:, 1].min():.2f}..{wp[outer][:, 1].max():.2f}")
    add(np.c_[allxz[n:, 0], y[n:], allxz[n:, 1]], ids[tris], np.array(uvs))

    # 5: hedge
    P0, F0 = np.vstack(new_p), np.vstack(new_f)
    gb = BVHTree.FromPolygons(P0.tolist(), F0.tolist())
    hv, hf, huv = build_hedge(scan, lambda x, z: gb.ray_cast(Vector((x, 20, z)), DOWN)[0].y)
    add(hv, hf + count, huv)

    P, F, T = np.vstack(new_p), np.vstack(new_f), np.concatenate(new_uv)
    cor = np.full((len(F), 3), -1)
    cor[: len(corner)] = corner

    # Normals: recompute (area weighted) only for new, moved and border vertices.
    fn = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]])
    vn = np.zeros_like(P)
    for c in range(3):
        np.add.at(vn, F[:, c], fn)
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
    redo = np.ones(len(P), bool)
    redo[: len(wp)] = moved
    redo[list(set().union(*changed))] = True
    vn[: len(wp)][~redo[: len(wp)]] = wn[~redo[: len(wp)]]

    # Split vertices again per (position, uv).
    key = np.c_[F.ravel(), np.round(T.reshape(-1, 2) * 2 ** 18).astype(np.int64)]
    _, idx, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
    vid = F.ravel()[idx]
    out_p, out_n, out_uv = P[vid].astype("<f4"), vn[vid].astype("<f4"), T.reshape(-1, 2)[idx].astype("<f4")
    c0 = cor.ravel()[idx]
    same = (c0 >= 0) & ~redo[vid]
    out_p[same], out_n[same], out_uv[same] = pos[c0[same]], nor[c0[same]], uv[c0[same]]
    out_f = back.ravel().reshape(-1, 3)
    write_glb(out_glb, doc, image, out_p, out_n, out_uv, out_f)
    print(f"output: {len(out_p)} vertices, {len(out_f)} triangles, {os.path.getsize(out_glb) / 1e6:.2f} MB")

    # 6: height grid
    raw, hit = raycast_grid(out_p.astype(float), out_f)
    write_grid(out_json, raw)
    print(f"grid: {int(hit.sum())} of {hit.size} cells on mesh, {os.path.getsize(out_json) / 1e3:.0f} kB")


if __name__ == "__main__":
    main()
