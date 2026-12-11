#!/usr/bin/env python3
"""
scripts/generate_dogtown_pool.py

Procedural Blender 5.2 generator for Dogtown Backyard (`dogtown_pool`),
a 1975 Golden Hour Santa Monica drained kidney swimming pool + skateable
everyday backyard objects (porch roll-in, DIY plywood kicker on cinderblocks,
redwood picnic table, brick planter bank, concrete manual pad & tilted wall-bank).

Outputs:
  1. public/models/dogtown_pool_game.glb   (Three.js Y-up game asset)
  2. public/models/dogtown_pool_lidar.json (exact matching ParkSurface heightfield)

Coordinate Convention:
  - Analytical height function is defined in Three.js world coordinates (tx, tz) -> ty (Y-up),
    with +X = East, -X = West, +Y = Up, -Z = North (1970s Ranch House), +Z = South (Fence/Planter).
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
from mathutils import Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "dogtown_pool_game.glb")
OUTPUT_LIDAR = os.path.join(ROOT_DIR, "public", "models", "dogtown_pool_lidar.json")

# ---------------------------------------------------------------------------
# Backyard Dimensions (Three.js World Coordinates, meters)
# ---------------------------------------------------------------------------
PLAYABLE_MIN_X = -20.0
PLAYABLE_MAX_X = 20.0
PLAYABLE_MIN_Z = -18.0
PLAYABLE_MAX_Z = 18.0

# LiDAR heightfield covers playable fenced backyard + 1.0m perimeter margin
LIDAR_MIN_X = -21.0
LIDAR_MAX_X = 21.0
LIDAR_MIN_Z = -19.0
LIDAR_MAX_Z = 19.0
LIDAR_STEP = 0.25
LIDAR_NX = int(round((LIDAR_MAX_X - LIDAR_MIN_X) / LIDAR_STEP)) + 1  # 169
LIDAR_NZ = int(round((LIDAR_MAX_Z - LIDAR_MIN_Z) / LIDAR_STEP)) + 1  # 153

# Kidney Pool Geometry (Centerpiece: ~22m E-W x ~13m N-S)
DEEP_CENTER = (-5.2, 0.5)
DEEP_RADIUS = 6.55
DEEP_DEPTH = 3.15
DEEP_WALL_W = 4.60  # 1.875 * 3.15 / 4.60 = 1.284 <= 1.45

SHALLOW_CENTER = (5.8, 1.6)
SHALLOW_RADIUS = 5.35
SHALLOW_DEPTH = 1.45
SHALLOW_WALL_W = 2.65  # 1.875 * 1.45 / 2.65 = 1.026

WAIST_A = (-4.5, 1.35)
WAIST_B = (5.1, 2.15)
WAIST_RADIUS = 3.70

PLAYER_SPAWN = (12.6, -7.2)


# ---------------------------------------------------------------------------
# C2 Smooth Analytical Math Primitives
# ---------------------------------------------------------------------------
def smoothstep5(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def smin_cubic(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * h * k * (1.0 / 6.0)


def sd_capsule(x, z, ax, az, bx, bz, r):
    pax = x - ax
    paz = z - az
    bax = bx - ax
    baz = bz - az
    denom = bax * bax + baz * baz
    h = np.clip((pax * bax + paz * baz) / denom, 0.0, 1.0)
    return np.hypot(pax - bax * h, paz - baz * h) - r


def rounded_box_sdf(x, z, hx, hz, r):
    qx = np.abs(x) - (hx - r)
    qz = np.abs(z) - (hz - r)
    outside = np.hypot(np.maximum(qx, 0.0), np.maximum(qz, 0.0))
    inside = np.minimum(np.maximum(qx, qz), 0.0)
    return outside + inside - r


def evaluate_pool_sdf(x, z):
    """
    Exact 2D SDF for the 1975 California Kidney Pool.
    d_pool < 0 inside the coping lip, d_pool == 0 at the coping rim.
    """
    d_deep = np.hypot(x - DEEP_CENTER[0], z - DEEP_CENTER[1]) - DEEP_RADIUS
    d_shallow = np.hypot(x - SHALLOW_CENTER[0], z - SHALLOW_CENTER[1]) - SHALLOW_RADIUS
    d_waist = sd_capsule(x, z, WAIST_A[0], WAIST_A[1], WAIST_B[0], WAIST_B[1], WAIST_RADIUS)

    d_pool = smin_cubic(d_deep, d_shallow, 2.2)
    d_pool = smin_cubic(d_pool, d_waist, 2.0)

    # Classic Dogtown waterfall transition along X from Shallow (+X) to Deep (-X)
    t_waterfall = smoothstep5((2.8 - x) / 4.8)
    pool_depth = SHALLOW_DEPTH + (DEEP_DEPTH - SHALLOW_DEPTH) * t_waterfall
    wall_width = SHALLOW_WALL_W + (DEEP_WALL_W - SHALLOW_WALL_W) * t_waterfall

    return d_pool, pool_depth, wall_width, t_waterfall


def evaluate_surface_details(x, z):
    """
    Shared C2-continuous analytical heightfield in Three.js world coordinates (tx, tz) -> ty.
    Integrates the drained kidney pool + all 5 skateable everyday backyard objects seamlessly.
    """
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)

    # 1. Drained 1975 California Kidney Pool (Centerpiece)
    d_pool, pool_depth, wall_width, t_waterfall = evaluate_pool_sdf(x, z)
    u_wall = np.clip(-d_pool / wall_width, 0.0, 1.0)
    pool_y = -pool_depth * smoothstep5(u_wall)

    # Guard mask so backyard deck objects never distort the pool coping lip
    pool_guard = smoothstep5((d_pool - 0.55) / 1.15)

    # 2. Skateable Object #1: Wooden Porch Roll-In Ramp (NE patio: x in [2.6, 10.2], z in [-18.2, -9.2])
    # Slopes smoothly from raised ranch house porch (+1.15m at z=-17.5) down to deck (0.0m at z=-9.4)
    porch_lat = 1.0 - smoothstep5((np.abs(x - 6.4) - 1.95) / 1.80)
    porch_ramp = smoothstep5((-9.4 - z) / 6.8)  # 0 at z=-9.4 -> 1 at z=-16.2
    porch_back = 1.0 - smoothstep5((-18.2 - z) / 1.8)  # stays +1.15m up to house wall
    porch_y = 1.15 * porch_lat * porch_ramp * porch_back * pool_guard
    porch_mask = porch_lat * smoothstep5((-9.2 - z) / 0.8) * pool_guard

    # 3. Skateable Object #2: DIY Plywood Launch Ramp / Kicker on Cinderblocks (NW deck)
    # Centered at (-12.4, -10.2), rotated +22 deg so it faces SE toward the pool/patio
    kx = x - (-12.4)
    kz = z - (-10.2)
    kang = math.radians(-22.0)
    ck, sk = math.cos(kang), math.sin(kang)
    ku = kx * ck + kz * sk   # along kicker (+ku = down the ramp toward SE, -ku = high back)
    kv = -kx * sk + kz * ck  # lateral width
    kicker_lat = 1.0 - smoothstep5((np.abs(kv) - 1.25) / 1.50)
    # Smooth curved quarter/kicker rise from ku=+2.2 (0m) to ku=-1.4 (+0.85m), rolling smoothly off behind
    kicker_rise = smoothstep5((2.2 - ku) / 3.3)
    kicker_fall = 1.0 - smoothstep5((-1.4 - ku) / 1.80)
    kicker_y = 0.85 * kicker_lat * kicker_rise * kicker_fall * pool_guard
    kicker_mask = kicker_lat * smoothstep5((2.3 - ku) / 0.4) * (1.0 - smoothstep5((-1.6 - ku) / 0.4)) * pool_guard

    # 4. Skateable Object #3: Skateable Redwood Picnic Table (North-Central patio: (-3.2, -12.6))
    # Wide flat tabletop (+0.72m) with smooth bench-to-tabletop roll-up shoulders
    ptx = x - (-3.2)
    ptz = z - (-12.6)
    pt_len = 1.0 - smoothstep5((np.abs(ptx) - 1.55) / 1.65)
    pt_top_z = 1.0 - smoothstep5((np.abs(ptz) - 0.50) / 1.35)
    pt_bench_z = 1.0 - smoothstep5((np.abs(ptz) - 1.15) / 1.20)
    picnic_y = (0.36 * pt_bench_z + 0.36 * pt_top_z) * pt_len * pool_guard
    picnic_mask = pt_len * pt_bench_z * pool_guard

    # 5. Skateable Object #4: Raised Brick Garden Planter Bank & Sloped Retaining Wall (South perimeter)
    # Runs along South fence (z in [10.8, 18.2], x in [-11.5, 13.5]), rising smoothly to +1.30m
    bank_x = 1.0 - smoothstep5((np.abs(x - 1.0) - 9.8) / 2.8)
    bank_rise = smoothstep5((z - 11.0) / 4.2)
    bank_y = 1.30 * bank_x * bank_rise * pool_guard
    bank_mask = bank_x * smoothstep5((z - 10.8) / 1.2) * pool_guard

    # 6. Skateable Object #5a: Concrete Patio Step / Low Manual Pad (East deck: x in [14.5, 18.2], z in [-4.4, 0.8])
    mpx = x - 16.3
    mpz = z - (-1.8)
    mp_x = 1.0 - smoothstep5((np.abs(mpx) - 1.15) / 0.85)
    mp_z = 1.0 - smoothstep5((np.abs(mpz) - 1.85) / 0.90)
    manpad_y = 0.34 * mp_x * mp_z * pool_guard
    manpad_mask = mp_x * mp_z * pool_guard

    # 7. Skateable Object #5b: Tilted Plywood Wall-Bank against East Fence (x in [14.8, 20.0], z in [2.6, 10.2])
    eb_z = 1.0 - smoothstep5((np.abs(z - 6.4) - 2.4) / 1.95)
    eb_rise = smoothstep5((x - 14.8) / 3.4)
    east_bank_y = 1.05 * eb_z * eb_rise * pool_guard
    east_bank_mask = eb_z * smoothstep5((x - 14.6) / 0.9) * pool_guard

    # Combine all elevated backyard objects smoothly via max-like blend so none stack awkwardly
    objects_y = np.maximum.reduce([porch_y, kicker_y, picnic_y, bank_y, manpad_y, east_bank_y])

    # Backyard concrete deck vs outer suburban yard apron (outside fence)
    d_yard = rounded_box_sdf(x, z, 20.4, 18.4, 0.8)
    yard_mask = 1.0 - smoothstep5(d_yard / 0.45)

    # Subtle gentle suburban lawn roll outside fences
    outer_y = -0.06 * smoothstep5(d_yard / 1.2) + 0.08 * np.sin(x * 0.09) * np.cos(z * 0.09) * smoothstep5((d_yard - 1.5) / 4.0)

    final_y = (pool_y + objects_y) * yard_mask + outer_y * (1.0 - yard_mask)

    return final_y, {
        "d_pool": d_pool,
        "u_wall": u_wall,
        "t_waterfall": t_waterfall,
        "d_yard": d_yard,
        "yard_mask": yard_mask,
        "porch_mask": porch_mask,
        "kicker_mask": kicker_mask,
        "picnic_mask": picnic_mask,
        "bank_mask": bank_mask,
        "manpad_mask": manpad_mask,
        "east_bank_mask": east_bank_mask,
        "porch_y": porch_y,
        "kicker_y": kicker_y,
        "picnic_y": picnic_y,
        "bank_y": bank_y,
        "manpad_y": manpad_y,
        "east_bank_y": east_bank_y,
    }


def evaluate_surface_height(x, z):
    y, _ = evaluate_surface_details(x, z)
    return y


# ---------------------------------------------------------------------------
# Procedural NumPy PBR Texture Toolkit (Seamless & Lean)
# ---------------------------------------------------------------------------
def _quintic_fade(t):
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def periodic_value_noise(h, w, nx, ny, seed=0):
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


def periodic_fbm(h, w, base_freq=8, octaves=4, lacunarity=2, gain=0.5, seed=10):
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


def height_to_normal(height_map, strength=2.2, periodic=True):
    h = height_map.astype(np.float32)
    if periodic:
        h_l = np.roll(h, 1, axis=1)
        h_r = np.roll(h, -1, axis=1)
        h_u = np.roll(h, 1, axis=0)
        h_d = np.roll(h, -1, axis=0)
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


def dilate_alpha_rgb(rgba, iterations=6):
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
# PBR Texture Generators (Lean 512-1024px for Fast Loading & < 10 MB GLB)
# ---------------------------------------------------------------------------
CONC_MEAN_SRGB = np.array([0.86, 0.84, 0.80], dtype=np.float64)


def generate_concrete_and_macro_textures():
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    n_macro = periodic_fbm(s, s, base_freq=4, octaves=4, seed=401)
    n_mid = periodic_fbm(s, s, base_freq=20, octaves=4, seed=402)
    n_fine = periodic_fbm(s, s, base_freq=96, octaves=3, seed=403)
    trowel = np.sin((u * 2.0 + 0.3 * n_macro) * math.tau) * np.cos((v * 2.0 - 0.3 * n_macro) * math.tau)

    h_base = 0.18 * n_macro + 0.14 * trowel + 0.28 * n_mid + 0.35 * n_fine

    base_rgb = np.empty((s, s, 3), dtype=np.float32)
    lum = 0.045 * n_macro + 0.025 * trowel + 0.030 * n_mid + 0.018 * n_fine
    base_rgb[:, :, 0] = CONC_MEAN_SRGB[0] + lum
    base_rgb[:, :, 1] = CONC_MEAN_SRGB[1] + lum * 0.98
    base_rgb[:, :, 2] = CONC_MEAN_SRGB[2] + lum * 0.94
    base_rgb = np.clip(base_rgb, 0.0, 1.0)

    conc_alb = numpy_to_blender_image("Dogtown_Concrete_Albedo", base_rgb, non_color=False)
    conc_norm = numpy_to_blender_image("Dogtown_Concrete_Normal", height_to_normal(h_base, strength=2.6), non_color=True)

    # Patio slab variant with subtle 2m x 2m broom-finished concrete control joints
    du = np.minimum(u, 1.0 - u)
    dv = np.minimum(v, 1.0 - v)
    d_joint = np.minimum(du, dv)
    groove = np.exp(-((d_joint) / 0.005) ** 2)
    slab_rgb = np.clip(base_rgb * (1.0 - 0.34 * groove[:, :, None]), 0.0, 1.0)
    slab_h = h_base - 1.5 * groove
    slab_alb = numpy_to_blender_image("Dogtown_PatioSlab_Albedo", slab_rgb, non_color=False)
    slab_norm = numpy_to_blender_image("Dogtown_PatioSlab_Normal", height_to_normal(slab_h, strength=2.8), non_color=True)

    conc_actual_lin = srgb_to_linear(base_rgb).mean(axis=(0, 1))

    # Macro Roughness & AO Map (1024x1024 over LIDAR bounds)
    ms = 1024
    myy, mxx = np.mgrid[0:ms, 0:ms].astype(np.float32)
    mu = (mxx + 0.5) / ms
    mv = (myy + 0.5) / ms
    wx = LIDAR_MIN_X + mu * (LIDAR_MAX_X - LIDAR_MIN_X)
    wz = LIDAR_MIN_Z + mv * (LIDAR_MAX_Z - LIDAR_MIN_Z)

    ty, info = evaluate_surface_details(wx, wz)
    d_pool = info["d_pool"]
    u_wall = info["u_wall"]
    mn_macro = periodic_fbm(ms, ms, base_freq=8, octaves=4, seed=411)
    mn_fine = periodic_fbm(ms, ms, base_freq=48, octaves=3, seed=412)

    # Pool interior is smoother troweled plaster (roughness ~0.55) vs rougher broom-finish patio (~0.84)
    in_pool = smoothstep5((-d_pool) / 0.35)
    wood_obj = np.clip(info["porch_mask"] + info["kicker_mask"] + info["picnic_mask"] + info["east_bank_mask"], 0.0, 1.0)
    rough = 0.84 + 0.05 * mn_fine + 0.03 * mn_macro
    rough = rough * (1.0 - in_pool) + (0.56 + 0.05 * mn_fine) * in_pool
    rough = rough * (1.0 - wood_obj) + (0.72 + 0.05 * mn_fine) * wood_obj
    rough_rgb = np.repeat(np.clip(rough, 0.42, 0.95)[:, :, None], 3, axis=-1).astype(np.float32)

    # Analytical AO + Urethane Wheel Carve Marks in the Kidney Pool!
    ao = np.ones((ms, ms), dtype=np.float32)
    pool_depth_ao = np.clip(-ty / DEEP_DEPTH, 0.0, 1.0) * (d_pool < 0.0)
    pool_curve_ao = np.exp(-((u_wall - 0.70) / 0.25) ** 2) * (d_pool < 0.0)
    ao *= 1.0 - 0.26 * pool_depth_ao - 0.11 * pool_curve_ao

    # Base crease AO around skateable objects
    obj_h = np.maximum.reduce([info["porch_y"], info["kicker_y"], info["picnic_y"], info["bank_y"], info["manpad_y"], info["east_bank_y"]])
    ao *= 1.0 - 0.13 * np.exp(-((obj_h - 0.10) / 0.14) ** 2) * np.clip(obj_h / 0.04, 0.0, 1.0)

    # Sweeping Z-Boys urethane wheel carve tracks along the deep & shallow bowl walls
    carve = np.zeros((ms, ms), dtype=np.float32)
    for (cx, cz, rad, ww, idx) in [
        (DEEP_CENTER[0], DEEP_CENTER[1], DEEP_RADIUS, DEEP_WALL_W, 0),
        (SHALLOW_CENTER[0], SHALLOW_CENTER[1], SHALLOW_RADIUS, SHALLOW_WALL_W, 1),
    ]:
        rr = np.hypot(wx - cx, wz - cz)
        tt = np.arctan2(wz - cz, wx - cx)
        for tr in range(4):
            r_tr = rad - 0.55 - (ww * 0.52) * (0.18 + 0.22 * tr) + 0.28 * np.sin(tt * 2.0 + idx + tr * 1.2)
            band = np.exp(-((rr - r_tr) / 0.085) ** 2) * ((d_pool < -0.22) & (u_wall < 0.90))
            carve = np.maximum(carve, band * (0.55 + 0.45 * np.sin(tt * 3.0 + tr)))

    ao *= 1.0 - 0.20 * carve * (0.65 + 0.35 * mn_fine)
    ao_rgb = np.repeat(np.clip(ao, 0.44, 1.0)[:, :, None], 3, axis=-1).astype(np.float32)

    rough_macro = numpy_to_blender_image("Dogtown_Roughness_Macro", rough_rgb, non_color=True)
    ao_macro = numpy_to_blender_image("Dogtown_AO_Macro", ao_rgb, non_color=True)
    return conc_alb, conc_norm, slab_alb, slab_norm, rough_macro, ao_macro, conc_actual_lin


def generate_cobalt_pool_tile_textures():
    """
    Iconic 1970s California cobalt-blue glazed ceramic mosaic pool tile band (512x512, 8x5 tiles).
    """
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    cols, rows = 8.0, 5.0
    tu, tv = u * cols, v * rows
    iu, iv = np.floor(tu), np.floor(tv)
    fu, fv = tu - iu, tv - iv
    d_edge = np.minimum(np.minimum(fu, 1.0 - fu), np.minimum(fv, 1.0 - fv))

    grout_w = 0.055
    grout_mask = 1.0 - smoothstep5((d_edge - grout_w * 0.5) / (grout_w * 0.55))

    dome = np.clip(np.sin(fu * math.pi) * np.sin(fv * math.pi), 0.0, 1.0) ** 0.35
    g_noise = periodic_fbm(s, s, base_freq=32, octaves=3, seed=421)
    glaze = periodic_fbm(s, s, base_freq=14, octaves=3, seed=422)
    h_tile = (0.85 + 0.15 * dome + 0.05 * glaze) * (1.0 - grout_mask) + (-0.35 + 0.12 * g_noise) * grout_mask

    h1 = np.sin(iu * 12.9898 + iv * 78.233) * 43758.5453
    h2 = np.sin(iu * 39.346 + iv * 11.135) * 24634.6345
    r1 = h1 - np.floor(h1) - 0.5
    r2 = h2 - np.floor(h2) - 0.5

    # Rich vintage 1975 cobalt & royal pool blue ceramic glaze
    edge_pool = 1.0 - 0.22 * np.exp(-((d_edge - grout_w) / 0.07) ** 2)
    tile_r = (0.045 + 0.030 * r1 + 0.015 * glaze) * edge_pool
    tile_g = (0.240 + 0.075 * r1 + 0.035 * r2 + 0.020 * glaze) * edge_pool
    tile_b = (0.660 + 0.105 * r2 - 0.030 * r1 + 0.025 * glaze) * edge_pool
    tile_col = np.stack([tile_r, tile_g, tile_b], axis=-1)

    grout_col = np.stack([0.84 + 0.04 * g_noise, 0.83 + 0.04 * g_noise, 0.80 + 0.04 * g_noise], axis=-1)
    albedo = np.clip(tile_col * (1.0 - grout_mask[:, :, None]) + grout_col * grout_mask[:, :, None], 0.0, 1.0).astype(np.float32)
    normal = height_to_normal(h_tile, strength=3.8, periodic=True)
    rough = (0.16 + 0.04 * r1) * (1.0 - grout_mask) + (0.90 + 0.04 * g_noise) * grout_mask
    rough_rgb = np.repeat(np.clip(rough, 0.12, 0.96)[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Dogtown_PoolTiles_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Dogtown_PoolTiles_Normal", normal, non_color=True),
        numpy_to_blender_image("Dogtown_PoolTiles_Roughness", rough_rgb, non_color=True),
    )


def generate_coping_textures():
    w, h = 512, 256
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx + 0.5) / w
    v = (yy + 0.5) / h
    n_macro = periodic_fbm(h, w, base_freq=8, octaves=4, seed=431)
    n_fine = periodic_fbm(h, w, base_freq=48, octaves=3, seed=432)

    # Precast bullnose concrete coping mortar joints every ~0.6m
    du = np.minimum((u * 4.0) % 1.0, 1.0 - ((u * 4.0) % 1.0))
    seam = np.exp(-((du) / 0.025) ** 2)
    # Truck grind scuff band along the top bullnose edge
    scuff = np.exp(-((v - 0.25) / 0.14) ** 2) * np.clip(0.55 + 0.45 * n_macro, 0.0, 1.0)

    albedo = np.empty((h, w, 3), dtype=np.float32)
    albedo[:, :, 0] = 0.89 + 0.03 * n_macro + 0.02 * n_fine - 0.22 * seam - 0.10 * scuff
    albedo[:, :, 1] = 0.85 + 0.03 * n_macro + 0.02 * n_fine - 0.21 * seam - 0.11 * scuff
    albedo[:, :, 2] = 0.78 + 0.02 * n_macro + 0.02 * n_fine - 0.20 * seam - 0.12 * scuff
    albedo = np.clip(albedo, 0.0, 1.0)

    h_map = 0.25 * n_macro + 0.30 * n_fine - 1.6 * seam
    return (
        numpy_to_blender_image("Dogtown_Coping_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Dogtown_Coping_Normal", height_to_normal(h_map, strength=2.6), non_color=True),
    )


def generate_wood_and_brick_textures():
    # 1. Weathered California Redwood / Plywood Planks (512x512)
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    plank_cols = 8.0
    pu = u * plank_cols
    ip = np.floor(pu)
    fp = pu - ip
    gap = np.exp(-((np.minimum(fp, 1.0 - fp)) / 0.035) ** 2)

    grain = periodic_fbm(s, s, base_freq=16, octaves=4, seed=441)
    streak = periodic_value_noise(s, s, 64, 8, seed=442) * 2.0 - 1.0
    p_rand = (np.sin(ip * 19.19) * 43758.5453) % 1.0 - 0.5

    redwood = np.empty((s, s, 3), dtype=np.float32)
    redwood[:, :, 0] = 0.54 + 0.08 * p_rand + 0.05 * grain + 0.04 * streak - 0.30 * gap
    redwood[:, :, 1] = 0.31 + 0.05 * p_rand + 0.035 * grain + 0.03 * streak - 0.20 * gap
    redwood[:, :, 2] = 0.20 + 0.04 * p_rand + 0.025 * grain + 0.02 * streak - 0.14 * gap
    redwood = np.clip(redwood, 0.0, 1.0)
    wood_h = 0.25 * grain + 0.25 * streak - 1.8 * gap

    wood_alb = numpy_to_blender_image("Dogtown_Redwood_Albedo", redwood, non_color=False)
    wood_norm = numpy_to_blender_image("Dogtown_Redwood_Normal", height_to_normal(wood_h, strength=2.8), non_color=True)

    # 2. Warm 1970s Terracotta Brick Planter Wall (512x512)
    rows, cols = 12.0, 6.0
    bv = v * rows
    row_idx = np.floor(bv)
    bu = u * cols + 0.5 * (row_idx % 2.0)
    col_idx = np.floor(bu)
    fu = bu - col_idx
    fv = bv - row_idx
    m_u = np.minimum(fu, 1.0 - fu)
    m_v = np.minimum(fv, 1.0 - fv)
    mortar = 1.0 - smoothstep5((np.minimum(m_u * 2.0, m_v) - 0.045) / 0.045)

    b_noise = periodic_fbm(s, s, base_freq=24, octaves=4, seed=451)
    bh = (np.sin(col_idx * 17.1 + row_idx * 91.7) * 43758.5453) % 1.0 - 0.5
    brick_col = np.stack([
        0.58 + 0.10 * bh + 0.05 * b_noise,
        0.24 + 0.05 * bh + 0.03 * b_noise,
        0.16 + 0.04 * bh + 0.02 * b_noise,
    ], axis=-1)
    mortar_col = np.stack([0.74 + 0.04 * b_noise, 0.70 + 0.04 * b_noise, 0.64 + 0.04 * b_noise], axis=-1)
    brick_alb_arr = np.clip(brick_col * (1.0 - mortar[:, :, None]) + mortar_col * mortar[:, :, None], 0.0, 1.0).astype(np.float32)
    brick_h = (0.7 + 0.2 * b_noise) * (1.0 - mortar) - 0.5 * mortar

    brick_alb = numpy_to_blender_image("Dogtown_Brick_Albedo", brick_alb_arr, non_color=False)
    brick_norm = numpy_to_blender_image("Dogtown_Brick_Normal", height_to_normal(brick_h, strength=3.2), non_color=True)

    return wood_alb, wood_norm, brick_alb, brick_norm


def generate_palm_textures():
    # Crisp 512x512 alpha-masked Washingtonia palm fan frond + 256x256 bark
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s
    # Stem base at (u=0.5, v=0.06)
    dx = (u - 0.5) * 2.0
    dy = (v - 0.08) * 1.12
    r = np.hypot(dx, dy)
    ang = np.arctan2(dx, np.maximum(dy, 1e-4))  # 0 = straight up, +-pi/2 = sides

    n_fingers = 17.0
    finger_phase = np.abs(np.sin(ang * n_fingers * 0.5))
    r_env = 0.88 * np.cos(np.clip(ang * 0.85, -1.42, 1.42)) ** 0.55
    in_fan = (dy > 0.0) & (r < r_env) & (np.abs(ang) < 1.38)
    # Solid palm center + split serrated fingers near tips
    split_start = 0.42 * r_env
    finger_cut = np.where(r > split_start, finger_phase > (0.20 + 0.45 * np.clip((r - split_start) / np.maximum(0.05, r_env - split_start), 0.0, 1.0)), True)
    petiole = (np.abs(dx) < 0.055 * (1.0 - v * 0.5)) & (v < 0.30)
    alpha = ((in_fan & finger_cut) | petiole).astype(np.float32)

    vein = periodic_fbm(s, s, base_freq=24, octaves=3, seed=461)
    tip_sun = smoothstep5((r - 0.55) / 0.35)
    frond_rgba = np.zeros((s, s, 4), dtype=np.float32)
    frond_rgba[:, :, 0] = np.clip(0.18 + 0.16 * tip_sun + 0.04 * vein, 0.0, 1.0)
    frond_rgba[:, :, 1] = np.clip(0.38 + 0.08 * tip_sun + 0.05 * vein, 0.0, 1.0)
    frond_rgba[:, :, 2] = np.clip(0.14 + 0.03 * vein, 0.0, 1.0)
    frond_rgba[:, :, 3] = alpha
    frond_rgba = dilate_alpha_rgb(frond_rgba, iterations=8)
    frond_img = numpy_to_blender_image("Dogtown_PalmFrond_Albedo", frond_rgba, non_color=False)

    bs = 256
    byy, bxx = np.mgrid[0:bs, 0:bs].astype(np.float32)
    bv = (byy + 0.5) / bs
    bn = periodic_fbm(bs, bs, base_freq=12, octaves=4, seed=462)
    ring = np.sin(bv * 18.0 * math.tau + bn * 2.5) * 0.5 + 0.5
    bark_rgb = np.stack([
        np.clip(0.32 + 0.08 * ring + 0.05 * bn, 0.0, 1.0),
        np.clip(0.25 + 0.06 * ring + 0.04 * bn, 0.0, 1.0),
        np.clip(0.19 + 0.05 * ring + 0.03 * bn, 0.0, 1.0),
    ], axis=-1).astype(np.float32)
    bark_img = numpy_to_blender_image("Dogtown_PalmBark_Albedo", bark_rgb, non_color=False)
    bark_norm = numpy_to_blender_image("Dogtown_PalmBark_Normal", height_to_normal(ring * 0.6 + bn * 0.4, strength=3.0), non_color=True)
    return frond_img, bark_img, bark_norm


# ---------------------------------------------------------------------------
# Blender PBR Material Helper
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
    use_vertex_color=False,
    alpha_cutoff=None,
    double_sided=False,
    specular_ior=0.5,
    emission_color=None,
    emission_strength=0.0,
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
    if emission_color is not None and emission_strength > 0.0 and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = emission_color
        bsdf.inputs["Emission Strength"].default_value = emission_strength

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
        ntex.extension = tex_extend
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        links.new(uv0.outputs["UV"], ntex.inputs["Vector"])
        links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if rough_img is not None:
        rtex = nodes.new("ShaderNodeTexImage")
        rtex.image = rough_img
        rtex.extension = "EXTEND"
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
# Mesh Helpers
# ---------------------------------------------------------------------------
def add_box_uv(bm, uv_layer, center_three, size_three, mat_idx=0, rot_y=0.0, rot_x=0.0, rot_z=0.0, uv_scale=1.0):
    """Creates a UV-mapped box in Blender coords from Three.js (tx, ty, tz) center & size."""
    sx, sy, sz = size_three
    # Three.js (x, y, z) -> Blender (x, -z, y)
    b_size = (sx, sz, sy)
    b_center = Vector((center_three[0], -center_three[2], center_three[1]))

    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    scale_mat = Matrix.Diagonal((b_size[0], b_size[1], b_size[2], 1.0))
    # Rotate in Three.js Y-up -> Blender Z-up
    rot_mat = Matrix.Rotation(rot_y, 4, "Z") @ Matrix.Rotation(rot_x, 4, "X") @ Matrix.Rotation(-rot_z, 4, "Y")
    xform = Matrix.Translation(b_center) @ rot_mat @ scale_mat
    bmesh.ops.transform(bm, matrix=xform, verts=verts)

    vert_set = set(verts)
    faces = [f for f in bm.faces if all(v in vert_set for v in f.verts)]
    for f in faces:
        f.material_index = mat_idx
        f.smooth = False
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
    return faces


def add_cyl_uv(bm, uv_layer, center_three, radius, length, segments=14, axis="Y", mat_idx=0, rot_y=0.0, rot_x=0.0, smooth=True):
    """Creates a cylinder in Blender coords from Three.js (tx, ty, tz)."""
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius,
        radius2=radius,
        depth=length,
    )
    verts = ret["verts"]
    if axis == "X":
        align = Matrix.Rotation(math.pi * 0.5, 4, "Y")
    elif axis == "Z":
        align = Matrix.Rotation(math.pi * 0.5, 4, "X")
    else:
        align = Matrix.Identity(4)

    rot_mat = Matrix.Rotation(rot_y, 4, "Z") @ Matrix.Rotation(rot_x, 4, "X")
    b_center = Vector((center_three[0], -center_three[2], center_three[1]))
    bmesh.ops.transform(bm, matrix=Matrix.Translation(b_center) @ rot_mat @ align, verts=verts)

    vert_set = set(verts)
    for f in bm.faces:
        if all(v in vert_set for v in f.verts):
            f.material_index = mat_idx
            f.smooth = smooth
            for lp in f.loops:
                lp[uv_layer].uv = (lp.vert.co.x * 0.5, lp.vert.co.z * 0.5)


# ---------------------------------------------------------------------------
# 1. Continuous Terrain + Pool + Integrated Skateable Objects Mesh
# ---------------------------------------------------------------------------
def build_terrain_mesh(pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat, conc_actual_lin):
    """
    Builds `Dogtown_Terrain` directly from `evaluate_surface_details(x, z)` at 0.25m resolution
    inside the fenced backyard (matching `dogtown_pool_lidar.json` to < 0.01 mm!) plus a
    surrounding California neighborhood grass apron out to +-95m.
    """
    xs = np.linspace(LIDAR_MIN_X, LIDAR_MAX_X, LIDAR_NX)
    zs = np.linspace(LIDAR_MIN_Z, LIDAR_MAX_Z, LIDAR_NZ)
    xx, zz = np.meshgrid(xs, zs)
    yy, info = evaluate_surface_details(xx, zz)

    # Compute rich per-vertex linear colors modulating the concrete/plaster textures
    # Target sRGB colors -> divided by concrete albedo mean so vertex-color multiply hits exact hue
    pool_aqua_lin = srgb_to_linear(np.array([0.52, 0.80, 0.82])) / conc_actual_lin
    pool_deep_lin = srgb_to_linear(np.array([0.36, 0.65, 0.70])) / conc_actual_lin
    patio_warm_lin = srgb_to_linear(np.array([0.78, 0.72, 0.64])) / conc_actual_lin
    manpad_lin = srgb_to_linear(np.array([0.68, 0.64, 0.58])) / conc_actual_lin
    bank_conc_lin = srgb_to_linear(np.array([0.72, 0.62, 0.54])) / conc_actual_lin

    d_pool = info["d_pool"]
    u_wall = info["u_wall"]
    in_pool = smoothstep5((-d_pool) / 0.28)[:, :, None]
    deep_t = np.clip(-yy / DEEP_DEPTH, 0.0, 1.0)[:, :, None]

    # Subtle weathered water-line ring inside the drained pool plaster
    waterline = np.exp(-((u_wall - 0.26) / 0.09) ** 2)[:, :, None] * (d_pool < 0.0)[:, :, None]
    pool_col = pool_aqua_lin * (1.0 - 0.55 * deep_t) + pool_deep_lin * (0.55 * deep_t)
    pool_col *= (1.0 - 0.14 * waterline)

    # Subtle warm organic color variation across patio slabs
    var_n = 0.04 * np.sin(xx * 0.27) * np.cos(zz * 0.23)
    deck_col = patio_warm_lin * (1.0 + var_n[:, :, None])
    deck_col = deck_col * (1.0 - info["manpad_mask"][:, :, None]) + manpad_lin * info["manpad_mask"][:, :, None]
    deck_col = deck_col * (1.0 - info["bank_mask"][:, :, None] * 0.65) + bank_conc_lin * (info["bank_mask"][:, :, None] * 0.65)

    vcol = deck_col * (1.0 - in_pool) + pool_col * in_pool
    vcol = np.clip(vcol, 0.0, 1.8)

    # Create Blender mesh
    mesh = bpy.data.meshes.new("Dogtown_Terrain")
    obj = bpy.data.objects.new("Dogtown_Terrain", mesh)
    bpy.context.collection.objects.link(obj)
    for m in (pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat):
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_tile = bm.loops.layers.uv.new("UVMap")
    uv_macro = bm.loops.layers.uv.new("UVMacro")
    col_layer = bm.loops.layers.color.new("Color")

    # Build vertex grid
    verts_grid = []
    for iz in range(LIDAR_NZ):
        row = []
        for ix in range(LIDAR_NX):
            tx = float(xx[iz, ix])
            ty = float(yy[iz, ix])
            tz = float(zz[iz, ix])
            row.append(bm.verts.new((tx, -tz, ty)))
        verts_grid.append(row)

    # Create faces with per-zone material assignment
    inv_lx = 1.0 / (LIDAR_MAX_X - LIDAR_MIN_X)
    inv_lz = 1.0 / (LIDAR_MAX_Z - LIDAR_MIN_Z)

    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            v00 = verts_grid[iz][ix]
            v10 = verts_grid[iz][ix + 1]
            v11 = verts_grid[iz + 1][ix + 1]
            v01 = verts_grid[iz + 1][ix]
            # Winding so +Z (Blender up = Three.js +Y) is front normal
            f = bm.faces.new((v00, v01, v11, v10))
            f.smooth = True

            # Determine material slot at face center
            dp_c = float(d_pool[iz, ix])
            dy_c = float(info["d_yard"][iz, ix])
            wood_c = max(
                float(info["porch_mask"][iz, ix]),
                float(info["kicker_mask"][iz, ix]),
                float(info["picnic_mask"][iz, ix]),
                float(info["east_bank_mask"][iz, ix]),
            )
            if dy_c > 0.25:
                f.material_index = 4  # Grass apron outside fence
            elif dp_c < 0.05:
                f.material_index = 0  # Sun-bleached turquoise pool plaster
            elif wood_c > 0.35:
                f.material_index = 2  # Skateable redwood / DIY plywood surface
            elif float(info["bank_mask"][iz, ix]) > 0.55 and float(info["bank_y"][iz, ix]) > 0.65:
                f.material_index = 3  # Upper brick planter retaining lip
            else:
                f.material_index = 1  # Warm sun-bleached California patio slab

            corners = [(iz, ix), (iz + 1, ix), (iz + 1, ix + 1), (iz, ix + 1)]
            for lp, (cz_i, cx_i) in zip(f.loops, corners):
                tx = float(xx[cz_i, cx_i])
                tz = float(zz[cz_i, cx_i])
                # 3.0m repeat for concrete/wood tiles
                lp[uv_tile].uv = (tx / 3.0, -tz / 3.0)
                # Macro UV matching LIDAR bounds [0..1]
                mu = (tx - LIDAR_MIN_X) * inv_lx
                mv = 1.0 - (tz - LIDAR_MIN_Z) * inv_lz
                lp[uv_macro].uv = (mu, mv)
                if f.material_index in (0, 1):
                    c = vcol[cz_i, cx_i]
                    lp[col_layer] = (float(c[0]), float(c[1]), float(c[2]), 1.0)
                else:
                    lp[col_layer] = (1.0, 1.0, 1.0, 1.0)

    # Outer neighborhood ground skirt (-110m..+110m) so horizon is completely grounded
    outer_r = 115.0
    ring_pts = [
        (-outer_r, -outer_r), (outer_r, -outer_r),
        (outer_r, outer_r), (-outer_r, outer_r),
    ]
    inner_pts = [
        (LIDAR_MIN_X, LIDAR_MIN_Z), (LIDAR_MAX_X, LIDAR_MIN_Z),
        (LIDAR_MAX_X, LIDAR_MAX_Z), (LIDAR_MIN_X, LIDAR_MAX_Z),
    ]
    o_verts = [bm.verts.new((px, -pz, -0.06)) for px, pz in ring_pts]
    i_verts = [bm.verts.new((px, -pz, float(evaluate_surface_height(px, pz)))) for px, pz in inner_pts]
    for k in range(4):
        k2 = (k + 1) % 4
        f = bm.faces.new((i_verts[k], o_verts[k], o_verts[k2], i_verts[k2]))
        f.material_index = 4
        f.smooth = False
        for lp in f.loops:
            lp[uv_tile].uv = (lp.vert.co.x / 6.0, lp.vert.co.y / 6.0)
            lp[uv_macro].uv = (0.5, 0.5)
            lp[col_layer] = (1.0, 1.0, 1.0, 1.0)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# 2. Cobalt Mosaic Pool Tile Band & Bullnose Coping Rim + Drain + Ladder + Diving Board
# ---------------------------------------------------------------------------
def _pool_sdf_grad(x, z):
    eps = 0.012
    d0 = float(evaluate_pool_sdf(x, z)[0])
    dx = (float(evaluate_pool_sdf(x + eps, z)[0]) - float(evaluate_pool_sdf(x - eps, z)[0])) / (2.0 * eps)
    dz = (float(evaluate_pool_sdf(x, z + eps)[0]) - float(evaluate_pool_sdf(x, z - eps)[0])) / (2.0 * eps)
    g_len = max(1e-6, math.hypot(dx, dz))
    return d0, dx / g_len, dz / g_len


def extract_kidney_coping_contour(n_samples=320):
    """Traces the exact closed d_pool == 0 isoline around the kidney pool via Newton projection."""
    cx0, cz0 = 0.0, 1.1
    pts = []
    for i in range(n_samples):
        ang = (i / n_samples) * math.tau
        # Start far outside and march inward to d_pool == 0
        dx, dz = math.cos(ang), math.sin(ang)
        lo, hi = 0.5, 16.0
        for _ in range(28):
            mid = 0.5 * (lo + hi)
            d_val = float(evaluate_pool_sdf(cx0 + dx * mid, cz0 + dz * mid)[0])
            if d_val < 0.0:
                lo = mid
            else:
                hi = mid
        px = cx0 + dx * 0.5 * (lo + hi)
        pz = cz0 + dz * 0.5 * (lo + hi)
        for _ in range(3):
            d_cur, gx, gz = _pool_sdf_grad(px, pz)
            px -= d_cur * gx
            pz -= d_cur * gz
        pts.append((px, pz))

    # Resample to uniform arc length for crisp tiles & coping joints
    arc = [0.0]
    for i in range(1, len(pts) + 1):
        p0 = pts[i - 1]
        p1 = pts[i % len(pts)]
        arc.append(arc[-1] + math.hypot(p1[0] - p0[0], p1[1] - p0[1]))
    total = arc[-1]
    uniform = []
    idx = 0
    for k in range(n_samples):
        target = (k / n_samples) * total
        while idx < len(arc) - 2 and arc[idx + 1] < target:
            idx += 1
        seg = max(1e-6, arc[idx + 1] - arc[idx])
        t = (target - arc[idx]) / seg
        p0 = pts[idx]
        p1 = pts[(idx + 1) % len(pts)]
        px = p0[0] + (p1[0] - p0[0]) * t
        pz = p0[1] + (p1[1] - p0[1]) * t
        d_cur, gx, gz = _pool_sdf_grad(px, pz)
        px -= d_cur * gx
        pz -= d_cur * gz
        uniform.append((px, pz))
    return uniform


def build_pool_tiles_and_coping(tile_mat, coping_mat):
    pts = extract_kidney_coping_contour(n_samples=320)
    n_pts = len(pts)
    arc = [0.0]
    for i in range(1, n_pts + 1):
        p0 = pts[i - 1]
        p1 = pts[i % n_pts]
        arc.append(arc[-1] + math.hypot(p1[0] - p0[0], p1[1] - p0[1]))

    # --- Cobalt Blue Ceramic Mosaic Pool Tile Band ---
    s_depths = np.linspace(0.02, 0.72, 6)
    t_mesh = bpy.data.meshes.new("Dogtown_Pool_Tiles")
    t_obj = bpy.data.objects.new("Dogtown_Pool_Tiles", t_mesh)
    bpy.context.collection.objects.link(t_obj)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    grid_verts = []
    for cx, cz in pts:
        _, gx, gz = _pool_sdf_grad(cx, cz)
        row = []
        for s in s_depths:
            px_s = cx - gx * s
            pz_s = cz - gz * s
            for _ in range(2):
                d_cur, ngx, ngz = _pool_sdf_grad(px_s, pz_s)
                err = d_cur + s
                px_s -= err * ngx
                pz_s -= err * ngz
            ty_surf = float(evaluate_surface_height(px_s, pz_s))
            bot_taper = 1.0 - float(smoothstep5((s - 0.58) / 0.14))
            offset = -0.002 + 0.009 * bot_taper
            row.append(bm.verts.new((px_s, -pz_s, ty_surf + offset)))
        grid_verts.append(row)

    for i in range(n_pts):
        i2 = (i + 1) % n_pts
        u0 = arc[i] / 0.85
        u1 = arc[i + 1] / 0.85
        for j in range(len(s_depths) - 1):
            v0 = 1.0 - j / (len(s_depths) - 1)
            v1 = 1.0 - (j + 1) / (len(s_depths) - 1)
            f = bm.faces.new((grid_verts[i][j], grid_verts[i][j + 1], grid_verts[i2][j + 1], grid_verts[i2][j]))
            f.smooth = True
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u0, v1)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u1, v0)

    bm.normal_update()
    for f in bm.faces:
        cx_f = sum(v.co.x for v in f.verts) / 4.0
        cz_f = -sum(v.co.y for v in f.verts) / 4.0
        _, gx_f, gz_f = _pool_sdf_grad(cx_f, cz_f)
        inward_up = Vector((-gx_f, gz_f, 0.7)).normalized()
        if f.normal.dot(inward_up) < 0.0:
            f.normal_flip()
    bm.normal_update()
    bm.to_mesh(t_mesh)
    bm.free()
    t_obj.data.materials.append(tile_mat)

    # --- Weathered White/Cream Bullnose Concrete Coping ---
    c_mesh = bpy.data.meshes.new("Dogtown_PoolCoping")
    c_obj = bpy.data.objects.new("Dogtown_PoolCoping", c_mesh)
    bpy.context.collection.objects.link(c_obj)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    n_ring = 12
    rad = 0.092
    rings = []
    for tx, tz in pts:
        _, gx, gz = _pool_sdf_grad(tx, tz)
        ty_surf = float(evaluate_surface_height(tx, tz))
        out_vec = Vector((gx, -gz, 0.0)).normalized()
        up_vec = Vector((0.0, 0.0, 1.0))
        center = Vector((tx, -tz, ty_surf + 0.016))
        ring = []
        for k in range(n_ring):
            ang = (k / n_ring) * math.tau
            p = center + out_vec * (math.cos(ang) * rad * 1.15) + up_vec * (math.sin(ang) * rad * 0.85)
            ring.append(bm.verts.new(p))
        rings.append(ring)

    for i in range(n_pts):
        i2 = (i + 1) % n_pts
        u0 = arc[i] / 2.2
        u1 = arc[i + 1] / 2.2
        for k in range(n_ring):
            k2 = (k + 1) % n_ring
            f = bm.faces.new((rings[i][k], rings[i2][k], rings[i2][k2], rings[i][k2]))
            f.smooth = True
            f.loops[0][uv_layer].uv = (u0, k / n_ring)
            f.loops[1][uv_layer].uv = (u1, k / n_ring)
            f.loops[2][uv_layer].uv = (u1, (k + 1) / n_ring)
            f.loops[3][uv_layer].uv = (u0, (k + 1) / n_ring)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    bm.to_mesh(c_mesh)
    bm.free()
    c_obj.data.materials.append(coping_mat)


def build_pool_hardware(mats):
    """
    Adds iconic 1970s pool hardware:
    - Classic white fiberglass diving board on galvanized stand cantilevered over deep-end coping
    - Chrome stainless pool ladder on shallow-end side wall
    - Deep-end recessed circular drain grate
    mats: [fiberglass_white, chrome_mat, dark_grip_mat, drain_mat]
    """
    mesh = bpy.data.meshes.new("Dogtown_Pool_Hardware")
    obj = bpy.data.objects.new("Dogtown_Pool_Hardware", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Classic 1970s White Fiberglass Diving Board at West Deep-End coping (x ~ -11.75, z = +0.5)
    db_x = -12.85
    db_z = 0.50
    # Concrete base pad
    add_box_uv(bm, uv_layer, (db_x - 0.55, 0.04, db_z), (1.45, 0.08, 0.72), mat_idx=3)
    # Twin galvanized support legs + fulcrum bar
    for dz_off in (-0.22, 0.22):
        add_cyl_uv(bm, uv_layer, (db_x - 0.95, 0.28, db_z + dz_off), 0.032, 0.56, segments=10, axis="Y", mat_idx=1)
        add_cyl_uv(bm, uv_layer, (db_x - 0.08, 0.31, db_z + dz_off), 0.035, 0.62, segments=10, axis="Y", mat_idx=1)
    add_cyl_uv(bm, uv_layer, (db_x - 0.08, 0.60, db_z), 0.038, 0.54, segments=10, axis="Z", mat_idx=1)
    # Cantilevered fiberglass diving board (2.9m long, extending ~1.2m past the deep-end coping lip!)
    add_box_uv(bm, uv_layer, (db_x + 0.28, 0.65, db_z), (2.90, 0.065, 0.52), mat_idx=0, rot_z=0.018)
    # Non-slip sand-textured grip strip on top of diving board
    add_box_uv(bm, uv_layer, (db_x + 0.34, 0.688, db_z), (2.65, 0.010, 0.40), mat_idx=2, rot_z=0.018)

    # 2. Chrome Pool Ladder on the East-North Shallow Wall (x = 9.9, z = -1.65)
    lx, lz = 9.65, -2.05
    _, gx, gz = _pool_sdf_grad(lx, lz)
    rot_lad = math.atan2(-gx, gz)
    for side in (-0.26, 0.26):
        sx = lx + (-gz) * side
        sz = lz + gx * side
        # Deck anchor rails curving down into shallow wall
        add_cyl_uv(bm, uv_layer, (sx + gx * 0.25, 0.34, sz + gz * 0.25), 0.024, 0.68, segments=10, axis="Y", mat_idx=1)
        add_cyl_uv(bm, uv_layer, (sx - gx * 0.28, -0.35, sz - gz * 0.28), 0.024, 1.38, segments=10, axis="Y", mat_idx=1)
        add_cyl_uv(bm, uv_layer, (sx - gx * 0.02, 0.68, sz - gz * 0.02), 0.024, 0.58, segments=10, axis="X", mat_idx=1, rot_y=math.atan2(-gz, gx))
    for step_y in (-0.22, -0.54, -0.86):
        add_box_uv(bm, uv_layer, (lx - gx * 0.28, step_y, lz - gz * 0.28), (0.52, 0.032, 0.11), mat_idx=1, rot_y=rot_lad)

    # 3. Deep-End Stainless Drain Grate at (-5.2, -3.145, 0.5)
    dy_drain = float(evaluate_surface_height(DEEP_CENTER[0], DEEP_CENTER[1]))
    add_cyl_uv(bm, uv_layer, (DEEP_CENTER[0], dy_drain + 0.010, DEEP_CENTER[1]), 0.22, 0.02, segments=20, axis="Y", mat_idx=3)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# 3. Architectural Details for the Skateable Everyday Objects
# ---------------------------------------------------------------------------
def build_skateable_object_details(mats):
    """
    Adds crisp underside & framing details (cinderblocks under the DIY kicker,
    A-frame legs under the picnic table, brick planter back wall & coping,
    porch railings) so every skateable object reads unmistakably as a real backyard object!
    mats: [cinderblock_mat, redwood_mat, brick_mat, coping_mat]
    """
    mesh = bpy.data.meshes.new("Dogtown_Skateable_Details")
    obj = bpy.data.objects.new("Dogtown_Skateable_Details", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Cinderblocks stacked under the high back edge of the DIY Plywood Kicker (-12.4, -10.2)
    kang = math.radians(-22.0)
    ck, sk = math.cos(kang), math.sin(kang)
    for kv_off in (-1.05, 0.0, 1.05):
        # Back support at ku = -1.35
        wx = -12.4 + (-1.35) * ck - kv_off * sk
        wz = -10.2 + (-1.35) * sk + kv_off * ck
        for stack in range(3):
            add_box_uv(bm, uv_layer, (wx, 0.12 + stack * 0.22, wz), (0.42, 0.20, 0.22), mat_idx=0, rot_y=kang)

    # 2. Redwood Picnic Table A-frame end trim & side plank edges (-3.2, -12.6)
    for tx_off in (-1.55, 1.55):
        add_box_uv(bm, uv_layer, (-3.2 + tx_off, 0.34, -12.6), (0.14, 0.68, 1.45), mat_idx=1)
    # Crisp tabletop edge fascia board
    add_box_uv(bm, uv_layer, (-3.2, 0.70, -12.6), (3.45, 0.06, 1.15), mat_idx=1)

    # 3. South Brick Garden Planter Retaining Wall & Cap behind the sloped bank (z = 16.4..18.2)
    add_box_uv(bm, uv_layer, (1.0, 0.80, 17.35), (23.0, 1.60, 1.55), mat_idx=2, uv_scale=0.65)
    add_box_uv(bm, uv_layer, (1.0, 1.63, 16.65), (23.2, 0.10, 0.35), mat_idx=3, uv_scale=0.5)

    # 4. Porch Roll-In Side Timber Curbs & Ranch Porch Deck Fascia
    add_box_uv(bm, uv_layer, (6.4, 0.58, -17.65), (7.0, 1.16, 1.45), mat_idx=1, uv_scale=0.5)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# 4. 1970s California Mid-Century Ranch House + Redwood Privacy Fences + Edison String Lights
# ---------------------------------------------------------------------------
def build_ranch_house_and_fences(mats):
    """
    mats: [stucco_mat, cedar_mat, roof_mat, glass_glow_mat, alum_frame_mat, fence_redwood_mat, bulb_glow_mat]
    """
    mesh = bpy.data.meshes.new("Dogtown_RanchHouse_And_Fences")
    obj = bpy.data.objects.new("Dogtown_RanchHouse_And_Fences", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # --- 1970s Mid-Century California Ranch House along North Side (z = -18.6 to -26.5) ---
    # Main stucco house volume (34m wide x 4.4m tall)
    add_box_uv(bm, uv_layer, (-1.0, 2.25, -22.8), (34.0, 4.5, 8.2), mat_idx=0, uv_scale=0.35)
    # Warm vertical cedar siding accent wing on the East half
    add_box_uv(bm, uv_layer, (8.5, 2.25, -18.58), (13.5, 4.35, 0.25), mat_idx=1, uv_scale=0.55)
    # Low-pitched overhanging mid-century flat/sloped roof & exposed fascia beams
    add_box_uv(bm, uv_layer, (-1.0, 4.65, -21.8), (36.8, 0.36, 11.4), mat_idx=2, rot_x=0.05)
    # Patio overhang roof canopy extending over the backyard patio (z = -18.6 to -15.2, y = 3.55m — high above skater!)
    add_box_uv(bm, uv_layer, (-2.5, 3.65, -16.8), (22.0, 0.22, 3.8), mat_idx=1, uv_scale=0.4)
    # Exposed redwood patio roof beams & support posts (safely outside z=-18.0 playable bound at z=-18.35 / corners)
    for bx in range(-12, 10, 3):
        add_box_uv(bm, uv_layer, (bx, 3.48, -16.8), (0.16, 0.24, 3.85), mat_idx=1)
    for px in (-13.2, -6.5, 2.2, 8.4):
        add_box_uv(bm, uv_layer, (px, 1.80, -18.25), (0.18, 3.60, 0.18), mat_idx=1)

    # Large 1970s Sliding Glass Patio Doors with warm golden-amber indoor glow
    for gx, gw in [(-9.5, 4.6), (-2.0, 5.2), (6.4, 4.4)]:
        # Glowing interior glass pane
        add_box_uv(bm, uv_layer, (gx, 1.75, -18.62), (gw, 2.55, 0.10), mat_idx=3)
        # Anodized aluminum frames & center mullion
        add_box_uv(bm, uv_layer, (gx, 3.05, -18.54), (gw + 0.16, 0.12, 0.14), mat_idx=4)
        add_box_uv(bm, uv_layer, (gx, 0.45, -18.54), (gw + 0.16, 0.12, 0.14), mat_idx=4)
        for mx in (-gw * 0.5, 0.0, gw * 0.5):
            add_box_uv(bm, uv_layer, (gx + mx, 1.75, -18.54), (0.10, 2.65, 0.14), mat_idx=4)

    # --- Weathered Redwood Privacy Fences (East x=+20.6, West x=-20.6, South z=+18.6) ---
    fence_h = 2.30
    # East fence
    add_box_uv(bm, uv_layer, (20.65, fence_h * 0.5, 0.0), (0.14, fence_h, 37.4), mat_idx=5, uv_scale=0.6)
    # West fence
    add_box_uv(bm, uv_layer, (-20.65, fence_h * 0.5, 0.0), (0.14, fence_h, 37.4), mat_idx=5, uv_scale=0.6)
    # South fence
    add_box_uv(bm, uv_layer, (0.0, fence_h * 0.5, 18.65), (41.4, fence_h, 0.14), mat_idx=5, uv_scale=0.6)
    # Fence posts every 3.5m for rich silhouette & shadows
    for fz in np.linspace(-18.0, 18.0, 11):
        add_box_uv(bm, uv_layer, (20.48, fence_h * 0.5 + 0.05, float(fz)), (0.18, fence_h + 0.12, 0.18), mat_idx=1)
        add_box_uv(bm, uv_layer, (-20.48, fence_h * 0.5 + 0.05, float(fz)), (0.18, fence_h + 0.12, 0.18), mat_idx=1)
    for fx in np.linspace(-20.0, 20.0, 13):
        add_box_uv(bm, uv_layer, (float(fx), fence_h * 0.5 + 0.05, 18.48), (0.18, fence_h + 0.12, 0.18), mat_idx=1)

    # --- Warm Edison Patio String Lights along the Ranch House Eaves ---
    for i in range(15):
        t = i / 14.0
        lx = -13.0 + t * 22.0
        sag = 0.35 * math.sin(t * math.pi * 3.0) ** 2
        add_cyl_uv(bm, uv_layer, (lx, 3.38 - sag, -15.05), 0.065, 0.11, segments=8, axis="Y", mat_idx=6)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# 5. SoCal Backyard Greenery (Washingtonia Palms + Magenta Bougainvillea)
# ---------------------------------------------------------------------------
def build_socal_greenery(bark_mat, frond_mat, boug_leaf_mat, boug_flower_mat):
    # --- Towering Washingtonia robusta Palms rising behind the fences ---
    palm_specs = [
        # (x, z, height, lean_x, lean_z, scale, seed)
        (-24.0, -14.0, 15.5,  1.2,  0.6, 1.05, 11),
        (-23.5,   4.0, 17.8,  1.5, -0.5, 1.12, 12),
        (-22.5,  19.5, 14.2,  0.9, -1.1, 0.98, 13),
        ( -8.5,  22.0, 18.5, -0.6, -1.3, 1.15, 14),
        (  8.0,  22.5, 16.0,  0.8, -1.0, 1.04, 15),
        ( 23.0,  17.0, 15.0, -1.2, -0.8, 1.00, 16),
        ( 24.0,   1.5, 18.2, -1.4,  0.4, 1.14, 17),
        ( 23.5, -15.5, 14.8, -0.9,  0.7, 0.96, 18),
        ( -1.5, -29.5, 19.2,  0.5,  1.1, 1.18, 19),
    ]

    bark_mesh = bpy.data.meshes.new("Dogtown_Palm_Trunks")
    bark_obj = bpy.data.objects.new("Dogtown_Palm_Trunks", bark_mesh)
    bpy.context.collection.objects.link(bark_obj)
    bark_obj.data.materials.append(bark_mat)
    bm_b = bmesh.new()
    uv_b = bm_b.loops.layers.uv.new("UVMap")

    frond_mesh = bpy.data.meshes.new("Dogtown_Palm_Fronds")
    frond_obj = bpy.data.objects.new("Dogtown_Palm_Fronds", frond_mesh)
    bpy.context.collection.objects.link(frond_obj)
    frond_obj.data.materials.append(frond_mat)
    bm_f = bmesh.new()
    uv_f = bm_f.loops.layers.uv.new("UVMap")

    for px, pz, h, lx, lz, sc, seed in palm_specs:
        rng = np.random.default_rng(seed)
        n_seg = 12
        n_ring = 8
        rings = []
        for s_i in range(n_seg + 1):
            t = s_i / n_seg
            cx = px + lx * (t ** 1.6)
            cz = pz + lz * (t ** 1.6)
            cy = h * t
            rad = (0.38 * (1.0 - 0.52 * t) + 0.06 * math.exp(-((t - 0.0) / 0.12) ** 2)) * sc
            ring = []
            for k in range(n_ring):
                ang = (k / n_ring) * math.tau
                vx = cx + math.cos(ang) * rad
                vz = cz + math.sin(ang) * rad
                ring.append(bm_b.verts.new((vx, -vz, cy)))
            rings.append(ring)

        for s_i in range(n_seg):
            for k in range(n_ring):
                k2 = (k + 1) % n_ring
                f = bm_b.faces.new((rings[s_i][k], rings[s_i][k2], rings[s_i + 1][k2], rings[s_i + 1][k]))
                f.smooth = True
                f.loops[0][uv_b].uv = (k / n_ring, s_i * 0.5)
                f.loops[1][uv_b].uv = ((k + 1) / n_ring, s_i * 0.5)
                f.loops[2][uv_b].uv = ((k + 1) / n_ring, (s_i + 1) * 0.5)
                f.loops[3][uv_b].uv = (k / n_ring, (s_i + 1) * 0.5)

        # Crown of 18 lush curved palm fan fronds
        top_x, top_z, top_y = px + lx, pz + lz, h
        n_fronds = 18
        for fi in range(n_fronds):
            az = (fi / n_fronds) * math.tau + float(rng.uniform(-0.15, 0.15))
            pitch = float(rng.uniform(-0.28, 0.55))
            f_len = float(rng.uniform(2.6, 3.6)) * sc
            f_w = f_len * 0.58
            ca, sa = math.cos(az), math.sin(az)
            # 3-quad arched frond strip
            f_rows = []
            for seg in range(4):
                u_s = seg / 3.0
                dist = u_s * f_len
                arch_y = math.sin(pitch) * dist - 0.42 * f_len * (u_s ** 2.1)
                w_cur = f_w * (0.25 + 0.75 * math.sin(u_s * math.pi * 0.85))
                rx = top_x + ca * dist
                rz = top_z + sa * dist
                ry = top_y + arch_y
                # Lateral vector perpendicular to azimuth
                px_l, pz_l = -sa * w_cur * 0.5, ca * w_cur * 0.5
                v_l = bm_f.verts.new((rx - px_l, -(rz - pz_l), ry - 0.10 * u_s))
                v_m = bm_f.verts.new((rx, -rz, ry + 0.08 * u_s))
                v_r = bm_f.verts.new((rx + px_l, -(rz + pz_l), ry - 0.10 * u_s))
                f_rows.append((v_l, v_m, v_r, u_s))
            for seg in range(3):
                l0, m0, r0, u0 = f_rows[seg]
                l1, m1, r1, u1 = f_rows[seg + 1]
                for quad, (ua, ub) in [((l0, m0, m1, l1), (0.0, 0.5)), ((m0, r0, r1, m1), (0.5, 1.0))]:
                    ff = bm_f.faces.new(quad)
                    ff.smooth = True
                    ff.loops[0][uv_f].uv = (ua, u0)
                    ff.loops[1][uv_f].uv = (ub, u0)
                    ff.loops[2][uv_f].uv = (ub, u1)
                    ff.loops[3][uv_f].uv = (ua, u1)

    bm_b.normal_update()
    bm_b.to_mesh(bark_mesh)
    bm_b.free()

    bm_f.normal_update()
    bm_f.to_mesh(frond_mesh)
    bm_f.free()

    # --- Lush Magenta Bougainvillea Bushes along South Planter & West/East Fences ---
    bush_mesh = bpy.data.meshes.new("Dogtown_Bougainvillea")
    bush_obj = bpy.data.objects.new("Dogtown_Bougainvillea", bush_mesh)
    bpy.context.collection.objects.link(bush_obj)
    bush_obj.data.materials.append(boug_leaf_mat)
    bush_obj.data.materials.append(boug_flower_mat)
    bm_g = bmesh.new()
    rng_g = np.random.default_rng(75)

    bush_spots = [
        (-9.5, 1.85, 17.8, 1.5), (-4.0, 1.90, 17.9, 1.7), (2.5, 1.85, 17.8, 1.6),
        (9.0, 1.90, 17.9, 1.5), (-19.8, 1.95, 12.0, 1.4), (-19.8, 1.85, -4.5, 1.3),
        (19.8, 1.95, -11.0, 1.3), (19.8, 1.90, 13.5, 1.4),
    ]
    for bx, by, bz, brad in bush_spots:
        for _ in range(7):
            ox = bx + float(rng_g.uniform(-brad * 0.85, brad * 0.85))
            oy = by + float(rng_g.uniform(-0.35, 0.65))
            oz = bz + float(rng_g.uniform(-0.55, 0.55))
            r_blob = float(rng_g.uniform(0.45, 0.95))
            ret = bmesh.ops.create_icosphere(bm_g, subdivisions=1, radius=r_blob)
            bmesh.ops.transform(bm_g, matrix=Matrix.Translation((ox, -oz, oy)), verts=ret["verts"])
            vset = set(ret["verts"])
            mat_i = 1 if rng_g.random() < 0.58 else 0
            for f in bm_g.faces:
                if all(v in vset for v in f.verts):
                    f.material_index = mat_i
                    f.smooth = True

    bm_g.normal_update()
    bm_g.to_mesh(bush_mesh)
    bm_g.free()


# ---------------------------------------------------------------------------
# 6. Iconic 1975 Dogtown Backyard Flavor Props
# ---------------------------------------------------------------------------
def build_backyard_props(mats):
    """
    Places authentic 1975 backyard props cleanly along the yard/patio perimeter:
    - Black Weber kettle BBQ grill
    - Coiled green garden hose & white bucket (from draining the pool!)
    - Striped 1970s beach umbrella
    - Vintage 1970s single-fin surfboard leaning against the house
    - Pink lawn flamingo
    - Silver 1970s boombox on the patio
    mats: [bbq_black, chrome, hose_green, white_plastic, umb_orange, umb_cream, board_yellow, flamingo_pink, boombox_silver, terracotta]
    """
    mesh = bpy.data.meshes.new("Dogtown_Backyard_Props")
    obj = bpy.data.objects.new("Dogtown_Backyard_Props", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Black Weber Kettle BBQ Grill at (-16.8, 0.0, -16.0)
    qx, qz = -16.8, -16.0
    ret = bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=0.42)
    bmesh.ops.transform(bm, matrix=Matrix.Translation((qx, -qz, 0.82)) @ Matrix.Diagonal((1.0, 1.0, 0.85, 1.0)), verts=ret["verts"])
    vset = set(ret["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = 0
            f.smooth = True
    for lx_off, lz_off in [(-0.24, -0.20), (0.24, -0.20), (0.0, 0.28)]:
        add_cyl_uv(bm, uv_layer, (qx + lx_off, 0.36, qz + lz_off), 0.022, 0.72, segments=8, axis="Y", mat_idx=1)

    # 2. Coiled Green Garden Hose & White Drain Bucket at (15.2, 0.0, -15.4)
    hx, hz = 15.2, -15.4
    for ring_i in range(3):
        rad_h = 0.28 + ring_i * 0.075
        n_h = 16
        for k in range(n_h):
            a0 = (k / n_h) * math.tau
            a1 = ((k + 1) / n_h) * math.tau
            mx = hx + math.cos(0.5 * (a0 + a1)) * rad_h
            mz = hz + math.sin(0.5 * (a0 + a1)) * rad_h
            add_box_uv(bm, uv_layer, (mx, 0.04 + ring_i * 0.025, mz), (0.14, 0.045, 0.045), mat_idx=2, rot_y=-(a0 + 0.1))
    # White drain bucket right beside the hose
    add_cyl_uv(bm, uv_layer, (hx + 0.82, 0.22, hz + 0.15), 0.20, 0.44, segments=14, axis="Y", mat_idx=3)

    # 3. Striped 1970s Beach Umbrella at SW Patio Corner (-17.4, 0.0, 14.5)
    ux, uz = -17.4, 14.5
    add_cyl_uv(bm, uv_layer, (ux, 1.25, uz), 0.032, 2.50, segments=10, axis="Y", mat_idx=1)
    n_panels = 8
    apex = bm.verts.new((ux, -uz, 2.58))
    rim_verts = []
    for k in range(n_panels):
        ang = (k / n_panels) * math.tau
        rim_verts.append(bm.verts.new((ux + math.cos(ang) * 1.45, -(uz + math.sin(ang) * 1.45), 2.12)))
    for k in range(n_panels):
        f = bm.faces.new((apex, rim_verts[k], rim_verts[(k + 1) % n_panels]))
        f.material_index = 4 if (k % 2 == 0) else 5
        f.smooth = False

    # 4. Vintage 1970s Single-Fin Surfboard leaning against Ranch House at (-12.0, 0.0, -18.0)
    add_box_uv(bm, uv_layer, (-12.0, 1.15, -17.95), (0.54, 2.25, 0.07), mat_idx=6, rot_x=0.18, rot_y=0.06)
    add_box_uv(bm, uv_layer, (-12.0, 1.15, -17.92), (0.12, 2.15, 0.078), mat_idx=4, rot_x=0.18, rot_y=0.06)

    # 5. Pink Lawn Flamingo in SW Corner (-18.6, 0.0, 16.2)
    fx, fz = -18.6, 16.2
    add_cyl_uv(bm, uv_layer, (fx, 0.28, fz), 0.014, 0.56, segments=6, axis="Y", mat_idx=1)
    add_box_uv(bm, uv_layer, (fx, 0.62, fz), (0.34, 0.20, 0.16), mat_idx=7, rot_y=0.6)
    add_cyl_uv(bm, uv_layer, (fx + 0.14, 0.86, fz - 0.08), 0.032, 0.34, segments=8, axis="Y", mat_idx=7)
    add_box_uv(bm, uv_layer, (fx + 0.18, 1.02, fz - 0.11), (0.14, 0.10, 0.09), mat_idx=7, rot_y=0.6)

    # 6. Silver 1970s Boombox on the patio ledge at (0.6, 0.0, -17.3)
    add_box_uv(bm, uv_layer, (0.6, 0.18, -17.3), (0.64, 0.32, 0.20), mat_idx=8, rot_y=-0.15)
    add_box_uv(bm, uv_layer, (0.6, 0.18, -17.19), (0.54, 0.22, 0.02), mat_idx=0, rot_y=-0.15)

    # 7. Terracotta Citrus Planters flanking the patio doors
    for px, pz in [(-14.5, -17.5), (12.8, -17.5), (-18.2, 6.0)]:
        add_cyl_uv(bm, uv_layer, (px, 0.32, pz), 0.36, 0.64, segments=12, axis="Y", mat_idx=9)
        ret = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.52)
        bmesh.ops.transform(bm, matrix=Matrix.Translation((px, -pz, 0.95)), verts=ret["verts"])
        vset = set(ret["verts"])
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                f.material_index = 2
                f.smooth = True

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# Export & Exactness Verification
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
    print(f"Playable Slope Check: max |grad| = {max_slope:.3f} ({max_deg:.1f} deg)")
    if max_slope > 1.45:
        raise RuntimeError(f"Playable slope exceeded ParkSurface safe limit 1.45: {max_slope:.3f} ({max_deg:.1f} deg)")

    # Verify flat PlayerSpawn
    sp_y = float(evaluate_surface_height(PLAYER_SPAWN[0], PLAYER_SPAWN[1]))
    print(f"Flat Landmark Check PlayerSpawn {PLAYER_SPAWN}: y = {sp_y:.6f}m")
    if abs(sp_y) > 1e-4:
        raise RuntimeError(f"PlayerSpawn {PLAYER_SPAWN} is not flat y=0: {sp_y:.6f}m")

    # Verify Pool depths & Skateable Objects heights
    for px, pz, label in [
        (DEEP_CENTER[0], DEEP_CENTER[1], "DeepEndPool"),
        (SHALLOW_CENTER[0], SHALLOW_CENTER[1], "ShallowEndPool"),
        (6.4, -16.5, "PorchRollInTop"),
        (-12.4, -10.2, "DIYKicker"),
        (-3.2, -12.6, "RedwoodPicnicTable"),
        (1.0, 15.6, "BrickPlanterBank"),
        (16.3, -1.8, "ConcreteManualPad"),
        (18.5, 6.4, "EastPlywoodBank"),
    ]:
        print(f"Feature Check {label} ({px}, {pz}): y = {float(evaluate_surface_height(px, pz)):.3f}m")

    grid_list = [[round(float(yy[iz, ix]), 3) for ix in range(LIDAR_NX)] for iz in range(LIDAR_NZ)]
    payload = {
        "park": "Dogtown Backyard",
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


def verify_glb_against_lidar():
    with open(OUTPUT_GLB, "rb") as f:
        magic, version, total_len = struct.unpack("<III", f.read(12))
        assert magic == 0x46546C67, "Invalid GLB header"
        json_len, _ = struct.unpack("<II", f.read(8))
        gltf = json.loads(f.read(json_len).decode("utf-8"))
        bin_len, _ = struct.unpack("<II", f.read(8))
        bin_blob = f.read(bin_len)

    terrain_mesh = next(m for m in gltf["meshes"] if "Dogtown_Terrain" in m["name"])
    all_verts = []
    for prim in terrain_mesh["primitives"]:
        acc = gltf["accessors"][prim["attributes"]["POSITION"]]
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
    print(f"GLB vs Analytical Three.js (tx, ty, tz) Check: {len(sub)} verts, max error = {max_err_mm:.4f} mm")
    if max_err_mm > 0.5:
        raise RuntimeError(f"GLB-to-heightfield error exceeded 0.5mm: {max_err_mm:.4f} mm")

    total_tris = sum(
        gltf["accessors"][p["indices"]]["count"] // 3
        for m in gltf["meshes"]
        for p in m["primitives"]
        if "indices" in p
    )
    print(f"Total GLB Meshes: {len(gltf['meshes'])}, Total Triangles: {total_tris:,}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    print("1/4 Generating procedural 1975 Dogtown PBR textures...")
    conc_alb, conc_norm, slab_alb, slab_norm, rough_macro, ao_macro, conc_actual_lin = generate_concrete_and_macro_textures()
    tile_alb, tile_norm, tile_rough = generate_cobalt_pool_tile_textures()
    coping_alb, coping_norm = generate_coping_textures()
    wood_alb, wood_norm, brick_alb, brick_norm = generate_wood_and_brick_textures()
    frond_img, bark_img, bark_norm = generate_palm_textures()

    # Terrain & Pool Materials
    pool_mat = make_pbr_mat(
        "Dogtown_PoolPlaster_Mat",
        albedo_img=conc_alb,
        normal_img=conc_norm,
        normal_strength=0.75,
        rough_img=rough_macro,
        rough_uv_map="UVMacro",
        ao_img=ao_macro,
        ao_uv_map="UVMacro",
        use_vertex_color=True,
    )
    patio_mat = make_pbr_mat(
        "Dogtown_PatioSlab_Mat",
        albedo_img=slab_alb,
        normal_img=slab_norm,
        normal_strength=0.80,
        rough_img=rough_macro,
        rough_uv_map="UVMacro",
        ao_img=ao_macro,
        ao_uv_map="UVMacro",
        use_vertex_color=True,
    )
    wood_surf_mat = make_pbr_mat(
        "Dogtown_SkateWood_Mat",
        albedo_img=wood_alb,
        normal_img=wood_norm,
        normal_strength=0.85,
        roughness=0.72,
    )
    brick_surf_mat = make_pbr_mat(
        "Dogtown_BrickPlanter_Mat",
        albedo_img=brick_alb,
        normal_img=brick_norm,
        normal_strength=0.95,
        roughness=0.86,
    )
    grass_mat = make_pbr_mat("Dogtown_Lawn_Mat", base_color=(0.16, 0.24, 0.11, 1.0), roughness=0.95)

    tile_mat = make_pbr_mat(
        "Dogtown_Pool_Tiles_Mat",
        albedo_img=tile_alb,
        normal_img=tile_norm,
        normal_strength=1.1,
        rough_img=tile_rough,
        specular_ior=0.72,
    )
    coping_mat = make_pbr_mat(
        "Dogtown_PoolCoping_Mat",
        albedo_img=coping_alb,
        normal_img=coping_norm,
        normal_strength=0.85,
        roughness=0.76,
    )

    # Pool Hardware & Architecture Materials
    fiberglass_white = make_pbr_mat("Dogtown_DivingBoard_Mat", base_color=(0.92, 0.91, 0.87, 1.0), roughness=0.22, specular_ior=0.65)
    chrome_mat = make_pbr_mat("Dogtown_Chrome_Mat", base_color=(0.86, 0.88, 0.90, 1.0), roughness=0.20, metallic=0.90)
    dark_grip_mat = make_pbr_mat("Dogtown_GripTape_Mat", base_color=(0.24, 0.28, 0.30, 1.0), roughness=0.92)
    drain_mat = make_pbr_mat("Dogtown_Drain_Mat", base_color=(0.35, 0.38, 0.40, 1.0), roughness=0.55, metallic=0.65)
    cinderblock_mat = make_pbr_mat("Dogtown_Cinderblock_Mat", base_color=(0.48, 0.47, 0.45, 1.0), roughness=0.92)

    stucco_mat = make_pbr_mat("Dogtown_Stucco_Mat", base_color=(0.86, 0.78, 0.65, 1.0), roughness=0.88)
    cedar_mat = make_pbr_mat("Dogtown_Cedar_Mat", albedo_img=wood_alb, normal_img=wood_norm, normal_strength=0.85, roughness=0.76)
    roof_mat = make_pbr_mat("Dogtown_Roof_Mat", base_color=(0.22, 0.17, 0.14, 1.0), roughness=0.90)
    glass_glow_mat = make_pbr_mat(
        "Dogtown_PatioGlass_Mat",
        base_color=(0.95, 0.76, 0.45, 1.0),
        roughness=0.12,
        emission_color=(1.0, 0.72, 0.34, 1.0),
        emission_strength=1.35,
    )
    alum_frame_mat = make_pbr_mat("Dogtown_Aluminum_Mat", base_color=(0.68, 0.70, 0.72, 1.0), roughness=0.35, metallic=0.75)
    fence_redwood_mat = make_pbr_mat("Dogtown_Fence_Mat", albedo_img=wood_alb, normal_img=wood_norm, normal_strength=0.90, roughness=0.84)
    bulb_glow_mat = make_pbr_mat(
        "Dogtown_EdisonBulb_Mat",
        base_color=(1.0, 0.90, 0.65, 1.0),
        roughness=0.2,
        emission_color=(1.0, 0.78, 0.38, 1.0),
        emission_strength=3.5,
    )

    # Greenery & Prop Materials
    bark_mat = make_pbr_mat("Dogtown_PalmBark_Mat", albedo_img=bark_img, normal_img=bark_norm, normal_strength=1.0, roughness=0.92)
    frond_mat = make_pbr_mat(
        "Dogtown_Palm_Fronds_Mat",
        albedo_img=frond_img,
        roughness=0.68,
        alpha_cutoff=0.42,
        double_sided=True,
        tex_extend="CLIP",
    )
    boug_leaf_mat = make_pbr_mat("Dogtown_BougLeaf_Mat", base_color=(0.08, 0.24, 0.08, 1.0), roughness=0.78)
    boug_flower_mat = make_pbr_mat("Dogtown_BougMagenta_Mat", base_color=(0.78, 0.06, 0.34, 1.0), roughness=0.62)

    bbq_black = make_pbr_mat("Dogtown_BBQ_Mat", base_color=(0.03, 0.03, 0.035, 1.0), roughness=0.22, metallic=0.35)
    hose_green = make_pbr_mat("Dogtown_Hose_Mat", base_color=(0.10, 0.42, 0.16, 1.0), roughness=0.45)
    white_plastic = make_pbr_mat("Dogtown_Bucket_Mat", base_color=(0.90, 0.89, 0.86, 1.0), roughness=0.35)
    umb_orange = make_pbr_mat("Dogtown_UmbrellaOrange_Mat", base_color=(0.88, 0.34, 0.08, 1.0), roughness=0.72, double_sided=True)
    umb_cream = make_pbr_mat("Dogtown_UmbrellaCream_Mat", base_color=(0.94, 0.89, 0.78, 1.0), roughness=0.72, double_sided=True)
    board_yellow = make_pbr_mat("Dogtown_Surfboard_Mat", base_color=(0.94, 0.72, 0.12, 1.0), roughness=0.16, specular_ior=0.65)
    flamingo_pink = make_pbr_mat("Dogtown_Flamingo_Mat", base_color=(0.96, 0.26, 0.56, 1.0), roughness=0.32)
    boombox_silver = make_pbr_mat("Dogtown_Boombox_Mat", base_color=(0.74, 0.76, 0.78, 1.0), roughness=0.32, metallic=0.78)
    terracotta = make_pbr_mat("Dogtown_Terracotta_Mat", base_color=(0.64, 0.26, 0.14, 1.0), roughness=0.85)

    print("2/4 Building 3D meshes (kidney pool, skateable backyard objects, ranch house, fences, palms, 1975 props)...")
    build_terrain_mesh(pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat, conc_actual_lin)
    build_pool_tiles_and_coping(tile_mat, coping_mat)
    build_pool_hardware([fiberglass_white, chrome_mat, dark_grip_mat, drain_mat])
    build_skateable_object_details([cinderblock_mat, wood_surf_mat, brick_surf_mat, coping_mat])
    build_ranch_house_and_fences([stucco_mat, cedar_mat, roof_mat, glass_glow_mat, alum_frame_mat, fence_redwood_mat, bulb_glow_mat])
    build_socal_greenery(bark_mat, frond_mat, boug_leaf_mat, boug_flower_mat)
    build_backyard_props([bbq_black, chrome_mat, hose_green, white_plastic, umb_orange, umb_cream, board_yellow, flamingo_pink, boombox_silver, terracotta])

    print("3/4 Exporting & verifying dogtown_pool_lidar.json...")
    export_and_verify_lidar_json()

    print("4/4 Exporting dogtown_pool_game.glb...")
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
