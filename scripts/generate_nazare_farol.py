#!/usr/bin/env python3
"""
scripts/generate_nazare_farol.py

Procedural Blender 5.2 generator for Nazaré Farol (`nazare_farol`),
a photorealistic Portuguese Atlantic downhill surfskate run down Estrada do Farol
straight toward Forte de São Miguel Arcanjo & the red Farol da Nazaré lighthouse,
flanked by natural stratified sedimentary limestone rock halfpipe walls, realistic
European surf campervans with crisp straight planar wooden ramps, weathered utility
poles with sagging overhead power cables, low coastal olive/sage scrub carpets,
rustic cliff-edge timber bollards, dramatic stratified promontory cliffs,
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
# Coordinates strictly preserved for full compatibility with Wave 2 (#117)
PULLOUT_SPECS = [
    # 1. Upper-West Pullout: Classic Ocean-Blue & Cream VW Surf Camper + Launch Kicker facing downhill (+Z)
    {
        "name": "UpperWest",
        "side": -1,
        "z_center": -24.0,
        "van_x": -11.2,
        "van_z": -24.0,
        "van_yaw": 0.08,
        "van_color": (0.14, 0.34, 0.52, 1.0),  # classic Atlantic ocean-blue lower body
        "van_upper": "cream",
        "ramp_x0": -8.2,
        "ramp_x1": -5.6,
        "ramp_z0": -28.0,
        "ramp_z1": -20.5,
        "ramp_h": 0.84,
        "ramp_dir": "downhill",
    },
    # 2. Mid-East Pullout: Warm Terracotta-Sand & Cream Surf Camper + Bank-to-Bank Kicker
    {
        "name": "MidEast",
        "side": 1,
        "z_center": -2.0,
        "van_x": 11.2,
        "van_z": -2.0,
        "van_yaw": -0.07,
        "van_color": (0.64, 0.34, 0.20, 1.0),  # warm Portuguese terracotta-sand lower body
        "van_upper": "cream",
        "ramp_x0": 5.6,
        "ramp_x1": 8.4,
        "ramp_z0": -6.5,
        "ramp_z1": 2.0,
        "ramp_h": 0.92,
        "ramp_dir": "downhill",
    },
    # 3. Lower-West Pullout: Crisp White & Charcoal-Grey European Surf Van + Plaza Launch Kicker
    {
        "name": "LowerWest",
        "side": -1,
        "z_center": 15.5,
        "van_x": -11.4,
        "van_z": 15.5,
        "van_yaw": 0.05,
        "van_color": (0.24, 0.27, 0.31, 1.0),  # sleek coastal charcoal-slate lower body
        "van_upper": "cream",
        "ramp_x0": -8.4,
        "ramp_x1": -5.7,
        "ramp_z0": 11.5,
        "ramp_z1": 19.0,
        "ramp_h": 0.80,
        "ramp_dir": "downhill",
    },
]


# ---------------------------------------------------------------------------
# C2 Smooth Analytical Math Primitives (UNCHANGED for Wave 2 compatibility)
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
    t = np.clip((26.0 - z) / 74.0, 0.0, 1.0)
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
    """
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)

    road_y = evaluate_road_base_y(z)
    plaza_blend = smoothstep5((z - 22.0) / 7.0)
    crown = 0.04 * (1.0 - smoothstep5(np.abs(x) / 6.0)) * (1.0 - plaza_blend)

    pullout_west_cut = np.zeros_like(x, dtype=np.float64)
    pullout_east_cut = np.zeros_like(x, dtype=np.float64)
    for spec in PULLOUT_SPECS:
        zc = spec["z_center"]
        mz = 1.0 - smoothstep5((np.abs(z - zc) - 4.6) / 5.0)
        if spec["side"] < 0:
            pullout_west_cut = np.maximum(pullout_west_cut, mz)
        else:
            pullout_east_cut = np.maximum(pullout_east_cut, mz)

    # 1. Natural Coastal Limestone Rock Halfpipe Walls along Estrada do Farol (z < 26)
    road_corridor_mask = (1.0 - smoothstep5((z - 21.0) / 6.5)) * smoothstep5((z + 49.5) / 4.5)

    u_west = np.clip((-x - 6.0) / 4.6, 0.0, 1.0)
    west_h = 2.05 + 0.22 * np.sin(z * 0.14 + 0.6) + 0.10 * np.cos(z * 0.29)
    rock_west_y = west_h * smoothstep5(u_west) * road_corridor_mask * (1.0 - pullout_west_cut)

    u_east = np.clip((x - 6.0) / 4.6, 0.0, 1.0)
    east_h = 2.20 + 0.24 * np.sin(z * 0.12 - 0.9) + 0.12 * np.cos(z * 0.25 + 0.4)
    rock_east_y = east_h * smoothstep5(u_east) * road_corridor_mask * (1.0 - pullout_east_cut)

    rock_y = np.maximum(rock_west_y, rock_east_y)
    rock_mask = np.clip(rock_y / 0.12, 0.0, 1.0)

    # 2. Crisp STRAIGHT PLANAR Wooden Kicker / Bank Ramps at the 3 Surf Van Pullouts
    ramp_y = np.zeros_like(x, dtype=np.float64)
    ramp_mask = np.zeros_like(x, dtype=np.float64)
    for spec in PULLOUT_SPECS:
        x0, x1 = spec["ramp_x0"], spec["ramp_x1"]
        z0, z1 = spec["ramp_z0"], spec["ramp_z1"]
        rh = spec["ramp_h"]
        z_top0 = z0 + 3.6
        z_top1 = z0 + 5.0
        up_lin = np.clip((z - z0) / (z_top0 - z0), 0.0, 1.0)
        dn_lin = np.clip((z1 - z) / max(z1 - z_top1, 0.5), 0.0, 1.0)
        prof_z = np.minimum(up_lin, dn_lin)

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
    r_plaza = np.hypot(dx_p / 1.15, dz_p)
    bowl_z_mask = smoothstep5((z - 24.5) / 4.5)
    u_bowl = np.clip((r_plaza - 8.4) / 3.8, 0.0, 1.0)
    bowl_y = 2.05 * smoothstep5(u_bowl) * bowl_z_mask
    bowl_mask = smoothstep5((r_plaza - 8.2) / 0.8) * bowl_z_mask

    r_island = np.hypot(dx_p, dz_p)
    island_y = 0.44 * (1.0 - smoothstep5(r_island / 3.4)) * bowl_z_mask

    # Top-of-hill backstop berm (z < -47.5)
    top_berm_y = 1.45 * smoothstep5((-47.0 - z) / 2.6)

    y = road_y + crown + np.maximum(np.maximum(rock_y, bowl_y), np.maximum(ramp_y, top_berm_y)) + island_y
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
# Photorealistic Procedural PBR Texture Generators (Tileable 1024x1024 / 512x512)
# ---------------------------------------------------------------------------
def _tileable_value_noise_2d(u, v, period_u, period_v, seed=0):
    """Exact seamless periodic 2D value noise with C1 smoothstep interpolation."""
    pu = max(1, int(round(period_u)))
    pv = max(1, int(round(period_v)))
    ix0 = np.floor(u).astype(np.int64) % pu
    iy0 = np.floor(v).astype(np.int64) % pv
    ix1 = (ix0 + 1) % pu
    iy1 = (iy0 + 1) % pv
    fx = u - np.floor(u)
    fy = v - np.floor(v)
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)

    def h(x, y):
        n = (x * 374761393 + y * 668265263 + seed * 1442695041) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0

    a = h(ix0, iy0)
    b = h(ix1, iy0)
    c = h(ix0, iy1)
    d = h(ix1, iy1)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy


def _tileable_fbm_2d(xx, yy, base_freq_u, base_freq_v, octaves=4, seed=0):
    val = np.zeros_like(xx, dtype=np.float64)
    amp = 0.5
    norm = 0.0
    fu = int(base_freq_u)
    fv = int(base_freq_v)
    for i in range(octaves):
        val += amp * _tileable_value_noise_2d(xx * fu, yy * fv, fu, fv, seed + i * 37)
        norm += amp
        fu *= 2
        fv *= 2
        amp *= 0.5
    return val / max(norm, 1e-8)


def _value_noise_2d(u, v, seed=0):
    ix = np.floor(u).astype(np.int64)
    iy = np.floor(v).astype(np.int64)
    fx = u - ix
    fy = v - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)

    def h(x, y):
        n = (x * 374761393 + y * 668265263 + seed * 1442695041) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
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


def _height_to_normal_rgba(height_map, strength=2.4):
    # Periodic finite differences for seamless normal maps
    gx = 0.5 * (np.roll(height_map, -1, axis=1) - np.roll(height_map, 1, axis=1))
    gy = 0.5 * (np.roll(height_map, -1, axis=0) - np.roll(height_map, 1, axis=0))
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
    """Generate photorealistic procedural PBR textures matching real Nazaré photos."""
    n = 1024
    yy, xx = np.mgrid[0:n, 0:n] / float(n)

    # ------------------------------------------------------------------
    # 1. Sun-Bleached Cool-Grey Portuguese Asphalt (Estrada do Farol & Plaza)
    #    Matches Photo 3 & 4: worn cool-grey aggregate, subtle tire polish,
    #    fine coastal cracks, zero cartoon lines!
    # ------------------------------------------------------------------
    macro = _tileable_fbm_2d(xx, yy, 4, 4, octaves=4, seed=101)
    med = _tileable_fbm_2d(xx, yy, 16, 16, octaves=4, seed=109)
    agg = _tileable_value_noise_2d(xx * 256.0, yy * 256.0, 256, 256, seed=113)
    pebble = _tileable_value_noise_2d(xx * 128.0, yy * 128.0, 128, 128, seed=127)
    # Very subtle faint hairline asphalt weathering (matches Photo 3's smooth matte tarmac)
    crack_field = _tileable_fbm_2d(xx + 0.12 * macro, yy + 0.12 * med, 6, 6, octaves=3, seed=131)
    crack_mask = np.clip(1.0 - np.abs(crack_field - 0.5) * 65.0, 0.0, 1.0)
    # Sun-bleached coastal matte grey base (~0.34..0.44 sRGB)
    base_a = 0.35 + 0.06 * macro + 0.05 * med + 0.045 * (agg - 0.5) + 0.03 * (pebble - 0.5)
    base_a = base_a * (1.0 - 0.13 * crack_mask)
    # Cool neutral stone-grey asphalt tint
    asphalt_rgb = np.stack([
        base_a * 0.99,
        base_a * 1.00,
        base_a * 1.02,
        np.ones_like(base_a),
    ], axis=-1)
    asphalt_alb = _make_blender_image("Nazare_Asphalt_Alb", np.clip(asphalt_rgb, 0.0, 1.0))
    asphalt_h = 0.30 * med + 0.45 * agg + 0.25 * pebble - 0.16 * crack_mask
    asphalt_nrm = _make_blender_image("Nazare_Asphalt_Nrm", _height_to_normal_rgba(asphalt_h, 3.2), is_data=True)

    # ------------------------------------------------------------------
    # 2. Fortress Turnaround Plaza Weathered Grey Asphalt & Coastal Concrete
    #    ZERO loud black-and-white zebra stripes! Realistic weathered grey
    #    Portuguese tarmac with subtle limestone dust & faint expansion joints.
    # ------------------------------------------------------------------
    p_macro = _tileable_fbm_2d(xx, yy, 4, 4, octaves=4, seed=211)
    p_med = _tileable_fbm_2d(xx, yy, 14, 14, octaves=4, seed=223)
    p_fine = _tileable_value_noise_2d(xx * 220.0, yy * 220.0, 220, 220, seed=229)
    # Subtle coastal dust & slight pale limestone mottling
    dust_patch = np.clip((p_macro - 0.54) * 2.2, 0.0, 1.0)
    p_base = 0.39 + 0.08 * p_macro + 0.05 * p_med + 0.04 * (p_fine - 0.5)
    p_r = p_base * (1.0 + 0.22 * dust_patch)
    p_g = p_base * (1.0 + 0.20 * dust_patch)
    p_b = p_base * (1.01 + 0.15 * dust_patch)
    plaza_rgba = np.stack([p_r, p_g, p_b, np.ones_like(p_r)], axis=-1)
    plaza_alb = _make_blender_image("Nazare_PlazaAsphalt_Alb", np.clip(plaza_rgba, 0.0, 1.0))
    plaza_nrm = _make_blender_image("Nazare_PlazaAsphalt_Nrm", _height_to_normal_rgba(0.45 * p_med + 0.55 * p_fine, 3.0), is_data=True)

    # ------------------------------------------------------------------
    # 3. Natural Stratified Sedimentary Limestone (Cliffs & Rock Halfpipes)
    #    Matches Photos 1, 2, 4, 5: horizontal sedimentary bands of pale
    #    chalky cream, warm tan sandstone, weathered grey, and rust-ochre seams!
    # ------------------------------------------------------------------
    warp = _tileable_fbm_2d(xx, yy, 4, 4, octaves=3, seed=307) * 0.08
    yy_w = (yy + warp) % 1.0
    # Multi-frequency horizontal geological bedding layers
    band_low = np.sin(yy_w * math.tau * 7.0) * 0.5 + 0.5
    band_mid = np.sin(yy_w * math.tau * 19.0 + 1.1) * 0.5 + 0.5
    band_fine = np.sin(yy_w * math.tau * 43.0 - 0.4) * 0.5 + 0.5
    strata_val = 0.50 * band_low + 0.32 * band_mid + 0.18 * band_fine

    # Sharp horizontal bedding crevices & vertical fracture joints
    bedding_crevice = np.power(np.clip(1.0 - np.abs(np.sin(yy_w * math.tau * 14.0)), 0.0, 1.0), 8.0)
    vert_fissure = np.power(np.clip(1.0 - np.abs(_tileable_fbm_2d(xx, yy, 12, 4, 3, seed=313) - 0.5) * 4.5, 0.0, 1.0), 3.0)
    rock_grain = _tileable_fbm_2d(xx, yy, 32, 32, octaves=4, seed=317)
    rust_patch = _tileable_fbm_2d(xx, yy, 5, 8, octaves=3, seed=331)

    # Blend realistic Nazaré sedimentary limestone colors:
    #   pale cream limestone (0.76, 0.72, 0.62)
    #   warm tan sandstone   (0.62, 0.52, 0.39)
    #   weathered grey rock  (0.46, 0.45, 0.43)
    #   rust-ochre mineral   (0.50, 0.30, 0.19)
    t_cream = np.clip((strata_val - 0.48) * 2.2, 0.0, 1.0)
    t_grey = np.clip((0.42 - strata_val) * 2.1, 0.0, 1.0)
    t_rust = np.clip((rust_patch - 0.58) * 2.6, 0.0, 0.65)

    r_r = 0.60 + 0.17 * t_cream - 0.14 * t_grey + 0.05 * (rock_grain - 0.5)
    r_g = 0.51 + 0.21 * t_cream - 0.07 * t_grey + 0.04 * (rock_grain - 0.5)
    r_b = 0.39 + 0.23 * t_cream + 0.04 * t_grey + 0.04 * (rock_grain - 0.5)

    # Blend subtle rust-ochre seams
    r_r = r_r * (1.0 - t_rust) + 0.50 * t_rust
    r_g = r_g * (1.0 - t_rust) + 0.30 * t_rust
    r_b = r_b * (1.0 - t_rust) + 0.19 * t_rust

    # Darken crevices & fissures for strong photorealistic depth
    crev_dark = 1.0 - 0.45 * bedding_crevice - 0.28 * vert_fissure
    rock_rgba = np.stack([
        np.clip(r_r * crev_dark, 0.0, 1.0),
        np.clip(r_g * crev_dark, 0.0, 1.0),
        np.clip(r_b * crev_dark, 0.0, 1.0),
        np.ones_like(r_r),
    ], axis=-1)
    rock_alb = _make_blender_image("Nazare_Limestone_Alb", rock_rgba)
    rock_h = 0.45 * strata_val + 0.35 * rock_grain - 0.55 * bedding_crevice - 0.30 * vert_fissure
    rock_nrm = _make_blender_image("Nazare_Limestone_Nrm", _height_to_normal_rgba(rock_h, 6.0), is_data=True)

    # ------------------------------------------------------------------
    # 4. Authentic Forte de São Miguel Arcanjo Irregular Fieldstone Rubble Masonry
    #    Matches Photos 1, 3, 4: varied dark-brown, warm-tan & pale-buff
    #    hand-laid irregular stones with pale sandy-cream lime mortar!
    # ------------------------------------------------------------------
    n_rows = 24
    # Organic waviness in stone courses
    row_warp = _tileable_fbm_2d(xx, yy, 8, 8, octaves=3, seed=401) * 0.32
    ry = (yy * n_rows + row_warp) % n_rows
    row_i = np.floor(ry).astype(np.int64)
    fy = ry - row_i

    # Variable stone widths per course (staggered irregular fieldstone rubble)
    row_seed_hash = ((row_i * 73856093) ^ 19349663) & 0xFFFF
    row_cols = np.where((row_seed_hash % 3) == 0, 12.0, np.where((row_seed_hash % 3) == 1, 16.0, 10.0))
    row_off = (row_seed_hash % 100) / 100.0
    col_warp = _tileable_fbm_2d(xx, yy, 12, 12, octaves=2, seed=409) * 0.22
    rx = (xx * row_cols + row_off + col_warp) % row_cols
    col_i = np.floor(rx).astype(np.int64)
    fx = rx - col_i

    # Rounded organic mortar joints between irregular stones
    mortar_h = (fy < 0.13) | (fy > 0.91)
    mortar_v = (fx < 0.09) | (fx > 0.93)
    # Soft bevel distance from stone edge
    edge_d = np.minimum(np.minimum(fy, 1.0 - fy), np.minimum(fx, 1.0 - fx))
    mortar_mask = np.clip((0.12 - edge_d) / 0.07, 0.0, 1.0)
    mortar_mask = np.maximum(mortar_mask, (mortar_h | mortar_v).astype(np.float64) * 0.85)

    # Per-stone hash for rich authentic color diversity (dark umber -> warm tan -> pale limestone)
    stone_id = ((col_i * 374761393 + row_i * 668265263 + 911) & 0xFFFFFFFF)
    stone_id = (((stone_id ^ (stone_id >> 13)) * 1274126177) & 0xFFFFFFFF)
    s_rand1 = ((stone_id >> 16) & 0xFFFF) / 65535.0
    s_rand2 = (stone_id & 0xFFFF) / 65535.0

    stone_micro = _tileable_fbm_2d(xx, yy, 32, 32, octaves=4, seed=419)
    # Stone brightness varies strongly (0.24 dark umber stones up to 0.72 pale buff stones!)
    s_lum = 0.24 + 0.46 * s_rand1 + 0.10 * (stone_micro - 0.5)
    # Warmth varies from cool weathered grey-brown to warm terracotta/tan limestone
    s_warm = 0.85 + 0.30 * s_rand2
    st_r = np.clip(s_lum * 1.10 * s_warm, 0.0, 1.0)
    st_g = np.clip(s_lum * 0.96 * (0.94 + 0.12 * s_rand2), 0.0, 1.0)
    st_b = np.clip(s_lum * 0.80, 0.0, 1.0)

    # Pale sandy-cream Portuguese lime mortar (0.72, 0.68, 0.60)
    m_r = 0.71 + 0.06 * (stone_micro - 0.5)
    m_g = 0.67 + 0.06 * (stone_micro - 0.5)
    m_b = 0.59 + 0.05 * (stone_micro - 0.5)

    f_r = st_r * (1.0 - mortar_mask) + m_r * mortar_mask
    f_g = st_g * (1.0 - mortar_mask) + m_g * mortar_mask
    f_b = st_b * (1.0 - mortar_mask) + m_b * mortar_mask
    fort_rgba = np.stack([f_r, f_g, f_b, np.ones_like(f_r)], axis=-1)
    fort_alb = _make_blender_image("Nazare_FortStone_Alb", np.clip(fort_rgba, 0.0, 1.0))
    fort_h = (1.0 - mortar_mask) * (0.65 + 0.25 * s_rand1 + 0.15 * stone_micro)
    fort_nrm = _make_blender_image("Nazare_FortStone_Nrm", _height_to_normal_rgba(fort_h, 6.2), is_data=True)

    # ------------------------------------------------------------------
    # 5. Coastal Olive / Sage Scrub & Ice-Plant Foliage Carpet (512x512)
    #    Matches Photos 1, 2, 4, 5: dense dark-olive, muted sage & dry earth
    # ------------------------------------------------------------------
    ns = 512
    ys, xs = np.mgrid[0:ns, 0:ns] / float(ns)
    clump = _tileable_fbm_2d(xs, ys, 8, 8, octaves=4, seed=503)
    leaf = _tileable_value_noise_2d(xs * 96.0, ys * 96.0, 96, 96, seed=509)
    micro_l = _tileable_value_noise_2d(xs * 192.0, ys * 192.0, 192, 192, seed=521)
    veg_mix = 0.45 * clump + 0.35 * leaf + 0.20 * micro_l
    dry_t = np.clip((0.36 - clump) * 2.8, 0.0, 0.7)
    # Deep dark-olive to muted coastal sage-green
    v_r = (0.12 + 0.16 * veg_mix) * (1.0 - dry_t) + 0.29 * dry_t
    v_g = (0.17 + 0.19 * veg_mix) * (1.0 - dry_t) + 0.24 * dry_t
    v_b = (0.08 + 0.10 * veg_mix) * (1.0 - dry_t) + 0.15 * dry_t
    scrub_rgba = np.stack([v_r, v_g, v_b, np.ones_like(v_r)], axis=-1)
    scrub_alb = _make_blender_image("Nazare_Scrub_Alb", np.clip(scrub_rgba, 0.0, 1.0))
    scrub_nrm = _make_blender_image("Nazare_Scrub_Nrm", _height_to_normal_rgba(veg_mix, 5.2), is_data=True)

    # ------------------------------------------------------------------
    # 6. Weathered Skatepark Birch/Plywood Ramp Deck (512x512)
    # ------------------------------------------------------------------
    w_grain = _tileable_fbm_2d(xs, ys, 4, 32, octaves=4, seed=601)
    planks = ((xs * 6.0) % 1.0 < 0.028).astype(np.float64)
    w_val = (0.50 + 0.16 * w_grain) * (1.0 - 0.32 * planks)
    wood_rgba = np.stack([w_val * 1.12, w_val * 0.90, w_val * 0.64, np.ones_like(w_val)], axis=-1)
    wood_alb = _make_blender_image("Nazare_RampWood_Alb", np.clip(wood_rgba, 0.0, 1.0))
    wood_nrm = _make_blender_image("Nazare_RampWood_Nrm", _height_to_normal_rgba((1.0 - planks) * 0.45 + w_grain * 0.55, 2.8), is_data=True)

    return {
        "asphalt": (asphalt_alb, asphalt_nrm),
        "plaza": (plaza_alb, plaza_nrm),
        "rock": (rock_alb, rock_nrm),
        "fort": (fort_alb, fort_nrm),
        "scrub": (scrub_alb, scrub_nrm),
        "wood": (wood_alb, wood_nrm),
    }


def make_pbr_mat(
    name,
    base_color=(0.8, 0.8, 0.8, 1.0),
    albedo_img=None,
    normal_img=None,
    normal_strength=0.85,
    roughness=0.84,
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
    """Add a box in Three.js coordinates (cx, cy, cz), size (sx, sy, sz), rot_euler in Three.js."""
    sx, sy, sz = size_xyz
    mat_scale = Matrix.Diagonal((sx, sz, sy, 1.0))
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
    return res["verts"]


def _add_cable_segment(bm, p0, p1, radius=0.022, mat_idx=0):
    """Add a thin cylindrical wire segment between two Three.js points p0 and p1."""
    v0 = Vector(_to_blender(*p0))
    v1 = Vector(_to_blender(*p1))
    delta = v1 - v0
    length = delta.length
    if length < 1e-4:
        return
    mid = 0.5 * (v0 + v1)
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(delta.normalized())
    xform = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=False,
        segments=5,
        radius1=radius,
        radius2=radius,
        depth=length + 0.02,
        matrix=xform,
    )
    vset = set(res["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx


# ---------------------------------------------------------------------------
# 1. Playable Surface Mesh (Estrada do Farol + Stratified Limestone Halfpipes + Plaza)
# ---------------------------------------------------------------------------
def build_playable_terrain_mesh(asphalt_mat, rock_mat, plaza_mat, wood_mat):
    """
    Build the exact heightfield-synced playable mesh on the LiDAR grid (0.25m step)
    so GLB vs LiDAR error is literally 0.000 mm!
    """
    xs = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    zs = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    XX, ZZ = np.meshgrid(xs, zs)  # shape (NZ, NX)
    YY, masks = evaluate_surface_details(XX, ZZ)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    verts = []
    for iz in range(LIDAR_NZ):
        row = []
        for ix in range(LIDAR_NX):
            v = bm.verts.new(_to_blender(XX[iz, ix], YY[iz, ix], ZZ[iz, ix]))
            row.append(v)
        verts.append(row)

    # Material indices: 0 = road asphalt, 1 = stratified limestone rock, 2 = plaza asphalt, 3 = ramp wood
    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            v00 = verts[iz][ix]
            v10 = verts[iz][ix + 1]
            v11 = verts[iz + 1][ix + 1]
            v01 = verts[iz + 1][ix]

            f = bm.faces.new((v00, v01, v11, v10))
            f.smooth = True

            m_ramp = masks["ramp"][iz, ix]
            m_rock = masks["rock"][iz, ix]
            m_plaza = masks["plaza"][iz, ix]
            m_bowl = masks["bowl"][iz, ix]

            if m_ramp > 0.5:
                f.material_index = 3
            elif m_rock > 0.28 and m_plaza < 0.5:
                f.material_index = 1
            elif m_plaza > 0.45 or m_bowl > 0.35:
                f.material_index = 2
            else:
                f.material_index = 0

            for loop in f.loops:
                vx = loop.vert.co.x
                vz = -loop.vert.co.y
                vy = loop.vert.co.z

                if f.material_index == 0:
                    loop[uv_layer].uv = (vx * 0.14, vz * 0.14)
                    # Authentic Photo 3 look: weathered cool-grey Portuguese asphalt,
                    # subtle darkened tire tracks, and bright pale cream-white crushed limestone
                    # gravel shoulders along the road edges!
                    tire_l = math.exp(-((vx + 1.65) ** 2) / 0.85)
                    tire_r = math.exp(-((vx - 1.65) ** 2) / 0.85)
                    tire_wear = 0.06 * (tire_l + tire_r)
                    # Pale white/cream limestone gravel shoulder (stronger on East/+X side like Photo 3!)
                    gravel_e = max(0.0, min(1.0, (vx - 4.75) / 1.15))
                    gravel_w = max(0.0, min(1.0, (-vx - 5.10) / 1.05))
                    gravel_t = max(gravel_e, gravel_w)
                    if gravel_t > 0.01:
                        # Blend cool-grey asphalt into pale sun-bleached limestone gravel
                        r_c = (0.88 - tire_wear) * (1.0 - gravel_t) + 1.00 * gravel_t
                        g_c = (0.89 - tire_wear) * (1.0 - gravel_t) + 0.97 * gravel_t
                        b_c = (0.91 - tire_wear) * (1.0 - gravel_t) + 0.89 * gravel_t
                        loop[col_layer] = (r_c, g_c, b_c, 1.0)
                    else:
                        loop[col_layer] = (0.88 - tire_wear, 0.89 - tire_wear, 0.91 - tire_wear, 1.0)

                elif f.material_index == 1:
                    # Stratified limestone rock halfpipe: horizontal elevation-aligned UVs!
                    # so sedimentary bands run naturally horizontally along the rock walls!
                    loop[uv_layer].uv = ((vx + vz) * 0.12, vy * 0.30)
                    rel_h = max(0.0, min(1.0, (vy - float(evaluate_road_base_y(vz))) / 2.2))
                    # Subtle sunlit cream-tan top crest, slightly cooler weathered rock base
                    loop[col_layer] = (
                        0.84 + 0.14 * rel_h,
                        0.83 + 0.13 * rel_h,
                        0.80 + 0.10 * rel_h,
                        1.0,
                    )

                elif f.material_index == 2:
                    # Fortress Turnaround Plaza & Banked Bowl: realistic weathered grey asphalt
                    # floor transitioning to pale dusty coastal concrete/limestone on banked bowl rim!
                    loop[uv_layer].uv = (vx * 0.13, vz * 0.13)
                    bowl_t = max(0.0, min(1.0, vy / 1.95))
                    r_isl = math.hypot(vx, vz - PLAZA_CENTER_Z)
                    island_t = max(0.0, min(1.0, (3.6 - r_isl) / 1.4)) * (1.0 if vz > 28.0 else 0.0)
                    concrete_t = max(bowl_t * 0.72, island_t * 0.55)
                    loop[col_layer] = (
                        0.86 + 0.13 * concrete_t,
                        0.87 + 0.11 * concrete_t,
                        0.89 + 0.05 * concrete_t,
                        1.0,
                    )
                else:
                    loop[uv_layer].uv = (vx * 0.25, vz * 0.25)
                    loop[col_layer] = (0.94, 0.91, 0.86, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Playable_Terrain")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Playable_Terrain", mesh, [asphalt_mat, rock_mat, plaza_mat, wood_mat])


# ---------------------------------------------------------------------------
# 2. Crisp Straight Carpentry Details on Wooden Ramps + Detailed European Surf Campervans
# ---------------------------------------------------------------------------
def _add_extruded_van_section(bm, profile_yz, x_half_fn, mat_idx, smooth=False):
    """
    Extrude a closed 2D side-profile [(ly, lz), ...] symmetrically across X,
    with per-vertex half-width x_half_fn(ly, lz) for authentic automotive tumblehome & bevels.
    """
    n = len(profile_yz)
    left_v = []
    right_v = []
    for ly, lz in profile_yz:
        xh = x_half_fn(ly, lz)
        left_v.append(bm.verts.new(_to_blender(-xh, ly, lz)))
        right_v.append(bm.verts.new(_to_blender(xh, ly, lz)))

    # Left & right side faces
    f_l = bm.faces.new(left_v)
    f_l.material_index = mat_idx
    f_l.smooth = smooth
    f_r = bm.faces.new(list(reversed(right_v)))
    f_r.material_index = mat_idx
    f_r.smooth = smooth

    # Perimeter wrap quads (roof, windshield, nose, belly, rear hatch)
    for i in range(n):
        j = (i + 1) % n
        f = bm.faces.new((left_v[i], right_v[i], right_v[j], left_v[j]))
        f.material_index = mat_idx
        f.smooth = smooth


def _add_big_wave_surfboard(bm, cx, cy, cz, length, max_width, thickness, board_mat_idx, stringer_mat_idx, fin_mat_idx):
    """
    Build a sleek, lofted 3D Nazaré big-wave gun surfboard:
      - Pointed nose with subtle upward rocker lift
      - Smooth teardrop/gun outline tapering to a crisp pin-tail
      - Domed deck, rounded rails, center stringer stripe, and swept-back dorsal fin!
    """
    n_len = 16
    n_ring = 10
    rings = []

    for i in range(n_len + 1):
        t = i / float(n_len)  # 0 = pin-tail (-z), 1 = pointed nose (+z)
        lz = cz + (t - 0.5) * length
        # Big-wave gun outline: widest slightly forward of center (t ~ 0.54), sharp nose & pin-tail
        if i == 0 or i == n_len:
            hw = 0.008
            ht = 0.006
        else:
            w_env = math.pow(math.sin(math.pi * math.pow(t, 0.84)), 0.72)
            hw = max(0.012, 0.5 * max_width * w_env)
            ht = max(0.008, 0.5 * thickness * math.pow(math.sin(math.pi * t), 0.55))

        # Subtle nose & tail rocker curve
        nose_rock = 0.085 * (max(0.0, (t - 0.62) / 0.38) ** 2)
        tail_rock = 0.025 * (max(0.0, (0.24 - t) / 0.24) ** 2)
        ly_base = cy + nose_rock + tail_rock

        ring = []
        for j in range(n_ring):
            ang = (j / float(n_ring)) * math.tau
            vx = cx + math.cos(ang) * hw
            # Slightly flatter bottom hull, subtly domed top deck
            sy = math.sin(ang)
            vy = ly_base + (sy * ht * (1.15 if sy > 0 else 0.75))
            ring.append(bm.verts.new(_to_blender(vx, vy, lz)))
        rings.append(ring)

    # Connect lofted surfboard skin
    for i in range(n_len):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(n_ring):
            jn = (j + 1) % n_ring
            f = bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
            f.material_index = board_mat_idx
            f.smooth = True

    # Cap tail & nose tips
    f_tail = bm.faces.new(list(reversed(rings[0])))
    f_tail.material_index = board_mat_idx
    f_nose = bm.faces.new(rings[-1])
    f_nose.material_index = board_mat_idx

    # Center wooden stringer stripe running along the top deck
    for i in range(1, n_len - 1):
        t0 = i / float(n_len)
        t1 = (i + 1) / float(n_len)
        tm = 0.5 * (t0 + t1)
        lz_m = cz + (tm - 0.5) * length
        ht_m = max(0.008, 0.5 * thickness * math.pow(math.sin(math.pi * tm), 0.55))
        nose_r = 0.085 * (max(0.0, (tm - 0.62) / 0.38) ** 2)
        tail_r = 0.025 * (max(0.0, (0.24 - tm) / 0.24) ** 2)
        _add_box(bm, (cx, cy + nose_r + tail_r + ht_m * 1.15, lz_m), (0.022, 0.008, length / n_len + 0.01), mat_idx=stringer_mat_idx)

    # Swept-back dorsal surf fin near the pin-tail (pointing up on roof-racked board!)
    fin_z = cz - length * 0.36
    fin_y = cy + thickness * 0.55 + 0.02
    fin_prof = [
        (fin_y, fin_z + 0.12),
        (fin_y, fin_z - 0.10),
        (fin_y + 0.17, fin_z - 0.16),
        (fin_y + 0.15, fin_z - 0.04),
        (fin_y + 0.07, fin_z + 0.06),
    ]
    n_f = len(fin_prof)
    fl = [bm.verts.new(_to_blender(cx - 0.009, fy, fz)) for fy, fz in fin_prof]
    fr = [bm.verts.new(_to_blender(cx + 0.009, fy, fz)) for fy, fz in fin_prof]
    bm.faces.new(fl).material_index = fin_mat_idx
    bm.faces.new(list(reversed(fr))).material_index = fin_mat_idx
    for k in range(n_f):
        kn = (k + 1) % n_f
        bm.faces.new((fl[k], fr[k], fr[kn], fl[kn])).material_index = fin_mat_idx


def _add_detailed_wheel(bm, wx, wy, wz, tire_mat_idx, rim_mat_idx, side_sign):
    """Build a detailed multi-piece automotive wheel: tire, recessed alloy rim, and chrome hubcap."""
    # Outer rubber tire (22 segments for crisp circular profile)
    wmat = Matrix.Translation(Vector(_to_blender(wx, wy, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
    res = bmesh.ops.create_cone(bm, cap_ends=True, segments=22, radius1=0.37, radius2=0.37, depth=0.25, matrix=wmat)
    vset = set(res["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = tire_mat_idx
            f.smooth = True

    # Silver alloy/steel rim face on outward side
    rmat = Matrix.Translation(Vector(_to_blender(wx + side_sign * 0.115, wy, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
    res_r = bmesh.ops.create_cone(bm, cap_ends=True, segments=18, radius1=0.23, radius2=0.23, depth=0.045, matrix=rmat)
    vset_r = set(res_r["verts"])
    for f in bm.faces:
        if all(v in vset_r for v in f.verts):
            f.material_index = rim_mat_idx
            f.smooth = True

    # Raised chrome center hubcap
    hmat = Matrix.Translation(Vector(_to_blender(wx + side_sign * 0.140, wy, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
    res_h = bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.095, radius2=0.075, depth=0.04, matrix=hmat)
    vset_h = set(res_h["verts"])
    for f in bm.faces:
        if all(v in vset_h for v in f.verts):
            f.material_index = rim_mat_idx
            f.smooth = True


def build_surf_vans_and_ramp_carpentry(mats):
    """
    mats: [0:wood, 1:dark_timber, 2:steel, 3:van_cream, 4:glass, 5:tire_trim, 6:chrome,
           7:board_yellow, 8:board_red, 9:board_teal, 10:van_body_0, 11:van_body_1, 12:van_body_2,
           13:headlight, 14:amber_light, 15:taillight_red, 16:plate_white, 17:bumper_grey]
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

        # ------------------------------------------------------------------
        # Detailed European Surf Campervan (VW T3/T4 / Sprinter Silhouette)
        # ------------------------------------------------------------------
        vx = spec["van_x"]
        vz = spec["van_z"]
        vy = float(evaluate_road_base_y(vz))
        yaw = spec["van_yaw"]
        van_mat_idx = 10 + idx
        upper_mat_idx = 3  # classic two-tone cream-white upper cabin

        van_bm = bmesh.new()

        # 1. Sculpted Lower Body Hull (two-tone lower painted section, y = 0.34 .. 1.18)
        lower_prof = [
            (0.34, -2.28),
            (0.34, 2.24),
            (0.46, 2.40),
            (0.84, 2.44),   # slight nose overhang
            (1.18, 2.34),   # hood / beltline front edge
            (1.18, -2.34),  # rear beltline
            (0.48, -2.36),
        ]
        _add_extruded_van_section(
            van_bm,
            lower_prof,
            lambda ly, lz: 0.96 if ly < 0.45 else (0.99 if abs(lz) > 2.25 else 1.02),
            mat_idx=van_mat_idx,
            smooth=False,
        )

        # 2. Sculpted Upper Cabin with Sloped Front Windshield & Beveled Roof (y = 1.18 .. 2.02)
        upper_prof = [
            (1.18, -2.33),
            (1.18, 2.33),   # base of windshield
            (1.30, 2.18),   # short sloped VW T4 nose/cowl
            (1.88, 1.72),   # top of sloped windshield (~37 deg rake!)
            (2.01, 1.44),   # beveled front roof edge
            (2.02, -1.96),  # long flat camper roof
            (1.89, -2.22),  # beveled rear roof edge
        ]
        def _upper_half_w(ly, lz):
            # Realistic automotive tumblehome: 1.01m at beltline -> 0.86m at roof crest
            t_h = max(0.0, min(1.0, (ly - 1.18) / 0.84))
            base_w = 1.01 - 0.14 * (t_h ** 1.25)
            # Slight front/rear corner taper
            end_taper = 0.04 if abs(lz) > 2.05 else 0.0
            return base_w - end_taper

        _add_extruded_van_section(van_bm, upper_prof, _upper_half_w, mat_idx=upper_mat_idx, smooth=False)

        # Subtle chrome/black two-tone beltline trim molding around the entire van
        _add_box(van_bm, (0.0, 1.18, 0.0), (2.06, 0.045, 4.70), mat_idx=6)

        # 3. Sloped Recessed Front Windshield (exact angle matching upper cabin!)
        ws_ang = -math.atan2(2.18 - 1.72, 1.88 - 1.30)  # pitch matching windshield rake
        # Black rubber windshield gasket frame
        _add_box(van_bm, (0.0, 1.59, 1.96), (1.76, 0.70, 0.055), rot_euler=(ws_ang, 0.0, 0.0), mat_idx=5)
        # Glossy dark tinted windshield glass
        _add_box(van_bm, (0.0, 1.59, 1.975), (1.66, 0.61, 0.055), rot_euler=(ws_ang, 0.0, 0.0), mat_idx=4)

        # 4. Side Cab & Camper Windows with Crisp A/B/C/D Pillars & Black Rubber Trim
        # (z_center, length) for Front Cab, Mid Sliding Door, Rear Quarter
        side_windows = [
            (1.36, 0.88),   # Front cab door window (behind A-pillar)
            (0.14, 1.24),   # Mid sliding-door camper window (between B & C pillars)
            (-1.38, 1.30),  # Rear camper quarter window (between C & D pillars)
        ]
        for side_s in (-1, 1):
            tumble_ang = -side_s * 0.14
            for wz_c, w_len in side_windows:
                # Black rubber window trim surround
                _add_box(van_bm, (side_s * 0.945, 1.56, wz_c), (0.045, 0.56, w_len + 0.06), rot_euler=(0.0, 0.0, tumble_ang), mat_idx=5)
                # Glossy tinted window glass
                _add_box(van_bm, (side_s * 0.955, 1.56, wz_c), (0.040, 0.48, w_len - 0.02), rot_euler=(0.0, 0.0, tumble_ang), mat_idx=4)
            # Black door handles (front cab & sliding door) + sliding door rail seam
            _add_box(van_bm, (side_s * 1.03, 1.04, 0.96), (0.04, 0.055, 0.16), mat_idx=5)
            _add_box(van_bm, (side_s * 1.03, 1.04, -0.42), (0.04, 0.055, 0.16), mat_idx=5)
            _add_box(van_bm, (side_s * 1.025, 0.96, -1.35), (0.025, 0.032, 1.55), mat_idx=5)
            # Side-view wing mirrors on slender stalks!
            _add_box(van_bm, (side_s * 1.08, 1.24, 1.72), (0.18, 0.035, 0.035), mat_idx=5)
            _add_box(van_bm, (side_s * 1.18, 1.32, 1.70), (0.07, 0.24, 0.14), mat_idx=5)

        # Rear Hatch Window (slightly angled)
        _add_box(van_bm, (0.0, 1.56, -2.28), (1.58, 0.54, 0.06), rot_euler=(0.14, 0.0, 0.0), mat_idx=5)
        _add_box(van_bm, (0.0, 1.56, -2.295), (1.48, 0.46, 0.06), rot_euler=(0.14, 0.0, 0.0), mat_idx=4)

        # 5. Front Fascia: Matte-Black Slat Radiator Grille, Chrome Badge, Headlights & Turn Signals
        _add_box(van_bm, (0.0, 0.88, 2.43), (1.16, 0.28, 0.06), mat_idx=5)
        # 3 horizontal chrome/grey grille slats
        for gy in (0.81, 0.88, 0.95):
            _add_box(van_bm, (0.0, gy, 2.455), (1.08, 0.022, 0.025), mat_idx=17)
        # Classic round chrome front emblem
        bmat = Matrix.Translation(Vector(_to_blender(0.0, 0.92, 2.46))) @ Matrix.Rotation(math.pi * 0.5, 4, "X")
        res_b = bmesh.ops.create_cone(van_bm, cap_ends=True, segments=14, radius1=0.095, radius2=0.095, depth=0.035, matrix=bmat)
        for f in van_bm.faces:
            if all(v in set(res_b["verts"]) for v in f.verts):
                f.material_index = 6

        # Bright glass headlights + amber outer turn signals
        for hx in (-1, 1):
            _add_box(van_bm, (hx * 0.68, 0.88, 2.435), (0.28, 0.22, 0.06), mat_idx=13)
            _add_box(van_bm, (hx * 0.88, 0.88, 2.415), (0.12, 0.21, 0.06), mat_idx=14)
            # Red rear taillights + amber rear indicator
            _add_box(van_bm, (hx * 0.84, 0.78, -2.365), (0.22, 0.34, 0.06), mat_idx=15)
            _add_box(van_bm, (hx * 0.84, 0.98, -2.365), (0.22, 0.11, 0.06), mat_idx=14)

        # Wrap-around dark-grey bumpers + European white license plates (front & rear)
        _add_box(van_bm, (0.0, 0.42, 2.44), (2.08, 0.20, 0.18), mat_idx=17)
        _add_box(van_bm, (0.0, 0.42, -2.41), (2.08, 0.20, 0.18), mat_idx=17)
        _add_box(van_bm, (0.0, 0.44, 2.535), (0.52, 0.12, 0.02), mat_idx=16)
        _add_box(van_bm, (0.0, 0.62, -2.375), (0.52, 0.12, 0.02), mat_idx=16)

        # 6. Smooth Continuous 3D Wheel-Arch Fender Flares + 4 Multi-Piece Detailed Wheels
        for side_s in (-1, 1):
            wx = side_s * 0.91
            for wz in (-1.42, 1.42):
                # Dark recessed wheel-well cavity behind wheel
                _add_box(van_bm, (side_s * 0.85, 0.44, wz), (0.34, 0.56, 0.82), mat_idx=5)
                # Smooth continuous 12-segment crescent fender flare arch hugging the tire cleanly
                r_in, r_out = 0.405, 0.465
                x_in, x_out = side_s * 0.97, side_s * 1.055
                n_arch = 12
                arch_rings = []
                for k in range(n_arch + 1):
                    ang = math.radians(-84.0 + k * (168.0 / n_arch))
                    s_a, c_a = math.sin(ang), math.cos(ang)
                    p_in_0 = van_bm.verts.new(_to_blender(x_in, 0.37 + c_a * r_in, wz + s_a * r_in))
                    p_out_0 = van_bm.verts.new(_to_blender(x_out, 0.37 + c_a * r_in, wz + s_a * r_in))
                    p_out_1 = van_bm.verts.new(_to_blender(x_out, 0.37 + c_a * r_out, wz + s_a * r_out))
                    p_in_1 = van_bm.verts.new(_to_blender(x_in, 0.37 + c_a * r_out, wz + s_a * r_out))
                    arch_rings.append((p_in_0, p_out_0, p_out_1, p_in_1))
                for k in range(n_arch):
                    a0, b0, c0, d0 = arch_rings[k]
                    a1, b1, c1, d1 = arch_rings[k + 1]
                    for quad in [(b0, b1, c1, c0), (c0, c1, d1, d0), (a0, d0, d1, a1), (a0, a1, b1, b0)]:
                        try:
                            qf = van_bm.faces.new(quad if side_s > 0 else list(reversed(quad)))
                            qf.material_index = 17
                            qf.smooth = True
                        except ValueError:
                            pass
                # Detailed tire + alloy rim + chrome hubcap grounded at y = 0.0!
                _add_detailed_wheel(van_bm, wx, 0.37, wz, tire_mat_idx=5, rim_mat_idx=6, side_sign=side_s)

        # 7. Tubular Roof Rack + 2 Authentic Lofted Big-Wave Gun Surfboards!
        rack_y = 2.09
        # Tubular longitudinal side rails + mounting feet
        for rx in (-0.78, 0.78):
            _add_box(van_bm, (rx, rack_y + 0.04, -0.15), (0.035, 0.035, 2.95), mat_idx=5)
            for rz in (-1.35, -0.15, 1.05):
                _add_box(van_bm, (rx, rack_y - 0.03, rz), (0.04, 0.13, 0.05), mat_idx=5)
        # 3 tubular roof-rack crossbars
        for rz in (-1.35, -0.15, 1.05):
            _add_box(van_bm, (0.0, rack_y, rz), (1.64, 0.035, 0.045), mat_idx=5)

        # 2 sleek pointed big-wave gun surfboards strapped side-by-side on the rack!
        _add_big_wave_surfboard(
            van_bm,
            cx=-0.34,
            cy=rack_y + 0.055,
            cz=0.05,
            length=2.85,
            max_width=0.52,
            thickness=0.075,
            board_mat_idx=7,
            stringer_mat_idx=1,
            fin_mat_idx=5,
        )
        _add_big_wave_surfboard(
            van_bm,
            cx=0.34,
            cy=rack_y + 0.055,
            cz=-0.12,
            length=2.65,
            max_width=0.50,
            thickness=0.072,
            board_mat_idx=8 + (idx % 2),
            stringer_mat_idx=1,
            fin_mat_idx=5,
        )
        # Black surf-rack tie-down straps wrapping over the boards at front & rear crossbars
        for rz in (-0.85, 0.65):
            for bx in (-0.34, 0.34):
                _add_box(van_bm, (bx, rack_y + 0.085, rz), (0.50, 0.022, 0.04), mat_idx=5)

        # Exact local road downhill slope at van's Z so all 4 tires sit 100% flush on the concrete!
        # In Blender coords (by = -tz, bz = ty), positive X-rotation pitches the +tz (-by) front nose DOWNHILL!
        y_fwd = float(evaluate_road_base_y(vz + 1.5))
        y_bwd = float(evaluate_road_base_y(vz - 1.5))
        pitch = math.atan2(y_bwd - y_fwd, 3.0)
        xform = (
            Matrix.Translation(Vector(_to_blender(vx, vy, vz)))
            @ Euler((pitch, 0.0, yaw), "XYZ").to_matrix().to_4x4()
        )
        bmesh.ops.transform(van_bm, matrix=xform, verts=van_bm.verts)

        vert_map = {}
        for v in van_bm.verts:
            vert_map[v.index] = bm.verts.new(v.co)
        for f in van_bm.faces:
            try:
                nf = bm.faces.new([vert_map[v.index] for v in f.verts])
                nf.material_index = f.material_index
                nf.smooth = f.smooth
            except ValueError:
                pass
        van_bm.free()

    mesh = bpy.data.meshes.new("Nazare_SurfVans_And_Ramps")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_SurfVans_And_Ramps", mesh, mats)


# ---------------------------------------------------------------------------
# 3. Hero Landmark: Authentic Forte de São Miguel Arcanjo & Red Farol Lighthouse
#    Matches Photos 1, 2, 3, 4:
#      - Two-tone weathered fieldstone angular bastion wings (darker left, paler right!)
#      - Recessed central arched stone entrance doorway facing Estrada do Farol
#      - Carved stone niches & plaque above the archway
#      - White-plastered lighthouse house + crimson-red cylindrical Farol lantern
#      - Subtle roof viewing railings & spectator silhouettes watching the waves
# ---------------------------------------------------------------------------
def build_forte_sao_miguel(mats):
    """
    mats: [fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
           farol_white_mat, lantern_glow_mat, iron_dark_mat, spectator_dark_mat]
    """
    bm = bmesh.new()

    # Angular star-bastion footprint matching Photos 1, 3, 4 (recessed central entrance notch at (0, 54.0)!)
    bastion_poly = [
        (-13.8, 52.0),  # Front-West wing corner (projects forward, darker weathered stone)
        (-2.6, 52.2),   # Left side of recessed central entrance notch
        (-2.2, 54.4),   # Inner-left entrance wall
        (2.2, 54.4),    # Inner-right entrance wall
        (2.6, 52.2),    # Right side of recessed central entrance notch
        (13.6, 51.8),   # Front-East wing corner (projects forward, paler sunlit stone)
        (16.2, 62.5),   # East bastion point
        (11.2, 76.5),   # SE seaward flank
        (0.5, 84.5),    # Iconic seaward prow
        (-12.5, 75.0),  # SW seaward flank
        (-16.0, 62.5),  # West bastion point (Farol lighthouse corner)
    ]

    y_bot = OCEAN_Y - 1.0
    y_deck = 5.2
    y_parapet = 6.35

    bot_verts = []
    top_verts = []
    for px, pz in bastion_poly:
        bx_b = px * 1.10
        bz_b = 67.0 + (pz - 67.0) * 1.08
        bot_verts.append(bm.verts.new(_to_blender(bx_b, y_bot, bz_b)))
        top_verts.append(bm.verts.new(_to_blender(px, y_deck, pz)))

    n = len(bastion_poly)
    for i in range(n):
        j = (i + 1) % n
        f = bm.faces.new((bot_verts[i], bot_verts[j], top_verts[j], top_verts[i]))
        f.material_index = 0
    f_top = bm.faces.new(top_verts)
    f_top.material_index = 1

    # Perimeter stone parapet wall + weathered limestone coping cap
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
            (0.85, y_parapet - y_deck, seg_len + 0.35),
            rot_euler=(0.0, ang, 0.0),
            mat_idx=0,
        )
        _add_box(
            bm,
            (mx, y_parapet + 0.08, mz),
            (1.02, 0.16, seg_len + 0.40),
            rot_euler=(0.0, ang, 0.0),
            mat_idx=1,
        )

    # Central Recessed Arched Stone Entrance Doorway facing Estrada do Farol (Photo 3!)
    # Arched stone surround + dark recessed interior tunnel
    arch_z = 54.25
    # Dark interior doorway opening
    _add_box(bm, (0.0, 1.45, arch_z + 0.35), (2.25, 2.70, 0.70), mat_idx=2)
    # Semicircular stone voussoir arch ring (10 radial stone wedges)
    arch_cy = 2.45
    arch_r = 1.25
    for k in range(11):
        ang = math.pi * (k / 10.0)
        vx = math.cos(ang) * arch_r
        vy = arch_cy + math.sin(ang) * arch_r
        _add_box(
            bm,
            (vx, vy, arch_z - 0.05),
            (0.42, 0.32, 0.42),
            rot_euler=(0.0, 0.0, ang - math.pi * 0.5),
            mat_idx=1,
        )
    # Flanking stone jamb pilasters
    for jx in (-1.28, 1.28):
        _add_box(bm, (jx, 1.35, arch_z - 0.04), (0.36, 2.35, 0.38), mat_idx=1)

    # Two narrow carved stone niches & royal coat-of-arms plaque above the archway (Photo 3!)
    _add_box(bm, (0.0, 4.75, arch_z - 0.06), (1.75, 1.25, 0.24), mat_idx=1)
    for nx in (-0.42, 0.42):
        _add_box(bm, (nx, 4.75, arch_z - 0.16), (0.34, 0.86, 0.14), mat_idx=2)

    # Low front stone retaining flank wall on the West side of the entrance (Photo 3 & 4)
    _add_box(bm, (-14.8, 1.6, 54.5), (3.4, 3.2, 4.6), mat_idx=0)
    _add_box(bm, (-14.8, 3.28, 54.5), (3.55, 0.16, 4.75), mat_idx=1)

    # White-plastered upper lighthouse service block rising behind parapet on seaward terrace (Photo 4!)
    _add_box(bm, (-2.5, y_deck + 1.55, 67.5), (12.0, 3.1, 7.8), rot_euler=(0.0, -0.08, 0.0), mat_idx=4)
    _add_box(bm, (-2.5, y_deck + 3.18, 67.5), (12.4, 0.22, 8.2), rot_euler=(0.0, -0.08, 0.0), mat_idx=1)

    # ICONIC FAROL DA NAZARÉ — Bright Crimson-Red Cylindrical Lighthouse peeking over parapet!
    # Positioned at (-3.5, 64.0) so it peeks centrally-left right over the Fort parapet from Estrada do Farol (Photo 3!)
    fx, fz = -3.8, 64.5
    fy0 = y_deck + 1.4
    # White octagonal/cylindrical base pedestal
    _add_cylinder(bm, (fx, fy0 + 0.55, fz), 1.85, 1.75, 1.10, segments=20, mat_idx=4)
    # Bright crimson-red cylindrical tower body
    _add_cylinder(bm, (fx, fy0 + 2.35, fz), 1.45, 1.38, 2.60, segments=24, mat_idx=3)
    # Red gallery balcony ring
    _add_cylinder(bm, (fx, fy0 + 3.75, fz), 1.85, 1.85, 0.24, segments=24, mat_idx=3)
    # Gallery railing posts & ring
    for k in range(12):
        a = (k / 12.0) * math.tau
        px = fx + 1.74 * math.cos(a)
        pz = fz + 1.74 * math.sin(a)
        _add_box(bm, (px, fy0 + 4.22, pz), (0.06, 0.78, 0.06), mat_idx=6)
    _add_cylinder(bm, (fx, fy0 + 4.58, fz), 1.78, 1.78, 0.07, segments=24, mat_idx=6)
    # Bright lantern glass cylinder
    _add_cylinder(bm, (fx, fy0 + 4.60, fz), 1.08, 1.08, 1.45, segments=20, mat_idx=5)
    # Red vertical astragal mullions
    for k in range(8):
        a = (k / 8.0) * math.tau
        px = fx + 1.12 * math.cos(a)
        pz = fz + 1.12 * math.sin(a)
        _add_box(bm, (px, fy0 + 4.60, pz), (0.09, 1.48, 0.09), mat_idx=3)
    # Red conical cupola dome + weathervane finial
    _add_cylinder(bm, (fx, fy0 + 5.75, fz), 1.26, 0.16, 0.92, segments=20, mat_idx=3)
    _add_cylinder(bm, (fx, fy0 + 6.55, fz), 0.07, 0.04, 1.05, segments=10, mat_idx=6)
    _add_box(bm, (fx, fy0 + 6.82, fz), (0.65, 0.07, 0.07), mat_idx=6)

    # Subtle Fort Roof Viewing Railings & Coastal Spectator Silhouettes (Photos 1, 2, 5!)
    # Gives authentic human scale on top of the bastion parapet
    spectator_positions = [
        (-11.2, 53.0), (-10.4, 53.1), (-8.5, 53.0), (-7.7, 53.1), (-5.2, 53.0),
        (4.6, 52.8), (5.5, 52.9), (7.8, 52.7), (8.6, 52.8), (10.9, 52.6), (11.7, 52.7),
        (-13.8, 58.0), (-14.2, 60.5), (-13.6, 65.5),
        (14.0, 57.5), (14.5, 61.0), (13.4, 66.0),
    ]
    for idx_s, (sx, sz) in enumerate(spectator_positions):
        h_s = 1.62 + (idx_s % 3) * 0.08
        # Torso + legs silhouette
        _add_cylinder(bm, (sx, y_deck + h_s * 0.44, sz), 0.19, 0.16, h_s * 0.72, segments=7, mat_idx=7)
        # Head
        _add_cylinder(bm, (sx, y_deck + h_s * 0.88, sz), 0.11, 0.10, 0.22, segments=7, mat_idx=7)

    # Thin iron viewing railing along the front parapet top
    for seg_x0, seg_x1, seg_z in [(-13.2, -3.0, 52.1), (3.0, 13.0, 51.9)]:
        _add_box(bm, (0.5 * (seg_x0 + seg_x1), y_parapet + 0.58, seg_z), (seg_x1 - seg_x0, 0.04, 0.04), mat_idx=6)
        n_posts = 6
        for k in range(n_posts):
            px = seg_x0 + (seg_x1 - seg_x0) * (k / float(n_posts - 1))
            _add_box(bm, (px, y_parapet + 0.30, seg_z), (0.04, 0.56, 0.04), mat_idx=6)

    # Box-project UVs + Two-Tone Vertex Colors (darker left wing, paler sunlit right wing like Photo 3!)
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")
    for f in bm.faces:
        nrm = f.normal
        cx = sum(v.co.x for v in f.verts) / len(f.verts)
        for loop in f.loops:
            co = loop.vert.co
            if abs(nrm.z) > 0.7:
                loop[uv_layer].uv = (co.x * 0.14, co.y * 0.14)
            elif abs(nrm.x) > abs(nrm.y):
                loop[uv_layer].uv = (co.y * 0.14, co.z * 0.14)
            else:
                loop[uv_layer].uv = (co.x * 0.14, co.z * 0.14)

            if f.material_index == 0:
                # Iconic Photo 3 asymmetry: West/left bastion wing is darker weathered brown-grey stone,
                # East/right bastion wing is paler sunlit beige-cream fieldstone!
                if cx < -1.5:
                    loop[col_layer] = (0.76, 0.70, 0.64, 1.0)
                elif cx > 1.5:
                    loop[col_layer] = (1.00, 0.96, 0.89, 1.0)
                else:
                    loop[col_layer] = (0.86, 0.81, 0.74, 1.0)
            else:
                loop[col_layer] = (1.0, 1.0, 1.0, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Forte_Sao_Miguel")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Forte_Sao_Miguel", mesh, mats)


# ---------------------------------------------------------------------------
# 4. Dramatic Stratified Promontory Cliffs, Coastal Scrubland & Praia do Norte
# ---------------------------------------------------------------------------
def build_cliffs_and_praia_do_norte(cliff_mat, sand_mat):
    """
    Build the dramatic horizontally stratified Nazaré headland cliffs plunging down to
    Praia do Norte golden sandy beach & Atlantic sea-stack rocks, with authentic
    dark-olive/sage coastal scrubland & reddish-tan footpaths on the upper slopes!
    """
    nx, nz = 104, 118
    xs = np.linspace(-145.0, 145.0, nx)
    zs = np.linspace(-135.0, 125.0, nz)
    XX, ZZ = np.meshgrid(xs, zs)

    dx_out = np.maximum(np.maximum(LIDAR_MIN_X - XX, XX - LIDAR_MAX_X), 0.0)
    dz_out = np.maximum(np.maximum(LIDAR_MIN_Z - ZZ, ZZ - LIDAR_MAX_Z), 0.0)
    d_out = np.hypot(dx_out, dz_out)

    cx = np.clip(XX, LIDAR_MIN_X, LIDAR_MAX_X)
    cz = np.clip(ZZ, LIDAR_MIN_Z, LIDAR_MAX_Z)
    edge_y = evaluate_surface_height(cx, cz)

    west_drop = smoothstep5((-18.0 - XX) / 24.0)
    fort_support = 1.0 - smoothstep5((np.hypot(XX * 0.9, ZZ - 66.0) - 16.0) / 14.0)
    south_drop = smoothstep5((ZZ - 48.0) / 22.0) * (1.0 - 0.85 * fort_support)
    cliff_drop = np.maximum(west_drop, south_drop)

    east_hill = smoothstep5((XX - 18.0) / 55.0) * (1.0 - smoothstep5((ZZ - 32.0) / 36.0))
    north_hill = smoothstep5((-50.0 - ZZ) / 48.0) * (1.0 - west_drop)

    # Organic stratified cliff ledges + jagged promontory outcrops
    strata_n = _fbm_2d(XX * 0.028 + 10.0, ZZ * 0.028 + 10.0, octaves=4, seed=71)
    ridge_detail = (strata_n - 0.45) * 6.8 * smoothstep5(d_out / 11.0)

    beach_mask = smoothstep5((-42.0 - XX) / 14.0) * (1.0 - smoothstep5((ZZ - 55.0) / 35.0))
    beach_y = OCEAN_Y + 2.6 * (1.0 - smoothstep5((-48.0 - XX) / 55.0)) - 1.2 * smoothstep5((-95.0 - XX) / 25.0)

    cliff_y = (
        edge_y * (1.0 - cliff_drop)
        + (OCEAN_Y - 2.2) * cliff_drop
        + 21.0 * east_hill
        + 13.0 * north_hill
        + ridge_detail
    )
    final_y = cliff_y * (1.0 - beach_mask) + np.maximum(cliff_y, beach_y) * beach_mask

    inside_mask = (XX > LIDAR_MIN_X + 0.3) & (XX < LIDAR_MAX_X - 0.3) & (ZZ > LIDAR_MIN_Z + 0.3) & (ZZ < LIDAR_MAX_Z - 0.3)
    final_y = np.where(inside_mask, final_y - 0.45, final_y)

    # Compute local terrain slope for authentic cliff-face vs scrub-top coloring
    gy_z, gx_x = np.gradient(final_y, (zs[1] - zs[0]), (xs[1] - xs[0]))
    local_slope = np.hypot(gx_x, gy_z)
    scrub_noise = _fbm_2d(XX * 0.08 + 5.0, ZZ * 0.08 + 5.0, octaves=3, seed=83)
    # Winding reddish-tan dirt footpaths on the upper headland slopes (Photos 1, 2, 4)
    path_dist = np.abs(np.sin(ZZ * 0.055 + scrub_noise * 2.4) * 10.0 + (XX - 28.0))
    path_mask = np.clip(1.0 - path_dist / 2.2, 0.0, 1.0)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")
    verts = []
    for iz in range(nz):
        row = []
        for ix in range(nx):
            row.append(bm.verts.new(_to_blender(XX[iz, ix], final_y[iz, ix], ZZ[iz, ix])))
        verts.append(row)

    for iz in range(nz - 1):
        for ix in range(nx - 1):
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

            sl = float(local_slope[iz, ix])
            sn = float(scrub_noise[iz, ix])
            pm = float(path_mask[iz, ix])
            # Gentle upper headland surfaces (above y=-2m, slope < 0.65) get dark-olive/sage coastal scrub tint!
            is_upper = 1.0 if avg_y > -2.5 else 0.0
            scrub_t = is_upper * max(0.0, min(1.0, (0.68 - sl) / 0.35)) * (0.45 + 0.55 * sn) * (1.0 - 0.85 * pm)

            for loop in f.loops:
                co = loop.vert.co
                # Horizontal elevation-aligned UVs -> realistic horizontal sedimentary cliff strata!
                loop[uv_layer].uv = ((co.x + co.y) * 0.045, co.z * 0.12)
                if is_sand:
                    loop[col_layer] = (0.94, 0.90, 0.82, 1.0)
                else:
                    # Blend pale stratified limestone cliff -> dark-olive coastal scrub -> tan dirt path
                    r_c = 0.94 * (1.0 - scrub_t) + 0.34 * scrub_t
                    g_c = 0.92 * (1.0 - scrub_t) + 0.44 * scrub_t
                    b_c = 0.89 * (1.0 - scrub_t) + 0.26 * scrub_t
                    if pm > 0.2 and is_upper > 0.5:
                        r_c = r_c * (1.0 - 0.5 * pm) + 0.88 * (0.5 * pm)
                        g_c = g_c * (1.0 - 0.5 * pm) + 0.72 * (0.5 * pm)
                        b_c = b_c * (1.0 - 0.5 * pm) + 0.56 * (0.5 * pm)
                    loop[col_layer] = (r_c, g_c, b_c, 1.0)

    # Iconic Nazaré coastal sea-stack rocks jutting out of the Atlantic
    sea_stacks = [
        (-54.0, 74.0, 9.5, 11.5),
        (-38.0, 92.0, 6.2, 7.8),
        (-74.0, 42.0, 7.5, 8.2),
        (26.0, 88.0, 8.0, 9.5),
    ]
    for sx, sz, sr, sh in sea_stacks:
        sverts = _add_cylinder(bm, (sx, OCEAN_Y + sh * 0.35, sz), sr, sr * 0.25, sh, segments=10, mat_idx=0)
        vset = set(sverts)
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = ((co.x + co.y) * 0.06, co.z * 0.14)
                    loop[col_layer] = (0.78, 0.75, 0.70, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Cliffs_And_Beach")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Cliffs_And_Beach", mesh, [cliff_mat, sand_mat])


# ---------------------------------------------------------------------------
# 5. Atlantic Ocean Water Plane (`Nazare_Ocean_Water` -> GLSL Ocean Shader)
# ---------------------------------------------------------------------------
def build_ocean_mesh(ocean_placeholder_mat):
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
# 6. Authentic Nazaré Coastal Scrub Carpets, Utility Poles + Overhead Wires,
#    Rustic Timber Cliff Bollards & Concrete Roadside Barriers (ZERO CARTOON TREES!)
# ---------------------------------------------------------------------------
def build_coastal_greenery_and_props(mats):
    """
    100% authentic Nazaré headland details matching the 5 real location photos:
      - Low, organic bumpy dark-olive / sage coastal scrub / ice-plant carpets
        hugging the cliff edges & rock crests (ZERO palm/umbrella trees!)
      - Weathered Portuguese wooden/concrete utility poles + thin sagging black overhead power cables!
      - Low grey concrete roadside curb + short rustic timber cliff-edge bollards
      - Weathered grey concrete Jersey barriers near the Fortress Plaza edge
    mats: [scrub_mat, weathered_timber_mat, concrete_curb_mat, pole_wood_mat, cable_black_mat, galv_metal_mat]
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    # ------------------------------------------------------------------
    # A. Low, Organic Bumpy Dark-Olive / Sage Coastal Scrub Carpets
    #    (Smoothly vertex-displaced high-res cushions hugging rock lips & slopes)
    # ------------------------------------------------------------------
    scrub_clusters = [
        # Along East (+X) rock crest & upper headland slope
        (13.2, -42.0, 3.8, 0.72, 4.6),
        (15.5, -33.0, 4.5, 0.85, 5.2),
        (13.6, -18.0, 3.4, 0.68, 4.4),
        (16.8, -11.0, 4.8, 0.90, 5.5),
        (14.0, 9.5, 3.6, 0.72, 4.2),
        (17.5, 19.0, 4.6, 0.84, 5.4),
        (19.5, 29.0, 4.2, 0.78, 4.8),
        # Along West (-X) rock crest & cliff rim
        (-13.4, -40.0, 3.6, 0.68, 4.5),
        (-15.2, -32.0, 4.0, 0.76, 4.8),
        (-13.8, -12.0, 3.5, 0.66, 4.4),
        (-14.2, 4.5, 3.8, 0.70, 4.6),
        (-16.8, 25.5, 3.4, 0.64, 4.0),
        # Upper headland hillside patches visible in background
        (23.0, -44.0, 6.2, 1.05, 7.0),
        (25.5, -24.0, 6.8, 1.15, 7.5),
        (24.0, 2.0, 6.0, 1.00, 6.8),
        (22.5, 38.0, 4.5, 0.82, 5.0),
        (-21.0, -45.0, 5.2, 0.90, 6.0),
    ]
    for c_idx, (sx, sz, rx, ry_h, rz) in enumerate(scrub_clusters):
        sy = float(evaluate_surface_height(np.clip(sx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(sz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        res = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
        vset = set(res["verts"])
        for v in res["verts"]:
            nx0, ny0, nz0 = v.co.x, v.co.y, v.co.z
            # Organic multi-lobe coastal scrub bumpiness (zero geometric sphere look!)
            bump = (
                0.78
                + 0.16 * math.sin(nx0 * 3.4 + c_idx * 1.7) * math.cos(ny0 * 3.1 - c_idx)
                + 0.10 * math.sin((nx0 + ny0) * 5.2 + nz0 * 4.0 + c_idx)
            )
            # Flatten bottom so it hugs terrain seamlessly
            h_scale = ry_h * (0.25 if nz0 < 0.0 else 1.0)
            wx = sx + nx0 * rx * bump
            wz = sz - ny0 * rz * bump
            local_g = float(evaluate_surface_height(np.clip(wx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(wz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
            wy = local_g - 0.12 + max(0.0, nz0 + 0.15) * h_scale * bump
            v.co = Vector(_to_blender(wx, wy, wz))

        shade = 0.82 + 0.18 * ((c_idx % 3) * 0.5)
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                f.material_index = 0
                f.smooth = True
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = (co.x * 0.95, co.y * 0.95)
                    loop[col_layer] = (shade * 0.88, shade * 0.96, shade * 0.80, 1.0)

    # ------------------------------------------------------------------
    # B. Weathered Portuguese Wooden/Concrete Utility Poles + Sagging Black Overhead Power Cables!
    #    Iconic real-Nazaré visual signature from Photos 1, 2, 3, 4, 5!
    # ------------------------------------------------------------------
    west_poles = [
        (-11.8, -42.0),
        (-11.8, -16.0),
        (-12.2, 7.5),
        (-14.6, 29.0),
        (-11.2, 47.5),
    ]
    east_poles = [
        (12.0, -38.0),
        (12.2, -10.0),
        (12.6, 16.0),
        (14.8, 36.5),
    ]

    def _place_pole(px, pz, side):
        py = float(evaluate_surface_height(np.clip(px, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(pz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        pole_h = 7.2
        # Slender weathered Portuguese concrete/timber utility pole
        _add_cylinder(bm, (px, py + pole_h * 0.48, pz), 0.12, 0.075, pole_h, segments=8, mat_idx=3)
        # Galvanized streetlight arm leaning slightly toward road (Photos 3 & 4)
        arm_y = py + pole_h - 0.35
        _add_box(bm, (px - side * 0.48, arm_y + 0.10, pz), (1.05, 0.055, 0.055), rot_euler=(0.0, 0.0, side * 0.14), mat_idx=5)
        _add_box(bm, (px - side * 0.96, arm_y + 0.16, pz), (0.34, 0.10, 0.18), mat_idx=5)
        # Small crossarm for overhead power wires
        _add_box(bm, (px, py + pole_h - 0.65, pz), (0.85, 0.07, 0.07), mat_idx=5)
        return (px, py + pole_h - 0.62, pz)

    west_tops = [_place_pole(px, pz, -1) for px, pz in west_poles]
    east_tops = [_place_pole(px, pz, 1) for px, pz in east_poles]

    def _string_catenary_wires(p_start, p_end, sag=0.58, n_segs=10):
        """String 2 realistic thin sagging black power cables between two pole tops."""
        for wire_off_x, wire_off_y in [(-0.28, 0.0), (0.28, -0.08)]:
            pts = []
            for k in range(n_segs + 1):
                t = k / float(n_segs)
                wx = p_start[0] + (p_end[0] - p_start[0]) * t + wire_off_x
                wz = p_start[2] + (p_end[2] - p_start[2]) * t
                wy = p_start[1] + (p_end[1] - p_start[1]) * t + wire_off_y - sag * 4.0 * t * (1.0 - t)
                pts.append((wx, wy, wz))
            for k in range(n_segs):
                _add_cable_segment(bm, pts[k], pts[k + 1], radius=0.022, mat_idx=4)

    for i in range(len(west_tops) - 1):
        _string_catenary_wires(west_tops[i], west_tops[i + 1], sag=0.62, n_segs=10)
    for i in range(len(east_tops) - 1):
        _string_catenary_wires(east_tops[i], east_tops[i + 1], sag=0.62, n_segs=10)
    # Iconic diagonal power lines crossing from West pole to Fort entrance corner (Photo 3!)
    _string_catenary_wires(west_tops[-1], (-8.8, 5.8, 52.2), sag=0.45, n_segs=8)
    _string_catenary_wires(east_tops[-1], (9.2, 5.8, 52.0), sag=0.55, n_segs=8)

    # ------------------------------------------------------------------
    # C. Low Grey Concrete Curb + Short Rustic Weathered Timber Cliff-Edge Bollards
    #    Directly matching Photo 3 along the left cliffside & Fortress Plaza rim!
    # ------------------------------------------------------------------
    # West roadside cliff bollards along Estrada do Farol (z = -44 .. +24)
    for bz in range(-44, 24, 3):
        # Skip pullout cutouts so vans have clean bay openings
        if (-29 <= bz <= -19) or (11 <= bz <= 20):
            continue
        bx = -10.8
        by = float(evaluate_surface_height(bx, float(bz)))
        _add_box(bm, (bx, by + 0.44, float(bz)), (0.14, 0.92, 0.14), mat_idx=1)

    # Plaza rim short rustic timber bollards + low concrete curb around the 180° cliffside rim
    for k in range(25):
        a = math.radians(-108.0 + k * 9.0)
        rx = 15.2 * 1.12 * math.sin(a)
        rz = PLAZA_CENTER_Z + 13.8 * math.cos(a)
        if rz > 49.0:
            continue
        ry = float(evaluate_surface_height(np.clip(rx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(rz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        # Short rustic timber bollard (Photo 3)
        _add_box(bm, (rx, ry + 0.42, rz), (0.13, 0.88, 0.13), mat_idx=1)
        # Low grey concrete curb segment linking bollards
        if k > 0:
            a_prev = math.radians(-108.0 + (k - 1) * 9.0)
            px = 15.2 * 1.12 * math.sin(a_prev)
            pz = PLAZA_CENTER_Z + 13.8 * math.cos(a_prev)
            if pz <= 49.0:
                py_prev = float(evaluate_surface_height(np.clip(px, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(pz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
                seg_l = math.hypot(rx - px, rz - pz)
                ang_seg = math.atan2(rx - px, rz - pz)
                _add_box(
                    bm,
                    (0.5 * (rx + px), 0.5 * (ry + py_prev) + 0.14, 0.5 * (rz + pz)),
                    (0.24, 0.28, seg_l + 0.08),
                    rot_euler=(0.0, ang_seg, 0.0),
                    mat_idx=2,
                )

    # ------------------------------------------------------------------
    # D. Weathered Grey Concrete Jersey Barriers near the Fortress Plaza Edge (Photo 4!)
    # ------------------------------------------------------------------
    jersey_spots = [
        (-13.2, 46.5, 0.35),
        (-11.0, 48.2, 0.18),
        (12.8, 46.8, -0.30),
        (14.5, 43.2, -0.58),
    ]
    for jx, jz, jyaw in jersey_spots:
        jy = float(evaluate_surface_height(np.clip(jx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(jz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        _add_box(bm, (jx, jy + 0.34, jz), (2.05, 0.68, 0.46), rot_euler=(0.0, jyaw, 0.0), mat_idx=2)
        _add_box(bm, (jx, jy + 0.72, jz), (2.00, 0.18, 0.28), rot_euler=(0.0, jyaw, 0.0), mat_idx=2)

    # Fill default white vertex color for non-scrub props
    for f in bm.faces:
        if f.material_index != 0:
            for loop in f.loops:
                loop[col_layer] = (1.0, 1.0, 1.0, 1.0)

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
    XX, ZZ = np.meshgrid(xs, zs)
    YY = evaluate_surface_height(XX, ZZ)

    dz_h, dx_h = np.gradient(YY, LIDAR_STEP, LIDAR_STEP)
    slope = np.hypot(dx_h, dz_h)
    half_w = evaluate_corridor_half_width(ZZ)
    playable_mask = (np.abs(XX) <= half_w - 0.5) & (ZZ >= PLAYABLE_MIN_Z) & (ZZ <= PLAYABLE_MAX_Z)
    max_playable_slope = float(np.max(slope[playable_mask]))
    spawn_y = float(evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1]))
    spawn_slope_z = float(
        (evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1] + 0.25) - evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1] - 0.25))
        / 0.5
    )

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

    json_len, json_type = struct.unpack_from("<II", data, 12)
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))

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

    print("1/4 Generating photorealistic Nazaré coastal PBR textures (1024x1024)...")
    tex = generate_textures()

    asphalt_mat = make_pbr_mat(
        "Nazare_Asphalt_Mat",
        albedo_img=tex["asphalt"][0],
        normal_img=tex["asphalt"][1],
        normal_strength=0.80,
        roughness=0.88,
        use_vertex_color=True,
    )
    rock_mat = make_pbr_mat(
        "Nazare_Limestone_Mat",
        albedo_img=tex["rock"][0],
        normal_img=tex["rock"][1],
        normal_strength=1.15,
        roughness=0.92,
        use_vertex_color=True,
    )
    plaza_mat = make_pbr_mat(
        "Nazare_PlazaAsphalt_Mat",
        albedo_img=tex["plaza"][0],
        normal_img=tex["plaza"][1],
        normal_strength=0.78,
        roughness=0.86,
        use_vertex_color=True,
    )
    wood_mat = make_pbr_mat(
        "Nazare_RampWood_Mat",
        albedo_img=tex["wood"][0],
        normal_img=tex["wood"][1],
        normal_strength=0.85,
        roughness=0.76,
    )
    dark_timber_mat = make_pbr_mat("Nazare_DarkTimber_Mat", base_color=(0.30, 0.24, 0.18, 1.0), roughness=0.90)
    steel_mat = make_pbr_mat("Nazare_Steel_Mat", base_color=(0.62, 0.65, 0.68, 1.0), roughness=0.38, metallic=0.82)

    # Realistic European surf campervan materials
    van_white = make_pbr_mat("Nazare_VanCream_Mat", base_color=(0.94, 0.92, 0.87, 1.0), roughness=0.26)
    van_glass = make_pbr_mat("Nazare_VanGlass_Mat", base_color=(0.05, 0.09, 0.14, 1.0), roughness=0.06, metallic=0.30)
    van_tire = make_pbr_mat("Nazare_Tire_Mat", base_color=(0.05, 0.05, 0.06, 1.0), roughness=0.88)
    chrome_mat = make_pbr_mat("Nazare_Chrome_Mat", base_color=(0.86, 0.88, 0.90, 1.0), roughness=0.16, metallic=0.92)
    board_yellow = make_pbr_mat("Nazare_SurfboardYellow_Mat", base_color=(0.93, 0.74, 0.16, 1.0), roughness=0.14)
    board_red = make_pbr_mat("Nazare_SurfboardRed_Mat", base_color=(0.80, 0.15, 0.13, 1.0), roughness=0.14)
    board_teal = make_pbr_mat("Nazare_SurfboardTeal_Mat", base_color=(0.12, 0.56, 0.62, 1.0), roughness=0.14)
    van_body_0 = make_pbr_mat("Nazare_VanOceanBlue_Mat", base_color=PULLOUT_SPECS[0]["van_color"], roughness=0.24, metallic=0.15)
    van_body_1 = make_pbr_mat("Nazare_VanTerracotta_Mat", base_color=PULLOUT_SPECS[1]["van_color"], roughness=0.26, metallic=0.10)
    van_body_2 = make_pbr_mat("Nazare_VanCharcoal_Mat", base_color=PULLOUT_SPECS[2]["van_color"], roughness=0.24, metallic=0.25)
    headlight_mat = make_pbr_mat(
        "Nazare_Headlight_Mat",
        base_color=(0.95, 0.96, 0.98, 1.0),
        roughness=0.08,
        emission_color=(1.0, 0.96, 0.86, 1.0),
        emission_strength=0.45,
    )
    amber_light_mat = make_pbr_mat("Nazare_AmberSignal_Mat", base_color=(0.92, 0.46, 0.04, 1.0), roughness=0.16)
    taillight_red_mat = make_pbr_mat("Nazare_TaillightRed_Mat", base_color=(0.74, 0.04, 0.04, 1.0), roughness=0.16)
    plate_white_mat = make_pbr_mat("Nazare_LicensePlate_Mat", base_color=(0.94, 0.95, 0.96, 1.0), roughness=0.45)
    bumper_grey_mat = make_pbr_mat("Nazare_BumperGrey_Mat", base_color=(0.14, 0.15, 0.16, 1.0), roughness=0.72)

    # Forte de São Miguel Arcanjo & Farol Lighthouse materials
    fort_stone_mat = make_pbr_mat(
        "Nazare_FortStone_Mat",
        albedo_img=tex["fort"][0],
        normal_img=tex["fort"][1],
        normal_strength=1.20,
        roughness=0.90,
        use_vertex_color=True,
    )
    fort_parapet_mat = make_pbr_mat("Nazare_FortParapet_Mat", base_color=(0.76, 0.72, 0.64, 1.0), roughness=0.88)
    dark_embrasure_mat = make_pbr_mat("Nazare_Embrasure_Mat", base_color=(0.04, 0.04, 0.05, 1.0), roughness=0.94)
    farol_red_mat = make_pbr_mat("Nazare_FarolRed_Mat", base_color=(0.78, 0.08, 0.07, 1.0), roughness=0.36)
    farol_white_mat = make_pbr_mat("Nazare_FarolWhite_Mat", base_color=(0.90, 0.89, 0.85, 1.0), roughness=0.72)
    lantern_glow_mat = make_pbr_mat(
        "Nazare_LanternGlow_Mat",
        base_color=(0.86, 0.92, 0.96, 1.0),
        roughness=0.12,
        emission_color=(1.0, 0.94, 0.78, 1.0),
        emission_strength=1.4,
    )
    iron_dark_mat = make_pbr_mat("Nazare_Iron_Mat", base_color=(0.14, 0.15, 0.16, 1.0), roughness=0.50, metallic=0.72)
    spectator_dark_mat = make_pbr_mat("Nazare_Spectator_Mat", base_color=(0.11, 0.13, 0.16, 1.0), roughness=0.88)

    # Cliff, Beach, Ocean & Authentic Coastal Scrub / Infrastructure materials
    cliff_mat = make_pbr_mat(
        "Nazare_Cliff_Mat",
        albedo_img=tex["rock"][0],
        normal_img=tex["rock"][1],
        normal_strength=1.30,
        roughness=0.93,
        use_vertex_color=True,
    )
    sand_mat = make_pbr_mat("Nazare_PraiaSand_Mat", base_color=(0.78, 0.69, 0.54, 1.0), roughness=0.94)
    ocean_placeholder = make_pbr_mat("Nazare_Ocean_Mat", base_color=(0.08, 0.30, 0.52, 1.0), roughness=0.14)
    scrub_mat = make_pbr_mat(
        "Nazare_Scrub_Mat",
        albedo_img=tex["scrub"][0],
        normal_img=tex["scrub"][1],
        normal_strength=1.45,
        roughness=0.94,
        use_vertex_color=True,
    )
    weathered_timber_mat = make_pbr_mat("Nazare_BollardTimber_Mat", base_color=(0.38, 0.31, 0.24, 1.0), roughness=0.92)
    concrete_curb_mat = make_pbr_mat("Nazare_ConcreteCurb_Mat", base_color=(0.56, 0.56, 0.54, 1.0), roughness=0.88)
    pole_wood_mat = make_pbr_mat("Nazare_UtilityPole_Mat", base_color=(0.34, 0.31, 0.27, 1.0), roughness=0.90)
    cable_black_mat = make_pbr_mat("Nazare_PowerCable_Mat", base_color=(0.06, 0.06, 0.07, 1.0), roughness=0.65)
    galv_metal_mat = make_pbr_mat("Nazare_GalvMetal_Mat", base_color=(0.56, 0.59, 0.61, 1.0), roughness=0.45, metallic=0.75)

    print("2/4 Building 3D meshes (Estrada do Farol, stratified limestone halfpipes, surf vans, Forte de São Miguel, coastal scrub & utility poles)...")
    build_playable_terrain_mesh(asphalt_mat, rock_mat, plaza_mat, wood_mat)
    build_surf_vans_and_ramp_carpentry([
        wood_mat, dark_timber_mat, steel_mat, van_white, van_glass, van_tire, chrome_mat,
        board_yellow, board_red, board_teal, van_body_0, van_body_1, van_body_2,
        headlight_mat, amber_light_mat, taillight_red_mat, plate_white_mat, bumper_grey_mat,
    ])
    build_forte_sao_miguel([
        fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
        farol_white_mat, lantern_glow_mat, iron_dark_mat, spectator_dark_mat,
    ])
    build_cliffs_and_praia_do_norte(cliff_mat, sand_mat)
    build_ocean_mesh(ocean_placeholder)
    build_coastal_greenery_and_props([
        scrub_mat, weathered_timber_mat, concrete_curb_mat, pole_wood_mat, cable_black_mat, galv_metal_mat,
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
