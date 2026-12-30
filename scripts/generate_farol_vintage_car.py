#!/usr/bin/env python3
"""
scripts/generate_farol_vintage_car.py

Generates the small vintage European coastal wagon (`public/models/farol_vintage_car.glb`)
that is driven around the Farol Gigante Fort Plaza (src/world/FarolPlazaLife.ts).

Conventions (all numbers below are Three.js metres: x = car's left, y = up, z = forward):
  - Faces +Z, ground at y = 0, origin midway between the axles.
  - `Wheel_FL/FR/RL/RR` are separate nodes centred on their axles, they spin about X.
    The car's LEFT is +X (it faces +Z with Y up).
  - `Steering_Wheel` spins about its own local Z, `Driver_Head` turns about Y.
  - Materials the game animates by name: `Car_BrakeLens_Mat`, `Car_IndicatorL_Mat`, `Car_IndicatorR_Mat`.

Construction: the lower body and the greenhouse are lofted closed solids. Wheel wells, cabin and
window openings are cut out with exact booleans, so arches, pillars and roof are one flush surface
and the glass sits inside the frame.

Run: Blender --background --python scripts/generate_farol_vintage_car.py
"""

import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "farol_vintage_car.glb")

# Keep in step with CAR_* in src/world/FarolPlazaLife.ts
WHEEL_RADIUS = 0.31
WHEELBASE_HALF = 1.24
TRACK_HALF = 0.69

TYRE_HALF_WIDTH = 0.078
ARCH_RADIUS = 0.365
ARCH_Y = 0.325
WELL_INNER_X = 0.42

HALF_W = 0.80          # widest point of the flanks
Z_FRONT = 1.93         # body ends (bumpers stick out a little further)
Z_REAR = -1.86
END_R = 0.15           # corner rounding of nose and tail
BOW = 0.055            # front / rear faces bow out towards the middle
BELT = 0.93

# ------------------------------------------------------------------ materials
MAT_NAMES = []
MATS = []


def mat(name, color, rough=0.5, metal=0.0, coat=0.0, emission=None, strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.06
    if emission:
        b.inputs["Emission Color"].default_value = (*emission, 1.0)
        b.inputs["Emission Strength"].default_value = strength
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
        else:
            m.blend_method = "BLEND"
    MATS.append(m)
    MAT_NAMES.append(name)
    return len(MATS) - 1


def setup_materials():
    global TEAL, CREAM, CHROME, RUBBER, DARK, INTERIOR, SEAT, HEADLIGHT, BRAKE, IND_L, IND_R, PLATE
    global BOARD, STRIPE, GLASS, SKIN, SHIRT, HAIR
    TEAL = mat("Car_CoastalTeal_Mat", (0.06, 0.30, 0.35), 0.30, 0.0, coat=0.8)
    CREAM = mat("Car_VintageCream_Mat", (0.80, 0.74, 0.62), 0.34)
    CHROME = mat("Car_Chrome_Mat", (0.80, 0.82, 0.84), 0.18, 0.95)
    RUBBER = mat("Car_RubberTire_Mat", (0.022, 0.022, 0.024), 0.88)
    DARK = mat("Car_DarkTrim_Mat", (0.012, 0.013, 0.015), 0.75)
    INTERIOR = mat("Car_Interior_Mat", (0.07, 0.055, 0.045), 0.85)
    SEAT = mat("Car_Seat_Mat", (0.36, 0.15, 0.07), 0.62)
    HEADLIGHT = mat("Car_Headlight_Mat", (0.95, 0.93, 0.84), 0.10, 0.0, 0.0, (1.0, 0.90, 0.68), 0.9)
    BRAKE = mat("Car_BrakeLens_Mat", (0.50, 0.02, 0.02), 0.20, 0.0, 0.0, (1.0, 0.05, 0.03), 0.45)
    IND_L = mat("Car_IndicatorL_Mat", (0.80, 0.30, 0.02), 0.22, 0.0, 0.0, (1.0, 0.36, 0.03), 0.02)
    IND_R = mat("Car_IndicatorR_Mat", (0.80, 0.30, 0.02), 0.22, 0.0, 0.0, (1.0, 0.36, 0.03), 0.02)
    PLATE = mat("Car_PlateWhite_Mat", (0.84, 0.85, 0.86), 0.5)
    BOARD = mat("Car_BoardYellow_Mat", (0.88, 0.62, 0.12), 0.30)
    STRIPE = mat("Car_BoardCoral_Mat", (0.78, 0.18, 0.10), 0.32)
    GLASS = mat("Car_Glass_Mat", (0.02, 0.035, 0.04), 0.05, 0.0, alpha=0.30)
    SKIN = mat("Car_DriverSkin_Mat", (0.62, 0.36, 0.23), 0.6)
    SHIRT = mat("Car_DriverShirt_Mat", (0.80, 0.68, 0.46), 0.8)
    HAIR = mat("Car_DriverHair_Mat", (0.055, 0.032, 0.02), 0.8)


# ------------------------------------------------------------------ mesh helpers
def V(p):
    """Three.js (x, y, z) Y-up -> Blender (x, -z, y) Z-up."""
    return Vector((p[0], -p[2], p[1]))


def lerp(a, b, t):
    return a + (b - a) * t


def table(x, pts):
    """Smoothed piecewise interpolation through (x, value) pairs."""
    if x <= pts[0][0]:
        return pts[0][1]
    for (x0, v0), (x1, v1) in zip(pts, pts[1:]):
        if x <= x1:
            t = (x - x0) / (x1 - x0)
            return lerp(v0, v1, t * t * (3 - 2 * t))
    return pts[-1][1]


def to_object(name, bm, sharp=32.0):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in MATS:
        me.materials.append(m)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.set_sharp_from_angle(angle=math.radians(sharp))
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def loft(bm, rings, mi, closed=True, caps=True):
    vr = [[bm.verts.new(V(p)) for p in r] for r in rings]
    n = len(vr[0])
    for a, b in zip(vr, vr[1:]):
        for j in range(n if closed else n - 1):
            k = (j + 1) % n
            bm.faces.new((a[j], b[j], b[k], a[k])).material_index = mi
    if caps:
        bm.faces.new(vr[0]).material_index = mi
        bm.faces.new(vr[-1]).material_index = mi


def rounded_poly(pts, r, seg=4):
    """Fillet every corner of a 2D polygon."""
    out = []
    n = len(pts)
    for i in range(n):
        p, a, b = Vector(pts[i]), Vector(pts[i - 1]), Vector(pts[(i + 1) % n])
        da, db = (a - p), (b - p)
        rr = min(r, da.length * 0.45, db.length * 0.45)
        p0, p1 = p + da.normalized() * rr, p + db.normalized() * rr
        for k in range(seg + 1):
            t = k / seg
            out.append(tuple(p0.lerp(p, t).lerp(p.lerp(p1, t), t)))
    return out


def rbox(bm, c, size, mi, r=0.02, axis="z", rot=None, taper=1.0):
    """Box with rounded edges along `axis`; `rot` is an optional 3x3 matrix in three.js axes."""
    ax = "xyz".index(axis)
    u, v = [i for i in range(3) if i != ax]
    hu, hv, hl = size[u] / 2, size[v] / 2, size[ax] / 2
    prof = rounded_poly([(-hu, -hv), (hu, -hv), (hu, hv), (-hu, hv)], r, 3)
    rings = []
    e = min(r * 0.6, hl * 0.5)
    for l, s in ((-hl, e), (-hl + e, 0), (hl - e, 0), (hl, e)):
        ring = []
        for a, b in prof:
            p = [0, 0, 0]
            k = taper if l > 0 else 1.0
            p[u] = a * k * (1 - s / max(hu, 1e-6) if hu > s else 0.5)
            p[v] = b * k * (1 - s / max(hv, 1e-6) if hv > s else 0.5)
            p[ax] = l
            q = Vector(p)
            if rot:
                q = rot @ q
            ring.append((q.x + c[0], q.y + c[1], q.z + c[2]))
        rings.append(ring)
    loft(bm, rings, mi)


def frame_from(d):
    d = d.normalized()
    up = Vector((0, 1, 0)) if abs(d.y) < 0.95 else Vector((0, 0, 1))
    s = d.cross(up).normalized()
    return s, s.cross(d).normalized()


def tube(bm, path, radii, mi, seg=10, squash=1.0):
    """Round tube through 3D points, `radii` a number or one per point."""
    path = [Vector(p) for p in path]
    if not isinstance(radii, (list, tuple)):
        radii = [radii] * len(path)
    rings = []
    for i, p in enumerate(path):
        d = path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]
        s, t = frame_from(d)
        rings.append([tuple(p + s * math.cos(a) * radii[i] + t * math.sin(a) * radii[i] * squash)
                      for a in (k / seg * math.tau for k in range(seg))])
    loft(bm, rings, mi)


def capsule(bm, a, b, ra, rb, mi, seg=10):
    a, b = Vector(a), Vector(b)
    d = (b - a).normalized()
    path, rad = [], []
    for k in range(4):
        ang = math.radians(12 + 78 * k / 3)
        path.append(a - d * ra * math.cos(ang)); rad.append(ra * math.sin(ang))
    for k in range(4):
        ang = math.radians(90 - 78 * k / 3)
        path.append(b + d * rb * math.cos(ang)); rad.append(rb * math.sin(ang))
    s, t = frame_from(d)
    loft(bm, [[tuple(p + s * math.cos(w) * r + t * math.sin(w) * r) for w in (k / seg * math.tau for k in range(seg))]
              for p, r in zip(path, rad)], mi)


def ellipsoid(bm, c, r, mi, seg=14, rows=8):
    rings = []
    for i in range(rows + 1):
        a = lerp(-1.45, 1.45, i / rows)
        rings.append([(c[0] + r[0] * math.cos(a) * math.cos(w), c[1] + r[1] * math.sin(a), c[2] + r[2] * math.cos(a) * math.sin(w))
                      for w in (k / seg * math.tau for k in range(seg))])
    loft(bm, rings, mi)


def disc(bm, c, prof, mi, axis="z", seg=24, caps=True):
    """Surface of revolution: prof = [(offset along axis, radius)...]."""
    rings = []
    for off, rr in prof:
        ring = []
        for k in range(seg):
            w = k / seg * math.tau
            a, b = math.cos(w) * rr, math.sin(w) * rr
            ring.append((c[0] + a, c[1] + b, c[2] + off) if axis == "z" else (c[0] + off, c[1] + a, c[2] + b))
        rings.append(ring)
    loft(bm, rings, mi, caps=caps)


def boolean_cut(ob, cutter):
    mod = ob.modifiers.new("cut", "BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "EXACT"
    mod.object = cutter
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), depsgraph=dg)
    ob.modifiers.clear()
    ob.data = me
    bpy.data.objects.remove(cutter)


# ------------------------------------------------------------------ lower body
def hood_y(z):
    return table(z, [(-1.86, BELT), (0.70, BELT), (0.95, BELT - 0.015), (1.93, 0.80)])


def flank_w(z):
    """Half width in plan before the corners are rounded."""
    return table(z, [(-1.86, 0.765), (-0.9, HALF_W), (0.9, HALF_W), (1.93, 0.765)])


def end_inset(z):
    """0 along the car, growing to END_R at nose and tail (quarter circle)."""
    d = max(z - (Z_FRONT - END_R), (Z_REAR + END_R) - z, 0.0) / END_R
    return END_R * (1 - math.sqrt(max(0.0, 1 - min(d, 1.0) ** 2)))


def side_x(z, y):
    """x of the flank at height y: fullest at the crease, tumblehome above, tucked in below."""
    w = flank_w(z) - end_inset(z)
    if y >= 0.66:
        return w - 0.045 * ((y - 0.66) / (BELT - 0.66)) ** 2
    return w - 0.055 * ((0.66 - y) / 0.38) ** 2


def body_ring(z, bow_dir):
    ins = end_inset(z)
    yt = hood_y(z) - ins * 0.55
    yb = 0.27 + ins * 0.6 + 0.05 * max(0.0, (abs(z) - 1.5) / 0.4)
    r, rb = 0.075, 0.06
    xs = side_x(z, yt - r) - r
    half = []
    for k in range(6):                                   # hood / deck, slightly crowned
        x = xs * k / 6
        half.append((x, yt + 0.028 * (1 - (k / 6) ** 2)))
    for k in range(6):                                   # shoulder
        a = math.radians(90 - 90 * k / 5)
        half.append((xs + r * math.cos(a), yt - r + r * math.sin(a)))
    for k in range(1, 7):                                # flank
        y = lerp(yt - r, yb + rb, k / 7)
        half.append((side_x(z, y), y))
    xb = side_x(z, yb + rb) - rb
    for k in range(4):                                   # sill
        a = math.radians(-90 * k / 3)
        half.append((xb + rb * math.cos(a), yb + rb + rb * math.sin(a)))
    half.append((xb * 0.5, yb))
    half.append((0.0, yb))
    w = max(half, key=lambda p: p[0])[0]
    fade = max(0.0, (abs(z) - 1.35) / 0.5) ** 2 * bow_dir
    ring = [(x, y, z + BOW * min(fade, 1.0) * (1 - (x / w) ** 2)) for x, y in half]
    return ring + [(-x, y, zz) for x, y, zz in reversed(ring[1:-1])]


def face_z(x, front=True):
    """z of the bowed nose / tail face."""
    w = flank_w(1.93) - END_R
    s = 1 if front else -1
    base = (Z_FRONT if front else Z_REAR)
    return base + s * BOW * (1 - min(1.0, abs(x) / w) ** 2)


def build_body():
    zs = [Z_REAR + END_R * (1 - math.cos(math.radians(a))) for a in (0, 18, 36, 54, 72, 90)]
    zs += [lerp(Z_REAR + END_R, Z_FRONT - END_R, k / 16) for k in range(1, 16)]
    zs += [Z_FRONT - END_R * (1 - math.cos(math.radians(a))) for a in (90, 72, 54, 36, 18, 0)]
    bm = bmesh.new()
    loft(bm, [body_ring(z, 1 if z > 0 else -1) for z in zs], TEAL)
    body = to_object("Body", bm)

    for sx in (1, -1):
        for sz in (1, -1):
            bm = bmesh.new()
            disc(bm, (0, ARCH_Y, sz * WHEELBASE_HALF),
                 [(sx * WELL_INNER_X, ARCH_RADIUS), (sx * 1.2, ARCH_RADIUS)], DARK, "x", 36)
            boolean_cut(body, to_object("cut", bm))
    # Cabin: deep footwell and a cargo floor that clears the rear wheel wells
    for z0, z1, y0, hw in ((-0.84, 0.72, 0.36, 0.70), (-1.72, -0.80, 0.72, 0.68)):
        bm = bmesh.new()
        prof = rounded_poly([(-hw, z0), (hw, z0), (hw, z1), (-hw, z1)], 0.05, 3)
        loft(bm, [[(x, y, z) for x, z in prof] for y in (y0, 1.3)], INTERIOR)
        boolean_cut(body, to_object("cut", bm))
    return body


# ------------------------------------------------------------------ greenhouse
ROOF_EDGE = 1.36


def cabin_ring(y, inset=0.0):
    t = (y - 0.90) / (ROOF_EDGE - 0.90)
    hw = 0.735 - 0.115 * t - 0.012 * t * t
    zf = 0.90 - 0.60 * t
    zr = -1.775 + 0.20 * t
    if y > ROOF_EDGE:                                     # rolled roof edge
        a = min(1.0, (y - ROOF_EDGE) / 0.07)
        k = 0.075 * (1 - math.sqrt(1 - a * a))
        hw, zf, zr = 0.608 - k, 0.30 - k * 1.8, -1.575 + k * 1.4
    hw, zf, zr = hw - inset, zf - inset * 1.25, zr + inset * 1.1
    out = []
    for x, z in rounded_poly([(hw, zr), (hw, lerp(zr, zf, 0.33)), (hw, lerp(zr, zf, 0.66)), (hw, zf),
                              (0.0, zf + 0.0), (-hw, zf), (-hw, lerp(zr, zf, 0.66)), (-hw, lerp(zr, zf, 0.33)), (-hw, zr), (0.0, zr)], 0.13, 5):
        w = 1 - (x / hw) ** 2
        near = 1 if z > (zf + zr) / 2 else -1
        edge = min(1.0, abs(z - (zf + zr) / 2) / ((zf - zr) / 2)) ** 6
        out.append((x + 0.0, y, z + near * 0.07 * w * edge))
    return out


def cabin_solid(name, mi, inset=0.0, y0=0.88):
    rings = [cabin_ring(y, inset) for y in (y0, 1.0, 1.12, 1.24, ROOF_EDGE, 1.385, 1.408, 1.422, 1.4298)]
    top = rings[-1]
    cz = sum(p[2] for p in top) / len(top)
    for s, dy in ((0.85, 0.012), (0.62, 0.026), (0.35, 0.036), (0.1, 0.040)):
        rings.append([(p[0] * s, p[1] + dy, cz + (p[2] - cz) * s) for p in top])
    if inset:
        rings = [[(x, y - (inset if y > ROOF_EDGE else 0.0), z) for x, y, z in r] for r in rings]
    bm = bmesh.new()
    loft(bm, rings, mi)
    return to_object(name, bm)


def build_greenhouse():
    frame = cabin_solid("Greenhouse", CREAM)
    boolean_cut(frame, cabin_solid("cut", CREAM, 0.032, 0.80))
    yb, yt = 0.965, 1.335

    def zf(y): return 0.90 - 0.60 * (y - 0.90) / (ROOF_EDGE - 0.90)
    def zr(y): return -1.775 + 0.20 * (y - 0.90) / (ROOF_EDGE - 0.90)
    side = [
        [(-0.17, yb), (zf(yb) - 0.17, yb), (zf(yt) - 0.12, yt), (-0.17, yt)],
        [(-0.90, yb), (-0.25, yb), (-0.25, yt), (-0.90, yt)],
        [(zr(yb) + 0.17, yb), (-0.98, yb), (-0.98, yt), (zr(yt) + 0.15, yt)],
    ]
    for poly in side:
        bm = bmesh.new()
        p = rounded_poly(poly, 0.05, 4)
        loft(bm, [[(x, y, z) for z, y in p] for x in (-1, 1)], DARK)
        boolean_cut(frame, to_object("cut", bm))
    for z0, z1, w0, w1, lo in ((0.12, 1.4, 0.625, 0.515, 0.955), (-2.2, -1.32, 0.60, 0.50, 0.985)):
        bm = bmesh.new()
        p = rounded_poly([(-w0, lo), (w0, lo), (w1, yt), (-w1, yt)], 0.06, 4)
        loft(bm, [[(x, y, z) for x, y in p] for z in (z0, z1)], DARK)
        boolean_cut(frame, to_object("cut", bm))

    # Single-sided glass skin in the middle of the frame thickness (walls only, no floor / roof)
    bm = bmesh.new()
    loft(bm, [cabin_ring(y, 0.016) for y in (0.92, 1.05, 1.2, 1.355)], GLASS, caps=False)
    glass = to_object("Car_Glass", bm)
    return frame, glass


# ------------------------------------------------------------------ trim
def flank_line(bm, pts, width, lift, mi):
    """Flat ribbon that hugs the flank through (z, y) points, on both sides."""
    dense = []
    for (z0, y0), (z1, y1) in zip(pts, pts[1:]):
        n = max(1, int(math.hypot(z1 - z0, y1 - y0) / 0.12))
        dense += [(lerp(z0, z1, k / n), lerp(y0, y1, k / n)) for k in range(n)]
    dense.append(pts[-1])
    for sx in (1, -1):
        rings = []
        for i, (z, y) in enumerate(dense):
            a, b = dense[max(i - 1, 0)], dense[min(i + 1, len(dense) - 1)]
            d = Vector((b[0] - a[0], b[1] - a[1])).normalized()
            nz, ny = -d.y * width / 2, d.x * width / 2
            p, q = (z + nz, y + ny), (z - nz, y - ny)
            rings.append([(sx * (side_x(*p) - 0.01), p[1], p[0]), (sx * (side_x(*p) + lift), p[1], p[0]),
                          (sx * (side_x(*q) + lift), q[1], q[0]), (sx * (side_x(*q) - 0.01), q[1], q[0])])
        loft(bm, rings, mi)


def face_panel(bm, x0, x1, y0, y1, lift, mi, front=True, depth=0.03, r=0.02):
    """Rounded plate that follows the bowed nose / tail."""
    s = 1 if front else -1
    prof = rounded_poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], r, 2)
    # split long horizontal edges so the plate can bend
    out = []
    for i, p in enumerate(prof):
        q = prof[(i + 1) % len(prof)]
        n = max(1, int(abs(q[0] - p[0]) / 0.09))
        out += [(lerp(p[0], q[0], k / n), lerp(p[1], q[1], k / n)) for k in range(n)]
    n = len(out)
    front_ring = [bm.verts.new(V((x, y, face_z(x, front) + s * lift))) for x, y in out]
    back_ring = [bm.verts.new(V((x, y, face_z(x, front) - s * depth))) for x, y in out]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((front_ring[i], front_ring[j], back_ring[j], back_ring[i])).material_index = mi
    # face as vertical strips
    f = bm.faces.new(front_ring)
    f.material_index = mi
    bmesh.ops.triangulate(bm, faces=[f])


def bumper(bm, front):
    s = 1 if front else -1
    end = Z_FRONT if front else Z_REAR
    w = flank_w(end)
    path = [(w + 0.012, end - s * 0.34), (w + 0.018, end - s * 0.22)]
    for k in range(6):
        a = math.radians(90 * k / 5)
        path.append((w - 0.11 + 0.13 * math.cos(a), end - s * 0.10 + s * 0.135 * math.sin(a)))
    for k in range(1, 5):
        x = (w - 0.11) * (1 - k / 5)
        path.append((x, end + s * (0.035 + BOW * (1 - (x / (w - 0.11)) ** 2))))
    path = path + [(0.0, end + s * (0.035 + BOW))] + [(-x, z) for x, z in reversed(path)]
    prof = rounded_poly([(-0.022, -0.05), (0.022, -0.05), (0.022, 0.05), (-0.022, 0.05)], 0.02, 2)
    rings = []
    for i, (x, z) in enumerate(path):
        a, b = path[max(i - 1, 0)], path[min(i + 1, len(path) - 1)]
        d = Vector((b[0] - a[0], b[1] - a[1])).normalized()
        n = Vector((d.y, -d.x)) * (-s)
        rings.append([(x + n.x * u, 0.40 + v, z + n.y * u) for u, v in prof])
    loft(bm, rings, CHROME)
    for sx in (1, -1):
        x = sx * 0.36
        rbox(bm, (x, 0.40, end + s * (0.055 + BOW * 0.72)), (0.05, 0.15, 0.05), CHROME, 0.02, "y")
        rbox(bm, (sx * 0.45, 0.40, end - s * 0.06), (0.05, 0.05, 0.20), DARK, 0.01)


def build_trim():
    bm = bmesh.new()
    # Arch lips: a slim rolled edge right on the opening, body colour
    for sx in (1, -1):
        for sz in (1, -1):
            rings = []
            a0 = math.asin((0.315 - ARCH_Y) / ARCH_RADIUS)
            for k in range(21):
                a = lerp(a0, math.pi - a0, k / 20)
                ring = []
                for dr, lift in ((-0.004, -0.02), (-0.004, 0.007), (0.010, 0.011), (0.026, 0.006), (0.032, -0.012)):
                    rr = ARCH_RADIUS + dr
                    y = ARCH_Y + math.sin(a) * rr
                    z = sz * WHEELBASE_HALF + math.cos(a) * rr
                    ring.append((sx * (side_x(z, y) + lift), y, z))
                rings.append(ring)
            loft(bm, rings, TEAL)

    bumper(bm, True)
    bumper(bm, False)

    # Nose: grille between the lamps, chrome surround, bars, badge, plate
    face_panel(bm, -0.41, 0.41, 0.555, 0.735, 0.006, CHROME, r=0.05)
    face_panel(bm, -0.392, 0.392, 0.572, 0.718, 0.009, DARK, r=0.04)
    for y in (0.600, 0.629, 0.658, 0.687):
        face_panel(bm, -0.385, 0.385, y - 0.005, y + 0.005, 0.016, CHROME, r=0.004)
    disc(bm, (0, 0.645, Z_FRONT + BOW), [(0.0, 0.05), (0.022, 0.05), (0.030, 0.036)], CHROME, seg=20)
    face_panel(bm, -0.23, 0.23, 0.352, 0.448, 0.066, PLATE, r=0.012)
    for sx, ind in ((1, IND_L), (-1, IND_R)):
        c = (sx * 0.525, 0.645, face_z(0.525))
        disc(bm, c, [(-0.05, 0.116), (0.018, 0.116), (0.030, 0.108), (0.030, 0.096)], CHROME, seg=22)
        disc(bm, c, [(0.0, 0.097), (0.026, 0.097), (0.042, 0.075), (0.050, 0.040), (0.052, 0.006)], HEADLIGHT, seg=22)
        # indicators wrap the lower corner
        face_panel(bm, sx * 0.525 - 0.075, sx * 0.525 + 0.075, 0.468, 0.505, 0.018, ind, r=0.016)
        # Tail: slim upright clusters, amber over red
        x0, x1 = sorted((sx * 0.51, sx * 0.605))
        face_panel(bm, x0 - 0.010, x1 + 0.010, 0.500, 0.795, 0.010, CHROME, False, r=0.03)
        face_panel(bm, x0, x1, 0.510, 0.690, 0.022, BRAKE, False, r=0.022)
        face_panel(bm, x0, x1, 0.698, 0.785, 0.022, ind, False, r=0.022)
    # Tailgate: shut lines, handle, plate
    for x in (-0.47, 0.47):
        face_panel(bm, x - 0.004, x + 0.004, 0.475, 0.82, 0.002, DARK, False, r=0.002)
    face_panel(bm, -0.47, 0.47, 0.472, 0.480, 0.002, DARK, False, r=0.002)
    face_panel(bm, -0.24, 0.24, 0.55, 0.65, 0.012, PLATE, False, r=0.012)
    face_panel(bm, -0.10, 0.10, 0.70, 0.725, 0.022, CHROME, False, r=0.01)
    tube(bm, [(-0.42, 0.25, -1.55), (-0.42, 0.25, -1.94)], 0.022, CHROME, 10)

    # Flanks: door shut lines, chrome spear, handles, sill
    zc0, zc1, zc2 = 0.70, -0.21, -0.86
    flank_line(bm, [(zc0, 0.88), (zc0 + 0.02, 0.62), (zc0 - 0.03, 0.335)], 0.009, 0.004, DARK)
    flank_line(bm, [(zc1, 0.88), (zc1, 0.335)], 0.009, 0.004, DARK)
    flank_line(bm, [(zc2, 0.88), (zc2, 0.752)], 0.009, 0.004, DARK)
    flank_line(bm, [(zc0 - 0.03, 0.335), (-0.86, 0.335)], 0.009, 0.004, DARK)
    flank_line(bm, [(-1.66, 0.745), (1.70, 0.745)], 0.018, 0.008, CHROME)
    for sx in (1, -1):
        for z in (-0.06, -0.72):
            x = sx * (side_x(z, 0.815) + 0.018)
            rbox(bm, (x, 0.815, z), (0.018, 0.022, 0.13), CHROME, 0.008)
            for dz in (-0.05, 0.05):
                rbox(bm, (sx * (side_x(z, 0.815) + 0.004), 0.815, z + dz), (0.03, 0.018, 0.018), CHROME, 0.005)
        # Door mirror on a short stalk from the A-pillar foot
        tube(bm, [(sx * 0.735, 0.925, 0.56), (sx * 0.80, 0.975, 0.57), (sx * 0.835, 1.00, 0.57)], 0.009, CHROME, 8)
        disc(bm, (sx * 0.865, 1.02, 0.565), [(-0.022, 0.056), (-0.006, 0.060), (0.020, 0.048), (0.032, 0.020)], CHROME, seg=20)
        disc(bm, (sx * 0.865, 1.02, 0.565), [(-0.026, 0.050), (-0.020, 0.050)], DARK, seg=20)
    # Hood shut line + centre crease, wipers lying on the scuttle
    def hood_pt(x, z, up):
        xs = side_x(z, hood_y(z) - 0.075) - 0.075
        return (x, hood_y(z) - end_inset(z) * 0.55 + 0.028 * (1 - (x / xs) ** 2) + up, z)
    for sx in (1, -1):
        tube(bm, [hood_pt(sx * 0.60, lerp(0.98, 1.76, k / 8), -0.001) for k in range(9)], 0.004, DARK, 6)
        # wiper blade follows the windscreen
        def screen(x, y):
            t = (y - 0.90) / (ROOF_EDGE - 0.90)
            return (x, y + 0.006, 0.90 - 0.60 * t + 0.07 * (1 - (x / 0.7) ** 2) + 0.004)
        tube(bm, [screen(sx * 0.06 + 0.20, 0.965), screen(sx * 0.06 - 0.02, 0.99), screen(sx * 0.06 - 0.22, 1.02)] if sx > 0
             else [screen(-0.12, 0.965), screen(-0.33, 0.985), screen(-0.52, 1.01)], 0.007, DARK, 6)
    tube(bm, [hood_pt(0, lerp(1.0, 1.80, k / 8), 0.002) for k in range(9)], 0.007, CHROME, 6)
    return to_object("Trim", bm, 40)


def build_roof_load():
    bm = bmesh.new()
    y_bar = 1.515
    for z in (-1.05, -0.12):
        tube(bm, [(-0.60, y_bar, z), (0.60, y_bar, z)], 0.014, CHROME, 8)
        for sx in (1, -1):
            tube(bm, [(sx * 0.565, 1.385, z), (sx * 0.555, y_bar, z)], 0.016, DARK, 8)
            rbox(bm, (sx * 0.570, 1.408, z), (0.05, 0.03, 0.07), DARK, 0.01)
    # Longboard, nose forward with a gentle rocker
    n, zc, length = 22, -0.52, 2.55
    y0 = y_bar + 0.014 + 0.034
    rings, line = [], []
    for i in range(n + 1):
        t = i / n
        w = max(0.012, 0.265 * math.sin(math.pi * (0.03 + 0.94 * t) ** 0.88) ** 0.62)
        h = max(0.006, 0.034 * math.sin(math.pi * (0.03 + 0.94 * t)) ** 0.5)
        y = y0 + 0.10 * max(0.0, (t - 0.60) / 0.40) ** 2 + 0.03 * max(0.0, (0.25 - t) / 0.25) ** 2
        z = zc + (t - 0.5) * length
        rings.append([(math.cos(a) * w, y + math.sin(a) * h, z) for a in (k / 14 * math.tau for k in range(14))])
        line.append((y + h, z))
    loft(bm, rings, BOARD)
    loft(bm, [[(-0.032, y - 0.01, z), (0.032, y - 0.01, z), (0.032, y + 0.003, z), (-0.032, y + 0.003, z)] for y, z in line[1:-1]], STRIPE)
    for z in (-1.05, -0.12):
        i = min(range(len(line)), key=lambda k: abs(line[k][1] - z))
        w = max(p[0] for p in rings[i])
        tube(bm, [(-w - 0.02, y_bar, z), (-w - 0.008, y0 + 0.012, z), (-w * 0.6, line[i][0] + 0.003, z), (w * 0.6, line[i][0] + 0.003, z),
                  (w + 0.008, y0 + 0.012, z), (w + 0.02, y_bar, z)], 0.009, DARK, 6)
    return to_object("RoofLoad", bm, 40)


# ------------------------------------------------------------------ interior and driver
DRIVER_X = 0.33
WHEEL_C = Vector((DRIVER_X, 0.945, 0.36))
WHEEL_TILT = math.radians(28)     # rim leans away from the driver at the top
WHEEL_R = 0.175


def build_interior():
    bm = bmesh.new()
    # Dashboard
    prof = rounded_poly([(0.50, 0.70), (0.74, 0.70), (0.74, 0.95), (0.56, 0.955)], 0.04, 3)
    loft(bm, [[(x, y, z) for z, y in prof] for x in (-0.68, 0.68)], INTERIOR)
    tube(bm, [tuple(WHEEL_C), (DRIVER_X, 0.86, 0.56)], 0.022, DARK, 8)
    recline = Matrix.Rotation(math.radians(-14), 3, "X")
    for x in (DRIVER_X, -DRIVER_X):
        rbox(bm, (x, 0.51, -0.08), (0.50, 0.16, 0.50), SEAT, 0.06, "x")
        rbox(bm, (x, 0.80, -0.37), (0.48, 0.52, 0.12), SEAT, 0.055, "y", recline)
    rbox(bm, (0, 0.62, -0.62), (1.24, 0.14, 0.38), SEAT, 0.05, "x")
    rbox(bm, (0, 0.86, -0.86), (1.24, 0.42, 0.11), SEAT, 0.05, "x", recline)

    # Driver: hips on the seat, back against the rest, hands at ten to two
    dx = DRIVER_X
    torso = [(0.60, -0.20, 0.155, 0.115), (0.70, -0.215, 0.150, 0.110), (0.84, -0.235, 0.165, 0.112), (0.96, -0.245, 0.188, 0.110),
             (1.045, -0.245, 0.180, 0.095), (1.085, -0.242, 0.115, 0.070), (1.105, -0.24, 0.058, 0.052)]
    loft(bm, [[(dx + math.cos(a) * w, y, z + math.sin(a) * d) for a in (k / 14 * math.tau for k in range(14))] for y, z, w, d in torso], SHIRT)
    tube(bm, [(dx, 1.08, -0.24), (dx, 1.17, -0.225)], [0.055, 0.050], SKIN, 12)
    up = Vector((0, math.cos(WHEEL_TILT), math.sin(WHEEL_TILT)))
    for sx in (1, -1):
        sh = Vector((dx + sx * 0.185, 1.005, -0.24))
        a = math.radians(35)
        hand = WHEEL_C + Vector((sx * math.cos(a) * WHEEL_R, 0, 0)) + up * math.sin(a) * WHEEL_R
        el = (sh + hand) * 0.5 + Vector((sx * 0.055, -0.13, -0.02))
        capsule(bm, sh, el, 0.060, 0.046, SHIRT)
        capsule(bm, el, hand + Vector((0, -0.01, -0.03)), 0.042, 0.030, SKIN)
        ellipsoid(bm, tuple(hand), (0.036, 0.042, 0.042), SKIN, 10, 6)
        capsule(bm, (dx + sx * 0.09, 0.63, -0.14), (dx + sx * 0.12, 0.66, 0.26), 0.080, 0.062, INTERIOR)
    return to_object("Interior", bm, 45)


def build_driver_head():
    bm = bmesh.new()
    ellipsoid(bm, (0, 0.0, 0.0), (0.076, 0.112, 0.094), SKIN, 16, 10)
    ellipsoid(bm, (0, -0.05, 0.022), (0.058, 0.066, 0.070), SKIN, 14, 8)       # jaw
    ellipsoid(bm, (0, -0.012, 0.096), (0.013, 0.024, 0.018), SKIN, 8, 6)      # nose
    for sx in (1, -1):
        ellipsoid(bm, (sx * 0.077, -0.005, -0.004), (0.012, 0.028, 0.018), SKIN, 8, 6)
        rbox(bm, (sx * 0.034, 0.014, 0.090), (0.052, 0.034, 0.016), DARK, 0.012)   # sunglasses
    rbox(bm, (0, 0.020, 0.094), (0.13, 0.008, 0.010), DARK, 0.003)
    ellipsoid(bm, (0, 0.020, -0.026), (0.086, 0.108, 0.088), HAIR, 14, 8)
    # Flat cap
    ellipsoid(bm, (0, 0.082, -0.004), (0.094, 0.046, 0.108), SEAT, 18, 8)
    ellipsoid(bm, (0, 0.066, 0.098), (0.066, 0.010, 0.046), SEAT, 14, 6)
    ob = to_object("Driver_Head", bm, 60)
    ob.location = V((DRIVER_X, 1.235, -0.215))
    return ob


def build_steering_wheel():
    bm = bmesh.new()
    rings = []
    for i in range(24):
        w = i / 24 * math.tau
        rings.append([((WHEEL_R + 0.011 * math.cos(a)) * math.cos(w), (WHEEL_R + 0.011 * math.cos(a)) * math.sin(w), 0.011 * math.sin(a))
                      for a in (k / 7 * math.tau for k in range(7))])
    loft(bm, rings + [rings[0]], DARK, caps=False)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    for a in (0.12, math.pi - 0.12, -math.pi / 2):
        tube(bm, [(0, 0, 0.01), (math.cos(a) * WHEEL_R, math.sin(a) * WHEEL_R, 0)], 0.008, CHROME, 6)
    disc(bm, (0, 0, 0), [(-0.018, 0.03), (0.012, 0.045)], DARK, seg=14)
    ob = to_object("Steering_Wheel", bm)
    ob.location = V(WHEEL_C)
    ob.rotation_euler = (WHEEL_TILT, 0, 0)
    return ob


# ------------------------------------------------------------------ wheels
def wheel_mesh():
    """Outer face towards +X, shared by all four wheels."""
    hw, r = TYRE_HALF_WIDTH, WHEEL_RADIUS
    bm = bmesh.new()
    prof = [(-hw * 0.80, 0.205), (-hw * 0.98, 0.235), (-hw, 0.265), (-hw * 0.90, 0.296), (-hw * 0.66, r),
            (hw * 0.66, r), (hw * 0.90, 0.296), (hw, 0.265), (hw * 0.98, 0.235), (hw * 0.80, 0.205)]
    disc(bm, (0, 0, 0), prof, RUBBER, "x", 28, caps=False)
    disc(bm, (0, 0, 0), [(-hw * 0.78, 0.206), (-hw * 0.70, 0.206)], DARK, "x", 24)          # closed inner side
    # Painted steel wheel: rolled rim, dish, centre; dark vents make the rotation readable
    disc(bm, (0, 0, 0), [(hw * 0.70, 0.210), (hw * 0.96, 0.207), (hw * 0.98, 0.196), (hw * 0.62, 0.184),
                         (hw * 0.46, 0.165), (hw * 0.62, 0.105), (hw * 0.70, 0.08)], CREAM, "x", 28, caps=False)
    for i in range(8):
        a = i / 8 * math.tau
        rot = Matrix.Rotation(a, 3, "X")
        c = rot @ Vector((hw * 0.53, 0.140, 0))
        rbox(bm, tuple(c), (0.016, 0.026, 0.046), DARK, 0.010, "x", rot)
    disc(bm, (0, 0, 0), [(hw * 0.60, 0.098), (hw * 0.86, 0.092), (hw * 1.06, 0.060), (hw * 1.12, 0.010)], CHROME, "x", 24)
    for i in range(3):   # ribs on the cap
        a = i / 3 * math.pi
        rot = Matrix.Rotation(a, 3, "X")
        rbox(bm, (hw * 1.05, 0, 0), (0.010, 0.13, 0.010), DARK, 0.003, "y", rot)
    ob = to_object("Wheel_FL", bm, 38)
    return ob


def build_wheels():
    first = wheel_mesh()
    for name, sx, sz in (("Wheel_FL", 1, 1), ("Wheel_FR", -1, 1), ("Wheel_RL", 1, -1), ("Wheel_RR", -1, -1)):
        ob = first if name == "Wheel_FL" else bpy.data.objects.new(name, first.data)
        if ob is not first:
            bpy.context.collection.objects.link(ob)
        ob.location = V((sx * TRACK_HALF, WHEEL_RADIUS, sz * WHEELBASE_HALF))
        if sx < 0:
            ob.rotation_euler = (0, 0, math.pi)


# ------------------------------------------------------------------ main
def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    setup_materials()
    body = build_body()
    frame, glass = build_greenhouse()
    parts = [body, frame, build_trim(), build_roof_load(), build_interior()]
    for ob in (body, frame):
        ob.data.polygons.foreach_set("use_smooth", [True] * len(ob.data.polygons))
        ob.data.set_sharp_from_angle(angle=math.radians(32))
    build_driver_head()
    build_steering_wheel()
    build_wheels()

    bpy.ops.object.select_all(action="DESELECT")
    for ob in parts:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    body.name = body.data.name = "Car_Body"
    for ob in bpy.data.objects:
        me = ob.data
        used = {p.material_index for p in me.polygons}
        keep = [i for i in range(len(me.materials)) if i in used]
        remap = {old: new for new, old in enumerate(keep)}
        if len(keep) != len(me.materials):
            idx = [remap[p.material_index] for p in me.polygons]
            mats = [me.materials[i] for i in keep]
            me.materials.clear()
            for m in mats:
                me.materials.append(m)
            me.polygons.foreach_set("material_index", idx)
        while me.uv_layers:
            me.uv_layers.remove(me.uv_layers[0])

    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=OUTPUT_GLB, export_format="GLB", export_yup=True, export_texcoords=False)
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects for p in o.data.polygons)
    print(f"CAR {os.path.getsize(OUTPUT_GLB) / 1024:.0f} KB, {tris} tris")


if __name__ == "__main__":
    main()
