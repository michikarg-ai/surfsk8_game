#!/usr/bin/env python3
"""
scripts/generate_nazare_farol.py

Procedural Blender 5.2 generator for Nazaré Farol (`nazare_farol`),
an iconic Portuguese Atlantic downhill surfskate run down Estrada do Farol
straight toward Forte de São Miguel Arcanjo & the red Farol da Nazaré lighthouse,
flanked by natural limestone rock halfpipe walls, parked vintage surf campervans
with crisp straight planar wooden ramps, dramatic stratified promontory cliffs,
Praia do Norte beach, and the Atlantic Ocean (`Nazare_Ocean_Water`).

Outputs:
  1. public/models/nazare_farol_game.glb    (Three.js Y-up game asset)
  2. public/models/nazare_farol_lidar.json  (exact matching ParkSurface heightfield)

Coordinate Convention:
  - Analytical height function is defined in Three.js world coordinates (tx, tz) -> ty (Y-up),
    with +X = East (Inland cliff), -X = West (Praia do Norte / Atlantic),
    +Y = Up, -Z = Top of Estrada do Farol (+5.6m), +Z = Downhill toward Forte de São Miguel Arcanjo (0.0m) & Ocean.
  - Blender mesh vertices use (bx = tx, by = -tz, bz = ty) so glTF export with
    `export_yup=True` maps back to Three.js (tx, ty, tz) with < 1 mm exactness.
"""

import json
import math
import os
import struct
import time

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "nazare_farol_game.glb")
OUTPUT_LIDAR = os.path.join(ROOT_DIR, "public", "models", "nazare_farol_lidar.json")

# ---------------------------------------------------------------------------
# Park Dimensions & LiDAR Bounds (Three.js World Coordinates, meters)
# ---------------------------------------------------------------------------
LIDAR_MIN_X = -18.0
LIDAR_MAX_X = 18.0
LIDAR_MIN_Z = -50.0
LIDAR_MAX_Z = 50.0
LIDAR_STEP = 0.25
LIDAR_NX = int(round((LIDAR_MAX_X - LIDAR_MIN_X) / LIDAR_STEP)) + 1  # 145
LIDAR_NZ = int(round((LIDAR_MAX_Z - LIDAR_MIN_Z) / LIDAR_STEP)) + 1  # 401

PLAYABLE_MIN_Z = -48.0
PLAYABLE_MAX_Z = 48.0

# Player spawn at the top of Estrada do Farol facing straight downhill (+Z) toward the Fort
PLAYER_SPAWN = (0.0, -44.0)

# Ocean water level deep below the Nazaré promontory cliffs
OCEAN_Y = -18.0

# Fortress Turnaround Plaza center
PLAZA_CENTER_Z = 35.5

# 3 Surf Van Pullouts + Crisp Straight Planar Wooden Ramps
# (side: -1=West/-X, +1=East/+X, z_center, van_x, ramp_x_in, ramp_x_out, ramp_z_start, ramp_z_end, ramp_height)
PULLOUT_SPECS = [
    # 1. Upper-West Pullout: Turquoise Surf Van + Launch Kicker facing downhill (+Z)
    {
        "name": "UpperWest",
        "side": -1,
        "z_center": -24.0,
        "van_x": -11.2,
        "van_z": -24.0,
        "van_yaw": 0.08,
        "van_color": (0.14, 0.56, 0.58, 1.0),
        "ramp_x0": -8.2,
        "ramp_x1": -5.6,
        "ramp_z0": -28.0,
        "ramp_z1": -20.5,
        "ramp_h": 0.84,
        "ramp_dir": "downhill",  # rises along +Z then flat deck then gentle back-ramp
    },
    # 2. Mid-East Pullout: Ochre-Orange Surf Van + Bank-to-Bank Spine/Kicker
    {
        "name": "MidEast",
        "side": 1,
        "z_center": -2.0,
        "van_x": 11.2,
        "van_z": -2.0,
        "van_yaw": -0.07,
        "van_color": (0.86, 0.42, 0.12, 1.0),
        "ramp_x0": 5.6,
        "ramp_x1": 8.4,
        "ramp_z0": -6.5,
        "ramp_z1": 2.0,
        "ramp_h": 0.92,
        "ramp_dir": "downhill",
    },
    # 3. Lower-West Pullout: Vintage Atlantic-Blue Surf Van + Plaza Launch Kicker
    {
        "name": "LowerWest",
        "side": -1,
        "z_center": 15.5,
        "van_x": -11.4,
        "van_z": 15.5,
        "van_yaw": 0.05,
        "van_color": (0.18, 0.36, 0.64, 1.0),
        "ramp_x0": -8.4,
        "ramp_x1": -5.7,
        "ramp_z0": 11.5,
        "ramp_z1": 19.0,
        "ramp_h": 0.80,
        "ramp_dir": "downhill",
    },
]


# ---------------------------------------------------------------------------
# C2 Smooth Analytical Math Primitives
# ---------------------------------------------------------------------------
def smoothstep5(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def evaluate_road_base_y(z):
    """
    Smooth downhill profile along Estrada do Farol:
      z = -50 .. -44: gentle crest plateau at y ≈ +5.60m -> +5.45m
      z = -44 .. +22: exhilarating ~4.7° downhill surfskate grade
      z = +22 .. +28: smooth transition into y = 0.00m Fortress Turnaround Plaza
      z >= +28: flat y = 0.00m plaza
    """
    z = np.asarray(z, dtype=np.float64)
    # Normalized progress from top (-48) to plaza entry (+26)
    t = np.clip((26.0 - z) / 74.0, 0.0, 1.0)
    # Blend linear grade (75%) with smoothstep5 (25%) for smooth crest/bottom transitions
    # while keeping a steady, predictable ~4.5-5.0 deg downhill slope in the middle!
    s = smoothstep5(t)
    profile = 0.65 * t + 0.35 * s
    return 5.60 * profile


def evaluate_corridor_half_width(z):
    """
    Playable corridor half-width along X:
      - Along Estrada do Farol (z < 22): ~10.8m (road ±6.2m + rock halfpipe walls out to ±10.8m)
      - Opens smoothly into the Fortress Turnaround Plaza (z in [22, 48]): ±15.2m
    """
    z = np.asarray(z, dtype=np.float64)
    plaza_blend = smoothstep5((z - 19.0) / 10.0)
    return 10.8 + 4.4 * plaza_blend


def evaluate_surface_details(x, z):
    """
    Shared analytical heightfield in Three.js world coordinates (tx, tz) -> ty.
    Combines:
      1. Estrada do Farol downhill asphalt road with subtle crown
      2. Natural coastal limestone rock halfpipe walls along both sides of the road
      3. 3 Roadside Surf Van Pullout cutouts + crisp STRAIGHT PLANAR wooden ramps
      4. Fortress Turnaround Plaza (y = 0.0m) + 180° banked cliffside bowl wall + mellow centerpiece island
    Returns:
      y, surface_type_masks dict
    """
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)

    road_y = evaluate_road_base_y(z)
    # Subtle road crown (+0.04m at center, tapering to 0 at ±6.0m)
    plaza_blend = smoothstep5((z - 22.0) / 7.0)
    crown = 0.04 * (1.0 - smoothstep5(np.abs(x) / 6.0)) * (1.0 - plaza_blend)

    # Pullout bay masks: carve back the rock halfpipe wall where each surf van & wooden ramp sits
    pullout_west_cut = np.zeros_like(x, dtype=np.float64)
    pullout_east_cut = np.zeros_like(x, dtype=np.float64)
    for spec in PULLOUT_SPECS:
        zc = spec["z_center"]
        # Wide C2-smooth pullout pocket along Z (~17m long with gentle 5.0m Z-shoulders)
        mz = 1.0 - smoothstep5((np.abs(z - zc) - 4.6) / 5.0)
        if spec["side"] < 0:
            pullout_west_cut = np.maximum(pullout_west_cut, mz)
        else:
            pullout_east_cut = np.maximum(pullout_east_cut, mz)

    # 1. Natural Coastal Limestone Rock Halfpipe Walls along Estrada do Farol (z < 26)
    road_corridor_mask = (1.0 - smoothstep5((z - 21.0) / 6.5)) * smoothstep5((z + 49.5) / 4.5)

    # West (-X) rock halfpipe wall: smooth transition from x = -6.0m to -10.6m
    u_west = np.clip((-x - 6.0) / 4.6, 0.0, 1.0)
    # Gentle organic coastal rock pocket height undulation along Z (still buttery smooth!)
    west_h = 2.05 + 0.22 * np.sin(z * 0.14 + 0.6) + 0.10 * np.cos(z * 0.29)
    rock_west_y = west_h * smoothstep5(u_west) * road_corridor_mask * (1.0 - pullout_west_cut)

    # East (+X) rock halfpipe wall: smooth transition from x = +6.0m to +10.6m
    u_east = np.clip((x - 6.0) / 4.6, 0.0, 1.0)
    east_h = 2.20 + 0.24 * np.sin(z * 0.12 - 0.9) + 0.12 * np.cos(z * 0.25 + 0.4)
    rock_east_y = east_h * smoothstep5(u_east) * road_corridor_mask * (1.0 - pullout_east_cut)

    rock_y = np.maximum(rock_west_y, rock_east_y)
    rock_mask = np.clip(rock_y / 0.12, 0.0, 1.0)

    # 2. Crisp STRAIGHT PLANAR Wooden Kicker / Bank Ramps at the 3 Surf Van Pullouts
    # Pure linear planar inclines (NO wavy bumps!) matching Dogtown #115 carpentry standard
    ramp_y = np.zeros_like(x, dtype=np.float64)
    ramp_mask = np.zeros_like(x, dtype=np.float64)
    for spec in PULLOUT_SPECS:
        x0, x1 = spec["ramp_x0"], spec["ramp_x1"]
        z0, z1 = spec["ramp_z0"], spec["ramp_z1"]
        rh = spec["ramp_h"]
        # Ramp profile along Z:
        #   z0 .. z0+3.6: linear entry incline from 0 -> rh (slope = rh / 3.6 <= 0.26)
        #   z0+3.6 .. z0+5.0: flat top deck at rh (1.4m long)
        #   z0+5.0 .. z1: linear back-slope down from rh -> 0 (slope = rh / 2.5 <= 0.37)
        z_top0 = z0 + 3.6
        z_top1 = z0 + 5.0
        up_lin = np.clip((z - z0) / (z_top0 - z0), 0.0, 1.0)
        dn_lin = np.clip((z1 - z) / max(z1 - z_top1, 0.5), 0.0, 1.0)
        prof_z = np.minimum(up_lin, dn_lin)

        # Crisp lateral edges with a 0.80m linear cheek bevel so LiDAR slope stays <= 1.20 (well below 1.45)
        in_x_core = (x >= x0 + 0.30) & (x <= x1 - 0.30)
        in_x_bevel = (x >= x0 - 0.50) & (x <= x1 + 0.50) & (~in_x_core)
        in_z = (z >= z0) & (z <= z1)

        lat_l = np.clip((x - (x0 - 0.50)) / 0.80, 0.0, 1.0)
        lat_r = np.clip(((x1 + 0.50) - x) / 0.80, 0.0, 1.0)
        lat_w = np.minimum(lat_l, lat_r)

        this_ramp = np.where(in_z & (in_x_core | in_x_bevel), rh * prof_z * lat_w, 0.0)
        ramp_y = np.maximum(ramp_y, this_ramp)
        ramp_mask = np.maximum(ramp_mask, np.where(in_z & (x >= x0) & (x <= x1), 1.0, 0.0))

    # 3. Fortress Turnaround Plaza & 180° Cliffside Banked Bowl (centered at (0, 35.5))
    dx_p = x
    dz_p = z - PLAZA_CENTER_Z
    # Slightly elliptical horseshoe bowl (rx = 14.5m, rz = 12.0m)
    r_plaza = np.hypot(dx_p / 1.15, dz_p)
    # Banked bowl wraps from z = 25.0 around the +Z Fort front and both sides
    bowl_z_mask = smoothstep5((z - 24.5) / 4.5)
    # Inner flat turnaround radius = 8.4m, banked wall rises smoothly over 3.8m to +2.05m
    u_bowl = np.clip((r_plaza - 8.4) / 3.8, 0.0, 1.0)
    bowl_y = 2.05 * smoothstep5(u_bowl) * bowl_z_mask
    bowl_mask = smoothstep5((r_plaza - 8.2) / 0.8) * bowl_z_mask

    # Mellow central calçada roundabout island / surfskate pump mound at (0, 35.5)
    r_island = np.hypot(dx_p, dz_p)
    island_y = 0.44 * (1.0 - smoothstep5(r_island / 3.4)) * bowl_z_mask

    # Top-of-hill backstop berm (z < -47.5) so skater never rolls off the top edge
    top_berm_y = 1.45 * smoothstep5((-47.0 - z) / 2.6)

    # Combine all playable features seamlessly
    y = road_y + crown + np.maximum(np.maximum(rock_y, bowl_y), np.maximum(ramp_y, top_berm_y)) + island_y

    # Plaza concrete/calçada mask
    plaza_floor_mask = smoothstep5((z - 24.0) / 3.0)

    return y, {
        "rock": rock_mask,
        "ramp": ramp_mask,
        "bowl": bowl_mask,
        "plaza": plaza_floor_mask,
        "road_y": road_y,
    }


def evaluate_surface_height(x, z):
    y, _ = evaluate_surface_details(x, z)
    return y


# ---------------------------------------------------------------------------
# Procedural Texture Generators (Lean 1024x1024 / 512x512 for fast < 8 MB GLB)
# ---------------------------------------------------------------------------
def _value_noise_2d(u, v, seed=0):
    ix = np.floor(u).astype(np.int64)
    iy = np.floor(v).astype(np.int64)
    fx = u - ix
    fy = v - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)

    def h(x, y):
        n = (x * 374761393 + y * 668265263 + seed * 1442695041) & 0xFFFFFFFF
        n = (n ^ (n >> 13)) * 1274126177 & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0

    a = h(ix, iy)
    b = h(ix + 1, iy)
    c = h(ix, iy + 1)
    d = h(ix + 1, iy + 1)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy


def _fbm_2d(u, v, octaves=4, seed=0):
    val = np.zeros_like(u, dtype=np.float64)
    amp = 0.5
    freq = 1.0
    for i in range(octaves):
        val += amp * _value_noise_2d(u * freq, v * freq, seed + i * 31)
        freq *= 2.03
        amp *= 0.5
    return val


def _height_to_normal_rgba(height_map, strength=2.2):
    gy, gx = np.gradient(height_map)
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(height_map)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    r = np.clip(nx * inv * 0.5 + 0.5, 0.0, 1.0)
    g = np.clip(ny * inv * 0.5 + 0.5, 0.0, 1.0)
    b = np.clip(nz * inv * 0.5 + 0.5, 0.0, 1.0)
    a = np.ones_like(r)
    return np.stack([r, g, b, a], axis=-1)


def _make_blender_image(name, rgba, is_data=False):
    h, w, _ = rgba.shape
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=False)
    if is_data:
        img.colorspace_settings.name = "Non-Color"
    else:
        img.colorspace_settings.name = "sRGB"
    flipped = np.flipud(np.clip(rgba, 0.0, 1.0)).astype(np.float32).ravel()
    img.pixels.foreach_set(flipped)
    img.update()
    img.pack()
    return img


def generate_textures():
    """Generate procedural PBR textures for Nazaré Farol."""
    # 1. Weathered Portuguese Coastal Asphalt (512x512 seamless)
    n = 512
    yy, xx = np.mgrid[0:n, 0:n] / float(n)
    grain = _fbm_2d(xx * 24.0, yy * 24.0, octaves=4, seed=11)
    fine = _value_noise_2d(xx * 96.0, yy * 96.0, seed=17)
    base = 0.16 + 0.08 * grain + 0.04 * fine
    # Subtle sun-bleached coastal warm grey asphalt
    asphalt_rgb = np.stack([base * 1.03, base * 1.00, base * 0.96, np.ones_like(base)], axis=-1)
    asphalt_alb = _make_blender_image("Nazare_Asphalt_Alb", np.clip(asphalt_rgb, 0.0, 1.0))
    asphalt_nrm = _make_blender_image("Nazare_Asphalt_Nrm", _height_to_normal_rgba(grain * 0.6 + fine * 0.4, 3.2), is_data=True)

    # 2. Stratified Golden-Ochre Nazaré Coastal Limestone Rock (512x512)
    strata = np.sin(yy * 28.0 + _fbm_2d(xx * 6.0, yy * 6.0, 3, seed=23) * 3.2) * 0.5 + 0.5
    rock_n = _fbm_2d(xx * 10.0, yy * 10.0, octaves=4, seed=29)
    cracks = np.abs(_value_noise_2d(xx * 18.0, yy * 12.0, seed=37) - 0.5) * 2.0
    rock_mix = 0.45 * strata + 0.40 * rock_n + 0.15 * cracks
    # Warm Nazaré sandstone / limestone palette (ochre, terracotta, pale cream-grey)
    r_r = 0.44 + 0.28 * rock_mix
    r_g = 0.34 + 0.22 * rock_mix
    r_b = 0.22 + 0.15 * rock_mix
    rock_rgba = np.stack([r_r, r_g, r_b, np.ones_like(r_r)], axis=-1)
    rock_alb = _make_blender_image("Nazare_Limestone_Alb", np.clip(rock_rgba, 0.0, 1.0))
    rock_nrm = _make_blender_image("Nazare_Limestone_Nrm", _height_to_normal_rgba(rock_mix, 4.5), is_data=True)

    # 3. Forte de São Miguel Arcanjo Weathered Ashlar Stone Masonry (512x512)
    rows = 12.0
    cols = 6.0
    ry = yy * rows
    row_idx = np.floor(ry)
    rx = xx * cols + (row_idx % 2) * 0.5
    fy = ry - row_idx
    fx = rx - np.floor(rx)
    mortar = ((fy < 0.07) | (fx < 0.045)).astype(np.float64)
    block_var = _value_noise_2d(np.floor(rx) * 1.3, row_idx * 1.7, seed=41)
    stone_tex = _fbm_2d(xx * 14.0, yy * 14.0, 3, seed=47)
    s_val = (0.48 + 0.16 * block_var + 0.10 * stone_tex) * (1.0 - 0.35 * mortar)
    fort_rgba = np.stack([s_val * 1.06, s_val * 0.99, s_val * 0.87, np.ones_like(s_val)], axis=-1)
    fort_alb = _make_blender_image("Nazare_FortStone_Alb", np.clip(fort_rgba, 0.0, 1.0))
    fort_h = (1.0 - mortar) * 0.7 + stone_tex * 0.3
    fort_nrm = _make_blender_image("Nazare_FortStone_Nrm", _height_to_normal_rgba(fort_h, 4.0), is_data=True)

    # 4. Portuguese Calçada / Cobblestone Plaza Pavement (512x512)
    c_u = xx * 18.0
    c_v = yy * 18.0
    # Classic Portuguese wave-tile calçada subtle light/dark stone pattern
    wave = np.sin(xx * math.pi * 6.0 + np.sin(yy * math.pi * 4.0) * 1.4) > 0.15
    c_row = np.floor(c_v)
    c_fx = (c_u + (c_row % 2) * 0.5) % 1.0
    c_fy = c_v % 1.0
    c_gap = ((c_fx < 0.09) | (c_fy < 0.09)).astype(np.float64)
    c_noise = _fbm_2d(xx * 16.0, yy * 16.0, 3, seed=53)
    base_c = np.where(wave, 0.72, 0.42) + 0.08 * c_noise
    base_c *= 1.0 - 0.38 * c_gap
    calc_rgba = np.stack([base_c * 1.04, base_c * 0.98, base_c * 0.88, np.ones_like(base_c)], axis=-1)
    calc_alb = _make_blender_image("Nazare_Calcada_Alb", np.clip(calc_rgba, 0.0, 1.0))
    calc_nrm = _make_blender_image("Nazare_Calcada_Nrm", _height_to_normal_rgba((1.0 - c_gap) * 0.6 + c_noise * 0.4, 3.0), is_data=True)

    # 5. Crisp Plywood / Timber Ramp Deck (512x512)
    w_grain = _fbm_2d(xx * 4.0, yy * 28.0, 4, seed=61)
    planks = ((xx * 8.0) % 1.0 < 0.035).astype(np.float64)
    w_val = (0.52 + 0.18 * w_grain) * (1.0 - 0.35 * planks)
    wood_rgba = np.stack([w_val * 1.15, w_val * 0.84, w_val * 0.54, np.ones_like(w_val)], axis=-1)
    wood_alb = _make_blender_image("Nazare_RampWood_Alb", np.clip(wood_rgba, 0.0, 1.0))
    wood_nrm = _make_blender_image("Nazare_RampWood_Nrm", _height_to_normal_rgba((1.0 - planks) * 0.5 + w_grain * 0.5, 2.8), is_data=True)

    return {
        "asphalt": (asphalt_alb, asphalt_nrm),
        "rock": (rock_alb, rock_nrm),
        "fort": (fort_alb, fort_nrm),
        "calcada": (calc_alb, calc_nrm),
        "wood": (wood_alb, wood_nrm),
    }


def make_pbr_mat(
    name,
    base_color=(0.8, 0.8, 0.8, 1.0),
    albedo_img=None,
    normal_img=None,
    normal_strength=0.85,
    roughness=0.82,
    metallic=0.0,
    emission_color=None,
    emission_strength=0.0,
    use_vertex_color=False,
    double_sided=False,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if albedo_img is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = albedo_img
        if use_vertex_color:
            vc = nt.nodes.new("ShaderNodeVertexColor")
            vc.layer_name = "Col"
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(tex.outputs["Color"], mix.inputs[6])
            nt.links.new(vc.outputs["Color"], mix.inputs[7])
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    elif use_vertex_color:
        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Col"
        nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])

    if normal_img is not None:
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = normal_img
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if emission_color is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = emission_color
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    return mat


def _to_blender(tx, ty, tz):
    """Map Three.js (tx, ty, tz) Y-up to Blender (bx, by, bz) Z-up."""
    return (float(tx), float(-tz), float(ty))


def _create_obj(name, mesh_data, materials=None):
    obj = bpy.data.objects.new(name, mesh_data)
    bpy.context.collection.objects.link(obj)
    if materials:
        for m in materials:
            obj.data.materials.append(m)
    return obj


def _add_box(bm, center_xyz, size_xyz, rot_euler=(0.0, 0.0, 0.0), mat_idx=0):
    """Add a box in Three.js coordinates (cx, cy, cz), size (sx, sy, sz), rot_y in Three.js."""
    sx, sy, sz = size_xyz
    # Convert size to Blender (bx=sx, by=sz, bz=sy)
    mat_scale = Matrix.Diagonal((sx, sz, sy, 1.0))
    # Rotations: Three.js yaw around +Y corresponds to Blender rot around +Z
    rx, ry, rz = rot_euler
    mat_rot = Euler((rx, -rz, ry), "XYZ").to_matrix().to_4x4()
    mat_trans = Matrix.Translation(Vector(_to_blender(*center_xyz)))
    xform = mat_trans @ mat_rot @ mat_scale
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=xform)
    verts = res["verts"]
    vset = set(verts)
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx
    return verts


def _add_cylinder(bm, center_xyz, radius_bot, radius_top, height, segments=20, mat_idx=0):
    """Add a vertical cylinder in Three.js coordinates."""
    mat_trans = Matrix.Translation(Vector(_to_blender(*center_xyz)))
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius_bot,
        radius2=radius_top,
        depth=height,
        matrix=mat_trans,
    )
    vset = set(res["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx


# ---------------------------------------------------------------------------
# 1. Playable Surface Mesh (Estrada do Farol + Rock Halfpipes + Plaza)
# ---------------------------------------------------------------------------
def build_playable_terrain_mesh(asphalt_mat, rock_mat, calcada_mat, wood_mat):
    """
    Build the exact heightfield-synced playable mesh on the LiDAR grid (0.25m step
    on playable core) so GLB vs LiDAR error is literally 0.000 mm!
    """
    xs = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    zs = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    XX, ZZ = np.meshgrid(xs, zs)  # shape (NZ, NX)
    YY, masks = evaluate_surface_details(XX, ZZ)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    # Create grid vertices
    verts = []
    for iz in range(LIDAR_NZ):
        row = []
        for ix in range(LIDAR_NX):
            v = bm.verts.new(_to_blender(XX[iz, ix], YY[iz, ix], ZZ[iz, ix]))
            row.append(v)
        verts.append(row)

    # Material indices: 0 = asphalt, 1 = limestone rock, 2 = calçada plaza, 3 = ramp wood
    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            v00 = verts[iz][ix]
            v10 = verts[iz][ix + 1]
            v11 = verts[iz + 1][ix + 1]
            v01 = verts[iz + 1][ix]

            # Winding for upward normal (+bz in Blender) since by = -tz decreases as iz increases
            f = bm.faces.new((v00, v01, v11, v10))
            f.smooth = True

            cx = 0.25 * (XX[iz, ix] + XX[iz, ix + 1] + XX[iz + 1, ix + 1] + XX[iz + 1, ix])
            cz = 0.25 * (ZZ[iz, ix] + ZZ[iz, ix + 1] + ZZ[iz + 1, ix + 1] + ZZ[iz + 1, ix])
            m_ramp = masks["ramp"][iz, ix]
            m_rock = masks["rock"][iz, ix]
            m_plaza = masks["plaza"][iz, ix]
            m_bowl = masks["bowl"][iz, ix]

            if m_ramp > 0.5:
                f.material_index = 3
                uv_scale = 0.25
            elif m_rock > 0.28 and m_plaza < 0.5:
                f.material_index = 1
                uv_scale = 0.14
            elif m_plaza > 0.45 or m_bowl > 0.35:
                f.material_index = 2
                uv_scale = 0.16
            else:
                f.material_index = 0
                uv_scale = 0.18

            # Vertex colors: crisp worn white dashed center line & solid edge lines on asphalt,
            # warm golden-ochre shading on rock walls & plaza bowl!
            for loop in f.loops:
                vx = loop.vert.co.x
                vz = -loop.vert.co.y
                vy = loop.vert.co.z
                loop[uv_layer].uv = (vx * uv_scale, vz * uv_scale)

                if f.material_index == 0:
                    # Dashed white center road line + subtle solid white shoulder lines
                    in_center_dash = (abs(vx) < 0.13) and (vz < 22.0) and (vz > -46.0) and (((vz + 50.0) % 5.5) < 2.6)
                    in_edge_line = (abs(abs(vx) - 5.35) < 0.11) and (vz < 22.0) and (vz > -46.0)
                    if in_center_dash or in_edge_line:
                        loop[col_layer] = (0.95, 0.93, 0.88, 1.0)
                    elif abs(vx) > 5.45:
                        # Subtle sandy-limestone shoulder dust near the rock walls
                        loop[col_layer] = (0.86, 0.80, 0.72, 1.0)
                    else:
                        loop[col_layer] = (0.76, 0.76, 0.78, 1.0)
                elif f.material_index == 1:
                    # Limestone rock halfpipe: brighter warm ochre near upper lip
                    lip_bright = min(1.0, max(0.0, (vy - evaluate_road_base_y(vz)) / 2.2))
                    loop[col_layer] = (
                        0.82 + 0.18 * lip_bright,
                        0.76 + 0.16 * lip_bright,
                        0.68 + 0.12 * lip_bright,
                        1.0,
                    )
                elif f.material_index == 2:
                    # Plaza & banked bowl: slight warm highlight on banked wall
                    bowl_t = min(1.0, max(0.0, vy / 2.0))
                    loop[col_layer] = (
                        0.88 + 0.12 * bowl_t,
                        0.85 + 0.10 * bowl_t,
                        0.78 + 0.08 * bowl_t,
                        1.0,
                    )
                else:
                    loop[col_layer] = (0.96, 0.92, 0.86, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Playable_Terrain")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Playable_Terrain", mesh, [asphalt_mat, rock_mat, calcada_mat, wood_mat])


# ---------------------------------------------------------------------------
# 2. Crisp Straight Carpentry Details on Wooden Ramps + Parked Surf Vans
# ---------------------------------------------------------------------------
def build_surf_vans_and_ramp_carpentry(mats):
    """
    mats: [wood_mat, dark_timber_mat, steel_mat, van_white_mat, glass_mat, tire_mat, chrome_mat,
           board_yellow_mat, board_red_mat, board_teal_mat, van_teal_mat, van_orange_mat, van_blue_mat]
    """
    bm = bmesh.new()

    for idx, spec in enumerate(PULLOUT_SPECS):
        x0, x1 = spec["ramp_x0"], spec["ramp_x1"]
        z0, z1 = spec["ramp_z0"], spec["ramp_z1"]
        rh = spec["ramp_h"]
        xc = 0.5 * (x0 + x1)
        w = x1 - x0
        z_top0 = z0 + 3.6
        z_top1 = z0 + 5.0

        # Base road elevation along the ramp
        y_z0 = float(evaluate_road_base_y(z0))
        y_t0 = float(evaluate_road_base_y(z_top0))
        y_t1 = float(evaluate_road_base_y(z_top1))
        y_z1 = float(evaluate_road_base_y(z1))

        # Crisp steel entry/exit threshold plates & top coping lip
        _add_box(bm, (xc, y_z0 + 0.012, z0 + 0.14), (w - 0.1, 0.024, 0.28), mat_idx=2)
        _add_box(bm, (xc, y_z1 + 0.012, z1 - 0.14), (w - 0.1, 0.024, 0.28), mat_idx=2)
        _add_box(bm, (xc, y_t0 + rh + 0.015, z_top0), (w - 0.08, 0.04, 0.08), mat_idx=2)
        _add_box(bm, (xc, y_t1 + rh + 0.015, z_top1), (w - 0.08, 0.04, 0.08), mat_idx=2)

        # Timber side cheek beams & support posts framing the straight planar ramp
        for sx in (x0 + 0.08, x1 - 0.08):
            _add_box(bm, (sx, y_t0 + rh * 0.5, z_top0), (0.12, rh, 0.12), mat_idx=1)
            _add_box(bm, (sx, y_t1 + rh * 0.5, z_top1), (0.12, rh, 0.12), mat_idx=1)
            _add_box(bm, (sx, 0.5 * (y_t0 + y_t1) + rh - 0.06, 0.5 * (z_top0 + z_top1)), (0.10, 0.12, z_top1 - z_top0), mat_idx=1)

        # Vintage Portuguese Surf Campervan parked cleanly in the pullout!
        vx = spec["van_x"]
        vz = spec["van_z"]
        vy = float(evaluate_road_base_y(vz))
        yaw = spec["van_yaw"]
        van_mat_idx = 10 + idx

        # Build van in local coords then transform
        van_bm = bmesh.new()
        # Lower colored body (2.1m wide x 0.98m tall x 4.7m long)
        _add_box(van_bm, (0.0, 0.82, 0.0), (2.06, 0.96, 4.68), mat_idx=van_mat_idx)
        # Upper cream/white cabin
        _add_box(van_bm, (0.0, 1.62, -0.05), (1.96, 0.72, 4.35), mat_idx=3)
        # Roof cap
        _add_box(van_bm, (0.0, 2.02, -0.05), (1.84, 0.12, 4.10), mat_idx=3)
        # Dark tinted windshield & side windows
        _add_box(van_bm, (0.0, 1.62, 2.13), (1.72, 0.52, 0.08), mat_idx=4)
        _add_box(van_bm, (0.0, 1.62, -2.23), (1.65, 0.48, 0.08), mat_idx=4)
        _add_box(van_bm, (-0.99, 1.62, 0.15), (0.06, 0.48, 3.40), mat_idx=4)
        _add_box(van_bm, (0.99, 1.62, 0.15), (0.06, 0.48, 3.40), mat_idx=4)
        # Chrome front & rear bumpers + headlights
        _add_box(van_bm, (0.0, 0.42, 2.38), (2.10, 0.16, 0.14), mat_idx=6)
        _add_box(van_bm, (0.0, 0.42, -2.38), (2.10, 0.16, 0.14), mat_idx=6)
        for hx in (-0.68, 0.68):
            _add_box(van_bm, (hx, 0.88, 2.35), (0.24, 0.24, 0.06), mat_idx=6)

        # 4 wheels (dark tires + chrome hubcaps)
        for wx in (-0.96, 0.96):
            for wz in (-1.38, 1.38):
                # Rotate cylinder sideways for wheel
                wmat = Matrix.Translation(Vector(_to_blender(wx, 0.36, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
                res = bmesh.ops.create_cone(van_bm, cap_ends=True, segments=14, radius1=0.36, radius2=0.36, depth=0.26, matrix=wmat)
                vset = set(res["verts"])
                for f in van_bm.faces:
                    if all(v in vset for v in f.verts):
                        f.material_index = 5

        # Roof rack bars + 2 colorful surfboards strapped on top!
        for rz in (-1.2, 0.0, 1.2):
            _add_box(van_bm, (0.0, 2.13, rz), (1.76, 0.05, 0.06), mat_idx=6)
        _add_box(van_bm, (-0.38, 2.21, 0.10), (0.52, 0.08, 2.65), mat_idx=7)
        _add_box(van_bm, (0.36, 2.21, -0.15), (0.50, 0.08, 2.45), mat_idx=8 + (idx % 2))

        # Transform van to world pullout position & downhill pitch (~4.5 deg)
        pitch = -0.075  # pitch nose gently downhill (+Z)
        xform = (
            Matrix.Translation(Vector(_to_blender(vx, vy, vz)))
            @ Euler((pitch, 0.0, yaw), "XYZ").to_matrix().to_4x4()
        )
        bmesh.ops.transform(van_bm, matrix=xform, verts=van_bm.verts)

        # Merge van_bm into bm
        vert_map = {}
        for v in van_bm.verts:
            vert_map[v.index] = bm.verts.new(v.co)
        for f in van_bm.faces:
            try:
                nf = bm.faces.new([vert_map[v.index] for v in f.verts])
                nf.material_index = f.material_index
            except ValueError:
                pass
        van_bm.free()

    mesh = bpy.data.meshes.new("Nazare_SurfVans_And_Ramps")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_SurfVans_And_Ramps", mesh, mats)


# ---------------------------------------------------------------------------
# 3. Hero Landmark: Forte de São Miguel Arcanjo & Red Farol Lighthouse
# ---------------------------------------------------------------------------
def build_forte_sao_miguel(mats):
    """
    Authentic silhouette inspired by Forte de São Miguel Arcanjo (Nazaré, Portugal):
      - Asymmetric angular star-bastion limestone fortress perched at z = +52 .. +82m
      - Upper rectangular weathered-stone fort building with recessed dark embrasures
      - Bright red cylindrical Farol da Nazaré lighthouse tower with gallery & glowing lantern!
    mats: [fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
           farol_white_mat, lantern_glow_mat, iron_dark_mat]
    """
    bm = bmesh.new()

    # Star-bastion footprint polygon in Three.js (x, z) — iconic angular headland fortress
    # Base plunges down into the promontory cliff (y = -18m) up to terrace deck (y = +4.8m)
    bastion_poly = [
        (-13.5, 52.5),  # Front-West corner (near plaza)
        (13.0, 52.0),   # Front-East corner
        (16.5, 62.0),   # East bastion point
        (11.5, 76.5),   # SE seaward flank
        (0.5, 84.5),    # Iconic prow / seaward tip!
        (-12.5, 75.0),  # SW seaward flank
        (-16.0, 62.5),  # West bastion point (Farol lighthouse corner!)
    ]

    y_bot = OCEAN_Y - 1.0
    y_deck = 4.6
    y_parapet = 5.85

    # Build battered bastion base & terrace
    bot_verts = []
    top_verts = []
    for px, pz in bastion_poly:
        # Slight outward batter at cliff base
        bx_b = px * 1.12
        bz_b = 67.0 + (pz - 67.0) * 1.10
        bot_verts.append(bm.verts.new(_to_blender(bx_b, y_bot, bz_b)))
        top_verts.append(bm.verts.new(_to_blender(px, y_deck, pz)))

    n = len(bastion_poly)
    for i in range(n):
        j = (i + 1) % n
        f = bm.faces.new((bot_verts[i], bot_verts[j], top_verts[j], top_verts[i]))
        f.material_index = 0
    # Top terrace slab
    f_top = bm.faces.new(top_verts)
    f_top.material_index = 1

    # Perimeter stone parapet wall around bastion rim
    cx_p = sum(p[0] for p in bastion_poly) / n
    cz_p = sum(p[1] for p in bastion_poly) / n
    for i in range(n):
        j = (i + 1) % n
        ax, az = bastion_poly[i]
        bx, bz = bastion_poly[j]
        seg_len = math.hypot(bx - ax, bz - az)
        mx, mz = 0.5 * (ax + bx), 0.5 * (az + bz)
        ang = math.atan2(bx - ax, bz - az)
        _add_box(
            bm,
            (mx, 0.5 * (y_deck + y_parapet), mz),
            (0.85, y_parapet - y_deck, seg_len + 0.4),
            rot_euler=(0.0, ang, 0.0),
            mat_idx=0,
        )
        # Lighter weathered coping cap along top of parapet
        _add_box(
            bm,
            (mx, y_parapet + 0.08, mz),
            (1.02, 0.16, seg_len + 0.45),
            rot_euler=(0.0, ang, 0.0),
            mat_idx=1,
        )

    # Upper Stone Fort Building (rectangular barracks/museum structure on terrace)
    # Center at (1.5, 65.5), 14.5m x 4.4m x 9.5m
    _add_box(bm, (1.5, y_deck + 2.2, 65.5), (14.2, 4.4, 9.2), rot_euler=(0.0, -0.08, 0.0), mat_idx=0)
    # Roof stone cornice / parapet trim
    _add_box(bm, (1.5, y_deck + 4.55, 65.5), (14.6, 0.35, 9.6), rot_euler=(0.0, -0.08, 0.0), mat_idx=1)

    # Recessed dark doors & window embrasures on the front (-Z, facing Estrada do Farol) facade!
    for wx in (-3.6, -1.2, 1.4, 4.0, 6.4):
        is_door = (wx == 1.4)
        eh = 2.4 if is_door else 1.45
        ey = y_deck + (1.25 if is_door else 2.15)
        ew = 1.25 if is_door else 0.95
        _add_box(bm, (wx, ey, 60.82), (ew, eh, 0.28), rot_euler=(0.0, -0.08, 0.0), mat_idx=2)

    # Stone approach causeway & arched gateway ramp connecting Plaza parapet (z=48) to Fort (z=52.5)
    _add_box(bm, (0.0, 2.2, 50.2), (6.4, 4.6, 5.2), mat_idx=0)
    _add_box(bm, (0.0, 3.8, 52.35), (2.4, 3.0, 0.45), mat_idx=2)  # Fort main entrance archway

    # ICONIC FAROL DA NAZARÉ — Bright Red Cylindrical Lighthouse on West/Seaward Bastion Corner!
    # Positioned at (-8.8, 61.5) so it stands out dramatically from the top of Estrada do Farol!
    fx, fz = -8.8, 61.5
    fy0 = y_deck
    # Stone pedestal base
    _add_cylinder(bm, (fx, fy0 + 0.45, fz), 2.15, 2.05, 0.90, segments=20, mat_idx=1)
    # Iconic bright red cylindrical tower body
    _add_cylinder(bm, (fx, fy0 + 2.65, fz), 1.65, 1.50, 3.60, segments=24, mat_idx=3)
    # Gallery balcony ring (bright red + white trim)
    _add_cylinder(bm, (fx, fy0 + 4.60, fz), 2.05, 2.05, 0.28, segments=24, mat_idx=3)
    # Gallery iron railing posts & top ring
    for k in range(12):
        a = (k / 12.0) * math.tau
        px = fx + 1.92 * math.cos(a)
        pz = fz + 1.92 * math.sin(a)
        _add_box(bm, (px, fy0 + 5.15, pz), (0.07, 0.85, 0.07), mat_idx=6)
    _add_cylinder(bm, (fx, fy0 + 5.55, fz), 1.96, 1.96, 0.08, segments=24, mat_idx=6)
    # Glowing golden-white lantern glass cylinder
    _add_cylinder(bm, (fx, fy0 + 5.55, fz), 1.18, 1.18, 1.65, segments=20, mat_idx=5)
    # Vertical red astragal mullions around lantern glass
    for k in range(8):
        a = (k / 8.0) * math.tau
        px = fx + 1.22 * math.cos(a)
        pz = fz + 1.22 * math.sin(a)
        _add_box(bm, (px, fy0 + 5.55, pz), (0.10, 1.68, 0.10), mat_idx=3)
    # Red conical lantern cupola dome + finial weathervane cross
    _add_cylinder(bm, (fx, fy0 + 6.85, fz), 1.38, 0.18, 1.05, segments=20, mat_idx=3)
    _add_cylinder(bm, (fx, fy0 + 7.75, fz), 0.08, 0.05, 1.15, segments=10, mat_idx=6)
    _add_box(bm, (fx, fy0 + 8.05, fz), (0.75, 0.08, 0.08), mat_idx=6)

    # Box-project clean UVs for stone masonry
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for f in bm.faces:
        nrm = f.normal
        for loop in f.loops:
            co = loop.vert.co
            if abs(nrm.z) > 0.7:
                loop[uv_layer].uv = (co.x * 0.18, co.y * 0.18)
            elif abs(nrm.x) > abs(nrm.y):
                loop[uv_layer].uv = (co.y * 0.18, co.z * 0.18)
            else:
                loop[uv_layer].uv = (co.x * 0.18, co.z * 0.18)

    mesh = bpy.data.meshes.new("Nazare_Forte_Sao_Miguel")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Forte_Sao_Miguel", mesh, mats)


# ---------------------------------------------------------------------------
# 4. Dramatic Promontory Cliffs, Praia do Norte Beach & Sea Stacks
# ---------------------------------------------------------------------------
def build_cliffs_and_praia_do_norte(cliff_mat, sand_mat):
    """
    Build the dramatic stratified Nazaré headland cliffs plunging down to
    Praia do Norte golden sandy beach & Atlantic sea-stack rocks.
    """
    # A. Outer Promontory Cliff Skirt + Inland Hillside
    nx, nz = 96, 110
    xs = np.linspace(-145.0, 145.0, nx)
    zs = np.linspace(-135.0, 125.0, nz)
    XX, ZZ = np.meshgrid(xs, zs)

    # Distance outside the playable LiDAR box
    dx_out = np.maximum(np.maximum(LIDAR_MIN_X - XX, XX - LIDAR_MAX_X), 0.0)
    dz_out = np.maximum(np.maximum(LIDAR_MIN_Z - ZZ, ZZ - LIDAR_MAX_Z), 0.0)
    d_out = np.hypot(dx_out, dz_out)

    # Sample clamped edge elevation of the playable corridor for seamless stitching!
    cx = np.clip(XX, LIDAR_MIN_X, LIDAR_MAX_X)
    cz = np.clip(ZZ, LIDAR_MIN_Z, LIDAR_MAX_Z)
    edge_y = evaluate_surface_height(cx, cz)

    # Headland topography:
    #   - West (-X < -18) and Seaward (+Z > 50): steep stratified Nazaré cliff plunging to OCEAN_Y (-18m)
    #   - East (+X > +18) and North (-Z < -50): rising Portuguese coastal hillside (+8..+28m)
    west_drop = smoothstep5((-18.0 - XX) / 26.0)
    # Seaward cliff drops sharply past the Fort (+82m) and on flanks past +48m
    fort_support = 1.0 - smoothstep5((np.hypot(XX * 0.9, ZZ - 66.0) - 16.0) / 14.0)
    south_drop = smoothstep5((ZZ - 48.0) / 24.0) * (1.0 - 0.85 * fort_support)
    cliff_drop = np.maximum(west_drop, south_drop)

    east_hill = smoothstep5((XX - 18.0) / 55.0) * (1.0 - smoothstep5((ZZ - 32.0) / 36.0))
    north_hill = smoothstep5((-50.0 - ZZ) / 48.0) * (1.0 - west_drop)

    # Organic stratified cliff ridges
    strata_n = _fbm_2d(XX * 0.025 + 10.0, ZZ * 0.025 + 10.0, octaves=4, seed=71)
    ridge_detail = (strata_n - 0.45) * 6.5 * smoothstep5(d_out / 12.0)

    # Beach shelf on the NW/West side (Praia do Norte: x in [-110, -40], z in [-120, +65])
    beach_mask = smoothstep5((-40.0 - XX) / 14.0) * (1.0 - smoothstep5((ZZ - 55.0) / 35.0))
    beach_y = OCEAN_Y + 0.65 + 2.2 * smoothstep5((-40.0 - XX) / -28.0 + 1.0)
    # Gently slope beach down into ocean toward -X = -110
    beach_y = OCEAN_Y + 2.6 * (1.0 - smoothstep5((-48.0 - XX) / 55.0)) - 1.2 * smoothstep5((-95.0 - XX) / 25.0)

    cliff_y = (
        edge_y * (1.0 - cliff_drop)
        + (OCEAN_Y - 2.2) * cliff_drop
        + 22.0 * east_hill
        + 14.0 * north_hill
        + ridge_detail
    )
    # Blend Praia do Norte sandy beach smoothly at the cliff base
    final_y = cliff_y * (1.0 - beach_mask) + np.maximum(cliff_y, beach_y) * beach_mask

    # Slightly recess vertices inside the playable corridor by -0.35m so it never z-fights playable mesh
    inside_mask = (XX > LIDAR_MIN_X + 0.3) & (XX < LIDAR_MAX_X - 0.3) & (ZZ > LIDAR_MIN_Z + 0.3) & (ZZ < LIDAR_MAX_Z - 0.3)
    final_y = np.where(inside_mask, final_y - 0.45, final_y)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    verts = []
    for iz in range(nz):
        row = []
        for ix in range(nx):
            row.append(bm.verts.new(_to_blender(XX[iz, ix], final_y[iz, ix], ZZ[iz, ix])))
        verts.append(row)

    for iz in range(nz - 1):
        for ix in range(nx - 1):
            # Skip interior quads completely covered by playable terrain mesh
            if (
                inside_mask[iz, ix]
                and inside_mask[iz, ix + 1]
                and inside_mask[iz + 1, ix + 1]
                and inside_mask[iz + 1, ix]
            ):
                continue
            f = bm.faces.new((verts[iz][ix], verts[iz + 1][ix], verts[iz + 1][ix + 1], verts[iz][ix + 1]))
            f.smooth = True
            avg_y = 0.25 * (
                final_y[iz, ix] + final_y[iz, ix + 1] + final_y[iz + 1, ix + 1] + final_y[iz + 1, ix]
            )
            is_sand = (beach_mask[iz, ix] > 0.45) and (avg_y < OCEAN_Y + 3.2)
            f.material_index = 1 if is_sand else 0
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * 0.045, co.y * 0.045 + co.z * 0.06)

    # Iconic Nazaré coastal sea-stack rocks jutting out of the Atlantic off Praia do Norte & Fort!
    sea_stacks = [
        (-54.0, 74.0, 9.5, 11.5),
        (-38.0, 92.0, 6.2, 7.8),
        (-74.0, 42.0, 7.5, 8.2),
        (26.0, 88.0, 8.0, 9.5),
    ]
    for sx, sz, sr, sh in sea_stacks:
        _add_cylinder(bm, (sx, OCEAN_Y + sh * 0.35, sz), sr, sr * 0.25, sh, segments=10, mat_idx=0)

    mesh = bpy.data.meshes.new("Nazare_Cliffs_And_Beach")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Cliffs_And_Beach", mesh, [cliff_mat, sand_mat])


# ---------------------------------------------------------------------------
# 5. Atlantic Ocean Water Plane (`Nazare_Ocean_Water` -> GLSL Ocean Shader)
# ---------------------------------------------------------------------------
def build_ocean_mesh(ocean_placeholder_mat):
    """
    Create subdivided Atlantic Ocean mesh named `Nazare_Ocean_Water` at y = OCEAN_Y (-18.0m).
    ImGefildeScene.ts replaces its material at runtime with the photorealistic GLSL ocean shader!
    """
    # Non-uniform grid: high density near Praia do Norte & Forte de São Miguel, stretching to horizon
    xs = np.concatenate([
        np.linspace(-460.0, -130.0, 22, endpoint=False),
        np.linspace(-130.0, 110.0, 64, endpoint=False),
        np.linspace(110.0, 460.0, 20),
    ])
    zs = np.concatenate([
        np.linspace(-260.0, -40.0, 20, endpoint=False),
        np.linspace(-40.0, 190.0, 68, endpoint=False),
        np.linspace(190.0, 460.0, 24),
    ])
    nx, nz = len(xs), len(zs)
    XX, ZZ = np.meshgrid(xs, zs)

    bm = bmesh.new()
    verts = []
    for iz in range(nz):
        row = []
        for ix in range(nx):
            row.append(bm.verts.new(_to_blender(XX[iz, ix], OCEAN_Y, ZZ[iz, ix])))
        verts.append(row)

    for iz in range(nz - 1):
        for ix in range(nx - 1):
            f = bm.faces.new((verts[iz][ix], verts[iz + 1][ix], verts[iz + 1][ix + 1], verts[iz][ix + 1]))
            f.smooth = True

    mesh = bpy.data.meshes.new("Nazare_Ocean_Water")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Ocean_Water", mesh, [ocean_placeholder_mat])


# ---------------------------------------------------------------------------
# 6. Coastal Portuguese Pine/Cypress Greenery, Agave & Roadside Details
# ---------------------------------------------------------------------------
def build_coastal_greenery_and_props(mats):
    """
    Crisp coastal umbrella pines (tapered trunks + layered umbrella needle fans — NO blocky icospheres!),
    sculpted agave rosettes, wooden cliffside railings, and warm coastal streetlamps along Estrada do Farol.
    mats: [bark_mat, pine_needle_mat, agave_mat, timber_post_mat, stone_wall_mat, lamp_metal_mat, lamp_glow_mat]
    """
    bm = bmesh.new()

    # A. Coastal Mediterranean Umbrella Pines along the upper hillsides (+X east & upper -X flanks)
    pine_spots = [
        (16.5, -44.0, 6.8, 1.0),
        (21.5, -34.0, 7.8, 1.12),
        (17.5, -20.0, 6.2, 0.92),
        (23.0, -8.0, 8.2, 1.18),
        (18.0, 8.0, 6.6, 0.98),
        (22.5, 20.0, 7.2, 1.04),
        (-16.5, -45.0, 6.0, 0.90),
        (-19.0, -35.0, 6.8, 1.00),
        (-19.5, -12.0, 5.8, 0.88),
        (14.5, -52.0, 7.4, 1.08),
        (-12.5, -53.0, 6.5, 0.95),
    ]
    for idx, (px, pz, h, sc) in enumerate(pine_spots):
        py = float(evaluate_surface_height(np.clip(px, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(pz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        # Slender tapered Mediterranean pine trunk (natural proportions!)
        _add_cylinder(bm, (px, py + h * 0.40, pz), 0.22 * sc, 0.11 * sc, h * 0.80, segments=8, mat_idx=0)
        # 3 angled upper structural limbs supporting the umbrella crown
        for b_i, (bx, bz, tilt) in enumerate([(0.65, 0.40, 0.42), (-0.60, 0.45, -0.38), (0.10, -0.65, 0.35)]):
            _add_box(bm, (px + bx * sc * 0.5, py + h * 0.78, pz + bz * sc * 0.5), (0.10 * sc, 1.35 * sc, 0.10 * sc), rot_euler=(tilt * 0.5, b_i * 2.1, tilt), mat_idx=0)
        # Organic multi-tiered Mediterranean umbrella pine foliage crown
        canopy_y = py + h * 0.86
        layers = [
            (0.0, 0.0, 0.0, 2.35 * sc, 0.48 * sc),
            (0.85 * sc, 0.28 * sc, 0.60 * sc, 1.55 * sc, 0.42 * sc),
            (-0.80 * sc, 0.22 * sc, -0.55 * sc, 1.48 * sc, 0.40 * sc),
            (0.15 * sc, 0.52 * sc, -0.30 * sc, 1.75 * sc, 0.44 * sc),
            (-0.25 * sc, 0.76 * sc, 0.20 * sc, 1.15 * sc, 0.36 * sc),
        ]
        for dx, dy, dz, rad, thick in layers:
            _add_cylinder(bm, (px + dx, canopy_y + dy, pz + dz), rad, rad * 0.65, thick, segments=10, mat_idx=1)

    # B. Sculpted Coastal Agave Rosettes on limestone rock ledges
    agave_spots = [
        (-12.2, -39.0), (-12.8, -14.0), (-12.5, 4.0), (-15.5, 29.0),
        (12.2, -38.0), (12.6, -15.0), (12.4, 12.0), (15.5, 28.0),
    ]
    for ax, az in agave_spots:
        ay = float(evaluate_surface_height(np.clip(ax, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(az, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        for k in range(9):
            ang = (k / 9.0) * math.tau
            tilt = 0.55 + 0.25 * (k % 2)
            lx = ax + math.cos(ang) * 0.45
            lz = az + math.sin(ang) * 0.45
            _add_box(bm, (lx, ay + 0.28, lz), (0.14, 0.85, 0.06), rot_euler=(tilt, ang, 0.0), mat_idx=2)

    # C. Wooden Cliffside Viewpoint Railings along the West/Ocean edge of the Plaza & Pullouts
    # Plaza rim posts from angle -110 deg to +110 deg around (0, 35.5) at radius ~15.2m
    for k in range(21):
        a = math.radians(-105.0 + k * 10.5)
        rx = 15.2 * 1.12 * math.sin(a)
        rz = PLAZA_CENTER_Z + 13.8 * math.cos(a)
        if rz > 49.2:
            continue
        ry = float(evaluate_surface_height(np.clip(rx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(rz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        _add_box(bm, (rx, ry + 0.55, rz), (0.14, 1.15, 0.14), mat_idx=3)
        if k > 0:
            a_prev = math.radians(-105.0 + (k - 1) * 10.5)
            px = 15.2 * 1.12 * math.sin(a_prev)
            pz = PLAZA_CENTER_Z + 13.8 * math.cos(a_prev)
            if pz <= 49.2:
                py_prev = float(evaluate_surface_height(np.clip(px, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(pz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
                seg_l = math.hypot(rx - px, rz - pz)
                ang_seg = math.atan2(rx - px, rz - pz)
                _add_box(bm, (0.5 * (rx + px), 0.5 * (ry + py_prev) + 0.96, 0.5 * (rz + pz)), (0.10, 0.08, seg_l + 0.06), rot_euler=(0.0, ang_seg, 0.0), mat_idx=3)
                _add_box(bm, (0.5 * (rx + px), 0.5 * (ry + py_prev) + 0.52, 0.5 * (rz + pz)), (0.08, 0.07, seg_l + 0.06), rot_euler=(0.0, ang_seg, 0.0), mat_idx=3)

    # D. Warm Coastal Portuguese Streetlamps along Estrada do Farol (both sides, perched outside playable corridor)
    for lz in (-40.0, -26.0, -12.0, 2.0, 16.0, 28.0):
        for side in (-1, 1):
            lx = side * (12.8 if lz < 24.0 else 15.4)
            ly = float(evaluate_surface_height(np.clip(lx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(lz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
            # Dark wrought-iron lamp pole
            _add_cylinder(bm, (lx, ly + 2.35, lz), 0.10, 0.06, 4.70, segments=8, mat_idx=5)
            # Bracket arm leaning slightly over road
            _add_box(bm, (lx - side * 0.45, ly + 4.55, lz), (0.95, 0.07, 0.07), mat_idx=5)
            # Warm glowing Portuguese lantern head
            _add_box(bm, (lx - side * 0.85, ly + 4.35, lz), (0.28, 0.36, 0.28), mat_idx=6)

    mesh = bpy.data.meshes.new("Nazare_Greenery_And_Props")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Greenery_And_Props", mesh, mats)


# ---------------------------------------------------------------------------
# 7. Export & Verify LiDAR JSON + GLB Exactness (< 1 mm)
# ---------------------------------------------------------------------------
def export_and_verify_lidar_json():
    xs = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    zs = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    XX, ZZ = np.meshgrid(xs, zs)  # (NZ, NX)
    YY = evaluate_surface_height(XX, ZZ)

    # Compute max finite-difference slope inside the playable corridor
    dz_h, dx_h = np.gradient(YY, LIDAR_STEP, LIDAR_STEP)
    slope = np.hypot(dx_h, dz_h)
    half_w = evaluate_corridor_half_width(ZZ)
    playable_mask = (np.abs(XX) <= half_w - 0.5) & (ZZ >= PLAYABLE_MIN_Z) & (ZZ <= PLAYABLE_MAX_Z)
    max_playable_slope = float(np.max(slope[playable_mask]))
    spawn_y = float(evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1]))
    spawn_slope_z = float((evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1] + 0.25) - evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1] - 0.25)) / 0.5)

    # Pack 2D row-major grid[iz][ix] matching ParkSurface.ts LidarGridPayload (`number[][]`)!
    grid_2d = [[round(float(YY[iz, ix]), 4) for ix in range(LIDAR_NX)] for iz in range(LIDAR_NZ)]
    payload = {
        "parkId": "nazare_farol",
        "xMin": LIDAR_MIN_X,
        "xMax": LIDAR_MAX_X,
        "zMin": LIDAR_MIN_Z,
        "zMax": LIDAR_MAX_Z,
        "nx": LIDAR_NX,
        "nz": LIDAR_NZ,
        "grid": grid_2d,
    }
    os.makedirs(os.path.dirname(OUTPUT_LIDAR), exist_ok=True)
    with open(OUTPUT_LIDAR, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))

    lidar_kb = os.path.getsize(OUTPUT_LIDAR) / 1024.0
    print(f"Exported LiDAR -> {OUTPUT_LIDAR} ({lidar_kb:.1f} KB, {LIDAR_NX}x{LIDAR_NZ})")
    print(f"  Max playable slope: {max_playable_slope:.4f} (limit <= 1.45)")
    print(f"  PlayerSpawn ({PLAYER_SPAWN[0]}, {PLAYER_SPAWN[1]}): y = {spawn_y:.4f}m, slopeZ = {spawn_slope_z:.4f}")
    assert max_playable_slope <= 1.45, f"Playable slope {max_playable_slope:.4f} exceeds 1.45!"


def verify_glb_against_lidar():
    """Parse exported GLB binary directly and verify Nazare_Playable_Terrain vertices match analytical height < 1 mm."""
    with open(OUTPUT_GLB, "rb") as f:
        data = f.read()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF", "Invalid GLB magic"

    # Chunk 0: JSON
    json_len, json_type = struct.unpack_from("<II", data, 12)
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))

    # Chunk 1: BIN
    bin_off = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<II", data, bin_off)
    bin_data = data[bin_off + 8 : bin_off + 8 + bin_len]

    max_err_mm = 0.0
    checked_verts = 0
    for mesh in gltf["meshes"]:
        if mesh["name"] != "Nazare_Playable_Terrain":
            continue
        for prim in mesh["primitives"]:
            acc_idx = prim["attributes"]["POSITION"]
            acc = gltf["accessors"][acc_idx]
            bv = gltf["bufferViews"][acc["bufferView"]]
            start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
            count = acc["count"]
            coords = np.frombuffer(bin_data, dtype=np.float32, count=count * 3, offset=start).reshape(-1, 3)
            pred_y = evaluate_surface_height(coords[:, 0], coords[:, 2])
            err_mm = float(np.max(np.abs(coords[:, 1] - pred_y)) * 1000.0)
            max_err_mm = max(max_err_mm, err_mm)
            checked_verts += count

    total_tris = sum(
        gltf["accessors"][p["indices"]]["count"] // 3
        for m in gltf["meshes"]
        for p in m["primitives"]
        if "indices" in p
    )
    print(f"GLB Verification: checked {checked_verts:,} terrain verts, max GLB vs Analytical error = {max_err_mm:.4f} mm (< 1.0 mm!)")
    print(f"Total GLB Meshes: {len(gltf['meshes'])}, Total Triangles: {total_tris:,}")
    assert max_err_mm < 1.0, f"GLB height error {max_err_mm:.4f} mm >= 1.0 mm!"


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    print("1/4 Generating procedural Nazaré coastal PBR textures...")
    tex = generate_textures()

    asphalt_mat = make_pbr_mat(
        "Nazare_Asphalt_Mat",
        albedo_img=tex["asphalt"][0],
        normal_img=tex["asphalt"][1],
        normal_strength=0.75,
        roughness=0.86,
        use_vertex_color=True,
    )
    rock_mat = make_pbr_mat(
        "Nazare_Limestone_Mat",
        albedo_img=tex["rock"][0],
        normal_img=tex["rock"][1],
        normal_strength=1.05,
        roughness=0.90,
        use_vertex_color=True,
    )
    calcada_mat = make_pbr_mat(
        "Nazare_Calcada_Mat",
        albedo_img=tex["calcada"][0],
        normal_img=tex["calcada"][1],
        normal_strength=0.85,
        roughness=0.82,
        use_vertex_color=True,
    )
    wood_mat = make_pbr_mat(
        "Nazare_RampWood_Mat",
        albedo_img=tex["wood"][0],
        normal_img=tex["wood"][1],
        normal_strength=0.85,
        roughness=0.72,
    )
    dark_timber_mat = make_pbr_mat("Nazare_DarkTimber_Mat", base_color=(0.28, 0.17, 0.10, 1.0), roughness=0.86)
    steel_mat = make_pbr_mat("Nazare_Steel_Mat", base_color=(0.64, 0.67, 0.70, 1.0), roughness=0.35, metallic=0.82)

    # Surf van materials
    van_white = make_pbr_mat("Nazare_VanWhite_Mat", base_color=(0.94, 0.90, 0.82, 1.0), roughness=0.28)
    van_glass = make_pbr_mat("Nazare_VanGlass_Mat", base_color=(0.08, 0.14, 0.20, 1.0), roughness=0.10, metallic=0.25)
    van_tire = make_pbr_mat("Nazare_Tire_Mat", base_color=(0.05, 0.05, 0.06, 1.0), roughness=0.90)
    chrome_mat = make_pbr_mat("Nazare_Chrome_Mat", base_color=(0.86, 0.88, 0.90, 1.0), roughness=0.18, metallic=0.92)
    board_yellow = make_pbr_mat("Nazare_SurfboardYellow_Mat", base_color=(0.95, 0.74, 0.12, 1.0), roughness=0.16)
    board_red = make_pbr_mat("Nazare_SurfboardRed_Mat", base_color=(0.86, 0.16, 0.14, 1.0), roughness=0.16)
    board_teal = make_pbr_mat("Nazare_SurfboardTeal_Mat", base_color=(0.12, 0.70, 0.68, 1.0), roughness=0.16)
    van_teal = make_pbr_mat("Nazare_VanTeal_Mat", base_color=PULLOUT_SPECS[0]["van_color"], roughness=0.26)
    van_orange = make_pbr_mat("Nazare_VanOrange_Mat", base_color=PULLOUT_SPECS[1]["van_color"], roughness=0.26)
    van_blue = make_pbr_mat("Nazare_VanBlue_Mat", base_color=PULLOUT_SPECS[2]["van_color"], roughness=0.26)

    # Forte de São Miguel Arcanjo & Farol Lighthouse materials
    fort_stone_mat = make_pbr_mat(
        "Nazare_FortStone_Mat",
        albedo_img=tex["fort"][0],
        normal_img=tex["fort"][1],
        normal_strength=1.10,
        roughness=0.88,
    )
    fort_parapet_mat = make_pbr_mat("Nazare_FortParapet_Mat", base_color=(0.74, 0.68, 0.58, 1.0), roughness=0.86)
    dark_embrasure_mat = make_pbr_mat("Nazare_Embrasure_Mat", base_color=(0.05, 0.05, 0.06, 1.0), roughness=0.92)
    farol_red_mat = make_pbr_mat("Nazare_FarolRed_Mat", base_color=(0.82, 0.09, 0.07, 1.0), roughness=0.34)
    farol_white_mat = make_pbr_mat("Nazare_FarolWhite_Mat", base_color=(0.94, 0.92, 0.88, 1.0), roughness=0.40)
    lantern_glow_mat = make_pbr_mat(
        "Nazare_LanternGlow_Mat",
        base_color=(1.0, 0.90, 0.62, 1.0),
        roughness=0.12,
        emission_color=(1.0, 0.78, 0.34, 1.0),
        emission_strength=3.2,
    )
    iron_dark_mat = make_pbr_mat("Nazare_Iron_Mat", base_color=(0.12, 0.13, 0.14, 1.0), roughness=0.45, metallic=0.75)

    # Cliff, Beach, Ocean & Greenery materials
    cliff_mat = make_pbr_mat(
        "Nazare_Cliff_Mat",
        albedo_img=tex["rock"][0],
        normal_img=tex["rock"][1],
        normal_strength=1.25,
        roughness=0.92,
    )
    sand_mat = make_pbr_mat("Nazare_PraiaSand_Mat", base_color=(0.76, 0.63, 0.44, 1.0), roughness=0.94)
    ocean_placeholder = make_pbr_mat("Nazare_Ocean_Mat", base_color=(0.06, 0.28, 0.40, 1.0), roughness=0.14)
    bark_mat = make_pbr_mat("Nazare_PineBark_Mat", base_color=(0.30, 0.20, 0.14, 1.0), roughness=0.92)
    pine_needle_mat = make_pbr_mat("Nazare_PineNeedle_Mat", base_color=(0.13, 0.25, 0.12, 1.0), roughness=0.84)
    agave_mat = make_pbr_mat("Nazare_Agave_Mat", base_color=(0.24, 0.38, 0.28, 1.0), roughness=0.62, double_sided=True)

    print("2/4 Building 3D meshes (Estrada do Farol, rock halfpipes, surf vans & planar ramps, Forte de São Miguel, cliffs & Atlantic)...")
    build_playable_terrain_mesh(asphalt_mat, rock_mat, calcada_mat, wood_mat)
    build_surf_vans_and_ramp_carpentry([
        wood_mat, dark_timber_mat, steel_mat, van_white, van_glass, van_tire, chrome_mat,
        board_yellow, board_red, board_teal, van_teal, van_orange, van_blue,
    ])
    build_forte_sao_miguel([
        fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
        farol_white_mat, lantern_glow_mat, iron_dark_mat,
    ])
    build_cliffs_and_praia_do_norte(cliff_mat, sand_mat)
    build_ocean_mesh(ocean_placeholder)
    build_coastal_greenery_and_props([
        bark_mat, pine_needle_mat, agave_mat, dark_timber_mat, fort_parapet_mat, iron_dark_mat, lantern_glow_mat,
    ])

    print("3/4 Exporting & verifying nazare_farol_lidar.json...")
    export_and_verify_lidar_json()

    print("4/4 Exporting nazare_farol_game.glb...")
    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_image_format="JPEG",
        export_image_quality=84,
        export_jpeg_quality=84,
        export_all_vertex_colors=True,
    )
    glb_mb = os.path.getsize(OUTPUT_GLB) / (1024 * 1024)
    print(f"Exported GLB -> {OUTPUT_GLB} ({glb_mb:.2f} MB)")
    verify_glb_against_lidar()
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
