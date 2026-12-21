#!/usr/bin/env python3
"""
scripts/generate_farol_vintage_car.py

Generates a sculpted, automotive-quality vintage European coastal surf car
(`public/models/farol_vintage_car.glb`) for the Farol Gigante Fort Plaza roundabout.

Conventions:
  - Oriented facing +Z in Three.js Y-up coordinates (ground at y = 0.0)
  - 4 separate spinning wheel objects named `Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR`
    with origins centered on each axle `(±0.78, 0.34, ±1.24)` for concentric X-axis spin.
  - Real Catmull-Clark Subdivision Surface bodywork, recessed wheel arches, lathe-revolved
    rounded tires + 5-spoke dish rims, clearcoat coastal teal & vintage cream PBR paint,
    glossy reflective automotive glass, chrome bumpers/mirrors/bezels, multi-lens taillights,
    windshield wipers, and a lofted surfboard strapped on a roof rack.
"""

import math
import os
import time

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "farol_vintage_car.glb")

WHEEL_RADIUS = 0.34
WHEELBASE_HALF = 1.24
TRACK_HALF = 0.78


def _to_blender(tx, ty, tz):
    """Map Three.js (tx, ty, tz) Y-up to Blender (bx, by, bz) Z-up."""
    return (float(tx), float(-tz), float(ty))


def make_mat(name, base_color, roughness=0.4, metallic=0.0, coat=0.0, coat_rough=0.06, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs and coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _set_smooth(mesh, smooth=True):
    mesh.polygons.foreach_set("use_smooth", [smooth] * len(mesh.polygons))
    mesh.update()


def _create_obj(name, mesh, mats, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)
    return obj


def _apply_subsurf(obj, levels=2):
    mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    new_mesh = bpy.data.meshes.new_from_object(eval_obj, depsgraph=depsgraph)
    old_mesh = obj.data
    obj.modifiers.remove(mod)
    obj.data = new_mesh
    bpy.data.meshes.remove(old_mesh)
    _set_smooth(obj.data, True)


def _add_box(bm, center_xyz, size_xyz, rot_euler=(0.0, 0.0, 0.0), mat_idx=0, smooth=False):
    sx, sy, sz = size_xyz
    rx, ry, rz = rot_euler
    xform = (
        Matrix.Translation(Vector(_to_blender(*center_xyz)))
        @ Euler((rx, -rz, ry), "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((sx, sz, sy, 1.0))
    )
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=xform)
    vset = set(res["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx
            f.smooth = smooth
    return res["verts"]


def _add_cyl(bm, center_xyz, r1, r2, depth, rot_euler=(0.0, 0.0, 0.0), segs=20, mat_idx=0, smooth=True):
    rx, ry, rz = rot_euler
    xform = (
        Matrix.Translation(Vector(_to_blender(*center_xyz)))
        @ Euler((rx, -rz, ry), "XYZ").to_matrix().to_4x4()
    )
    res = bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=xform)
    vset = set(res["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx
            f.smooth = smooth
    return res["verts"]


def build_sculpted_body_shell(body_mat, trim_mat):
    """
    Build a smooth, curved vintage European coastal surf wagon/hatchback lower body shell
    using multi-station lofted cross-sections + Catmull-Clark Subdivision Surface (level 2)!
    Includes sculpted wheel arch lift cutouts so the 4 spinning wheels sit inside dark cavities.
    """
    bm = bmesh.new()

    # Longitudinal stations (tz from rear -1.94 to front +1.96)
    # Each station defines: (tz, y_bot, y_mid, y_top, hw_bot, hw_mid, hw_top)
    stations = [
        (-1.94, 0.42, 0.66, 0.90, 0.68, 0.78, 0.72),  # rounded rear tail
        (-1.82, 0.34, 0.68, 0.98, 0.78, 0.88, 0.81),  # rear quarter corner
        (-1.56, 0.34, 0.68, 1.01, 0.80, 0.90, 0.83),  # behind rear wheel arch
        (-1.24, 0.62, 0.76, 1.02, 0.80, 0.91, 0.84),  # rear wheel arch peak (raised cutout!)
        (-0.92, 0.32, 0.68, 1.02, 0.80, 0.90, 0.84),  # ahead of rear wheel arch
        (-0.15, 0.30, 0.68, 1.03, 0.81, 0.91, 0.84),  # mid door rocker & character line
        ( 0.68, 0.30, 0.68, 1.03, 0.81, 0.90, 0.84),  # cowl / front door front
        ( 0.94, 0.33, 0.68, 1.01, 0.80, 0.90, 0.83),  # behind front wheel arch
        ( 1.24, 0.62, 0.76, 0.99, 0.79, 0.90, 0.81),  # front wheel arch peak (raised cutout!)
        ( 1.54, 0.34, 0.66, 0.95, 0.78, 0.87, 0.78),  # ahead of front wheel arch (sloping hood)
        ( 1.84, 0.36, 0.62, 0.87, 0.73, 0.82, 0.74),  # rounded nose front
        ( 1.96, 0.44, 0.60, 0.77, 0.62, 0.70, 0.63),  # curved nose tip
    ]

    rings = []
    for tz, yb, ym, yt, hwb, hwm, hwt in stations:
        # 10-vertex closed cross-section ring (symmetric left/right, crowned hood/deck top, tucked belly)
        pts_xy = [
            ( 0.00,      yb - 0.02),  # 0 bottom center
            ( hwb * 0.72, yb),        # 1 bottom-right
            ( hwb,       yb + 0.08),  # 2 lower rocker right
            ( hwm,       ym),         # 3 mid character crease right
            ( hwt,       yt),         # 4 beltline shoulder right
            ( hwt * 0.55, yt + 0.04), # 5 crowned top-right
            (-hwt * 0.55, yt + 0.04), # 6 crowned top-left
            (-hwt,       yt),         # 7 beltline shoulder left
            (-hwm,       ym),         # 8 mid character crease left
            (-hwb,       yb + 0.08),  # 9 lower rocker left
            (-hwb * 0.72, yb),        # 10 bottom-left
        ]
        rings.append([bm.verts.new(_to_blender(px, py, tz)) for px, py in pts_xy])

    n_ring = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(n_ring):
            jn = (j + 1) % n_ring
            f = bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
            f.material_index = 0
            f.smooth = True

    # Cap rear & front ends cleanly
    f_rear = bm.faces.new(list(reversed(rings[0])))
    f_rear.material_index = 0
    f_front = bm.faces.new(rings[-1])
    f_front.material_index = 0

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Car_Body_Shell")
    bm.to_mesh(mesh)
    bm.free()

    obj = _create_obj("Car_Body_Shell", mesh, [body_mat, trim_mat])
    _apply_subsurf(obj, levels=2)
    return obj


def build_sculpted_cabin_and_glass(roof_mat, glass_mat, trim_mat):
    """
    Build a smoothly curved vintage domed roof & greenhouse cabin (Subsurf level 2)
    with recessed glossy dark automotive glass panels & slender curved pillars.
    """
    # 1. Curved Cream Roof Cap & Pillars Shell (Subsurf level 2)
    bm = bmesh.new()
    # Roof dome lofted along Z: (-1.58 rear hatch .. +0.72 windshield top)
    roof_stations = [
        (-1.60, 1.44, 0.62, 0.54),
        (-1.38, 1.54, 0.69, 0.62),
        (-0.72, 1.59, 0.72, 0.66),
        ( 0.05, 1.59, 0.72, 0.66),
        ( 0.56, 1.54, 0.69, 0.61),
        ( 0.74, 1.45, 0.63, 0.52),
    ]
    rings = []
    for tz, y_top, hw_b, hw_t in roof_stations:
        yb = y_top - 0.11
        pts = [
            ( 0.0,        yb),
            ( hw_b,       yb + 0.01),
            ( hw_t,       y_top - 0.02),
            ( hw_t * 0.5, y_top + 0.035),
            (-hw_t * 0.5, y_top + 0.035),
            (-hw_t,       y_top - 0.02),
            (-hw_b,       yb + 0.01),
        ]
        rings.append([bm.verts.new(_to_blender(px, py, tz)) for px, py in pts])

    nr = len(rings[0])
    for i in range(len(rings) - 1):
        for j in range(nr):
            jn = (j + 1) % nr
            f = bm.faces.new((rings[i][j], rings[i + 1][j], rings[i + 1][jn], rings[i][jn]))
            f.material_index = 0
            f.smooth = True
    bm.faces.new(list(reversed(rings[0]))).material_index = 0
    bm.faces.new(rings[-1]).material_index = 0
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    roof_mesh = bpy.data.meshes.new("Car_Cabin_Roof")
    bm.to_mesh(roof_mesh)
    bm.free()
    roof_obj = _create_obj("Car_Cabin_Roof", roof_mesh, [roof_mat])
    _apply_subsurf(roof_obj, levels=2)

    # 2. Recessed Smooth Curved Greenhouse Glass Shell (Subsurf level 2)
    bm_g = bmesh.new()
    glass_stations = [
        (-1.66, 0.99, 1.44, 0.73, 0.61),  # sloped rear hatch glass
        (-1.46, 0.99, 1.49, 0.76, 0.65),
        (-0.40, 0.99, 1.50, 0.77, 0.66),
        ( 0.52, 0.99, 1.49, 0.76, 0.65),
        ( 0.92, 0.98, 1.32, 0.74, 0.61),  # raked front windshield
        ( 1.04, 0.98, 1.05, 0.71, 0.66),
    ]
    grings = []
    for tz, yb, yt, hwb, hwt in glass_stations:
        pts = [
            ( 0.0,  yb),
            ( hwb,  yb + 0.02),
            ( hwt,  yt - 0.02),
            ( 0.0,  yt + 0.01),
            (-hwt,  yt - 0.02),
            (-hwb,  yb + 0.02),
        ]
        grings.append([bm_g.verts.new(_to_blender(px, py, tz)) for px, py in pts])
    ng = len(grings[0])
    for i in range(len(grings) - 1):
        for j in range(ng):
            jn = (j + 1) % ng
            f = bm_g.faces.new((grings[i][j], grings[i + 1][j], grings[i + 1][jn], grings[i][jn]))
            f.material_index = 0
            f.smooth = True
    bm_g.faces.new(list(reversed(grings[0]))).material_index = 0
    bm_g.faces.new(grings[-1]).material_index = 0
    bmesh.ops.recalc_face_normals(bm_g, faces=bm_g.faces)

    g_mesh = bpy.data.meshes.new("Car_Cabin_Glass")
    bm_g.to_mesh(g_mesh)
    bm_g.free()
    g_obj = _create_obj("Car_Cabin_Glass", g_mesh, [glass_mat])
    _apply_subsurf(g_obj, levels=2)

    # 3. Slender Angled A/B/C/D Pillars & Rubber Window Seal Trim
    bm_p = bmesh.new()
    for sx in (-1, 1):
        # A-pillar (raked windshield post)
        _add_box(bm_p, (sx * 0.71, 1.24, 0.74), (0.06, 0.56, 0.07), rot_euler=(-0.56, 0.0, -sx * 0.20), mat_idx=0, smooth=True)
        # B-pillar (center door post)
        _add_box(bm_p, (sx * 0.73, 1.25, -0.05), (0.06, 0.50, 0.08), rot_euler=(0.0, 0.0, -sx * 0.19), mat_idx=0, smooth=True)
        # C-pillar (rear quarter post)
        _add_box(bm_p, (sx * 0.73, 1.25, -0.82), (0.06, 0.50, 0.09), rot_euler=(0.0, 0.0, -sx * 0.19), mat_idx=0, smooth=True)
        # D-pillar (sloped rear hatch pillar)
        _add_box(bm_p, (sx * 0.70, 1.24, -1.48), (0.07, 0.52, 0.11), rot_euler=(0.30, 0.0, -sx * 0.20), mat_idx=0, smooth=True)
        # Lower window rubber sill strip
        _add_box(bm_p, (sx * 0.77, 1.00, -0.32), (0.035, 0.035, 2.38), mat_idx=1)

    bmesh.ops.recalc_face_normals(bm_p, faces=bm_p.faces)
    p_mesh = bpy.data.meshes.new("Car_Pillars_Trim")
    bm_p.to_mesh(p_mesh)
    bm_p.free()
    _create_obj("Car_Pillars_Trim", p_mesh, [roof_mat, trim_mat])


def build_lathe_wheel(name, center_xyz, side_sign, tire_mat, rim_mat, chrome_mat, dark_mat):
    """
    Build a high-detail spinning automotive wheel centered at local (0,0,0) and placed at `center_xyz`:
      - True lathe-revolved rounded rubber tire (curved sidewall + beveled tread profile!)
      - Deep-dish metallic alloy rim + 5 sculpted spokes + dark inner brake rotor + chrome hubcap!
    """
    bm = bmesh.new()
    n_seg = 28
    # 12-point closed tire cross-section in (local_x_width, radius)
    hw = 0.115
    r_rim = 0.195
    r_mid = 0.295
    r_out = WHEEL_RADIUS
    tire_prof = [
        (-hw * 0.85, r_rim),
        (-hw,        r_rim + 0.045),
        (-hw * 1.04, r_mid),
        (-hw * 0.90, r_out - 0.015),
        (-hw * 0.62, r_out),
        ( hw * 0.62, r_out),
        ( hw * 0.90, r_out - 0.015),
        ( hw * 1.04, r_mid),
        ( hw,        r_rim + 0.045),
        ( hw * 0.85, r_rim),
    ]
    rings = []
    for i in range(n_seg):
        ang = (i / float(n_seg)) * math.tau
        ca, sa = math.cos(ang), math.sin(ang)
        ring = []
        for lx, rr in tire_prof:
            # Spin around X axis (axle) -> in Three.js (lx, rr*cos, rr*sin) -> Blender (lx, -rr*sin, rr*cos)
            ring.append(bm.verts.new(_to_blender(lx, rr * ca, rr * sa)))
        rings.append(ring)

    np_t = len(tire_prof)
    for i in range(n_seg):
        inext = (i + 1) % n_seg
        for j in range(np_t):
            jn = (j + 1) % np_t
            f = bm.faces.new((rings[i][j], rings[inext][j], rings[inext][jn], rings[i][jn]))
            f.material_index = 0
            f.smooth = True

    # Deep metallic alloy dish rim barrel + inner brake disc
    _add_cyl(bm, (0.0, 0.0, 0.0), r_rim + 0.008, r_rim + 0.008, hw * 1.75, rot_euler=(0.0, 0.0, math.pi * 0.5), segs=24, mat_idx=1, smooth=True)
    _add_cyl(bm, (-side_sign * 0.03, 0.0, 0.0), 0.165, 0.165, 0.04, rot_euler=(0.0, 0.0, math.pi * 0.5), segs=20, mat_idx=3, smooth=True)
    # 5 sculpted alloy spokes radiating from hub to rim lip!
    for s_idx in range(5):
        ang_s = (s_idx / 5.0) * math.tau
        sy = math.cos(ang_s) * 0.105
        sz = math.sin(ang_s) * 0.105
        _add_box(bm, (side_sign * 0.068, sy, sz), (0.035, 0.175, 0.042), rot_euler=(-ang_s, 0.0, 0.0), mat_idx=1, smooth=False)
    # Raised chrome vintage center dish hubcap
    _add_cyl(bm, (side_sign * 0.095, 0.0, 0.0), 0.072, 0.056, 0.042, rot_euler=(0.0, 0.0, math.pi * 0.5), segs=18, mat_idx=2, smooth=True)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return _create_obj(name, mesh, [tire_mat, rim_mat, chrome_mat, dark_mat], location=_to_blender(*center_xyz))


def build_trim_lights_and_surfboard(mats):
    """
    mats: [0:chrome, 1:trim_dark, 2:headlight_glow, 3:amber, 4:taillight_ruby, 5:plate_white,
           6:board_yellow, 7:board_stripe, 8:dark_wood]
    """
    bm = bmesh.new()

    # 1. Dark inner wheel-well arch liners & sculpted wheel-arch lip flares (4 corners)
    for sx in (-1, 1):
        for sz in (-WHEELBASE_HALF, WHEELBASE_HALF):
            _add_cyl(bm, (sx * 0.72, 0.36, sz), 0.39, 0.39, 0.28, rot_euler=(0.0, 0.0, math.pi * 0.5), segs=16, mat_idx=1, smooth=True)
            # Subtle curved chrome/dark wheel-arch eyebrow molding
            for k in range(11):
                ang = math.radians(-78.0 + k * 15.6)
                ay = 0.36 + math.cos(ang) * 0.405
                az = sz + math.sin(ang) * 0.405
                _add_box(bm, (sx * 0.885, ay, az), (0.055, 0.045, 0.11), rot_euler=(ang, 0.0, 0.0), mat_idx=1, smooth=True)

    # 2. Curved Chrome Wrap-Around Front & Rear Bumpers + Overriders + EU License Plates
    _add_box(bm, (0.0, 0.39, 2.02), (1.72, 0.12, 0.14), mat_idx=0, smooth=True)
    _add_box(bm, (0.0, 0.39, -2.00), (1.74, 0.12, 0.14), mat_idx=0, smooth=True)
    for sx in (-1, 1):
        # Bumper wrap-around side returns + dark rubber end caps & overrider bumperettes
        _add_box(bm, (sx * 0.85, 0.39, 1.88), (0.09, 0.12, 0.30), mat_idx=1, smooth=True)
        _add_box(bm, (sx * 0.86, 0.39, -1.86), (0.09, 0.12, 0.30), mat_idx=1, smooth=True)
        _add_box(bm, (sx * 0.44, 0.42, 2.09), (0.07, 0.19, 0.07), mat_idx=1)
        _add_box(bm, (sx * 0.44, 0.42, -2.07), (0.07, 0.19, 0.07), mat_idx=1)
    _add_box(bm, (0.0, 0.39, 2.10), (0.48, 0.11, 0.02), mat_idx=5)
    _add_box(bm, (0.0, 0.56, -1.96), (0.48, 0.11, 0.02), mat_idx=5)

    # 3. Chrome-Framed Front Radiator Grille + Horizontal Slats + Vintage Round Badge
    _add_box(bm, (0.0, 0.64, 1.95), (0.94, 0.22, 0.05), mat_idx=1)
    for gy in (0.57, 0.62, 0.67, 0.72):
        _add_box(bm, (0.0, gy, 1.975), (0.88, 0.018, 0.025), mat_idx=0)
    _add_cyl(bm, (0.0, 0.65, 1.985), 0.065, 0.065, 0.025, rot_euler=(math.pi * 0.5, 0.0, 0.0), segs=16, mat_idx=0)

    # 4. Recessed Round Chrome Headlight Buckets + Warm Filament Lenses + Corner Amber Indicators
    for sx in (-1, 1):
        _add_cyl(bm, (sx * 0.62, 0.69, 1.92), 0.145, 0.135, 0.09, rot_euler=(math.pi * 0.5, 0.0, 0.0), segs=20, mat_idx=0)
        _add_cyl(bm, (sx * 0.62, 0.69, 1.96), 0.115, 0.115, 0.03, rot_euler=(math.pi * 0.5, 0.0, 0.0), segs=18, mat_idx=2)
        # Small sleek amber turn signal pod below/beside headlight
        _add_box(bm, (sx * 0.72, 0.54, 1.92), (0.14, 0.055, 0.05), mat_idx=3)

        # Multi-lens vertical chrome-bezel rear taillights (ruby red brake + amber turn + white reverse!)
        _add_box(bm, (sx * 0.68, 0.69, -1.93), (0.17, 0.30, 0.06), mat_idx=0)
        _add_box(bm, (sx * 0.68, 0.63, -1.955), (0.13, 0.13, 0.03), mat_idx=4)
        _add_box(bm, (sx * 0.68, 0.75, -1.955), (0.13, 0.08, 0.03), mat_idx=3)
        _add_box(bm, (sx * 0.68, 0.81, -1.955), (0.13, 0.045, 0.03), mat_idx=5)

    # 5. Chrome Side Trim Molding, Door Handles, Round Wing Mirrors, Dual Wipers & Exhaust Pipe
    for sx in (-1, 1):
        _add_box(bm, (sx * 0.885, 0.76, -0.05), (0.025, 0.028, 3.35), mat_idx=0)
        _add_box(bm, (sx * 0.885, 0.88, 0.12), (0.035, 0.032, 0.15), mat_idx=0)
        _add_box(bm, (sx * 0.885, 0.88, -0.68), (0.035, 0.032, 0.15), mat_idx=0)
        # Classic round chrome wing mirror on slender angled stalk
        _add_box(bm, (sx * 0.90, 1.03, 0.62), (0.14, 0.022, 0.022), rot_euler=(0.0, 0.0, sx * 0.30), mat_idx=0)
        _add_cyl(bm, (sx * 0.96, 1.08, 0.61), 0.068, 0.052, 0.045, rot_euler=(math.pi * 0.5, 0.0, 0.0), segs=16, mat_idx=0)
    # Dual front windshield wipers
    for wx in (-0.28, 0.24):
        _add_box(bm, (wx, 1.04, 1.00), (0.42, 0.018, 0.018), rot_euler=(-0.56, 0.0, 0.14), mat_idx=1)
    # Chrome exhaust pipe under rear-left bumper
    _add_cyl(bm, (-0.48, 0.28, -2.02), 0.036, 0.036, 0.26, rot_euler=(math.pi * 0.5, 0.0, 0.0), segs=12, mat_idx=0)

    # 6. Roof Rack Crossbars + Sculpted Lofted Vintage Surfboard strapped flat on top!
    for rz in (-0.82, 0.34):
        _add_box(bm, (0.0, 1.63, rz), (1.34, 0.032, 0.045), mat_idx=1)
        for sx in (-0.64, 0.64):
            _add_box(bm, (sx, 1.57, rz), (0.035, 0.11, 0.045), mat_idx=1)

    # Lofted pointed 3D retro surfboard (length 2.65m, width 0.54m)
    n_len, n_ring = 16, 10
    sb_rings = []
    for i in range(n_len + 1):
        t = i / float(n_len)
        lz = -0.18 + (t - 0.5) * 2.65
        if i == 0 or i == n_len:
            hw, ht = 0.008, 0.006
        else:
            hw = max(0.012, 0.27 * math.pow(math.sin(math.pi * math.pow(t, 0.85)), 0.72))
            ht = max(0.008, 0.036 * math.pow(math.sin(math.pi * t), 0.55))
        rocker = 0.075 * (max(0.0, (t - 0.62) / 0.38) ** 2) + 0.02 * (max(0.0, (0.22 - t) / 0.22) ** 2)
        ring = []
        for j in range(n_ring):
            ang = (j / float(n_ring)) * math.tau
            sy = math.sin(ang)
            ring.append(bm.verts.new(_to_blender(math.cos(ang) * hw, 1.685 + rocker + sy * ht * (1.15 if sy > 0 else 0.75), lz)))
        sb_rings.append(ring)
    for i in range(n_len):
        for j in range(n_ring):
            jn = (j + 1) % n_ring
            f = bm.faces.new((sb_rings[i][j], sb_rings[i + 1][j], sb_rings[i + 1][jn], sb_rings[i][jn]))
            f.material_index = 6
            f.smooth = True
    bm.faces.new(list(reversed(sb_rings[0]))).material_index = 6
    bm.faces.new(sb_rings[-1]).material_index = 6
    # Center coral stripe + dark tie-down straps + swept dorsal fin
    _add_box(bm, (0.0, 1.728, -0.18), (0.075, 0.012, 2.25), mat_idx=7)
    for rz in (-0.82, 0.34):
        _add_box(bm, (0.0, 1.725, rz), (0.56, 0.018, 0.042), mat_idx=1)
    _add_box(bm, (0.0, 1.79, -1.08), (0.016, 0.14, 0.18), rot_euler=(-0.32, 0.0, 0.0), mat_idx=1)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Car_Trim_Lights_Rack")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Car_Trim_Lights_Rack", mesh, mats)


def main():
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # High-gloss clearcoat coastal automotive PBR materials
    body_mat = make_mat("Car_CoastalTeal_Mat", (0.08, 0.35, 0.41, 1.0), roughness=0.18, metallic=0.28, coat=1.0, coat_rough=0.05)
    roof_mat = make_mat("Car_VintageCream_Mat", (0.91, 0.87, 0.78, 1.0), roughness=0.22, metallic=0.06, coat=0.85, coat_rough=0.08)
    glass_mat = make_mat("Car_AutomotiveGlass_Mat", (0.03, 0.06, 0.10, 1.0), roughness=0.06, metallic=0.45, coat=1.0, coat_rough=0.03)
    chrome_mat = make_mat("Car_Chrome_Mat", (0.88, 0.90, 0.92, 1.0), roughness=0.12, metallic=0.96)
    rim_mat = make_mat("Car_AlloyRim_Mat", (0.76, 0.78, 0.81, 1.0), roughness=0.22, metallic=0.88)
    tire_mat = make_mat("Car_RubberTire_Mat", (0.05, 0.05, 0.06, 1.0), roughness=0.86, metallic=0.02)
    trim_mat = make_mat("Car_DarkTrim_Mat", (0.09, 0.10, 0.11, 1.0), roughness=0.62, metallic=0.12)
    headlight_mat = make_mat("Car_Headlight_Mat", (0.98, 0.95, 0.84, 1.0), roughness=0.08, emission=(1.0, 0.92, 0.72, 1.0), emission_strength=1.4)
    amber_mat = make_mat("Car_AmberLens_Mat", (0.88, 0.44, 0.04, 1.0), roughness=0.14, coat=0.8)
    taillight_mat = make_mat("Car_RubyTaillight_Mat", (0.68, 0.04, 0.04, 1.0), roughness=0.14, coat=0.9, emission=(0.85, 0.08, 0.05, 1.0), emission_strength=0.65)
    plate_mat = make_mat("Car_PlateWhite_Mat", (0.94, 0.95, 0.96, 1.0), roughness=0.42)
    board_yellow = make_mat("Car_BoardYellow_Mat", (0.94, 0.76, 0.18, 1.0), roughness=0.14, coat=0.9)
    board_coral = make_mat("Car_BoardCoral_Mat", (0.86, 0.26, 0.16, 1.0), roughness=0.14, coat=0.9)
    dark_wood = make_mat("Car_DarkWood_Mat", (0.28, 0.20, 0.14, 1.0), roughness=0.80)

    build_sculpted_body_shell(body_mat, trim_mat)
    build_sculpted_cabin_and_glass(roof_mat, glass_mat, trim_mat)
    build_trim_lights_and_surfboard([
        chrome_mat, trim_mat, headlight_mat, amber_mat, taillight_mat, plate_mat,
        board_yellow, board_coral, dark_wood,
    ])

    # 4 separate axle-centered spinning wheels (`Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR`)
    wheel_specs = [
        ("Wheel_FL", (-TRACK_HALF, WHEEL_RADIUS,  WHEELBASE_HALF), -1),
        ("Wheel_FR", ( TRACK_HALF, WHEEL_RADIUS,  WHEELBASE_HALF),  1),
        ("Wheel_RL", (-TRACK_HALF, WHEEL_RADIUS, -WHEELBASE_HALF), -1),
        ("Wheel_RR", ( TRACK_HALF, WHEEL_RADIUS, -WHEELBASE_HALF),  1),
    ]
    for wname, wpos, side_s in wheel_specs:
        build_lathe_wheel(wname, wpos, side_s, tire_mat, rim_mat, chrome_mat, trim_mat)

    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
    )
    size_kb = os.path.getsize(OUTPUT_GLB) / 1024.0
    total_tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
    print(f"Exported Vintage Car GLB -> {OUTPUT_GLB} ({size_kb:.1f} KB, {total_tris:,} tris) in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
