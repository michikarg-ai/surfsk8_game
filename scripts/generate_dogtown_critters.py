#!/usr/bin/env python3
"""
scripts/generate_dogtown_critters.py

Blender 5.2 generator for the movable and living things of Dogtown Backyard:
  public/models/dogtown_dog.glb    Mr. Henderson's bulldog (skinned, all bones rest at identity)
  public/models/dogtown_props.glb  gnomes, flamingo, dustbin, watering can, pots, paint buckets

  /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/generate_dogtown_critters.py -- [dog] [props]

Shapes are signed distance fields (smoothly blended ellipsoids and round cones), meshed with surface nets and
then thinned out by curvature. Colour, ambient occlusion and bone weights are functions of the same field, so
nothing is painted by hand. All coordinates here are Three.js ones: x right, y up, +z forward; metres.
"""

import math
import os
import sys

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MODELS = os.path.join(ROOT, "public", "models")
V3 = lambda *a: np.array(a, dtype=np.float64)


# ---------------------------------------------------------------------------
# Distance fields
# ---------------------------------------------------------------------------
def rot(rx=0.0, ry=0.0, rz=0.0):
    """Rotation matrix from degrees, applied x then y then z."""
    rx, ry, rz = (math.radians(a) for a in (rx, ry, rz))
    X = np.array([[1, 0, 0], [0, math.cos(rx), -math.sin(rx)], [0, math.sin(rx), math.cos(rx)]])
    Y = np.array([[math.cos(ry), 0, math.sin(ry)], [0, 1, 0], [-math.sin(ry), 0, math.cos(ry)]])
    Z = np.array([[math.cos(rz), -math.sin(rz), 0], [math.sin(rz), math.cos(rz), 0], [0, 0, 1]])
    return Z @ Y @ X


class Prim:
    def __init__(self, fn, k=0.02, bone=None, cut=False, col=None):
        self.fn, self.k, self.bone, self.cut, self.col = fn, k, bone, cut, col


def ell(c, r, R=None, **kw):
    c, r = np.asarray(c, float), np.asarray(r, float)

    def fn(p):
        q = p - c
        if R is not None:
            q = q @ R
        k0 = np.linalg.norm(q / r, axis=-1)
        k1 = np.linalg.norm(q / (r * r), axis=-1)
        return np.where(k1 > 1e-9, k0 * (k0 - 1.0) / np.maximum(k1, 1e-9), -r.min())

    return Prim(fn, **kw)


def cone(a, b, ra, rb=None, **kw):
    a, b = np.asarray(a, float), np.asarray(b, float)
    rb = ra if rb is None else rb
    ab = b - a
    L2 = float(ab @ ab)

    def fn(p):
        t = np.clip(((p - a) @ ab) / L2, 0, 1)
        return np.linalg.norm(p - a - t[..., None] * ab, axis=-1) - (ra + (rb - ra) * t)

    return Prim(fn, **kw)


def torus(c, R0, r, R=None, squash=1.0, **kw):
    """Ring around the local y axis."""
    c = np.asarray(c, float)

    def fn(p):
        q = p - c
        if R is not None:
            q = q @ R
        return np.hypot(np.hypot(q[..., 0], q[..., 2]) - R0, q[..., 1] / squash) - r

    return Prim(fn, **kw)


def mirror(make):
    return [make(1), make(-1)]


def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * h * k / 6.0


def field(prims, extra=None):
    def f(p):
        d = None
        for pr in prims:
            v = pr.fn(p)
            if d is None:
                d = v
            elif pr.cut:
                d = -smin(-d, v, pr.k)
            else:
                d = smin(d, v, pr.k)
        return d if extra is None else d + extra(p)

    return f


def chunked(f, p, n=400000):
    return np.concatenate([f(p[i : i + n]) for i in range(0, len(p), n)])


def surface_nets(f, lo, hi, h):
    n = np.ceil((np.asarray(hi) - lo) / h).astype(int) + 1
    axes = [lo[i] + np.arange(n[i]) * h for i in range(3)]
    G = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    V = chunked(f, G).reshape(n)
    S = V < 0
    cells = n - 1
    acc = np.zeros((*cells, 3))
    cnt = np.zeros(cells)
    corners = np.array([[i, j, k] for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    for a in range(8):
        for b in range(a + 1, 8):
            if np.abs(corners[a] - corners[b]).sum() != 1:
                continue
            sa = tuple(slice(o, o + c) for o, c in zip(corners[a], cells))
            sb = tuple(slice(o, o + c) for o, c in zip(corners[b], cells))
            va, vb = V[sa], V[sb]
            m = S[sa] != S[sb]
            t = np.where(m, va / np.where(m, va - vb, 1), 0)
            for ax in range(3):
                acc[..., ax] += np.where(m, corners[a][ax] + t * (corners[b][ax] - corners[a][ax]), 0)
            cnt += m
    act = cnt > 0
    idx = -np.ones(cells, dtype=int)
    idx[act] = np.arange(act.sum())
    org = np.stack(np.meshgrid(*[np.arange(c) for c in cells], indexing="ij"), -1)
    verts = lo + (org[act] + acc[act] / cnt[act][:, None]) * h
    faces = []
    for ax in range(3):
        u, v = (ax + 1) % 3, (ax + 2) % 3
        s0 = [slice(1, -1)] * 3
        s1 = [slice(1, -1)] * 3
        s0[ax], s1[ax] = slice(0, -1), slice(1, None)
        A, B = S[tuple(s0)], S[tuple(s1)]
        e = np.argwhere(A != B)
        inside_first = A[A != B]
        off = np.ones(3, int)
        off[ax] = 0
        e = e + off
        du, dv = np.zeros(3, int), np.zeros(3, int)
        du[u], dv[v] = 1, 1
        q = [idx[tuple((e - a).T)] for a in (du + dv, dv, 0 * du, du)]
        q = np.stack(q, 1)
        q[~inside_first] = q[~inside_first][:, ::-1]
        faces.append(q)
    return verts, np.concatenate(faces)


def srgb(hexv):
    c = np.array([(hexv >> 16) & 255, (hexv >> 8) & 255, hexv & 255]) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def noise3(p, freq, seed=0):
    """Smooth value noise in 0..1."""
    q = p * freq + 100.0 + seed * 17.3
    i = np.floor(q).astype(np.int64)
    t = q - i
    t = t * t * (3 - 2 * t)

    def hsh(a, b, c):
        n = (a * 374761393 + b * 668265263 + c * 2147483647 + seed * 1274126177) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0

    out = 0
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                w = (t[:, 0] if a else 1 - t[:, 0]) * (t[:, 1] if b else 1 - t[:, 1]) * (t[:, 2] if c else 1 - t[:, 2])
                out = out + w * hsh(i[:, 0] + a, i[:, 1] + b, i[:, 2] + c)
    return out


def fbm(p, freq, octaves=3, seed=0):
    s, a, tot = 0, 1, 0
    for o in range(octaves):
        s = s + a * noise3(p, freq * 2**o, seed + o)
        tot += a
        a *= 0.5
    return s / tot


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def sdf_ao(f, p, n, reach=0.05, strength=1.0):
    occ = 0
    for i in range(1, 6):
        h = reach * i / 5
        occ = occ + (h - np.minimum(chunked(f, p + n * h), h)) / 2**i
    return np.clip(1 - strength * occ / reach * 1.25, 0.25, 1)


# ---------------------------------------------------------------------------
# Blender mesh helpers
# ---------------------------------------------------------------------------
def to_bl(p):
    return np.stack([p[:, 0], -p[:, 2], p[:, 1]], 1)


def from_bl(p):
    return np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1)


def new_object(name, verts, faces, target=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(to_bl(np.asarray(verts)).tolist(), [], [list(map(int, f)) for f in faces])
    me.validate()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    if target:
        tris = sum(len(p.vertices) - 2 for p in me.polygons)
        if tris > target:
            m = ob.modifiers.new("d", "DECIMATE")
            m.ratio = target / tris
            m.use_collapse_triangulate = True
            bpy.ops.object.modifier_apply(modifier="d")
    ob.data.shade_smooth()
    return ob


def vert_data(ob):
    n = len(ob.data.vertices)
    p, nn = np.empty(n * 3), np.empty(n * 3)
    ob.data.vertices.foreach_get("co", p)
    ob.data.vertices.foreach_get("normal", nn)
    return from_bl(p.reshape(-1, 3)), from_bl(nn.reshape(-1, 3))


def set_colors(ob, rgb, a=None):
    me = ob.data
    att = me.color_attributes.get("Color") or me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
    rgba = np.ones((len(me.vertices), 4), dtype=np.float32)
    rgba[:, :3] = np.clip(rgb, 0, 1)
    if a is not None:
        rgba[:, 3] = a
    att.data.foreach_set("color", rgba.ravel())
    me.color_attributes.active_color = att


def material(name, rough, metal=0.0, double=False):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    att = m.node_tree.nodes.new("ShaderNodeVertexColor")
    att.layer_name = "Color"
    m.node_tree.links.new(att.outputs["Color"], b.inputs["Base Color"])
    m.use_backface_culling = not double
    return m


def join(objs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = ob.data.name = name
    return ob


def lighten(ob, target):
    """Game budget: fewer triangles, but shaded with the normals of the detailed surface."""
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    if tris <= target:
        return ob
    full = ob.copy()
    full.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(full)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    d = ob.modifiers.new("d", "DECIMATE")
    d.ratio = target / tris
    d.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier="d")
    n = ob.modifiers.new("n", "DATA_TRANSFER")
    n.object = full
    n.use_loop_data = True
    n.data_types_loops = {"CUSTOM_NORMAL"}
    n.loop_mapping = "NEAREST_POLYNOR"
    bpy.ops.object.modifier_apply(modifier="n")
    bpy.data.objects.remove(full)
    return ob


def sdf_object(name, prims, h, target, color, mat, extra=None, ao=(0.05, 0.8), ao_field=None, pad=0.02, bounds=None):
    """`color(p, n)` or a hex value; prims with their own `col` override it."""
    f = field(prims, extra)
    # Bounds: coarse search
    lo, hi = bounds if bounds else (V3(-0.7, -0.05, -0.7), V3(0.7, 1.4, 0.9))
    g = [np.arange(lo[i], hi[i], 0.02) for i in range(3)]
    G = np.stack(np.meshgrid(*g, indexing="ij"), -1).reshape(-1, 3)
    near = G[chunked(f, G) < 0.02]
    lo, hi = near.min(0) - pad - 0.02, near.max(0) + pad + 0.02
    v, q = surface_nets(f, lo, hi, h)
    ob = new_object(name, v, q, target)
    p, n = vert_data(ob)
    c = np.tile(srgb(color), (len(p), 1)) if isinstance(color, int) else color(p, n)
    occ = sdf_ao(ao_field or f, p, n, *ao)
    set_colors(ob, c * occ[:, None])
    ob.data.materials.append(mat)
    return ob


def grid_object(name, P, colors, mat, wrap=True, target=None):
    """Mesh from a (rows, cols, 3) lattice."""
    r, c = P.shape[:2]
    faces = []
    for i in range(r - 1):
        for j in range(c if wrap else c - 1):
            a, b = i * c + j, i * c + (j + 1) % c
            faces.append((a, a + c, b + c, b))
    ob = new_object(name, P.reshape(-1, 3), faces, target)
    set_colors(ob, colors.reshape(-1, 3))
    ob.data.materials.append(mat)
    return ob


def lathe(name, prof, seg, color, mat, radial=None):
    """prof: list of (r, y); colour: f(p, row) -> rgb"""
    prof = np.asarray(prof, float)
    th = np.linspace(0, 2 * math.pi, seg, endpoint=False)
    R = np.repeat(prof[:, 0:1], seg, 1)
    Y = np.repeat(prof[:, 1:2], seg, 1)
    if radial is not None:
        R = R + radial(R, Y, th)
    P = np.stack([R * np.sin(th), Y, R * np.cos(th)], -1)
    row = np.repeat(np.arange(len(prof))[:, None], seg, 1)
    c = color(P.reshape(-1, 3), row.reshape(-1)) if callable(color) else np.tile(srgb(color), (P.shape[0] * seg, 1))
    return grid_object(name, P[::-1], c.reshape(P.shape)[::-1], mat)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def export(path):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_texcoords=False,
        export_vertex_color="ACTIVE",
        export_animations=False,
        export_all_influences=False,
    )
    print("EXPORT", path, os.path.getsize(path) // 1024, "KB")


# ---------------------------------------------------------------------------
# The bulldog
# ---------------------------------------------------------------------------
HC = V3(0, 0.468, 0.355)  # skull centre


def H(x, y, z):
    return HC + V3(x, y, z)


# name, parent, joint position (identity rest rotation, so the runtime may turn every bone about model axes)
BONES = [
    ("root", None, V3(0, 0, 0)),
    ("hips", "root", V3(0, 0.335, -0.225)),
    ("spine", "hips", V3(0, 0.345, -0.08)),
    ("chest", "spine", V3(0, 0.335, 0.07)),
    ("neck", "chest", V3(0, 0.375, 0.20)),
    ("head", "neck", V3(0, 0.435, 0.305)),
    ("jaw", "head", H(0, -0.052, 0.035)),
    ("tongue", "jaw", H(0, -0.070, 0.125)),
    ("ear.L", "head", H(0.082, 0.070, -0.012)),
    ("ear.R", "head", H(-0.082, 0.070, -0.012)),
    ("tail1", "hips", V3(0, 0.375, -0.325)),
    ("tail2", "tail1", V3(0, 0.418, -0.375)),
]
for side, s in (("L", 1), ("R", -1)):
    BONES += [
        (f"armU.{side}", "chest", V3(s * 0.112, 0.275, 0.150)),
        (f"armL.{side}", f"armU.{side}", V3(s * 0.128, 0.170, 0.108)),
        (f"armP.{side}", f"armL.{side}", V3(s * 0.118, 0.052, 0.140)),
        (f"legU.{side}", "hips", V3(s * 0.082, 0.300, -0.225)),
        (f"legL.{side}", f"legU.{side}", V3(s * 0.098, 0.190, -0.165)),
        (f"legH.{side}", f"legL.{side}", V3(s * 0.094, 0.112, -0.268)),
        (f"legP.{side}", f"legH.{side}", V3(s * 0.094, 0.040, -0.250)),
    ]
BPOS = {b[0]: b[2] for b in BONES}


def paw(s, x, y, z, bone, size=1.0):
    out = [ell(V3(x, y, z), V3(0.036, 0.026, 0.044) * size, k=0.02, bone=bone)]
    for i, (dx, dz) in enumerate([(-0.026, 0.026), (-0.0095, 0.038), (0.0095, 0.038), (0.026, 0.026)]):
        out.append(ell(V3(x + dx * size, y - 0.006, z + dz * size), V3(0.0125, 0.0165, 0.0185) * size, k=0.008, bone=bone))
    return out


def dog_body():
    P = []
    # Trunk: deep chest, tucked belly, the slightly raised loin of a bulldog
    P += [
        ell(V3(0, 0.300, 0.120), V3(0.128, 0.132, 0.160), k=0.03, bone="chest"),
        ell(V3(0, 0.318, 0.0), V3(0.118, 0.112, 0.16), k=0.06, bone="spine"),
        ell(V3(0, 0.330, -0.12), V3(0.096, 0.090, 0.13), k=0.06, bone="spine"),
        ell(V3(0, 0.325, -0.235), V3(0.104, 0.098, 0.105), k=0.05, bone="hips"),
        ell(V3(0, 0.225, 0.185), V3(0.070, 0.060, 0.070), k=0.05, bone="chest"),  # brisket
        cone(V3(0, 0.365, 0.15), V3(0, 0.425, 0.285), 0.114, 0.103, k=0.05, bone="neck"),
        ell(V3(0, 0.335, 0.262), V3(0.060, 0.055, 0.045), k=0.03, bone="neck"),  # dewlap
        ell(V3(0, 0.352, 0.292), V3(0.050, 0.022, 0.036), k=0.012, bone="neck"),
        cone(V3(0, 0.368, -0.315), V3(0, 0.418, -0.375), 0.030, 0.021, k=0.03, bone="tail1"),
        cone(V3(0, 0.418, -0.375), V3(0, 0.485, -0.405), 0.021, 0.010, k=0.02, bone="tail2"),
    ]
    for side, s in (("L", 1), ("R", -1)):
        au, al, ap = (BPOS[f"arm{n}.{side}"] for n in "ULP")
        P += [
            ell(V3(s * 0.100, 0.300, 0.140), V3(0.056, 0.092, 0.072), R=rot(12), k=0.03, bone="chest"),
            cone(au + V3(0, 0.0, 0), al, 0.058, 0.044, k=0.03, bone=f"armU.{side}"),
            ell(au + V3(s * 0.020, -0.030, -0.030), V3(0.030, 0.060, 0.030), R=rot(20), k=0.02, bone=f"armU.{side}"),
            cone(V3(s * 0.060, 0.425, 0.090), V3(s * 0.122, 0.300, 0.170), 0.022, 0.026, k=0.03, bone="chest"),
            cone(al, ap, 0.043, 0.031, k=0.02, bone=f"armL.{side}"),
            cone(ap, ap + V3(0, -0.018, 0.012), 0.031, 0.030, k=0.02, bone=f"armP.{side}"),
        ]
        P += paw(s, s * 0.120, 0.026, 0.164, f"armP.{side}", 1.05)
        lu, ll, lh, lp = (BPOS[f"leg{n}.{side}"] for n in "ULHP")
        P += [
            ell(V3(s * 0.076, 0.285, -0.218), V3(0.052, 0.090, 0.086), R=rot(-8), k=0.04, bone=f"legU.{side}"),
            cone(lu + V3(0, -0.02, 0), ll, 0.064, 0.044, k=0.03, bone=f"legU.{side}"),
            ell(lu + V3(s * 0.016, -0.050, -0.030), V3(0.034, 0.072, 0.036), R=rot(-18), k=0.045, bone=f"legU.{side}"),
            cone(ll, lh, 0.042, 0.024, k=0.02, bone=f"legL.{side}"),
            ell(lh + V3(0, 0.004, -0.008), V3(0.022, 0.026, 0.024), k=0.02, bone=f"legL.{side}"),
            cone(lh, lp, 0.024, 0.026, k=0.015, bone=f"legH.{side}"),
        ]
        P += paw(s, s * 0.095, 0.025, -0.232, f"legP.{side}", 0.95)

    # Head
    P += [
        ell(H(0, 0.005, -0.005), V3(0.104, 0.082, 0.098), k=0.04, bone="head"),
        ell(H(0, -0.035, 0.110), V3(0.066, 0.042, 0.052), k=0.03, bone="head"),  # muzzle
        ell(H(0, 0.006, 0.098), V3(0.030, 0.026, 0.044), k=0.02, bone="head"),  # nose bridge
    ]
    for s in (1, -1):
        P += [
            ell(H(s * 0.042, 0.050, 0.040), V3(0.050, 0.038, 0.050), k=0.03, bone="head"),  # forehead
            ell(H(s * 0.078, -0.040, 0.030), V3(0.050, 0.058, 0.064), k=0.03, bone="head"),  # cheek
            ell(H(s * 0.034, -0.040, 0.136), V3(0.037, 0.034, 0.036), k=0.012, bone="head"),  # whisker pad
            ell(H(s * 0.060, -0.078, 0.108), V3(0.021, 0.044, 0.048), R=rot(0, s * 18, s * -8), k=0.022, bone="head"),  # flews
            ell(H(s * 0.050, 0.035, 0.084), V3(0.034, 0.015, 0.020), R=rot(0, s * 24, s * -14), k=0.014, bone="head"),  # brow
            # Lids: a heavy upper one, a slack lower one
            cone(H(s * 0.031, 0.0225, 0.108), H(s * 0.069, 0.0195, 0.093), 0.0105, 0.0100, k=0.007, bone="head"),
            cone(H(s * 0.037, -0.0050, 0.110), H(s * 0.063, -0.0045, 0.101), 0.0045, 0.0045, k=0.006, bone="head"),
            # The rope of skin over the nose and the fold under the eye
            cone(H(s * 0.012, 0.022, 0.134), H(s * 0.056, -0.012, 0.118), 0.0115, 0.0125, k=0.010, bone="head"),
            cone(H(s * 0.056, -0.012, 0.118), H(s * 0.092, -0.052, 0.086), 0.0125, 0.010, k=0.012, bone="head"),
            cone(H(s * 0.064, 0.004, 0.100), H(s * 0.102, -0.022, 0.058), 0.009, 0.007, k=0.014, bone="head"),
        ]
        P += [
            # Loose skin: cheek and forehead folds
            cone(H(s * 0.098, 0.022, 0.045), H(s * 0.112, -0.050, 0.030), 0.012, 0.012, k=0.02, bone="head"),
        ]
    P += [cone(H(-0.014, 0.023, 0.1345), H(0.014, 0.023, 0.1345), 0.0112, k=0.010, bone="head")]
    for s in (1, -1):
        e = "ear.L" if s > 0 else "ear.R"
        P += [
            # Rose ear: short upright base, flap folding forward and out
            ell(H(s * 0.082, 0.078, -0.012), V3(0.030, 0.034, 0.013), R=rot(-10, s * 25, s * -28), k=0.016, bone=e),
            ell(H(s * 0.106, 0.092, 0.000), V3(0.030, 0.0095, 0.027), R=rot(18, s * 10, s * -16), k=0.010, bone=e),
            ell(H(s * 0.130, 0.078, 0.014), V3(0.021, 0.008, 0.020), R=rot(26, s * 10, s * -48), k=0.012, bone=e),
        ]
    # Carvings: eye sockets, line between the forehead bumps, split lip, mouth
    for s in (1, -1):
        P += [ell(H(s * 0.0505, 0.007, 0.1135), V3(0.0165, 0.0112, 0.020), R=rot(0, 0, s * -14), k=0.006, cut=True)]
        P += [ell(H(s * 0.092, 0.078, 0.014), V3(0.013, 0.010, 0.020), R=rot(20, s * 20, s * -20), k=0.010, cut=True)]
    P += [
        cone(H(0, 0.108, 0.03), H(0, 0.070, 0.105), 0.010, 0.006, k=0.03, cut=True),
        cone(H(0, -0.025, 0.182), H(0, -0.075, 0.180), 0.0055, k=0.008, cut=True),
        ell(H(0, -0.088, 0.112), V3(0.044, 0.030, 0.068), k=0.012, cut=True),
    ]
    return P


def dog_jaw():
    P = [
        ell(H(0, -0.098, 0.098), V3(0.050, 0.020, 0.066), k=0.02, bone="jaw"),
        ell(H(0, -0.094, 0.150), V3(0.038, 0.021, 0.024), k=0.02, bone="jaw"),
        ell(H(0, -0.112, 0.120), V3(0.040, 0.020, 0.045), k=0.02, bone="jaw"),
        cone(H(-0.028, -0.080, 0.150), H(0.028, -0.080, 0.150), 0.0085, k=0.012, bone="jaw"),  # lower lip
        ell(H(0, -0.074, 0.105), V3(0.030, 0.0085, 0.050), k=0.008, cut=True),
    ]
    for s in (1, -1):
        P.insert(3, cone(H(s * 0.030, -0.080, 0.148), H(s * 0.046, -0.082, 0.070), 0.0085, k=0.012, bone="jaw"))
    return P


WHITE, TAN, DARK, PINK = srgb(0xE9DFCF), srgb(0xA9683A), srgb(0x2A1D18), srgb(0xC98A80)


def mixc(a, b, t):
    return a + (np.asarray(b) - a) * np.asarray(t)[:, None]


def dog_coat(p, n):
    """White bulldog with tan ears and eye patches, a saddle patch and a spot on the rump."""
    w = (fbm(p, 14, 3, 1) - 0.5) * 0.085
    edge = (fbm(p, 90, 2, 4) - 0.5) * 0.020
    d = p - HC
    ax = np.abs(d[:, 0])
    c = np.tile(WHITE, (len(p), 1))
    c = mixc(c, srgb(0xD8C4A6), 0.55 * ss(0.30, 0.42, p[:, 1]) * ss(0.12, -0.1, p[:, 2]))
    # Head mask with a white blaze
    blaze = ss(0.018, 0.032, ax + w * 0.35 + edge * 0.6)
    mask = blaze * ss(-0.066, -0.040, d[:, 1] + w * 0.6 + edge) * ss(0.135, 0.108, d[:, 2] + edge) * ss(-0.115, -0.085, d[:, 2] + w)
    # Saddle on the left shoulder, spot on the right rump, ring at the tail root
    sad = ss(0.150, 0.128, np.linalg.norm((p - V3(0.06, 0.41, -0.03)) / V3(1.0, 0.95, 1.05), axis=1) + w + edge)
    rump = ss(0.105, 0.085, np.linalg.norm(p - V3(-0.085, 0.36, -0.245), axis=1) + w + edge)
    tail = ss(0.060, 0.045, np.linalg.norm(p - V3(0, 0.385, -0.335), axis=1) + edge)
    t = np.clip(np.maximum.reduce([mask, sad, rump, tail]), 0, 1)
    tan = TAN * (0.80 + 0.42 * fbm(p, 26, 3, 7))[:, None]
    tan = mixc(tan, srgb(0x5B321C), 0.55 * ss(0.05, 0.1, d[:, 1]) * ss(0.085, 0.13, ax) * (t > 0.3))
    c = mixc(c, tan, t)
    # Bare skin: belly, inner ear
    belly = ss(0.235, 0.20, p[:, 1]) * ss(-0.35, -0.8, n[:, 1]) * ss(0.085, 0.05, np.abs(p[:, 0]))
    c = mixc(c, PINK, 0.65 * belly)
    ear = ss(0.022, 0.010, np.minimum(np.linalg.norm(d - V3(0.092, 0.076, 0.016), axis=1), np.linalg.norm(d - V3(-0.092, 0.076, 0.016), axis=1)))
    c = mixc(c, srgb(0xA8645A), 0.8 * ear)
    # Dark rims of eyes, lips and nose, freckles on the whisker pads
    ed = np.minimum(np.linalg.norm(d - V3(0.0505, 0.010, 0.106), axis=1), np.linalg.norm(d - V3(-0.0505, 0.010, 0.106), axis=1))
    c = mixc(c, DARK, 0.95 * ss(0.030, 0.0215, ed))
    nose = np.linalg.norm((d - V3(0, 0.0, 0.158)) / V3(1.25, 1, 1), axis=1)
    c = mixc(c, DARK, 0.85 * ss(0.033, 0.024, nose))
    lip = ss(-0.098, -0.112, d[:, 1] + edge * 0.5) * ss(0.03, 0.07, d[:, 2]) * ss(0.085, 0.07, ax)
    c = mixc(c, srgb(0x4A302A), 0.8 * lip)
    inside = ss(0.058, 0.045, np.linalg.norm((d - V3(0, -0.085, 0.105)) / V3(1, 0.75, 1.35), axis=1))
    c = mixc(c, srgb(0x6E2B2B), inside)
    fr = ss(0.70, 0.78, noise3(p, 150, 9)) * ss(0.05, 0.03, np.abs(d[:, 1] + 0.04)) * ss(0.115, 0.14, d[:, 2])
    c = mixc(c, DARK, 0.55 * fr)
    # Grubby feet
    c = mixc(c, srgb(0x9C7F62), 0.45 * ss(0.07, 0.0, p[:, 1]))
    return c * (0.93 + 0.14 * fbm(p, 60, 2, 3))[:, None]


def dog_jaw_color(p, n):
    d = p - HC
    c = np.tile(WHITE * 0.95, (len(p), 1))
    c = mixc(c, srgb(0x4A302A), ss(-0.090, -0.080, d[:, 1]))
    c = mixc(c, srgb(0x7E3434), ss(0.3, 0.8, n[:, 1]) * ss(0.044, 0.034, np.abs(d[:, 0])) * ss(0.150, 0.138, d[:, 2]))
    return c


def weights(p, prims, sharp=0.011):
    names = [b[0] for b in BONES]
    W = np.zeros((len(p), len(names)))
    best = np.full(len(p), np.inf)
    D = {}
    for pr in prims:
        if pr.cut:
            continue
        d = pr.fn(p)
        j = names.index(pr.bone)
        D[j] = np.minimum(D.get(j, np.inf), d)
        best = np.minimum(best, d)
    for j, d in D.items():
        W[:, j] = np.exp(-(d - best) / sharp)
    # No bleeding between left and right limbs
    for j, nme in enumerate(names):
        if nme[-2:] in (".L", ".R"):
            W[:, j] *= ss(-0.012, 0.012, p[:, 0] * (1 if nme.endswith("L") else -1))
    order = np.argsort(-W, 1)
    for r in range(4, W.shape[1]):
        W[np.arange(len(p)), order[:, r]] = 0
    return W / W.sum(1, keepdims=True)


def assign(ob, W):
    names = [b[0] for b in BONES]
    for j, nme in enumerate(names):
        g = ob.vertex_groups.new(name=nme)
        for i in np.nonzero(W[:, j] > 0.004)[0]:
            g.add([int(i)], float(W[i, j]), "REPLACE")


def rigid(ob, bone):
    names = [b[0] for b in BONES]
    W = np.zeros((len(ob.data.vertices), len(names)))
    W[:, names.index(bone)] = 1
    assign(ob, W)


def build_dog():
    reset()
    fur, gloss, collar_m, metal = (
        material("Dog_Fur", 0.82),
        material("Dog_Gloss", 0.16),
        material("Dog_Collar", 0.55),
        material("Dog_Metal", 0.30, 1.0),
    )
    body_p, jaw_p = dog_body(), dog_jaw()
    f = field(body_p)
    body = sdf_object("Dog_Body", body_p, 0.0042, 21000, dog_coat, fur, ao=(0.045, 0.85), bounds=(V3(-0.3, -0.05, -0.55), V3(0.3, 0.7, 0.65)))
    p, _ = vert_data(body)
    assign(body, weights(p, body_p))
    jaw = sdf_object("Dog_Jaw", jaw_p, 0.0036, 1700, dog_jaw_color, fur, ao=(0.03, 0.6))
    rigid(jaw, "jaw")

    G = []

    def g(prims, h, n, col, bone, **kw):
        ob = sdf_object("g", prims, h, n, col, kw.pop("mat", gloss), ao=(0.02, 0.4), pad=0.01, **kw)
        rigid(ob, bone)
        G.append(ob)

    for s in (1, -1):
        eye = H(s * 0.0490, 0.0070, 0.0905)

        def iris(p, n, eye=eye, s=s):
            look = V3(s * 0.20, 0.02, 1.0)
            look = look / np.linalg.norm(look)
            q = p - eye
            q = q / np.linalg.norm(q, axis=1, keepdims=True)
            a = np.arccos(np.clip(q @ look, -1, 1))
            c = np.tile(srgb(0xD9CDBF), (len(p), 1))
            c = mixc(c, DARK, ss(1.0, 1.12, a))
            c = mixc(c, srgb(0x57300F), ss(0.92, 0.84, a))
            c = mixc(c, srgb(0x060404), np.maximum(ss(0.50, 0.42, a), ss(0.74, 0.84, a) * ss(1.0, 0.92, a)))
            return c

        g([ell(eye, V3(0.0182, 0.0182, 0.0182))], 0.0022, 1400, iris, "head")
        g([cone(H(s * 0.026, -0.076, 0.157), H(s * 0.028, -0.052, 0.163), 0.0055, 0.0018)], 0.002, 200, 0xEFE3C8, "jaw")
    g(
        [ell(H(s * 0.013, -0.066 - 0.002, 0.160), V3(0.0042, 0.006, 0.0035), k=0.002) for s in (1, -1)]
        + [ell(H(s * 0.0045, -0.066 - 0.002, 0.162), V3(0.0038, 0.006, 0.0035), k=0.002) for s in (1, -1)],
        0.002, 260, 0xEFE3C8, "jaw",
    )
    g(
        [
            ell(H(0, -0.001, 0.160), V3(0.026, 0.018, 0.014), k=0.01),
            ell(H(0, -0.014, 0.162), V3(0.012, 0.012, 0.010), k=0.01),
            ell(H(0.0125, -0.003, 0.176), V3(0.0062, 0.0052, 0.012), k=0.004, cut=True),
            ell(H(-0.0125, -0.003, 0.176), V3(0.0062, 0.0052, 0.012), k=0.004, cut=True),
        ],
        0.0016, 1300, lambda p, n: np.tile(srgb(0x1C1614), (len(p), 1)) * (0.7 + 0.6 * noise3(p, 420, 2))[:, None], "head",
    )
    # Tongue: broad, with a middle groove; weighted from the jaw into the tongue bone
    tp = [
        ell(H(0, -0.0745, 0.115), V3(0.027, 0.0065, 0.050), k=0.01),
        ell(H(0, -0.0735, 0.158), V3(0.0245, 0.0055, 0.034), k=0.012),
        cone(H(0, -0.064, 0.10), H(0, -0.065, 0.185), 0.0028, k=0.006, cut=True),
    ]
    tg = sdf_object("Dog_Tongue", tp, 0.0024, 1000, 0xD8697A, gloss, ao=(0.01, 0.2), pad=0.01)
    p, _ = vert_data(tg)
    W = np.zeros((len(p), len(BONES)))
    names = [b[0] for b in BONES]
    t = ss(0.118, 0.150, p[:, 2] - HC[2])
    W[:, names.index("tongue")], W[:, names.index("jaw")] = t, 1 - t
    assign(tg, W)
    G.append(tg)
    for side, s in (("L", 1), ("R", -1)):
        for bone, x, y, z, k in ((f"armP.{side}", s * 0.120, 0.026, 0.164, 1.05), (f"legP.{side}", s * 0.095, 0.025, -0.232, 0.95)):
            for dx, dz in [(-0.026, 0.026), (-0.0095, 0.038), (0.0095, 0.038), (0.026, 0.026)]:
                q = V3(x + dx * k, y - 0.008, z + (dz + 0.015) * k)
                g([cone(q, q + V3(0, -0.007, 0.0075), 0.0042, 0.0016)], 0.0022, 60, 0x3A2C26, bone)

    # Collar: follows the skin around the neck
    c0, axis = V3(0, 0.405, 0.238), V3(0, 0.09, 0.115)
    axis = axis / np.linalg.norm(axis)
    e1 = V3(1, 0, 0)
    e2 = np.cross(axis, e1)
    th = np.linspace(0, 2 * math.pi, 56, endpoint=False)
    rows = [(-0.0165, 0.001), (-0.0165, 0.0065), (-0.012, 0.0085), (0, 0.0088), (0.012, 0.0085), (0.0165, 0.0065), (0.0165, 0.001)]
    P = np.zeros((len(rows), len(th), 3))
    ts = np.linspace(0.03, 0.2, 260)
    for i, (off, out) in enumerate(rows):
        for j, a in enumerate(th):
            dirv = math.cos(a) * e1 + math.sin(a) * e2
            ray = c0 + axis * off * 0.9 + ts[:, None] * dirv
            v = f(ray)
            r = ts[np.argmax(v > 0)]
            P[i, j] = c0 + axis * off + dirv * (r + out)
    P = (P + np.roll(P, 1, 1) + np.roll(P, -1, 1)) / 3
    cc = np.tile(srgb(0xA81E1C), (P.shape[0], P.shape[1], 1))
    cc[[1, 5]] *= 0.55
    cc[[0, 6]] *= 0.35
    # Cross product of the lattice directions must face outwards
    col = grid_object("Dog_Collar", P[::-1], cc, collar_m)
    rigid(col, "neck")
    studs = []
    M = []
    front = np.argmin(P[3, :, 1])
    for j in range(0, len(th), 7):
        q = P[3, (front + 3 + j) % len(th)]
        M.append(ell(q, V3(0.0065, 0.0065, 0.0065), k=0.001))
    g(M, 0.002, 700, 0xE8E2D4, "neck", mat=metal)
    q = P[3, front]
    tagc = q + V3(0, -0.026, 0.004)
    g(
        [ell(tagc, V3(0.0175, 0.0175, 0.0028), k=0.002), torus(q + V3(0, -0.007, 0.002), 0.007, 0.0016, R=rot(0, 0, 90), k=0.002)],
        0.0018, 600, 0xE2B44A, "neck", mat=metal,
    )
    fur_ob = join([body, jaw], "Dog_Fur")
    glossy, metals = ([o for o in G if o.data.materials[0] == m] for m in (gloss, metal))
    hard, met = join(glossy, "Dog_Gloss"), join(metals, "Dog_Metal")
    for ob, tris in ((fur_ob, 5300), (hard, 1650), (met, 420), (col, 420)):
        lighten(ob, tris)

    arm = bpy.data.armatures.new("DogRig")
    rig = bpy.data.objects.new("DogRig", arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for nme, par, pos in BONES:
        eb = arm.edit_bones.new(nme)
        h = to_bl(pos[None])[0]
        eb.head, eb.tail = h, h + np.array([0, 0.03, 0])
        if par:
            eb.parent = arm.edit_bones[par]
    bpy.ops.object.mode_set(mode="OBJECT")
    for ob in (fur_ob, hard, met, col):
        ob.parent = rig
        ob.modifiers.new("a", "ARMATURE").object = rig
        print(ob.name, len(ob.data.vertices), "verts", len(ob.data.polygons), "faces")
    export(os.path.join(MODELS, "dogtown_dog.glb"))


# ---------------------------------------------------------------------------
# Garden things to knock over
# ---------------------------------------------------------------------------
def weathered(hexv, grime=0.35, chips=0.0, chip_col=0xCFC6B8, seed=0):
    base = srgb(hexv)

    def c(p, n):
        k = 0.86 + 0.28 * fbm(p, 30, 3, seed + 2)
        out = np.tile(base, (len(p), 1)) * k[:, None]
        if chips:
            out = mixc(out, srgb(chip_col), ss(0.76 - chips * 0.2, 0.80 - chips * 0.2, fbm(p, 46, 3, seed + 5)))
        # Dust settles low and in upward facing hollows
        d = grime * ss(0.09, 0.0, p[:, 1]) + grime * 0.35 * fbm(p, 18, 2, seed)
        return mixc(out, srgb(0x6B5A45), np.clip(d, 0, 0.8))

    return c


def build_gnome(name, hat, coat, trousers, tool, seed):
    clay, gloss = material("Props_Painted", 0.62), material("Props_Gloss", 0.22)
    parts = []

    def g(prims, h, n, col, extra=None, mat=clay, ao=(0.03, 0.8), chips=0.0):
        n = int(n * 0.55)
        c = weathered(col, seed=seed, chips=chips) if isinstance(col, int) else col
        parts.append(sdf_object("g", prims, h, n, c, mat, extra=extra, ao=ao, pad=0.01))

    boots, legs, sleeves, hands = [], [], [], []
    for s in (1, -1):
        boots += [
            ell(V3(s * 0.050, 0.032, 0.030), V3(0.041, 0.032, 0.062), R=rot(0, s * 14), k=0.012),
            cone(V3(s * 0.050, 0.03, 0.0), V3(s * 0.050, 0.070, -0.004), 0.038, 0.040, k=0.015),
            torus(V3(s * 0.050, 0.074, -0.004), 0.037, 0.0075, k=0.006),
        ]
        legs += [ell(V3(s * 0.046, 0.105, 0.0), V3(0.054, 0.058, 0.055), k=0.03)]
    el = V3(0.128, 0.176, 0.020)
    ha = V3(0.098, 0.168, 0.098)
    el2, ha2 = V3(-0.128, 0.170, 0.030), V3(-0.050, 0.150, 0.112)
    for sh, e, h_ in ((V3(0.082, 0.238, 0.0), el, ha), (V3(-0.082, 0.238, 0.0), el2, ha2)):
        sleeves += [cone(sh, e, 0.038, 0.034, k=0.03), cone(e, h_, 0.033, 0.028, k=0.02), ell(h_, V3(0.031, 0.031, 0.031), k=0.008)]
        d = (h_ - e) / np.linalg.norm(h_ - e)
        hands += [ell(h_ + d * 0.026, V3(0.023, 0.025, 0.022), k=0.01), cone(h_ + d * 0.03 + V3(0, 0.016, -0.004), h_ + d * 0.034 + V3(0, 0.026, 0.010), 0.008, k=0.006)]
    g(boots, 0.0036, 1500, 0x4A2F1D)
    g(legs, 0.004, 700, trousers)
    fold = lambda p: 0.0022 * np.sin(np.arctan2(p[..., 0], p[..., 2]) * 13) * ss(0.24, 0.13, p[..., 1])
    g(
        [ell(V3(0, 0.200, 0), V3(0.100, 0.098, 0.088), k=0.03), cone(V3(0, 0.150, 0), V3(0, 0.128, 0), 0.100, 0.104, k=0.03), ell(V3(0, 0.175, 0.025), V3(0.088, 0.070, 0.080), k=0.03),
         ell(V3(0, 0.020, 0), V3(0.2, 0.092, 0.2), k=0.01, cut=True)] + sleeves,
        0.0036, 3000, coat, extra=fold,
    )
    g([torus(V3(0, 0.150, 0.006), 0.1055, 0.0095, squash=1.5)], 0.0034, 900, 0x2B1B12, mat=gloss, chips=0)
    g(
        [ell(V3(0, 0.150, 0.116), V3(0.026, 0.021, 0.007), k=0.004), ell(V3(0, 0.150, 0.122), V3(0.015, 0.011, 0.008), k=0.003, cut=True)],
        0.0022, 400, 0xD6A33A, mat=gloss, chips=0,
    )
    g(hands, 0.003, 900, 0xD99A76)

    def face(p, n):
        c = weathered(0xE0A583, seed=seed, grime=0.12)(p, n)
        ch = np.minimum(np.linalg.norm(p - V3(0.036, 0.288, 0.062), axis=1), np.linalg.norm(p - V3(-0.036, 0.288, 0.062), axis=1))
        ns = np.linalg.norm(p - V3(0, 0.300, 0.088), axis=1)
        c = mixc(c, srgb(0xC8543F), 0.75 * ss(0.030, 0.012, ch))
        return mixc(c, srgb(0xC95A45), 0.7 * ss(0.026, 0.016, ns))

    g(
        [ell(V3(0, 0.305, 0.010), V3(0.066, 0.066, 0.062), k=0.02), ell(V3(0, 0.301, 0.084), V3(0.0185, 0.0180, 0.0185), k=0.007)]
        + [ell(V3(s * 0.035, 0.290, 0.056), V3(0.023, 0.020, 0.019), k=0.012) for s in (1, -1)]
        + [ell(V3(s * 0.068, 0.305, 0.004), V3(0.012, 0.018, 0.014), k=0.008) for s in (1, -1)]
        + [ell(V3(s * 0.0245, 0.322, 0.075), V3(0.011, 0.0085, 0.010), k=0.006, cut=True) for s in (1, -1)],
        0.0028, 2200, face,
    )
    g([ell(V3(s * 0.0240, 0.3205, 0.0625), V3(0.0095, 0.0095, 0.0095)) for s in (1, -1)], 0.0017, 700,
      lambda p, n: np.where((np.linalg.norm(p - V3(0.0225, 0.3205, 0.0715), axis=1) < 0.0052)[:, None] | (np.linalg.norm(p - V3(-0.0225, 0.3205, 0.0715), axis=1) < 0.0052)[:, None], srgb(0x1B2A3A), srgb(0xE9E4DA)),
      mat=gloss, chips=0)
    strands = lambda p: 0.0032 * np.sin(p[..., 0] * 300 + 7 * np.sin(p[..., 1] * 38)) * ss(0.30, 0.25, p[..., 1])
    g(
        [ell(V3(0, 0.262, 0.052), V3(0.066, 0.042, 0.042), k=0.03), cone(V3(0, 0.240, 0.070), V3(0.004, 0.168, 0.106), 0.052, 0.012, k=0.03)]
        + [cone(V3(s * 0.062, 0.305, 0.022), V3(s * 0.050, 0.258, 0.050), 0.016, 0.024, k=0.02) for s in (1, -1)]
        + [ell(V3(0, 0.312, 0.080), V3(0.045, 0.030, 0.040), k=0.012, cut=True)],
        0.0028, 3000, 0xE9E3D6, extra=strands,
    )
    g(
        [cone(V3(s * 0.006, 0.283, 0.094), V3(s * 0.036, 0.268, 0.086), 0.0125, 0.0110, k=0.008) for s in (1, -1)]
        + [cone(V3(s * 0.036, 0.268, 0.086), V3(s * 0.060, 0.276, 0.066), 0.0110, 0.0035, k=0.008) for s in (1, -1)],
        0.0024, 1100, 0xF0EBDF, extra=lambda p: 0.0012 * np.sin(p[..., 1] * 600 + np.abs(p[..., 0]) * 220),
    )
    g([cone(V3(s * 0.010, 0.337, 0.079), V3(s * 0.042, 0.334, 0.066), 0.0075, 0.0052) for s in (1, -1)], 0.0022, 700, 0xEDE7DA)
    g(
        [cone(V3(0, 0.352, 0.002), V3(0.002, 0.425, -0.008), 0.070, 0.045, k=0.03), cone(V3(0.002, 0.425, -0.008), V3(0.016, 0.505, -0.022), 0.045, 0.012, k=0.03),
         torus(V3(0, 0.346, 0.003), 0.066, 0.0125, R=rot(4), k=0.012)],
        0.0032, 2000, hat, extra=lambda p: 0.0018 * np.sin(p[..., 1] * 95 + 2.4 * np.sin(np.arctan2(p[..., 0], p[..., 2]) * 2)) * ss(0.37, 0.42, p[..., 1]),
    )
    hx = ha + (ha - el) / np.linalg.norm(ha - el) * 0.028
    if tool == "shovel":
        g([cone(hx + V3(0, -0.145, 0.006), hx + V3(0, 0.150, -0.006), 0.0068), cone(hx + V3(-0.022, 0.152, -0.006), hx + V3(0.022, 0.152, -0.006), 0.0066, k=0.006)], 0.0026, 500, 0x9A6B3E)
        g([ell(hx + V3(0, -0.128, 0.008), V3(0.030, 0.042, 0.0075), k=0.004)], 0.0026, 500, 0x8D9294, mat=gloss)
    elif tool == "lantern":
        q = hx + V3(0, -0.062, 0.004)
        g([torus(q + V3(0, 0.050, 0), 0.016, 0.0024, R=rot(90)), ell(q + V3(0, 0.032, 0), V3(0.024, 0.009, 0.024), k=0.004), ell(q + V3(0, -0.030, 0), V3(0.024, 0.007, 0.024), k=0.004)]
          + [cone(q + V3(math.cos(a) * 0.019, -0.03, math.sin(a) * 0.019), q + V3(math.cos(a) * 0.019, 0.032, math.sin(a) * 0.019), 0.0022, k=0.002) for a in np.arange(4) * math.pi / 2], 0.0022, 1300, 0x3B3A38, mat=gloss, chips=0)
        g([cone(q + V3(0, -0.022, 0), q + V3(0, 0.022, 0), 0.0150)], 0.003, 260, 0xF3C766, mat=gloss, chips=0)
    else:  # fishing rod
        a, b, c = hx + V3(0, -0.05, -0.01), hx + V3(0.012, 0.13, 0.035), hx + V3(0.020, 0.27, 0.105)
        g([cone(a, b, 0.0062, 0.0048, k=0.006), cone(b, c, 0.0048, 0.0028, k=0.006), ell(hx + V3(0.008, -0.022, 0.004), V3(0.011, 0.011, 0.011), k=0.004)], 0.0024, 600, 0x8A6138)
        g([cone(c, c + V3(0, -0.16, 0.012), 0.0014), ell(c + V3(0, -0.175, 0.012), V3(0.0085, 0.016, 0.0055), k=0.003), ell(c + V3(0, -0.197, 0.012), V3(0.0100, 0.006, 0.003), k=0.004)], 0.0016, 700, 0x9FB4BE, mat=gloss, chips=0)
    # Painted base plate of cast concrete
    parts.append(lathe("base", [(0.001, 0.0), (0.112, 0.0), (0.118, 0.004), (0.118, 0.014), (0.112, 0.019), (0.001, 0.019)], 40, weathered(0x6F7B4A, seed=seed, chips=0.35, chip_col=0x9A948A), clay))
    for o in parts[:-1]:
        for v in o.data.vertices:
            v.co.z += 0.014
    return join(parts, name)


def build_flamingo():
    gloss, metal = material("Props_Gloss", 0.22), material("Props_Metal", 0.38, 0.9)
    B = V3(0, 0.560, 0)
    curve = [V3(0, 0.605, 0.125), V3(0, 0.675, 0.190), V3(0, 0.750, 0.185), V3(0, 0.815, 0.130), V3(0, 0.875, 0.115), V3(0, 0.920, 0.150), V3(0, 0.925, 0.200)]
    rr = [0.040, 0.027, 0.0215, 0.020, 0.020, 0.0235, 0.029]
    prims = [
        ell(B, V3(0.088, 0.092, 0.165), R=rot(-10), k=0.04),
        ell(B + V3(0, 0.030, 0.085), V3(0.060, 0.062, 0.080), k=0.05),
        ell(B + V3(0, 0.020, -0.165), V3(0.042, 0.034, 0.095), R=rot(14), k=0.05),
    ]
    prims += [cone(curve[i], curve[i + 1], rr[i], rr[i + 1], k=0.02) for i in range(6)]
    prims += [cone(V3(0, 0.922, 0.215), V3(0, 0.905, 0.262), 0.020, 0.0145, k=0.02), cone(V3(0, 0.905, 0.262), V3(0, 0.868, 0.272), 0.0145, 0.0065, k=0.012)]
    prims += [cone(V3(s * 0.045, 0.500, 0.010), V3(s * 0.040, 0.455, 0.008), 0.024, 0.011, k=0.03) for s in (1, -1)]

    def wings(p):
        """Moulded feather rows, like the real blow-moulded 1957 bird."""
        x, y, z = np.abs(p[..., 0]), p[..., 1] - 0.565, p[..., 2] + 0.02
        inw = ss(0.155, 0.120, np.hypot(z * 0.95, (y - 0.01 + z * 0.12) * 1.9)) * ss(0.035, 0.06, x)
        rows = np.abs(np.sin((z * 1.0 + np.abs(np.sin((y + 0.4) * 62)) * 0.018) * 62))
        return -0.007 * inw - 0.0045 * inw * (1 - rows)

    def col(p, n):
        c = np.tile(srgb(0xF0527E), (len(p), 1)) * (0.92 + 0.16 * fbm(p, 12, 2, 3))[:, None]
        c = mixc(c, srgb(0xF99BB0), 0.55 * ss(0.57, 0.44, p[:, 1]))  # sun-bleached belly
        c = mixc(c, srgb(0xE23A5E), 0.5 * ss(0.035, 0.07, np.abs(p[:, 0])) * ss(0.05, -0.05, np.abs(p[:, 1] - 0.565) - 0.05))
        bk = ss(0.222, 0.232, p[:, 2]) * ss(0.86, 0.87, p[:, 1])
        c = mixc(c, srgb(0xE9C35A), bk)
        c = mixc(c, srgb(0x16110F), ss(0.254, 0.262, p[:, 2] - (p[:, 1] - 0.905) * 0.35) * bk)
        return c

    body = sdf_object("f", prims, 0.0042, 5200, col, gloss, extra=wings, ao=(0.05, 0.55))
    eyes = sdf_object("e", [ell(V3(s * 0.0245, 0.933, 0.203), V3(0.006, 0.0075, 0.0075)) for s in (1, -1)], 0.0018, 260,
                      lambda p, n: np.where((np.abs(p[:, 0]) > 0.0272)[:, None], srgb(0x100C0C), srgb(0xF2DF9A)), gloss, ao=(0.01, 0))
    legs = []
    for s in (1, -1):
        legs.append(sdf_object("l", [cone(V3(s * 0.040, 0.47, 0.008), V3(s * 0.048, 0.235, 0.018), 0.0058, k=0.004), cone(V3(s * 0.048, 0.235, 0.018), V3(s * 0.050, 0.02, 0.0), 0.0058, k=0.004)], 0.003, 420, 0x8D8A84, metal, ao=(0.02, 0.3)))
    base = lathe("b", [(0.001, 0.0), (0.150, 0.0), (0.160, 0.006), (0.160, 0.030), (0.150, 0.040), (0.05, 0.046), (0.001, 0.046)], 40, weathered(0x9A9186, seed=4), material("Props_Painted", 0.62))
    return join([body, eyes, base] + legs, "Flamingo")


def galv(p, row=None, seed=0):
    k = 0.80 + 0.30 * fbm(p, 16, 3, seed)
    c = np.tile(srgb(0xA9AEB0), (len(p), 1)) * k[:, None]
    return mixc(c, srgb(0x7A4526), 0.75 * ss(0.60, 0.74, fbm(p, 9, 4, seed + 3)) * (0.35 + 0.65 * ss(0.16, 0.0, p[:, 1])))


def build_bin():
    metal = material("Props_Metal", 0.38, 0.9)
    ribs = lambda R, Y, th: 0.0045 * np.sign(np.sin(th * 26)) * np.abs(np.sin(th * 26)) ** 0.6 * ss(0.10, 0.14, Y) * ss(0.52, 0.48, Y) * (R > 0.18)
    rust = lambda p, row: galv(p, seed=2)
    body = lathe("b", [(0.001, 0.02), (0.190, 0.02), (0.196, 0.0), (0.203, 0.004), (0.206, 0.03), (0.206, 0.070), (0.2115, 0.078), (0.2115, 0.090), (0.207, 0.098), (0.210, 0.14), (0.220, 0.30), (0.231, 0.48), (0.233, 0.52), (0.240, 0.528), (0.240, 0.540), (0.235, 0.548), (0.237, 0.590), (0.244, 0.596), (0.244, 0.606), (0.236, 0.608)], 78, rust, metal, radial=ribs)
    lid = lathe("l", [(0.246, 0.585), (0.252, 0.583), (0.254, 0.592), (0.251, 0.612), (0.240, 0.620), (0.215, 0.630), (0.205, 0.640), (0.190, 0.642), (0.120, 0.660), (0.050, 0.670), (0.001, 0.672)], 72, rust, metal)
    T = [torus(V3(0, 0.672, 0), 0.040, 0.0065, R=rot(90), squash=1.0)]
    for s in (1, -1):
        T += [torus(V3(s * 0.232, 0.440, 0), 0.042, 0.0060, R=rot(0, 0, 0) @ rot(0, 0, 90) @ rot(0, 0, s * 12), k=0.004), ell(V3(s * 0.228, 0.475, 0), V3(0.010, 0.012, 0.030), k=0.006)]
    h = sdf_object("h", T, 0.0038, 1600, lambda p, n: galv(p, seed=5), metal, ao=(0.02, 0.3))
    return join([body, lid, h], "Bin")


def build_can():
    """Enamelled watering can with a long spout and a brass rose."""
    paint, metal = material("Props_Gloss", 0.22), material("Props_Metal", 0.38, 0.9)
    chip = weathered(0x2F6E56, seed=11, chips=0.42, chip_col=0x3A302A)
    oval = lambda R, Y, th: R * 0.16 * np.cos(2 * th)
    body = lathe("b", [(0.001, 0.008), (0.098, 0.008), (0.104, 0.0), (0.109, 0.004), (0.109, 0.016), (0.104, 0.022), (0.107, 0.10), (0.104, 0.172), (0.109, 0.178), (0.109, 0.188), (0.100, 0.194), (0.072, 0.216), (0.050, 0.224), (0.046, 0.222), (0.046, 0.205), (0.085, 0.180), (0.001, 0.170)], 64, lambda p, r: chip(p, None), paint, radial=oval)
    S = [cone(V3(0, 0.055, 0.095), V3(0, 0.175, 0.235), 0.027, 0.0155, k=0.012), cone(V3(0, 0.175, 0.235), V3(0, 0.225, 0.300), 0.0155, 0.0145, k=0.012), cone(V3(0, 0.155, 0.10), V3(0, 0.150, 0.205), 0.0055, k=0.008)]
    # Handles: one over the top, one at the back
    def arc(pts, r):
        return [cone(pts[i], pts[i + 1], r, k=0.008) for i in range(len(pts) - 1)]
    S += arc([V3(0, 0.205 + 0.115 * math.sin(a), 0.062 * math.cos(a) - 0.005) for a in np.linspace(0.05, math.pi - 0.05, 9)], 0.0082)
    S += arc([V3(0, 0.115 + 0.075 * math.cos(a), -0.105 - 0.075 * math.sin(a)) for a in np.linspace(0.1, math.pi - 0.1, 8)], 0.0075)
    sp = sdf_object("s", S, 0.0036, 3000, lambda p, n: chip(p, n), paint, ao=(0.03, 0.4))
    ax = V3(0, 0.050, 0.065) / np.linalg.norm(V3(0, 0.050, 0.065))
    q = V3(0, 0.225, 0.300)
    rose = sdf_object("r", [cone(q, q + ax * 0.034, 0.016, 0.034, k=0.004), Prim(lambda p: -((p - q - ax * 0.040) @ -ax) , k=0.003, cut=True)], 0.0026, 900,
                      lambda p, n: mixc(np.tile(srgb(0xB98E3C), (len(p), 1)), srgb(0x3A2A14), ss(0.60, 0.68, noise3(p, 210, 3)) * ss(0.7, 0.9, n @ ax)), metal, ao=(0.02, 0.2))
    return join([body, sp, rose], "WateringCan")


def leaf_strip(base, yaw, length, width, lift, droop, seg=9, fold=0.25):
    """Tapering, curved, V-folded leaf: 3 columns."""
    out = np.array([math.sin(yaw), 0, math.cos(yaw)])
    side = np.array([math.cos(yaw), 0, -math.sin(yaw)])
    P = np.zeros((seg, 3, 3))
    pos, ang = np.array(base, float), lift
    for i in range(seg):
        t = i / (seg - 1)
        w = width * (0.55 + 1.6 * t * (1 - t) * (1 - t * 0.4)) * (1 - t**2.6) + 0.0006
        up = np.array([0, 1, 0])
        nrm = up * math.cos(ang) - out * math.sin(ang)
        P[i, 1] = pos
        for k, s in ((0, -1), (2, 1)):
            P[i, k] = pos + side * s * w + nrm * w * fold
        pos = pos + (out * math.cos(ang) + up * math.sin(ang)) * length / (seg - 1)
        ang -= droop / (seg - 1)
    return P


def build_pot(name, plant, seed):
    clay, leaf_m = material("Props_Painted", 0.62), material("Props_Leaf", 0.55, 0, True)

    def terra(p, row):
        c = weathered(0xB5633C, seed=seed, grime=0.2)(p, None)
        c = mixc(c, srgb(0xD9C7B0), 0.6 * ss(0.55, 0.72, fbm(p * V3(1, 0.5, 1), 13, 3, seed + 8)) * ss(0.0, 0.1, p[:, 1]) * ss(0.24, 0.16, p[:, 1]))  # lime bloom
        return mixc(c, srgb(0x2A1C12), (np.asarray(row) >= 12).astype(float))

    pot = lathe("p", [(0.001, 0.006), (0.098, 0.006), (0.103, 0.0), (0.106, 0.004), (0.138, 0.190), (0.141, 0.196), (0.153, 0.198), (0.157, 0.204), (0.160, 0.244), (0.156, 0.250), (0.146, 0.250), (0.142, 0.244), (0.140, 0.226), (0.10, 0.232), (0.001, 0.236)], 16, terra, clay)
    rng = np.random.default_rng(seed)
    parts = [pot]
    L, C = [], []
    if plant == "agave":
        for ring, (n, ln, wd, lift) in enumerate([(9, 0.24, 0.022, 0.35), (8, 0.25, 0.021, 0.80), (6, 0.22, 0.017, 1.15), (4, 0.17, 0.012, 1.40)]):
            for i in range(n):
                yaw = 2 * math.pi * (i + ring * 0.5) / n + rng.uniform(-0.12, 0.12)
                P = leaf_strip(V3(0, 0.236 + ring * 0.006, 0), yaw, ln * rng.uniform(0.9, 1.1), wd, lift + rng.uniform(-0.08, 0.08), -0.35 if ring < 2 else 0.1, fold=0.55)
                t = np.linspace(0, 1, P.shape[0])[:, None, None]
                c = srgb(0x7E9C86) * (0.75 + 0.35 * t) * rng.uniform(0.9, 1.1)
                c = np.broadcast_to(c, P.shape).copy()
                c[:, [0, 2]] = c[:, [0, 2]] * 0.4 + srgb(0xC9C98A) * 0.6
                c[-1] = srgb(0x4A2A1C)
                L.append(P), C.append(c)
        for i, (P, c) in enumerate(zip(L, C)):
            parts.append(grid_object("lf", P, c, leaf_m, wrap=False))
    else:  # geranium: round leaves on stems with red flower heads
        prims_f, stems = [], []
        for i in range(34):
            yaw, r, y = rng.uniform(0, 6.283), 0.155 * math.sqrt(rng.uniform(0.02, 1)), rng.uniform(0.30, 0.43)
            cen = V3(math.sin(yaw) * r, y - r * 0.45, math.cos(yaw) * r)
            size = rng.uniform(0.040, 0.056)
            rows, cols = 3, 6
            P, c = np.zeros((rows, cols, 3)), np.zeros((rows, cols, 3))
            T = rot(math.degrees(r * 5), 0, 0)
            Yw = rot(0, math.degrees(yaw), 0)
            for a in range(rows):
                for b in range(cols):
                    th = 2 * math.pi * b / cols
                    rad = size * a / (rows - 1) * (1 + (0.10 * math.cos(th * 3) if a == rows - 1 else 0)) + 1e-4
                    P[a, b] = cen + Yw @ (T @ V3(math.sin(th) * rad, 0.012 * (a / (rows - 1)) ** 2 + (0.004 * math.cos(th * 6) if a else 0), math.cos(th) * rad))
                    c[a, b] = srgb(0x3F7A35) * (1.35 if a in (0, rows - 1) else 0.95)
            parts.append(grid_object("gl", P[::-1], c * rng.uniform(0.75, 1.15), leaf_m))
            if i % 6 == 0:  # the others are hidden by the leaves
                stems.append(cone(V3(cen[0] * 0.2, 0.22, cen[2] * 0.2), cen - V3(0, 0.002, 0), 0.0032, 0.0022, k=0.003))
        for i in range(6):
            yaw, r = i * 1.05 + 0.3, 0.030 + 0.075 * (i % 3) / 2
            cen = V3(math.sin(yaw) * r, 0.475 + 0.02 * (i % 2) - r * 0.35, math.cos(yaw) * r)
            stems.append(cone(V3(0, 0.24, 0), cen, 0.0035, 0.0025, k=0.003))
            for k in range(15):
                d = rng.normal(size=3)
                d[1] = abs(d[1]) * 0.8
                d = d / np.linalg.norm(d)
                prims_f.append(ell(cen + d * 0.021, V3(0.0100, 0.0085, 0.0100), k=0.0025))
        parts.append(sdf_object("fl", prims_f, 0.0034, 330, lambda p, n: np.tile(srgb(0xD52A2C), (len(p), 1)) * (0.7 + 0.6 * noise3(p, 120, 4))[:, None], leaf_m, ao=(0.012, 0.9)))
        parts.append(sdf_object("st", stems, 0.003, 230, 0x4C7A3A, leaf_m, ao=(0.02, 0.3)))
    return join(parts, name)


def build_bucket(name, paint, seed):
    metal, gloss = material("Props_Metal", 0.38, 0.9), material("Props_Gloss", 0.22)
    pc = srgb(paint)

    def tin(p, row):
        c = galv(p, seed=seed) * 1.1
        a = np.arctan2(p[:, 0], p[:, 2])
        q = np.stack([np.sin(a), np.zeros(len(p)), np.cos(a)], 1)
        run = 0.060 + 0.105 * fbm(q, 4.5, 2, seed + 3) ** 1.5 * 2
        # Paint run down from the rim
        return mixc(c, pc, ss(-0.003, 0.003, p[:, 1] - (0.232 - run)))

    def label(p, row):
        c = np.tile(srgb(0xE8DEC4), (len(p), 1))
        a = np.arctan2(p[:, 0], p[:, 2])
        c = mixc(c, pc, ss(0.004, 0.0, np.abs(p[:, 1] - 0.080) - 0.018))
        c = mixc(c, srgb(0x2A2320), ss(0.002, 0.0, np.abs(p[:, 1] - 0.120) - 0.007) * (np.abs(np.sin(a * 9)) > 0.35))
        return c * (0.8 + 0.3 * fbm(p, 22, 2, seed))[:, None]

    body = lathe("b", [(0.001, 0.005), (0.093, 0.005), (0.097, 0.0), (0.100, 0.003), (0.100, 0.010), (0.096, 0.014)] + [(0.0965, y) for y in np.linspace(0.02, 0.212, 18)] + [(0.0995, 0.216), (0.1015, 0.222), (0.1015, 0.228), (0.098, 0.232), (0.092, 0.231), (0.090, 0.223), (0.080, 0.2215), (0.001, 0.2215)], 56, tin, metal)
    th = np.linspace(-1.35, 1.35, 48)
    ys = np.array([0.045, 0.055, 0.0615, 0.0625, 0.08, 0.0975, 0.0985, 0.1125, 0.1135, 0.1265, 0.1275, 0.140])
    P = np.stack([np.sin(th)[None] * 0.0974 * np.ones((len(ys), 1)), ys[:, None] * np.ones((1, 48)), np.cos(th)[None] * 0.0974 * np.ones((len(ys), 1))], -1)
    lab = grid_object("lb", P[::-1], label(P.reshape(-1, 3), None).reshape(P.shape)[::-1], material("Props_Painted", 0.62), wrap=False)
    hd = [cone(V3(0.106 * math.cos(a), 0.196 - 0.090 * math.sin(a) * 0.96, 0.014 + 0.096 * math.sin(a) * 0.96), V3(0.106 * math.cos(b), 0.196 - 0.090 * math.sin(b) * 0.96, 0.014 + 0.096 * math.sin(b) * 0.96), 0.0024, k=0.002) for a, b in zip(np.linspace(0, math.pi, 15)[:-1], np.linspace(0, math.pi, 15)[1:])]
    hd += [ell(V3(s * 0.101, 0.196, 0), V3(0.007, 0.011, 0.011), k=0.003) for s in (1, -1)]
    h = sdf_object("h", hd, 0.0026, 1100, 0x8E8F8E, metal, ao=(0.02, 0.2))
    wet = lathe("w", [(0.0895, 0.2225), (0.06, 0.2235), (0.001, 0.2238)], 40, lambda p, r: np.tile(pc, (len(p), 1)), gloss)
    return join([body, lab, h, wet], name)


def build_props():
    reset()
    obs = [
        build_gnome("Gnome_A", 0xB3261E, 0x2B5C8A, 0x6B4A2C, "shovel", 1),
        build_gnome("Gnome_B", 0x2F6B3A, 0xC98A22, 0x3C4A66, "lantern", 21),
        build_gnome("Gnome_C", 0xC0392B, 0x4E7A3E, 0x5A3E28, "rod", 41),
        build_flamingo(),
        build_bin(),
        build_can(),
        build_pot("Pot_Agave", "agave", 3),
        build_pot("Pot_Geranium", "geranium", 5),
        build_bucket("Bucket_A", 0x1F7FA6, 1),
        build_bucket("Bucket_B", 0xD9582B, 5),
        build_bucket("Bucket_C", 0xE7D9B4, 9),
    ]
    for o in obs:
        if not o.name.startswith("Pot"):  # plants are built light: collapsing would eat their leaves
            lighten(o, 1500 if o.name.startswith("Gnome") else 1100)
        print(o.name, len(o.data.vertices), "verts", sum(len(p.vertices) - 2 for p in o.data.polygons), "tris", [m.name for m in o.data.materials])
    export(os.path.join(MODELS, "dogtown_props.glb"))


if __name__ == "__main__":
    want = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else ["dog", "props"]
    if "dog" in want:
        build_dog()
    if "props" in want:
        build_props()
