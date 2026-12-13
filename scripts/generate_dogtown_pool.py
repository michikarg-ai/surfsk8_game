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

    # 2. Skateable Object #1: Crisp Planar Wooden Porch Roll-In Ramp (NE patio: x in [3.4, 9.4], z in [-18.6, -9.4])
    # Pure linear planar incline from y=0.0m at z=-9.4 up to y=1.08m at z=-16.2, flat porch deck to z=-18.6
    porch_z_in = (z <= -9.4) & (z >= -18.6)
    porch_lin = 1.08 * np.clip((-9.4 - z) / 6.8, 0.0, 1.0)
    porch_main = np.abs(x - 6.4) <= 2.20
    porch_ledge = (np.abs(x - 6.4) > 2.20) & (np.abs(x - 6.4) <= 3.00)
    porch_y = np.where(porch_z_in & porch_main, porch_lin, np.where(porch_z_in & porch_ledge, 0.5 * porch_lin, 0.0))
    porch_mask = (porch_z_in & (np.abs(x - 6.4) <= 3.00)).astype(np.float64)

    # 3. Skateable Object #2: Crisp Planar DIY Plywood Kicker on Cinderblocks (NW deck: (-12.4, -10.2), rot -22 deg)
    kx = x - (-12.4)
    kz = z - (-10.2)
    kang = math.radians(-22.0)
    ck, sk = math.cos(kang), math.sin(kang)
    ku = kx * ck + kz * sk   # +ku = down ramp toward SE (+2.10 -> -1.10), -ku = high back
    kv = -kx * sk + kz * ck  # lateral width
    kicker_lin = 0.72 * np.clip((2.10 - ku) / 3.20, 0.0, 1.0)
    kicker_main = (ku <= 2.10) & (ku >= -1.45) & (np.abs(kv) <= 1.35)
    kicker_step = (ku <= 2.10) & (ku >= -2.07) & (np.abs(kv) <= 1.97) & (~kicker_main)
    kicker_y = np.where(kicker_main, kicker_lin, np.where(kicker_step, 0.5 * kicker_lin, 0.0))
    kicker_mask = (kicker_main | kicker_step).astype(np.float64)

    # 4. Skateable Object #3: Crisp Planar Redwood Picnic Table (North-Central patio: (-3.2, -12.6))
    # Flat rectangular tabletop (+0.72m) flanked by flat rectangular side benches & end steps (+0.36m)
    ptx = x - (-3.2)
    ptz = z - (-12.6)
    pt_table = (np.abs(ptx) <= 1.60) & (np.abs(ptz) <= 0.55)
    pt_bench = (np.abs(ptx) <= 2.15) & (np.abs(ptz) <= 1.25) & (~pt_table)
    picnic_y = np.where(pt_table, 0.72, np.where(pt_bench, 0.36, 0.0))
    picnic_mask = (pt_table | pt_bench).astype(np.float64)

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

    # 7. Skateable Object #5b: Crisp Planar Plywood Wall-Bank against East Fence (x in [15.4, 20.6], z in [2.55, 10.25])
    eb_x_in = (x >= 15.4) & (x <= 20.6)
    eb_lin = 0.98 * np.clip((x - 15.4) / 4.2, 0.0, 1.0)
    eb_main = np.abs(z - 6.4) <= 3.20
    eb_ledge = (np.abs(z - 6.4) > 3.20) & (np.abs(z - 6.4) <= 3.85)
    east_bank_y = np.where(eb_x_in & eb_main, eb_lin, np.where(eb_x_in & eb_ledge, 0.5 * eb_lin, 0.0))
    east_bank_mask = (eb_x_in & (np.abs(z - 6.4) <= 3.85)).astype(np.float64)

    wood_footprint = np.maximum.reduce([porch_mask, kicker_mask, picnic_mask, east_bank_mask])

    # Combine all elevated backyard objects cleanly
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
        "wood_footprint": wood_footprint,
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
    """
    Exact Pacifica photorealistic Southern California Washingtonia robusta fan-palm PBR textures:
      1. Bark Albedo + Normal (512x1024) + Roughness (256x512):
         Sun-bleached silvery-tan / weathered driftwood-grey trunk with horizontal growth-ring scars
         on lower/mid trunk and criss-crossed diamond leaf-base scars below the petticoat.
      2. Thatch Skirt RGBA (512x512) + Normal (512x512):
         Multi-layered shaggy dried dead-fan ribbons in weathered driftwood-grey & straw-brown.
      3. Palmate Fan-Frond RGBA (1024x1024) + Normal (1024x1024) + Roughness (512x512):
         Slender thorny petiole -> triangular hastula -> 52 sharply V-pleated costapalmate
         leaflets across a ~260 deg fan with split drooping tips, dried-tan tip browning,
         fine longitudinal veins, and delicate hanging Washingtonia marginal threads.
    """
    # --- 1. Sun-Bleached Ringed & Diamond-Scarred Palm Bark (512x1024 + 256x512 Roughness) ---
    bw, bh = 512, 1024
    yy, xx = np.mgrid[0:bh, 0:bw].astype(np.float32)
    bu = (xx + 0.5) / bw
    bv = 1.0 - (yy + 0.5) / bh

    n_macro = periodic_fbm(bh, bw, base_freq=6, octaves=4, seed=702)
    n_mid = periodic_fbm(bh, bw, base_freq=24, octaves=4, seed=701)
    n_fine = periodic_fbm(bh, bw, base_freq=96, octaves=3, seed=705)

    ring_phase = bv * 68.0 + 0.35 * n_macro + 0.14 * np.sin(bu * math.tau * 2.0) + 0.08 * n_mid
    ring_frac = np.mod(ring_phase, 1.0)
    rings = np.sin(ring_phase * math.tau)
    ring_scar = np.exp(-((ring_frac - 0.5) / 0.13) ** 2)
    ring_lip = np.exp(-((ring_frac - 0.36) / 0.10) ** 2)

    root_mask = 1.0 - smoothstep5((bv - 0.025) / 0.10)
    fibers = np.sin(bu * math.tau * 44.0 + 2.8 * n_mid + 0.8 * n_fine)
    root_fissures = np.clip(-np.sin(bu * math.tau * 28.0 + 3.2 * n_macro), 0.0, 1.0) * root_mask

    diamond_mask = smoothstep5((bv - 0.78) / 0.07)
    d1 = np.abs(np.mod(bu * 9.0 + bv * 48.0 + 0.18 * n_mid, 1.0) - 0.5) * 2.0
    d2 = np.abs(np.mod(bu * 9.0 - bv * 48.0 + 0.18 * n_mid, 1.0) - 0.5) * 2.0
    diamond_ridge = np.exp(-((np.minimum(d1, d2)) / 0.22) ** 2)
    diamond_pocket = np.clip(np.minimum(d1, d2) - 0.35, 0.0, 0.65)

    h_bark = (
        (0.32 * rings + 0.28 * ring_lip - 0.52 * ring_scar + 0.22 * fibers + 0.18 * n_mid) * (1.0 - 0.65 * diamond_mask)
        + (0.65 * diamond_ridge - 0.45 * diamond_pocket + 0.16 * n_fine) * diamond_mask
        - 0.65 * root_fissures
        + 0.10 * n_fine
    )

    sun_bleach = 0.05 * np.sin(bu * math.tau + 0.4) + 0.04 * n_macro
    sand_dust = np.exp(-(bv / 0.042) ** 2)
    crevice = np.clip(0.55 * ring_scar * (1.0 - 0.6 * diamond_mask) + 0.50 * diamond_pocket * diamond_mask + 0.55 * root_fissures, 0.0, 1.0)

    bark_r = 0.68 + sun_bleach + 0.04 * ring_lip + 0.03 * fibers + 0.04 * diamond_ridge * diamond_mask - 0.17 * crevice + 0.09 * sand_dust
    bark_g = 0.64 + sun_bleach + 0.038 * ring_lip + 0.025 * fibers + 0.03 * diamond_ridge * diamond_mask - 0.16 * crevice + 0.05 * sand_dust
    bark_b = 0.58 + sun_bleach * 0.9 + 0.032 * ring_lip + 0.02 * fibers + 0.02 * diamond_ridge * diamond_mask - 0.15 * crevice - 0.01 * sand_dust

    bark_albedo = np.clip(np.stack([bark_r, bark_g, bark_b], axis=-1), 0.0, 1.0).astype(np.float32)
    bark_normal = height_to_normal(h_bark, strength=2.8, periodic=True)
    bark_rough_val = np.clip(0.79 + 0.15 * crevice + 0.05 * n_mid - 0.04 * ring_lip, 0.72, 0.96)
    bark_rough_small = bark_rough_val[::2, ::2]
    bark_rough = np.repeat(bark_rough_small[:, :, None], 3, axis=-1).astype(np.float32)

    # --- 2. Multi-Layered Shaggy Dried-Frond Petticoat Thatch (512x512 RGBA + Normal) ---
    ts = 512
    tyy, txx = np.mgrid[0:ts, 0:ts].astype(np.float32)
    tu = (txx + 0.5) / ts
    tv = (tyy + 0.5) / ts

    thatch_noise = periodic_fbm(ts, ts, base_freq=16, octaves=4, seed=703)
    thatch_fine = periodic_fbm(ts, ts, base_freq=64, octaves=3, seed=706)

    strip_phase = tu * 24.0 + 0.16 * np.sin(tv * 7.5 + tu * math.tau) + 0.24 * thatch_noise
    strip_id = np.floor(strip_phase)
    strip_f = np.abs(strip_phase - strip_id - 0.5) * 2.0
    strip_hash = np.sin(strip_id * 19.31 + 0.5) * 0.5 + 0.5
    strip_len = 0.62 + 0.35 * strip_hash
    taper = np.clip(1.0 - smoothstep5((tv - 0.28) / 0.60) * 0.78, 0.08, 1.0)
    in_coarse = (strip_f < taper) & (tv < strip_len)

    fine_phase = tu * 56.0 + 0.22 * thatch_noise + 0.08 * thatch_fine
    fine_id = np.floor(fine_phase)
    fine_f = np.abs(fine_phase - fine_id - 0.5) * 2.0
    fine_hash = np.sin(fine_id * 37.17 + 1.3) * 0.5 + 0.5
    fine_len = 0.68 + 0.30 * fine_hash
    in_fine = (fine_f < (0.62 * (1.0 - 0.55 * tv))) & (tv < fine_len)

    in_collar = tv < (0.20 + 0.06 * thatch_noise)
    alpha_th = np.where(in_collar | in_coarse | in_fine, 1.0, 0.0).astype(np.float32)

    pleat_rib = 0.5 + 0.5 * np.cos(strip_f * math.pi * 4.0)
    weathered = smoothstep5((tv - 0.32) / 0.56) * (0.45 + 0.55 * strip_hash)
    th_lum = (0.62 + 0.08 * thatch_noise + 0.04 * thatch_fine - 0.14 * strip_f + 0.06 * pleat_rib) * 0.84
    th_r = th_lum * (1.07 - 0.09 * weathered) + 0.05 * (1.0 - tv)
    th_g = th_lum * (0.89 - 0.01 * weathered) + 0.025 * (1.0 - tv)
    th_b = th_lum * (0.60 + 0.18 * weathered)

    th_rgb = np.stack([np.clip(th_r, 0, 1), np.clip(th_g, 0, 1), np.clip(th_b, 0, 1)], axis=-1)
    th_rgb = np.where(alpha_th[:, :, None] > 0.5, th_rgb, 0.0)
    th_rgba = np.concatenate([th_rgb, alpha_th[:, :, None]], axis=-1).astype(np.float32)
    th_rgba = dilate_alpha_rgb(th_rgba, iterations=6)

    h_thatch = (0.55 * (1.0 - strip_f) + 0.25 * pleat_rib + 0.20 * thatch_fine) * alpha_th
    th_normal = height_to_normal(h_thatch, strength=2.6, periodic=True)

    # --- 3. 1024x1024 Photorealistic Palmate Fan-Frond Suite (RGBA + Normal + 512 Roughness) ---
    fs = 1024
    fyy, fxx = np.mgrid[0:fs, 0:fs].astype(np.float32)
    px = (fxx + 0.5) / fs - 0.5
    py = 1.0 - (fyy + 0.5) / fs

    hastula_y = 0.28
    dx = px
    dy = py - hastula_y
    r = np.hypot(dx, dy)
    theta = np.arctan2(dx, dy)

    pet_t = np.clip(py / hastula_y, 0.0, 1.0)
    pet_half_w = 0.028 * (1.0 - 0.36 * pet_t)
    thorn_wave = np.clip(np.sin((py - 0.025) * 145.0 - np.abs(dx) * 40.0), 0.0, 1.0) ** 10
    thorn = 0.014 * thorn_wave * (py > 0.03) * (py < hastula_y - 0.025)
    in_petiole = (py <= hastula_y + 0.015) & (np.abs(dx) <= (pet_half_w + thorn))
    in_thorn = (py <= hastula_y - 0.02) & (np.abs(dx) > pet_half_w) & (np.abs(dx) <= (pet_half_w + thorn))

    hast_t = np.clip((py - (hastula_y - 0.03)) / 0.095, 0.0, 1.0)
    hast_half_w = np.where(hast_t < 0.55, 0.018 + 0.042 * (hast_t / 0.55), 0.060 * (1.0 - (hast_t - 0.55) / 0.45))
    in_hastula = (py >= hastula_y - 0.03) & (py <= hastula_y + 0.065) & (np.abs(dx) <= hast_half_w)

    max_ang = math.radians(130.0)
    n_rays = 52.0
    theta_curved = theta + 0.016 * np.sin(theta * 2.2) * np.clip(r / 0.55, 0.0, 1.0) ** 1.6
    ang_norm = (theta_curved + max_ang) / (2.0 * max_ang)
    ray_pos = ang_norm * n_rays
    ray_idx = np.floor(ray_pos)
    ray_frac = np.abs(ray_pos - ray_idx - 0.5) * 2.0

    ray_hash = np.sin(ray_idx * 41.23 + 1.7) * 0.5 + 0.5
    ray_hash2 = np.cos(ray_idx * 73.19 + 0.4) * 0.5 + 0.5

    ang_ratio = np.abs(theta) / max_ang
    r_base_env = 0.67 - 0.22 * (ang_ratio ** 1.15) - 0.13 * (ang_ratio ** 2.4)
    r_env = r_base_env * (0.87 + 0.13 * ray_hash + 0.03 * np.sin(ray_idx * 9.7))
    r_norm = r / np.maximum(0.03, r_env)

    split_t = np.clip((r_norm - 0.34) / 0.66, 0.0, 1.0)
    tip_taper = np.clip((1.0 - r_norm) / 0.06, 0.0, 1.0)
    leaflet_half_w = (1.0 - (split_t ** 0.84) * 0.88) * (0.25 + 0.75 * tip_taper)
    clear_of_pet = (dy > -0.02) | (np.abs(dx) > pet_half_w + 0.025)
    in_blade = (
        (np.abs(theta) <= max_ang)
        & (r >= 0.008)
        & (r_norm <= 1.0)
        & (ray_frac <= leaflet_half_w)
        & clear_of_pet
    )

    thread_ang_off = 0.045 * np.sin(r * 36.0 + ray_idx * 2.7)
    thread_dist = np.abs((ray_frac - leaflet_half_w) - thread_ang_off * 0.45)
    has_thread = (np.sin(ray_idx * 17.9 + 0.8) > 0.10)
    in_thread = (
        has_thread
        & (np.abs(theta) <= max_ang * 0.90)
        & (r_norm >= 0.34)
        & (r_norm <= 0.56)
        & (thread_dist < 0.095)
        & (~in_blade)
        & clear_of_pet
    )

    alpha_frond = np.where(in_petiole | in_hastula | in_blade | in_thread, 1.0, 0.0).astype(np.float32)

    pleat_v = 1.0 - (ray_frac ** 0.88)
    midrib = np.exp(-(ray_frac / 0.14) ** 2)
    veins = 0.5 + 0.5 * np.cos(ray_frac * math.pi * 10.0)
    n_leaf = periodic_fbm(fs, fs, base_freq=8, octaves=3, seed=704)

    core_dark = np.exp(-(r_norm / 0.25) ** 2) * 0.12
    tip_brown = smoothstep5((r_norm - 0.78) / 0.22) * (0.45 + 0.55 * ray_hash2)

    # Calibrated Pacifica coastal olive palette (matches Pacifica_Palm_Fronds + 0x4b5944 tint)
    b_r = 0.50 + 0.18 * pleat_v + 0.06 * midrib + 0.03 * n_leaf + 0.025 * ray_hash - core_dark * 0.8
    b_g = 0.55 + 0.15 * pleat_v + 0.05 * midrib + 0.03 * n_leaf + 0.025 * ray_hash - core_dark * 0.5
    b_b = 0.25 + 0.08 * pleat_v + 0.02 * midrib + 0.015 * n_leaf - core_dark * 0.4

    b_r = b_r * (1.0 - 0.50 * tip_brown) + 0.70 * (0.50 * tip_brown)
    b_g = b_g * (1.0 - 0.52 * tip_brown) + 0.57 * (0.52 * tip_brown)
    b_b = b_b * (1.0 - 0.50 * tip_brown) + 0.32 * (0.50 * tip_brown)

    pet_profile = np.sqrt(np.clip(1.0 - (np.abs(dx) / np.maximum(1e-4, pet_half_w)) ** 2, 0.0, 1.0))
    pet_fib = 0.03 * np.sin(dx * 520.0 + 4.0 * n_leaf)
    p_r = 0.50 + 0.10 * pet_profile + pet_fib
    p_g = 0.44 + 0.08 * pet_profile + pet_fib
    p_b = 0.26 + 0.05 * pet_profile + pet_fib

    is_stalk = in_petiole | in_hastula
    fr_r = np.where(is_stalk, p_r, b_r)
    fr_g = np.where(is_stalk, p_g, b_g)
    fr_b = np.where(is_stalk, p_b, b_b)

    fr_r = np.where(in_thorn, 0.38, fr_r)
    fr_g = np.where(in_thorn, 0.25, fr_g)
    fr_b = np.where(in_thorn, 0.14, fr_b)
    fr_r = np.where(in_thread, 0.72, fr_r)
    fr_g = np.where(in_thread, 0.63, fr_g)
    fr_b = np.where(in_thread, 0.42, fr_b)

    # Apply Pacifica's coastal olive calibration (0x4b5944 -> sRGB [0.46, 0.54, 0.42] linear-balanced)
    # directly into the texture so Dogtown palms match Pacifica's exact coastal olive tone!
    fr_r = fr_r * 0.52
    fr_g = fr_g * 0.58
    fr_b = fr_b * 0.46

    fr_rgb = np.stack([np.clip(fr_r, 0, 1), np.clip(fr_g, 0, 1), np.clip(fr_b, 0, 1)], axis=-1)
    fr_rgb = np.where(alpha_frond[:, :, None] > 0.5, fr_rgb, 0.0)
    frond_rgba = np.concatenate([fr_rgb, alpha_frond[:, :, None]], axis=-1).astype(np.float32)
    frond_rgba = dilate_alpha_rgb(frond_rgba, iterations=8)

    h_frond = (
        (0.84 * pleat_v + 0.18 * midrib + 0.09 * veins + 0.04 * n_leaf) * in_blade
        + (0.55 * pet_profile + 0.10 * n_leaf) * is_stalk
        + 0.25 * in_thread
    )
    frond_normal = height_to_normal(h_frond, strength=3.2, periodic=False)

    rough_full = (
        (0.46 - 0.10 * pleat_v + 0.05 * (1.0 - pleat_v) + 0.32 * tip_brown) * in_blade
        + 0.76 * is_stalk
        + 0.82 * in_thread
        + 0.52 * (1.0 - alpha_frond)
    )
    rough_512 = np.clip(rough_full[::2, ::2], 0.32, 0.90)
    frond_rough = np.repeat(rough_512[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Dogtown_PalmBark_Albedo", bark_albedo, non_color=False),
        numpy_to_blender_image("Dogtown_PalmBark_Normal", bark_normal, non_color=True),
        numpy_to_blender_image("Dogtown_PalmBark_Roughness", bark_rough, non_color=True),
        numpy_to_blender_image("Dogtown_PalmThatch_RGBA", th_rgba, non_color=False),
        numpy_to_blender_image("Dogtown_PalmThatch_Normal", th_normal, non_color=True),
        numpy_to_blender_image("Dogtown_PalmFrond_RGBA", frond_rgba, non_color=False),
        numpy_to_blender_image("Dogtown_PalmFrond_Normal", frond_normal, non_color=True),
        numpy_to_blender_image("Dogtown_PalmFrond_Roughness", frond_rough, non_color=True),
    )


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
    subsurface_weight=0.0,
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
    if subsurface_weight > 0.0 and "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = subsurface_weight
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

    # Create faces with per-zone material assignment (omitting quads touching crisp wooden structures)
    inv_lx = 1.0 / (LIDAR_MAX_X - LIDAR_MIN_X)
    inv_lz = 1.0 / (LIDAR_MAX_Z - LIDAR_MIN_Z)
    wood_fp = info["wood_footprint"]

    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            # Skip terrain quads overlapping the 4 crisp straight 3D wooden structures so
            # zero curved terrain mounds ever protrude around the wooden ramps or picnic table
            if (
                wood_fp[iz, ix] > 0.5
                or wood_fp[iz + 1, ix] > 0.5
                or wood_fp[iz + 1, ix + 1] > 0.5
                or wood_fp[iz, ix + 1] > 0.5
            ):
                continue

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
            if dy_c > 0.25:
                f.material_index = 4  # Grass apron outside fence
            elif dp_c < 0.05:
                f.material_index = 0  # Sun-bleached turquoise pool plaster
            elif float(info["bank_mask"][iz, ix]) > 0.55 and float(info["bank_y"][iz, ix]) > 0.65:
                f.material_index = 3  # Upper brick planter retaining lip
            else:
                f.material_index = 1  # Warm sun-bleached California patio slab

            corners = [(iz, ix), (iz + 1, ix), (iz + 1, ix + 1), (iz, ix + 1)]
            for lp, (cz_i, cx_i) in zip(f.loops, corners):
                tx = float(xx[cz_i, cx_i])
                tz = float(zz[cz_i, cx_i])
                # 3.0m repeat for concrete tiles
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

    # Remove orphaned interior vertices so only crisp concrete/pool/lawn vertices remain
    for v in list(bm.verts):
        if not v.link_faces:
            bm.verts.remove(v)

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
def _add_planar_wedge(bm, uv_layer, p00, p10, p11, p01, y00, y10, y11, y01, y_base=0.0, mat_idx=1, uv_scale=0.55):
    """
    Creates a crisp, straight, planar 6-sided wooden ramp/wedge prism in Blender coords
    from 4 Three.js (tx, tz) footprint corners (CCW in Three.js XZ) and their exact top Y heights.
    """
    pts_xz = [p00, p10, p11, p01]
    ys_top = [y00, y10, y11, y01]
    bot_v = [bm.verts.new((px, -pz, y_base)) for (px, pz) in pts_xz]
    top_v = [bm.verts.new((px, -pz, yt)) for (px, pz), yt in zip(pts_xz, ys_top)]

    # Top planar deck (guaranteed +Z up normal in Blender)
    f_top = bm.faces.new((top_v[0], top_v[1], top_v[2], top_v[3]))
    f_top.normal_update()
    if f_top.normal.z < 0.0:
        f_top.normal_flip()
    f_top.material_index = mat_idx
    f_top.smooth = False
    # Align straight plank UVs along the local ramp axes (u along p00->p10, v along p00->p01)
    edge_u = Vector((p10[0] - p00[0], -(p10[1] - p00[1]), 0.0))
    edge_v = Vector((p01[0] - p00[0], -(p01[1] - p00[1]), 0.0))
    len_u = max(1e-4, edge_u.length)
    len_v = max(1e-4, edge_v.length)
    dir_u = edge_u / len_u
    dir_v = edge_v / len_v
    orig = Vector((p00[0], -p00[1], 0.0))
    for lp in f_top.loops:
        d = lp.vert.co - orig
        lp[uv_layer].uv = (d.dot(dir_u) * uv_scale, d.dot(dir_v) * uv_scale)

    # Vertical side walls (guaranteed outward-pointing normals away from prism center)
    cx_w = sum(p[0] for p in pts_xz) * 0.25
    cy_w = -sum(p[1] for p in pts_xz) * 0.25
    center_xy = Vector((cx_w, cy_w, 0.0))
    for i in range(4):
        j = (i + 1) % 4
        if ys_top[i] <= y_base + 1e-4 and ys_top[j] <= y_base + 1e-4:
            continue
        if ys_top[i] <= y_base + 1e-4:
            f_s = bm.faces.new((bot_v[i], bot_v[j], top_v[j]))
        elif ys_top[j] <= y_base + 1e-4:
            f_s = bm.faces.new((bot_v[i], bot_v[j], top_v[i]))
        else:
            f_s = bm.faces.new((bot_v[i], bot_v[j], top_v[j], top_v[i]))
        f_s.normal_update()
        fc = f_s.calc_center_median()
        out_dir = Vector((fc.x - center_xy.x, fc.y - center_xy.y, 0.0))
        if f_s.normal.dot(out_dir) < 0.0:
            f_s.normal_flip()
        f_s.material_index = mat_idx
        f_s.smooth = False
        for lp in f_s.loops:
            lp[uv_layer].uv = ((lp.vert.co.x + lp.vert.co.y) * uv_scale, lp.vert.co.z * uv_scale)


def _add_flat_concrete_pad(bm, uv_layer, uv_macro, col_layer, cx, cz, sx, sz, rot_y=0.0, mat_idx=5, conc_col=(0.82, 0.76, 0.68, 1.0)):
    """Places a strictly flat y=0.000 concrete patio slab under a wooden structure to seal the terrain hole."""
    hx, hz = sx * 0.5, sz * 0.5
    ca, sa = math.cos(rot_y), math.sin(rot_y)
    corners_local = [(-hx, -hz), (hx, -hz), (hx, hz), (-hx, hz)]
    verts = []
    inv_lx = 1.0 / (LIDAR_MAX_X - LIDAR_MIN_X)
    inv_lz = 1.0 / (LIDAR_MAX_Z - LIDAR_MIN_Z)
    for lx, lz in corners_local:
        tx = cx + lx * ca - lz * sa
        tz = cz + lx * sa + lz * ca
        verts.append((bm.verts.new((tx, -tz, 0.0)), tx, tz))
    # Winding for +Z normal in Blender
    f = bm.faces.new((verts[0][0], verts[3][0], verts[2][0], verts[1][0]))
    f.material_index = mat_idx
    f.smooth = False
    for lp, (_, tx, tz) in zip(f.loops, [verts[0], verts[3], verts[2], verts[1]]):
        lp[uv_layer].uv = (tx / 3.0, -tz / 3.0)
        lp[uv_macro].uv = ((tx - LIDAR_MIN_X) * inv_lx, 1.0 - (tz - LIDAR_MIN_Z) * inv_lz)
        lp[col_layer] = conc_col


def build_skateable_object_details(mats, conc_actual_lin):
    """
    Builds ALL 4 skateable wooden backyard structures with 100% CRISP, STRAIGHT, PLANAR
    carpentry geometry (flat concrete ground underneath, straight plywood/redwood decks,
    straight vertical side walls, 2x4 timber framing, cinderblock supports, metal transition
    plates) matching `evaluate_surface_height(x, z)` to < 1 mm, plus the South brick planter wall.
    mats: [cinderblock_mat, redwood_mat, brick_mat, coping_mat, steel_plate_mat, patio_mat, dark_timber_mat]
    """
    mesh = bpy.data.meshes.new("Dogtown_Skateable_Details")
    obj = bpy.data.objects.new("Dogtown_Skateable_Details", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    uv_macro = bm.loops.layers.uv.new("UVMacro")
    col_layer = bm.loops.layers.color.new("Color")

    patio_lin = srgb_to_linear(np.array([0.78, 0.72, 0.64])) / conc_actual_lin
    patio_col = (float(patio_lin[0]), float(patio_lin[1]), float(patio_lin[2]), 1.0)

    # --- 1. Crisp Planar Wooden Porch Roll-In Ramp (x in [3.4, 9.4], z in [-18.2, -9.4]) ---
    _add_flat_concrete_pad(bm, uv_layer, uv_macro, col_layer, 6.4, -13.8, 6.8, 9.6, mat_idx=5, conc_col=patio_col)
    # Main straight planar ramp incline (x in [4.2, 8.6], z from -9.4 (y=0) to -16.2 (y=1.08))
    _add_planar_wedge(
        bm, uv_layer,
        (4.2, -9.4), (8.6, -9.4), (8.6, -16.2), (4.2, -16.2),
        0.0, 0.0, 1.08, 1.08, y_base=0.0, mat_idx=1, uv_scale=0.55,
    )
    # Flat upper ranch porch deck (x in [4.2, 8.6], z in [-18.2, -16.2], y=1.08)
    add_box_uv(bm, uv_layer, (6.4, 0.54, -17.2), (4.4, 1.08, 2.0), mat_idx=1, uv_scale=0.55)
    # Stepped crisp straight side ledges (x in [3.4, 4.2] & [8.6, 9.4], half-height 0 -> 0.54m)
    for x0, x1 in [(3.4, 4.2), (8.6, 9.4)]:
        _add_planar_wedge(
            bm, uv_layer,
            (x0, -9.4), (x1, -9.4), (x1, -16.2), (x0, -16.2),
            0.0, 0.0, 0.54, 0.54, y_base=0.0, mat_idx=6, uv_scale=0.55,
        )
        add_box_uv(bm, uv_layer, (0.5 * (x0 + x1), 0.27, -17.2), (x1 - x0, 0.54, 2.0), mat_idx=6, uv_scale=0.55)
    # Steel bottom roll-on transition plate at z=-9.4
    add_box_uv(bm, uv_layer, (6.4, 0.008, -9.42), (4.4, 0.012, 0.26), mat_idx=4)
    # Steel top coping pipe at z=-16.2
    add_cyl_uv(bm, uv_layer, (6.4, 1.08, -16.2), 0.028, 4.42, segments=12, axis="X", mat_idx=4)

    # --- 2. Crisp Planar DIY Plywood Kicker on Cinderblocks (-12.4, -10.2, rot -22 deg) ---
    kx0, kz0 = -12.4, -10.2
    kang = math.radians(-22.0)
    ck, sk = math.cos(kang), math.sin(kang)

    def k_world(ku_v, kv_v):
        return (kx0 + ku_v * ck - kv_v * sk, kz0 + ku_v * sk + kv_v * ck)

    _add_flat_concrete_pad(bm, uv_layer, uv_macro, col_layer, kx0, kz0, 5.4, 4.9, rot_y=kang, mat_idx=5, conc_col=patio_col)
    # Main straight planar DIY plywood ramp (ku: +2.10 -> -1.10, |kv| <= 1.35, y: 0 -> 0.72)
    _add_planar_wedge(
        bm, uv_layer,
        k_world(2.10, -1.35), k_world(2.10, 1.35), k_world(-1.10, 1.35), k_world(-1.10, -1.35),
        0.0, 0.0, 0.72, 0.72, y_base=0.0, mat_idx=1, uv_scale=0.60,
    )
    # Crisp flat top launch deck (ku: -1.10 -> -1.45, |kv| <= 1.35, y = 0.72, thick 0.06m plywood + 2x4s)
    _add_planar_wedge(
        bm, uv_layer,
        k_world(-1.10, -1.35), k_world(-1.10, 1.35), k_world(-1.45, 1.35), k_world(-1.45, -1.35),
        0.72, 0.72, 0.72, 0.72, y_base=0.62, mat_idx=1, uv_scale=0.60,
    )
    # Straight side framing curb boxes (|kv| in [1.35, 1.97], half-height 0 -> 0.36m)
    for kv_a, kv_b in [(-1.97, -1.35), (1.35, 1.97)]:
        _add_planar_wedge(
            bm, uv_layer,
            k_world(2.10, kv_a), k_world(2.10, kv_b), k_world(-1.10, kv_b), k_world(-1.10, kv_a),
            0.0, 0.0, 0.36, 0.36, y_base=0.0, mat_idx=6, uv_scale=0.60,
        )
        _add_planar_wedge(
            bm, uv_layer,
            k_world(-1.10, kv_a), k_world(-1.10, kv_b), k_world(-2.07, kv_b), k_world(-2.07, kv_a),
            0.36, 0.36, 0.36, 0.36, y_base=0.0, mat_idx=6, uv_scale=0.60,
        )
    # Rear cinderblock & timber step platform (ku in [-2.07, -1.45], |kv| <= 1.35, y = 0.36)
    _add_planar_wedge(
        bm, uv_layer,
        k_world(-1.45, -1.35), k_world(-1.45, 1.35), k_world(-2.07, 1.35), k_world(-2.07, -1.35),
        0.36, 0.36, 0.36, 0.36, y_base=0.0, mat_idx=0, uv_scale=0.80,
    )
    # Stacked grey cinderblocks visibly propping up the high back of the DIY kicker!
    for kv_off in (-1.05, 0.0, 1.05):
        wx, wz = k_world(-1.32, kv_off)
        for stack in range(3):
            add_box_uv(bm, uv_layer, (wx, 0.11 + stack * 0.21, wz), (0.38, 0.19, 0.22), mat_idx=0, rot_y=-kang)
    # Metal roll-on lip plate at front of kicker (ku = 2.10)
    mx, mz = k_world(2.10, 0.0)
    add_box_uv(bm, uv_layer, (mx, 0.007, mz), (0.24, 0.010, 2.72), mat_idx=4, rot_y=-kang)
    # Steel launch coping pipe at top crest (ku = -1.10)
    cx_k, cz_k = k_world(-1.10, 0.0)
    add_cyl_uv(bm, uv_layer, (cx_k, 0.72, cz_k), 0.025, 2.72, segments=12, axis="Z", mat_idx=4, rot_y=-kang)

    # --- 3. Crisp Straight Redwood Picnic Table (-3.2, -12.6) ---
    px0, pz0 = -3.2, -12.6
    _add_flat_concrete_pad(bm, uv_layer, uv_macro, col_layer, px0, pz0, 5.2, 3.4, mat_idx=5, conc_col=patio_col)
    # Crisp flat rectangular tabletop: 5 parallel straight redwood planks at exact y = 0.72m!
    # Tabletop covers x in [-4.80, -1.60] (3.20m), z in [-13.15, -12.05] (1.10m)
    for pi in range(5):
        plank_z = pz0 - 0.44 + pi * 0.22
        add_box_uv(bm, uv_layer, (px0, 0.695, plank_z), (3.20, 0.050, 0.202), mat_idx=1, uv_scale=0.65)
    # Two straight flat side benches at exact y = 0.36m (2 planks each, North & South sides, 4.30m long)
    for side_sign in (-1.0, 1.0):
        bench_cz = pz0 + side_sign * 0.90
        for bp in (-0.16, 0.16):
            add_box_uv(bm, uv_layer, (px0, 0.335, bench_cz + bp), (4.30, 0.050, 0.305), mat_idx=1, uv_scale=0.65)
    # Straight wooden end-step planks connecting the benches cleanly at x = px0 +- 1.875 (y = 0.36m)
    for end_sign in (-1.0, 1.0):
        add_box_uv(bm, uv_layer, (px0 + end_sign * 1.875, 0.335, pz0), (0.55, 0.050, 1.12), mat_idx=6, uv_scale=0.65)
    # Crisp angled A-frame 2x4 redwood legs + horizontal seat cross-beams + center stretcher!
    for leg_x in (px0 - 1.28, px0 + 1.28):
        # Horizontal bench support cross-beam under benches
        add_box_uv(bm, uv_layer, (leg_x, 0.285, pz0), (0.10, 0.09, 2.38), mat_idx=6, uv_scale=0.65)
        # Under-tabletop apron cleat
        add_box_uv(bm, uv_layer, (leg_x, 0.64, pz0), (0.10, 0.09, 1.02), mat_idx=6, uv_scale=0.65)
        # Left & right angled A-frame legs (slanted outward from tabletop down to flat concrete)
        add_box_uv(bm, uv_layer, (leg_x, 0.34, pz0 - 0.48), (0.10, 0.74, 0.10), mat_idx=6, rot_x=0.40)
        add_box_uv(bm, uv_layer, (leg_x, 0.34, pz0 + 0.48), (0.10, 0.74, 0.10), mat_idx=6, rot_x=-0.40)
    # Longitudinal center stability stretcher
    add_box_uv(bm, uv_layer, (px0, 0.28, pz0), (2.60, 0.08, 0.08), mat_idx=6, uv_scale=0.65)

    # --- 4. Crisp Planar Plywood Wall-Bank against East Fence (x in [15.4, 20.4], z in [2.6, 10.2]) ---
    _add_flat_concrete_pad(bm, uv_layer, uv_macro, col_layer, 17.9, 6.4, 5.6, 8.4, mat_idx=5, conc_col=patio_col)
    # Main straight planar ramp incline (x: 15.4 (y=0) -> 19.6 (y=0.98), z in [3.2, 9.6])
    _add_planar_wedge(
        bm, uv_layer,
        (15.4, 9.6), (15.4, 3.2), (19.6, 3.2), (19.6, 9.6),
        0.0, 0.0, 0.98, 0.98, y_base=0.0, mat_idx=1, uv_scale=0.55,
    )
    # Flat upper wall-bank deck against East fence (x in [19.6, 20.4], z in [3.2, 9.6], y = 0.98)
    add_box_uv(bm, uv_layer, (20.0, 0.49, 6.4), (0.80, 0.98, 6.4), mat_idx=1, uv_scale=0.55)
    # Crisp half-height straight wooden end-ledges (z in [2.55, 3.20] and [9.60, 10.25])
    for z0, z1 in [(2.55, 3.20), (9.60, 10.25)]:
        _add_planar_wedge(
            bm, uv_layer,
            (15.4, z1), (15.4, z0), (19.6, z0), (19.6, z1),
            0.0, 0.0, 0.49, 0.49, y_base=0.0, mat_idx=6, uv_scale=0.55,
        )
        add_box_uv(bm, uv_layer, (20.0, 0.245, 0.5 * (z0 + z1)), (0.80, 0.49, z1 - z0), mat_idx=6, uv_scale=0.55)
    # Steel bottom roll-on plate at x=15.4 & top steel coping pipe at x=19.6
    add_box_uv(bm, uv_layer, (15.42, 0.008, 6.4), (0.24, 0.012, 6.42), mat_idx=4)
    add_cyl_uv(bm, uv_layer, (19.6, 0.98, 6.4), 0.028, 6.42, segments=12, axis="Z", mat_idx=4)

    # --- 5. South Brick Garden Planter Retaining Wall & Cap behind the sloped bank (z = 16.4..18.2) ---
    add_box_uv(bm, uv_layer, (1.0, 0.80, 17.35), (23.0, 1.60, 1.55), mat_idx=2, uv_scale=0.65)
    add_box_uv(bm, uv_layer, (1.0, 1.63, 16.65), (23.2, 0.10, 0.35), mat_idx=3, uv_scale=0.5)

    # Ensure non-patio faces have white vertex color & neutral macro UV
    for f in bm.faces:
        if f.material_index != 5:
            for lp in f.loops:
                lp[uv_macro].uv = (0.5, 0.5)
                lp[col_layer] = (1.0, 1.0, 1.0, 1.0)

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
    # Fence posts every 3.5m + crisp horizontal 2x4 rails for rich silhouette & shadows
    for fz in np.linspace(-18.0, 18.0, 11):
        add_box_uv(bm, uv_layer, (20.48, fence_h * 0.5 + 0.05, float(fz)), (0.18, fence_h + 0.12, 0.18), mat_idx=1)
        add_box_uv(bm, uv_layer, (-20.48, fence_h * 0.5 + 0.05, float(fz)), (0.18, fence_h + 0.12, 0.18), mat_idx=1)
    for fx in np.linspace(-20.0, 20.0, 13):
        add_box_uv(bm, uv_layer, (float(fx), fence_h * 0.5 + 0.05, 18.48), (0.18, fence_h + 0.12, 0.18), mat_idx=1)
    for rail_y in (0.45, 1.35, 2.15):
        add_box_uv(bm, uv_layer, (20.54, rail_y, 0.0), (0.08, 0.10, 37.2), mat_idx=1, uv_scale=0.5)
        add_box_uv(bm, uv_layer, (-20.54, rail_y, 0.0), (0.08, 0.10, 37.2), mat_idx=1, uv_scale=0.5)
        add_box_uv(bm, uv_layer, (0.0, rail_y, 18.54), (41.2, 0.10, 0.08), mat_idx=1, uv_scale=0.5)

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
# 5. SoCal Backyard Greenery (Exact Pacifica Washingtonia Palms + Coastal Agaves)
# ---------------------------------------------------------------------------
def _palm_fan_r_env(theta_rad):
    """Shared radial fan envelope (in isotropic UV space) for 260-deg Washingtonia fronds."""
    max_ang = math.radians(130.0)
    ang_ratio = abs(theta_rad) / max_ang
    return 0.67 - 0.22 * (ang_ratio ** 1.15) - 0.13 * (ang_ratio ** 2.4)


def _add_agave_rosette(bm, uv_layer, center_three, scale=1.0, mat_idx=0, seed=0):
    """
    Builds a realistic multi-bladed 3D Agave / Yucca rosette (22 curved, V-channeled,
    pointed succulent blades in 3 phyllotactic rings) — ZERO spheres or icospheres!
    """
    cx, cy, cz = center_three
    rng = np.random.default_rng(seed)
    golden = math.pi * (3.0 - math.sqrt(5.0))
    # (count, elev_deg_min, elev_deg_max, len_min, len_max, width_base, droop)
    rings = [
        (9, 14.0, 28.0, 0.52, 0.66, 0.072, 0.20),  # Outer arching blades
        (8, 36.0, 54.0, 0.44, 0.56, 0.064, 0.12),  # Mid ascending blades
        (5, 62.0, 82.0, 0.34, 0.44, 0.052, 0.04),  # Inner upright spears
    ]
    seq = 0
    for count, el_lo, el_hi, len_lo, len_hi, w_base, droop in rings:
        for i in range(count):
            az = seq * golden + float(rng.uniform(-0.14, 0.14))
            elev = math.radians(float(rng.uniform(el_lo, el_hi)))
            blen = float(rng.uniform(len_lo, len_hi)) * scale
            wb = w_base * scale
            dr = droop * scale
            ca, sa = math.cos(az), math.sin(az)
            # Local tangent directions in Blender coords (bx=tx, by=-tz, bz=ty)
            fwd_xy = Vector((ca, -sa, 0.0))
            side_xy = Vector((sa, ca, 0.0))
            up_z = Vector((0.0, 0.0, 1.0))
            base_pt = Vector((cx + ca * 0.03 * scale, -(cz + sa * 0.03 * scale), cy))

            # 4 lengthwise segments -> pointed tip
            n_seg = 4
            rows = []
            for s_i in range(n_seg):
                t = s_i / float(n_seg)
                dist = blen * t * math.cos(elev)
                rise = blen * t * math.sin(elev) - dr * (t ** 2.1)
                w_cur = wb * (1.0 - 0.85 * (t ** 1.25)) * (0.78 + 0.22 * math.sin(t * math.pi))
                cup = 0.018 * scale * (1.0 - t)
                pt_c = base_pt + fwd_xy * dist + up_z * rise
                v_l = bm.verts.new(pt_c - side_xy * w_cur + up_z * cup)
                v_m = bm.verts.new(pt_c - up_z * (cup * 0.5))
                v_r = bm.verts.new(pt_c + side_xy * w_cur + up_z * cup)
                rows.append((v_l, v_m, v_r, t))
            # Sharp pointed succulent tip
            tip_dist = blen * math.cos(elev)
            tip_rise = blen * math.sin(elev) - dr
            v_tip = bm.verts.new(base_pt + fwd_xy * tip_dist + up_z * tip_rise)

            for s_i in range(n_seg - 1):
                l0, m0, r0, t0 = rows[s_i]
                l1, m1, r1, t1 = rows[s_i + 1]
                for quad, (ua, ub) in [((l0, m0, m1, l1), (0.0, 0.5)), ((m0, r0, r1, m1), (0.5, 1.0))]:
                    f = bm.faces.new(quad)
                    f.material_index = mat_idx
                    f.smooth = True
                    f.loops[0][uv_layer].uv = (ua, t0)
                    f.loops[1][uv_layer].uv = (ub, t0)
                    f.loops[2][uv_layer].uv = (ub, t1)
                    f.loops[3][uv_layer].uv = (ua, t1)
            # Tip triangles
            l_last, m_last, r_last, t_last = rows[-1]
            for tri, (ua, ub) in [((l_last, m_last, v_tip), (0.0, 0.5)), ((m_last, r_last, v_tip), (0.5, 1.0))]:
                f = bm.faces.new(tri)
                f.material_index = mat_idx
                f.smooth = True
                f.loops[0][uv_layer].uv = (ua, t_last)
                f.loops[1][uv_layer].uv = (ub, t_last)
                f.loops[2][uv_layer].uv = (0.5, 1.0)
            seq += 1


def build_socal_greenery(bark_mat, thatch_mat, frond_mat, agave_mat, soil_mat, redwood_mat):
    """
    Builds 10 iconic tall Southern California Mexican Fan Palms (Washingtonia robusta)
    using the EXACT Pacifica photorealistic palm generator (15.5m - 25.8m elephant-foot
    tapered ringed trunks, 6-tier shaggy petticoat thatch skirts, 42 golden-angle 3D cupped
    & pleated palmate fan fronds), plus clean architectural coastal agave beds along the
    South brick planter (ZERO green/pink icosphere blobs!).
    """
    # (tx, tz, height, lean_x, lean_z, s_curve_x, yaw_rad)
    palm_specs = [
        (-24.2, -14.2, 22.4,  2.2,  0.9, -0.55, 0.4),
        (-23.8,   4.2, 24.8,  2.4, -0.6, -0.65, 1.7),
        (-22.8,  19.8, 17.6,  1.2, -1.3,  0.35, 2.8),
        ( -9.0,  22.2, 25.2, -1.1, -1.8,  0.60, 0.9),
        (  8.2,  22.6, 21.6,  1.2, -1.5, -0.45, 3.4),
        ( 23.2,  17.4, 18.4, -1.5, -1.0,  0.40, 2.1),
        ( 24.2,   1.6, 25.6, -2.3,  0.7,  0.70, 0.6),
        ( 23.6, -15.4, 20.2, -1.4,  1.0, -0.35, 4.2),
        ( -1.8, -29.8, 25.8,  1.1,  1.5,  0.55, 1.3),
        ( 14.5, -28.4, 16.8, -0.9,  1.1, -0.30, 2.9),
    ]

    bm_trunk = bmesh.new()
    uv_trunk = bm_trunk.loops.layers.uv.new("UVMap")

    bm_thatch = bmesh.new()
    uv_thatch = bm_thatch.loops.layers.uv.new("UVMap")

    bm_fronds = bmesh.new()
    uv_fronds = bm_fronds.loops.layers.uv.new("UVMap")
    col_fronds = bm_fronds.loops.layers.color.new("Color")

    golden_angle = math.pi * (3.0 - math.sqrt(5.0))
    up_world = Vector((0.0, 0.0, 1.0))
    max_fan_ang = math.radians(130.0)
    ang_cols = [-max_fan_ang + (2.0 * max_fan_ang) * (c / 8.0) for c in range(9)]
    r_rings = [0.04, 0.28, 0.54, 0.78, 1.00]
    r_envs_uv = [_palm_fan_r_env(a) * 1.04 for a in ang_cols]
    r_envs_phys_scale = [_palm_fan_r_env(a) / 0.67 for a in ang_cols]

    def to_bmesh_col(lin_rgb):
        return (
            float(linear_to_srgb(lin_rgb[0])),
            float(linear_to_srgb(lin_rgb[1])),
            float(linear_to_srgb(lin_rgb[2])),
            1.0,
        )

    for idx, (tx, tz, height, lean_x, lean_z, s_cx, yaw) in enumerate(palm_specs):
        base_y = float(evaluate_surface_height(tx, tz)) - 0.28
        segs = 26 if height >= 20.0 else 20
        rings = 12
        ring_verts = []
        t_samples = [(s / segs) ** 1.35 for s in range(segs + 1)]
        flare_scale = 0.96 + 0.14 * (0.5 + 0.5 * math.sin(idx * 4.3 + 0.7))
        taper_factor = 0.306 + 0.085 * min(1.0, max(0.0, (height - 15.0) / 13.0))

        def trunk_pt(t_val):
            cx = tx + lean_x * (t_val ** 1.65) + s_cx * math.sin(t_val * math.pi)
            cz = tz + lean_z * (t_val ** 1.55)
            cy = base_y + height * t_val
            return Vector((cx, -cz, cy))

        for s, t in enumerate(t_samples):
            p = trunk_pt(t)
            h_m = t * height
            flare = 0.285 * flare_scale * math.exp(-h_m / 0.66)
            slender = 0.245 * (1.0 - taper_factor * t)
            rad = (slender + flare) * (1.0 + 0.022 * math.sin(h_m * 8.5 + idx))
            ring = []
            for k in range(rings):
                ang = (k / rings) * math.tau + yaw
                ring.append(bm_trunk.verts.new((p.x + math.cos(ang) * rad, p.y + math.sin(ang) * rad, p.z)))
            ring_verts.append(ring)

        for s in range(segs):
            v0 = t_samples[s]
            v1 = t_samples[s + 1]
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
        crown_tan = (trunk_pt(1.0) - trunk_pt(0.84)).normalized()

        # --- Tall Shaggy Multi-Tiered Dried-Frond Petticoat Skirt (1.60m - 2.95m) ---
        skirt_h = min(2.95, 1.55 + (height - 11.8) * 0.11)
        skirt_layers = 6
        n_sk = 14
        for sl in range(skirt_layers):
            lt = sl / (skirt_layers - 1)
            t_top = max(0.55, 1.0 - (0.20 + lt * skirt_h * 0.72) / height)
            p_axis = trunk_pt(t_top)
            z_top = crown_pos.z - 0.24 - lt * (skirt_h * 0.68)
            tier_drop = skirt_h * (0.36 + 0.05 * (1.0 - lt))
            z_mid = z_top - tier_drop * 0.42
            z_bot = z_top - tier_drop

            r_top = 0.20 + 0.04 * (1.0 - lt)
            r_outer = (0.74 - 0.34 * (lt ** 1.12)) * (0.94 + 0.08 * math.sin(idx * 2.3 + sl))
            r_mid = r_top + (r_outer - r_top) * 0.74

            sk_top, sk_mid, sk_bot = [], [], []
            for k in range(n_sk):
                ang = (k / n_sk) * math.tau + yaw + sl * 0.23
                pleat_fold = (0.055 if k % 2 == 0 else -0.045) * (1.0 - 0.3 * lt)
                jit = 0.07 * math.sin(k * 3.7 + idx * 1.9 + sl * 2.1)
                drop_jit = 0.16 * (0.5 + 0.5 * math.cos(k * 5.1 + sl * 3.3 + idx))
                ca, sa = math.cos(ang), math.sin(ang)
                sk_top.append(bm_thatch.verts.new((p_axis.x + ca * r_top, p_axis.y + sa * r_top, z_top)))
                sk_mid.append(bm_thatch.verts.new((p_axis.x + ca * (r_mid + pleat_fold * 0.7), p_axis.y + sa * (r_mid + pleat_fold * 0.7), z_mid)))
                sk_bot.append(bm_thatch.verts.new((p_axis.x + ca * (r_outer + pleat_fold + jit), p_axis.y + sa * (r_outer + pleat_fold + jit), z_bot - drop_jit)))

            for k in range(n_sk):
                k2 = (k + 1) % n_sk
                u0 = (k / n_sk) * 2.0
                u1 = ((k + 1) / n_sk) * 2.0
                f_hi = bm_thatch.faces.new((sk_mid[k], sk_mid[k2], sk_top[k2], sk_top[k]))
                f_lo = bm_thatch.faces.new((sk_bot[k], sk_bot[k2], sk_mid[k2], sk_mid[k]))
                for f, va, vb in ((f_hi, 0.52, 1.0), (f_lo, 0.0, 0.52)):
                    f.smooth = True
                    f.loops[0][uv_thatch].uv = (u0, va)
                    f.loops[1][uv_thatch].uv = (u1, va)
                    f.loops[2][uv_thatch].uv = (u1, vb)
                    f.loops[3][uv_thatch].uv = (u0, vb)

        # --- Lush 42-Frond Golden-Angle Washingtonia Crown in 4 Anatomical Tiers ---
        crown_scale = (0.96 + 0.14 * (0.5 + 0.5 * math.cos(idx * 2.9 + 0.3))) * (0.96 if height >= 20.0 else 1.0)
        tier_specs = [
            (8,  54.0, 79.0, 1.00, 1.24, 1.02, 1.20, 0.32, 0.48,  0.24,  0.07, (0.62, 1.00, 0.54)),
            (14, 18.0, 48.0, 1.22, 1.54, 1.14, 1.34, 0.68, 0.98,  0.07, -0.07, (0.40, 0.74, 0.41)),
            (11, -12.0, 14.0, 1.25, 1.58, 1.10, 1.28, 0.98, 1.36, -0.08, -0.24, (0.56, 0.75, 0.36)),
            (9,  -46.0, -76.0, 0.92, 1.22, 1.00, 1.18, 0.65, 0.92, -0.23, -0.38, (1.00, 0.64, 0.62)),
        ]

        frond_seq = 0
        for tier_i, (count, p_min, p_max, pet_lo, pet_hi, bl_lo, bl_hi, dr_lo, dr_hi, z_hi, z_lo, tier_lin) in enumerate(tier_specs):
            for fi in range(count):
                tf = fi / max(1, count - 1)
                h1 = 0.5 + 0.5 * math.sin(frond_seq * 12.9898 + idx * 78.233)
                h2 = 0.5 + 0.5 * math.cos(frond_seq * 39.12 + idx * 17.71)
                h3 = math.sin(frond_seq * 23.45 + idx * 5.31)

                ang = yaw + frond_seq * golden_angle + 0.11 * h3
                pitch = math.radians(p_max - (p_max - p_min) * tf + 4.5 * h3)
                pet_len = (pet_lo + (pet_hi - pet_lo) * h1) * crown_scale
                blade_len = (bl_lo + (bl_hi - bl_lo) * h2) * crown_scale
                droop = (dr_lo + (dr_hi - dr_lo) * (0.4 + 0.6 * tf)) * crown_scale
                z_off = z_hi + (z_lo - z_hi) * tf

                stem_root = crown_pos + crown_tan * z_off + Vector((math.cos(ang) * 0.08, math.sin(ang) * 0.08, 0.0))
                fwd_xy = Vector((math.cos(ang), math.sin(ang), 0.0))
                side_xy = Vector((-math.sin(ang), math.cos(ang), 0.0))
                roll = 0.24 * math.sin(frond_seq * 3.17 + idx * 1.7 + tier_i)

                var = 0.92 + 0.14 * h2
                leaf_lin = (
                    min(1.0, tier_lin[0] * var),
                    min(1.0, tier_lin[1] * (0.94 + 0.12 * h1)),
                    min(1.0, tier_lin[2] * var),
                )
                pet_lin = (0.96, 0.85, 0.72) if tier_i == 3 else (0.86, 0.84, 0.78)
                leaf_col = to_bmesh_col(leaf_lin)
                pet_col = to_bmesh_col(pet_lin)
                core_col = to_bmesh_col((leaf_lin[0] * 0.88, leaf_lin[1] * 0.92, leaf_lin[2] * 0.88))

                pet_pts = []
                for pt_t in (0.0, 0.5, 1.0):
                    dist_h = pet_len * math.cos(pitch) * pt_t
                    rise_z = pet_len * (math.sin(pitch) * pt_t - 0.13 * (pt_t ** 2))
                    pet_pts.append(stem_root + fwd_xy * dist_h + up_world * rise_z)

                hastula_pos = pet_pts[-1]
                bf = (pet_pts[-1] - pet_pts[1]).normalized()
                bs_raw = bf.cross(up_world)
                if bs_raw.length < 1e-4:
                    bs_raw = side_xy
                else:
                    bs_raw.normalize()
                bn_raw = bs_raw.cross(bf).normalized()
                cr, sr = math.cos(roll), math.sin(roll)
                bs = (bs_raw * cr + bn_raw * sr).normalized()
                bn = bs.cross(bf).normalized()

                pet_rows = []
                for pt_i, pt_t in enumerate((0.0, 0.5, 1.0)):
                    p_c = pet_pts[pt_i]
                    w_p = 0.044 * (1.0 - 0.35 * pt_t)
                    pet_rows.append((bm_fronds.verts.new(p_c - bs * w_p), bm_fronds.verts.new(p_c + bs * w_p)))

                for ls in range(2):
                    v0 = (ls / 2.0) * 0.28
                    v1 = ((ls + 1) / 2.0) * 0.28
                    c0 = pet_col
                    c1 = pet_col if ls == 0 else core_col
                    l0, r0 = pet_rows[ls]
                    l1, r1 = pet_rows[ls + 1]
                    f = bm_fronds.faces.new((l0, r0, r1, l1))
                    f.smooth = True
                    f.loops[0][uv_fronds].uv = (0.455, v0)
                    f.loops[1][uv_fronds].uv = (0.545, v0)
                    f.loops[2][uv_fronds].uv = (0.545, v1)
                    f.loops[3][uv_fronds].uv = (0.455, v1)
                    f.loops[0][col_fronds] = c0
                    f.loops[1][col_fronds] = c0
                    f.loops[2][col_fronds] = c1
                    f.loops[3][col_fronds] = c1

                fan_grid, fan_uvs, fan_cols = [], [], []
                for ri, rf in enumerate(r_rings):
                    ring_verts_f, ring_uvs_f, ring_cols_f = [], [], []
                    weep_t = max(0.0, (rf - 0.20) / 0.80)
                    col_r = core_col if ri == 0 else leaf_col
                    for ci, th_a in enumerate(ang_cols):
                        r_uv = rf * r_envs_uv[ci]
                        u_uv = 0.5 + r_uv * math.sin(th_a)
                        v_uv = max(0.01, min(0.99, 0.28 + r_uv * math.cos(th_a)))

                        r_phys = rf * blade_len * r_envs_phys_scale[ci]
                        rad_dir = bf * math.cos(th_a) + bs * math.sin(th_a)

                        ang_norm_a = abs(th_a) / max_fan_ang
                        cup_z = (0.13 * math.sin(rf * math.pi * 0.95) - 0.14 * (ang_norm_a ** 1.35) * rf) * crown_scale
                        pleat_z = (0.044 if ci % 2 == 0 else -0.044) * math.sin(rf * math.pi * 0.85) * crown_scale
                        weep_z = -droop * (weep_t ** 2.05) * (0.72 + 0.36 * ang_norm_a)

                        pos = hastula_pos + rad_dir * r_phys + bn * (cup_z + pleat_z) + up_world * weep_z
                        ring_verts_f.append(bm_fronds.verts.new(pos))
                        ring_uvs_f.append((u_uv, v_uv))
                        ring_cols_f.append(col_r)
                    fan_grid.append(ring_verts_f)
                    fan_uvs.append(ring_uvs_f)
                    fan_cols.append(ring_cols_f)

                for ri in range(len(r_rings) - 1):
                    for ci in range(len(ang_cols) - 1):
                        v00 = fan_grid[ri][ci]
                        v10 = fan_grid[ri][ci + 1]
                        v11 = fan_grid[ri + 1][ci + 1]
                        v01 = fan_grid[ri + 1][ci]
                        f = bm_fronds.faces.new((v00, v10, v11, v01))
                        f.smooth = True
                        f.loops[0][uv_fronds].uv = fan_uvs[ri][ci]
                        f.loops[1][uv_fronds].uv = fan_uvs[ri][ci + 1]
                        f.loops[2][uv_fronds].uv = fan_uvs[ri + 1][ci + 1]
                        f.loops[3][uv_fronds].uv = fan_uvs[ri + 1][ci]
                        f.loops[0][col_fronds] = fan_cols[ri][ci]
                        f.loops[1][col_fronds] = fan_cols[ri][ci + 1]
                        f.loops[2][col_fronds] = fan_cols[ri + 1][ci + 1]
                        f.loops[3][col_fronds] = fan_cols[ri + 1][ci]

                frond_seq += 1

    for name, bm, mat in [
        ("Dogtown_Palm_Trunks", bm_trunk, bark_mat),
        ("Dogtown_Palm_Thatch", bm_thatch, thatch_mat),
        ("Dogtown_Palm_Fronds", bm_fronds, frond_mat),
    ]:
        m = bpy.data.meshes.new(name)
        o = bpy.data.objects.new(name, m)
        bpy.context.collection.objects.link(o)
        bm.normal_update()
        bm.to_mesh(m)
        bm.free()
        o.data.materials.append(mat)

    # --- Clean Coastal Agave & Redwood Planter Beds (replaces ALL faceted bougainvillea blobs!) ---
    land_mesh = bpy.data.meshes.new("Dogtown_Coastal_Landscaping")
    land_obj = bpy.data.objects.new("Dogtown_Coastal_Landscaping", land_mesh)
    bpy.context.collection.objects.link(land_obj)
    for m in (agave_mat, soil_mat, redwood_mat):
        land_obj.data.materials.append(m)

    bm_l = bmesh.new()
    uv_l = bm_l.loops.layers.uv.new("UVMap")

    # Dark soil strip along the top of the South brick planter bed (y=1.60, z=17.45)
    add_box_uv(bm_l, uv_l, (1.0, 1.59, 17.45), (22.6, 0.06, 1.32), mat_idx=1, uv_scale=0.8)
    # 7 realistic multi-bladed architectural California Agaves grounded in the South brick planter
    for i, ax in enumerate([-8.8, -5.6, -2.4, 1.0, 4.4, 7.6, 10.6]):
        sc = 1.15 + 0.25 * math.sin(i * 1.9 + 0.5)
        _add_agave_rosette(bm_l, uv_l, (ax, 1.61, 17.48), scale=sc, mat_idx=0, seed=500 + i)

    # Two low grounded redwood planter boxes along the West & East fence corners (well outside skate lines)
    for bx, bz, sx, sz, n_ag in [(-19.65, -4.5, 1.15, 3.4, 3), (19.65, -11.5, 1.15, 3.2, 3)]:
        add_box_uv(bm_l, uv_l, (bx, 0.22, bz), (sx, 0.44, sz), mat_idx=2, uv_scale=0.65)
        add_box_uv(bm_l, uv_l, (bx, 0.43, bz), (sx - 0.14, 0.04, sz - 0.14), mat_idx=1, uv_scale=0.8)
        for k in range(n_ag):
            az_pos = bz + (k - 1) * (sz * 0.28)
            _add_agave_rosette(bm_l, uv_l, (bx, 0.44, az_pos), scale=0.88 + 0.12 * (k % 2), mat_idx=0, seed=550 + k * 7 + int(bx))

    bm_l.normal_update()
    bm_l.to_mesh(land_mesh)
    bm_l.free()


# ---------------------------------------------------------------------------
# 6. Iconic 1975 Dogtown Backyard Flavor Props (High-Detail Realism!)
# ---------------------------------------------------------------------------
def _add_lathe_mesh(bm, uv_layer, center_three, profile_rz, segments=24, mat_idx=0, smooth=True):
    """Revolves a 2D (radius, y_height) profile around vertical Y axis in Three.js coords."""
    cx, cy, cz = center_three
    rings = []
    for r, y in profile_rz:
        if r < 1e-5:
            rings.append([bm.verts.new((cx, -cz, cy + y))])
        else:
            ring = []
            for k in range(segments):
                ang = (k / segments) * math.tau
                ring.append(bm.verts.new((cx + math.cos(ang) * r, -(cz + math.sin(ang) * r), cy + y)))
            rings.append(ring)

    n_p = len(profile_rz)
    for i in range(n_p - 1):
        r0, r1 = rings[i], rings[i + 1]
        v0 = i / max(1, n_p - 1)
        v1 = (i + 1) / max(1, n_p - 1)
        if len(r0) == 1 and len(r1) > 1:
            for k in range(segments):
                k2 = (k + 1) % segments
                f = bm.faces.new((r0[0], r1[k], r1[k2]))
                f.material_index = mat_idx
                f.smooth = smooth
                for lp in f.loops:
                    lp[uv_layer].uv = (k / segments, v1)
        elif len(r0) > 1 and len(r1) == 1:
            for k in range(segments):
                k2 = (k + 1) % segments
                f = bm.faces.new((r0[k2], r0[k], r1[0]))
                f.material_index = mat_idx
                f.smooth = smooth
                for lp in f.loops:
                    lp[uv_layer].uv = (k / segments, v0)
        elif len(r0) > 1 and len(r1) > 1:
            for k in range(segments):
                k2 = (k + 1) % segments
                f = bm.faces.new((r0[k], r1[k], r1[k2], r0[k2]))
                f.material_index = mat_idx
                f.smooth = smooth
                f.loops[0][uv_layer].uv = (k / segments, v0)
                f.loops[1][uv_layer].uv = (k / segments, v1)
                f.loops[2][uv_layer].uv = ((k + 1) / segments, v1)
                f.loops[3][uv_layer].uv = ((k + 1) / segments, v0)


def _add_tube_along_path(bm, uv_layer, pts_three, radius, radial_segs=10, mat_idx=0, cap_ends=True):
    """Sweeps a smooth circular tube along a 3D path of Three.js (tx, ty, tz) points."""
    b_pts = [Vector((p[0], -p[2], p[1])) for p in pts_three]
    n = len(b_pts)
    rings = []
    prev_n = None
    for i in range(n):
        if i == 0:
            tan = (b_pts[1] - b_pts[0]).normalized()
        elif i == n - 1:
            tan = (b_pts[-1] - b_pts[-2]).normalized()
        else:
            tan = (b_pts[i + 1] - b_pts[i - 1]).normalized()

        if prev_n is None:
            ref = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.92 else Vector((1.0, 0.0, 0.0))
            n_vec = tan.cross(ref).normalized()
        else:
            # Parallel transport frame to prevent twist
            n_vec = (prev_n - tan * prev_n.dot(tan))
            if n_vec.length < 1e-5:
                n_vec = tan.cross(Vector((0.0, 0.0, 1.0))).normalized()
            else:
                n_vec.normalize()
        b_vec = tan.cross(n_vec).normalized()
        prev_n = n_vec

        ring = []
        for k in range(radial_segs):
            ang = (k / radial_segs) * math.tau
            off = (n_vec * math.cos(ang) + b_vec * math.sin(ang)) * radius
            ring.append(bm.verts.new(b_pts[i] + off))
        rings.append(ring)

    for i in range(n - 1):
        for k in range(radial_segs):
            k2 = (k + 1) % radial_segs
            f = bm.faces.new((rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]))
            f.material_index = mat_idx
            f.smooth = True
            f.loops[0][uv_layer].uv = (k / radial_segs, i * 0.1)
            f.loops[1][uv_layer].uv = ((k + 1) / radial_segs, i * 0.1)
            f.loops[2][uv_layer].uv = ((k + 1) / radial_segs, (i + 1) * 0.1)
            f.loops[3][uv_layer].uv = (k / radial_segs, (i + 1) * 0.1)

    if cap_ends:
        f0 = bm.faces.new(list(reversed(rings[0])))
        f0.material_index = mat_idx
        f1 = bm.faces.new(rings[-1])
        f1.material_index = mat_idx


def build_backyard_props(mats):
    """
    Places realistic, high-detail 1975 backyard props cleanly along the yard/patio perimeter:
    - Detailed Black Weber kettle BBQ grill (bowl, domed lid, vent, handle, 3 legs, 2 wheels, ash tray)
    - Continuous smooth helical green garden hose with golden brass coupler & spray nozzle
    - Hollow tapered galvanized metal bucket with rolled rim, residual pool water & wire bail handle
    - Profiled terracotta pots with dark potting soil & 22-blade 3D agave rosettes
    - Striped 1970s beach umbrella with pole & base
    - Pointed 1970s single-fin surfboard with dorsal fin leaning against the house
    - Detailed 1970s silver boombox with twin circular speakers, handle & antenna
    - Smooth pink lawn flamingo with curved S-neck
    mats: [
      0: bbq_black, 1: chrome, 2: hose_green, 3: galv_metal, 4: umb_orange,
      5: umb_cream, 6: board_yellow, 7: flamingo_pink, 8: boombox_silver, 9: terracotta,
      10: agave_mat, 11: soil_mat, 12: brass_mat, 13: water_puddle_mat, 14: wood_grip_mat
    ]
    """
    mesh = bpy.data.meshes.new("Dogtown_Backyard_Props")
    obj = bpy.data.objects.new("Dogtown_Backyard_Props", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Detailed Black Weber Kettle BBQ Grill at (-16.8, 0.0, -16.0)
    qx, qz = -16.8, -16.0
    # Lathed glossy black porcelain kettle bowl + rim bead + domed lid
    kettle_prof = [
        (0.0, 0.56), (0.14, 0.57), (0.28, 0.62), (0.37, 0.71), (0.41, 0.80),
        (0.425, 0.81), (0.41, 0.825), (0.38, 0.92), (0.30, 1.02), (0.18, 1.09), (0.0, 1.12),
    ]
    _add_lathe_mesh(bm, uv_layer, (qx, 0.0, qz), kettle_prof, segments=22, mat_idx=0, smooth=True)
    # Top silver vent disc & lid handle
    add_cyl_uv(bm, uv_layer, (qx + 0.14, 1.08, qz), 0.055, 0.014, segments=12, axis="Y", mat_idx=1)
    add_box_uv(bm, uv_layer, (qx, 1.16, qz), (0.18, 0.025, 0.032), mat_idx=14)
    add_cyl_uv(bm, uv_layer, (qx - 0.07, 1.135, qz), 0.008, 0.05, segments=8, axis="Y", mat_idx=1)
    add_cyl_uv(bm, uv_layer, (qx + 0.07, 1.135, qz), 0.008, 0.05, segments=8, axis="Y", mat_idx=1)
    # 3 splayed chrome legs + 2 black wheels on back legs + bottom ash-catcher pan
    leg_angles = [math.radians(30), math.radians(150), math.radians(270)]
    for li, la in enumerate(leg_angles):
        top_p = (qx + math.cos(la) * 0.21, 0.61, qz + math.sin(la) * 0.21)
        bot_p = (qx + math.cos(la) * 0.34, 0.04, qz + math.sin(la) * 0.34)
        _add_tube_along_path(bm, uv_layer, [top_p, bot_p], 0.015, radial_segs=8, mat_idx=1)
        if li in (0, 1):
            add_cyl_uv(bm, uv_layer, (bot_p[0], 0.085, bot_p[2]), 0.085, 0.035, segments=14, axis="X", mat_idx=0)
            add_cyl_uv(bm, uv_layer, (bot_p[0], 0.085, bot_p[2]), 0.035, 0.042, segments=10, axis="X", mat_idx=1)
    add_cyl_uv(bm, uv_layer, (qx, 0.24, qz), 0.24, 0.016, segments=16, axis="Y", mat_idx=3)

    # 2. Continuous Smooth Coiled Green Garden Hose with Brass Fittings & Nozzle at (15.2, 0.0, -15.4)
    hx, hz = 15.2, -15.4
    hose_r = 0.017
    hose_pts = []
    # 3.6 smooth helical turns neatly coiled on the patio, with slight organic overlap
    n_turns = 3.6
    n_steps = 128
    for i in range(n_steps):
        t = i / float(n_steps - 1)
        ang = t * n_turns * math.tau
        rad_coil = 0.25 + 0.18 * t + 0.014 * math.sin(ang * 2.0)
        # Inner 2 turns sit on floor (y=hose_r), outer turns nestle slightly higher (y=hose_r..3*hose_r)
        layer_y = hose_r + (0.022 * max(0.0, (t - 0.45) / 0.55)) * (0.5 + 0.5 * math.sin(ang * 1.5))
        hose_pts.append((hx + math.cos(ang) * rad_coil, layer_y, hz + math.sin(ang) * rad_coil))
    # Smooth lead-out tail resting flat on the concrete toward the brass spray nozzle
    last_x, last_y, last_z = hose_pts[-1]
    end_ang = n_turns * math.tau
    tx_dir, tz_dir = -math.sin(end_ang), math.cos(end_ang)
    for k in range(1, 9):
        kt = k / 8.0
        px_t = last_x + tx_dir * (0.34 * kt) + math.cos(end_ang) * (0.06 * kt * kt)
        pz_t = last_z + tz_dir * (0.34 * kt) + math.sin(end_ang) * (0.06 * kt * kt)
        py_t = last_y * (1.0 - kt) + hose_r * kt
        hose_pts.append((px_t, py_t, pz_t))
    _add_tube_along_path(bm, uv_layer, hose_pts, hose_r, radial_segs=10, mat_idx=2, cap_ends=True)

    # Golden brass coupler collar & tapered twist spray nozzle at the end of the hose!
    noz_p0 = Vector(hose_pts[-2])
    noz_p1 = Vector(hose_pts[-1])
    noz_dir = (noz_p1 - noz_p0).normalized()
    noz_pts = [
        tuple(noz_p1),
        tuple(noz_p1 + noz_dir * 0.035),
    ]
    _add_tube_along_path(bm, uv_layer, noz_pts, 0.024, radial_segs=8, mat_idx=12, cap_ends=True)
    # Tapered brass nozzle tip
    noz_tip_pts = [
        tuple(noz_p1 + noz_dir * 0.032),
        tuple(noz_p1 + noz_dir * 0.115),
    ]
    _add_tube_along_path(bm, uv_layer, noz_tip_pts, 0.015, radial_segs=10, mat_idx=12, cap_ends=True)

    # 3. Hollow Tapered Galvanized Metal Bucket with Rolled Rim, Water Puddle & Wire Bail Handle
    bx, bz = hx + 0.88, hz + 0.14
    # Lathed hollow thin-walled profile: outer bottom -> flared outer wall with 2 stiffening beads ->
    # rolled top rim -> inner wall descending -> inner bottom floor
    bucket_prof = [
        (0.0, 0.002),
        (0.145, 0.002),
        (0.150, 0.015),
        (0.165, 0.120),
        (0.171, 0.132),  # Lower stiffening rib
        (0.167, 0.144),
        (0.181, 0.235),
        (0.187, 0.247),  # Upper stiffening rib
        (0.184, 0.258),
        (0.196, 0.335),
        (0.205, 0.346),  # Rolled wire-reinforced top rim
        (0.200, 0.354),
        (0.189, 0.348),  # Inner lip
        (0.185, 0.332),
        (0.140, 0.018),  # Inner tapered wall down to bottom
        (0.0, 0.016),
    ]
    _add_lathe_mesh(bm, uv_layer, (bx, 0.0, bz), bucket_prof, segments=24, mat_idx=3, smooth=True)
    # Shallow dark glossy residual pool water inside the bottom of the bucket!
    add_cyl_uv(bm, uv_layer, (bx, 0.055, bz), 0.144, 0.006, segments=20, axis="Y", mat_idx=13, smooth=True)
    # Riveted side handle ears + curved steel wire bail handle draped over the rim + turned wood grip
    for side_s in (-1.0, 1.0):
        add_box_uv(bm, uv_layer, (bx + side_s * 0.202, 0.330, bz), (0.022, 0.045, 0.036), mat_idx=3)
    bail_pts = []
    grip_pts = []
    n_bail = 20
    for i in range(n_bail):
        t = i / float(n_bail - 1)
        a = t * math.pi  # 0 (+X ear) -> pi (-X ear), draped forward over +Z rim at ~58 deg tilt
        rx_b = math.cos(a) * 0.212
        arc_r = math.sin(a) * 0.225
        # Tilted forward/upward at 48 degrees so it rests realistically above/over the rim
        ry_b = 0.335 + arc_r * math.sin(math.radians(42.0))
        rz_b = arc_r * math.cos(math.radians(42.0))
        pt = (bx + rx_b, ry_b, bz + rz_b)
        bail_pts.append(pt)
        if 0.36 <= t <= 0.64:
            grip_pts.append(pt)
    _add_tube_along_path(bm, uv_layer, bail_pts, 0.0045, radial_segs=8, mat_idx=1, cap_ends=True)
    _add_tube_along_path(bm, uv_layer, grip_pts, 0.014, radial_segs=10, mat_idx=14, cap_ends=True)

    # 4. Striped 1970s Beach Umbrella at SW Patio Corner (-17.4, 0.0, 14.5)
    ux, uz = -17.4, 14.5
    add_cyl_uv(bm, uv_layer, (ux, 0.05, uz), 0.28, 0.10, segments=16, axis="Y", mat_idx=0)
    add_cyl_uv(bm, uv_layer, (ux, 1.28, uz), 0.026, 2.50, segments=10, axis="Y", mat_idx=1)
    n_panels = 10
    apex = bm.verts.new((ux, -uz, 2.60))
    mid_verts = []
    rim_verts = []
    for k in range(n_panels):
        ang = (k / n_panels) * math.tau
        mid_verts.append(bm.verts.new((ux + math.cos(ang) * 0.85, -(uz + math.sin(ang) * 0.85), 2.40)))
        rim_verts.append(bm.verts.new((ux + math.cos(ang) * 1.48, -(uz + math.sin(ang) * 1.48), 2.08)))
    for k in range(n_panels):
        k2 = (k + 1) % n_panels
        mi = 4 if (k % 2 == 0) else 5
        f1 = bm.faces.new((apex, mid_verts[k], mid_verts[k2]))
        f2 = bm.faces.new((mid_verts[k], rim_verts[k], rim_verts[k2], mid_verts[k2]))
        f1.material_index = mi
        f2.material_index = mi
        f1.smooth = False
        f2.smooth = False

    # 5. Vintage 1970s Single-Fin Surfboard leaning against Ranch House at (-12.0, 0.0, -18.0)
    # Tapered pointed teardrop silhouette built from cross-section slices
    sb_cx, sb_cz = -12.0, -17.95
    sb_tilt = 0.17
    sb_yaw = 0.06
    sb_len = 2.24
    sb_stations = [
        (0.00, 0.02, 0.018),
        (0.10, 0.16, 0.032),
        (0.25, 0.25, 0.038),
        (0.50, 0.28, 0.040),
        (0.75, 0.25, 0.036),
        (0.90, 0.15, 0.028),
        (1.00, 0.02, 0.015),
    ]
    sb_rings = []
    sb_rot = Matrix.Rotation(sb_yaw, 4, "Z") @ Matrix.Rotation(sb_tilt, 4, "X")
    sb_orig = Vector((sb_cx, -sb_cz, 0.04))
    for frac, hw, ht in sb_stations:
        y_loc = frac * sb_len
        ring_pts = [(-hw, 0.0), (-hw * 0.65, ht), (0.0, ht * 1.15), (hw * 0.65, ht),
                    (hw, 0.0), (hw * 0.65, -ht * 0.8), (0.0, -ht * 0.9), (-hw * 0.65, -ht * 0.8)]
        ring = []
        for lx, lz in ring_pts:
            p_b = sb_orig + (sb_rot @ Vector((lx, -lz, y_loc)))
            ring.append(bm.verts.new(p_b))
        sb_rings.append(ring)
    for i in range(len(sb_rings) - 1):
        for k in range(8):
            k2 = (k + 1) % 8
            f = bm.faces.new((sb_rings[i][k], sb_rings[i][k2], sb_rings[i + 1][k2], sb_rings[i + 1][k]))
            # Center orange racing stripe on top face (k in (1, 2))
            f.material_index = 4 if k in (1, 2) else 6
            f.smooth = True
    # Dorsal single-fin on the back of the surfboard
    add_box_uv(bm, uv_layer, (sb_cx, 0.34, sb_cz - 0.10), (0.018, 0.24, 0.18), mat_idx=4, rot_x=sb_tilt, rot_y=sb_yaw)

    # 6. Smooth Pink Lawn Flamingo in SW Corner (-18.6, 0.0, 16.2)
    fx, fz = -18.6, 16.2
    add_cyl_uv(bm, uv_layer, (fx - 0.03, 0.28, fz), 0.008, 0.56, segments=6, axis="Y", mat_idx=1)
    add_cyl_uv(bm, uv_layer, (fx + 0.03, 0.28, fz), 0.008, 0.56, segments=6, axis="Y", mat_idx=1)
    # Teardrop smooth flamingo body
    ret = bmesh.ops.create_uvsphere(bm, u_segments=14, v_segments=10, radius=0.14)
    bmesh.ops.transform(
        bm,
        matrix=Matrix.Translation((fx, -fz, 0.60)) @ Matrix.Rotation(0.55, 4, "Z") @ Matrix.Diagonal((1.45, 0.85, 0.92, 1.0)),
        verts=ret["verts"],
    )
    vset = set(ret["verts"])
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = 7
            f.smooth = True
    # Graceful curved S-neck + head + beak
    neck_pts = [
        (fx + 0.11, 0.63, fz - 0.06),
        (fx + 0.19, 0.72, fz - 0.10),
        (fx + 0.15, 0.88, fz - 0.08),
        (fx + 0.19, 1.00, fz - 0.10),
    ]
    _add_tube_along_path(bm, uv_layer, neck_pts, 0.024, radial_segs=8, mat_idx=7)
    _add_tube_along_path(bm, uv_layer, [(fx + 0.19, 1.00, fz - 0.10), (fx + 0.27, 0.96, fz - 0.14)], 0.018, radial_segs=8, mat_idx=0)

    # 7. Detailed 1970s Silver Boombox on the patio ledge at (0.6, 0.0, -17.3)
    bbx, bbz = 0.6, -17.3
    bbyaw = -0.15
    add_box_uv(bm, uv_layer, (bbx, 0.17, bbz), (0.64, 0.30, 0.18), mat_idx=8, rot_y=bbyaw)
    # Center cassette deck window
    add_box_uv(bm, uv_layer, (bbx, 0.17, bbz + 0.092), (0.16, 0.14, 0.014), mat_idx=0, rot_y=bbyaw)
    # Twin circular speaker cones + chrome trim rings
    ca_b, sa_b = math.cos(bbyaw), math.sin(bbyaw)
    for sp_off in (-0.21, 0.21):
        sx_w = bbx + sp_off * ca_b + 0.094 * sa_b
        sz_w = bbz - sp_off * sa_b + 0.094 * ca_b
        add_cyl_uv(bm, uv_layer, (sx_w, 0.16, sz_w), 0.105, 0.016, segments=16, axis="Z", mat_idx=1, rot_y=bbyaw)
        add_cyl_uv(bm, uv_layer, (sx_w, 0.16, sz_w + 0.004), 0.088, 0.014, segments=16, axis="Z", mat_idx=0, rot_y=bbyaw)
    # Top carrying handle bar & telescoping chrome antenna
    add_box_uv(bm, uv_layer, (bbx, 0.365, bbz), (0.46, 0.024, 0.028), mat_idx=1, rot_y=bbyaw)
    for h_off in (-0.22, 0.22):
        add_box_uv(bm, uv_layer, (bbx + h_off * ca_b, 0.34, bbz - h_off * sa_b), (0.024, 0.055, 0.028), mat_idx=1, rot_y=bbyaw)
    _add_tube_along_path(bm, uv_layer, [(bbx + 0.26, 0.32, bbz - 0.05), (bbx + 0.44, 0.78, bbz - 0.12)], 0.005, radial_segs=6, mat_idx=1)

    # 8. Realistic Profiled Terracotta Pots with Dark Soil & 22-Blade Agave Rosettes!
    # Replaces the coarse green icosphere on a cylinder!
    pot_prof = [
        (0.0, 0.002),
        (0.24, 0.002),
        (0.25, 0.020),
        (0.35, 0.480),
        (0.388, 0.495),  # Thick rolled terracotta upper collar
        (0.394, 0.540),
        (0.388, 0.575),
        (0.365, 0.585),  # Rounded rim top
        (0.342, 0.575),
        (0.336, 0.485),  # Recessed inner wall down to soil level
    ]
    for idx_p, (px, pz) in enumerate([(-14.5, -17.5), (12.8, -17.5), (-18.2, 6.0)]):
        _add_lathe_mesh(bm, uv_layer, (px, 0.0, pz), pot_prof, segments=22, mat_idx=9, smooth=True)
        # Dark rich potting soil disc inside the pot
        add_cyl_uv(bm, uv_layer, (px, 0.495, pz), 0.336, 0.03, segments=20, axis="Y", mat_idx=11, smooth=True)
        # Lush 22-blade 3D California Agave rosette emerging from the soil!
        _add_agave_rosette(bm, uv_layer, (px, 0.505, pz), scale=1.05, mat_idx=10, seed=610 + idx_p * 17)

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
    bark_alb, bark_norm, bark_rough, thatch_rgba, thatch_norm, frond_rgba, frond_norm, frond_rough = generate_palm_textures()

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

    # Greenery & Prop Materials (Exact Pacifica Photorealistic Palms + Realistic Patio Props)
    bark_mat = make_pbr_mat(
        "Dogtown_PalmBark_Mat",
        albedo_img=bark_alb,
        normal_img=bark_norm,
        normal_strength=1.25,
        rough_img=bark_rough,
        roughness=0.88,
        tex_extend="REPEAT",
    )
    thatch_mat = make_pbr_mat(
        "Dogtown_PalmThatch_Mat",
        albedo_img=thatch_rgba,
        normal_img=thatch_norm,
        normal_strength=1.15,
        roughness=0.92,
        tex_extend="REPEAT",
        alpha_cutoff=0.40,
        double_sided=True,
    )
    frond_mat = make_pbr_mat(
        "Dogtown_Palm_Fronds_Mat",
        albedo_img=frond_rgba,
        normal_img=frond_norm,
        normal_strength=1.25,
        rough_img=frond_rough,
        roughness=0.46,
        tex_extend="EXTEND",
        use_vertex_color=True,
        alpha_cutoff=0.42,
        double_sided=True,
        specular_ior=0.40,
        subsurface_weight=0.35,
    )

    steel_plate_mat = make_pbr_mat("Dogtown_SteelPlate_Mat", base_color=(0.56, 0.58, 0.60, 1.0), roughness=0.38, metallic=0.82)
    dark_timber_mat = make_pbr_mat("Dogtown_DarkTimber_Mat", base_color=(0.32, 0.19, 0.12, 1.0), normal_img=wood_norm, normal_strength=0.80, roughness=0.84)

    bbq_black = make_pbr_mat("Dogtown_BBQ_Mat", base_color=(0.03, 0.03, 0.035, 1.0), roughness=0.20, metallic=0.35)
    hose_green = make_pbr_mat("Dogtown_Hose_Mat", base_color=(0.08, 0.36, 0.14, 1.0), roughness=0.28, specular_ior=0.62)
    galv_metal = make_pbr_mat("Dogtown_GalvBucket_Mat", base_color=(0.74, 0.77, 0.79, 1.0), roughness=0.36, metallic=0.86)
    umb_orange = make_pbr_mat("Dogtown_UmbrellaOrange_Mat", base_color=(0.88, 0.34, 0.08, 1.0), roughness=0.72, double_sided=True)
    umb_cream = make_pbr_mat("Dogtown_UmbrellaCream_Mat", base_color=(0.94, 0.89, 0.78, 1.0), roughness=0.72, double_sided=True)
    board_yellow = make_pbr_mat("Dogtown_Surfboard_Mat", base_color=(0.94, 0.72, 0.12, 1.0), roughness=0.16, specular_ior=0.65)
    flamingo_pink = make_pbr_mat("Dogtown_Flamingo_Mat", base_color=(0.96, 0.26, 0.56, 1.0), roughness=0.32)
    boombox_silver = make_pbr_mat("Dogtown_Boombox_Mat", base_color=(0.74, 0.76, 0.78, 1.0), roughness=0.32, metallic=0.78)
    terracotta = make_pbr_mat("Dogtown_Terracotta_Mat", base_color=(0.64, 0.27, 0.14, 1.0), roughness=0.82)
    agave_mat = make_pbr_mat("Dogtown_Agave_Mat", base_color=(0.24, 0.38, 0.28, 1.0), roughness=0.54, double_sided=True)
    soil_mat = make_pbr_mat("Dogtown_Soil_Mat", base_color=(0.14, 0.09, 0.06, 1.0), roughness=0.96)
    brass_mat = make_pbr_mat("Dogtown_Brass_Mat", base_color=(0.84, 0.66, 0.26, 1.0), roughness=0.24, metallic=0.92)
    water_puddle_mat = make_pbr_mat("Dogtown_WaterPuddle_Mat", base_color=(0.06, 0.20, 0.24, 1.0), roughness=0.06, specular_ior=0.85)
    wood_grip_mat = make_pbr_mat("Dogtown_WoodGrip_Mat", base_color=(0.48, 0.28, 0.14, 1.0), roughness=0.62)

    print("2/4 Building 3D meshes (kidney pool, crisp planar wooden ramps, ranch house, fences, Pacifica palms, realistic 1975 props)...")
    build_terrain_mesh(pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat, conc_actual_lin)
    build_pool_tiles_and_coping(tile_mat, coping_mat)
    build_pool_hardware([fiberglass_white, chrome_mat, dark_grip_mat, drain_mat])
    build_skateable_object_details([cinderblock_mat, wood_surf_mat, brick_surf_mat, coping_mat, steel_plate_mat, patio_mat, dark_timber_mat], conc_actual_lin)
    build_ranch_house_and_fences([stucco_mat, cedar_mat, roof_mat, glass_glow_mat, alum_frame_mat, fence_redwood_mat, bulb_glow_mat])
    build_socal_greenery(bark_mat, thatch_mat, frond_mat, agave_mat, soil_mat, fence_redwood_mat)
    build_backyard_props([
        bbq_black, chrome_mat, hose_green, galv_metal, umb_orange,
        umb_cream, board_yellow, flamingo_pink, boombox_silver, terracotta,
        agave_mat, soil_mat, brass_mat, water_puddle_mat, wood_grip_mat,
    ])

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
