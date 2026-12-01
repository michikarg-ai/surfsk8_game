#!/usr/bin/env python3
"""
Generates the seamless 360° equirectangular California coastal Golden Hour skybox
(`public/textures/pacifica_skybox_360.jpg`, 2048x1024) for Pacifica Beach Bowl.

Coordinate convention matches `scripts/generate_pacifica_bowl.py` and Three.js `equirectUv(dir)`:
  - Blender +X  <-> Three.js +X (East)           [u = 0.50]
  - Blender -Y  <-> Three.js +Z (Open Pacific)   [u = 0.75]  (100% unobstructed ocean!)
  - Blender +Y  <-> Three.js -Z (Inland LA)      [u = 0.25]  (Santa Monica Mtns, LA skyline, giant palms)
  - Blender -X  <-> Three.js -X (West)           [u = 0.00 / 1.00]
  - Blender +Z  <-> Three.js +Y (Zenith)         [v = 1.00]

Sun direction matches `ImGefildeScene.GOLDEN_SKY_SUN_DIR`:
  (-0.35069, 0.10367, 0.93065) in Three.js  =>  u = 0.8074, v = 0.5330 (elev 5.95 deg)

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/generate_pacifica_skybox.py
"""

import math
import os
import random
import time
import bpy
import bmesh
from mathutils import Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
OUTPUT_JPG = os.path.join(PROJECT_ROOT, "public", "textures", "pacifica_skybox_360.jpg")

RES_X = 2048
RES_Y = 1024
JPEG_QUALITY = 92

# Exact Three.js GOLDEN_SKY_SUN_DIR = (-0.35069, 0.10367, 0.93065)
SUN_DIR_THREE = Vector((-0.35069, 0.10367, 0.93065)).normalized()
SUN_ELEV_RAD = math.asin(SUN_DIR_THREE.y)
SUN_U = math.atan2(SUN_DIR_THREE.z, SUN_DIR_THREE.x) / math.tau + 0.5
SUN_ROT_RAD = (SUN_U - 0.25) * math.tau
SUN_TO_ORIGIN_BLENDER = Vector((-SUN_DIR_THREE.x, SUN_DIR_THREE.z, -SUN_DIR_THREE.y)).normalized()


def configure_cycles(scene):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 40
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.transparent_max_bounces = 6
    scene.cycles.volume_bounces = 0


def hash2(ix, iy, seed=0):
    n = ix * 374761393 + iy * 668265263 + seed * 1442695041
    n = (n ^ (n >> 13)) * 1274126177
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def value_noise2(x, y, seed=0):
    ix = math.floor(x)
    iy = math.floor(y)
    fx = x - ix
    fy = y - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)
    v00 = hash2(ix, iy, seed)
    v10 = hash2(ix + 1, iy, seed)
    v01 = hash2(ix, iy + 1, seed)
    v11 = hash2(ix + 1, iy + 1, seed)
    return (v00 + (v10 - v00) * ux) * (1.0 - uy) + (v01 + (v11 - v01) * ux) * uy


def fbm2(x, y, octaves=5, seed=0):
    val = 0.0
    amp = 0.5
    freq = 1.0
    norm = 0.0
    for o in range(octaves):
        val += amp * value_noise2(x * freq, y * freq, seed + o * 17)
        norm += amp
        amp *= 0.5
        freq *= 2.05
    return val / max(1e-6, norm)


def ridged2(x, y, octaves=5, seed=0):
    val = 0.0
    amp = 0.5
    freq = 1.0
    norm = 0.0
    for o in range(octaves):
        n = 1.0 - abs(value_noise2(x * freq, y * freq, seed + o * 23) * 2.0 - 1.0)
        val += amp * (n * n)
        norm += amp
        amp *= 0.5
        freq *= 2.1
    return val / max(1e-6, norm)


def add_aerial_perspective(nt, base_shader_output, haze_col, haze_strength=0.45, haze_dist=2600.0):
    """Subtle physically plausible aerial perspective mix by distance."""
    cam_data = nt.nodes.new("ShaderNodeCameraData")
    div_node = nt.nodes.new("ShaderNodeMath")
    div_node.operation = "DIVIDE"
    div_node.inputs[1].default_value = haze_dist
    nt.links.new(cam_data.outputs["View Z Depth"], div_node.inputs[0])

    clamp_node = nt.nodes.new("ShaderNodeClamp")
    nt.links.new(div_node.outputs["Value"], clamp_node.inputs["Value"])

    pow_node = nt.nodes.new("ShaderNodeMath")
    pow_node.operation = "POWER"
    pow_node.inputs[1].default_value = 0.85
    nt.links.new(clamp_node.outputs["Result"], pow_node.inputs[0])

    mul_node = nt.nodes.new("ShaderNodeMath")
    mul_node.operation = "MULTIPLY"
    mul_node.inputs[1].default_value = haze_strength
    nt.links.new(pow_node.outputs["Value"], mul_node.inputs[0])

    haze_bsdf = nt.nodes.new("ShaderNodeEmission")
    haze_bsdf.inputs["Color"].default_value = haze_col
    haze_bsdf.inputs["Strength"].default_value = 0.55

    mix_shader = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(mul_node.outputs["Value"], mix_shader.inputs["Fac"])
    nt.links.new(base_shader_output, mix_shader.inputs[1])
    nt.links.new(haze_bsdf.outputs["Emission"], mix_shader.inputs[2])
    return mix_shader.outputs["Shader"]


def build_world_and_lighting(scene):
    world = bpy.data.worlds.new("Pacifica_CA_Sunset_World")
    scene.world = world
    if not world.use_nodes:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 0.14

    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_disc = True
    sky.sun_size = math.radians(1.65)
    sky.sun_intensity = 0.55
    sky.sun_elevation = SUN_ELEV_RAD
    sky.sun_rotation = SUN_ROT_RAD
    sky.altitude = 15.0
    sky.air_density = 1.7
    sky.aerosol_density = 2.6
    sky.ozone_density = 2.4

    # Warm California golden-peach / coral sunset horizon band
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])

    abs_z = nt.nodes.new("ShaderNodeMath")
    abs_z.operation = "ABSOLUTE"
    nt.links.new(sep.outputs["Z"], abs_z.inputs[0])

    ramp_hor = nt.nodes.new("ShaderNodeMapRange")
    ramp_hor.inputs["From Min"].default_value = 0.0
    ramp_hor.inputs["From Max"].default_value = 0.19
    ramp_hor.inputs["To Min"].default_value = 0.34
    ramp_hor.inputs["To Max"].default_value = 0.0
    ramp_hor.clamp = True
    nt.links.new(abs_z.outputs["Value"], ramp_hor.inputs["Value"])

    mix_warm = nt.nodes.new("ShaderNodeMix")
    mix_warm.data_type = "RGBA"
    mix_warm.blend_type = "ADD"
    mix_warm.inputs[7].default_value = (1.0, 0.48, 0.24, 1.0)
    nt.links.new(ramp_hor.outputs["Result"], mix_warm.inputs["Factor"])
    nt.links.new(sky.outputs["Color"], mix_warm.inputs[6])

    nt.links.new(mix_warm.outputs[2], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Golden Hour Directional Sun Key
    sun_data = bpy.data.lights.new("Pacific_Golden_Sun", type="SUN")
    sun_data.energy = 1.55
    sun_data.color = (1.0, 0.56, 0.28)
    sun_data.angle = math.radians(1.6)
    sun_obj = bpy.data.objects.new("Pacific_Golden_Sun", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = SUN_TO_ORIGIN_BLENDER.to_track_quat("-Z", "Y").to_euler()

    # Cool twilight zenith sky fill (diffuse only so it never puts an artificial specular dot on the ocean)
    fill_data = bpy.data.lights.new("Coastal_Sky_Fill", type="SUN")
    fill_data.energy = 0.55
    fill_data.color = (0.48, 0.66, 1.0)
    fill_data.specular_factor = 0.0
    fill_obj = bpy.data.objects.new("Coastal_Sky_Fill", fill_data)
    scene.collection.objects.link(fill_obj)
    fill_obj.visible_glossy = False
    fill_obj.rotation_euler = Vector((-0.15, 0.4, -0.9)).normalized().to_track_quat("-Z", "Y").to_euler()


def build_pacific_ocean_and_coastal_ground():
    """
    1. Full 360 ocean disc starting from r=0 out to r=7500m at z=-0.45m (zero black void below camera!).
       On the +Z ocean half (by < 0), 100% open sea horizon.
    2. Inland coastal terrain apron (by > -10m, r=0..3800m) rising gently to z=+0.5m inland
       so buildings, boardwalk, and giant palms sit solidly on California beach/coastal land!
    """
    # --- 1. Full 360 Ocean Disc ---
    o_mesh = bpy.data.meshes.new("SkyOcean")
    o_obj = bpy.data.objects.new("SkyOcean", o_mesh)
    bpy.context.collection.objects.link(o_obj)

    bm = bmesh.new()
    center_v = bm.verts.new((0.0, 0.0, -0.45))
    n_rad = 28
    n_ang = 96
    rings = []
    for ir in range(1, n_rad + 1):
        t = ir / n_rad
        r = 7500.0 * (t ** 2.3)
        row = []
        for ia in range(n_ang):
            ang = (ia / n_ang) * math.tau
            row.append(bm.verts.new((r * math.cos(ang), r * math.sin(ang), -0.45)))
        rings.append(row)

    for ia in range(n_ang):
        ia2 = (ia + 1) % n_ang
        f = bm.faces.new((center_v, rings[0][ia], rings[0][ia2]))
        f.smooth = True
    for ir in range(n_rad - 1):
        for ia in range(n_ang):
            ia2 = (ia + 1) % n_ang
            f = bm.faces.new((rings[ir][ia], rings[ir + 1][ia], rings[ir + 1][ia2], rings[ir][ia2]))
            f.smooth = True

    bm.normal_update()
    bm.to_mesh(o_mesh)
    bm.free()

    omat = bpy.data.materials.new("SkyOceanMat")
    omat.use_nodes = True
    nt = omat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.014, 0.072, 0.115, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.11
    bsdf.inputs["IOR"].default_value = 1.333

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.14, 0.36, 0.14)
    nt.links.new(tc.outputs["Object"], mapping.inputs["Vector"])

    noise1 = nt.nodes.new("ShaderNodeTexNoise")
    noise1.inputs["Scale"].default_value = 1.4
    noise1.inputs["Detail"].default_value = 7.0
    noise1.inputs["Roughness"].default_value = 0.56
    nt.links.new(mapping.outputs["Vector"], noise1.inputs["Vector"])

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.22
    bump.inputs["Distance"].default_value = 0.35
    nt.links.new(noise1.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    shaded = add_aerial_perspective(
        nt, bsdf.outputs["BSDF"], (0.76, 0.52, 0.40, 1.0), haze_strength=0.62, haze_dist=5200.0
    )
    nt.links.new(shaded, out.inputs["Surface"])
    o_obj.data.materials.append(omat)

    # --- 2. Inland Coastal Land Apron (strictly by > 24m, wide coastal shore cleanly above SkyOcean) ---
    g_mesh = bpy.data.meshes.new("InlandGround")
    g_obj = bpy.data.objects.new("InlandGround", g_mesh)
    bpy.context.collection.objects.link(g_obj)

    bm_g = bmesh.new()
    n_gx = 96
    n_gy = 28
    g_verts = []
    for iy in range(n_gy):
        ty = iy / (n_gy - 1)
        by_dist = 24.0 + 4200.0 * (ty ** 1.75)
        row = []
        for ix in range(n_gx):
            tx = (ix / (n_gx - 1)) * 2.0 - 1.0  # -1..+1
            bx = tx * 5200.0
            # Gentle curving Santa Monica Bay arc: stays safely inland (by > 24m) so +Z ocean stays 100% open
            shore_curve = 28.0 + 0.00008 * (bx * bx)
            by = max(by_dist, shore_curve + by_dist * 0.65)
            # Clean gentle coastal rise above SkyOcean (-0.45m) so inland ground never exposes water reflections
            elev = 0.25 + 1.4 * min(1.0, ty * 10.0) + 14.0 * (ty ** 1.65)
            if iy == 0:
                elev = -0.65  # Tuck outer sand edge cleanly beneath SkyOcean
            row.append(bm_g.verts.new((bx, by, elev)))
        g_verts.append(row)

    for iy in range(n_gy - 1):
        for ix in range(n_gx - 1):
            f = bm_g.faces.new((g_verts[iy][ix], g_verts[iy + 1][ix], g_verts[iy + 1][ix + 1], g_verts[iy][ix + 1]))
            f.smooth = True

    bm_g.normal_update()
    bm_g.to_mesh(g_mesh)
    bm_g.free()

    gmat = bpy.data.materials.new("InlandGroundMat")
    gmat.use_nodes = True
    nt_g = gmat.node_tree
    nt_g.nodes.clear()
    out_g = nt_g.nodes.new("ShaderNodeOutputMaterial")
    bsdf_g = nt_g.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_g.inputs["Base Color"].default_value = (0.24, 0.19, 0.14, 1.0)
    bsdf_g.inputs["Roughness"].default_value = 0.94
    shaded_g = add_aerial_perspective(
        nt_g, bsdf_g.outputs["BSDF"], (0.64, 0.44, 0.42, 1.0), haze_strength=0.42, haze_dist=2400.0
    )
    nt_g.links.new(shaded_g, out_g.inputs["Surface"])
    g_obj.data.materials.append(gmat)
    return o_obj, g_obj


def build_mountain_range(name, r_inner, r_outer, ang_min_deg, ang_max_deg, max_h, seed, color_dark, color_lit, haze_col, haze_strength, haze_dist):
    """
    Builds a sculpted multi-ridge mountain arc strictly on the INLAND side (by > 0 -> Three.js -Z).
    Slopes down smoothly into coastal headlands at East/West ends without blocking the +Z ocean half.
    """
    n_ang = 220
    n_rad = 22

    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    grid = []
    for ir in range(n_rad):
        rt = ir / (n_rad - 1)
        r = r_inner + (r_outer - r_inner) * rt
        cross_prof = math.sin(rt * math.pi) ** 0.68
        row = []
        for ia in range(n_ang):
            at = ia / (n_ang - 1)
            ang = math.radians(ang_min_deg + (ang_max_deg - ang_min_deg) * at)
            bx = r * math.cos(ang)
            by = r * math.sin(ang)

            coast_taper = min(at / 0.18, (1.0 - at) / 0.18, 1.0)
            coast_taper = coast_taper * coast_taper * (3.0 - 2.0 * coast_taper)

            n_ridge = ridged2(at * 9.5 + rt * 1.5, rt * 2.6, octaves=5, seed=seed)
            n_macro = fbm2(at * 4.2, rt * 2.0, octaves=4, seed=seed + 91)
            n_spur = ridged2(bx * 0.0018, by * 0.0018, octaves=4, seed=seed + 177)

            elev = max_h * coast_taper * cross_prof * (0.34 + 0.42 * n_ridge + 0.22 * n_macro + 0.16 * n_spur)
            if ir == 0 or ir == n_rad - 1:
                elev = -8.0
            row.append(bm.verts.new((bx, by, elev - 3.0)))
        grid.append(row)

    for ir in range(n_rad - 1):
        for ia in range(n_ang - 1):
            f = bm.faces.new((grid[ir][ia], grid[ir + 1][ia], grid[ir + 1][ia + 1], grid[ir][ia + 1]))
            f.smooth = True

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    mat = bpy.data.materials.new(name + "_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.94

    tc = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.009
    noise.inputs["Detail"].default_value = 7.0
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.28
    ramp.color_ramp.elements[0].color = (*color_dark, 1.0)
    ramp.color_ramp.elements[1].position = 0.74
    ramp.color_ramp.elements[1].color = (*color_lit, 1.0)
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

    shaded = add_aerial_perspective(
        nt, bsdf.outputs["BSDF"], haze_col, haze_strength=haze_strength, haze_dist=haze_dist
    )
    nt.links.new(shaded, out.inputs["Surface"])
    obj.data.materials.append(mat)
    return obj


def _make_building_material(name, base_col, roughness, glow_bias, haze_col, haze_strength, haze_dist):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (*base_col, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.42 if roughness < 0.35 else 0.04

    tc = nt.nodes.new("ShaderNodeTexCoord")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

    abs_nz = nt.nodes.new("ShaderNodeMath")
    abs_nz.operation = "ABSOLUTE"
    nt.links.new(sep_n.outputs["Z"], abs_nz.inputs[0])

    is_wall = nt.nodes.new("ShaderNodeMath")
    is_wall.operation = "LESS_THAN"
    is_wall.inputs[1].default_value = 0.45
    nt.links.new(abs_nz.outputs["Value"], is_wall.inputs[0])

    # Subtle tiny sparse warm window glints (4% occupancy, zero wall washout!)
    brick = nt.nodes.new("ShaderNodeTexBrick")
    brick.inputs["Scale"].default_value = 0.55
    brick.inputs["Mortar Size"].default_value = 0.35
    brick.inputs["Brick Width"].default_value = 1.2
    brick.inputs["Row Height"].default_value = 1.8
    brick.inputs["Color1"].default_value = (1.0, 0.68, 0.28, 1.0)
    brick.inputs["Color2"].default_value = (0.0, 0.0, 0.0, 1.0)
    brick.inputs["Mortar"].default_value = (0.0, 0.0, 0.0, 1.0)
    brick.inputs["Bias"].default_value = -0.92
    nt.links.new(tc.outputs["Object"], brick.inputs["Vector"])

    em_strength = nt.nodes.new("ShaderNodeMath")
    em_strength.operation = "MULTIPLY"
    em_strength.inputs[1].default_value = 0.09
    nt.links.new(is_wall.outputs["Value"], em_strength.inputs[0])

    nt.links.new(brick.outputs["Color"], bsdf.inputs["Emission Color"])
    nt.links.new(em_strength.outputs["Value"], bsdf.inputs["Emission Strength"])

    shaded = add_aerial_perspective(
        nt, bsdf.outputs["BSDF"], haze_col, haze_strength=haze_strength, haze_dist=haze_dist
    )
    nt.links.new(shaded, out.inputs["Surface"])
    return mat


def _add_box(bm, cx, cy, z_bot, w, d, h, yaw=0.0, mat_idx=0):
    ca, sa = math.cos(yaw), math.sin(yaw)
    hw, hd = w * 0.5, d * 0.5
    corners = [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]
    bot_v = []
    top_v = []
    for lx, ly in corners:
        wx = cx + lx * ca - ly * sa
        wy = cy + lx * sa + ly * ca
        bot_v.append(bm.verts.new((wx, wy, z_bot)))
        top_v.append(bm.verts.new((wx, wy, z_bot + h)))
    for i in range(4):
        j = (i + 1) % 4
        f = bm.faces.new((bot_v[i], bot_v[j], top_v[j], top_v[i]))
        f.material_index = mat_idx
    ft = bm.faces.new((top_v[0], top_v[1], top_v[2], top_v[3]))
    ft.material_index = mat_idx


def _add_cylinder(bm, cx, cy, z_bot, r_bot, r_top, h, segs=12, mat_idx=0):
    bot_v = []
    top_v = []
    for i in range(segs):
        a = (i / segs) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        bot_v.append(bm.verts.new((cx + ca * r_bot, cy + sa * r_bot, z_bot)))
        top_v.append(bm.verts.new((cx + ca * r_top, cy + sa * r_top, z_bot + h)))
    for i in range(segs):
        j = (i + 1) % segs
        f = bm.faces.new((bot_v[i], bot_v[j], top_v[j], top_v[i]))
        f.smooth = True
        f.material_index = mat_idx
    ft = bm.faces.new(top_v)
    ft.material_index = mat_idx


def build_la_skyline_and_coastal_city():
    """
    Low-rise beachfront Venice/Santa Monica strip -> mid-rise boulevard -> Downtown LA / Century City
    skyscrapers, nestled below the taller Santa Monica & San Gabriel mountains!
    """
    rng = random.Random(4201)
    mesh = bpy.data.meshes.new("LA_Coastal_City")
    obj = bpy.data.objects.new("LA_Coastal_City", mesh)
    bpy.context.collection.objects.link(obj)

    haze_col = (0.58, 0.38, 0.46, 1.0)
    mats = [
        _make_building_material("LA_Beach_Terracotta", (0.22, 0.12, 0.09), 0.78, -0.35, haze_col, 0.32, 2400.0),
        _make_building_material("LA_Beach_Sandstone", (0.20, 0.16, 0.14), 0.76, -0.32, haze_col, 0.32, 2400.0),
        _make_building_material("LA_Beach_Pastel_Blue", (0.12, 0.17, 0.21), 0.70, -0.30, haze_col, 0.34, 2400.0),
        _make_building_material("LA_Midrise_Concrete", (0.15, 0.14, 0.16), 0.62, -0.18, haze_col, 0.40, 2600.0),
        _make_building_material("LA_Glass_Gold_Tower", (0.07, 0.11, 0.17), 0.12, -0.06, haze_col, 0.46, 2600.0),
        _make_building_material("LA_Glass_Bronze_Tower", (0.11, 0.09, 0.14), 0.16, -0.04, haze_col, 0.46, 2600.0),
    ]
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()

    # 1. Venice / Santa Monica Waterfront Strip (r=320..520m, tapering gently toward coast ends)
    for i in range(160):
        at = i / 159.0
        ang = math.radians(10.0 + at * 160.0 + rng.uniform(-0.8, 0.8))
        # Taper outward along coastal curves so ends dissolve into beach instead of a cliff
        edge_taper = min(at / 0.15, (1.0 - at) / 0.15, 1.0)
        r = rng.uniform(310.0, 520.0) + (1.0 - edge_taper) * 160.0
        bx, by = r * math.cos(ang), r * math.sin(ang)
        if by < 75.0:
            continue
        w = rng.uniform(14.0, 28.0)
        d = rng.uniform(12.0, 24.0)
        h = rng.uniform(6.0, 15.0) * (0.45 + 0.55 * edge_taper)
        mat_i = rng.choice([0, 1, 2, 3])
        _add_box(bm, bx, by, -0.8, w, d, h, yaw=ang + rng.uniform(-0.2, 0.2), mat_idx=mat_i)
        if rng.random() < 0.4:
            _add_box(bm, bx, by, -0.8 + h, w * 0.55, d * 0.55, rng.uniform(1.5, 3.2), yaw=ang, mat_idx=mat_i)

    # 2. Wilshire / Santa Monica Mid-Rise Corridor (r=560..840m)
    for i in range(110):
        at = i / 109.0
        ang = math.radians(24.0 + at * 132.0 + rng.uniform(-1.0, 1.0))
        r = rng.uniform(560.0, 840.0)
        bx, by = r * math.cos(ang), r * math.sin(ang)
        w = rng.uniform(18.0, 36.0)
        d = rng.uniform(18.0, 32.0)
        edge_taper = min(at / 0.18, (1.0 - at) / 0.18, 1.0)
        cluster_boost = 1.0 + 0.55 * math.exp(-((math.degrees(ang) - 82.0) / 20.0) ** 2)
        h = rng.uniform(16.0, 38.0) * cluster_boost * (0.4 + 0.6 * edge_taper)
        mat_i = rng.choice([1, 3, 4, 5])
        _add_box(bm, bx, by, 0.5, w, d, h, yaw=ang + rng.uniform(-0.25, 0.25), mat_idx=mat_i)
        if h > 28.0:
            _add_box(bm, bx, by, 0.5 + h, w * 0.5, d * 0.5, rng.uniform(3.5, 7.0), yaw=ang, mat_idx=mat_i)

    # 3. Downtown LA & Century City Iconic Skyline Towers (r=920..1240m -> angular height ~5..9 deg, below 14 deg mountain ridge!)
    dtla_towers = [
        (84.0, 1020.0, 42, 42, 168.0, "stepped_crown", 4),
        (78.5, 1060.0, 44, 34, 182.0, "spire_sail", 4),
        (90.5, 980.0, 36, 36, 138.0, "stepped_setback", 5),
        (81.0, 950.0, 34, 32, 126.0, "flat_penth", 4),
        (87.0, 1110.0, 40, 36, 150.0, "stepped_setback", 5),
        (74.5, 1010.0, 32, 32, 118.0, "flat_penth", 4),
        (94.5, 1050.0, 36, 34, 124.0, "stepped_setback", 5),
        (71.0, 1070.0, 32, 30, 102.0, "flat_penth", 4),
        (98.5, 1030.0, 32, 30, 108.0, "flat_penth", 5),
        (67.5, 1010.0, 28, 28, 92.0, "flat_penth", 4),
        (102.5, 1090.0, 34, 32, 98.0, "stepped_setback", 4),
        # Century City twin towers (west inland)
        (122.0, 980.0, 34, 28, 118.0, "twin_chamfer", 4),
        (125.0, 1005.0, 34, 28, 118.0, "twin_chamfer", 4),
        (128.5, 1030.0, 32, 30, 95.0, "flat_penth", 5),
        (118.0, 950.0, 30, 28, 88.0, "stepped_setback", 4),
    ]
    for ang_deg, r, w, d, h, style, mat_i in dtla_towers:
        ang = math.radians(ang_deg)
        bx, by = r * math.cos(ang), r * math.sin(ang)
        if style == "stepped_crown":
            _add_cylinder(bm, bx, by, 2.0, w * 0.56, w * 0.54, h * 0.72, segs=12, mat_idx=mat_i)
            _add_cylinder(bm, bx, by, 2.0 + h * 0.72, w * 0.44, w * 0.42, h * 0.17, segs=12, mat_idx=mat_i)
            _add_cylinder(bm, bx, by, 2.0 + h * 0.89, w * 0.30, w * 0.24, h * 0.11, segs=12, mat_idx=5)
        elif style == "spire_sail":
            _add_box(bm, bx, by, 2.0, w, d, h * 0.80, yaw=ang, mat_idx=mat_i)
            _add_box(bm, bx, by, 2.0 + h * 0.80, w * 0.55, d * 0.7, h * 0.10, yaw=ang, mat_idx=5)
            _add_cylinder(bm, bx, by, 2.0 + h * 0.90, 2.2, 0.4, h * 0.16, segs=8, mat_idx=5)
        elif style == "stepped_setback":
            _add_box(bm, bx, by, 2.0, w, d, h * 0.70, yaw=ang + 0.15, mat_idx=mat_i)
            _add_box(bm, bx, by, 2.0 + h * 0.70, w * 0.72, d * 0.72, h * 0.22, yaw=ang + 0.15, mat_idx=mat_i)
            _add_box(bm, bx, by, 2.0 + h * 0.92, w * 0.40, d * 0.40, h * 0.08, yaw=ang + 0.15, mat_idx=5)
        elif style == "twin_chamfer":
            _add_cylinder(bm, bx, by, 2.0, w * 0.55, w * 0.55, h, segs=3, mat_idx=mat_i)
        else:
            _add_box(bm, bx, by, 2.0, w, d, h, yaw=ang + rng.uniform(-0.2, 0.2), mat_idx=mat_i)
            _add_box(bm, bx, by, 2.0 + h, w * 0.5, d * 0.5, 6.0, yaw=ang, mat_idx=5)

    for _ in range(30):
        ang = math.radians(rng.uniform(66.0, 108.0))
        r = rng.uniform(920.0, 1180.0)
        bx, by = r * math.cos(ang), r * math.sin(ang)
        h = rng.uniform(48.0, 92.0)
        _add_box(bm, bx, by, 2.0, rng.uniform(22, 34), rng.uniform(20, 32), h, yaw=ang, mat_idx=rng.choice([3, 4, 5]))

    # 4. Distant Santa Monica Pier Ferris Wheel on NW coast (theta ~ 160 deg)
    pier_ang = math.radians(160.0)
    pier_r = 490.0
    px, py = pier_r * math.cos(pier_ang), pier_r * math.sin(pier_ang)
    wheel_r = 15.0
    wheel_cz = 19.0
    segs_w = 24
    tx_dir, ty_dir = -math.sin(pier_ang), math.cos(pier_ang)
    for iw in range(segs_w):
        a0 = (iw / segs_w) * math.tau
        a1 = ((iw + 1) / segs_w) * math.tau
        p0 = Vector((px + tx_dir * math.cos(a0) * wheel_r, py + ty_dir * math.cos(a0) * wheel_r, wheel_cz + math.sin(a0) * wheel_r))
        p1 = Vector((px + tx_dir * math.cos(a1) * wheel_r, py + ty_dir * math.cos(a1) * wheel_r, wheel_cz + math.sin(a1) * wheel_r))
        mid = (p0 + p1) * 0.5
        _add_box(bm, mid.x, mid.y, mid.z - 0.5, 2.0, 2.0, 1.3, yaw=pier_ang, mat_idx=5)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


def build_giant_city_palms():
    """
    Places ~72 iconic towering Washingtonia robusta California Fan Palms (22m..38m tall)
    along the inland coastal boulevard (strictly by > 0 / Three.js -Z, theta in [14..166 deg]).
    """
    rng = random.Random(90210)
    mesh = bpy.data.meshes.new("LA_Giant_Palms")
    obj = bpy.data.objects.new("LA_Giant_Palms", mesh)
    bpy.context.collection.objects.link(obj)

    haze_col = (0.66, 0.46, 0.44, 1.0)
    trunk_mat = bpy.data.materials.new("City_Palm_Trunk_Mat")
    trunk_mat.use_nodes = True
    nt = trunk_mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.10, 0.08, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.90
    shaded = add_aerial_perspective(nt, bsdf.outputs["BSDF"], haze_col, haze_strength=0.35, haze_dist=1800.0)
    nt.links.new(shaded, out.inputs["Surface"])

    frond_mat = bpy.data.materials.new("City_Palm_Frond_Mat")
    frond_mat.use_nodes = True
    nt_f = frond_mat.node_tree
    nt_f.nodes.clear()
    out_f = nt_f.nodes.new("ShaderNodeOutputMaterial")
    bsdf_f = nt_f.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_f.inputs["Base Color"].default_value = (0.06, 0.11, 0.05, 1.0)
    bsdf_f.inputs["Roughness"].default_value = 0.55
    shaded_f = add_aerial_perspective(nt_f, bsdf_f.outputs["BSDF"], haze_col, haze_strength=0.32, haze_dist=1800.0)
    nt_f.links.new(shaded_f, out_f.inputs["Surface"])

    obj.data.materials.append(trunk_mat)
    obj.data.materials.append(frond_mat)

    bm = bmesh.new()

    palm_count = 96
    for i in range(palm_count):
        at = i / (palm_count - 1)
        ang_deg = 12.0 + at * 156.0 + rng.uniform(-1.5, 1.5)
        ang = math.radians(ang_deg)
        r = rng.uniform(105.0, 290.0)
        bx, by = r * math.cos(ang), r * math.sin(ang)
        if by < 45.0:
            continue

        edge_taper = min(at / 0.10, (1.0 - at) / 0.10, 1.0)
        dist_scale = (0.85 + 0.45 * ((r - 105.0) / 185.0)) * (0.70 + 0.30 * edge_taper)
        h = rng.uniform(21.0, 36.0) * dist_scale
        lean_x = rng.uniform(-2.2, 2.2)
        lean_y = rng.uniform(-1.8, 1.8)
        s_x = rng.uniform(-1.0, 1.0)

        segs = 9
        rings = 6
        ring_verts = []

        def tpt(tv):
            px = bx + lean_x * (tv ** 1.6) + s_x * math.sin(tv * math.pi)
            py = by + lean_y * (tv ** 1.6)
            pz = -0.3 + h * tv
            return Vector((px, py, pz))

        for s in range(segs + 1):
            tv = s / segs
            p = tpt(tv)
            rad = (0.38 * (1.0 - 0.45 * tv)) * dist_scale
            rv = []
            for k in range(rings):
                ka = (k / rings) * math.tau
                rv.append(bm.verts.new((p.x + math.cos(ka) * rad, p.y + math.sin(ka) * rad, p.z)))
            ring_verts.append(rv)

        for s in range(segs):
            for k in range(rings):
                k2 = (k + 1) % rings
                f = bm.faces.new((ring_verts[s][k], ring_verts[s][k2], ring_verts[s + 1][k2], ring_verts[s + 1][k]))
                f.smooth = True
                f.material_index = 0

        crown = tpt(1.0)
        frond_len = rng.uniform(3.2, 4.4) * dist_scale
        for fi in range(16):
            tier = fi % 3
            pitch = [0.78, 0.28, -0.18][tier]
            droop = [0.90, 1.65, 2.40][tier]
            fang = (fi / 16.0) * math.tau + rng.uniform(-0.15, 0.15)
            dx, dy = math.cos(fang), math.sin(fang)
            sx, sy = -dy, dx

            n_fseg = 4
            rows = []
            for ls in range(n_fseg + 1):
                ft = ls / n_fseg
                d = frond_len * ft
                fz = math.sin(pitch) * d - droop * (ft ** 2.1)
                c = Vector((crown.x + dx * d, crown.y + dy * d, crown.z + fz))
                hw = frond_len * 0.34 * (0.12 + 0.95 * math.sin(ft * math.pi * 0.82))
                cup = -0.22 * hw
                rows.append((
                    bm.verts.new((c.x - sx * hw, c.y - sy * hw, c.z + cup)),
                    bm.verts.new((c.x, c.y, c.z + 0.08 * hw)),
                    bm.verts.new((c.x + sx * hw, c.y + sy * hw, c.z + cup)),
                ))
            for ls in range(n_fseg):
                l0, m0, r0 = rows[ls]
                l1, m1, r1 = rows[ls + 1]
                for tri in [(l0, m0, m1, l1), (m0, r0, r1, m1)]:
                    f = bm.faces.new(tri)
                    f.smooth = True
                    f.material_index = 1

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


def build_sunset_clouds():
    """
    Continuous closed-zenith coastal sunset cloud ceiling canopy (zero zenith ring!)
    catching warm peach-coral sunlight from the setting Pacific sun.
    """
    mesh = bpy.data.meshes.new("Pacific_Sunset_Clouds")
    obj = bpy.data.objects.new("Pacific_Sunset_Clouds", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    zenith_v = bm.verts.new((0.0, 0.0, 820.0))
    n_rad = 22
    n_ang = 72
    rings = []
    for ir in range(1, n_rad + 1):
        t = ir / n_rad
        r = 5800.0 * (t ** 1.65)
        z = 820.0 * (1.0 - 0.56 * (t ** 1.55))
        row = []
        for ia in range(n_ang):
            a = (ia / n_ang) * math.tau
            row.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
        rings.append(row)

    for ia in range(n_ang):
        ia2 = (ia + 1) % n_ang
        f = bm.faces.new((zenith_v, rings[0][ia], rings[0][ia2]))
        f.smooth = True
    for ir in range(n_rad - 1):
        for ia in range(n_ang):
            ia2 = (ia + 1) % n_ang
            f = bm.faces.new((rings[ir][ia], rings[ir][ia2], rings[ir + 1][ia2], rings[ir + 1][ia]))
            f.smooth = True

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    mat = bpy.data.materials.new("Sunset_Clouds_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.00055, 0.00125, 0.001)
    mapping.inputs["Rotation"].default_value = (0.0, 0.0, 0.42)
    nt.links.new(tc.outputs["Object"], mapping.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 1.8
    noise.inputs["Detail"].default_value = 8.0
    noise.inputs["Roughness"].default_value = 0.60
    noise.inputs["Distortion"].default_value = 0.55
    nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

    alpha_ramp = nt.nodes.new("ShaderNodeValToRGB")
    alpha_ramp.color_ramp.elements[0].position = 0.50
    alpha_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    alpha_ramp.color_ramp.elements[1].position = 0.78
    alpha_ramp.color_ramp.elements[1].color = (0.68, 0.68, 0.68, 1.0)
    nt.links.new(noise.outputs["Fac"], alpha_ramp.inputs["Fac"])

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.98, 0.78, 0.70, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.95
    bsdf.inputs["Emission Color"].default_value = (0.98, 0.58, 0.44, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 0.34

    transp = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix_sh = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(alpha_ramp.outputs["Color"], mix_sh.inputs["Fac"])
    nt.links.new(transp.outputs["BSDF"], mix_sh.inputs[1])
    nt.links.new(bsdf.outputs["BSDF"], mix_sh.inputs[2])
    nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    obj.data.materials.append(mat)
    obj.visible_shadow = False
    return obj


def setup_camera(scene):
    cam_d = bpy.data.cameras.new("Pacifica_SkyCam_360")
    cam_d.type = "PANO"
    cam_d.panorama_type = "EQUIRECTANGULAR"
    cam_d.clip_start = 0.1
    cam_d.clip_end = 15000.0
    cam = bpy.data.objects.new("Pacifica_SkyCam_360", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.location = (0.0, 0.0, 2.2)
    cam.rotation_euler = Matrix(((0, 0, -1), (-1, 0, 0), (0, 1, 0))).to_euler()
    return cam


def main():
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    configure_cycles(scene)
    build_world_and_lighting(scene)
    build_pacific_ocean_and_coastal_ground()

    # 3 majestic layered California mountain ranges spanning inland (-Z) horizon cleanly to coastal headlands
    build_mountain_range(
        "San_Gabriel_Far_Mountains",
        r_inner=2550.0, r_outer=3750.0, ang_min_deg=0.0, ang_max_deg=180.0,
        max_h=940.0, seed=101,
        color_dark=(0.20, 0.16, 0.28), color_lit=(0.42, 0.29, 0.36),
        haze_col=(0.66, 0.46, 0.56, 1.0), haze_strength=0.72, haze_dist=3100.0,
    )
    build_mountain_range(
        "Santa_Monica_Mountains",
        r_inner=1380.0, r_outer=2200.0, ang_min_deg=-1.0, ang_max_deg=181.0,
        max_h=510.0, seed=202,
        color_dark=(0.14, 0.11, 0.13), color_lit=(0.35, 0.24, 0.21),
        haze_col=(0.62, 0.42, 0.46, 1.0), haze_strength=0.52, haze_dist=2400.0,
    )
    build_mountain_range(
        "Hollywood_Coastal_Foothills",
        r_inner=980.0, r_outer=1450.0, ang_min_deg=6.0, ang_max_deg=174.0,
        max_h=205.0, seed=303,
        color_dark=(0.12, 0.10, 0.10), color_lit=(0.28, 0.20, 0.16),
        haze_col=(0.60, 0.40, 0.44, 1.0), haze_strength=0.40, haze_dist=2100.0,
    )

    build_la_skyline_and_coastal_city()
    build_giant_city_palms()
    build_sunset_clouds()
    setup_camera(scene)

    scene.render.resolution_x = RES_X
    scene.render.resolution_y = RES_Y
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = JPEG_QUALITY
    scene.render.filepath = OUTPUT_JPG

    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Base Contrast"
    scene.view_settings.exposure = 0.0

    os.makedirs(os.path.dirname(OUTPUT_JPG), exist_ok=True)
    bpy.ops.render.render(write_still=True)

    size_kb = os.path.getsize(OUTPUT_JPG) / 1024.0
    print(f"Rendered 360 California Skybox -> {OUTPUT_JPG} ({RES_X}x{RES_Y}, {size_kb:.1f} KB) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
