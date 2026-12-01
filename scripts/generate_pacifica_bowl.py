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
FAR_SAND_MIN_X = -650.0
FAR_SAND_MAX_X = 650.0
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
# Shoreline & Ocean Layout Constants (shared with Wave 2 Three.js Shaders)
# ---------------------------------------------------------------------------
WET_SAND_START_Z = 21.00      # Dry sand -> wet sand surf wash zone begins (varies +-0.9m organically along X)
OCEAN_MESH_START_Z = 25.50    # Pacifica_Ocean_Water mesh start (tucked under wet sand at y=-0.46m; glTF v=0)
OCEAN_WATERLINE_Z = 25.98     # Exact centimeter-accurate intersection where ocean (y=-0.46) meets wet sand
OCEAN_HORIZON_Z = 450.0       # Pacifica_Ocean_Water offshore extent (glTF v=1)
OCEAN_MEAN_Y = -0.46          # Mean ocean water elevation in Three.js Y-up coordinates


# ---------------------------------------------------------------------------
# Periodic NumPy PBR Texture Toolkit (100% Seamlessly Tileable)
# ---------------------------------------------------------------------------
def _quintic_fade(t):
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def periodic_value_noise(h, w, nx, ny, seed=0):
    """Generates strictly periodic [0, 1] C2-smooth value noise on an (h, w) grid."""
    rng = np.random.default_rng(seed)
    grid = rng.random((ny, nx), dtype=np.float32)
    grid_pad = np.pad(grid, ((0, 1), (0, 1)), mode="wrap")

    yy = (np.arange(h, dtype=np.float32) + 0.5) / h * ny
    xx = (np.arange(w, dtype=np.float32) + 0.5) / w * nx

    iy0 = np.floor(yy).astype(np.int32) % ny
    ix0 = np.floor(xx).astype(np.int32) % nx
    fy = _quintic_fade(yy - np.floor(yy))[:, None]
    fx = _quintic_fade(xx - np.floor(xx))[None, :]

    v00 = grid_pad[iy0[:, None], ix0[None, :]]
    v10 = grid_pad[iy0[:, None], ix0[None, :] + 1]
    v01 = grid_pad[iy0[:, None] + 1, ix0[None, :]]
    v11 = grid_pad[iy0[:, None] + 1, ix0[None, :] + 1]

    vx0 = v00 + (v10 - v00) * fx
    vx1 = v01 + (v11 - v01) * fx
    return vx0 + (vx1 - vx0) * fy


def periodic_fbm(h, w, base_freq=8, octaves=5, lacunarity=2, gain=0.5, seed=10):
    """Zero-centered periodic multi-octave FBM in roughly [-1, 1]."""
    total = np.zeros((h, w), dtype=np.float32)
    amp = 1.0
    amp_sum = 0.0
    freq = int(base_freq)
    for o in range(octaves):
        n = periodic_value_noise(h, w, min(w, freq), min(h, freq), seed=seed + o * 31)
        total += (n * 2.0 - 1.0) * amp
        amp_sum += amp
        amp *= gain
        freq *= lacunarity
    return total / max(1e-6, amp_sum)


def periodic_worley(h, w, n_cells=16, seed=99):
    """Fast vectorized periodic F1 cellular distance normalized to [0, 1]."""
    rng = np.random.default_rng(seed)
    pts_x = rng.random((n_cells, n_cells), dtype=np.float32)
    pts_y = rng.random((n_cells, n_cells), dtype=np.float32)

    yy = (np.arange(h, dtype=np.float32) + 0.5) / h * n_cells
    xx = (np.arange(w, dtype=np.float32) + 0.5) / w * n_cells
    cy = np.floor(yy).astype(np.int32)
    cx = np.floor(xx).astype(np.int32)

    min_d2 = np.full((h, w), 10.0, dtype=np.float32)
    for dy in (-1, 0, 1):
        ny = (cy + dy) % n_cells
        for dx in (-1, 0, 1):
            nx = (cx + dx) % n_cells
            px = (cx + dx)[None, :].astype(np.float32) + pts_x[ny[:, None], nx[None, :]]
            py = (cy + dy)[:, None].astype(np.float32) + pts_y[ny[:, None], nx[None, :]]
            d2 = (xx[None, :] - px) ** 2 + (yy[:, None] - py) ** 2
            min_d2 = np.minimum(min_d2, d2)
    return np.clip(np.sqrt(min_d2), 0.0, 1.2).astype(np.float32)


def height_to_normal(height_map, strength=2.0, periodic=True):
    """
    Converts a heightfield array (h, w) into an OpenGL tangent-space Normal Map RGB [0..1].
    Note: numpy_to_blender_image flips rows vertically (row 0 = top = +V), so +V is -row.
    """
    h = height_map.astype(np.float32)
    if periodic:
        # Scharr-weighted periodic derivatives for crisp, isotropic normal maps
        h_l = np.roll(h, 1, axis=1)
        h_r = np.roll(h, -1, axis=1)
        h_u = np.roll(h, 1, axis=0)   # +V (upward in image)
        h_d = np.roll(h, -1, axis=0)  # -V (downward in image)
    else:
        hp = np.pad(h, 1, mode="edge")
        h_l = hp[1:-1, :-2]
        h_r = hp[1:-1, 2:]
        h_u = hp[:-2, 1:-1]
        h_d = hp[2:, 1:-1]

    dh_du = (h_r - h_l) * 0.5 * strength
    dh_dv = (h_u - h_d) * 0.5 * strength

    nx = -dh_du
    ny = -dh_dv
    nz = np.ones_like(nx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    n_rgb = np.stack([nx * inv_len * 0.5 + 0.5, ny * inv_len * 0.5 + 0.5, nz * inv_len * 0.5 + 0.5], axis=-1)
    return np.clip(n_rgb, 0.0, 1.0).astype(np.float32)


def dilate_alpha_rgb(rgba, iterations=8):
    """Bleeds opaque edge colors outward into alpha=0 pixels to prevent dark mipmap fringes."""
    out = rgba.copy()
    rgb = out[:, :, :3]
    mask = out[:, :, 3] > 0.15
    for _ in range(iterations):
        padded_rgb = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
        padded_m = np.pad(mask.astype(np.float32), ((1, 1), (1, 1)), mode="edge")
        acc_rgb = np.zeros_like(rgb)
        acc_w = np.zeros(mask.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ys = slice(1 + dy, 1 + dy + rgb.shape[0])
                xs = slice(1 + dx, 1 + dx + rgb.shape[1])
                w = padded_m[ys, xs]
                acc_rgb += padded_rgb[ys, xs] * w[:, :, None]
                acc_w += w
        fill = (~mask) & (acc_w > 0.5)
        rgb[fill] = acc_rgb[fill] / acc_w[fill, None]
        mask = mask | fill
    out[:, :, :3] = rgb
    return out


def srgb_to_linear(c):
    c = np.asarray(c, dtype=np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(np.asarray(c, dtype=np.float64), 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * (c ** (1.0 / 2.4)) - 0.055)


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


# ---------------------------------------------------------------------------
# PBR Texture Generators
# ---------------------------------------------------------------------------
# Exact sRGB anchor colors used so Concrete + Windblown Sand blend matches Beach Sand seamlessly
CONC_TILE_MEAN_SRGB = np.array([0.85, 0.81, 0.75], dtype=np.float64)
CONC_TARGET_SRGB = np.array([0.75, 0.71, 0.65], dtype=np.float64)
SAND_TILE_MEAN_SRGB = np.array([0.77, 0.61, 0.39], dtype=np.float64)


def generate_concrete_textures():
    """
    Generates high-frequency 4m x 4m seamless concrete PBR maps (1024x1024 = 3.9mm/px)
    for both Shotcrete/Bowl and Saw-Cut Flat Slabs, plus park-wide Macro Roughness & AO maps
    with analytical bowl AO, urethane wheel carve arcs, and 1.2m windblown sand perimeter.
    """
    s = 1024
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    # Multi-scale troweled concrete grain + fine sand/pebble aggregate + air pores
    n_macro = periodic_fbm(s, s, base_freq=4, octaves=4, seed=101)
    n_mid = periodic_fbm(s, s, base_freq=24, octaves=4, seed=102)
    n_fine = periodic_fbm(s, s, base_freq=128, octaves=3, seed=103)
    n_grit = periodic_value_noise(s, s, 512, 512, seed=104) * 2.0 - 1.0

    # Curved troweling sweeps
    trowel = np.sin((u * 2.0 + 0.35 * n_macro) * math.tau) * np.cos((v * 2.0 - 0.35 * n_macro) * math.tau)
    # Fine concrete pores & aggregate flecks
    worley_agg = periodic_worley(s, s, n_cells=96, seed=105)
    pores = np.clip((0.18 - worley_agg) / 0.18, 0.0, 1.0) ** 1.6
    specks_dark = np.clip((n_grit - 0.58) / 0.42, 0.0, 1.0)
    specks_light = np.clip((-n_grit - 0.62) / 0.38, 0.0, 1.0)

    # Concrete surface heightfield (used for crisp 3.9mm/px normal map)
    h_base = (
        0.16 * n_macro
        + 0.12 * trowel
        + 0.24 * n_mid
        + 0.30 * n_fine
        + 0.18 * n_grit
        - 0.55 * pores
    )

    # Warm neutral-bright California concrete base (modulated by linear VERTEX_COLOR in scene)
    base_rgb = np.empty((s, s, 3), dtype=np.float32)
    lum_var = 0.042 * n_macro + 0.025 * trowel + 0.028 * n_mid + 0.018 * n_fine + 0.012 * n_grit
    base_rgb[:, :, 0] = CONC_TILE_MEAN_SRGB[0] + lum_var - 0.11 * pores - 0.09 * specks_dark + 0.06 * specks_light
    base_rgb[:, :, 1] = CONC_TILE_MEAN_SRGB[1] + lum_var * 0.96 - 0.11 * pores - 0.09 * specks_dark + 0.05 * specks_light
    base_rgb[:, :, 2] = CONC_TILE_MEAN_SRGB[2] + lum_var * 0.90 - 0.10 * pores - 0.08 * specks_dark + 0.04 * specks_light
    base_rgb = np.clip(base_rgb, 0.0, 1.0)

    conc_albedo = numpy_to_blender_image("Pacifica_Concrete_Albedo", base_rgb, non_color=False)
    conc_normal = numpy_to_blender_image("Pacifica_Concrete_Normal", height_to_normal(h_base, strength=3.1), non_color=True)

    # --- Flat Slab variant with crisp 4m x 4m saw-cut expansion joints ---
    du = np.minimum(u, 1.0 - u)
    dv = np.minimum(v, 1.0 - v)
    dist_joint = np.minimum(du, dv)  # normalized over 4m tile -> 0.0025 = 1cm half-width
    joint_groove = np.exp(-((dist_joint) / 0.0040) ** 2)
    chamfer_lip = np.exp(-((dist_joint - 0.0072) / 0.0028) ** 2) * (0.6 + 0.4 * n_fine)

    slab_rgb = base_rgb * (1.0 - 0.40 * joint_groove[:, :, None]) + 0.035 * chamfer_lip[:, :, None]
    slab_h = h_base - 1.85 * joint_groove + 0.15 * chamfer_lip

    slab_albedo = numpy_to_blender_image("Pacifica_ConcreteSlab_Albedo", np.clip(slab_rgb, 0.0, 1.0), non_color=False)
    slab_normal = numpy_to_blender_image("Pacifica_ConcreteSlab_Normal", height_to_normal(slab_h, strength=3.3), non_color=True)
    conc_actual_lin = srgb_to_linear(base_rgb).mean(axis=(0, 1))

    # --- Park-wide Macro Roughness & AO/Wear Maps (1536 x 1152 over [-28..28] x [-21..21], ~3.6cm/px) ---
    mw, mh = 1536, 1152
    myy, mxx = np.mgrid[0:mh, 0:mw].astype(np.float32)
    mu = (mxx + 0.5) / mw
    mv = (myy + 0.5) / mh
    wx = LIDAR_MIN_X + mu * (LIDAR_MAX_X - LIDAR_MIN_X)
    wz = LIDAR_MIN_Z + mv * (LIDAR_MAX_Z - LIDAR_MIN_Z)

    ty, info = evaluate_surface_details(wx, wz)
    d_bowl = info["d_bowl"]
    u_wall = info["u_wall"]
    w_rollin = info["w_rollin"]
    d_deck = info["d_deck"]
    wave_y = info["wave_y"]
    berm_y = info["berm_y"]
    volcano_y = info["volcano_y"]

    mn_macro = periodic_fbm(mh, mw, base_freq=8, octaves=4, seed=201)
    mn_fine = periodic_fbm(mh, mw, base_freq=64, octaves=3, seed=202)

    # Windblown sand-over-concrete drift mask along outermost ~1.2m concrete perimeter
    sand_drift = 0.48 * mn_macro + 0.14 * mn_fine
    sand_over_conc = smoothstep5((d_deck + sand_drift + 1.15) / 1.55)

    # Skated/polished flow paths (bowl walls, roll-in, wave walls, volcano) vs matte concrete pores
    skated_bowl = smoothstep5((u_wall - 0.12) / 0.28) * (1.0 - 0.45 * smoothstep5((u_wall - 0.88) / 0.12)) * (d_bowl < 0.0)
    skated_wave = np.clip(np.maximum(wave_y, berm_y) / 0.45, 0.0, 1.0)
    skated_volc = np.clip(volcano_y / 0.30, 0.0, 1.0)
    skated_roll = w_rollin * 0.85
    skated_mask = np.clip(np.maximum(np.maximum(skated_bowl, skated_wave), np.maximum(skated_volc, skated_roll)), 0.0, 1.0)

    # Roughness: 0.82-0.88 matte deck -> 0.56-0.68 smooth troweled/skated bowl & waves -> 0.91 windblown sand edge
    rough = 0.83 + 0.06 * mn_fine + 0.03 * mn_macro
    rough = rough * (1.0 - skated_mask) + (0.61 + 0.05 * mn_fine) * skated_mask
    rough = rough * (1.0 - sand_over_conc) + (0.91 + 0.02 * mn_fine) * sand_over_conc
    rough_rgb = np.repeat(np.clip(rough, 0.45, 0.96)[:, :, None], 3, axis=-1).astype(np.float32)

    # Analytical Grounded Ambient Occlusion + Crisp Urethane Wheel Carve Arcs
    ao = np.ones((mh, mw), dtype=np.float32)
    # Bowl floor & deep pocket occlusion
    bowl_depth_ao = np.clip(-ty / 2.10, 0.0, 1.0)
    bowl_curve_ao = np.exp(-((u_wall - 0.72) / 0.26) ** 2) * (d_bowl < 0.0)
    ao *= 1.0 - 0.24 * bowl_depth_ao - 0.10 * bowl_curve_ao
    # Wave, counter-berm & volcano concave base crease occlusion
    ao *= 1.0 - 0.14 * np.exp(-((wave_y - 0.16) / 0.22) ** 2) * np.clip(wave_y / 0.05, 0.0, 1.0)
    ao *= 1.0 - 0.12 * np.exp(-((berm_y - 0.14) / 0.20) ** 2) * np.clip(berm_y / 0.05, 0.0, 1.0)
    ao *= 1.0 - 0.10 * np.exp(-((volcano_y - 0.12) / 0.18) ** 2) * np.clip(volcano_y / 0.05, 0.0, 1.0)

    # Sweeping urethane wheel carve marks along bowl walls and wave faces
    carve_mask = np.zeros((mh, mw), dtype=np.float32)
    for cx, cz, r_min, r_max, freq_t, ph in [
        (DEEP_BOWL_CENTER[0], DEEP_BOWL_CENTER[1], 4.8, 6.7, 3.0, 0.3),
        (SHALLOW_BOWL_CENTER[0], SHALLOW_BOWL_CENTER[1], 4.0, 5.6, 2.0, 1.4),
        (CLOVER_POCKET_CENTER[0], CLOVER_POCKET_CENTER[1], 3.4, 4.9, 3.0, 2.1),
    ]:
        rr = np.hypot(wx - cx, wz - cz)
        tt = np.arctan2(wz - cz, wx - cx)
        for tr_idx in range(4):
            r_track = r_min + (r_max - r_min) * (0.18 + 0.22 * tr_idx) + 0.36 * np.sin(tt * freq_t + ph + tr_idx * 1.1)
            band = np.exp(-((rr - r_track) / 0.085) ** 2)
            # Only carve inside bowl walls (not across flat deck)
            in_wall = (d_bowl < -0.20) & (u_wall < 0.92) & (w_rollin < 0.35)
            carve_mask = np.maximum(carve_mask, band * in_wall * (0.55 + 0.45 * np.sin(tt * 2.0 + tr_idx)))

    # Wave & counter-berm surf carve arcs
    phi_w = np.arctan2((wz - WAVE_ARC_CENTER[1]) / WAVE_ARC_RZ, (wx - WAVE_ARC_CENTER[0]) / WAVE_ARC_RX)
    for tr_idx in range(4):
        target_y = 0.45 + tr_idx * 0.26 + 0.14 * np.sin(phi_w * 4.0 + tr_idx * 1.5)
        band = np.exp(-((wave_y - target_y) / 0.09) ** 2) * (wave_y > 0.22)
        carve_mask = np.maximum(carve_mask, band * 0.85)
    for tr_idx in range(3):
        target_by = 0.35 + tr_idx * 0.24
        band = np.exp(-((berm_y - target_by) / 0.09) ** 2) * (berm_y > 0.20)
        carve_mask = np.maximum(carve_mask, band * 0.80)

    ao *= 1.0 - 0.18 * carve_mask * (0.6 + 0.4 * mn_fine)
    ao_rgb = np.repeat(np.clip(ao, 0.45, 1.0)[:, :, None], 3, axis=-1).astype(np.float32)

    rough_macro = numpy_to_blender_image("Pacifica_Concrete_Roughness_Macro", rough_rgb, non_color=True)
    ao_macro = numpy_to_blender_image("Pacifica_Concrete_AO_Macro", ao_rgb, non_color=True)
    return conc_albedo, conc_normal, slab_albedo, slab_normal, rough_macro, ao_macro, conc_actual_lin


def generate_pool_tile_textures():
    """
    Crisp 512x512 seamless turquoise ceramic swimming-pool tile PBR maps (6x5 tiles)
    with recessed normal-mapped grout seams, per-tile glaze color variation, and glossy glaze roughness.
    """
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    cols, rows = 6.0, 5.0
    tu = u * cols
    tv = v * rows
    iu = np.floor(tu)
    iv = np.floor(tv)
    fu = tu - iu
    fv = tv - iv

    # Distance to nearest grout joint in normalized tile coords
    du = np.minimum(fu, 1.0 - fu)
    dv = np.minimum(fv, 1.0 - fv)
    d_edge = np.minimum(du, dv)

    grout_w = 0.045
    grout_mask = 1.0 - smoothstep5((d_edge - grout_w * 0.55) / (grout_w * 0.60))

    # Handmade pillow-bevel ceramic face height + recessed cement grout
    tile_dome = np.clip(np.sin(fu * math.pi) * np.sin(fv * math.pi), 0.0, 1.0) ** 0.35
    grout_noise = periodic_fbm(s, s, base_freq=32, octaves=3, seed=301)
    glaze_ripple = periodic_fbm(s, s, base_freq=12, octaves=3, seed=302)
    h_tile = (0.85 + 0.15 * tile_dome + 0.05 * glaze_ripple) * (1.0 - grout_mask) + (-0.35 + 0.14 * grout_noise) * grout_mask

    # Deterministic per-tile turquoise/aqua ceramic glaze variation
    h1 = np.sin(iu * 12.9898 + iv * 78.233) * 43758.5453
    h2 = np.sin(iu * 39.346 + iv * 11.135) * 24634.6345
    r1 = h1 - np.floor(h1) - 0.5
    r2 = h2 - np.floor(h2) - 0.5

    # Rich SoCal pool turquoise-aqua glaze with darker fired edge pooling
    edge_pool = 1.0 - 0.18 * np.exp(-((d_edge - grout_w) / 0.065) ** 2)
    tile_r = (0.040 + 0.032 * r1 + 0.015 * glaze_ripple) * edge_pool
    tile_g = (0.540 + 0.090 * r1 + 0.040 * r2 + 0.020 * glaze_ripple) * edge_pool
    tile_b = (0.650 + 0.095 * r2 - 0.025 * r1 + 0.022 * glaze_ripple) * edge_pool
    tile_col = np.stack([tile_r, tile_g, tile_b], axis=-1)

    grout_col = np.stack([
        0.84 + 0.04 * grout_noise,
        0.87 + 0.04 * grout_noise,
        0.85 + 0.04 * grout_noise,
    ], axis=-1)

    albedo = np.clip(tile_col * (1.0 - grout_mask[:, :, None]) + grout_col * grout_mask[:, :, None], 0.0, 1.0).astype(np.float32)
    normal = height_to_normal(h_tile, strength=4.0, periodic=True)

    # Glossy glazed ceramic (0.16-0.22) vs matte sandy cement grout (0.90)
    rough = (0.18 + 0.04 * r1 + 0.02 * glaze_ripple) * (1.0 - grout_mask) + (0.90 + 0.04 * grout_noise) * grout_mask
    rough_rgb = np.repeat(np.clip(rough, 0.14, 0.96)[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Pacifica_PoolTiles_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Pacifica_PoolTiles_Normal", normal, non_color=True),
        numpy_to_blender_image("Pacifica_PoolTiles_Roughness", rough_rgb, non_color=True),
    )


def generate_coping_textures():
    """
    Weathered off-white precast concrete pool coping (512x512):
    u = along bowl rim (4 precast blocks per tile), v = around tube ring (top grind lip around v=0.35..0.55).
    """
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s  # v in [0..1] around coping cross-section

    n_macro = periodic_fbm(s, s, base_freq=6, octaves=4, seed=401)
    n_fine = periodic_fbm(s, s, base_freq=48, octaves=3, seed=402)
    pores = np.clip((0.17 - periodic_worley(s, s, n_cells=56, seed=403)) / 0.17, 0.0, 1.0)

    # 4 precast coping stone joints per tile along u
    bu = np.mod(u * 4.0, 1.0)
    d_block = np.minimum(bu, 1.0 - bu)
    block_seam = np.exp(-(d_block / 0.016) ** 2)

    # Top/inner truck-grind & wax scuff band around v ~ 0.30..0.58
    grind_band = np.exp(-((v - 0.42) / 0.13) ** 2) * (0.65 + 0.35 * np.sin(u * math.tau * 7.0 + 1.5 * n_macro))
    grind_streaks = np.clip(0.5 + 0.5 * np.sin(u * math.tau * 24.0 + 3.0 * n_macro), 0.0, 1.0) * grind_band

    h_cop = 0.22 * n_macro + 0.30 * n_fine - 0.55 * pores - 0.90 * block_seam - 0.18 * grind_streaks

    col_r = 0.93 + 0.025 * n_macro + 0.018 * n_fine - 0.09 * pores - 0.20 * block_seam - 0.16 * grind_streaks
    col_g = 0.91 + 0.025 * n_macro + 0.018 * n_fine - 0.09 * pores - 0.20 * block_seam - 0.18 * grind_streaks
    col_b = 0.87 + 0.025 * n_macro + 0.018 * n_fine - 0.08 * pores - 0.18 * block_seam - 0.17 * grind_streaks
    albedo = np.clip(np.stack([col_r, col_g, col_b], axis=-1), 0.0, 1.0).astype(np.float32)
    normal = height_to_normal(h_cop, strength=2.2, periodic=True)

    # Waxed/ground top lip (0.42-0.50) vs matte weathered concrete coping sides (0.72)
    rough = 0.72 + 0.06 * n_fine + 0.10 * pores - 0.28 * grind_band
    rough_rgb = np.repeat(np.clip(rough, 0.38, 0.88)[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Pacifica_Coping_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Pacifica_Coping_Normal", normal, non_color=True),
        numpy_to_blender_image("Pacifica_Coping_Roughness", rough_rgb, non_color=True),
    )


def evaluate_swash_contour(wx):
    """Organic curved shoreline swash contour z_swash(x) where dry sand transitions to wet sand."""
    return WET_SAND_START_Z + 0.85 * np.sin(wx * 0.13 + 0.4) + 0.45 * np.cos(wx * 0.29 - 0.7)


def generate_sand_textures():
    """
    1024x1024 seamless golden California beach sand PBR (6m x 6m tile = 5.8mm/px)
    with asymmetric wind-blown sand ripples, silica micro-grain, and a 512x512 Macro Roughness Map
    transitioning smoothly from dry matte sand (0.90) to mirror-glossy wet shoreline sand (0.14).
    """
    s = 1024
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    n_macro = periodic_fbm(s, s, base_freq=4, octaves=4, seed=501)
    n_mid = periodic_fbm(s, s, base_freq=24, octaves=3, seed=502)
    n_grain = periodic_value_noise(s, s, 512, 512, seed=503) * 2.0 - 1.0
    n_sparkle = periodic_value_noise(s, s, 512, 512, seed=504)

    # Organic wind-blown sand ripples (periodic integer cycles across 6m tile + FBM phase warp)
    phase = (u * 5.0 + v * 11.0) * math.tau + 1.8 * n_macro + 0.5 * n_mid
    ripple = np.sin(phase + 0.42 * np.sin(phase))
    ripple_slope = np.cos(phase + 0.42 * np.sin(phase))

    h_sand = 0.52 * ripple + 0.18 * n_macro + 0.14 * n_mid + 0.22 * n_grain

    # Golden sand color + bright sunward ripple crests + fine silica/shell flecks
    shell_light = np.clip((n_sparkle - 0.86) / 0.14, 0.0, 1.0) * 0.08
    mineral_dark = np.clip((0.12 - n_sparkle) / 0.12, 0.0, 1.0) * 0.07
    sand_r = SAND_TILE_MEAN_SRGB[0] + 0.028 * ripple + 0.018 * ripple_slope + 0.022 * n_macro + 0.020 * n_grain + shell_light - mineral_dark
    sand_g = SAND_TILE_MEAN_SRGB[1] + 0.024 * ripple + 0.016 * ripple_slope + 0.020 * n_macro + 0.018 * n_grain + shell_light - mineral_dark
    sand_b = SAND_TILE_MEAN_SRGB[2] + 0.018 * ripple + 0.012 * ripple_slope + 0.016 * n_macro + 0.015 * n_grain + shell_light - mineral_dark * 0.7

    albedo = np.clip(np.stack([sand_r, sand_g, sand_b], axis=-1), 0.0, 1.0).astype(np.float32)
    normal = height_to_normal(h_sand, strength=1.55, periodic=True)
    sand_actual_lin = srgb_to_linear(albedo).mean(axis=(0, 1))

    # --- Macro Wet-Sand Roughness Map (512x512 over TEX_MIN..TEX_MAX) ---
    rw, rh = 512, 512
    ryy, rxx = np.mgrid[0:rh, 0:rw].astype(np.float32)
    ru = (rxx + 0.5) / rw
    rv = (ryy + 0.5) / rh
    wx = TEX_MIN_X + ru * (TEX_MAX_X - TEX_MIN_X)
    wz = TEX_MIN_Z + rv * (TEX_MAX_Z - TEX_MIN_Z)

    z_swash = evaluate_swash_contour(wx)
    wet_t = smoothstep5((wz - z_swash) / 2.80)
    # Subtle swash wave-line meniscus variation
    wet_noise = periodic_fbm(rh, rw, base_freq=8, octaves=3, seed=505)
    rough = 0.90 + 0.03 * wet_noise
    rough = rough * (1.0 - wet_t) + (0.11 + 0.05 * (1.0 - wet_t) + 0.02 * wet_noise) * wet_t
    rough_rgb = np.repeat(np.clip(rough, 0.10, 0.95)[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Pacifica_Sand_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Pacifica_Sand_Normal", normal, non_color=True),
        numpy_to_blender_image("Pacifica_Sand_Roughness_Macro", rough_rgb, non_color=True),
        sand_actual_lin,
    )


def generate_ocean_textures():
    """
    Generates Pacific Ocean Albedo (1024x1024, shoreline at top row = glTF v=0 -> horizon at bottom = glTF v=1)
    and a seamless multi-directional capillary/swell Normal Map (512x512) so golden-hour sunlight sparkles naturally.
    """
    w, h = 1024, 1024
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx + 0.5) / w
    v = (yy + 0.5) / h  # top row (yy=0) -> Blender uv.y=1 -> glTF v=0 (shoreline)

    n_swell = periodic_fbm(h, w, base_freq=14, octaves=4, seed=601)
    n_foam = periodic_fbm(h, w, base_freq=36, octaves=4, seed=603)
    # Depth ramp concentrated near shoreline (v in [0..0.16] spans ~25.5m..93m offshore)
    depth_t = smoothstep5((v - 0.004) / 0.13)
    shallow = np.array([0.025, 0.43, 0.52], dtype=np.float32)
    mid_sea = np.array([0.012, 0.21, 0.37], dtype=np.float32)
    deep_sea = np.array([0.008, 0.10, 0.23], dtype=np.float32)

    water = shallow[None, None, :] * (1.0 - depth_t[:, :, None]) + mid_sea[None, None, :] * depth_t[:, :, None]
    far_t = smoothstep5((v - 0.08) / 0.38)
    water = water * (1.0 - far_t[:, :, None]) + deep_sea[None, None, :] * far_t[:, :, None]
    water += 0.016 * n_swell[:, :, None]

    # Natural undulating lacy shoreline surf foam (no laser-straight lines toward horizon!)
    shore_curve = 0.0045 * np.sin(u * math.tau * 5.0 + 0.4) + 0.0028 * np.cos(u * math.tau * 13.0) + 0.0022 * n_swell
    lacy = np.clip(0.55 + 0.55 * n_foam, 0.0, 1.0)
    swash = 0.80 * np.exp(-((v - (0.004 + shore_curve)) / 0.0038) ** 2) * lacy
    breaker1 = 0.85 * np.exp(-((v - (0.015 + 1.2 * shore_curve)) / 0.0052) ** 2) * np.clip(0.45 + 0.55 * np.sin(u * math.tau * 19.0 + n_swell * 3.0), 0.0, 1.0) * lacy
    breaker2 = 0.65 * np.exp(-((v - (0.032 - shore_curve)) / 0.0048) ** 2) * np.clip(0.40 + 0.60 * np.cos(u * math.tau * 27.0 + n_swell * 2.5), 0.0, 1.0) * lacy
    breaker3 = 0.38 * np.exp(-((v - (0.052 + 0.8 * shore_curve)) / 0.0042) ** 2) * lacy
    foam = np.clip(swash + breaker1 + breaker2 + breaker3, 0.0, 1.0)
    foam_col = np.array([0.89, 0.94, 0.96], dtype=np.float32)[None, None, :]
    albedo = np.clip(water * (1.0 - foam[:, :, None]) + foam_col * foam[:, :, None], 0.0, 1.0).astype(np.float32)

    # Seamless multi-directional ocean wave & capillary ripple normal map (512x512)
    ns = 512
    nyy, nxx = np.mgrid[0:ns, 0:ns].astype(np.float32)
    nu = (nxx + 0.5) / ns
    nv = (nyy + 0.5) / ns
    h_wave = (
        0.42 * np.sin((nv * 4.0 + 0.15 * np.sin(nu * math.tau * 2.0)) * math.tau)
        + 0.24 * np.sin((nv * 9.0 + nu * 3.0) * math.tau + 0.8)
        + 0.18 * np.sin((nv * 15.0 - nu * 5.0) * math.tau + 2.1)
        + 0.22 * periodic_fbm(ns, ns, base_freq=18, octaves=4, seed=602)
    )
    normal = height_to_normal(h_wave, strength=1.35, periodic=True)

    return (
        numpy_to_blender_image("Pacifica_Ocean_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Pacifica_Ocean_Normal", normal, non_color=True),
    )


def generate_palm_textures():
    """
    Generates authentic Southern California Washingtonia robusta fan-palm textures:
      1. Bark Albedo + Normal (512x512): Horizontally ringed fibrous grey-brown trunk
      2. Thatch Skirt RGBA (512x512): Golden-tan shaggy dried dead palm fronds
      3. Palmate Fan-Frond RGBA (512x512) + Normal (512x512):
         Slender thorny petiole radiating into 30 pleated V-folded pointed fan leaflets!
    """
    # --- 1. Ringed Palm Bark (512x512) ---
    bs = 512
    yy, xx = np.mgrid[0:bs, 0:bs].astype(np.float32)
    bu = (xx + 0.5) / bs
    bv = (yy + 0.5) / bs

    n_vert = periodic_fbm(bs, bs, base_freq=24, octaves=3, seed=701)
    n_macro = periodic_fbm(bs, bs, base_freq=6, octaves=3, seed=702)
    ring_phase = bv * 28.0 + 0.45 * n_macro + 0.15 * np.sin(bu * math.tau * 3.0)
    rings = np.sin(ring_phase * math.tau)
    ring_scar = np.exp(-((np.mod(ring_phase, 1.0) - 0.5) / 0.14) ** 2)
    fibers = np.sin(bu * math.tau * 42.0 + 2.5 * n_vert)

    h_bark = 0.45 * rings + 0.35 * ring_scar + 0.25 * fibers + 0.20 * n_vert
    bark_r = 0.38 + 0.06 * n_macro + 0.04 * rings - 0.09 * ring_scar + 0.03 * fibers
    bark_g = 0.33 + 0.05 * n_macro + 0.035 * rings - 0.08 * ring_scar + 0.025 * fibers
    bark_b = 0.27 + 0.04 * n_macro + 0.03 * rings - 0.07 * ring_scar + 0.02 * fibers
    bark_albedo = np.clip(np.stack([bark_r, bark_g, bark_b], axis=-1), 0.0, 1.0).astype(np.float32)
    bark_normal = height_to_normal(h_bark, strength=2.6, periodic=True)

    # --- 2. Dried-Frond Petticoat Thatch Skirt (512x512 RGBA) ---
    ts = 512
    tyy, txx = np.mgrid[0:ts, 0:ts].astype(np.float32)
    tu = (txx + 0.5) / ts
    tv = (tyy + 0.5) / ts  # tv=0 top (collar), tv=1 bottom (ragged frayed hanging tips)

    thatch_noise = periodic_fbm(ts, ts, base_freq=16, octaves=4, seed=703)
    # 18 drooping overlapping dried frond strips hanging downward
    strip_phase = tu * 18.0 + 0.18 * np.sin(tv * 6.0) + 0.22 * thatch_noise
    strip_id = np.floor(strip_phase)
    strip_f = np.abs(strip_phase - strip_id - 0.5) * 2.0  # 0 at center rib, 1 at edge
    strip_len = 0.70 + 0.28 * np.sin(strip_id * 19.31 + 0.5)
    taper = np.clip(1.0 - smoothstep5((tv - 0.35) / max(0.05, 0.55)) * 0.72, 0.12, 1.0)
    alpha_th = ((strip_f < taper) & (tv < strip_len)).astype(np.float32)
    # Solid fibrous collar near top (tv < 0.28)
    alpha_th = np.maximum(alpha_th, 1.0 - smoothstep5((tv - 0.22) / 0.10))

    th_r = 0.52 + 0.08 * thatch_noise - 0.12 * strip_f + 0.06 * tv
    th_g = 0.40 + 0.07 * thatch_noise - 0.10 * strip_f + 0.04 * tv
    th_b = 0.23 + 0.05 * thatch_noise - 0.07 * strip_f + 0.02 * tv
    th_rgba = np.stack([np.clip(th_r, 0, 1), np.clip(th_g, 0, 1), np.clip(th_b, 0, 1), alpha_th], axis=-1).astype(np.float32)
    th_rgba = dilate_alpha_rgb(th_rgba, iterations=8)

    # --- 3. Botanical Palmate Fan-Palm Leaf (512x512 RGBA + Normal) ---
    fs = 512
    fyy, fxx = np.mgrid[0:fs, 0:fs].astype(np.float32)
    # Map so row fs-1 (bottom of numpy array -> uv.y = 0) is petiole base, row 0 (top -> uv.y = 1) is fan tip
    fx = ((fxx + 0.5) / fs - 0.5) * 2.0        # [-1, +1] left-to-right
    fy = 1.0 - (fyy + 0.5) / fs                # [0, 1] bottom-to-top (matches Blender uv.y!)

    hastula_y = 0.27
    dx = fx
    dy = fy - hastula_y
    r = np.hypot(dx, dy)
    theta = np.arctan2(dx, dy)  # 0 straight ahead, +-pi/2 sides

    # Petiole stalk from fy=0 to hastula_y with tiny curved edge thorns
    pet_half_w = 0.026 * (1.0 - 0.42 * np.clip(fy / hastula_y, 0.0, 1.0))
    thorn = 0.016 * np.clip(np.sin(fy * 95.0) ** 8, 0.0, 1.0) * (fy > 0.03) * (fy < hastula_y - 0.02)
    in_petiole = (fy <= hastula_y + 0.02) & (np.abs(dx) <= (pet_half_w + thorn))

    # 32 radiating pleated fan-blade leaflets spanning [-124 deg, +124 deg]
    max_ang = math.radians(124.0)
    n_rays = 32.0
    ang_norm = (theta + max_ang) / (2.0 * max_ang)
    ray_pos = ang_norm * n_rays
    ray_idx = np.floor(ray_pos)
    ray_frac = np.abs(ray_pos - ray_idx - 0.5) * 2.0  # 0 at leaflet midrib, 1 at split boundary

    # Natural envelope radius: longer forward, shorter side lobes, deterministic jitter per leaflet
    ray_hash = np.sin(ray_idx * 41.23 + 1.7) * 0.5 + 0.5
    r_env = (0.72 - 0.22 * (np.abs(theta) / max_ang) ** 1.45) * (0.90 + 0.10 * ray_hash)
    r_norm = r / np.maximum(0.05, r_env)

    # Fused palm fan center (r_norm < 0.48) -> splits into crisp pointed blades (r_norm 0.48..1.0)
    split_t = np.clip((r_norm - 0.48) / 0.52, 0.0, 1.0)
    leaflet_half_w = 1.0 - (split_t ** 1.30) * 0.95
    in_blade = (
        (np.abs(theta) <= max_ang)
        & (r >= 0.01)
        & (r_norm <= 1.0)
        & (ray_frac <= leaflet_half_w)
        & (dy > -0.22 * np.abs(dx))
    )

    alpha_frond = np.where(in_petiole | in_blade, 1.0, 0.0).astype(np.float32)

    # 3D V-fold pleating + warm sunlit California olive-emerald to golden-tip foliage shading
    n_leaf = periodic_fbm(fs, fs, base_freq=14, octaves=3, seed=704)
    veins = 0.5 + 0.5 * np.cos(ray_frac * math.pi * 6.0)
    pleat_v = 1.0 - ray_frac  # 1 at ridge midrib, 0 at valley crease
    sun_tip = smoothstep5((r_norm - 0.62) / 0.38)

    fr_r = (0.20 + 0.18 * pleat_v + 0.06 * n_leaf + 0.26 * sun_tip + 0.04 * ray_hash) * (1.0 - in_petiole * 0.4) + 0.38 * in_petiole
    fr_g = (0.42 + 0.22 * pleat_v + 0.07 * n_leaf + 0.14 * sun_tip + 0.05 * ray_hash) * (1.0 - in_petiole * 0.3) + 0.34 * in_petiole
    fr_b = (0.10 + 0.06 * pleat_v + 0.03 * n_leaf + 0.05 * sun_tip) * (1.0 - in_petiole * 0.4) + 0.16 * in_petiole

    # Darken slightly at very frayed tips
    frayed = smoothstep5((r_norm - 0.90) / 0.10) * in_blade
    fr_r = fr_r * (1.0 - 0.25 * frayed) + 0.48 * frayed
    fr_g = fr_g * (1.0 - 0.35 * frayed) + 0.40 * frayed
    fr_b = fr_b * (1.0 - 0.35 * frayed) + 0.18 * frayed

    frond_rgba = np.stack([np.clip(fr_r, 0, 1), np.clip(fr_g, 0, 1), np.clip(fr_b, 0, 1), alpha_frond], axis=-1).astype(np.float32)
    frond_rgba = dilate_alpha_rgb(frond_rgba, iterations=10)

    h_frond = (0.85 * pleat_v + 0.12 * veins + 0.08 * n_leaf) * in_blade + 0.4 * in_petiole
    frond_normal = height_to_normal(h_frond, strength=2.4, periodic=False)

    return (
        numpy_to_blender_image("Pacifica_PalmBark_Albedo", bark_albedo, non_color=False),
        numpy_to_blender_image("Pacifica_PalmBark_Normal", bark_normal, non_color=True),
        numpy_to_blender_image("Pacifica_PalmThatch_RGBA", th_rgba, non_color=False),
        numpy_to_blender_image("Pacifica_PalmFrond_RGBA", frond_rgba, non_color=False),
        numpy_to_blender_image("Pacifica_PalmFrond_Normal", frond_normal, non_color=True),
    )


def generate_prop_textures():
    """Generates weathered boardwalk/lifeguard wood plank PBR maps (512x512) and striped surfboard graphics."""
    ws = 512
    yy, xx = np.mgrid[0:ws, 0:ws].astype(np.float32)
    u = (xx + 0.5) / ws
    v = (yy + 0.5) / ws

    n_grain = periodic_fbm(ws, ws, base_freq=8, octaves=4, seed=801)
    plank_v = np.mod(v * 6.0, 1.0)
    plank_id = np.floor(v * 6.0)
    plank_gap = np.exp(-(np.minimum(plank_v, 1.0 - plank_v) / 0.028) ** 2)
    plank_hash = np.sin(plank_id * 37.7 + 1.2) * 0.5 + 0.5

    grain = np.sin(v * math.tau * 36.0 + 3.5 * n_grain + u * 4.0)
    h_wood = 0.25 * grain + 0.25 * n_grain - 1.10 * plank_gap

    # Neutral weathered sunlit wood so vertex colors / material tints work for boardwalk & painted tower
    w_lum = 0.72 + 0.09 * plank_hash + 0.06 * grain + 0.06 * n_grain - 0.35 * plank_gap
    wood_alb = np.clip(np.stack([w_lum * 1.04, w_lum * 0.96, w_lum * 0.84], axis=-1), 0.0, 1.0).astype(np.float32)
    wood_norm = height_to_normal(h_wood, strength=2.4, periodic=True)

    # Fiberglass surfboard striped graphic (256x512) -> 4 colorful panels across U
    sw, sh = 512, 512
    syy, sxx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    su = (sxx + 0.5) / sw
    sv = (syy + 0.5) / sh
    panel = np.floor(su * 4.0)
    lu = np.mod(su * 4.0, 1.0)
    # Center stringer + twin racing stripes
    stringer = np.exp(-((lu - 0.5) / 0.03) ** 2)
    stripe = np.exp(-((sv - 0.62) / 0.045) ** 2) + 0.7 * np.exp(-((sv - 0.72) / 0.025) ** 2)
    stripe = np.clip(stripe, 0.0, 1.0)

    pal = np.array([
        [0.95, 0.93, 0.88],  # Classic cream
        [0.10, 0.68, 0.74],  # Retro turquoise
        [0.94, 0.72, 0.14],  # California sun yellow
        [0.90, 0.32, 0.18],  # Sunset coral
    ], dtype=np.float32)
    str_pal = np.array([
        [0.90, 0.28, 0.15],
        [0.96, 0.94, 0.88],
        [0.14, 0.22, 0.38],
        [0.96, 0.94, 0.88],
    ], dtype=np.float32)
    p_idx = np.clip(panel.astype(np.int32), 0, 3)
    sb_rgb = pal[p_idx] * (1.0 - stripe[:, :, None]) + str_pal[p_idx] * stripe[:, :, None]
    sb_rgb = sb_rgb * (1.0 - 0.35 * stringer[:, :, None]) + np.array([0.38, 0.24, 0.12])[None, None, :] * (0.35 * stringer[:, :, None])

    return (
        numpy_to_blender_image("Pacifica_Wood_Albedo", wood_alb, non_color=False),
        numpy_to_blender_image("Pacifica_Wood_Normal", wood_norm, non_color=True),
        numpy_to_blender_image("Pacifica_Surfboards_Albedo", np.clip(sb_rgb, 0.0, 1.0).astype(np.float32), non_color=False),
    )


# ---------------------------------------------------------------------------
# Material Factory (glTF 2.0 Compliant PBR + Normal + Roughness + AO + AlphaMask)
# ---------------------------------------------------------------------------
def _get_or_create_gltf_settings_group():
    from io_scene_gltf2.blender.com.material_helpers import create_settings_group, get_gltf_node_name
    ng_name = get_gltf_node_name()
    if ng_name in bpy.data.node_groups:
        return bpy.data.node_groups[ng_name]
    return create_settings_group(ng_name)


def make_pbr_mat(
    name,
    base_color=(0.8, 0.8, 0.8, 1.0),
    roughness=0.7,
    metallic=0.0,
    albedo_img=None,
    normal_img=None,
    normal_strength=1.0,
    rough_img=None,
    ao_img=None,
    uv_map="UVMap",
    rough_uv_map=None,
    ao_uv_map=None,
    tex_extend="REPEAT",
    normal_scale=None,
    normal_extend=None,
    rough_extend=None,
    use_vertex_color=False,
    alpha_cutoff=None,
    double_sided=False,
    specular_ior=0.5,
    subsurface_weight=0.0,
):
    mat = bpy.data.materials.new(name=name)
    if not mat.use_nodes:
        mat.use_nodes = True
    mat.use_backface_culling = not double_sided

    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular_ior
    if subsurface_weight > 0.0 and "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = subsurface_weight

    uv0 = nodes.new("ShaderNodeUVMap")
    uv0.uv_map = uv_map

    if albedo_img is not None:
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = albedo_img
        tex.extension = tex_extend
        links.new(uv0.outputs["UV"], tex.inputs["Vector"])

        if use_vertex_color:
            vc = nodes.new("ShaderNodeVertexColor")
            vc.layer_name = "Color"
            mix = nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            links.new(tex.outputs["Color"], mix.inputs[6])
            links.new(vc.outputs["Color"], mix.inputs[7])
            links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        else:
            links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

        if alpha_cutoff is not None:
            # Blender 5.2 glTF exporter detects: Alpha -> [X < cutoff] -> [1 - X] -> BSDF.Alpha -> alphaMode: MASK
            lt = nodes.new("ShaderNodeMath")
            lt.operation = "LESS_THAN"
            lt.inputs[1].default_value = float(alpha_cutoff)
            sub = nodes.new("ShaderNodeMath")
            sub.operation = "SUBTRACT"
            sub.inputs[0].default_value = 1.0
            links.new(tex.outputs["Alpha"], lt.inputs[0])
            links.new(lt.outputs["Value"], sub.inputs[1])
            links.new(sub.outputs["Value"], bsdf.inputs["Alpha"])
    else:
        if use_vertex_color:
            vc = nodes.new("ShaderNodeVertexColor")
            vc.layer_name = "Color"
            links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
        else:
            bsdf.inputs["Base Color"].default_value = base_color

    if normal_img is not None:
        ntex = nodes.new("ShaderNodeTexImage")
        ntex.image = normal_img
        ntex.extension = normal_extend if normal_extend is not None else tex_extend
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        if normal_scale is not None:
            n_map_node = nodes.new("ShaderNodeMapping")
            n_map_node.inputs["Scale"].default_value = (normal_scale[0], normal_scale[1], 1.0)
            links.new(uv0.outputs["UV"], n_map_node.inputs["Vector"])
            links.new(n_map_node.outputs["Vector"], ntex.inputs["Vector"])
        else:
            links.new(uv0.outputs["UV"], ntex.inputs["Vector"])
        links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if rough_img is not None:
        rtex = nodes.new("ShaderNodeTexImage")
        rtex.image = rough_img
        rtex.extension = rough_extend if rough_extend is not None else tex_extend
        if rough_uv_map and rough_uv_map != uv_map:
            ruv = nodes.new("ShaderNodeUVMap")
            ruv.uv_map = rough_uv_map
            links.new(ruv.outputs["UV"], rtex.inputs["Vector"])
        else:
            links.new(uv0.outputs["UV"], rtex.inputs["Vector"])
        links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])

    if ao_img is not None:
        ng = _get_or_create_gltf_settings_group()
        ng_node = nodes.new("ShaderNodeGroup")
        ng_node.node_tree = ng
        aotex = nodes.new("ShaderNodeTexImage")
        aotex.image = ao_img
        aotex.extension = "EXTEND"
        if ao_uv_map and ao_uv_map != uv_map:
            auv = nodes.new("ShaderNodeUVMap")
            auv.uv_map = ao_uv_map
            links.new(auv.outputs["UV"], aotex.inputs["Vector"])
        else:
            links.new(uv0.outputs["UV"], aotex.inputs["Vector"])
        links.new(aotex.outputs["Color"], ng_node.inputs["Occlusion"])

    return mat


# ---------------------------------------------------------------------------
# Mesh Builders
# ---------------------------------------------------------------------------
def _compute_terrain_vertex_colors(xx, yy, zz, info, conc_actual_lin, sand_actual_lin):
    """
    Computes linear RGBA Vertex Colors (COLOR_0) on the terrain grid for:
      - Sun-bleached per-4m-slab variation
      - Grounded Bowl & Wave-Base Ambient Occlusion
      - Pool plaster aqua tint inside the bowl
      - Sweeping urethane carve patina along bowl walls & wave faces
      - Organic 1.2m windblown sand-over-concrete blending (exact measured linear RGB match!)
      - Rich wet-sand shoreline darkening in the surf wash zone
    """
    d_bowl = info["d_bowl"]
    u_wall = info["u_wall"]
    w_rollin = info["w_rollin"]
    d_deck = info["d_deck"]
    wave_y = info["wave_y"]
    berm_y = info["berm_y"]
    volcano_y = info["volcano_y"]

    conc_base_mult = srgb_to_linear(CONC_TARGET_SRGB) / np.maximum(1e-4, conc_actual_lin)
    sand_match_mult = sand_actual_lin / np.maximum(1e-4, conc_actual_lin)

    # Deterministic per-4m-slab variation + organic macro drift noise
    sx = np.floor((xx + 2.0) / 4.0)
    sz = np.floor((zz + 2.0) / 4.0)
    slab_hash = np.sin(sx * 12.9898 + sz * 78.233) * 43758.5453
    slab_var = (slab_hash - np.floor(slab_hash) - 0.5)

    n_drift = (
        0.50 * np.sin(xx * 0.28 + zz * 0.19)
        + 0.32 * np.cos(xx * 0.71 - zz * 0.55)
        + 0.18 * np.sin((xx * 1.35 - zz * 1.15))
    )

    # --- 1. Concrete Color Multiplier (Linear Space) ---
    c_r = conc_base_mult[0] * (1.0 + 0.068 * slab_var + 0.036 * n_drift)
    c_g = conc_base_mult[1] * (1.0 + 0.060 * slab_var + 0.032 * n_drift)
    c_b = conc_base_mult[2] * (1.0 + 0.052 * slab_var + 0.026 * n_drift)

    # Crest highlight & base crease AO on wave walls / volcano / counter-berm
    crest = 0.08 * np.clip(np.maximum(wave_y, berm_y) / 1.7, 0.0, 1.0) + 0.05 * np.clip(volcano_y / 0.9, 0.0, 1.0)
    base_ao = 1.0 - 0.16 * np.exp(-((wave_y - 0.16) / 0.22) ** 2) * np.clip(wave_y / 0.05, 0.0, 1.0)
    base_ao *= 1.0 - 0.14 * np.exp(-((berm_y - 0.14) / 0.20) ** 2) * np.clip(berm_y / 0.05, 0.0, 1.0)
    c_r = (c_r + crest) * base_ao
    c_g = (c_g + crest * 0.95) * base_ao
    c_b = (c_b + crest * 0.88) * base_ao

    # Pool marcite plaster tint + deep bowl AO
    inside_bowl = smoothstep5((-d_bowl) / 0.55) * (1.0 - w_rollin * 0.85)
    depth_ao = 1.0 - 0.30 * np.clip(-yy / 2.10, 0.0, 1.0)
    wall_curve_ao = 1.0 - 0.11 * np.exp(-((u_wall - 0.72) / 0.25) ** 2) * (d_bowl < 0.0)
    plaster_mult = srgb_to_linear(np.array([0.62, 0.73, 0.78])) / np.maximum(1e-4, conc_actual_lin)
    c_r = c_r * (1.0 - 0.70 * inside_bowl) + plaster_mult[0] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)
    c_g = c_g * (1.0 - 0.70 * inside_bowl) + plaster_mult[1] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)
    c_b = c_b * (1.0 - 0.70 * inside_bowl) + plaster_mult[2] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)

    # Visible sweeping urethane wheel carve tracks along bowl walls and wave faces
    wave_carve = np.clip(np.maximum(wave_y, berm_y) / 1.15, 0.0, 1.0) * np.exp(-((np.maximum(wave_y, berm_y) - 0.88) / 0.38) ** 2)
    bowl_carve = np.exp(-((u_wall - 0.50) / 0.22) ** 2) * (d_bowl < -0.20) * (1.0 - w_rollin)
    carve_streaks = 0.55 + 0.45 * np.sin(xx * 0.95 + zz * 1.15)
    patina = np.clip(wave_carve + 0.9 * bowl_carve, 0.0, 1.0) * carve_streaks
    c_r *= 1.0 - 0.13 * patina
    c_g *= 1.0 - 0.14 * patina
    c_b *= 1.0 - 0.15 * patina

    # Subtle sunlit sandstone edge highlight inside the windblown drift (no harsh orange border)
    curb_band = np.exp(-((d_deck + 0.95) / 0.35) ** 2)
    curb_mult = srgb_to_linear(np.array([0.78, 0.73, 0.65])) / np.maximum(1e-4, conc_actual_lin)
    c_r = c_r * (1.0 - 0.25 * curb_band) + curb_mult[0] * (0.25 * curb_band)
    c_g = c_g * (1.0 - 0.25 * curb_band) + curb_mult[1] * (0.25 * curb_band)
    c_b = c_b * (1.0 - 0.25 * curb_band) + curb_mult[2] * (0.25 * curb_band)

    # Seamless organic Windblown Sand-Over-Concrete Blending along outermost ~1.2m perimeter
    # Reaches 1.0 cleanly before d_deck=0.40 so Concrete->Sand mesh boundary is 100% invisible!
    sand_over_conc = smoothstep5((d_deck + 0.48 * n_drift + 1.25) / 1.48)
    c_r = c_r * (1.0 - sand_over_conc) + sand_match_mult[0] * sand_over_conc
    c_g = c_g * (1.0 - sand_over_conc) + sand_match_mult[1] * sand_over_conc
    c_b = c_b * (1.0 - sand_over_conc) + sand_match_mult[2] * sand_over_conc

    # --- 2. Beach Sand Color Multiplier (Linear Space) ---
    # Dry sand = 1.0 (pure Sand_Albedo); Wet-Sand Surf Wash Zone darkens to saturated amber-brown!
    z_swash = evaluate_swash_contour(xx)
    wet_t = smoothstep5((zz - z_swash) / 2.80)
    swash_line = np.exp(-((zz - (z_swash + 0.55)) / 0.35) ** 2) * 0.08
    s_r = 1.0 - 0.54 * wet_t - swash_line
    s_g = 1.0 - 0.62 * wet_t - swash_line
    s_b = 1.0 - 0.70 * wet_t - swash_line

    # Convert linear multipliers -> sRGB because bmesh loops.layers.color stores BYTE_COLOR as sRGB!
    conc_srgb = np.stack([
        linear_to_srgb(c_r), linear_to_srgb(c_g), linear_to_srgb(c_b), np.ones_like(c_r)
    ], axis=-1).astype(np.float32)
    sand_srgb = np.stack([
        linear_to_srgb(s_r), linear_to_srgb(s_g), linear_to_srgb(s_b), np.ones_like(s_r)
    ], axis=-1).astype(np.float32)
    return conc_srgb, sand_srgb


def build_terrain_mesh(conc_mat, slab_mat, sand_mat, conc_actual_lin, sand_actual_lin):
    """
    Builds the continuous concrete + sand apron heightfield mesh using a tensor-product grid:
      - Exact 0.25m resolution across [-28..+28] x [-21..+21] (matches LiDAR 1:1!)
      - Extra vertex resolution across wet-sand surf wash zone (z in [21..30])
      - Progressive coastal sand skirt out to [-650..+650] x [-420..+38]
    Assigns 3 seamless materials:
      0: Pacifica_Concrete      (bowl, transitions, wave walls, volcano, sand-blended outer deck)
      1: Pacifica_Concrete_Slab (flat 4m x 4m saw-cut expansion-joint deck slabs)
      2: Pacifica_Beach_Sand    (wind-rippled golden beach sand + glossy wet shoreline)
    """
    xs_far_w = np.array([-650.0, -340.0, -180.0, -100.0, -58.0], dtype=np.float64)
    xs_mid_w = np.linspace(-44.0, LIDAR_MIN_X, 13)[:-1]
    xs_core = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    xs_mid_e = np.linspace(LIDAR_MAX_X, 44.0, 13)[1:]
    xs_far_e = np.array([58.0, 100.0, 180.0, 340.0, 650.0], dtype=np.float64)
    xs = np.concatenate([xs_far_w, xs_mid_w, xs_core, xs_mid_e, xs_far_e])

    zs_far_n = np.array([-420.0, -240.0, -140.0, -82.0, -50.0], dtype=np.float64)
    zs_mid_n = np.linspace(-38.0, LIDAR_MIN_Z, 12)[:-1]
    zs_core = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    zs_mid_s = np.concatenate([
        np.linspace(LIDAR_MAX_Z, 30.0, 13)[1:],  # 0.75m dense rows along wet-sand surf wash zone!
        np.array([32.5, 35.5, 38.0], dtype=np.float64),
    ])
    zs = np.concatenate([zs_far_n, zs_mid_n, zs_core, zs_mid_s])

    xx, zz = np.meshgrid(xs, zs)
    yy, info = evaluate_surface_details(xx, zz)

    conc_colors, sand_colors = _compute_terrain_vertex_colors(xx, yy, zz, info, conc_actual_lin, sand_actual_lin)

    nz_m, nx_m = xx.shape
    mesh = bpy.data.meshes.new("Pacifica_Terrain")
    obj = bpy.data.objects.new("Pacifica_Terrain", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_tile = bm.loops.layers.uv.new("UVMap")
    uv_macro = bm.loops.layers.uv.new("UVMap_Macro")
    col_layer = bm.loops.layers.color.new("Color")

    verts = []
    for iz in range(nz_m):
        row = []
        for ix in range(nx_m):
            tx = float(xx[iz, ix])
            tz = float(zz[iz, ix])
            ty = float(yy[iz, ix])
            row.append(bm.verts.new((tx, -tz, ty)))
        verts.append(row)

    # Precompute tile & macro UV coordinates
    # Concrete Tile = 4.0m x 4.0m; Sand Tile = 6.0m x 6.0m
    u_conc_tile = xs / 4.0
    v_conc_tile = 1.0 - zs / 4.0
    u_sand_tile = xs / 6.0
    v_sand_tile = 1.0 - zs / 6.0

    # Concrete Macro UV domain = [LIDAR_MIN..LIDAR_MAX] clamped strictly inside [0.002..0.998]
    u_conc_mac = np.clip((xs - LIDAR_MIN_X) / (LIDAR_MAX_X - LIDAR_MIN_X), 0.002, 0.998)
    v_conc_mac = 1.0 - np.clip((zs - LIDAR_MIN_Z) / (LIDAR_MAX_Z - LIDAR_MIN_Z), 0.002, 0.998)

    # Sand Macro UV domain = [TEX_MIN..TEX_MAX] clamped strictly inside [0.002..0.998]
    u_sand_mac = np.clip((xs - TEX_MIN_X) / (TEX_MAX_X - TEX_MIN_X), 0.002, 0.998)
    v_sand_mac = 1.0 - np.clip((zs - TEX_MIN_Z) / (TEX_MAX_Z - TEX_MIN_Z), 0.002, 0.998)

    d_deck = info["d_deck"]
    d_bowl = info["d_bowl"]
    wave_y = info["wave_y"]
    berm_y = info["berm_y"]
    volcano_y = info["volcano_y"]

    for iz in range(nz_m - 1):
        r0 = verts[iz]
        r1 = verts[iz + 1]
        for ix in range(nx_m - 1):
            # Face material classification using quad corner bounds
            q_d_deck_max = max(d_deck[iz, ix], d_deck[iz + 1, ix], d_deck[iz + 1, ix + 1], d_deck[iz, ix + 1])
            q_d_deck_min = min(d_deck[iz, ix], d_deck[iz + 1, ix], d_deck[iz + 1, ix + 1], d_deck[iz, ix + 1])

            if q_d_deck_min > 0.42:
                mat_idx = 2  # Pacifica_Beach_Sand
            else:
                q_abs_y = max(abs(yy[iz, ix]), abs(yy[iz + 1, ix]), abs(yy[iz + 1, ix + 1]), abs(yy[iz, ix + 1]))
                q_bowl_min = min(d_bowl[iz, ix], d_bowl[iz + 1, ix], d_bowl[iz + 1, ix + 1], d_bowl[iz, ix + 1])
                q_feat = max(
                    wave_y[iz, ix], wave_y[iz + 1, ix], wave_y[iz + 1, ix + 1], wave_y[iz, ix + 1],
                    berm_y[iz, ix], berm_y[iz + 1, ix], berm_y[iz + 1, ix + 1], berm_y[iz, ix + 1],
                    volcano_y[iz, ix], volcano_y[iz + 1, ix], volcano_y[iz + 1, ix + 1], volcano_y[iz, ix + 1],
                )
                is_flat_slab = (q_d_deck_max < -0.55) and (q_abs_y < 0.045) and (q_bowl_min > 0.35) and (q_feat < 0.04)
                mat_idx = 1 if is_flat_slab else 0

            face = bm.faces.new((r0[ix], r1[ix], r1[ix + 1], r0[ix + 1]))
            face.smooth = True
            face.material_index = mat_idx

            corners = [(iz, ix), (iz + 1, ix), (iz + 1, ix + 1), (iz, ix + 1)]
            if mat_idx == 2:
                for l_idx, (c_iz, c_ix) in enumerate(corners):
                    loop = face.loops[l_idx]
                    loop[uv_tile].uv = (float(u_sand_tile[c_ix]), float(v_sand_tile[c_iz]))
                    loop[uv_macro].uv = (float(u_sand_mac[c_ix]), float(v_sand_mac[c_iz]))
                    loop[col_layer] = tuple(float(v) for v in sand_colors[c_iz, c_ix])
            else:
                for l_idx, (c_iz, c_ix) in enumerate(corners):
                    loop = face.loops[l_idx]
                    loop[uv_tile].uv = (float(u_conc_tile[c_ix]), float(v_conc_tile[c_iz]))
                    loop[uv_macro].uv = (float(u_conc_mac[c_ix]), float(v_conc_mac[c_iz]))
                    loop[col_layer] = tuple(float(v) for v in conc_colors[c_iz, c_ix])

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    obj.data.materials.append(conc_mat)
    obj.data.materials.append(slab_mat)
    obj.data.materials.append(sand_mat)
    return obj


def extract_bowl_coping_contour(n_samples=240):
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
    s_new = np.linspace(0.0, total_len, n_samples, endpoint=False)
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


def _bowl_sdf_grad(x, z):
    eps = 0.012
    d0 = float(evaluate_bowl_sdf(x, z)[0])
    dx = (float(evaluate_bowl_sdf(x + eps, z)[0]) - float(evaluate_bowl_sdf(x - eps, z)[0])) / (2.0 * eps)
    dz = (float(evaluate_bowl_sdf(x, z + eps)[0]) - float(evaluate_bowl_sdf(x, z - eps)[0])) / (2.0 * eps)
    g_len = max(1e-6, math.hypot(dx, dz))
    return d0, dx / g_len, dz / g_len


def build_pool_tiles(tile_mat):
    """
    Builds a crisp curved ceramic mosaic pool-tile band (`Pacifica_Pool_Tiles`) hugging
    the upper bowl wall (d_bowl from -0.02m under the coping down to -0.84m), with seamless
    arc-length UVs so every turquoise ceramic tile curves cleanly around the 3-lobe bowl.
    """
    pts = extract_bowl_coping_contour(n_samples=280)
    n_pts = len(pts)

    # Compute cumulative arc length along the coping contour
    arc = [0.0]
    for i in range(1, n_pts):
        arc.append(arc[-1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))

    s_depths = np.linspace(0.02, 0.84, 7)
    mesh = bpy.data.meshes.new("Pacifica_Pool_Tiles")
    obj = bpy.data.objects.new("Pacifica_Pool_Tiles", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    grid_verts = []
    for i, (cx, cz) in enumerate(pts):
        # Smooth end-taper right next to roll-in mouth so tile strip tucks cleanly into plaster
        end_taper = min(i / 4.0, (n_pts - 1 - i) / 4.0, 1.0)
        end_taper = float(smoothstep5(end_taper))
        _, gx, gz = _bowl_sdf_grad(cx, cz)
        row = []
        px, pz = cx, cz
        for s in s_depths:
            # Newton-project onto exact isoline d_bowl(px, pz) == -s
            px_s = cx - gx * s
            pz_s = cz - gz * s
            for _ in range(2):
                d_cur, ngx, ngz = _bowl_sdf_grad(px_s, pz_s)
                err = d_cur + s
                px_s -= err * ngx
                pz_s -= err * ngz
            ty_surf = float(evaluate_surface_height(px_s, pz_s))
            # 6mm raised mortar bed in main band, tapering to -3mm inside concrete at bottom edge & roll-in ends
            bot_taper = 1.0 - float(smoothstep5((s - 0.70) / 0.14))
            offset = -0.003 + 0.009 * bot_taper * end_taper
            row.append(bm.verts.new((px_s, -pz_s, ty_surf + offset)))
        grid_verts.append(row)

    for i in range(n_pts - 1):
        u0 = arc[i] / 0.90
        u1 = arc[i + 1] / 0.90
        for j in range(len(s_depths) - 1):
            # v_gltf=0 at top under coping -> Blender uv.y = 1.0 - j/(N-1)
            v0 = 1.0 - j / (len(s_depths) - 1)
            v1 = 1.0 - (j + 1) / (len(s_depths) - 1)
            v_a = grid_verts[i][j]
            v_b = grid_verts[i][j + 1]
            v_c = grid_verts[i + 1][j + 1]
            v_d = grid_verts[i + 1][j]
            f = bm.faces.new((v_a, v_b, v_c, v_d))
            f.smooth = True
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u0, v1)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u1, v0)

    bm.normal_update()
    # Guarantee pool tile normals face inward & upward toward the bowl interior
    for f in bm.faces:
        cx_f = sum(v.co.x for v in f.verts) / 4.0
        cz_f = -sum(v.co.y for v in f.verts) / 4.0
        _, gx_f, gz_f = _bowl_sdf_grad(cx_f, cz_f)
        inward_up = Vector((-gx_f, gz_f, 0.7)).normalized()
        if f.normal.dot(inward_up) < 0.0:
            f.normal_flip()
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj.data.materials.append(tile_mat)
    return obj


def build_pool_coping(coping_mat):
    """
    Builds the UV-mapped precast off-white bullnose pool coping rim tube (`Pacifica_PoolCoping`)
    along the bowl lip with clean arc-length UVs for precast seams & grind scuff marks.
    """
    pts = extract_bowl_coping_contour(n_samples=260)
    n_pts = len(pts)
    n_ring = 14
    rad = 0.088

    # Ensure consistent orientation so outward normal points away from bowl
    arc = [0.0]
    for i in range(1, n_pts):
        arc.append(arc[-1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))

    mesh = bpy.data.meshes.new("Pacifica_PoolCoping")
    obj = bpy.data.objects.new("Pacifica_PoolCoping", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    rings = []
    for i, (tx, tz) in enumerate(pts):
        _, gx, gz = _bowl_sdf_grad(tx, tz)  # (gx, gz) points outward onto deck in Three.js XZ
        # In Blender coords: outward = (gx, -gz, 0), up = (0, 0, 1)
        out_vec = Vector((gx, -gz, 0.0)).normalized()
        up_vec = Vector((0.0, 0.0, 1.0))
        center = Vector((tx, -tz, 0.015))
        ring = []
        for k in range(n_ring):
            ang = (k / n_ring) * math.tau
            # Slight bullnose flattening on top/bottom
            p = center + out_vec * (math.cos(ang) * rad) + up_vec * (math.sin(ang) * rad * 0.90)
            ring.append(bm.verts.new(p))
        rings.append(ring)

    for i in range(n_pts - 1):
        u0 = arc[i] / 2.40
        u1 = arc[i + 1] / 2.40
        for k in range(n_ring):
            k2 = (k + 1) % n_ring
            v0 = k / n_ring
            v1 = (k + 1) / n_ring
            f = bm.faces.new((rings[i][k], rings[i + 1][k], rings[i + 1][k2], rings[i][k2]))
            f.smooth = True
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u1, v0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u0, v1)

    # Cap ends cleanly near the roll-in mouth
    for end_ring, flip in [(rings[0], True), (rings[-1], False)]:
        verts_cap = list(reversed(end_ring)) if flip else end_ring
        f_cap = bm.faces.new(verts_cap)
        for lp in f_cap.loops:
            lp[uv_layer].uv = (0.0, 0.0)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj.data.materials.append(coping_mat)
    return obj


def build_ocean_strip(ocean_mat):
    """
    Builds the subdivided Pacific Ocean water mesh named `Pacifica_Ocean_Water` (140 x 70 quads):
      - Starts at z = OCEAN_MESH_START_Z (25.50m) tucked beneath the sloping wet sand at y = -0.46m
      - Emerges cleanly at exact shoreline waterline z = OCEAN_WATERLINE_Z (25.98m)
      - Extends out to z = OCEAN_HORIZON_Z (450.0m)
      - Proper glTF TEXCOORD_0 UVs: v = 0.0 at shoreline (z=25.50) -> v = 1.0 at open horizon (z=450.0)
        (Encoded in Blender as uv.y = 1.0 - v_gltf because Blender glTF exporter flips V!)
    """
    xs_far_w = np.linspace(-650.0, -110.0, 13)[:-1]
    xs_mid = np.linspace(-110.0, 110.0, 117)
    xs_far_e = np.linspace(110.0, 650.0, 13)[1:]
    xs = np.concatenate([xs_far_w, xs_mid, xs_far_e])  # 141 points -> 140 X subdivisions

    zs_near = np.linspace(OCEAN_MESH_START_Z, 85.0, 53)
    zs_far = np.geomspace(85.0, OCEAN_HORIZON_Z, 19)[1:]
    zs = np.concatenate([zs_near, zs_far])  # 71 points -> 70 Z subdivisions

    mesh = bpy.data.meshes.new("Pacifica_Ocean_Water")
    obj = bpy.data.objects.new("Pacifica_Ocean_Water", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    verts = []
    for tz in zs:
        row = []
        # Damp wave height smoothly at shoreline so z < 26.2 stays safely locked at OCEAN_MEAN_Y
        shore_ramp = float(smoothstep5((float(tz) - 26.1) / 3.5))
        far_damp = max(0.0, 1.0 - max(0.0, float(tz) - 70.0) / 80.0)
        for tx in xs:
            swell = (
                0.055 * math.sin(float(tz) * 0.45 + math.sin(float(tx) * 0.11))
                + 0.022 * math.cos(float(tx) * 0.20 + float(tz) * 0.15)
            ) * shore_ramp * far_damp
            ty = OCEAN_MEAN_Y + swell
            row.append(bm.verts.new((float(tx), -float(tz), ty)))
        verts.append(row)

    us = (xs + 650.0) / 1300.0
    v_gltf = np.clip((zs - OCEAN_MESH_START_Z) / (OCEAN_HORIZON_Z - OCEAN_MESH_START_Z), 0.0, 1.0)
    vs_blender = 1.0 - v_gltf  # glTF export flips uv.y -> exact v_gltf = 0 at shore, 1 at horizon!

    for iz in range(len(zs) - 1):
        v0 = float(vs_blender[iz])
        v1 = float(vs_blender[iz + 1])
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


def build_california_palms(bark_mat, thatch_mat, frond_mat):
    """
    Builds 18 iconic tall Southern California Mexican Fan Palms (Washingtonia robusta),
    heights 11.8m to 18.2m, clustered naturally outside the skatepark bounds:
      1. `Pacifica_Palm_Trunks`: Slender curved tapering ringed-bark trunks
      2. `Pacifica_Palm_Thatch`: Classic shaggy dried-frond petticoat skirts directly under crowns
      3. `Pacifica_Palm_Fronds`: 26 curved 3D palmate fan fronds per palm with uv.y=0 at trunk -> 1 at tip
         for Wave 2 GPU wind-sway animation!
    """
    # (tx, tz, height, lean_x, lean_z, s_curve_x, yaw_rad)
    palm_specs = [
        # NW Boardwalk Grove (3)
        (-31.5, -24.5, 16.6, 1.8, 0.9, -0.4, 0.4),
        (-28.8, -26.2, 12.8, 0.8, 1.2, 0.3, 1.5),
        (-33.8, -21.8, 14.5, 1.5, 0.4, -0.3, 2.7),
        # North Boardwalk Pair (2)
        (-14.6, -25.8, 15.8, -0.9, 1.3, 0.4, 1.1),
        (-11.8, -27.2, 12.2, 0.7, 1.0, -0.2, 2.9),
        # North-Center Pair (2)
        (2.2, -26.8, 16.8, -1.2, 1.1, 0.4, 0.8),
        (-1.0, -28.0, 13.2, 0.6, 1.2, -0.3, 3.6),
        # NE Boardwalk Grove (3) - safely behind/right of HeroCam
        (28.4, -25.6, 18.0, -1.6, 1.1, 0.5, 2.2),
        (31.4, -24.0, 14.0, -0.9, 0.7, -0.3, 4.1),
        (30.6, -27.9, 11.8, -1.4, 1.4, 0.2, 0.5),
        # East Beach Grove (4)
        (32.6, -11.5, 15.6, -1.7, 0.8, 0.4, 1.9),
        (34.4, -8.4, 12.6, -1.0, -0.4, -0.2, 3.3),
        (32.8, 7.6, 16.4, -1.8, 0.9, 0.4, 0.7),
        (31.4, 17.5, 13.8, -1.3, 1.1, -0.3, 2.5),
        # West Beach Grove (4)
        (-32.8, -10.5, 15.2, 1.6, 0.7, -0.4, 1.4),
        (-34.6, -6.5, 12.4, 1.0, 0.9, 0.3, 4.5),
        (-32.5, 8.2, 16.8, 1.9, 0.6, -0.5, 0.9),
        (-34.8, 13.5, 13.0, 1.2, -0.5, 0.3, 3.1),
        # Far SW Coastal Pair behind Lifeguard Tower (2)
        (-37.5, 22.0, 16.0, 1.5, 0.8, -0.4, 2.0),
        (-35.6, 25.4, 12.8, 1.1, 0.5, 0.3, 0.6),
    ]

    bm_trunk = bmesh.new()
    uv_trunk = bm_trunk.loops.layers.uv.new("UVMap")

    bm_thatch = bmesh.new()
    uv_thatch = bm_thatch.loops.layers.uv.new("UVMap")

    bm_fronds = bmesh.new()
    uv_fronds = bm_fronds.loops.layers.uv.new("UVMap")

    for idx, (tx, tz, height, lean_x, lean_z, s_cx, yaw) in enumerate(palm_specs):
        base_y = float(evaluate_surface_height(tx, tz)) - 0.22
        segs = 14
        rings = 10
        ring_verts = []

        def trunk_pt(t_val):
            cx = tx + lean_x * (t_val ** 1.65) + s_cx * math.sin(t_val * math.pi)
            cz = tz + lean_z * (t_val ** 1.55)
            cy = base_y + height * t_val
            return Vector((cx, -cz, cy))

        for s in range(segs + 1):
            t = s / segs
            p = trunk_pt(t)
            # Slender Washingtonia trunk with slight root flare at base & ring swell
            flare = 0.065 * math.exp(-t / 0.09)
            rad = (0.185 * (1.0 - 0.42 * t) + flare) * (1.0 + 0.03 * math.sin(s * 2.2))
            ring = []
            for k in range(rings):
                ang = (k / rings) * math.tau + yaw
                ring.append(bm_trunk.verts.new((p.x + math.cos(ang) * rad, p.y + math.sin(ang) * rad, p.z)))
            ring_verts.append(ring)

        for s in range(segs):
            v0 = (s / segs) * (height / 2.2)
            v1 = ((s + 1) / segs) * (height / 2.2)
            for k in range(rings):
                k2 = (k + 1) % rings
                u0 = k / rings
                u1 = (k + 1) / rings
                f = bm_trunk.faces.new((ring_verts[s][k], ring_verts[s][k2], ring_verts[s + 1][k2], ring_verts[s + 1][k]))
                f.smooth = True
                f.loops[0][uv_trunk].uv = (u0, v0)
                f.loops[1][uv_trunk].uv = (u1, v0)
                f.loops[2][uv_trunk].uv = (u1, v1)
                f.loops[3][uv_trunk].uv = (u0, v1)

        crown_pos = trunk_pt(1.0)
        # Tangent direction at crown top so skirt & crown tilt naturally with trunk lean
        crown_tan = (trunk_pt(1.0) - trunk_pt(0.85)).normalized()

        # --- Iconic Dried-Frond Petticoat Skirt (Thatch Collar below Crown) ---
        skirt_top = crown_pos - crown_tan * 0.10
        skirt_layers = 4
        for sl in range(skirt_layers):
            lt = sl / (skirt_layers - 1)
            z_top = skirt_top.z - sl * 0.44
            z_bot = z_top - (0.78 + 0.16 * sl)
            r_top = 0.16 + 0.06 * sl
            r_bot = 0.50 + 0.16 * (1.0 - lt * 0.5)
            n_sk = 12
            sk_top = []
            sk_bot = []
            for k in range(n_sk):
                ang = (k / n_sk) * math.tau + yaw + sl * 0.28
                jit = 0.05 * math.sin(k * 3.7 + idx)
                sk_top.append(bm_thatch.verts.new((skirt_top.x + math.cos(ang) * r_top, skirt_top.y + math.sin(ang) * r_top, z_top)))
                sk_bot.append(bm_thatch.verts.new((skirt_top.x + math.cos(ang) * (r_bot + jit), skirt_top.y + math.sin(ang) * (r_bot + jit), z_bot - abs(jit))))
            for k in range(n_sk):
                k2 = (k + 1) % n_sk
                u0 = k / n_sk * 2.0
                u1 = (k + 1) / n_sk * 2.0
                f = bm_thatch.faces.new((sk_bot[k], sk_bot[k2], sk_top[k2], sk_top[k]))
                f.smooth = True
                # Top of thatch texture (uv.y=1) is solid collar, bottom (uv.y=0) is ragged hanging thatch
                f.loops[0][uv_thatch].uv = (u0, 0.0)
                f.loops[1][uv_thatch].uv = (u1, 0.0)
                f.loops[2][uv_thatch].uv = (u1, 1.0)
                f.loops[3][uv_thatch].uv = (u0, 1.0)

        # --- Starburst Palmate Fan-Frond Crown (28 Lush 3D Curved Fan Fronds in 3 Tiers) ---
        tier_specs = [
            # (count, pitch_up_rad, droop_m, frond_len, fan_half_width)
            (8,  0.92, 0.65, 2.65, 1.05),  # Upper skyward spear-fans
            (11, 0.38, 1.35, 3.15, 1.22),  # Middle arching fans
            (9, -0.10, 1.90, 2.85, 1.15),  # Lower drooping fans over skirt
        ]
        for tier_i, (count, pitch_up, droop, flen, f_half_w) in enumerate(tier_specs):
            for fi in range(count):
                ang = yaw + (fi / count) * math.tau + tier_i * 0.43 + 0.14 * math.sin(fi * 2.1 + idx)
                dx = math.cos(ang)
                dy = math.sin(ang)
                sx, sy = -dy, dx

                # Slight natural lateral roll per frond for rich 3D volume
                roll = 0.22 * math.sin(fi * 3.1 + idx * 1.7 + tier_i)
                cr, sr = math.cos(roll), math.sin(roll)

                n_len = 4  # 5 rows along length (uv.y = 0 at trunk -> 1 at tip!)
                # 3 columns across width (left, center midrib, right) for 3D V-cupping
                rows_v = []
                for ls in range(n_len + 1):
                    ft = ls / n_len
                    dist = flen * ft
                    # Petiole arches upward then fan blade droops cleanly
                    fz_off = math.sin(pitch_up) * dist - droop * (ft ** 2.2)
                    c_pt = Vector((crown_pos.x + dx * dist, crown_pos.y + dy * dist, crown_pos.z + fz_off))

                    # Width matches square 1:1 palm fan texture cleanly from petiole (ft=0) to fan blade (ft=1)
                    w_cur = f_half_w * (0.18 + 0.82 * ft)
                    # Cupped V-fold elevation across blade width
                    cup_z = -0.12 * w_cur + 0.08 * math.sin(ft * math.pi)
                    lat_dir = Vector((sx * cr, sy * cr, sr * 0.45))

                    v_l = bm_fronds.verts.new(c_pt - lat_dir * w_cur + Vector((0.0, 0.0, cup_z)))
                    v_m = bm_fronds.verts.new(c_pt + Vector((0.0, 0.0, 0.05 * math.sin(ft * math.pi))))
                    v_r = bm_fronds.verts.new(c_pt + lat_dir * w_cur + Vector((0.0, 0.0, cup_z)))
                    rows_v.append((v_l, v_m, v_r))

                for ls in range(n_len):
                    v0 = ls / n_len       # Blender uv.y = 0 at trunk -> wait: in palm texture fy=0 (bottom) is petiole!
                    v1 = (ls + 1) / n_len # Blender uv.y = 1 at tip -> matches fy=1!
                    l0, m0, r0 = rows_v[ls]
                    l1, m1, r1 = rows_v[ls + 1]
                    f1 = bm_fronds.faces.new((l0, m0, m1, l1))
                    f2 = bm_fronds.faces.new((m0, r0, r1, m1))
                    for f, u_a, u_b in [(f1, 0.0, 0.5), (f2, 0.5, 1.0)]:
                        f.smooth = True
                        f.loops[0][uv_fronds].uv = (u_a, v0)
                        f.loops[1][uv_fronds].uv = (u_b, v0)
                        f.loops[2][uv_fronds].uv = (u_b, v1)
                        f.loops[3][uv_fronds].uv = (u_a, v1)

    objs = []
    for name, bm, mat in [
        ("Pacifica_Palm_Trunks", bm_trunk, bark_mat),
        ("Pacifica_Palm_Thatch", bm_thatch, thatch_mat),
        ("Pacifica_Palm_Fronds", bm_fronds, frond_mat),
    ]:
        m = bpy.data.meshes.new(name)
        o = bpy.data.objects.new(name, m)
        bpy.context.collection.objects.link(o)
        bm.normal_update()
        bm.to_mesh(m)
        bm.free()
        o.data.materials.append(mat)
        objs.append(o)
    return objs


def add_box_uv(bm, uv_layer, center_three, size_three, mat_idx=0, rot_z=0.0, rot_x=0.0, rot_y=0.0, uv_scale=1.0):
    """Adds a cleanly UV-mapped box in Three.js coords (tx, ty, tz) transformed to Blender coords."""
    tx, ty, tz = center_three
    sx, sy, sz = size_three
    mat = (
        Matrix.Translation((tx, -tz, ty))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Rotation(rot_y, 4, "Y")
        @ Matrix.Rotation(rot_x, 4, "X")
        @ Matrix.Diagonal((sx, sz, sy, 1.0))
    )
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = set(ret["verts"])
    for f in bm.faces:
        if all(v in verts for v in f.verts):
            f.material_index = mat_idx
            # Clean planar box-projected UVs using local face orientation
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for lp in f.loops:
                co = lp.vert.co
                if az >= ax and az >= ay:
                    lp[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
                elif ax >= ay:
                    lp[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)
                else:
                    lp[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)
    return ret["verts"]


def build_lifeguard_tower(mats):
    """
    Detailed SoCal Coastal Lifeguard Tower on the SW beach sand at (-30.8, y, +23.5)
    facing NE toward the skatepark & sunset:
      mats = [white_wood, pastel_blue_wood, dark_window, red_buoy, raw_timber]
    Features: support stilts + X-bracing, planked wrap-around deck + balusters + railings,
    dual-stringer stairs + handrails, angled trapezoidal cabin with panoramic reflective
    windows + corner mullions, sloped overhang roof + cupola vent, and red rescue buoy.
    """
    tx0, tz0 = -30.8, 23.5
    base_y = float(evaluate_surface_height(tx0, tz0))
    rot_z = -0.58

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    def local_box(lx, ly, lz, sx, sy, sz, mat_idx=0, rx=0.0, ry=0.0):
        ca, sa = math.cos(rot_z), math.sin(rot_z)
        wx = tx0 + lx * ca + lz * sa
        wz = tz0 - lx * sa + lz * ca
        add_box_uv(bm, uv_layer, (wx, base_y + ly, wz), (sx, sy, sz), mat_idx=mat_idx, rot_z=rot_z, rot_x=rx, rot_y=ry, uv_scale=0.65)

    # 1. Heavy weathered support stilts anchored into sand + perimeter beams
    for sx_sign in (-1.25, 1.25):
        for sz_sign in (-1.25, 1.25):
            local_box(sx_sign, 0.85, sz_sign, 0.17, 2.35, 0.17, mat_idx=4)
    # Cross bracing beams
    local_box(0.0, 0.95, 1.25, 2.55, 0.11, 0.10, mat_idx=4, ry=0.58)
    local_box(0.0, 0.95, 1.25, 2.55, 0.11, 0.10, mat_idx=4, ry=-0.58)
    local_box(-1.25, 0.95, 0.0, 0.10, 0.11, 2.55, mat_idx=4, rx=0.58)
    local_box(1.25, 0.95, 0.0, 0.10, 0.11, 2.55, mat_idx=4, rx=-0.58)

    # 2. Elevated planked deck + fascia joists + safety railings + vertical balusters
    local_box(0.0, 2.02, 0.0, 3.45, 0.15, 3.75, mat_idx=4)
    # Top & mid railings on 3 sides + stair landing opening on -Z side
    local_box(-1.60, 2.95, 0.0, 0.09, 0.08, 3.65, mat_idx=0)
    local_box(1.60, 2.95, 0.0, 0.09, 0.08, 3.65, mat_idx=0)
    local_box(0.0, 2.95, 1.78, 3.30, 0.08, 0.09, mat_idx=0)
    local_box(-1.60, 2.52, 0.0, 0.06, 0.06, 3.60, mat_idx=0)
    local_box(1.60, 2.52, 0.0, 0.06, 0.06, 3.60, mat_idx=0)
    local_box(0.0, 2.52, 1.78, 3.20, 0.06, 0.06, mat_idx=0)
    # Front railing flanking stairs
    local_box(-1.12, 2.95, -1.78, 1.05, 0.08, 0.09, mat_idx=0)
    local_box(1.12, 2.95, -1.78, 1.05, 0.08, 0.09, mat_idx=0)
    # Vertical balusters
    for b_pos in np.linspace(-1.65, 1.65, 9):
        local_box(-1.60, 2.48, float(b_pos), 0.06, 0.90, 0.06, mat_idx=0)
        local_box(1.60, 2.48, float(b_pos), 0.06, 0.90, 0.06, mat_idx=0)
    for b_pos in np.linspace(-1.55, 1.55, 8):
        local_box(float(b_pos), 2.48, 1.78, 0.06, 0.90, 0.06, mat_idx=0)

    # 3. Angled wooden stairs + stringers + handrails down into sand
    for step in range(7):
        st = step / 6.0
        local_box(0.0, 0.22 + st * 1.68, -3.15 + st * 1.32, 1.16, 0.09, 0.30, mat_idx=4)
    for sx_s in (-0.60, 0.60):
        local_box(sx_s, 1.05, -2.50, 0.07, 0.14, 2.35, mat_idx=4, rx=-0.88)
        local_box(sx_s, 1.78, -2.50, 0.06, 0.06, 2.35, mat_idx=0, rx=-0.88)

    # 4. Classic SoCal pastel-blue cabin with corner trim + panoramic tinted windows
    local_box(0.0, 2.62, 0.20, 2.30, 1.08, 2.30, mat_idx=1)  # Lower cabin walls
    # Upper angled/recessed window frame & dark reflective glass
    local_box(0.0, 3.45, 0.20, 2.36, 0.72, 1.85, mat_idx=2)
    local_box(0.0, 3.45, 0.20, 1.85, 0.72, 2.36, mat_idx=2)
    # Crisp white corner mullions & window sills
    for cx_s in (-1.14, 1.14):
        for cz_s in (-0.94, 1.34):
            local_box(cx_s, 3.05, cz_s, 0.12, 1.98, 0.12, mat_idx=0)
    local_box(0.0, 3.12, 0.20, 2.42, 0.08, 2.42, mat_idx=0)

    # 5. Extended sloped sun-visor roof overhang + roof vent cupola
    local_box(0.0, 4.02, 0.20, 3.05, 0.14, 3.05, mat_idx=0)
    local_box(0.0, 4.20, 0.20, 2.35, 0.22, 2.35, mat_idx=1)
    local_box(0.0, 4.38, 0.20, 0.75, 0.20, 0.75, mat_idx=0)

    # 6. Bright Red Torpedo Rescue Buoy hanging on railing
    ca, sa = math.cos(rot_z), math.sin(rot_z)
    bx_l, by_l, bz_l = 1.02, 2.66, -1.88
    wx_b = tx0 + bx_l * ca + bz_l * sa
    wz_b = tz0 - bx_l * sa + bz_l * ca
    m_buoy = (
        Matrix.Translation((wx_b, -wz_b, base_y + by_l))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Diagonal((0.36, 0.085, 0.095, 1.0))
    )
    ret_b = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0, matrix=m_buoy)
    b_verts = set(ret_b["verts"])
    for f in bm.faces:
        if all(v in b_verts for v in f.verts):
            f.smooth = True
            f.material_index = 3

    mesh = bpy.data.meshes.new("Pacifica_LifeguardTower")
    obj = bpy.data.objects.new("Pacifica_LifeguardTower", mesh)
    bpy.context.collection.objects.link(obj)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        obj.data.materials.append(m)
    return obj


def build_surfboard_rack_and_benches(mats):
    """
    Builds weathered wooden boardwalk timber planks along the North perimeter (z in [-23.4..-21.8]),
    an upgraded surfboard rack with 4 sculpted striped fiberglass surfboards at (-20.5, -22.6),
    and 3 coastal benches strictly outside playable & LiDAR bounds.
    mats = [timber, concrete_bench, surfboards_mat]
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Weathered Wooden Boardwalk Apron outside North LiDAR edge (z=-22.5, x in [-23.5..+21.5])
    for bx in np.linspace(-22.5, 20.5, 15):
        bz = -22.45
        by = float(evaluate_surface_height(float(bx), bz)) + 0.04
        add_box_uv(bm, uv_layer, (float(bx), by, bz), (2.92, 0.09, 1.48), mat_idx=0, uv_scale=0.55)
    for sx_b in np.linspace(-23.5, 21.5, 16):
        by_b = float(evaluate_surface_height(float(sx_b), -22.45)) + 0.03
        add_box_uv(bm, uv_layer, (float(sx_b), by_b, -23.15), (0.14, 0.14, 0.14), mat_idx=0, uv_scale=0.8)

    # 2. Surfboard Rack at (-20.5, -22.5)
    rx0, rz0 = -20.5, -22.5
    ry0 = float(evaluate_surface_height(rx0, rz0)) + 0.05
    for dx in (-1.08, 1.08):
        add_box_uv(bm, uv_layer, (rx0 + dx, ry0 + 0.68, rz0), (0.12, 1.38, 0.12), mat_idx=0, uv_scale=0.8)
        add_box_uv(bm, uv_layer, (rx0 + dx, ry0 + 0.08, rz0), (0.14, 0.12, 0.96), mat_idx=0, uv_scale=0.8)
    add_box_uv(bm, uv_layer, (rx0, ry0 + 0.18, rz0), (2.28, 0.10, 0.14), mat_idx=0, uv_scale=0.8)
    add_box_uv(bm, uv_layer, (rx0, ry0 + 1.06, rz0 + 0.10), (2.28, 0.10, 0.12), mat_idx=0, uv_scale=0.8)

    # 4 sculpted fiberglass surfboards mapped to the 4 panels of Pacifca_Surfboards_Albedo
    board_xs = [-0.72, -0.24, 0.24, 0.72]
    for bi, bdx in enumerate(board_xs):
        bx = rx0 + bdx
        m = (
            Matrix.Translation((bx, -(rz0 - 0.04), ry0 + 1.08))
            @ Matrix.Rotation(0.19, 4, "X")
            @ Matrix.Diagonal((0.23, 0.042, 1.06, 1.0))
        )
        ret = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0, matrix=m)
        verts = set(ret["verts"])
        u_min = bi / 4.0 + 0.02
        u_max = (bi + 1) / 4.0 - 0.02
        for f in bm.faces:
            if all(v in verts for v in f.verts):
                f.smooth = True
                f.material_index = 2
                for lp in f.loops:
                    # Map local surfboard X/Z onto panel [u_min..u_max] x [0..1]
                    lx = (lp.vert.co.x - bx) / 0.23 * 0.5 + 0.5
                    lz = (lp.vert.co.z - (ry0 + 1.08)) / 1.06 * 0.5 + 0.5
                    lp[uv_layer].uv = (u_min + np.clip(lx, 0.0, 1.0) * (u_max - u_min), float(np.clip(lz, 0.0, 1.0)))

    # 3. Coastal Boardwalk Benches outside LiDAR grid
    bench_specs = [
        (-13.5, -22.2, 0.0),
        (11.5, -22.2, 0.0),
        (29.2, 2.0, math.pi * 0.5),
    ]
    for bx, bz, rot_z in bench_specs:
        by = float(evaluate_surface_height(bx, bz))
        add_box_uv(bm, uv_layer, (bx, by + 0.44, bz), (2.45, 0.12, 0.58), mat_idx=0, rot_z=rot_z, uv_scale=0.6)
        ca, sa = math.cos(rot_z), math.sin(rot_z)
        for leg_x in (-0.86, 0.86):
            lx = bx + leg_x * ca
            lz = bz - leg_x * sa
            add_box_uv(bm, uv_layer, (lx, by + 0.21, lz), (0.24, 0.44, 0.50), mat_idx=1, rot_z=rot_z, uv_scale=0.6)

    mesh = bpy.data.meshes.new("Pacifica_BeachProps")
    obj = bpy.data.objects.new("Pacifica_BeachProps", mesh)
    bpy.context.collection.objects.link(obj)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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
    """Parses the exported GLB binary buffer directly to confirm Three.js (tx, ty, tz) exactness & Wave-2 tags."""
    with open(OUTPUT_GLB, "rb") as f:
        magic, version, total_len = struct.unpack("<III", f.read(12))
        assert magic == 0x46546C67, "Invalid GLB header"
        json_len, _ = struct.unpack("<II", f.read(8))
        gltf = json.loads(f.read(json_len).decode("utf-8"))
        bin_len, _ = struct.unpack("<II", f.read(8))
        bin_blob = f.read(bin_len)

    terrain_mesh = next(m for m in gltf["meshes"] if "Pacifica_Terrain" in m["name"])
    all_verts = []
    for prim in terrain_mesh["primitives"]:
        pos_acc_idx = prim["attributes"]["POSITION"]
        acc = gltf["accessors"][pos_acc_idx]
        bv = gltf["bufferViews"][acc["bufferView"]]
        offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        v = np.frombuffer(bin_blob, dtype=np.float32, count=acc["count"] * 3, offset=offset).reshape(-1, 3)
        all_verts.append(v)
    verts = np.vstack(all_verts)

    in_lidar = (
        (verts[:, 0] >= LIDAR_MIN_X - 1e-4) & (verts[:, 0] <= LIDAR_MAX_X + 1e-4)
        & (verts[:, 2] >= LIDAR_MIN_Z - 1e-4) & (verts[:, 2] <= LIDAR_MAX_Z + 1e-4)
    )
    sub = verts[in_lidar]
    expected_y = evaluate_surface_height(sub[:, 0], sub[:, 2])
    max_err_mm = float(np.max(np.abs(sub[:, 1] - expected_y))) * 1000.0
    print(f"GLB vs Analytical Three.js (tx, ty, tz) Check: {len(sub)} verts across {len(terrain_mesh['primitives'])} primitives, max error = {max_err_mm:.4f} mm")
    print(f"GLB Terrain Three.js BBox min={verts.min(axis=0).round(3)}, max={verts.max(axis=0).round(3)}")
    if max_err_mm > 0.5:
        raise RuntimeError(f"GLB-to-heightfield error exceeded 0.5mm: {max_err_mm:.4f} mm")

    # Audit Wave-2 mesh names, Ocean UV orientation, and Palm Frond alphaMode
    mesh_names = [m["name"] for m in gltf["meshes"]]
    node_names = [n["name"] for n in gltf["nodes"]]
    print(f"GLB Nodes: {node_names}")
    print(f"GLB Meshes: {mesh_names}")

    ocean_mesh = next(m for m in gltf["meshes"] if m["name"] == "Pacifica_Ocean_Water")
    o_prim = ocean_mesh["primitives"][0]
    o_pos_acc = gltf["accessors"][o_prim["attributes"]["POSITION"]]
    o_pos_bv = gltf["bufferViews"][o_pos_acc["bufferView"]]
    o_pos = np.frombuffer(bin_blob, dtype=np.float32, count=o_pos_acc["count"] * 3, offset=o_pos_bv.get("byteOffset", 0) + o_pos_acc.get("byteOffset", 0)).reshape(-1, 3)
    o_uv_acc = gltf["accessors"][o_prim["attributes"]["TEXCOORD_0"]]
    o_uv_bv = gltf["bufferViews"][o_uv_acc["bufferView"]]
    o_uv = np.frombuffer(bin_blob, dtype=np.float32, count=o_uv_acc["count"] * 2, offset=o_uv_bv.get("byteOffset", 0) + o_uv_acc.get("byteOffset", 0)).reshape(-1, 2)
    z_min_idx = int(np.argmin(o_pos[:, 2]))
    z_max_idx = int(np.argmax(o_pos[:, 2]))
    print(f"Ocean Water Audit: z_min={o_pos[z_min_idx, 2]:.2f}m (v={o_uv[z_min_idx, 1]:.3f}), z_max={o_pos[z_max_idx, 2]:.2f}m (v={o_uv[z_max_idx, 1]:.3f})")

    fronds_mat = next(m for m in gltf["materials"] if "Palm_Fronds" in m["name"])
    print(f"Palm Fronds Material Audit: alphaMode={fronds_mat.get('alphaMode')}, alphaCutoff={fronds_mat.get('alphaCutoff')}, doubleSided={fronds_mat.get('doubleSided')}")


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
    # Washingtonia palms, detailed lifeguard tower, wet shoreline, and Pacific Ocean sunset horizon
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 23.0
    cam_data.clip_end = 950.0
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

    print("1/5 Generating photorealistic Pacifica Beach PBR textures...")
    conc_alb, conc_norm, slab_alb, slab_norm, conc_rough_mac, conc_ao_mac, conc_actual_lin = generate_concrete_textures()
    tile_alb, tile_norm, tile_rough = generate_pool_tile_textures()
    coping_alb, coping_norm, coping_rough = generate_coping_textures()
    sand_alb, sand_norm, sand_rough_mac, sand_actual_lin = generate_sand_textures()
    ocean_alb, ocean_norm = generate_ocean_textures()
    bark_alb, bark_norm, thatch_rgba, frond_rgba, frond_norm = generate_palm_textures()
    wood_alb, wood_norm, surfboards_alb = generate_prop_textures()

    conc_mat = make_pbr_mat(
        "Pacifica_Concrete",
        albedo_img=conc_alb,
        normal_img=conc_norm,
        normal_strength=1.25,
        rough_img=conc_rough_mac,
        rough_uv_map="UVMap_Macro",
        rough_extend="EXTEND",
        ao_img=conc_ao_mac,
        ao_uv_map="UVMap_Macro",
        tex_extend="REPEAT",
        use_vertex_color=True,
        specular_ior=0.45,
    )
    slab_mat = make_pbr_mat(
        "Pacifica_Concrete_Slab",
        albedo_img=slab_alb,
        normal_img=slab_norm,
        normal_strength=1.28,
        rough_img=conc_rough_mac,
        rough_uv_map="UVMap_Macro",
        rough_extend="EXTEND",
        ao_img=conc_ao_mac,
        ao_uv_map="UVMap_Macro",
        tex_extend="REPEAT",
        use_vertex_color=True,
        specular_ior=0.45,
    )
    sand_mat = make_pbr_mat(
        "Pacifica_Beach_Sand",
        albedo_img=sand_alb,
        normal_img=sand_norm,
        normal_strength=1.05,
        rough_img=sand_rough_mac,
        rough_uv_map="UVMap_Macro",
        rough_extend="EXTEND",
        tex_extend="REPEAT",
        use_vertex_color=True,
        specular_ior=0.52,
    )
    tile_mat = make_pbr_mat(
        "Pacifica_Pool_Tiles",
        albedo_img=tile_alb,
        normal_img=tile_norm,
        normal_strength=1.20,
        rough_img=tile_rough,
        tex_extend="REPEAT",
        specular_ior=0.65,
    )
    coping_mat = make_pbr_mat(
        "Pacifica_Coping",
        albedo_img=coping_alb,
        normal_img=coping_norm,
        normal_strength=0.90,
        rough_img=coping_rough,
        tex_extend="REPEAT",
        specular_ior=0.50,
    )
    ocean_mat = make_pbr_mat(
        "Pacifica_Ocean_Water_Mat",
        roughness=0.16,
        metallic=0.0,
        albedo_img=ocean_alb,
        normal_img=ocean_norm,
        normal_strength=1.20,
        normal_scale=(96.0, 48.0),
        normal_extend="REPEAT",
        tex_extend="EXTEND",
        specular_ior=0.34,
    )

    bark_mat = make_pbr_mat(
        "Palm_Bark_Mat",
        roughness=0.88,
        albedo_img=bark_alb,
        normal_img=bark_norm,
        normal_strength=1.20,
        tex_extend="REPEAT",
    )
    thatch_mat = make_pbr_mat(
        "Palm_Thatch_Mat",
        roughness=0.88,
        albedo_img=thatch_rgba,
        tex_extend="REPEAT",
        alpha_cutoff=0.42,
        double_sided=True,
    )
    frond_mat = make_pbr_mat(
        "Pacifica_Palm_Fronds_Mat",
        roughness=0.50,
        albedo_img=frond_rgba,
        normal_img=frond_norm,
        normal_strength=0.95,
        tex_extend="EXTEND",
        alpha_cutoff=0.45,
        double_sided=True,
        specular_ior=0.40,
        subsurface_weight=0.25,
    )

    white_wood = make_pbr_mat(
        "Tower_White_Mat",
        roughness=0.66,
        albedo_img=wood_alb,
        normal_img=wood_norm,
        normal_strength=0.55,
        tex_extend="REPEAT",
    )
    # Tint Tower_White & Tower_PastelBlue cleanly via RGB mix or direct textured tint
    white_bsdf = white_wood.node_tree.nodes.get("Principled BSDF")
    white_tex = next(n for n in white_wood.node_tree.nodes if n.type == "TEX_IMAGE" and n.image == wood_alb)
    w_mix = white_wood.node_tree.nodes.new("ShaderNodeMix")
    w_mix.data_type = "RGBA"; w_mix.blend_type = "MULTIPLY"; w_mix.inputs["Factor"].default_value = 1.0
    w_mix.inputs[7].default_value = (1.0, 1.0, 1.0, 1.0)
    white_wood.node_tree.links.new(white_tex.outputs["Color"], w_mix.inputs[6])
    white_wood.node_tree.links.new(w_mix.outputs[2], white_bsdf.inputs["Base Color"])

    pastel_blue = make_pbr_mat(
        "Tower_PastelBlue_Mat",
        roughness=0.62,
        albedo_img=wood_alb,
        normal_img=wood_norm,
        normal_strength=0.60,
        tex_extend="REPEAT",
    )
    pb_bsdf = pastel_blue.node_tree.nodes.get("Principled BSDF")
    pb_tex = next(n for n in pastel_blue.node_tree.nodes if n.type == "TEX_IMAGE" and n.image == wood_alb)
    pb_mix = pastel_blue.node_tree.nodes.new("ShaderNodeMix")
    pb_mix.data_type = "RGBA"; pb_mix.blend_type = "MULTIPLY"; pb_mix.inputs["Factor"].default_value = 1.0
    pb_mix.inputs[7].default_value = (0.42, 0.78, 0.90, 1.0)
    pastel_blue.node_tree.links.new(pb_tex.outputs["Color"], pb_mix.inputs[6])
    pastel_blue.node_tree.links.new(pb_mix.outputs[2], pb_bsdf.inputs["Base Color"])

    dark_window = make_pbr_mat("Tower_Window_Mat", base_color=(0.04, 0.09, 0.14, 1.0), roughness=0.08, specular_ior=0.75)
    red_buoy = make_pbr_mat("Rescue_Buoy_Mat", base_color=(0.86, 0.13, 0.09, 1.0), roughness=0.35)

    timber_mat = make_pbr_mat(
        "Boardwalk_Timber_Mat",
        roughness=0.82,
        albedo_img=wood_alb,
        normal_img=wood_norm,
        normal_strength=0.90,
        tex_extend="REPEAT",
    )
    tb_bsdf = timber_mat.node_tree.nodes.get("Principled BSDF")
    tb_tex = next(n for n in timber_mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image == wood_alb)
    tb_mix = timber_mat.node_tree.nodes.new("ShaderNodeMix")
    tb_mix.data_type = "RGBA"; tb_mix.blend_type = "MULTIPLY"; tb_mix.inputs["Factor"].default_value = 1.0
    tb_mix.inputs[7].default_value = (0.62, 0.44, 0.28, 1.0)
    timber_mat.node_tree.links.new(tb_tex.outputs["Color"], tb_mix.inputs[6])
    timber_mat.node_tree.links.new(tb_mix.outputs[2], tb_bsdf.inputs["Base Color"])

    bench_conc_mat = make_pbr_mat(
        "Bench_Concrete_Mat",
        roughness=0.76,
        albedo_img=conc_alb,
        normal_img=conc_norm,
        normal_strength=0.70,
        tex_extend="REPEAT",
    )
    surfboards_mat = make_pbr_mat(
        "Pacifica_Surfboards_Mat",
        roughness=0.16,
        albedo_img=surfboards_alb,
        tex_extend="EXTEND",
        specular_ior=0.62,
    )

    print("2/5 Building 3D meshes (terrain, pool tiles, pool coping, ocean, Washingtonia palms, lifeguard tower, boardwalk)...")
    build_terrain_mesh(conc_mat, slab_mat, sand_mat, conc_actual_lin, sand_actual_lin)
    build_pool_tiles(tile_mat)
    build_pool_coping(coping_mat)
    build_ocean_strip(ocean_mat)
    build_california_palms(bark_mat, thatch_mat, frond_mat)
    build_lifeguard_tower([white_wood, pastel_blue, dark_window, red_buoy, timber_mat])
    build_surfboard_rack_and_benches([timber_mat, bench_conc_mat, surfboards_mat])

    print("3/5 Exporting & verifying pacifica_bowl_lidar.json...")
    export_and_verify_lidar_json()

    print("4/5 Exporting pacifica_bowl_game.glb...")
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_image_format="JPEG",
        export_image_quality=86,
        export_jpeg_quality=86,
        export_all_vertex_colors=True,
    )
    glb_mb = os.path.getsize(OUTPUT_GLB) / (1024 * 1024)
    print(f"Exported GLB -> {OUTPUT_GLB} ({glb_mb:.2f} MB)")
    verify_glb_against_lidar()

    print("5/5 Rendering Golden Hour 16:9 hero thumbnail...")
    render_hero_thumbnail()
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
