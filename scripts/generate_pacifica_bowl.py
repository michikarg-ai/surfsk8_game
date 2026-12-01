#!/usr/bin/env python3
"""
scripts/generate_pacifica_bowl.py

Procedural Blender 5.2 generator for Pacifica Beach Bowl (`pacifica_bowl`),
a SoCal / Venice-inspired concrete beach skatepark optimized for surfskate
pumping, carving, bowl lines, and Bert slides.

Outputs:
  1. public/models/pacifica_bowl_game.glb    (Three.js Y-up game asset)
  2. public/models/pacifica_bowl_lidar.json   (exact matching ParkSurface heightfield)
  3. public/textures/pacifica_bowl_thumb.png  (960x540 Golden Hour 16:9 hero preview)

Coordinate Convention:
  - Analytical height function is defined in Three.js world coordinates (tx, tz) -> ty (Y-up),
    with +X = East, -X = West, +Y = Up, -Z = North (Boardwalk), +Z = South (Pacific Ocean).
  - Blender mesh vertices use (bx = tx, by = -tz, bz = ty) so glTF export with
    `export_yup=True` maps back to Three.js (tx, ty, tz) with < 1mm exactness.
"""

import json
import math
import os
import struct
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "pacifica_bowl_game.glb")
OUTPUT_LIDAR = os.path.join(ROOT_DIR, "public", "models", "pacifica_bowl_lidar.json")
OUTPUT_THUMB = os.path.join(ROOT_DIR, "public", "textures", "pacifica_bowl_thumb.png")

# ---------------------------------------------------------------------------
# Park Dimensions (Three.js World Coordinates, meters)
# ---------------------------------------------------------------------------
PLAYABLE_MIN_X = -26.0
PLAYABLE_MAX_X = 26.0
PLAYABLE_MIN_Z = -19.0
PLAYABLE_MAX_Z = 19.0

# LiDAR heightfield covers playable concrete deck + 2.0m perimeter sand buffer
LIDAR_MIN_X = -28.0
LIDAR_MAX_X = 28.0
LIDAR_MIN_Z = -21.0
LIDAR_MAX_Z = 21.0
LIDAR_STEP = 0.25
LIDAR_NX = int(round((LIDAR_MAX_X - LIDAR_MIN_X) / LIDAR_STEP)) + 1  # 225
LIDAR_NZ = int(round((LIDAR_MAX_Z - LIDAR_MIN_Z) / LIDAR_STEP)) + 1  # 169

# UV texture domain covering the concrete deck + coastal beach surroundings
TEX_MIN_X = -46.0
TEX_MAX_X = 46.0
TEX_MIN_Z = -38.0
TEX_MAX_Z = 38.0

# Outer visual sand skirt extending seamlessly toward skyDome radius
FAR_SAND_MIN_X = -420.0
FAR_SAND_MAX_X = 420.0
FAR_SAND_MIN_Z = -420.0
FAR_SAND_MAX_Z = 38.0

# Key Bowl & Wave Geometry Constants (Three.js X, Z)
DEEP_BOWL_CENTER = (-14.8, 6.2)
DEEP_BOWL_R = 7.4
DEEP_BOWL_DEPTH = 2.10

SHALLOW_BOWL_CENTER = (-14.2, -4.4)
SHALLOW_BOWL_R = 6.2
SHALLOW_BOWL_DEPTH = 1.25

CLOVER_POCKET_CENTER = (-6.8, 3.4)
CLOVER_POCKET_R = 5.4
CLOVER_POCKET_DEPTH = 1.45

ROLLIN_TOP = (-7.6, -11.6)
ROLLIN_BOT = (-12.8, -5.6)
ROLLIN_HALF_W = 1.65

VOLCANO_CENTER = (3.2, 1.2)
VOLCANO_RX = 3.8
VOLCANO_RZ = 4.2
VOLCANO_HEIGHT = 0.90

WAVE_ARC_CENTER = (8.8, 2.0)
WAVE_ARC_RX = 13.4
WAVE_ARC_RZ = 12.6

COUNTER_BERM_CENTER = (12.0, 2.8)


# ---------------------------------------------------------------------------
# C2 Smooth Analytical Math Primitives
# ---------------------------------------------------------------------------
def smoothstep5(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def smin_cubic(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * h * k * (1.0 / 6.0)


def rounded_box_sdf(x, z, hx, hz, r):
    """Exact 2D signed distance to a rounded rectangle centered at origin."""
    qx = np.abs(x) - (hx - r)
    qz = np.abs(z) - (hz - r)
    outside = np.hypot(np.maximum(qx, 0.0), np.maximum(qz, 0.0))
    inside = np.minimum(np.maximum(qx, qz), 0.0)
    return outside + inside - r


def evaluate_bowl_sdf(x, z):
    """
    Returns (d_bowl, bowl_depth, wall_width, w_rollin, rollin_y) for the
    3-lobe Clover / Kidney Swimming-Pool Bowl + North-East Roll-In Ramp.
    d_bowl < 0 inside the bowl coping rim, d_bowl == 0 at the coping lip.
    """
    d_deep = np.hypot(x - DEEP_BOWL_CENTER[0], z - DEEP_BOWL_CENTER[1]) - DEEP_BOWL_R
    d_shal = np.hypot(x - SHALLOW_BOWL_CENTER[0], z - SHALLOW_BOWL_CENTER[1]) - SHALLOW_BOWL_R
    d_pock = np.hypot(x - CLOVER_POCKET_CENTER[0], z - CLOVER_POCKET_CENTER[1]) - CLOVER_POCKET_R

    d12 = smin_cubic(d_deep, d_shal, 3.0)
    d_bowl = smin_cubic(d12, d_pock, 3.0)

    w_deep = np.exp(-((x - DEEP_BOWL_CENTER[0]) ** 2 + (z - DEEP_BOWL_CENTER[1]) ** 2) / (5.2 ** 2))
    w_shal = np.exp(-((x - SHALLOW_BOWL_CENTER[0]) ** 2 + (z - SHALLOW_BOWL_CENTER[1]) ** 2) / (4.8 ** 2)) + 1e-12
    w_pock = np.exp(-((x - CLOVER_POCKET_CENTER[0]) ** 2 + (z - CLOVER_POCKET_CENTER[1]) ** 2) / (4.4 ** 2))
    w_sum = w_deep + w_shal + w_pock

    bowl_depth = (
        w_deep * DEEP_BOWL_DEPTH
        + w_shal * SHALLOW_BOWL_DEPTH
        + w_pock * CLOVER_POCKET_DEPTH
    ) / w_sum

    wall_width = (w_deep * 2.95 + w_shal * 2.50 + w_pock * 2.60) / w_sum

    ax, az = ROLLIN_TOP
    bx, bz = ROLLIN_BOT
    vx, vz = bx - ax, bz - az
    seg_len = math.hypot(vx, vz)
    ux, uz = vx / seg_len, vz / seg_len
    px, pz = -uz, ux

    rx = x - ax
    rz = z - az
    along = rx * ux + rz * uz
    lat = np.abs(rx * px + rz * pz)

    s_along = np.clip(along / seg_len, 0.0, 1.0)
    rollin_profile = -SHALLOW_BOWL_DEPTH * smoothstep5(s_along)

    w_lat = 1.0 - smoothstep5((lat - ROLLIN_HALF_W) / 1.45)
    w_start = smoothstep5((along + 0.6) / 1.2)
    w_end = 1.0 - smoothstep5((along - (seg_len + 0.6)) / 1.8)
    w_rollin = w_lat * w_start * w_end

    return d_bowl, bowl_depth, wall_width, w_rollin, rollin_profile


def evaluate_surface_details(x, z):
    """
    Exact shared analytical heightfield in Three.js world coordinates (tx, tz) -> ty.
    Strictly C2 continuous inside the concrete park and smooth onto the sand apron.
    """
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)

    # 1. Clover / Kidney Swimming-Pool Bowl
    d_bowl, bowl_depth, wall_width, w_rollin, rollin_y = evaluate_bowl_sdf(x, z)
    u_wall = np.clip(-d_bowl / wall_width, 0.0, 1.0)
    bowl_wall_y = -bowl_depth * smoothstep5(u_wall)
    # Smoothly carve the roll-in ramp downward into the shallow bowl lip with zero ridge artifacts
    carved_rollin = smin_cubic(bowl_wall_y, rollin_y, 0.22)
    bowl_y = bowl_wall_y * (1.0 - w_rollin) + carved_rollin * w_rollin

    # 2. Central Surf Hip / Volcano Dome at (+3.2, +1.2)
    r_volc_sq = ((x - VOLCANO_CENTER[0]) / VOLCANO_RX) ** 2 + ((z - VOLCANO_CENTER[1]) / VOLCANO_RZ) ** 2
    volcano_y = np.where(r_volc_sq < 1.0, VOLCANO_HEIGHT * (1.0 - r_volc_sq) ** 3, 0.0)
    volcano_y *= smoothstep5((d_bowl - 0.4) / 1.4)

    # 3. East Sweeping Surf-Wave Crescent Wall (Point-Break Quarterpipe Berm)
    dx_w = (x - WAVE_ARC_CENTER[0]) / WAVE_ARC_RX
    dz_w = (z - WAVE_ARC_CENTER[1]) / WAVE_ARC_RZ
    phi = np.arctan2(dz_w, dx_w)

    r_mod = 1.0 + 0.035 * np.sin(3.0 * phi + 0.4)
    ellip_scale = np.hypot(WAVE_ARC_RX * np.cos(phi), WAVE_ARC_RZ * np.sin(phi))
    r_norm = np.hypot(dx_w, dz_w)
    d_wave = (r_norm - r_mod) * ellip_scale

    phi_start = -0.45 * math.pi
    phi_end = 0.62 * math.pi
    w_arc_start = smoothstep5((phi - phi_start) / (0.14 * math.pi))
    w_arc_end = 1.0 - smoothstep5((phi - (phi_end - 0.14 * math.pi)) / (0.14 * math.pi))
    w_arc = np.where((phi >= phi_start) & (phi <= phi_end), w_arc_start * w_arc_end, 0.0)

    h_base = 1.62 + 0.28 * np.exp(-((phi - 0.05) / 0.45) ** 2) - 0.18 * smoothstep5((phi - 0.5) / 0.8)
    crest_h = h_base * w_arc

    w_in = 3.10
    w_out = 2.45
    t_wave = np.where(
        d_wave < 0.0,
        smoothstep5(1.0 + d_wave / w_in),
        smoothstep5(1.0 - d_wave / w_out),
    )
    wave_y = crest_h * t_wave

    # 4. Inner S-Curve Snake-Run Counter-Berm at (+12.0, +2.8), tilted -18 deg
    ang_b = -0.32
    cb, sb = math.cos(ang_b), math.sin(ang_b)
    bx_loc = (x - COUNTER_BERM_CENTER[0]) * cb + (z - COUNTER_BERM_CENTER[1]) * sb
    bz_loc = -(x - COUNTER_BERM_CENTER[0]) * sb + (z - COUNTER_BERM_CENTER[1]) * cb
    bx_curved = bx_loc - 0.10 * (bz_loc ** 2) * 0.15
    r_berm_sq = (bx_curved / 2.65) ** 2 + (bz_loc / 4.85) ** 2
    berm_y = np.where(r_berm_sq < 1.0, 1.25 * (1.0 - r_berm_sq) ** 3, 0.0)

    concrete_y = bowl_y + volcano_y + np.maximum(wave_y, berm_y)

    # 5. Concrete Deck vs Beach Sand Perimeter Transition
    d_deck = rounded_box_sdf(x, z, 26.0, 19.0, 3.0)
    concrete_mask = 1.0 - smoothstep5(d_deck / 0.55)

    sand_dunes = (
        0.22 * np.sin(x * 0.13 + 0.5) * np.cos(z * 0.15 - 0.3)
        + 0.14 * np.cos((x + z) * 0.19)
        + 0.32 * smoothstep5((np.maximum(np.abs(x) - 29.0, -z - 22.0)) / 8.0)
    )
    dune_weight = smoothstep5((d_deck - 2.2) / 5.0) * (1.0 - smoothstep5((z - 17.0) / 6.0))
    # Fade dunes out far offshore / far back for clean horizon blend
    far_fade = 1.0 - smoothstep5((np.hypot(x, z) - 55.0) / 30.0)

    ocean_slope = -0.92 * smoothstep5((z - 19.5) / 14.5)
    sand_base = -0.09 * smoothstep5(d_deck / 0.90) + ocean_slope + dune_weight * far_fade * sand_dunes

    final_y = concrete_y * concrete_mask + sand_base * (1.0 - concrete_mask)

    return final_y, {
        "d_bowl": d_bowl,
        "u_wall": u_wall,
        "w_rollin": w_rollin,
        "d_deck": d_deck,
        "concrete_mask": concrete_mask,
        "wave_y": wave_y,
        "berm_y": berm_y,
        "volcano_y": volcano_y,
    }


def evaluate_surface_height(x, z):
    y, _ = evaluate_surface_details(x, z)
    return y


# ---------------------------------------------------------------------------
# Procedural Texture Generation (2048x2048 Albedo + 1024x1024 Roughness)
# ---------------------------------------------------------------------------
def fbm_2d(h, w, freqs=(5, 13, 31, 79, 170), weights=(0.38, 0.26, 0.18, 0.11, 0.07)):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h
    total = np.zeros((h, w), dtype=np.float32)
    rng = np.random.default_rng(77)
    for f, weight in zip(freqs, weights):
        p1, p2 = rng.uniform(0.0, 6.283, 2)
        ang = rng.uniform(0.2, 1.35)
        ca, sa = math.cos(ang), math.sin(ang)
        ru = u * ca - v * sa
        rv = u * sa + v * ca
        layer = np.sin(ru * f * math.tau + p1) * np.cos(rv * f * math.tau + p2)
        layer += 0.45 * np.sin((ru + rv) * f * 4.3 + p2)
        total += weight * layer
    return total


def numpy_to_blender_image(name, arr, non_color=False):
    h, w, c = arr.shape
    if c == 3:
        rgba = np.ones((h, w, 4), dtype=np.float32)
        rgba[:, :, :3] = arr
    else:
        rgba = arr.astype(np.float32)
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=(c == 4))
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    flipped = np.flipud(np.clip(rgba, 0.0, 1.0)).ravel()
    img.pixels.foreach_set(flipped)
    img.pack()
    return img


def generate_terrain_textures():
    """
    Generates crisp 2048x2048 Albedo and 1024x1024 Roughness maps aligned 1:1
    with the terrain UV domain [TEX_MIN_X..TEX_MAX_X] x [TEX_MIN_Z..TEX_MAX_Z].
    Border pixels smoothly settle onto clean sand colors so GL_CLAMP_TO_EDGE extends
    seamlessly out to the 165m outer beach apron.
    """
    w, h = 2048, 2048
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx + 0.5) / w
    v = (yy + 0.5) / h
    wx = TEX_MIN_X + u * (TEX_MAX_X - TEX_MIN_X)
    wz = TEX_MIN_Z + v * (TEX_MAX_Z - TEX_MIN_Z)

    ty, info = evaluate_surface_details(wx, wz)
    d_bowl = info["d_bowl"]
    w_rollin = info["w_rollin"]
    d_deck = info["d_deck"]
    concrete_mask = info["concrete_mask"]

    n_macro = fbm_2d(h, w, freqs=(4, 9, 21, 47), weights=(0.45, 0.30, 0.15, 0.10))
    n_micro = fbm_2d(h, w, freqs=(60, 140, 310), weights=(0.50, 0.30, 0.20))

    # --- 1. Sun-bleached Warm Californian Concrete ---
    conc_r = 0.69 + 0.036 * n_macro + 0.022 * n_micro
    conc_g = 0.65 + 0.033 * n_macro + 0.020 * n_micro
    conc_b = 0.58 + 0.030 * n_macro + 0.018 * n_micro
    conc_rgb = np.stack([conc_r, conc_g, conc_b], axis=-1)

    # Subtle curvature/height shading to help wave walls & volcano read clearly at any sun angle
    wave_height = np.maximum(info["wave_y"], info["berm_y"])
    crest_glow = 0.06 * np.clip(wave_height / 1.8, 0.0, 1.0) + 0.04 * np.clip(info["volcano_y"] / 0.9, 0.0, 1.0)
    conc_rgb += crest_glow[:, :, None]

    # Subtle 4m x 4m concrete expansion joints on flatter deck areas
    flat_factor = np.clip(1.0 - np.abs(ty) / 0.16, 0.0, 1.0) * np.clip(1.0 - wave_height / 0.22, 0.0, 1.0)
    gx = np.abs(np.mod(wx + 2.0, 4.0) - 2.0)
    gz = np.abs(np.mod(wz + 2.0, 4.0) - 2.0)
    seam = np.maximum(np.exp(-(gx / 0.032) ** 2), np.exp(-(gz / 0.032) ** 2)) * flat_factor
    conc_rgb *= (1.0 - 0.12 * seam[:, :, None])

    # Pool plaster tint inside the swimming-pool bowl (cool pale pool-aqua plaster + subtle floor depth cue)
    inside_bowl = np.clip(-d_bowl / 0.55, 0.0, 1.0) * (1.0 - w_rollin * 0.85)
    depth_shade = 1.0 - 0.14 * np.clip(-ty / 2.1, 0.0, 1.0)
    bowl_plaster = np.stack([
        (0.49 + 0.026 * n_macro) * depth_shade,
        (0.61 + 0.028 * n_macro) * depth_shade,
        (0.66 + 0.028 * n_macro) * depth_shade,
    ], axis=-1)
    conc_rgb = conc_rgb * (1.0 - 0.65 * inside_bowl[:, :, None]) + bowl_plaster * (0.65 * inside_bowl[:, :, None])

    # Warm terracotta-sandstone boardwalk edge frame along d_deck in [-0.80, +0.08]
    curb_band = np.exp(-((d_deck + 0.36) / 0.30) ** 2)
    curb_col = np.array([0.74, 0.58, 0.44])[None, None, :]
    conc_rgb = conc_rgb * (1.0 - 0.48 * curb_band[:, :, None]) + curb_col * (0.48 * curb_band[:, :, None])

    # Subtle tire-track / carving patina along mid-face of the surf-wave banks
    wave_carve = np.clip(wave_height / 1.3, 0.0, 1.0) * np.exp(-((wave_height - 0.90) / 0.42) ** 2)
    conc_rgb *= (1.0 - 0.08 * wave_carve[:, :, None] * (0.5 + 0.5 * n_macro[:, :, None]))

    # --- 2. Vivid Turquoise / Aqua Ceramic Pool Tile Band ---
    tile_band = (
        smoothstep5((-d_bowl - 0.02) / 0.08)
        * (1.0 - smoothstep5((-d_bowl - 0.85) / 0.12))
        * (1.0 - smoothstep5((w_rollin - 0.15) / 0.25))
    )
    ang_deep = np.arctan2(wz - 1.5, wx + 12.5)
    tile_u = (ang_deep * 12.5 + (wx + wz) * 0.22) * 4.5
    tile_v = (-d_bowl) / 0.16
    du_edge = np.minimum(np.mod(tile_u, 1.0), 1.0 - np.mod(tile_u, 1.0))
    dv_edge = np.minimum(np.mod(tile_v, 1.0), 1.0 - np.mod(tile_v, 1.0))
    grout = np.maximum(np.exp(-(du_edge / 0.075) ** 2), np.exp(-(dv_edge / 0.085) ** 2))
    tile_id_hash = np.sin(np.floor(tile_u) * 12.9898 + np.floor(tile_v) * 78.233) * 43758.5453
    tile_var = 0.07 * (tile_id_hash - np.floor(tile_id_hash) - 0.5)

    aqua_r = 0.04 + 0.03 * tile_var
    aqua_g = 0.46 + 0.07 * tile_var
    aqua_b = 0.57 + 0.08 * tile_var
    grout_rgb = np.array([0.84, 0.90, 0.91])[None, None, :]
    tile_rgb = np.stack([aqua_r, aqua_g, aqua_b], axis=-1) * (1.0 - 0.82 * grout[:, :, None]) + grout_rgb * (0.82 * grout[:, :, None])

    conc_rgb = conc_rgb * (1.0 - tile_band[:, :, None]) + tile_rgb * tile_band[:, :, None]

    # --- 3. Rich Golden California Beach Sand + Wet Shoreline ---
    # Smoothly damp texture pattern near UV boundaries for clean CLAMP_TO_EDGE on 165m far apron
    edge_t = np.minimum(
        np.minimum(u, 1.0 - u),
        np.minimum(v, 1.0 - v),
    )
    edge_fade = smoothstep5(edge_t / 0.04)

    sand_ripple = np.sin(wx * 1.4 + wz * 2.1 + 1.2 * n_macro) * 0.5 + 0.5
    sand_r = 0.76 + (0.040 * n_macro + 0.022 * n_micro + 0.016 * sand_ripple) * edge_fade
    sand_g = 0.60 + (0.036 * n_macro + 0.020 * n_micro + 0.013 * sand_ripple) * edge_fade
    sand_b = 0.37 + (0.028 * n_macro + 0.016 * n_micro + 0.010 * sand_ripple) * edge_fade
    sand_rgb = np.stack([sand_r, sand_g, sand_b], axis=-1)

    wet_mask = smoothstep5((wz - 24.5) / 6.0)
    wet_sand = sand_rgb * np.array([0.56, 0.53, 0.48])[None, None, :]
    sand_rgb = sand_rgb * (1.0 - wet_mask[:, :, None]) + wet_sand * wet_mask[:, :, None]

    albedo = conc_rgb * concrete_mask[:, :, None] + sand_rgb * (1.0 - concrete_mask[:, :, None])
    albedo = np.clip(albedo, 0.0, 1.0).astype(np.float32)

    # --- 4. Roughness Map (1024x1024) ---
    r_conc = 0.74 + 0.06 * n_micro
    r_conc = r_conc * (1.0 - tile_band) + 0.22 * tile_band
    r_sand = 0.92 * (1.0 - wet_mask) + 0.34 * wet_mask
    rough = r_conc * concrete_mask + r_sand * (1.0 - concrete_mask)
    rough_small = rough.reshape(1024, 2, 1024, 2).mean(axis=(1, 3))
    rough_rgb = np.repeat(np.clip(rough_small, 0.15, 0.98)[:, :, None], 3, axis=-1).astype(np.float32)

    albedo_img = numpy_to_blender_image("Pacifica_Terrain_Albedo", albedo, non_color=False)
    rough_img = numpy_to_blender_image("Pacifica_Terrain_Roughness", rough_rgb, non_color=True)
    return albedo_img, rough_img


# ---------------------------------------------------------------------------
# Material Factory
# ---------------------------------------------------------------------------
def make_pbr_mat(
    name,
    base_color=(0.8, 0.8, 0.8, 1.0),
    roughness=0.7,
    metallic=0.0,
    albedo_img=None,
    rough_img=None,
    tex_extend="EXTEND",
):
    mat = bpy.data.materials.new(name=name)
    if not mat.use_nodes:
        mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic

    if albedo_img is not None:
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = albedo_img
        tex.extension = tex_extend
        links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = base_color

    if rough_img is not None:
        rtex = nodes.new("ShaderNodeTexImage")
        rtex.image = rough_img
        rtex.extension = tex_extend
        links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])

    return mat


# ---------------------------------------------------------------------------
# Mesh Builders
# ---------------------------------------------------------------------------
def build_terrain_mesh(terrain_mat):
    """
    Builds the continuous concrete + sand apron heightfield mesh using a
    tensor-product grid:
      - Exact 0.25m resolution across [-28..+28] x [-21..+21] (matches LiDAR 1:1!)
      - Progressive coastal sand skirt out to [-165..+165] x [-165..+38]
    Winding order (v00, v01, v11, v10) produces strict +Z_blender (+Y_threejs) normals!
    """
    xs_far_w = np.array([-420.0, -240.0, -140.0, -82.0, -54.0], dtype=np.float64)
    xs_mid_w = np.linspace(-44.0, LIDAR_MIN_X, 13)[:-1]
    xs_core = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    xs_mid_e = np.linspace(LIDAR_MAX_X, 44.0, 13)[1:]
    xs_far_e = np.array([54.0, 82.0, 140.0, 240.0, 420.0], dtype=np.float64)
    xs = np.concatenate([xs_far_w, xs_mid_w, xs_core, xs_mid_e, xs_far_e])

    zs_far_n = np.array([-420.0, -240.0, -140.0, -82.0, -50.0], dtype=np.float64)
    zs_mid_n = np.linspace(-38.0, LIDAR_MIN_Z, 12)[:-1]
    zs_core = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    zs_mid_s = np.linspace(LIDAR_MAX_Z, 38.0, 12)[1:]
    zs = np.concatenate([zs_far_n, zs_mid_n, zs_core, zs_mid_s])

    xx, zz = np.meshgrid(xs, zs)
    yy = evaluate_surface_height(xx, zz)

    nz_m, nx_m = xx.shape
    mesh = bpy.data.meshes.new("Pacifica_Terrain_Mesh")
    obj = bpy.data.objects.new("Pacifica_Terrain", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    verts = []
    for iz in range(nz_m):
        row = []
        for ix in range(nx_m):
            tx = float(xx[iz, ix])
            tz = float(zz[iz, ix])
            ty = float(yy[iz, ix])
            row.append(bm.verts.new((tx, -tz, ty)))
        verts.append(row)

    us = (xs - TEX_MIN_X) / (TEX_MAX_X - TEX_MIN_X)
    vs = 1.0 - (zs - TEX_MIN_Z) / (TEX_MAX_Z - TEX_MIN_Z)

    for iz in range(nz_m - 1):
        v0 = float(vs[iz])
        v1 = float(vs[iz + 1])
        r0 = verts[iz]
        r1 = verts[iz + 1]
        for ix in range(nx_m - 1):
            u0 = float(us[ix])
            u1 = float(us[ix + 1])
            face = bm.faces.new((r0[ix], r1[ix], r1[ix + 1], r0[ix + 1]))
            face.smooth = True
            face.loops[0][uv_layer].uv = (u0, v0)
            face.loops[1][uv_layer].uv = (u0, v1)
            face.loops[2][uv_layer].uv = (u1, v1)
            face.loops[3][uv_layer].uv = (u1, v0)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    obj.data.materials.append(terrain_mat)
    return obj


def extract_bowl_coping_contour():
    """
    Extracts the smooth d_bowl(x, z) == 0 lip contour via marching squares,
    chains segments into a closed ordered loop, smooths it, and excludes the Roll-In mouth.
    """
    gx = np.linspace(-23.0, -0.5, 160)
    gz = np.linspace(-12.0, 15.0, 190)
    xx, zz = np.meshgrid(gx, gz)
    d_bowl, _, _, _, _ = evaluate_bowl_sdf(xx, zz)

    segments = []
    for iz in range(len(gz) - 1):
        for ix in range(len(gx) - 1):
            vals = [
                d_bowl[iz, ix],
                d_bowl[iz, ix + 1],
                d_bowl[iz + 1, ix + 1],
                d_bowl[iz + 1, ix],
            ]
            pts_box = [
                (gx[ix], gz[iz]),
                (gx[ix + 1], gz[iz]),
                (gx[ix + 1], gz[iz + 1]),
                (gx[ix], gz[iz + 1]),
            ]
            cross = []
            for e in range(4):
                v0, v1 = vals[e], vals[(e + 1) % 4]
                if (v0 <= 0.0 < v1) or (v1 <= 0.0 < v0):
                    t = -v0 / (v1 - v0)
                    p0, p1 = pts_box[e], pts_box[(e + 1) % 4]
                    cross.append((p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])))
            if len(cross) == 2:
                segments.append((cross[0], cross[1]))
            elif len(cross) == 4:
                segments.append((cross[0], cross[1]))
                segments.append((cross[2], cross[3]))

    unused = list(segments)
    loop = [unused[0][0], unused[0][1]]
    unused.pop(0)
    while unused:
        tail = loop[-1]
        best_i = -1
        best_d = 1e9
        flip = False
        for i, (a, b) in enumerate(unused):
            da = (a[0] - tail[0]) ** 2 + (a[1] - tail[1]) ** 2
            db = (b[0] - tail[0]) ** 2 + (b[1] - tail[1]) ** 2
            if da < best_d:
                best_d = da
                best_i = i
                flip = False
            if db < best_d:
                best_d = db
                best_i = i
                flip = True
        a, b = unused.pop(best_i)
        nxt = a if flip else b
        if (nxt[0] - loop[-1][0]) ** 2 + (nxt[1] - loop[-1][1]) ** 2 > 1e-6:
            loop.append(nxt)

    arr = np.array(loop, dtype=np.float64)
    for _ in range(3):
        arr = 0.25 * np.roll(arr, 1, axis=0) + 0.50 * arr + 0.25 * np.roll(arr, -1, axis=0)
    diffs = np.linalg.norm(np.roll(arr, -1, axis=0) - arr, axis=1)
    cum = np.concatenate([[0.0], np.cumsum(diffs[:-1])])
    total_len = cum[-1] + diffs[-1]
    s_new = np.linspace(0.0, total_len, 240, endpoint=False)
    rx = np.interp(s_new, cum, arr[:, 0], period=total_len)
    rz = np.interp(s_new, cum, arr[:, 1], period=total_len)

    _, _, _, w_roll, _ = evaluate_bowl_sdf(rx, rz)
    keep = w_roll < 0.02

    breaks = np.where(~keep)[0]
    if len(breaks) > 0:
        idx = int(breaks[0])
        while not keep[idx % len(keep)]:
            idx += 1
        start_idx = idx % len(keep)
        rx = np.roll(rx, -start_idx)
        rz = np.roll(rz, -start_idx)
        keep = np.roll(keep, -start_idx)
        valid_len = int(np.argmax(~keep)) if not np.all(keep) else len(keep)
        rx = rx[:valid_len]
        rz = rz[:valid_len]

    return list(zip(rx.tolist(), rz.tolist()))


def build_pool_coping(coping_mat):
    """Builds the off-white rounded swimming-pool coping rim tube along the bowl lip."""
    pts = extract_bowl_coping_contour()
    curve_data = bpy.data.curves.new("PoolCoping_Curve", type="CURVE")
    curve_data.dimensions = "3D"
    curve_data.resolution_u = 4
    curve_data.bevel_depth = 0.088
    curve_data.bevel_resolution = 4
    curve_data.use_fill_caps = True

    spline = curve_data.splines.new("POLY")
    spline.points.add(len(pts) - 1)
    for i, (tx, tz) in enumerate(pts):
        spline.points[i].co = (tx, -tz, 0.015, 1.0)

    obj = bpy.data.objects.new("Pacifica_PoolCoping", curve_data)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(coping_mat)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj.select_set(False)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def generate_ocean_texture():
    """Creates a vibrant Pacific Ocean + shoreline wave-foam gradient texture."""
    w, h = 1024, 512
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h  # v=0 is shoreline (z=+26.5), v=1 is offshore (z=+65.0), extended out to +450

    n_wave = 0.5 * np.sin(u * math.tau * 36.0 + v * 12.0) + 0.5 * np.cos(u * math.tau * 84.0 - v * 20.0)
    depth_t = smoothstep5(v / 0.55)
    shallow = np.array([0.02, 0.42, 0.54], dtype=np.float32)
    deep = np.array([0.01, 0.13, 0.28], dtype=np.float32)
    water = shallow[None, None, :] * (1.0 - depth_t[:, :, None]) + deep[None, None, :] * depth_t[:, :, None]
    water += 0.015 * n_wave[:, :, None]

    # Crisp breaking shoreline wave-foam bands
    wave1 = np.exp(-((v - (0.055 + 0.012 * np.sin(u * math.tau * 24.0 + 0.4))) / 0.014) ** 2)
    wave2 = 0.85 * np.exp(-((v - (0.140 + 0.014 * np.cos(u * math.tau * 36.0))) / 0.012) ** 2)
    wave3 = 0.55 * np.exp(-((v - (0.250 + 0.010 * np.sin(u * math.tau * 48.0))) / 0.011) ** 2)
    foam = np.clip(wave1 + wave2 + wave3, 0.0, 1.0)

    foam_col = np.array([0.88, 0.94, 0.96], dtype=np.float32)[None, None, :]
    rgb = water * (1.0 - foam[:, :, None]) + foam_col * foam[:, :, None]
    return numpy_to_blender_image("Pacifica_Ocean_Albedo", np.clip(rgb, 0.0, 1.0), non_color=False)


def build_ocean_strip(ocean_mat):
    """Builds the stylized Pacific Ocean water strip south of the beach (z in [+26.5..+450])."""
    xs_far_w = np.array([-450.0, -280.0], dtype=np.float64)
    xs_mid = np.linspace(-180.0, 180.0, 91)
    xs_far_e = np.array([280.0, 450.0], dtype=np.float64)
    xs = np.concatenate([xs_far_w, xs_mid, xs_far_e])
    zs_near = np.linspace(26.5, 65.0, 32)
    zs_far = np.array([85.0, 130.0, 220.0, 340.0, 450.0], dtype=np.float64)
    zs = np.concatenate([zs_near, zs_far])

    mesh = bpy.data.meshes.new("Pacifica_Ocean_Mesh")
    obj = bpy.data.objects.new("Pacifica_Ocean", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    verts = []
    for iz, tz in enumerate(zs):
        row = []
        for ix, tx in enumerate(xs):
            swell = (
                0.05 * math.sin(float(tz) * 0.50 + math.sin(float(tx) * 0.12))
                + 0.02 * math.cos(float(tx) * 0.22)
            ) * max(0.0, 1.0 - max(0.0, float(tz) - 55.0) / 45.0)
            ty = -0.46 + swell
            row.append(bm.verts.new((float(tx), -float(tz), ty)))
        verts.append(row)

    us = (xs + 450.0) / 900.0
    vs = 1.0 - np.clip((zs - 26.5) / (65.0 - 26.5), 0.0, 1.0)

    for iz in range(len(zs) - 1):
        v0 = float(vs[iz])
        v1 = float(vs[iz + 1])
        for ix in range(len(xs) - 1):
            u0 = float(us[ix])
            u1 = float(us[ix + 1])
            f = bm.faces.new((verts[iz][ix], verts[iz + 1][ix], verts[iz + 1][ix + 1], verts[iz][ix + 1]))
            f.smooth = True
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u0, v1)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u1, v0)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj.data.materials.append(ocean_mat)
    return obj


def build_palm_trees(trunk_mat, frond_mat_a, frond_mat_b):
    """
    Builds 12 lush stylized California Palm Trees around the outer sand apron
    (strictly outside [-29.0..+29.0] x [-22.0..+22.0] so zero skate collision).
    """
    palm_specs = [
        (-28.5, -24.5, 9.2, 0.9, 0.8, 0.4),
        (-16.5, -24.8, 10.4, -0.7, 1.1, 1.2),
        (-4.5, -25.2, 8.6, 0.6, 0.9, 2.3),
        (7.5, -26.5, 9.8, -0.8, 1.0, 0.9),
        (28.5, -25.5, 10.6, 0.8, 0.7, 3.1),
        (30.8, -17.5, 9.5, -1.1, 0.5, 1.8),
        (31.8, -5.0, 10.2, -0.9, 0.8, 0.2),
        (31.5, 9.5, 8.9, -1.0, -0.4, 2.7),
        (30.2, 22.0, 9.6, -0.8, 0.9, 1.5),
        (-31.0, -14.5, 9.4, 1.0, 0.6, 2.1),
        (-32.2, -1.5, 10.5, 0.8, 0.9, 0.7),
        (-31.2, 13.0, 8.8, 1.1, 0.5, 4.0),
    ]

    bm = bmesh.new()
    for tx, tz, height, lean_x, lean_z, yaw in palm_specs:
        base_y = float(evaluate_surface_height(tx, tz)) - 0.15
        segs = 9
        rings = 7
        ring_verts = []
        crown_pos = Vector((tx, -tz, base_y))
        for s in range(segs + 1):
            t = s / segs
            cx = tx + lean_x * (t ** 1.65)
            cz = tz + lean_z * (t ** 1.65)
            cy = base_y + height * t
            crown_pos = Vector((cx, -cz, cy))
            rad = 0.30 * (1.0 - 0.52 * t)
            if 0 < s < segs:
                rad *= 1.0 + 0.09 * math.sin(s * 2.5)
            ring = []
            for k in range(rings):
                ang = (k / rings) * math.tau + yaw
                ring.append(bm.verts.new((cx + math.cos(ang) * rad, -cz + math.sin(ang) * rad, cy)))
            ring_verts.append(ring)

        for s in range(segs):
            for k in range(rings):
                k2 = (k + 1) % rings
                f = bm.faces.new((ring_verts[s][k], ring_verts[s][k2], ring_verts[s + 1][k2], ring_verts[s + 1][k]))
                f.smooth = True
                f.material_index = 0

        # Lush 2-tier California palm fronds (14 full fronds per tree)
        n_fronds = 14
        for fi in range(n_fronds):
            layer = fi % 2
            ang = yaw + (fi / n_fronds) * math.tau + layer * 0.22
            dx = math.cos(ang)
            dy = math.sin(ang)
            frond_len = 3.85 if layer == 0 else 3.15
            pitch_up = 0.38 if layer == 0 else 0.76
            droop = 1.65 if layer == 0 else 1.05
            frond_segs = 6

            left_prev = None
            right_prev = None
            center_prev = None
            for fs in range(frond_segs + 1):
                ft = fs / frond_segs
                dist = frond_len * ft
                fz_off = pitch_up * dist - droop * (ft ** 2.05)
                width = 0.54 * math.sin(max(0.10, ft) * math.pi * 0.90)
                c_pt = Vector((crown_pos.x + dx * dist, crown_pos.y + dy * dist, crown_pos.z + fz_off))
                sx, sy = -dy, dx
                v_c = bm.verts.new(c_pt)
                v_l = bm.verts.new((c_pt.x + sx * width, c_pt.y + sy * width, c_pt.z - 0.18 * width))
                v_r = bm.verts.new((c_pt.x - sx * width, c_pt.y - sy * width, c_pt.z - 0.18 * width))
                if fs > 0:
                    f1 = bm.faces.new((center_prev, left_prev, v_l, v_c))
                    f2 = bm.faces.new((center_prev, v_c, v_r, right_prev))
                    for f in (f1, f2):
                        f.smooth = True
                        f.material_index = 1 if layer == 0 else 2
                center_prev, left_prev, right_prev = v_c, v_l, v_r

    mesh = bpy.data.meshes.new("Pacifica_Palms_Mesh")
    obj = bpy.data.objects.new("Pacifica_Palms", mesh)
    bpy.context.collection.objects.link(obj)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    obj.data.materials.append(trunk_mat)
    obj.data.materials.append(frond_mat_a)
    obj.data.materials.append(frond_mat_b)
    return obj


def add_box(bm, center_three, size_three, mat_idx=0, rot_z=0.0):
    """Adds a clean box in Three.js coords (tx, ty, tz) transformed to Blender coords."""
    tx, ty, tz = center_three
    sx, sy, sz = size_three
    mat = (
        Matrix.Translation((tx, -tz, ty))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Diagonal((sx, sz, sy, 1.0))
    )
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    for f in bm.faces:
        if all(v in verts for v in f.verts):
            f.material_index = mat_idx
    return verts


def build_lifeguard_tower(mats):
    """
    Classic SoCal pastel-blue & crisp-white Lifeguard Tower on the SW beach sand
    at Three.js (-30.8, y, +23.5), facing NE toward the skatepark & sunset.
    mats = [white_wood, pastel_blue_wood, dark_window, red_buoy]
    """
    tx0, tz0 = -30.8, 23.5
    base_y = float(evaluate_surface_height(tx0, tz0))
    rot_z = -0.58

    bm = bmesh.new()

    def local_box(lx, ly, lz, sx, sy, sz, mat_idx=0):
        ca, sa = math.cos(rot_z), math.sin(rot_z)
        wx = tx0 + lx * ca + lz * sa
        wz = tz0 - lx * sa + lz * ca
        add_box(bm, (wx, base_y + ly, wz), (sx, sy, sz), mat_idx=mat_idx, rot_z=rot_z)

    for sx_sign in (-1.2, 1.2):
        for sz_sign in (-1.2, 1.2):
            local_box(sx_sign, 0.9, sz_sign, 0.16, 2.2, 0.16, mat_idx=0)

    local_box(0.0, 2.0, 0.0, 3.3, 0.14, 3.6, mat_idx=0)
    local_box(0.0, 2.55, -1.65, 3.3, 0.08, 0.10, mat_idx=0)
    local_box(-1.55, 2.55, 0.0, 0.10, 0.08, 3.4, mat_idx=0)
    local_box(1.55, 2.55, 0.0, 0.10, 0.08, 3.4, mat_idx=0)
    for step in range(6):
        st = step / 5.0
        local_box(0.0, 0.25 + st * 1.65, -2.9 + st * 1.25, 1.15, 0.12, 0.34, mat_idx=0)

    local_box(0.0, 3.05, 0.15, 2.2, 1.95, 2.2, mat_idx=1)
    local_box(0.0, 3.35, 0.15, 2.26, 0.65, 1.75, mat_idx=2)
    local_box(0.0, 3.35, 0.15, 1.75, 0.65, 2.26, mat_idx=2)
    local_box(0.0, 4.12, 0.15, 2.85, 0.16, 2.85, mat_idx=0)
    local_box(0.0, 4.30, 0.15, 2.15, 0.20, 2.15, mat_idx=0)
    local_box(0.9, 2.45, -1.72, 0.58, 0.16, 0.12, mat_idx=3)

    mesh = bpy.data.meshes.new("Pacifica_LifeguardTower_Mesh")
    obj = bpy.data.objects.new("Pacifica_LifeguardTower", mesh)
    bpy.context.collection.objects.link(obj)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        obj.data.materials.append(m)
    return obj


def build_surfboard_rack_and_benches(mats):
    """
    Builds the wooden surfboard rack with 4 colorful surfboards at (-23.5, -23.0)
    and 3 low coastal boardwalk benches strictly outside the playable area & lidar grid.
    mats = [timber, concrete_bench, board_coral, board_aqua, board_yellow, board_white]
    """
    bm = bmesh.new()

    rx0, rz0 = -20.5, -22.2
    ry0 = float(evaluate_surface_height(rx0, rz0))
    for dx in (-1.05, 1.05):
        add_box(bm, (rx0 + dx, ry0 + 0.65, rz0), (0.12, 1.35, 0.12), mat_idx=0)
        add_box(bm, (rx0 + dx, ry0 + 0.08, rz0), (0.14, 0.12, 0.95), mat_idx=0)
    add_box(bm, (rx0, ry0 + 0.18, rz0), (2.25, 0.10, 0.14), mat_idx=0)
    add_box(bm, (rx0, ry0 + 1.05, rz0 + 0.10), (2.25, 0.10, 0.12), mat_idx=0)

    board_xs = [-0.70, -0.24, 0.24, 0.70]
    for bi, bdx in enumerate(board_xs):
        bx = rx0 + bdx
        mat_idx = 2 + bi
        m = (
            Matrix.Translation((bx, -(rz0 - 0.04), ry0 + 1.02))
            @ Matrix.Rotation(0.18, 4, "X")
            @ Matrix.Diagonal((0.22, 0.045, 1.02, 1.0))
        )
        ret = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0, matrix=m)
        verts = ret["verts"]
        for f in bm.faces:
            if all(v in verts for v in f.verts):
                f.smooth = True
                f.material_index = mat_idx

    bench_specs = [
        (-13.5, -21.8, 0.0),
        (11.5, -21.8, 0.0),
        (28.8, 2.0, math.pi * 0.5),
    ]
    for bx, bz, rot_z in bench_specs:
        by = float(evaluate_surface_height(bx, bz))
        add_box(bm, (bx, by + 0.42, bz), (2.4, 0.12, 0.56), mat_idx=0, rot_z=rot_z)
        ca, sa = math.cos(rot_z), math.sin(rot_z)
        for leg_x in (-0.85, 0.85):
            lx = bx + leg_x * ca
            lz = bz - leg_x * sa
            add_box(bm, (lx, by + 0.20, lz), (0.24, 0.42, 0.50), mat_idx=1, rot_z=rot_z)

    mesh = bpy.data.meshes.new("Pacifica_BeachProps_Mesh")
    obj = bpy.data.objects.new("Pacifica_BeachProps", mesh)
    bpy.context.collection.objects.link(obj)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        obj.data.materials.append(m)
    return obj


# ---------------------------------------------------------------------------
# LiDAR JSON Export & Exactness / Slope Verification
# ---------------------------------------------------------------------------
def export_and_verify_lidar_json():
    xs = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    zs = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    xx, zz = np.meshgrid(xs, zs)
    yy = evaluate_surface_height(xx, zz)

    if np.any(~np.isfinite(yy)):
        raise RuntimeError("NaN or Inf detected in heightfield!")

    dy_dz, dy_dx = np.gradient(yy, LIDAR_STEP, LIDAR_STEP)
    slope_mag = np.hypot(dy_dx, dy_dz)
    playable_mask = (
        (xx >= PLAYABLE_MIN_X) & (xx <= PLAYABLE_MAX_X)
        & (zz >= PLAYABLE_MIN_Z) & (zz <= PLAYABLE_MAX_Z)
    )
    max_slope = float(np.max(slope_mag[playable_mask]))
    max_deg = math.degrees(math.atan(max_slope))
    print(f"Playable Concrete Slope Check: max |grad| = {max_slope:.3f} ({max_deg:.1f} deg)")
    if max_deg >= 65.0:
        raise RuntimeError(f"Slope exceeded 65 deg limit: {max_deg:.1f} deg")

    grid_list = [[round(float(yy[iz, ix]), 3) for ix in range(LIDAR_NX)] for iz in range(LIDAR_NZ)]
    payload = {
        "park": "Pacifica Beach Bowl",
        "xMin": LIDAR_MIN_X,
        "xMax": LIDAR_MAX_X,
        "zMin": LIDAR_MIN_Z,
        "zMax": LIDAR_MAX_Z,
        "nx": LIDAR_NX,
        "nz": LIDAR_NZ,
        "grid": grid_list,
    }
    os.makedirs(os.path.dirname(OUTPUT_LIDAR), exist_ok=True)
    with open(OUTPUT_LIDAR, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    print(f"Exported LiDAR heightfield ({LIDAR_NX}x{LIDAR_NZ}) -> {OUTPUT_LIDAR} ({os.path.getsize(OUTPUT_LIDAR)/1024:.1f} KB)")
    return xx, yy, zz


def verify_glb_against_lidar():
    """Parses the exported GLB binary buffer directly to confirm Three.js (tx, ty, tz) exactness."""
    with open(OUTPUT_GLB, "rb") as f:
        magic, version, total_len = struct.unpack("<III", f.read(12))
        assert magic == 0x46546C67, "Invalid GLB header"
        json_len, json_type = struct.unpack("<II", f.read(8))
        gltf = json.loads(f.read(json_len).decode("utf-8"))
        bin_len, bin_type = struct.unpack("<II", f.read(8))
        bin_blob = f.read(bin_len)

    terrain_mesh = next(m for m in gltf["meshes"] if "Pacifica_Terrain" in m["name"])
    pos_acc_idx = terrain_mesh["primitives"][0]["attributes"]["POSITION"]
    acc = gltf["accessors"][pos_acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    verts = np.frombuffer(bin_blob, dtype=np.float32, count=acc["count"] * 3, offset=offset).reshape(-1, 3)

    in_lidar = (
        (verts[:, 0] >= LIDAR_MIN_X - 1e-4) & (verts[:, 0] <= LIDAR_MAX_X + 1e-4)
        & (verts[:, 2] >= LIDAR_MIN_Z - 1e-4) & (verts[:, 2] <= LIDAR_MAX_Z + 1e-4)
    )
    sub = verts[in_lidar]
    expected_y = evaluate_surface_height(sub[:, 0], sub[:, 2])
    max_err_mm = float(np.max(np.abs(sub[:, 1] - expected_y))) * 1000.0
    print(f"GLB vs Analytical Three.js (tx, ty, tz) Check: {len(sub)} verts, max error = {max_err_mm:.4f} mm")
    print(f"GLB Terrain Three.js BBox min={verts.min(axis=0).round(3)}, max={verts.max(axis=0).round(3)}")
    if max_err_mm > 1.0:
        raise RuntimeError(f"GLB-to-heightfield error exceeded 1mm: {max_err_mm:.4f} mm")


# ---------------------------------------------------------------------------
# Golden Hour 16:9 Hero Preview Render
# ---------------------------------------------------------------------------
def render_hero_thumbnail():
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 540
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = OUTPUT_THUMB

    world = bpy.data.worlds.new("Pacifica_GoldenHour_World")
    scene.world = world
    if not world.use_nodes:
        world.use_nodes = True
    wnodes = world.node_tree.nodes
    wlinks = world.node_tree.links
    wnodes.clear()

    out_node = wnodes.new("ShaderNodeOutputWorld")
    bg_node = wnodes.new("ShaderNodeBackground")
    # Physical Multiple-Scattering sky radiance is ~15-50x standard lights; scale to 0.085 for balanced exposure
    bg_node.inputs["Strength"].default_value = 0.085
    sky_node = wnodes.new("ShaderNodeTexSky")
    sky_node.sky_type = "MULTIPLE_SCATTERING"
    sky_node.sun_disc = True
    sky_node.sun_elevation = math.radians(10.0)
    sky_node.sun_rotation = math.radians(202.0)
    sky_node.air_density = 1.4
    sky_node.aerosol_density = 1.8
    sky_node.ozone_density = 1.4
    wlinks.new(sky_node.outputs["Color"], bg_node.inputs["Color"])
    wlinks.new(bg_node.outputs["Background"], out_node.inputs["Surface"])

    # Golden Hour Directional Sun Key casting sculptural highlights across the bowl & wave walls
    sun_data = bpy.data.lights.new("GoldenSun", type="SUN")
    sun_data.energy = 3.4
    sun_data.color = (1.0, 0.70, 0.40)
    sun_data.angle = math.radians(1.8)
    sun_obj = bpy.data.objects.new("GoldenSun", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_dir = Vector((-18.0, -28.0, 10.5)).normalized()
    sun_obj.rotation_euler = sun_dir.to_track_quat("Z", "Y").to_euler()

    # Soft cool coastal sky fill
    fill_data = bpy.data.lights.new("SkyFill", type="SUN")
    fill_data.energy = 0.90
    fill_data.color = (0.50, 0.74, 1.0)
    fill_obj = bpy.data.objects.new("SkyFill", fill_data)
    scene.collection.objects.link(fill_obj)
    fill_obj.rotation_euler = Vector((16.0, 22.0, 24.0)).normalized().to_track_quat("Z", "Y").to_euler()

    # Elevated NE diagonal camera framing the wave banks, volcano, swimming-pool bowl,
    # boardwalk palms, lifeguard tower, and Pacific Ocean sunset horizon
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 23.0
    cam_data.clip_end = 700.0
    cam_obj = bpy.data.objects.new("HeroCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    cam_pos = Vector((23.8, 22.8, 11.4))
    target_pos = Vector((-6.2, -1.8, -0.2))
    cam_obj.location = cam_pos
    cam_obj.rotation_euler = (target_pos - cam_pos).to_track_quat("-Z", "Y").to_euler()

    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -0.15

    bpy.ops.render.render(write_still=True)
    print(f"Rendered hero thumbnail -> {OUTPUT_THUMB} ({os.path.getsize(OUTPUT_THUMB)/1024:.1f} KB)")


def main():
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    os.makedirs(os.path.dirname(OUTPUT_THUMB), exist_ok=True)

    print("1/5 Generating procedural Pacifica Beach textures...")
    terrain_albedo, terrain_rough = generate_terrain_textures()
    ocean_albedo = generate_ocean_texture()

    terrain_mat = make_pbr_mat(
        "Pacifica_Terrain_Mat",
        roughness=0.75,
        albedo_img=terrain_albedo,
        rough_img=terrain_rough,
        tex_extend="EXTEND",
    )
    coping_mat = make_pbr_mat("Pacifica_PoolCoping_Mat", base_color=(0.90, 0.88, 0.83, 1.0), roughness=0.45)
    ocean_mat = make_pbr_mat(
        "Pacifica_Ocean_Mat",
        roughness=0.38,
        metallic=0.0,
        albedo_img=ocean_albedo,
        tex_extend="EXTEND",
    )
    # Tame grazing-angle Fresnel sky washout so turquoise water stays rich
    ocean_bsdf = ocean_mat.node_tree.nodes.get("Principled BSDF")
    if "Specular IOR Level" in ocean_bsdf.inputs:
        ocean_bsdf.inputs["Specular IOR Level"].default_value = 0.22

    trunk_mat = make_pbr_mat("Palm_Trunk_Mat", base_color=(0.35, 0.23, 0.14, 1.0), roughness=0.88)
    frond_a_mat = make_pbr_mat("Palm_Frond_Sunny_Mat", base_color=(0.15, 0.45, 0.12, 1.0), roughness=0.62)
    frond_b_mat = make_pbr_mat("Palm_Frond_Rich_Mat", base_color=(0.10, 0.35, 0.10, 1.0), roughness=0.66)

    white_wood = make_pbr_mat("Tower_White_Mat", base_color=(0.90, 0.89, 0.85, 1.0), roughness=0.68)
    pastel_blue = make_pbr_mat("Tower_PastelBlue_Mat", base_color=(0.35, 0.68, 0.79, 1.0), roughness=0.64)
    dark_window = make_pbr_mat("Tower_Window_Mat", base_color=(0.05, 0.09, 0.14, 1.0), roughness=0.15)
    red_buoy = make_pbr_mat("Rescue_Buoy_Mat", base_color=(0.86, 0.14, 0.10, 1.0), roughness=0.42)

    timber_mat = make_pbr_mat("Boardwalk_Timber_Mat", base_color=(0.44, 0.27, 0.14, 1.0), roughness=0.78)
    bench_conc_mat = make_pbr_mat("Bench_Concrete_Mat", base_color=(0.72, 0.69, 0.63, 1.0), roughness=0.72)
    board_coral = make_pbr_mat("Surfboard_Coral_Mat", base_color=(0.92, 0.30, 0.16, 1.0), roughness=0.22)
    board_aqua = make_pbr_mat("Surfboard_Aqua_Mat", base_color=(0.10, 0.66, 0.72, 1.0), roughness=0.22)
    board_yellow = make_pbr_mat("Surfboard_Yellow_Mat", base_color=(0.94, 0.74, 0.12, 1.0), roughness=0.22)
    board_white = make_pbr_mat("Surfboard_White_Mat", base_color=(0.92, 0.92, 0.90, 1.0), roughness=0.20)

    print("2/5 Building 3D meshes (terrain, pool coping, ocean, palms, lifeguard tower, props)...")
    build_terrain_mesh(terrain_mat)
    build_pool_coping(coping_mat)
    build_ocean_strip(ocean_mat)
    build_palm_trees(trunk_mat, frond_a_mat, frond_b_mat)
    build_lifeguard_tower([white_wood, pastel_blue, dark_window, red_buoy])
    build_surfboard_rack_and_benches([timber_mat, bench_conc_mat, board_coral, board_aqua, board_yellow, board_white])

    print("3/5 Exporting & verifying pacifica_bowl_lidar.json...")
    export_and_verify_lidar_json()

    print("4/5 Exporting pacifica_bowl_game.glb...")
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_image_format="JPEG",
        export_image_quality=88,
    )
    print(f"Exported GLB -> {OUTPUT_GLB} ({os.path.getsize(OUTPUT_GLB)/(1024*1024):.2f} MB)")
    verify_glb_against_lidar()

    print("5/5 Rendering Golden Hour 16:9 hero thumbnail...")
    render_hero_thumbnail()
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
