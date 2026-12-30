#!/usr/bin/env python3
"""
scripts/generate_dogtown_pool.py

Procedural Blender 5.2 generator for Dogtown Backyard (`dogtown_pool`),
a 1975 Golden Hour Santa Monica drained kidney swimming pool + skateable
everyday backyard objects (porch roll-in, DIY plywood kicker on cinderblocks,
redwood picnic table, brick planter bank, concrete manual pad & tilted wall-bank).

Around it: a planted yard with story corners (garage band, lounge lawn, record corner, washing line),
a 1970s neighbourhood of gabled houses, trees and power poles that hides the bay of the borrowed sky.
Everything animated lives in src/world/DogtownYardLife.ts.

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
CONC_MEAN_SRGB = np.array([0.90, 0.89, 0.87], dtype=np.float64)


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
    lum = 0.022 * n_macro + 0.010 * trowel + 0.022 * n_mid + 0.020 * n_fine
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
    groove = np.exp(-((d_joint) / 0.0032) ** 2)
    slab_rgb = np.clip(base_rgb * (1.0 - 0.42 * groove[:, :, None]), 0.0, 1.0)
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
    rough = rough * (1.0 - in_pool) + (0.40 + 0.05 * mn_fine + 0.03 * mn_macro) * in_pool
    rough = rough * (1.0 - wood_obj) + (0.72 + 0.05 * mn_fine) * wood_obj
    rough_rgb = np.repeat(np.clip(rough, 0.30, 0.95)[:, :, None], 3, axis=-1).astype(np.float32)

    # Analytical AO + Urethane Wheel Carve Marks in the Kidney Pool!
    ao = np.ones((ms, ms), dtype=np.float32)
    pool_depth_ao = np.clip(-ty / DEEP_DEPTH, 0.0, 1.0) * (d_pool < 0.0)
    pool_curve_ao = np.exp(-((u_wall - 0.70) / 0.25) ** 2) * (d_pool < 0.0)
    ao *= 1.0 - 0.20 * pool_depth_ao - 0.08 * pool_curve_ao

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
    tile_r = (0.050 + 0.030 * r1 + 0.015 * glaze) * edge_pool
    tile_g = (0.330 + 0.110 * r1 + 0.050 * r2 + 0.020 * glaze) * edge_pool
    tile_b = (0.620 + 0.090 * r2 + 0.030 * r1 + 0.025 * glaze) * edge_pool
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
    seam = np.exp(-((du) / 0.013) ** 2)
    # Truck grind scuff band along the top bullnose edge
    scuff = np.exp(-((v - 0.25) / 0.14) ** 2) * np.clip(0.55 + 0.45 * n_macro, 0.0, 1.0)

    albedo = np.empty((h, w, 3), dtype=np.float32)
    albedo[:, :, 0] = 0.86 + 0.02 * n_macro + 0.02 * n_fine - 0.24 * seam - 0.05 * scuff
    albedo[:, :, 1] = 0.83 + 0.02 * n_macro + 0.02 * n_fine - 0.24 * seam - 0.055 * scuff
    albedo[:, :, 2] = 0.77 + 0.02 * n_macro + 0.02 * n_fine - 0.24 * seam - 0.06 * scuff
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
    redwood[:, :, 0] = 0.66 + 0.08 * p_rand + 0.05 * grain + 0.04 * streak - 0.30 * gap
    redwood[:, :, 1] = 0.50 + 0.06 * p_rand + 0.035 * grain + 0.03 * streak - 0.20 * gap
    redwood[:, :, 2] = 0.36 + 0.05 * p_rand + 0.025 * grain + 0.02 * streak - 0.14 * gap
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

    d_pool = info["d_pool"]
    wood_fp = info["wood_footprint"]
    f_yy = np.where(wood_fp > 0.5, 0.0, yy)  # deck continues flat under the wooden ramps

    # Linear colours, divided by the concrete albedo mean so the product hits the target hue
    def target(r, g, b):
        return srgb_to_linear(np.array([r, g, b])) / conc_actual_lin

    pool_shallow, pool_deep = target(0.52, 0.84, 0.82), target(0.36, 0.74, 0.76)
    deck_a, deck_b, pad_c = target(0.775, 0.735, 0.665), target(0.725, 0.68, 0.605), target(0.70, 0.665, 0.60)
    grass_a, grass_b = np.array([0.36, 0.47, 0.17]), np.array([0.52, 0.55, 0.24])
    rng = np.random.default_rng(31)
    slab_rnd = rng.random((40, 40))

    def corner_color(iz, ix, sx, sz, mat):
        x, z = float(xx[iz, ix]), float(zz[iz, ix])
        if mat == 4:
            t = 0.5 + 0.32 * math.sin(x * 0.9 + 1.3 * math.sin(z * 0.6)) + 0.18 * math.sin(z * 2.3 + x * 1.1)
            return grass_a + (grass_b - grass_a) * min(1.0, max(0.0, t))
        # Every cast slab has its own shade
        c = deck_a + (deck_b - deck_a) * slab_rnd[sz % 40, sx % 40]
        c = c * (1.0 + 0.03 * math.sin(x * 0.27) * math.cos(z * 0.23))
        mp = float(info["manpad_mask"][iz, ix])
        c = c * (1.0 - mp) + pad_c * mp
        ip = float(smoothstep5(-d_pool[iz, ix] / 0.20))
        if ip > 0.0:
            dt = min(1.0, max(0.0, -float(yy[iz, ix]) / DEEP_DEPTH))
            pc = pool_shallow + (pool_deep - pool_shallow) * (0.9 * dt)
            uw = float(info["u_wall"][iz, ix])
            pc = pc * (1.0 - 0.07 * math.exp(-(((uw - 0.30) / 0.06) ** 2)))
            c = c * (1.0 - ip) + pc * ip
        return np.clip(c, 0.0, 1.0)

    # Create Blender mesh
    mesh = bpy.data.meshes.new("Dogtown_Terrain")
    obj = bpy.data.objects.new("Dogtown_Terrain", mesh)
    bpy.context.collection.objects.link(obj)
    for m in (pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat):
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_tile = bm.loops.layers.uv.new("UVMap")
    uv_macro = bm.loops.layers.uv.new("UVMacro")
    col_layer = bm.loops.layers.float_color.new("Color")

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
    flat_verts = {}

    def flat_vert(iz, ix):
        if (iz, ix) not in flat_verts:
            flat_verts[(iz, ix)] = bm.verts.new((float(xx[iz, ix]), -float(zz[iz, ix]), float(f_yy[iz, ix])))
        return flat_verts[(iz, ix)]

    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            corners = [(iz, ix), (iz + 1, ix), (iz + 1, ix + 1), (iz, ix + 1)]
            # Under the crisp wooden structures the deck simply runs on at y = 0
            under = any(wood_fp[c] > 0.5 for c in corners)
            # Winding so +Z (Blender up = Three.js +Y) is front normal
            f = bm.faces.new([flat_vert(*c) if under else verts_grid[c[0]][c[1]] for c in corners])
            f.smooth = True

            cx_c, cz_c = float(xx[iz, ix]) + 0.5 * LIDAR_STEP, float(zz[iz, ix]) + 0.5 * LIDAR_STEP
            dp_c = float(d_pool[iz, ix])
            dy_c = float(info["d_yard"][iz, ix])
            on_lawn = any(a < cx_c < b and c < cz_c < d for a, b, c, d in LAWNS)
            if (dy_c > 0.25 and cz_c > -18.3) or on_lawn:
                f.material_index = 4  # Grass
            elif dp_c < 0.05:
                f.material_index = 0  # Turquoise pool plaster
            elif float(info["bank_mask"][iz, ix]) > 0.55 and float(info["bank_y"][iz, ix]) > 0.65:
                f.material_index = 3  # Upper brick planter retaining lip
            else:
                f.material_index = 1  # Patio slab

            sx, sz = int(math.floor(cx_c / 3.0)), int(math.floor(cz_c / 3.0))
            for lp, (cz_i, cx_i) in zip(f.loops, corners):
                tx = float(xx[cz_i, cx_i])
                tz = float(zz[cz_i, cx_i])
                k = 1.6 if f.material_index == 4 else 3.0
                lp[uv_tile].uv = (tx / k, -tz / k)
                # Macro UV matching LIDAR bounds [0..1]
                lp[uv_macro].uv = ((tx - LIDAR_MIN_X) * inv_lx, 1.0 - (tz - LIDAR_MIN_Z) * inv_lz)
                if f.material_index == 3:
                    lp[col_layer] = (1.0, 1.0, 1.0, 1.0)
                else:
                    c = corner_color(cz_i, cx_i, sx, sz, f.material_index)
                    lp[col_layer] = (float(c[0]), float(c[1]), float(c[2]), 1.0)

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
        f = bm.faces.new((i_verts[k2], o_verts[k2], o_verts[k], i_verts[k]))
        f.material_index = 4
        f.smooth = False
        for lp in f.loops:
            lp[uv_tile].uv = (lp.vert.co.x / 3.2, lp.vert.co.y / 3.2)
            lp[uv_macro].uv = (0.5, 0.5)
            lp[col_layer] = (0.42, 0.47, 0.20, 1.0)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    return obj


# ---------------------------------------------------------------------------
# 2. Cobalt Mosaic Pool Tile Band & Bullnose Coping Rim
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
    s_depths = np.append(np.linspace(0.02, 0.70, 9), 0.715)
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
            # Laid along the wall normal, thick enough to clear the 25 cm facets of the plaster; the last row
            # turns under it, which leaves one clean lower edge
            e = 0.02
            sx = (float(evaluate_surface_height(px_s + e, pz_s)) - float(evaluate_surface_height(px_s - e, pz_s))) / (2 * e)
            sz = (float(evaluate_surface_height(px_s, pz_s + e)) - float(evaluate_surface_height(px_s, pz_s - e))) / (2 * e)
            nl = math.sqrt(sx * sx + sz * sz + 1.0)
            offset = (0.007 + 0.009 * float(smoothstep5((s - 0.02) / 0.2)) if s < 0.71 else -0.03) / nl
            row.append(bm.verts.new((px_s - sx * offset, -(pz_s - sz * offset), ty_surf + offset)))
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

    # Flat stones behind the bullnose, 8 mm proud of the deck, with a rounded outer edge
    stone = []
    for (tx, tz) in pts:
        _, gx, gz = _pool_sdf_grad(tx, tz)
        stone.append([bm.verts.new((tx + gx * o, -(tz + gz * o), y)) for o, y in ((0.05, 0.008), (0.30, 0.008), (0.315, 0.004), (0.32, -0.02))])
    for i in range(n_pts):
        i2 = (i + 1) % n_pts
        u0, u1 = arc[i] / 2.2, arc[i + 1] / 2.2
        for k in range(3):
            f = bm.faces.new((stone[i][k], stone[i][k + 1], stone[i2][k + 1], stone[i2][k]))
            f.normal_update()
            if f.normal.z < 0:
                f.normal_flip()
            f.smooth = True
            for lp in f.loops:
                a = i if lp.vert in stone[i] else i2
                q = stone[a].index(lp.vert)
                lp[uv_layer].uv = (u0 if a == i else u1, 0.55 + 0.12 * q)
    bm.normal_update()
    bm.to_mesh(c_mesh)
    bm.free()
    c_obj.data.materials.append(coping_mat)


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


def build_skateable_object_details(mats):
    """
    Builds ALL 4 skateable wooden backyard structures with 100% CRISP, STRAIGHT, PLANAR
    carpentry geometry (flat concrete ground underneath, straight plywood/redwood decks,
    straight vertical side walls, 2x4 timber framing, cinderblock supports, metal transition
    plates) matching `evaluate_surface_height(x, z)` to < 1 mm, plus the South brick planter wall.
    mats: [cinderblock_mat, redwood_mat, brick_mat, coping_mat, steel_plate_mat, unused, dark_timber_mat]
    """
    mesh = bpy.data.meshes.new("Dogtown_Skateable_Details")
    obj = bpy.data.objects.new("Dogtown_Skateable_Details", mesh)
    bpy.context.collection.objects.link(obj)
    for m in mats:
        obj.data.materials.append(m)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # --- 1. Crisp Planar Wooden Porch Roll-In Ramp (x in [3.4, 9.4], z in [-18.2, -9.4]) ---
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
    for i, ax in enumerate([-8.0, -2.2, 3.6, 9.4]):
        sc = 1.15 + 0.25 * math.sin(i * 1.9 + 0.5)
        _add_agave_rosette(bm_l, uv_l, (ax, 1.61, 17.48), scale=sc, mat_idx=0, seed=500 + i)

    # Two low grounded redwood planter boxes along the West & East fence corners (well outside skate lines)
    for bx, bz, sx, sz, n_ag in [(19.75, -11.6, 0.95, 3.0, 3)]:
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
    - Profiled terracotta pots with dark potting soil & 22-blade 3D agave rosettes
    - Pointed 1970s single-fin surfboard with dorsal fin leaning against the house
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
    qx, qz = -19.35, -15.2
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
    hx, hz = 14.6, -17.75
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

    # 5. Vintage 1970s Single-Fin Surfboard leaning against Ranch House at (-12.0, 0.0, -18.0)
    # Tapered pointed teardrop silhouette built from cross-section slices
    sb_cx, sb_cz = 1.25, -18.28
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
    for idx_p, (px, pz) in enumerate([(-12.45, -18.05), (9.9, -18.05), (-19.9, 5.1), (-12.6, 18.05)]):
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
# 7. Yard & neighbourhood kit: numpy mesh builder with explicit normals and vertex colours
# ---------------------------------------------------------------------------
def lin(r, g, b):
    """0-255 sRGB -> linear tuple"""
    return tuple(float(v) for v in srgb_to_linear(np.array([r, g, b]) / 255.0))


def rot_y(a):
    """Three.js rotation about +Y (local +Z turns towards +X)"""
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def _unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


class Geo:
    """Collects triangles per (object, material) in Three.js coordinates, written as one mesh per object."""

    def __init__(self):
        self.parts = {}
        self.group = "Dogtown_Yard"
        self.xf = None  # (3x3, offset) applied to everything added

    def tris(self, mat, P, N, UV, C):
        """P, N: (n*3, 3), UV: (n*3, 2), C: (3,) or (n*3, 3)"""
        P = np.asarray(P, dtype=np.float64).reshape(-1, 3)
        N = _unit(np.asarray(N, dtype=np.float64).reshape(-1, 3))
        if self.xf is not None:
            P = P @ self.xf[0].T + self.xf[1]
            N = N @ self.xf[0].T
        C = np.broadcast_to(np.asarray(C, dtype=np.float64), P.shape)
        self.parts.setdefault((self.group, mat), []).append((P, N, np.asarray(UV, dtype=np.float64).reshape(-1, 2), C))

    def mesh(self, mat, V, F, col, uv=None, smooth=True, uvscale=1.0, closed=False, N=None):
        """Indexed faces (tri/quad index tuples). Smooth = area weighted vertex normals."""
        V = np.asarray(V, dtype=np.float64)
        T = []
        for f in F:
            T.append((f[0], f[1], f[2]))
            if len(f) == 4:
                T.append((f[0], f[2], f[3]))
        T = np.asarray(T, dtype=np.int64)
        a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
        fn = np.cross(b - a, c - a)
        if closed and np.einsum("ij,ij->i", a - V.mean(0), fn).sum() < 0:
            T = T[:, ::-1]
            fn = -fn
        keep = np.linalg.norm(fn, axis=1) > 1e-12
        T, fn = T[keep], fn[keep]
        idx = T.reshape(-1)
        if N is None:
            if smooth:
                N = np.zeros_like(V)
                for k in range(3):
                    np.add.at(N, T[:, k], fn)
                nn = N[idx]
            else:
                nn = np.repeat(fn, 3, axis=0)
        else:
            nn = np.asarray(N)[idx]
        if uv is None:
            m = np.abs(np.repeat(fn, 3, axis=0))
            P = V[idx]
            ax = np.argmax(m, axis=1)
            u = np.where(ax == 0, P[:, 2], P[:, 0])
            v = np.where(ax == 1, P[:, 2], P[:, 1])
            uvs = np.stack([u, v], 1) * uvscale
        else:
            uvs = np.asarray(uv, dtype=np.float64)[idx]
        cc = np.asarray(col, dtype=np.float64)
        if cc.ndim == 2:
            cc = cc[idx]
        self.tris(mat, V[idx], nn, uvs, cc)

    def box(self, mat, c, size, col, R=None, bevel=0.008, uvscale=1.0, uvoff=(0.0, 0.0), uvrot=False):
        """Box with softly chamfered edges; normals stay flat on the faces and roll over the edge."""
        h = np.asarray(size, dtype=np.float64) * 0.5
        # Chamfers cost 32 triangles a box and cannot be seen over the fence
        b = 0.0 if self.group in ("Dogtown_Hood", "Dogtown_Far", "Dogtown_Driveway") else min(bevel, float(h.min()) * 0.45)
        R = np.eye(3) if R is None else R
        V, N, UV, ids = [], [], [], {}
        S = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
        for s in S:
            for a in range(3):
                ids[(s, a)] = len(V)
                p = np.array(s) * (h - b)
                p[a] = s[a] * h[a]
                n = np.zeros(3)
                n[a] = s[a]
                V.append(p)
                N.append(n)
                o = [k for k in (0, 1, 2) if k != a]
                q = (p[o[0]], p[o[1]]) if a != 0 else (p[2], p[1])
                q = (q[1], q[0]) if uvrot else q
                UV.append((q[0] * uvscale + uvoff[0], q[1] * uvscale + uvoff[1]))
        F = []

        def face(idx):
            P = [V[i] for i in idx]
            n = np.cross(P[1] - P[0], P[2] - P[0])
            F.append(tuple(idx) if np.dot(n, sum(P)) > 0 else tuple(reversed(idx)))

        for a in range(3):
            o = [k for k in (0, 1, 2) if k != a]
            for sg in (-1, 1):
                q = []
                for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    s = [0, 0, 0]
                    s[a], s[o[0]], s[o[1]] = sg, u, v
                    q.append(ids[(tuple(s), a)])
                face(q)
        if b > 0.0005:
            for a in range(3):  # edges parallel to axis a
                o = [k for k in (0, 1, 2) if k != a]
                for u in (-1, 1):
                    for v in (-1, 1):
                        s0, s1 = [0, 0, 0], [0, 0, 0]
                        s0[a], s1[a] = -1, 1
                        s0[o[0]] = s1[o[0]] = u
                        s0[o[1]] = s1[o[1]] = v
                        face([ids[(tuple(s0), o[0])], ids[(tuple(s1), o[0])], ids[(tuple(s1), o[1])], ids[(tuple(s0), o[1])]])
            for s in S:
                face([ids[(s, 0)], ids[(s, 1)], ids[(s, 2)]])
        self.mesh(mat, np.array(V) @ R.T + np.asarray(c), F, col, uv=UV, N=np.array(N) @ R.T)

    def lathe(self, mat, c, prof, col, seg=20, R=None, crease=0.6, arc=None):
        """Revolves (radius, y) points around Y; sharp profile corners keep a crease."""
        prof = [np.array(p, dtype=np.float64) for p in prof]
        runs, cur = [], [prof[0]]
        for i in range(1, len(prof)):
            cur.append(prof[i])
            if i < len(prof) - 1:
                a, b = prof[i] - prof[i - 1], prof[i + 1] - prof[i]
                if np.dot(a, b) < math.cos(crease) * np.linalg.norm(a) * np.linalg.norm(b):
                    runs.append(cur)
                    cur = [prof[i]]
        runs.append(cur)
        R = np.eye(3) if R is None else R
        ang = np.linspace(0, math.tau, seg + 1)
        for run in runs:
            pts = np.array(run)
            t = np.gradient(pts, axis=0) if len(pts) > 2 else np.repeat((pts[1] - pts[0])[None], 2, 0)
            nr, ny = t[:, 1], -t[:, 0]
            V, N, UV, F = [], [], [], []
            for i in range(len(pts)):
                for k in range(seg + 1):
                    ca, sa = math.cos(ang[k]), math.sin(ang[k])
                    V.append((ca * pts[i, 0], pts[i, 1], sa * pts[i, 0]))
                    N.append((ca * nr[i], ny[i], sa * nr[i]))
                    UV.append((k / seg, i / max(1, len(pts) - 1)))
            for i in range(len(pts) - 1):
                for k in range(seg):
                    a, b = i * (seg + 1) + k, (i + 1) * (seg + 1) + k
                    F.append((a, b, b + 1, a + 1))
            self.mesh(mat, np.array(V) @ R.T + np.asarray(c), F, col, uv=UV, N=np.array(N) @ R.T)

    def cyl(self, mat, c, r, h, col, seg=14, R=None, r2=None):
        r2 = r if r2 is None else r2
        self.lathe(mat, c, [(0, -h / 2), (r, -h / 2), (r2, h / 2), (0, h / 2)], col, seg, R)

    def tube(self, mat, path, r, col, seg=8, caps=True):
        P = np.asarray(path, dtype=np.float64)
        n = len(P)
        r = np.broadcast_to(np.asarray(r, dtype=np.float64), (n,))
        T = _unit(np.gradient(P, axis=0))
        nv = np.cross(T[0], (0, 1, 0) if abs(T[0][1]) < 0.9 else (1, 0, 0))
        V, UV, F = [], [], []
        L = 0.0
        for i in range(n):
            nv = _unit(nv - T[i] * np.dot(nv, T[i]))
            bv = np.cross(T[i], nv)
            if i:
                L += np.linalg.norm(P[i] - P[i - 1])
            for k in range(seg + 1):
                a = math.tau * k / seg
                V.append(P[i] + (nv * math.cos(a) + bv * math.sin(a)) * r[i])
                UV.append((k / seg, L))
        V = np.array(V)
        N = _unit(V - np.repeat(P, seg + 1, 0))
        for i in range(n - 1):
            for k in range(seg):
                a, b = i * (seg + 1) + k, (i + 1) * (seg + 1) + k
                F.append((a, a + 1, b + 1, b))
        self.mesh(mat, V, F, col, uv=UV, N=N)
        if caps:
            for i, sg in ((0, -1), (n - 1, 1)):
                ring = [V[i * (seg + 1) + k] for k in range(seg)]
                f = list(range(seg))
                self.mesh(mat, ring + [P[i]], [(k, (k + 1) % seg, seg)[::1 if sg > 0 else -1] for k in f], col, smooth=False)

    def loft(self, mat, rings, col, caps=True, uv=None):
        """Closed cross sections (same point count) joined into one smooth body."""
        rings = [np.asarray(r, dtype=np.float64) for r in rings]
        m = len(rings[0])
        V = np.concatenate(rings)
        F = []
        for i in range(len(rings) - 1):
            for k in range(m):
                k2 = (k + 1) % m
                F.append((i * m + k, i * m + k2, (i + 1) * m + k2, (i + 1) * m + k))
        if caps:
            for base, rev in ((0, True), ((len(rings) - 1) * m, False)):
                c = len(V)
                V = np.concatenate([V, V[base : base + m].mean(0, keepdims=True)])
                for k in range(m):
                    t = (base + k, base + (k + 1) % m, c)
                    F.append(t[::-1] if rev else t)
        self.mesh(mat, V, F, col, closed=True)

    def cards(self, mat, C, U, W, cells, cols, N, grid=4):
        """Leaf cards: centre, half axis U (right), half axis W (up), atlas cell, colour and shading normal each."""
        C, U, W, N = (np.asarray(v, dtype=np.float64) for v in (C, U, W, N))
        cells = np.asarray(cells)
        n = len(C)
        q = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
        P = np.stack([C + U * a + W * b for a, b in q], 1)
        e = 0.004
        u0 = (cells % grid) / grid
        v1 = 1.0 - (cells // grid) / grid
        s = 1.0 / grid
        uv = np.stack([np.stack([u0 + (e + (a + 1) / 2 * (s - 2 * e)), v1 - s + (e + (b + 1) / 2 * (s - 2 * e))], 1) for a, b in q], 1)
        cols = np.broadcast_to(np.asarray(cols, dtype=np.float64), (n, 3))
        shade = np.stack([cols * (0.86 if b < 0 else 1.06) for _, b in q], 1)
        t = [0, 1, 2, 0, 2, 3]
        self.tris(mat, P[:, t].reshape(-1, 3), np.repeat(N, 6, 0), uv[:, t].reshape(-1, 2), np.clip(shade[:, t].reshape(-1, 3), 0, 1))

    def write(self, mats):
        """One Blender mesh per object with custom normals and a float colour attribute."""
        groups = {}
        for (g, m), lst in self.parts.items():
            groups.setdefault(g, []).append((m, lst))
        for g, lst in groups.items():
            P = np.concatenate([p[0] for _, L in lst for p in L])
            N = np.concatenate([p[1] for _, L in lst for p in L])
            UV = np.concatenate([p[2] for _, L in lst for p in L])
            C = np.concatenate([p[3] for _, L in lst for p in L])
            cnt = [sum(len(p[0]) for p in L) // 3 for _, L in lst]
            n = len(P)
            me = bpy.data.meshes.new(g)
            me.vertices.add(n)
            me.vertices.foreach_set("co", np.stack([P[:, 0], -P[:, 2], P[:, 1]], 1).astype(np.float32).ravel())
            me.loops.add(n)
            me.loops.foreach_set("vertex_index", np.arange(n, dtype=np.int32))
            me.polygons.add(n // 3)
            me.polygons.foreach_set("loop_start", np.arange(0, n, 3, dtype=np.int32))
            me.polygons.foreach_set("material_index", np.repeat(np.arange(len(lst)), cnt).astype(np.int32))
            for m, _ in lst:
                me.materials.append(mats[m])
            me.update(calc_edges=True)
            me.uv_layers.new(name="UVMap").data.foreach_set("uv", UV.astype(np.float32).ravel())
            ca = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
            ca.data.foreach_set("color", np.concatenate([np.clip(C, 0, 1), np.ones((n, 1))], 1).astype(np.float32).ravel())
            me.normals_split_custom_set(np.stack([N[:, 0], -N[:, 2], N[:, 1]], 1).tolist())
            ob = bpy.data.objects.new(g, me)
            bpy.context.collection.objects.link(ob)
            print(f"  {g}: {n // 3:,} tris, {len(lst)} materials")


# --- Textures -----------------------------------------------------------------
def _stamp_leaf(img, x, y, ln, w, ang, col, vein=0.18, blunt=0.0, fold=0.22):
    """One lens-shaped leaf with midrib and a light and a dark half."""
    s = img.shape[0]
    r = int(ln) + 3
    x0, x1, y0, y1 = max(0, int(x) - r), min(s, int(x) + r), max(0, int(y) - r), min(s, int(y) + r)
    if x1 <= x0 or y1 <= y0:
        return
    yy, xx = np.mgrid[y0:y1, x0:x1]
    dx, dy = xx - x, yy - y
    c, sn = math.cos(ang), math.sin(ang)
    t = (dx * c + dy * sn) / ln
    d = (-dx * sn + dy * c) / w
    prof = np.sqrt(np.clip(np.sin(np.clip(t, 0, 1) ** (0.8 + blunt) * math.pi), 0, 1))
    m = (t > 0) & (t < 1) & (np.abs(d) < prof)
    if not m.any():
        return
    sh = 1.0 + fold * np.sign(d) * np.clip(np.abs(d) * 3, 0, 1) + vein * np.exp(-((d / 0.13) ** 2)) - 0.12 * (1 - t)
    for k in range(3):
        img[y0:y1, x0:x1, k][m] = np.clip(col[k] * sh, 0, 1)[m]
    img[y0:y1, x0:x1, 3][m] = 1.0


def _stem(img, p0, p1, w, col):
    n = int(max(abs(p1[0] - p0[0]), abs(p1[1] - p0[1]))) + 1
    for i in range(n):
        t = i / n
        x, y = p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t
        img[int(max(0, y - w)) : int(y + w), int(max(0, x - w)) : int(x + w), :3] = col
        img[int(max(0, y - w)) : int(y + w), int(max(0, x - w)) : int(x + w), 3] = 1


# Atlas cells, 4 x 4
F_LEAF, F_LEAF2, F_JACA, F_JACA2, F_BOUG, F_BOUG2, F_ORANGE, F_CYPRESS = range(8)
F_GRASS, F_WEED, F_FERN, F_CLUMP, F_STREL, F_LAV, F_IVY, F_PETAL = range(8, 16)


def generate_foliage_atlas():
    S = 512
    rng = np.random.default_rng(77)

    def cell():
        return np.zeros((S, S, 4), dtype=np.float32)

    def jit(c, a):
        return np.clip(np.array(c) + rng.uniform(-a, a) + rng.uniform(-a * 0.3, a * 0.3, 3), 0, 1)

    def sprig(cols, ln, w, n, spread=0.8, stem=(0.32, 0.27, 0.17), twigs=6):
        im = cell()
        for t in range(twigs):
            a = -math.pi / 2 + (t - (twigs - 1) / 2) / twigs * 2.6 * spread + rng.uniform(-0.12, 0.12)
            L = S * rng.uniform(0.36, 0.47)
            o = np.array([S * 0.5, S * 0.60])
            e = o + np.array([math.cos(a), math.sin(a)]) * L
            _stem(im, o, e, 2.5, stem)
            for k in range(n):
                f = (k + 1) / n
                p = o + (e - o) * f
                for sd in (-1, 1):
                    ll = ln * rng.uniform(0.75, 1.15)
                    _stamp_leaf(im, p[0], p[1], ll, w * ll / ln, a + sd * rng.uniform(0.5, 1.25), jit(cols[rng.integers(len(cols))], 0.05))
            _stamp_leaf(im, e[0], e[1], ln, w, a, jit(cols[0], 0.05))
        return im

    G = [(0.38, 0.50, 0.22), (0.32, 0.45, 0.20), (0.46, 0.56, 0.26)]
    cells = [cell() for _ in range(16)]
    cells[F_LEAF] = sprig(G, 74, 21, 6)
    cells[F_LEAF2] = sprig([(0.34, 0.46, 0.24), (0.42, 0.52, 0.25)], 50, 17, 8, twigs=8)
    # Jacaranda: loose panicles of violet-blue trumpets on bare twigs
    for ci, dens in ((F_JACA, 95), (F_JACA2, 58)):
        im = cell()
        if ci == F_JACA2:
            for t in range(4):
                a = -math.pi / 2 + (t - 1.5) * 0.6
                o = np.array([S * 0.5, S * 0.8])
                e = o + np.array([math.cos(a), math.sin(a)]) * S * 0.6
                _stem(im, o, e, 1.6, (0.30, 0.36, 0.16))
                for k in range(16):
                    p = o + (e - o) * (k + 2) / 18
                    for sd in (-1, 1):
                        _stamp_leaf(im, p[0], p[1], 38, 8, a + sd * 1.1, jit((0.42, 0.55, 0.24), 0.04))
        for c in range(9 if ci == F_JACA else 6):
            cx, cy = S * 0.5 + rng.normal(0, S * 0.16), S * 0.5 + rng.normal(0, S * 0.16)
            for k in range(dens // 5 + 6):
                x, y = cx + rng.normal(0, S * 0.055), cy + rng.normal(0, S * 0.065)
                v = rng.uniform(0, 1)
                _stamp_leaf(im, x, y, rng.uniform(26, 40), rng.uniform(8, 13), rng.uniform(0, math.tau), jit((0.56 + 0.16 * v, 0.44 + 0.17 * v, 0.80 + 0.12 * v), 0.04), vein=0.25, blunt=0.5)
        cells[ci] = im
    # Bougainvillea: papery bracts in threes
    for ci, nb in ((F_BOUG, 120), (F_BOUG2, 60)):
        im = sprig([(0.30, 0.43, 0.19), (0.38, 0.50, 0.22)], 46, 18, 5 if ci == F_BOUG else 8, twigs=6)
        for k in range(nb):
            x, y = S * 0.5 + rng.normal(0, S * 0.17), S * 0.5 + rng.normal(0, S * 0.17)
            a = rng.uniform(0, math.tau)
            c = jit((0.86, 0.16, 0.50) if rng.random() < 0.75 else (0.93, 0.30, 0.60), 0.06)
            for j in range(3):
                _stamp_leaf(im, x, y, rng.uniform(26, 34), 15, a + j * math.tau / 3, c * rng.uniform(0.85, 1.08), vein=0.12, blunt=0.1, fold=0.12)
            _stamp_leaf(im, x - 4, y, 9, 4, a, (0.95, 0.92, 0.70), vein=0)
        cells[ci] = im
    im = sprig([(0.26, 0.42, 0.16), (0.33, 0.48, 0.19), (0.20, 0.36, 0.14)], 82, 27, 5)
    yy, xx = np.mgrid[0:S, 0:S]
    for fx, fy in ((190, 260), (330, 215), (285, 370)):
        d2 = ((xx - fx) ** 2 + (yy - fy) ** 2) / 42.0**2
        m = d2 < 1
        sh = np.clip(0.72 + 0.42 * np.sqrt(np.clip(1 - d2, 0, 1)) - 0.10 * ((yy - fy) / 42.0) - 0.05 * (xx - fx) / 42.0, 0, 1.1)
        for k, v in enumerate((0.98, 0.56, 0.10)):
            im[:, :, k][m] = np.clip(v * sh, 0, 1)[m]
        im[:, :, 3][m] = 1
    cells[F_ORANGE] = im
    im = cell()  # cypress spray: dense, fine, pointing up
    for k in range(420):
        t = rng.uniform(0.05, 0.98)
        x = S * 0.5 + rng.normal(0, S * 0.15 * (1.15 - t))
        _stamp_leaf(im, x, S * (0.99 - t * 0.8), rng.uniform(34, 66), 7, -math.pi / 2 + (x - S / 2) / S * 2.2 + rng.normal(0, 0.18), jit((0.26, 0.37, 0.21), 0.07), vein=0.05)
    cells[F_CYPRESS] = im
    for ci, n, wd, h in ((F_GRASS, 150, 5.5, 0.86), (F_WEED, 70, 7, 0.7)):
        im = cell()
        for k in range(n):
            x = S * rng.uniform(0.08, 0.92)
            f = 1 - 0.55 * abs(x / S - 0.5) * 2
            _stamp_leaf(im, x, S * 0.995, S * h * f * rng.uniform(0.45, 1.0), wd, -math.pi / 2 + rng.normal(0, 0.2) + (x / S - 0.5) * 0.7, jit((0.44, 0.55, 0.25) if rng.random() < 0.8 else (0.62, 0.60, 0.34), 0.07), vein=0.06)
        if ci == F_WEED:
            for k in range(16):
                x, y = S * rng.uniform(0.2, 0.8), S * rng.uniform(0.3, 0.6)
                for j in range(7):
                    _stamp_leaf(im, x, y, 15, 5, j * math.tau / 7, (0.97, 0.80, 0.22), vein=0)
        cells[ci] = im
    im = cell()  # sword fern
    for t in range(9):
        a = -math.pi / 2 + (t - 4) * 0.3
        o = np.array([S * 0.5, S * 0.97])
        L = S * (0.86 - 0.05 * abs(t - 4))
        for k in range(26):
            f = k / 26
            aa = a + (t - 4) * 0.07 * f * 2
            p = o + np.array([math.cos(aa), math.sin(aa)]) * L * f
            for sd in (-1, 1):
                _stamp_leaf(im, p[0], p[1], 46 * (1.05 - f), 7, aa + sd * 1.15, jit((0.34, 0.48, 0.20), 0.05))
    cells[F_FERN] = im
    im = cell()  # dense clump for faraway crowns
    for k in range(900):
        r = S * 0.42 * math.sqrt(rng.random())
        a = rng.uniform(0, math.tau)
        x, y = S * 0.5 + math.cos(a) * r, S * 0.5 + math.sin(a) * r * 0.9
        v = 0.75 + 0.45 * (0.5 - (y / S - 0.5))
        _stamp_leaf(im, x, y, rng.uniform(22, 38), 10, rng.uniform(0, math.tau), jit(np.array((0.36, 0.45, 0.24)) * v, 0.06))
    cells[F_CLUMP] = im
    im = cell()  # bird of paradise: paddles and orange crane heads
    for t in range(9):
        a = -math.pi / 2 + (t - 4) * 0.17 + rng.normal(0, 0.03)
        L = S * rng.uniform(0.34, 0.52)
        o = np.array([S * 0.5 + (t - 4) * 9, S * 0.98])
        e = o + np.array([math.cos(a), math.sin(a)]) * L
        _stem(im, o, e, 3.5, (0.36, 0.47, 0.24))
        _stamp_leaf(im, e[0], e[1], S * 0.40, 34, a + (t - 4) * 0.05, jit((0.30, 0.45, 0.22), 0.05), vein=0.35)
    for x, y, d in ((150, 150, -1), (345, 110, 1), (250, 70, 1)):
        _stem(im, (S * 0.5, S * 0.95), (x, y), 3, (0.38, 0.48, 0.26))
        _stamp_leaf(im, x - d * 10, y, 86, 11, 0.1 if d > 0 else math.pi - 0.1, (0.42, 0.40, 0.28))
        for j in range(4):
            _stamp_leaf(im, x, y, 74, 11, (-math.pi / 2) + d * (0.15 + j * 0.27), (0.98, 0.50, 0.08), vein=0.1)
        _stamp_leaf(im, x, y, 60, 6, -math.pi / 2 + d * 0.75, (0.20, 0.28, 0.75), vein=0)
    cells[F_STREL] = im
    im = cell()  # lavender
    for k in range(60):
        x = S * rng.uniform(0.12, 0.88)
        a = -math.pi / 2 + (x / S - 0.5) * 0.9 + rng.normal(0, 0.06)
        L = S * rng.uniform(0.5, 0.85) * (1 - 0.4 * abs(x / S - 0.5))
        o = np.array([S * 0.5 + (x - S * 0.5) * 0.5, S * 0.99])
        e = o + np.array([math.cos(a), math.sin(a)]) * L
        _stem(im, o, e, 1.5, (0.42, 0.50, 0.36))
        for j in range(9):
            p = o + (e - o) * (0.70 + 0.30 * j / 9)
            for sd in (-1, 1):
                _stamp_leaf(im, p[0], p[1], 15, 6, a + sd * 0.9, jit((0.50, 0.40, 0.74), 0.06), vein=0.05)
    cells[F_LAV] = im
    cells[F_IVY] = sprig([(0.28, 0.42, 0.18), (0.36, 0.50, 0.22)], 58, 27, 7, spread=1.3, twigs=8)
    im = cell()  # fallen petals, lying flat
    for k in range(46):
        _stamp_leaf(im, S * rng.uniform(0.08, 0.92), S * rng.uniform(0.08, 0.92), rng.uniform(18, 30), rng.uniform(6, 9), rng.uniform(0, math.tau), jit((0.60, 0.48, 0.84), 0.06), blunt=0.4)
    cells[F_PETAL] = im

    A = np.zeros((1024, 1024, 4), dtype=np.float32)
    for i, im in enumerate(cells):
        im[:3] = im[-3:] = 0
        im[:, :3] = im[:, -3:] = 0
        im = dilate_alpha_rgb(im, iterations=8)
        # average leaf tone under the holes: keeps mipmaps free of dark fringes
        m = im[:, :, 3] > 0.5
        far = im[:, :, :3].sum(2) < 0.01
        im[far, :3] = im[m][:, :3].mean(0)
        small = im.reshape(256, 2, 256, 2, 4).mean(axis=(1, 3))
        r, c = divmod(i, 4)
        A[r * 256 : r * 256 + 256, c * 256 : c * 256 + 256] = small
    return numpy_to_blender_image("Dogtown_Foliage_RGBA", A, non_color=False)


def generate_yard_textures():
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u, v = (xx + 0.5) / s, (yy + 0.5) / s
    n1 = periodic_fbm(s, s, 12, 4, seed=801)
    n2 = periodic_fbm(s, s, 64, 3, seed=802)
    # Lawn: short blades, neutral enough to be tinted by the vertex colour
    streak = periodic_value_noise(s, s, 170, 60, seed=803) * 2 - 1
    streak2 = periodic_value_noise(s, s, 90, 150, seed=804) * 2 - 1
    g = 0.72 + 0.10 * n1 + 0.13 * n2 + 0.13 * streak + 0.09 * streak2
    grass = np.clip(np.stack([g * 0.96, g, g * 0.74], -1), 0, 1)
    grass_a = numpy_to_blender_image("Dogtown_Lawn_Albedo", grass, False)
    grass_n = numpy_to_blender_image("Dogtown_Lawn_Normal", height_to_normal(0.6 * n2 + 0.7 * streak + 0.5 * streak2, 2.4), True)
    # Sawn, weathered cedar without board gaps: every picket brings its own edge
    ringw = periodic_value_noise(s, s, 26, 2, seed=805) * 2 - 1
    fine = periodic_value_noise(s, s, 150, 5, seed=806) * 2 - 1
    fine2 = periodic_value_noise(s, s, 256, 14, seed=807) * 2 - 1
    k = 0.80 + 0.07 * ringw + 0.06 * fine + 0.045 * fine2 + 0.03 * n1
    for kx, ky in ((90, 120), (300, 390), (430, 200)):
        d = np.hypot((xx - kx) * 1.5, (yy - ky) * 0.8)
        k -= 0.32 * np.exp(-((d / 9) ** 2)) + 0.06 * np.sin(d * 0.6) * np.exp(-((d / 26) ** 2))
    plank = np.clip(np.stack([k, k * 0.955, k * 0.89], -1), 0, 1)
    plank_a = numpy_to_blender_image("Dogtown_Plank_Albedo", plank, False)
    plank_n = numpy_to_blender_image("Dogtown_Plank_Normal", height_to_normal(0.5 * fine + 0.5 * fine2 + 0.3 * ringw, 1.5), True)
    # Asphalt shingles, 8 courses per tile
    rows = 8.0
    r = np.floor(v * rows)
    fv = v * rows - r
    cu = u * 10 + 0.37 * r
    ci = np.floor(cu) % 10
    fu = cu - np.floor(cu)
    rnd = np.modf(np.abs(np.sin(ci * 12.9 + r * 78.2) * 43758.5))[0]
    gap = np.exp(-((np.minimum(fu, 1 - fu) / 0.03) ** 2)) * (fv > 0.12)
    lip = np.exp(-(((1 - fv) / 0.10) ** 2))
    t = 0.80 + 0.16 * (rnd - 0.5) + 0.12 * n2 - 0.38 * lip - 0.32 * gap
    sh_a = numpy_to_blender_image("Dogtown_Shingle_Albedo", np.clip(np.repeat(t[..., None], 3, -1), 0, 1), False)
    sh_n = numpy_to_blender_image("Dogtown_Shingle_Normal", height_to_normal(1.6 * fv - 2.0 * gap + 0.35 * n2, 2.0), True)
    # Clapboard siding, 8 boards per tile
    fv = np.modf(v * 8)[0]
    line = np.exp(-(((1 - fv) / 0.05) ** 2))
    t = 0.90 + 0.02 * n1 + 0.02 * fine - 0.34 * line
    sd_a = numpy_to_blender_image("Dogtown_Siding_Albedo", np.clip(np.repeat(t[..., None], 3, -1), 0, 1), False)
    sd_n = numpy_to_blender_image("Dogtown_Siding_Normal", height_to_normal(2.2 * fv + 0.05 * fine, 1.8), True)
    return grass_a, grass_n, plank_a, plank_n, sh_a, sh_n, sd_a, sd_n


# --- Plants ---------------------------------------------------------------------
def canopy(G, rng, blobs, n, size, cells, colA, colB, up=0.35, inner=0.55, mat="foliage"):
    """Leaf cards over a set of ellipsoids (centre, radii); shading normals follow the crown, not the card."""
    vol = np.array([b[1][0] * b[1][1] * b[1][2] for b in blobs]) ** (2 / 3)
    pick = rng.choice(len(blobs), n, p=vol / vol.sum())
    d = _unit(rng.normal(0, 1, (n, 3)))
    r = rng.uniform(inner**2, 1.0, n) ** 0.5
    c0 = np.array([b[0] for b in blobs])[pick]
    rad = np.array([b[1] for b in blobs])[pick]
    C = c0 + d * r[:, None] * rad
    allc = np.average(np.array([b[0] for b in blobs]), axis=0, weights=vol)
    out = _unit(_unit(d / rad) * 0.7 + _unit(C - allc) * 0.5 + np.array([0, up, 0]))
    fn = _unit(out + rng.normal(0, 0.75, (n, 3)))
    U = _unit(np.cross(rng.normal(0, 1, (n, 3)) * np.array([1, 0.35, 1]), fn))
    W = np.cross(fn, U)
    W *= np.where(W[:, 1:2] < -0.2, -1, 1)
    s = size * rng.uniform(0.7, 1.25, n)
    lo, hi = C[:, 1].min(), C[:, 1].max()
    ao = (0.50 + 0.5 * ((r - inner) / (1 - inner))) * (0.72 + 0.36 * (C[:, 1] - lo) / max(0.1, hi - lo))
    mixc = rng.random(n)[:, None]
    col = (np.array(colA) * (1 - mixc) + np.array(colB) * mixc) * ao[:, None] * rng.uniform(0.88, 1.12, (n, 1))
    G.cards(mat, C, U * s[:, None], W * s[:, None], rng.choice(cells, n), col, out)


BARK = lin(112, 96, 80)


def limb_tree(G, rng, x, z, y0, trunk_h, blobs, r0=0.2, bark=BARK, lean=(0.0, 0.0)):
    """Trunk that forks into one bent limb per crown blob."""
    fork = np.array([x + lean[0], y0 + trunk_h, z + lean[1]])
    G.tube("paint", [(x, y0 - 0.2, z), (x + lean[0] * 0.25, y0 + trunk_h * 0.45, z + lean[1] * 0.3), tuple(fork)], [r0 * 1.45, r0 * 1.02, r0 * 0.9], bark, seg=9)
    for c, rad in blobs:
        c = np.array(c)
        mid = fork * 0.5 + c * 0.5 + np.array([rng.normal(0, 0.15), -0.12 * np.linalg.norm(c - fork), rng.normal(0, 0.15)])
        G.tube("paint", [fork - [0, 0.15, 0], mid, c + [0, rad[1] * 0.35, 0]], [r0 * 0.62, r0 * 0.4, r0 * 0.12], bark, seg=6, caps=False)


def jacaranda(G, rng, x, z, h, r, n, lean=(0, 0)):
    blobs = []
    for k in range(6):
        a = k * math.tau / 5 + rng.uniform(-0.3, 0.3)
        q = 0.58 if k < 5 else 0
        blobs.append(((x + lean[0] + math.cos(a) * r * q, h * (0.70 if k < 5 else 0.86) + rng.uniform(-0.4, 0.4), z + lean[1] + math.sin(a) * r * q), (r * 0.52, r * 0.34, r * 0.52)))
    limb_tree(G, rng, x, z, -0.1, h * 0.38, blobs, 0.22, lin(104, 92, 80), lean=(lean[0] * 0.5, lean[1] * 0.5))
    canopy(G, rng, blobs, n, 0.52, [F_JACA, F_JACA, F_JACA2], (1, 0.98, 1), (0.86, 0.84, 1.0), up=0.5)


def ficus(G, rng, x, z, h, r, n, colA=(0.62, 0.72, 0.50), colB=(0.95, 1.0, 0.72), size=0.62, cells=(F_LEAF, F_LEAF2)):
    blobs = [((x, h * 0.72, z), (r * 0.72, h * 0.25, r * 0.72))]
    for k in range(5):
        a = k * math.tau / 5 + rng.uniform(-0.3, 0.3)
        blobs.append(((x + math.cos(a) * r * 0.55, h * rng.uniform(0.5, 0.68), z + math.sin(a) * r * 0.55), (r * 0.5, h * 0.19, r * 0.5)))
    limb_tree(G, rng, x, z, -0.1, h * 0.34, blobs, 0.05 * r + 0.08)
    canopy(G, rng, blobs, n, size, list(cells), colA, colB)


def cypress(G, rng, x, z, h, r, n):
    G.tube("paint", [(x, -0.2, z), (x, h * 0.5, z)], [0.14, 0.05], BARK, seg=6)
    t = rng.random(n) ** 0.85
    a = rng.uniform(0, math.tau, n)
    rr = r * np.sin(np.clip(0.12 + t * 0.88, 0, 1) ** 0.75 * math.pi) ** 0.62 * rng.uniform(0.6, 1.0, n)
    C = np.stack([x + np.cos(a) * rr, 0.25 + t * (h - 0.5), z + np.sin(a) * rr], 1)
    out = _unit(np.stack([np.cos(a), np.full(n, 0.35), np.sin(a)], 1))
    U = _unit(np.stack([-np.sin(a), rng.normal(0, 0.15, n), np.cos(a)], 1) + rng.normal(0, 0.35, (n, 3)))
    W = _unit(np.array([0, 1, 0]) + out * 0.12 + rng.normal(0, 0.10, (n, 3)))
    s = rng.uniform(0.38, 0.6, n)
    col = np.array([0.72, 0.80, 0.70]) * (rng.uniform(0.7, 1.1, n) * (0.7 + 0.35 * t))[:, None]
    G.cards("foliage", C, U * (s * 0.62)[:, None], W * s[:, None], np.full(n, F_CYPRESS), col, out)


def tufts(G, rng, pts, size, cells, col=(0.9, 0.95, 0.75), var=0.2, upn=0.8):
    """Two crossed upright cards per point (x, y, z)."""
    pts = np.asarray(pts, dtype=np.float64)
    n = len(pts)
    a = rng.uniform(0, math.pi, n)
    s = size * rng.uniform(0.7, 1.25, n)
    cl = rng.choice(cells, n)
    cc = np.asarray(col) * rng.uniform(1 - var, 1 + var, (n, 1))
    for q in (0, math.pi / 2):
        U = np.stack([np.cos(a + q), np.zeros(n), np.sin(a + q)], 1) * s[:, None]
        W = np.stack([rng.normal(0, 0.08, n), np.ones(n), rng.normal(0, 0.08, n)], 1) * s[:, None]
        N = _unit(np.stack([rng.normal(0, 0.3, n), np.full(n, upn), rng.normal(0, 0.3, n)], 1))
        G.cards("foliage", pts + W * 0.96, U, W, cl, cc, N)


def climber(G, rng, axis, pos, a0, a1, inward, n, cells=(F_BOUG, F_BOUG, F_BOUG2), h=(0.5, 2.55), colA=(1, 1, 1), colB=(0.85, 0.85, 0.85), size=0.30):
    """Plant spilling over a fence: a rolling mass on top, hanging streamers on the yard side."""
    L = a1 - a0
    t = rng.random(n)
    env = np.sin(np.clip(t, 0.02, 0.98) * math.pi) ** 0.45 * (0.80 + 0.2 * np.sin(t * 17 + a0) + 0.12 * np.sin(t * 41 + a0))
    top = h[0] + (h[1] - h[0]) * env
    f = rng.random(n) ** 0.62
    y = top * f + (h[1] - 1.7 * env) * (1 - f) + 0.12
    bulge = (0.10 + 0.42 * np.exp(-(((y - 2.2) / 0.65) ** 2))) * env * rng.uniform(0.25, 1, n)
    side = np.where((y > 2.05) & (rng.random(n) < 0.35), -1.0, 1.0)
    off = pos + inward * bulge * side
    along = a0 + t * L
    C = np.stack([off, y, along] if axis == "x" else [along, y, off], 1)
    nrm = np.array([inward, 0.6, 0]) if axis == "x" else np.array([0, 0.6, inward])
    out = _unit(nrm * np.where(side > 0, 1, 0.4)[:, None] + rng.normal(0, 0.28, (n, 3)))
    fn = _unit(out + rng.normal(0, 0.55, (n, 3)))
    U = _unit(np.cross(rng.normal(0, 1, (n, 3)), fn))
    W = np.cross(fn, U)
    s = size * rng.uniform(0.7, 1.3, n)
    m = rng.random(n)[:, None]
    col = (np.array(colA) * (1 - m) + np.array(colB) * m) * (0.62 + 0.40 * bulge / max(1e-3, bulge.max()))[:, None] * rng.uniform(0.85, 1.1, (n, 1))
    G.cards("foliage", C, U * s[:, None], W * s[:, None], rng.choice(cells, n), col, out)


# --- Neighbourhood ----------------------------------------------------------------
TRIM = lin(236, 230, 218)


def gable_block(G, cx, cz, w, d, wall, pitch, ridge, wallc, roofc, base=-0.15, over=0.5, siding=True, trim=TRIM):
    """Gabled house body; `ridge` 'x' or 'z' is the ridge direction. Roof with overhang, thickness and barge boards."""
    m = "siding" if siding else "paint"
    # Local frame: ridge along local x
    if ridge == "x":
        hl, hw = w / 2, d / 2
        R = np.eye(3)
    else:
        hl, hw = d / 2, w / 2
        R = rot_y(math.pi / 2)
    O = np.array([cx, base, cz])

    def T(V):
        return np.asarray(V, dtype=np.float64) @ R.T + O

    H = wall - base
    rise = hw * pitch
    k = 1 / 1.2
    for sg in (-1, 1):
        V = [(-hl, 0, sg * hw), (hl, 0, sg * hw), (hl, H, sg * hw), (-hl, H, sg * hw)]
        G.mesh(m, T(V), [(0, 1, 2, 3)[::sg]], wallc, uv=[(p[0] * k, p[1] * k) for p in V], smooth=False)
        V = [(sg * hl, 0, -hw), (sg * hl, 0, hw), (sg * hl, H, hw), (sg * hl, H + rise, 0), (sg * hl, H, -hw)]
        F = [(0, 4, 3), (0, 3, 2), (0, 2, 1)]
        G.mesh(m, T(V), [f[::sg] for f in F], wallc, uv=[(p[2] * k, p[1] * k) for p in V], smooth=False)
        # Louvred gable vent
        G.box("paint", T([(sg * (hl + 0.02), H + rise * 0.45, 0)])[0], (0.05, 0.55, 0.42), trim, R=R, bevel=0.01)
        for j in range(5):
            G.box("paint", T([(sg * (hl + 0.045), H + rise * 0.45 - 0.18 + j * 0.09, 0)])[0], (0.03, 0.03, 0.32), tuple(c * 0.35 for c in trim), R=R, bevel=0)
    ew, el, th = hw + over, hl + over, 0.12
    ye, yr = H - over * pitch, H + rise
    sl = math.hypot(ew, yr - ye)
    for sg in (-1, 1):
        V = [(-el, ye + th, sg * ew), (el, ye + th, sg * ew), (el, yr + th, 0), (-el, yr + th, 0)]
        G.mesh("shingle", T(V), [(0, 1, 2, 3)[::sg]], roofc, uv=[(V[0][0] / 1.6, 0), (V[1][0] / 1.6, 0), (V[2][0] / 1.6, sl / 1.6), (V[3][0] / 1.6, sl / 1.6)], smooth=False)
        V = [(-el, ye - 0.02, sg * ew), (el, ye - 0.02, sg * ew), (el, yr - 0.02, 0), (-el, yr - 0.02, 0)]
        G.mesh("paint", T(V), [(0, 1, 2, 3)[::-sg]], tuple(c * 0.6 for c in trim), smooth=False)
        # Gutter board and barge boards
        G.box("paint", T([(0, ye + 0.05, sg * ew)])[0], (2 * el, 0.17, 0.05), trim, R=R, bevel=0.01)
        a = math.atan2(yr - ye, ew)
        for e in (-1, 1):
            G.box("paint", T([(e * el, (ye + yr) / 2 + 0.05, sg * ew / 2)])[0], (0.05, 0.19, sl + 0.05), trim, R=R @ rot_x(sg * a), bevel=0.01)
    G.box("paint", T([(0, yr + th + 0.01, 0)])[0], (2 * el, 0.07, 0.24), tuple(c * 0.8 for c in roofc), R=R, bevel=0.03)
    return H + rise + base


def window(G, x, y, z, w, h, face, lit, trim=TRIM, shutters=None):
    """Sash window; face = outward direction as yaw (0 = +Z)."""
    R = rot_y(face)
    O = np.array([x, y, z])

    def B(m, c, s, col, b=0.008):
        G.box(m, np.asarray(c) @ R.T + O, s, col, R=R, bevel=b)

    B("window", (0, 0, 0.02), (w, h, 0.03), lit, 0)
    for sx in (-1, 1):
        B("paint", (sx * (w / 2 + 0.03), 0, 0.045), (0.09, h + 0.12, 0.08), trim)
        if shutters is not None:
            B("paint", (sx * (w / 2 + 0.32), 0, 0.04), (0.42, h + 0.06, 0.05), shutters)
    B("paint", (0, h / 2 + 0.05, 0.05), (w + 0.2, 0.11, 0.10), trim)
    B("paint", (0, -h / 2 - 0.05, 0.07), (w + 0.26, 0.07, 0.15), trim)
    B("paint", (0, 0, 0.05), (w, 0.045, 0.05), trim)
    B("paint", (0, 0, 0.05), (0.035, h, 0.045), trim)


def chimney(G, x, z, y0, y1, s=0.75):
    G.box("brick", (x, (y0 + y1) / 2, z), (s, y1 - y0, s * 0.72), (1, 1, 1), bevel=0.01, uvscale=0.65)
    G.box("paint", (x, y1 + 0.05, z), (s + 0.16, 0.10, s * 0.72 + 0.16), lin(176, 168, 156), bevel=0.02)
    G.cyl("paint", (x, y1 + 0.24, z), 0.13, 0.3, lin(150, 86, 60), 10)


def tv_aerial(G, x, y, z, h, yaw):
    """Yagi on a mast."""
    mc = lin(170, 172, 176)
    G.tube("metal", [(x, y, z), (x, y + h, z)], 0.018, mc, 6)
    R = rot_y(yaw)
    for lv, n, L in ((h - 0.08, 7, 1.7), (h - 0.55, 4, 1.0)):
        a, b = np.array([-L / 2, lv, 0]) @ R.T + (x, y, z), np.array([L / 2, lv, 0]) @ R.T + (x, y, z)
        G.tube("metal", [a, b], 0.012, mc, 5)
        for k in range(n):
            f = k / (n - 1)
            hw = 0.62 - 0.34 * f
            p = np.array([-L / 2 + L * f, lv, 0])
            G.tube("metal", [(p + [0, 0, -hw]) @ R.T + (x, y, z), (p + [0, 0, hw]) @ R.T + (x, y, z)], 0.007, mc, 4, caps=False)


def catenary(a, b, sag, n=14):
    a, b = np.array(a, dtype=np.float64), np.array(b, dtype=np.float64)
    t = np.linspace(0, 1, n)[:, None]
    p = a + (b - a) * t
    p[:, 1] -= sag * 4 * t[:, 0] * (1 - t[:, 0])
    return p


def build_neighbourhood(G):
    rng = np.random.default_rng(1975)
    G.group = "Dogtown_Hood"
    LIT, DIM, OFF = (1.0, 0.72, 0.36), (0.42, 0.30, 0.16), (0.02, 0.03, 0.045)
    E, W_, S_, N_ = math.pi / 2, -math.pi / 2, 0.0, math.pi

    # Mr. Henderson, east: neat butter-yellow bungalow, brick chimney, aerial
    ye = lin(238, 214, 150)
    top = gable_block(G, 32.0, -6.0, 11.0, 15.0, 3.2, 0.52, "z", ye, lin(120, 88, 70))
    gable_block(G, 27.6, -10.2, 5.0, 5.6, 3.0, 0.62, "x", ye, lin(120, 88, 70), over=0.45)
    window(G, 25.08, 1.95, -10.2, 1.5, 1.3, W_, LIT, shutters=lin(60, 92, 78))
    window(G, 26.48, 1.95, -4.6, 1.7, 1.3, W_, DIM, shutters=lin(60, 92, 78))
    window(G, 26.48, 1.95, -0.6, 1.3, 1.3, W_, LIT, shutters=lin(60, 92, 78))
    chimney(G, 30.4, -1.2, 3.0, top + 1.0)
    tv_aerial(G, 32.0, top + 0.05, -5.0, 2.2, 0.5)
    # East-south: mint cottage, gable to the yard
    top = gable_block(G, 32.5, 13.5, 12.0, 9.0, 3.1, 0.66, "x", lin(158, 196, 178), lin(92, 82, 80))
    window(G, 26.48, 1.9, 11.4, 1.3, 1.4, W_, DIM)
    window(G, 26.48, 1.9, 15.4, 1.3, 1.4, W_, LIT)
    chimney(G, 35.0, 11.6, 4.0, top + 0.8)
    # South row, across the alley
    top = gable_block(G, -9.5, 35.0, 12.0, 9.0, 3.3, 0.60, "x", lin(222, 158, 130), lin(134, 78, 58), siding=False)
    gable_block(G, -13.0, 30.6, 5.0, 4.0, 3.0, 0.72, "z", lin(222, 158, 130), lin(134, 78, 58), siding=False, over=0.4)
    window(G, -13.0, 2.0, 28.58, 1.5, 1.4, N_, LIT)
    window(G, -8.0, 2.1, 30.48, 1.4, 1.3, N_, LIT)
    window(G, -5.2, 2.1, 30.48, 1.1, 1.3, N_, OFF)
    chimney(G, -5.6, 34.0, 4.0, top + 1.1)
    tv_aerial(G, -10.5, top, 35.0, 2.4, 1.2)
    top = gable_block(G, 7.5, 35.5, 9.0, 11.0, 4.6, 0.78, "z", lin(232, 228, 214), lin(84, 92, 100))
    window(G, 5.6, 3.7, 29.98, 1.2, 1.4, N_, LIT)
    window(G, 9.4, 3.7, 29.98, 1.2, 1.4, N_, LIT)
    window(G, 7.5, 6.3, 29.98, 0.9, 1.0, N_, DIM)
    chimney(G, 9.9, 37.0, 5.0, top + 0.7)
    top = gable_block(G, 23.0, 34.0, 12.0, 9.0, 3.2, 0.5, "x", lin(150, 176, 196), lin(108, 96, 90))
    window(G, 21.0, 2.0, 29.48, 1.4, 1.3, N_, DIM)
    window(G, 25.0, 2.0, 29.48, 1.4, 1.3, N_, LIT)
    tv_aerial(G, 22.0, top, 34.0, 2.0, 0.2)
    # West: sage two-storey craftsman and a cream bungalow
    top = gable_block(G, -33.5, -11.0, 11.0, 9.5, 5.6, 0.60, "x", lin(142, 160, 132), lin(98, 74, 62))
    gable_block(G, -28.6, -11.0, 4.4, 9.0, 3.0, 0.40, "x", lin(142, 160, 132), lin(98, 74, 62), over=0.4)
    window(G, -27.98, 4.6, -13.2, 1.2, 1.4, E, LIT)
    window(G, -27.98, 4.6, -8.8, 1.2, 1.4, E, DIM)
    window(G, -27.98, 6.7, -11.0, 0.9, 0.9, E, LIT)
    chimney(G, -35.0, -7.6, 4.0, top + 0.9)
    top = gable_block(G, -34.5, 5.5, 10.0, 13.0, 3.2, 0.55, "z", lin(240, 226, 196), lin(150, 96, 70))
    window(G, -29.48, 2.0, 2.0, 1.5, 1.3, E, DIM, shutters=lin(140, 66, 50))
    window(G, -29.48, 2.0, 7.0, 1.5, 1.3, E, LIT, shutters=lin(140, 66, 50))
    tv_aerial(G, -34.5, top, 7.0, 2.3, 2.2)
    chimney(G, -33.0, 1.0, 3.6, top + 0.8)
    gable_block(G, -27.5, 34.0, 11.0, 9.0, 3.2, 0.62, "z", lin(196, 178, 206), lin(92, 80, 84))
    window(G, -27.5, 2.1, 29.48, 1.5, 1.3, N_, LIT)

    # Wooden power poles in the alley south and west, with crossarms, insulators and a transformer
    pc = lin(94, 78, 64)
    poles = [(-47.0, 27.0), (-24.6, 26.4), (0.4, 25.6), (27.5, 26.4), (52.0, 27.0)]
    H = 9.6
    for i, (px, pz) in enumerate(poles):
        G.tube("paint", [(px, -0.2, pz), (px + 0.03, H * 0.5, pz), (px, H, pz)], [0.17, 0.145, 0.11], pc, 9)
        for ay, al in ((H - 0.45, 2.3), (H - 1.25, 1.7)):
            G.box("paint", (px, ay, pz - 0.14), (0.10, 0.12, al), pc, bevel=0.012)
            for k in (-0.45, -0.22, 0.22, 0.45):
                G.lathe("gloss", (px, ay + 0.05, pz - 0.14 + k * al), [(0, 0.0), (0.035, 0.0), (0.05, 0.05), (0.03, 0.08), (0.045, 0.11), (0, 0.15)], lin(86, 124, 116), 8)
        for sg in (-1, 1):
            G.tube("paint", [(px, H - 1.0, pz - 0.14), (px, H - 0.5, pz - 0.14 + sg * 0.75)], 0.02, pc, 5)
        if i in (1, 3):
            G.lathe("paint", (px, H - 2.75, pz - 0.40), [(0, 0), (0.22, 0.0), (0.24, 0.05), (0.24, 0.80), (0.18, 0.90), (0, 0.92)], lin(140, 146, 148), 14)
    cab = lin(26, 26, 30)
    for (x0, z0), (x1, z1) in zip(poles[:-1], poles[1:]):
        for ay, off in ((H - 0.30, -1.03), (H - 0.30, -0.5), (H - 0.30, 0.52), (H - 0.30, 1.04), (H - 1.10, -0.76), (H - 1.10, 0.76)):
            G.tube("paint", catenary((x0, ay, z0 - 0.14 + off), (x1, ay, z1 - 0.14 + off), 0.62), 0.014, cab, 4, caps=False)
        G.tube("paint", catenary((x0, H - 3.1, z0), (x1, H - 3.1, z1), 0.8), 0.028, cab, 5, caps=False)
    # Service drop to the ranch house
    G.tube("paint", catenary((-24.6, H - 1.9, 26.4), (-19.0, 5.0, -19.6), 1.3, 22), 0.016, cab, 4, caps=False)

    # Near trees
    G.group = "Dogtown_Trees"
    jacaranda(G, rng, -25.2, 13.0, 9.6, 5.0, 620, lean=(1.6, -0.6))
    jacaranda(G, rng, 14.8, 24.0, 8.2, 4.0, 430, lean=(-0.6, -0.8))
    jacaranda(G, rng, 27.0, -17.5, 8.6, 4.3, 380)
    ficus(G, rng, -25.0, -1.6, 7.6, 3.7, 430)
    ficus(G, rng, 25.4, 5.0, 7.0, 3.3, 380, colA=(0.55, 0.66, 0.44), colB=(0.85, 0.92, 0.62))
    ficus(G, rng, -3.8, 24.2, 6.6, 3.2, 360, colA=(0.60, 0.66, 0.44), colB=(1.0, 0.96, 0.66))
    ficus(G, rng, -12.0, -33.0, 11.5, 5.4, 420, size=0.9)
    ficus(G, rng, 9.0, -34.0, 12.5, 5.6, 420, size=0.9, colA=(0.5, 0.62, 0.42), colB=(0.8, 0.88, 0.6))
    ficus(G, rng, 18.8, -38.0, 9.0, 4.8, 320, size=0.85)
    for cx_, cz_, h_ in ((-22.9, 20.6, 9.2), (-24.4, 22.4, 7.8), (23.0, 21.8, 9.0), (26.5, -24.5, 9.5), (28.0, -26.0, 8.0), (23.2, 17.6, 7.2)):
        cypress(G, rng, cx_, cz_, h_, 0.95, 230)
    # Orange tree in the south-east lawn, one more behind the fence
    for ox, oz, oh, n in ((18.9, 14.6, 3.5, 330), (-22.9, 6.0, 4.2, 300)):
        b = [((ox, oh * 0.66, oz), (1.15, 0.95, 1.15)), ((ox + 0.4, oh * 0.80, oz - 0.3), (0.8, 0.6, 0.8)), ((ox - 0.45, oh * 0.6, oz + 0.35), (0.8, 0.65, 0.8))]
        limb_tree(G, rng, ox, oz, 0.0, oh * 0.32, b, 0.085, lin(120, 108, 92))
        canopy(G, rng, b, n, 0.31, [F_ORANGE, F_LEAF, F_LEAF2], (0.72, 0.80, 0.62), (1, 1, 0.9))

    # Far quarter: rows of small roofs between trees, low enough to keep the hills, high enough to hide the bay
    G.group = "Dogtown_Far"
    walls = [lin(226, 206, 178), lin(206, 180, 156), lin(186, 198, 196), lin(232, 224, 206), lin(210, 164, 140), lin(180, 190, 160)]
    roofs = [lin(130, 84, 66), lin(104, 88, 82), lin(148, 92, 70), lin(92, 92, 98)]
    for ring_i, (rad, cnt) in enumerate(((58, 19), (76, 25))):
        for k in range(cnt):
            a = (k + 0.5 * ring_i + rng.uniform(-0.15, 0.15)) / cnt * math.tau
            x, z = math.cos(a) * rad * 1.05, math.sin(a) * rad
            w_, d_ = rng.uniform(9, 13), rng.uniform(8, 11)
            two = rng.random() < 0.3
            h_ = 5.6 if two else 3.3
            rg = "x" if rng.random() < 0.5 else "z"
            wc, rc = walls[rng.integers(6)], roofs[rng.integers(4)]
            hl, hw = (w_ / 2, d_ / 2) if rg == "x" else (d_ / 2, w_ / 2)
            pit = rng.uniform(0.45, 0.7)
            base = 0.0 if ring_i == 0 else 1.2
            R = np.eye(3) if rg == "x" else rot_y(math.pi / 2)
            O = np.array([x, base - 1.5, z])
            Hh = h_ + 1.5
            V = [(-hl, 0, -hw), (hl, 0, -hw), (hl, 0, hw), (-hl, 0, hw), (-hl, Hh, -hw), (hl, Hh, -hw), (hl, Hh, hw), (-hl, Hh, hw), (-hl, Hh + hw * pit, 0), (hl, Hh + hw * pit, 0)]
            G.mesh("paint", np.array(V) @ R.T + O, [(0, 4, 5, 1), (2, 6, 7, 3), (3, 7, 8), (3, 8, 4), (3, 4, 0), (1, 5, 9), (1, 9, 6), (1, 6, 2)], wc, smooth=False)
            o = 0.5
            for sg in (-1, 1):
                V = [(-hl - o, Hh - o * pit + 0.08, sg * (hw + o)), (hl + o, Hh - o * pit + 0.08, sg * (hw + o)), (hl + o, Hh + hw * pit + 0.08, 0), (-hl - o, Hh + hw * pit + 0.08, 0)]
                G.mesh("shingle", np.array(V) @ R.T + O, [(0, 1, 2, 3)[::sg]], rc, uv=[(V[0][0] / 2, 0), (V[1][0] / 2, 0), (V[2][0] / 2, hw / 1.6), (V[3][0] / 2, hw / 1.6)], smooth=False)
            inw = _unit(np.array([-x, 0, -z]))
            for sd, ln in ((np.array([1.0, 0, 0]), w_ / 2), (np.array([0, 0, 1.0]), d_ / 2)):
                s_ = np.sign(np.dot(inw, sd))
                tv = np.array([sd[2], 0, sd[0]])
                for q in (-0.25, 0.25):
                    p = np.array([x, base + (h_ - 1.5), z]) + sd * s_ * (ln + 0.03) + tv * q * 2 * (d_ / 2 if sd[0] else w_ / 2)
                    G.box("window", p, (0.05, 1.2, 1.3) if sd[0] else (1.3, 1.2, 0.05), [LIT, DIM, OFF][rng.integers(3)], bevel=0)
    # Belt of crowns: broad, irregular, each a handful of big clump cards
    bl = []
    for k in range(120):
        a = rng.uniform(0, math.tau)
        rad = rng.uniform(46, 94)
        x, z = math.cos(a) * rad * 1.05, math.sin(a) * rad
        if abs(x) < 38 and abs(z) < 42:
            continue
        h_ = rng.uniform(4.5, 8.5) * (1.15 if rad > 70 else 1.0)
        bl.append((x, z, h_, rng.uniform(2.6, 4.6)))
    for x, z, h_, r_ in bl:
        kind = rng.random()
        if kind < 0.13:
            cypress(G, rng, x, z, h_ * 1.35, 1.2, 60)
            continue
        cA, cB, cl = ((0.70, 0.72, 0.62), (1.0, 0.95, 0.75), [F_CLUMP]) if kind < 0.88 else ((0.9, 0.88, 1.0), (1, 1, 1), [F_JACA])
        canopy(G, rng, [((x, h_ * 0.55, z), (r_, h_ * 0.45, r_)), ((x + r_ * 0.5, h_ * 0.42, z - r_ * 0.4), (r_ * 0.8, h_ * 0.34, r_ * 0.8))], 46, 1.55, cl, cA, cB, up=0.7, inner=0.5)
    # Tank on trestle legs to the west, white church spire to the south-west
    tx, tz = -66.0, 24.0
    wd = lin(150, 120, 96)
    for sx in (-1, 1):
        for sz in (-1, 1):
            G.tube("paint", [(tx + sx * 2.7, 0, tz + sz * 2.7), (tx + sx * 1.9, 11.5, tz + sz * 1.9)], 0.17, wd, 6)
    for yb, hw_ in ((3.8, 2.45), (7.7, 2.17)):
        for sg in (-1, 1):
            G.tube("paint", [(tx - hw_, yb, tz + sg * hw_), (tx + hw_, yb, tz + sg * hw_)], 0.09, wd, 5)
            G.tube("paint", [(tx + sg * hw_, yb, tz - hw_), (tx + sg * hw_, yb, tz + hw_)], 0.09, wd, 5)
            G.tube("paint", [(tx - hw_, yb - 3.6, tz + sg * hw_), (tx + hw_, yb, tz + sg * hw_)], 0.04, wd, 4)
            G.tube("paint", [(tx + sg * hw_, yb - 3.6, tz - hw_), (tx + sg * hw_, yb, tz + hw_)], 0.04, wd, 4)
    G.lathe("paint", (tx, 11.5, tz), [(0, 0), (3.1, 0), (3.1, 0.25), (2.85, 0.25), (2.95, 2.2), (2.85, 4.3)], lin(176, 132, 104), 26)
    for yb in (0.8, 1.7, 2.6, 3.5):
        G.lathe("paint", (tx, 11.5 + yb, tz), [(2.94, -0.05), (3.02, -0.05), (3.02, 0.05), (2.94, 0.05)], lin(70, 62, 58), 26)
    G.lathe("paint", (tx, 15.7, tz), [(3.25, 0), (3.25, 0.12), (1.6, 1.15), (0, 1.9)], lin(110, 92, 82), 26)
    sx_, sz_ = -30.0, 78.0
    G.box("paint", (sx_, 6.0, sz_), (4.2, 14.0, 4.2), lin(238, 232, 220), bevel=0.05)
    G.box("paint", (sx_, 13.1, sz_), (4.8, 0.35, 4.8), lin(238, 232, 220), bevel=0.08)
    G.box("paint", (sx_, 14.7, sz_), (3.2, 3.0, 3.2), lin(238, 232, 220), bevel=0.05)
    G.box("window", (sx_, 14.7, sz_ - 1.62), (1.3, 1.9, 0.05), DIM, bevel=0)
    G.box("window", (sx_ + 1.62, 14.7, sz_), (0.05, 1.9, 1.3), DIM, bevel=0)
    G.lathe("paint", (sx_, 16.2, sz_), [(2.35, 0), (2.0, 0.5), (0.9, 4.2), (0.0, 9.2)], lin(98, 128, 116), 8, R=rot_y(math.pi / 8))
    G.box("paint", (sx_, 26.0, sz_), (0.09, 1.7, 0.09), lin(230, 210, 150), bevel=0)
    G.box("paint", (sx_, 26.3, sz_), (0.75, 0.09, 0.09), lin(230, 210, 150), bevel=0)

    # Chaparral hills closing the horizon
    na, nr = 120, 6
    ang = np.linspace(0, math.tau, na, endpoint=False)
    prof = 6.5 + 3.2 * np.sin(ang * 3 + 1.1) + 2.2 * np.sin(ang * 7 + 0.4) + 1.1 * np.sin(ang * 17 + 2.0) + 0.5 * np.sin(ang * 31)
    prof *= np.where(np.sin(ang) > 0.5, 0.62, 1.0) * 0.5 + 0.5  # lower towards the setting sun
    V, C = [], []
    for j in range(nr):
        t = j / (nr - 1)
        hy = smoothstep5(np.array(t * 1.02)) if j < nr - 1 else 0.72
        rr = 90 + 24 * t
        wob = 1 + 0.10 * np.sin(ang * 11 + j * 2.1) * (0 < j)
        V += [(math.cos(a) * rr * 1.03, -0.4 + prof[i] * float(hy) * wob[i], math.sin(a) * rr) for i, a in enumerate(ang)]
        base = np.array(lin(122, 118, 82)) * (1 - 0.25 * t)
        C += [tuple(base * (0.9 + 0.16 * math.sin(i * 1.7 + j * 2.3))) for i in range(na)]
    F = [(j * na + i, (j + 1) * na + i, (j + 1) * na + (i + 1) % na, j * na + (i + 1) % na) for j in range(nr - 1) for i in range(na)]
    G.mesh("paint", V, F, C)


# --- Ranch house, fences, garden, corners --------------------------------------------
def build_house_and_yard(G):
    rng = np.random.default_rng(163)
    G.group = "Dogtown_Yard"
    ST, CE = lin(238, 226, 204), lin(168, 118, 84)
    WH = lin(238, 236, 228)
    zf = -18.7
    # Front wall around the openings: open garage, two living-room doors, porch door, kitchen window
    GAR, DA, DB, DC, KW = (-17.4, -13.0, -0.1, 2.4), (-11.8, -7.2, 0.06, 2.75), (-4.6, 0.6, 0.06, 2.75), (4.3, 8.5, 1.12, 3.0), (11.0, 13.2, 1.15, 2.45)

    def wall(x0, x1, y0, y1, m, col, z=zf, uvs=0.35, rot=False):
        G.box(m, ((x0 + x1) / 2, (y0 + y1) / 2, z - 0.1), (x1 - x0, y1 - y0, 0.2), col, bevel=0, uvscale=uvs, uvrot=rot)

    top = 4.5
    xs = -18.0
    for o in (GAR, DA, DB):
        wall(xs, o[0], -0.15, top, "paint", ST)
        wall(o[0], o[1], o[3], top, "paint", ST)
        if o[2] > 0:
            wall(o[0], o[1], -0.15, o[2], "paint", lin(150, 140, 126))
        xs = o[1]
    wall(xs, 1.8, -0.15, top, "paint", ST)

    def boards(x0, x1, y0, y1):
        n = max(1, round((x1 - x0) / 0.2))
        w = (x1 - x0) / n
        for i in range(n):
            t = rng.uniform(0.82, 1.08)
            G.box("plank", (x0 + (i + 0.5) * w, (y0 + y1) / 2, zf - 0.03), (w - 0.008, y1 - y0, 0.06), tuple(c * t for c in CE), bevel=0.008, uvscale=0.9, uvoff=(rng.random(), rng.random()))

    wall(1.8, 16.0, -0.15, top, "paint", lin(70, 50, 38), z=zf - 0.08)
    boards(1.8, DC[0], -0.1, top)
    boards(DC[0], DC[1], DC[3], top)
    boards(DC[0], DC[1], -0.1, DC[2])
    boards(DC[1], KW[0], -0.1, top)
    boards(KW[0], KW[1], -0.1, KW[2])
    boards(KW[0], KW[1], KW[3], top)
    boards(KW[1], 15.9, -0.1, top)
    # Side and back walls
    G.box("paint", (15.9, 2.17, -22.75), (0.2, 4.65, 8.1), ST, bevel=0)
    G.box("paint", (-17.95, 2.17, -22.75), (0.1, 4.65, 8.1), ST, bevel=0)
    G.box("paint", (-1.0, 2.17, -26.7), (34.0, 4.65, 0.2), ST, bevel=0)
    # Low roof with gravel top and white fascia
    Rr = rot_x(0.05)
    G.box("paint", (-1.0, 4.66, -21.8), (36.6, 0.26, 11.2), lin(196, 184, 164), R=Rr, bevel=0.02)
    G.box("paint", (-1.0, 4.62, -21.8), (36.9, 0.34, 11.5), lin(126, 88, 64), R=Rr, bevel=0.02)
    G.box("shingle", (-1.0, 4.80, -21.8), (36.3, 0.05, 10.9), lin(150, 132, 114), R=Rr, bevel=0, uvscale=0.6)
    chimney(G, 2.9, -20.6, 4.5, 6.5, 1.3)
    tv_aerial(G, -13.0, 4.8, -21.0, 2.8, 0.9)
    for vx in (-9.0, 10.5):
        G.cyl("metal", (vx, 5.1, -22.5), 0.07, 0.7, lin(150, 152, 156), 10)
    # Patio roof: beams, plank soffit, slim posts
    G.box("plank", (-2.5, 3.69, -16.8), (22.0, 0.14, 3.9), tuple(c * 0.85 for c in CE), bevel=0.01, uvscale=0.5)
    for bx in np.arange(-13.2, 8.4, 1.8):
        G.box("plank", (bx, 3.53, -16.8), (0.10, 0.20, 3.9), CE, bevel=0.01, uvscale=0.6)
    G.box("plank", (-2.5, 3.64, -14.83), (22.1, 0.30, 0.07), tuple(c * 1.1 for c in CE), bevel=0.01, uvscale=0.6, uvrot=True)
    for px in (-12.4, -5.9, 1.9, 8.5):
        G.box("plank", (px, 1.75, -18.42), (0.15, 3.6, 0.15), CE, bevel=0.012)

    # Living room seen through the sliding doors: one room, 13 m wide
    I = "interior"
    wc, fl = lin(214, 170, 112), lin(130, 88, 56)
    x0, x1, z1 = -12.2, 1.2, -23.0
    V = [(x0, 0.05, zf - 0.2), (x1, 0.05, zf - 0.2), (x1, 0.05, z1), (x0, 0.05, z1), (x0, 3.0, zf - 0.2), (x1, 3.0, zf - 0.2), (x1, 3.0, z1), (x0, 3.0, z1)]
    G.mesh(I, V, [(0, 1, 2, 3)], fl, smooth=False)
    G.mesh(I, V, [(3, 2, 6, 7)], wc, smooth=False)
    G.mesh(I, V, [(4, 7, 6, 5)], lin(226, 214, 192), smooth=False)
    G.mesh(I, V, [(0, 3, 7, 4), (1, 5, 6, 2)], tuple(c * 0.8 for c in wc), smooth=False)
    # Sofa, shag rug, sideboard with TV, floor lamp, pictures, plant
    G.box(I, (-9.6, 0.42, -22.3), (2.6, 0.45, 0.95), lin(196, 104, 40), bevel=0.10)
    G.box(I, (-9.6, 0.80, -22.68), (2.6, 0.60, 0.26), lin(204, 112, 46), bevel=0.10)
    for s in (-1, 1):
        G.box(I, (-9.6 + s * 1.25, 0.60, -22.3), (0.24, 0.52, 0.95), lin(186, 96, 36), bevel=0.08)
        G.box(I, (-9.6 + s * 0.6, 0.86, -22.45), (0.5, 0.42, 0.16), lin(222, 190, 90), bevel=0.07, R=rot_x(-0.2))
    G.cyl(I, (-9.6, 0.07, -20.6), 1.35, 0.03, lin(214, 196, 160), 28)
    G.box(I, (-1.6, 0.42, -22.5), (2.4, 0.55, 0.5), lin(120, 72, 42), bevel=0.02)
    G.box(I, (-1.6, 1.02, -22.5), (0.95, 0.66, 0.48), lin(104, 66, 42), bevel=0.04)
    G.box("gloss", (-1.72, 1.04, -22.24), (0.62, 0.48, 0.03), (0.02, 0.025, 0.03), bevel=0.012)
    for k in (0.14, 0.0):
        G.cyl("metal", (-1.24, 1.05 + k, -22.25), 0.035, 0.03, lin(200, 200, 200), 10, R=rot_x(math.pi / 2))
    for lx in (-11.6, -3.6):
        G.tube(I, [(lx, 0.06, -22.4), (lx, 1.55, -22.4)], 0.015, lin(180, 150, 90), 6)
        G.lathe("bulb", (lx, 1.5, -22.4), [(0.24, 0), (0.15, 0.34)], (1.0, 0.72, 0.40), 16)
        G.lathe("bulb", (lx, 1.5, -22.4), [(0.15, 0.34), (0.24, 0)], (1.0, 0.72, 0.40), 16)
    for px, c, w in ((-9.6, lin(60, 110, 130), 1.5), (-6.4, lin(200, 80, 40), 0.9), (0.2, lin(220, 170, 60), 0.8)):
        G.box(I, (px, 1.95, -22.97), (w, 0.85, 0.04), lin(236, 226, 206), bevel=0.01)
        G.box(I, (px, 1.95, -22.94), (w - 0.16, 0.69, 0.03), c, bevel=0)
    # Curtains (folded sheets) and sliding door frames with real glass
    def curtain(xa, xb, y0, y1, z, col):
        n = int((xb - xa) / 0.035)
        V = []
        for i in range(n + 1):
            f = i / n
            zz = z + 0.045 * math.sin(f * (xb - xa) * 26) + 0.012 * math.sin(i * 1.7)
            V += [(xa + (xb - xa) * f, y0, zz), (xa + (xb - xa) * f, y1, zz)]
        G.mesh(I, V, [(2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1) for i in range(n)], col)

    AL = lin(196, 198, 200)
    for o, cu in ((DA, lin(222, 150, 66)), (DB, lin(222, 150, 66)), (DC, lin(236, 214, 170))):
        a, b, y0, y1 = o
        if o is DC:
            curtain(a, b, y0, y1, zf - 0.28, cu)
            G.box(I, ((a + b) / 2, (y0 + y1) / 2, zf - 0.5), (b - a, y1 - y0, 0.05), tuple(c * 0.6 for c in wc), bevel=0)
        else:
            curtain(a, a + 0.75, y0, y1, zf - 0.32, cu)
            curtain(b - 0.75, b, y0, y1, zf - 0.32, cu)
        G.box("glass", ((a + b) / 2, (y0 + y1) / 2, zf - 0.12), (b - a, y1 - y0, 0.012), (0.8, 0.9, 0.9), bevel=0)
        for xx_ in (a, (a + b) / 2 - 0.03, b):
            G.box("metal", (xx_, (y0 + y1) / 2, zf - 0.06), (0.07, y1 - y0, 0.12), AL)
        for yy_ in (y0, y1):
            G.box("metal", ((a + b) / 2, yy_, zf - 0.06), (b - a + 0.07, 0.07, 0.14), AL)
    # Kitchen window: gingham curtain, lit from inside
    a, b, y0, y1 = KW
    G.box("window", ((a + b) / 2, (y0 + y1) / 2, zf + 0.012), (b - a, y1 - y0, 0.02), (0.62, 0.36, 0.13), bevel=0)
    for yy_ in (y0, y1):
        G.box("paint", ((a + b) / 2, yy_, zf + 0.04), (b - a + 0.24, 0.10, 0.14), WH)
    for xx_ in (a, (a + b) / 2, b):
        G.box("paint", (xx_, (y0 + y1) / 2, zf + 0.03), (0.08, y1 - y0, 0.10), WH)
    G.box("plank", ((a + b) / 2, y0 - 0.22, zf + 0.20), (2.3, 0.24, 0.30), CE, bevel=0.012)
    tufts(G, rng, [(a + 0.15 + k * 0.21, y0 - 0.14, zf + 0.20 + rng.uniform(-0.05, 0.05)) for k in range(10)], 0.17, [F_BOUG2, F_LAV, F_FERN], (1, 1, 1))

    # --- Garage with the band's gear --------------------------------------------------
    a, b, _, y1 = GAR
    gz = -23.4
    V = [(a, 0, zf), (b, 0, zf), (b, 0, gz), (a, 0, gz), (a, y1 + 0.2, zf), (b, y1 + 0.2, zf), (b, y1 + 0.2, gz), (a, y1 + 0.2, gz)]
    G.mesh(I, V, [(0, 1, 2, 3)], lin(158, 150, 140), smooth=False)
    G.mesh(I, V, [(3, 2, 6, 7), (0, 3, 7, 4), (1, 5, 6, 2)], lin(182, 158, 126), smooth=False)
    G.mesh(I, V, [(4, 7, 6, 5)], lin(120, 100, 80), smooth=False)
    for k in range(9):  # studs
        G.box(I, (a + 0.05 + k * (b - a - 0.1) / 8, 1.3, gz + 0.05), (0.05, 2.6, 0.10), lin(196, 160, 114), bevel=0.005)
    # Rolled-up door under the lintel, frame
    G.box("paint", ((a + b) / 2, y1 + 0.04, zf - 0.55), (b - a, 0.08, 1.0), WH, bevel=0.01)
    for xx_ in (a - 0.05, b + 0.05):
        G.box("paint", (xx_, y1 / 2, zf + 0.02), (0.12, y1 + 0.1, 0.08), WH)
    G.box("paint", ((a + b) / 2, y1 + 0.10, zf + 0.02), (b - a + 0.24, 0.14, 0.08), WH)
    # Drum kit
    dx, dz = -15.15, -20.9
    RED = lin(188, 26, 34)
    CH = lin(214, 216, 220)
    HD = lin(240, 236, 224)

    def drum(c, r, h, R=np.eye(3)):
        G.lathe("gloss", c, [(r, -h / 2), (r, h / 2)], RED, 24, R)
        for s in (-1, 1):
            G.lathe("metal", np.array([0, s * h / 2, 0]) @ R.T + c, [(r - 0.01, -0.02), (r + 0.014, -0.02), (r + 0.014, 0.02), (r - 0.01, 0.022)], CH, 24, R)
            G.lathe("paint", np.array([0, s * (h / 2 + 0.004), 0]) @ R.T + c, [(0, 0.004 * s), (r, 0)] if s < 0 else [(r, 0), (0, 0.004)], HD, 24, R)

    drum((dx, 0.29, dz), 0.28, 0.40, rot_x(math.pi / 2))
    drum((dx - 0.20, 0.72, dz - 0.02), 0.155, 0.22, rot_x(0.35))
    drum((dx + 0.20, 0.72, dz - 0.02), 0.165, 0.24, rot_x(0.35))
    drum((dx - 0.62, 0.42, dz - 0.35), 0.20, 0.42)
    drum((dx + 0.52, 0.62, dz - 0.38), 0.18, 0.14)
    cym = lin(214, 170, 80)
    for cx_, cy_, cz_, r_, tl in ((dx - 0.62, 1.22, dz + 0.02, 0.24, 0.16), (dx + 0.66, 1.28, dz + 0.02, 0.27, -0.18), (dx + 0.86, 0.86, dz - 0.35, 0.18, 0)):
        G.lathe("metal", (cx_, cy_, cz_), [(r_, 0.0), (r_ * 0.3, 0.018), (r_ * 0.2, 0.045), (0, 0.05)], cym, 26, rot_z(tl))
        G.lathe("metal", (cx_, cy_, cz_), [(0, 0.046), (r_ * 0.2, 0.041), (r_ * 0.3, 0.014), (r_, -0.003)], cym, 26, rot_z(tl))
        G.tube("metal", [(cx_, 0.25, cz_), (cx_, cy_ + 0.03, cz_)], 0.010, CH, 6)
        for q in range(3):
            aa = q * math.tau / 3 + 0.4
            G.tube("metal", [(cx_, 0.34, cz_), (cx_ + 0.22 * math.cos(aa), 0.01, cz_ + 0.22 * math.sin(aa))], 0.008, CH, 5)
    G.lathe("gloss", (dx, 0.0, dz - 0.78), [(0.03, 0.0), (0.03, 0.44), (0.17, 0.45), (0.18, 0.50), (0.15, 0.53), (0, 0.535)], lin(30, 28, 30), 18)
    # Amps: tolex, grille cloth, knobs, piping
    def amp(c, w, h, d, yaw=0.0, legs=True):
        R = rot_y(yaw)
        O = np.array(c)

        def B(m, p, s, col, bv=0.008):
            G.box(m, np.asarray(p) @ R.T + O, s, col, R=R, bevel=bv)

        B("paint", (0, h / 2, 0), (w, h, d), lin(44, 40, 38), 0.025)
        B("paint", (0, h * 0.42, d / 2), (w - 0.07, h * 0.72, 0.02), lin(176, 150, 104), 0.008)
        B("metal", (0, h * 0.87, d / 2), (w - 0.07, h * 0.13, 0.02), lin(190, 180, 160), 0.004)
        for k in range(6):
            G.cyl("gloss", np.array([(-0.36 + k * 0.14) * w, h * 0.87, d / 2 + 0.02]) @ R.T + O, 0.016, 0.03, (0.02, 0.02, 0.02), 10, R=R @ rot_x(math.pi / 2))
        G.cyl("gloss", np.array([0.4 * w, h * 0.87, d / 2 + 0.015]) @ R.T + O, 0.011, 0.02, (0.9, 0.05, 0.03), 8, R=R @ rot_x(math.pi / 2))
        B("gloss", (0, h + 0.015, 0), (0.22, 0.02, 0.03), lin(30, 26, 24), 0.008)

    amp((-16.75, 0.02, -21.4), 0.72, 0.62, 0.30, 0.25)
    amp((-16.75, 0.64, -21.4), 0.68, 0.26, 0.26, 0.25)
    amp((-13.6, 0.02, -21.3), 0.64, 0.92, 0.36, -0.25)

    def guitar(c, yaw, tilt, body, scale=1.0, roll=0.0):
        """Solid-body electric leaning back; lofted outline with horns."""
        R = rot_y(yaw) @ rot_x(-tilt) @ rot_z(roll)
        O = np.array(c)
        out = [(0, 0.0), (0.10, 0.012), (0.158, 0.06), (0.168, 0.12), (0.135, 0.185), (0.118, 0.225), (0.135, 0.27), (0.152, 0.33), (0.128, 0.385), (0.085, 0.36), (0.05, 0.315), (0.0, 0.31)]
        ol = [(x, y) for x, y in out] + [(-x * 0.98, y * (1.05 if y > 0.3 else 1)) for x, y in reversed(out[1:-1])]
        rings = []
        for zz, k in ((-0.022, 0.90), (-0.017, 1.0), (0.017, 1.0), (0.022, 0.90)):
            rings.append([(np.array([x * k, 0.18 + (y - 0.18) * k, zz]) * scale) @ R.T + O for x, y in ol])
        G.loft("gloss", rings, body)

        def B(m, p, s, col, bv=0.004):
            G.box(m, (np.asarray(p) * scale) @ R.T + O, tuple(v * scale for v in s), col, R=R, bevel=bv)

        B("gloss", (0.03, 0.2, 0.024), (0.17, 0.20, 0.004), lin(244, 240, 228))
        for py in (0.13, 0.19, 0.25):
            B("gloss", (0, py, 0.028), (0.075, 0.016, 0.008), (0.03, 0.03, 0.03))
        B("metal", (0, 0.085, 0.028), (0.08, 0.03, 0.012), CH)
        B("gloss", (0, 0.60, 0.024), (0.046, 0.66, 0.024), lin(112, 66, 38))
        B("gloss", (0.012, 1.0, 0.018), (0.075, 0.16, 0.016), lin(206, 160, 100))
        for k in range(6):
            B("metal", (-0.034, 0.945 + k * 0.024, 0.018), (0.035, 0.012, 0.014), CH, 0.002)

    guitar((-13.35, 0.10, -20.75), -0.35, 0.22, lin(236, 224, 190))
    guitar((-16.95, 0.05, -20.65), 0.4, 0.24, lin(38, 96, 118))
    # Mic stand, cables on the rug, tyre and shelf with paint cans
    G.lathe("paint", (-15.75, 0.03, -19.2), [(0, 0.03), (0.13, 0.025), (0.14, 0)], (0.05, 0.05, 0.05), 18)
    G.tube("metal", [(-15.75, 0.03, -19.2), (-15.75, 1.42, -19.2), (-15.75, 1.50, -19.30)], 0.011, CH, 7)
    G.lathe("metal", (-15.75, 1.50, -19.31), [(0, -0.08), (0.013, -0.08), (0.017, 0.02), (0.027, 0.045), (0.02, 0.075), (0, 0.08)], lin(140, 142, 146), 12, rot_x(-0.9))
    for s, e, w in (((-15.75, 0.04, -19.2), (-16.6, 0.04, -21.1), 0.3), ((-15.2, 0.04, -19.6), (-13.7, 0.04, -21.0), -0.35)):
        t = np.linspace(0, 1, 26)
        p = [(s[0] + (e[0] - s[0]) * q + w * math.sin(q * 7), 0.045, s[2] + (e[2] - s[2]) * q + w * 0.6 * math.cos(q * 5)) for q in t]
        G.tube("paint", p, 0.006, (0.03, 0.03, 0.03), 5)
    G.box("plank", (-15.2, 1.95, gz + 0.22), (3.6, 0.04, 0.32), CE, bevel=0.006)
    for k, c in enumerate((lin(210, 70, 50), lin(70, 130, 160), lin(230, 190, 70), lin(220, 220, 214), lin(90, 140, 90), lin(230, 130, 50))):
        G.cyl("metal" if k % 2 else "gloss", (-16.7 + k * 0.42 + 0.1 * math.sin(k * 5), 2.07, gz + 0.22), 0.085, 0.20, c, 14)
    G.lathe("paint", (-13.55, 0.32, gz + 0.35), [(0.17, -0.09), (0.30, -0.10), (0.33, -0.05), (0.33, 0.05), (0.30, 0.10), (0.17, 0.09)], (0.03, 0.03, 0.03), 22, rot_x(math.pi / 2 - 0.15))
    # Bare bulb and a rack of boards on the wall
    G.tube("paint", [(-15.2, 2.6, -20.4), (-15.2, 2.2, -20.4)], 0.006, (0.05, 0.05, 0.05), 5)
    G.lathe("bulb", (-15.2, 2.08, -20.4), [(0, -0.05), (0.04, -0.03), (0.05, 0.02), (0.02, 0.09), (0, 0.10)], (1, 0.82, 0.5), 12)

    # Skateboards: concave decks with kicktails, trucks and wheels
    def skateboard(c, R, deck, wheel):
        O = np.array(c)
        rings = []
        n = 15
        for i in range(n):
            t = i / (n - 1)
            y = -0.37 + 0.74 * t
            e = min(t, 1 - t) * 0.74
            hw = 0.098 * math.sqrt(max(0.02, 1 - max(0, 1 - e / 0.10) ** 2))
            z_ = 0.06 * max(0, (t - 0.80) / 0.2) ** 1.4 + 0.035 * max(0, (0.12 - t) / 0.12) ** 1.4
            pr = [(-1, 0.012), (-0.5, 0.003), (0, 0), (0.5, 0.003), (1, 0.012), (1, 0.001), (0.5, -0.008), (0, -0.011), (-0.5, -0.008), (-1, 0.001)]
            rings.append([np.array([x * hw, y, z_ + q]) @ R.T + O for x, q in pr])
        G.loft("gloss", rings, deck)
        for y in (-0.21, 0.20):
            G.box("metal", np.array([0, y, -0.028]) @ R.T + O, (0.05, 0.06, 0.035), CH, R=R)
            G.tube("metal", [np.array([-0.10, y, -0.05]) @ R.T + O, np.array([0.10, y, -0.05]) @ R.T + O], 0.007, CH, 6)
            for s in (-1, 1):
                G.lathe("gloss", np.array([s * 0.095, y, -0.05]) @ R.T + O, [(0, -0.022), (0.022, -0.022), (0.029, -0.012), (0.029, 0.012), (0.022, 0.022), (0, 0.022)], wheel, 14, R @ rot_z(math.pi / 2))

    # Leaning at the west fence, one on the lawn
    for k, (z_, d, w) in enumerate(((6.9, lin(220, 70, 40), lin(240, 220, 170)), (7.45, lin(60, 130, 150), lin(210, 60, 40)), (8.05, lin(236, 180, 60), lin(70, 150, 120)))):
        skateboard((-20.38, 0.40, z_), rot_y(math.pi / 2) @ rot_x(-0.20 + 0.03 * k), d, w)
    skateboard((-13.35, 0.07, -19.35), rot_y(0.6) @ rot_x(-math.pi / 2), lin(196, 142, 88), lin(220, 60, 50))

    # --- Side gate, driveway, fences ------------------------------------------------------
    FT = np.array(lin(206, 180, 150))

    def fence(axis, pos, a0, a1, inward, h=2.30, seed=1):
        r = np.random.default_rng(seed)
        w = 0.142
        n = int(round((a1 - a0) / w))
        w = (a1 - a0) / n
        for i in range(n):
            t = FT * r.uniform(0.80, 1.10) * (1 + r.normal(0, 0.02, 3))
            hh = h + r.normal(0, 0.008)
            al = a0 + (i + 0.5) * w
            hw = w / 2 - 0.004
            th = 0.011
            zz = r.normal(0, 0.0025)
            # Dog-eared board, bevelled by normals only
            ol = [(-hw, -0.1), (hw, -0.1), (hw, hh - 0.035), (hw - 0.03, hh), (-hw + 0.03, hh), (-hw, hh - 0.035)]
            ou, ov = r.random(), r.random()
            V, UV = [], []
            for s in (1, -1):
                for u_, y_ in ol:
                    q = pos + inward * (s * th + zz)
                    V.append((q, y_, al + u_) if axis == "x" else (al + u_, y_, q))
                    UV.append((u_ * 1.0 + ou, y_ * 0.42 + ov))
            f = [(0, 1, 2, 3), (0, 3, 4, 5)]
            ck = np.cross(np.subtract(V[1], V[0]), np.subtract(V[2], V[0]))
            d_ = np.array([inward, 0, 0]) if axis == "x" else np.array([0, 0, inward])
            if np.dot(ck, d_) < 0:
                f = [q[::-1] for q in f]
            F = f + [tuple(j + 6 for j in q[::-1]) for q in f]
            G.mesh("plank", V, F, t, uv=UV, smooth=False)
            G.mesh("plank", V, [(5, 4, 10, 11), (4, 3, 9, 10), (3, 2, 8, 9)] if np.dot(ck, d_) > 0 else [(11, 10, 4, 5), (10, 9, 3, 4), (9, 8, 2, 3)], t, uv=UV, smooth=False)
        for q in np.linspace(a0, a1, max(2, int((a1 - a0) / 2.4) + 1)):
            c = pos - inward * 0.07
            G.box("plank", (c, h / 2, q) if axis == "x" else (q, h / 2, c), (0.09, h + 0.05, 0.09), FT * 0.8, bevel=0.008, uvscale=0.6)
        for ry in (0.45, 1.25, 2.02):
            c = pos - inward * 0.04
            s = (0.045, 0.09, a1 - a0) if axis == "x" else (a1 - a0, 0.09, 0.045)
            G.box("plank", (c, ry, (a0 + a1) / 2) if axis == "x" else ((a0 + a1) / 2, ry, c), s, FT * 0.85, bevel=0.006, uvscale=0.4)

    fence("x", 20.60, -18.65, 18.65, -1, seed=11)
    fence("x", -20.60, -18.65, 18.65, 1, seed=12)
    fence("z", 18.62, -20.6, 20.6, -1, seed=13)
    fence("z", -18.68, -20.6, -18.0, 1, seed=14)
    fence("z", -18.68, 15.9, 16.75, 1, seed=15)
    fence("z", -18.68, 20.15, 20.6, 1, seed=16)
    # Open gate leaves, swung out over the drive
    for hx, sg in ((16.80, 1), (20.10, -1)):
        G.xf = (rot_y(sg * 1.32), np.array([hx, 0.02, -18.72]))
        fence("z", 0.0, 0.0 if sg > 0 else -1.62, 1.62 if sg > 0 else 0.0, 1, h=2.05, seed=17 + sg)
        G.xf = None
        G.box("plank", (hx, 1.22, -18.72), (0.15, 2.65, 0.15), FT * 0.75, bevel=0.012)
    # Driveway: two concrete runs with grass between, then the street kerb
    for k in range(7):
        z_ = -20.1 - k * 2.9
        for sx in (-1, 1):
            t = rng.uniform(0.92, 1.04)
            G.box("concrete", (18.45 + sx * 0.92, -0.05, z_), (1.05, 0.12, 2.86), tuple(c * t for c in (0.80, 0.77, 0.72)), bevel=0.012, uvscale=0.33)
    G.box("paint", (18.45, -0.06, -41.4), (60.0, 0.10, 4.2), lin(92, 92, 96), bevel=0)

    # --- Planter: flowering border along the south fence ----------------------------------
    z_ = 17.35
    for k, px in enumerate(np.linspace(-9.7, 11.8, 12)):
        kind = [F_STREL, F_LAV, F_FERN][k % 3]
        s = {F_STREL: 0.60, F_LAV: 0.34, F_FERN: 0.38}[kind]
        tufts(G, rng, [(px + rng.normal(0, 0.28), 1.60, z_ + rng.uniform(-0.35, 0.35)) for _ in range(7 if kind == F_STREL else 11)], s, [kind], (0.95, 1.0, 0.92))
    G.group = "Dogtown_Vines"
    climber(G, rng, "z", 18.55, -7.5, 2.0, -1, 420, h=(1.4, 3.05), size=0.33)
    climber(G, rng, "z", 18.55, 6.2, 11.5, -1, 230, h=(1.4, 2.85), size=0.32)
    climber(G, rng, "x", -20.52, -2.6, 3.4, 1, 380, h=(0.6, 2.95), size=0.33)
    climber(G, rng, "x", 20.52, -18.2, -12.6, -1, 330, h=(0.6, 2.8), size=0.32)
    climber(G, rng, "x", 20.52, 10.9, 14.0, -1, 170, h=(0.8, 2.7), cells=(F_IVY, F_LEAF2), colA=(0.65, 0.75, 0.5), colB=(1, 1, 0.8))
    climber(G, rng, "x", -20.52, 9.0, 11.6, 1, 150, h=(0.8, 2.65), cells=(F_IVY, F_LEAF2), colA=(0.65, 0.75, 0.5), colB=(1, 1, 0.8))
    # House corner by the kitchen
    climber(G, rng, "z", -18.5, 13.9, 15.8, 1, 150, h=(0.4, 3.3), size=0.30)
    # Lawn edges, weeds along fences and in a few joints
    pts = []
    for (xa, xb, za, zb) in LAWNS:
        n = int(((xb - xa) + (zb - za)) * 2 * 5)
        for _ in range(n):
            e = rng.integers(4)
            f = rng.random()
            p = [(xa + 0.05, za + (zb - za) * f), (xb - 0.05, za + (zb - za) * f), (xa + (xb - xa) * f, za + 0.05), (xa + (xb - xa) * f, zb - 0.05)][e]
            pts.append((p[0] + rng.normal(0, 0.04), 0.0, p[1] + rng.normal(0, 0.04)))
        for _ in range(int((xb - xa) * (zb - za) * 5)):
            pts.append((rng.uniform(xa, xb), 0.0, rng.uniform(za, zb)))
    tufts(G, rng, pts, 0.055, [F_GRASS], (0.80, 0.95, 0.55), 0.25)
    pts = [(rng.uniform(-19.3, -15.9), 0.0, rng.uniform(12, 18.3)) for _ in range(26)] + [(rng.uniform(15, 20.2), 0.0, rng.uniform(12.4, 18.3)) for _ in range(24)]
    tufts(G, rng, pts, 0.10, [F_WEED, F_GRASS], (0.9, 1.0, 0.7), 0.2)
    pts = [(20.42 - rng.random() * 0.14, 0, rng.uniform(-9.5, 2)) for _ in range(20)] + [(-20.42 + rng.random() * 0.14, 0, rng.uniform(-18, -4)) for _ in range(26)]
    pts += [(rng.uniform(13.4, 14.6), 0, 18.45) for _ in range(6)]
    tufts(G, rng, pts, 0.09, [F_WEED, F_GRASS, F_FERN], (0.9, 1.0, 0.7), 0.2)
    pts = [(jx + rng.normal(0, 0.015), 0.0, rng.uniform(-17, 10)) for jx in (-18, 12, 18) for _ in range(6)] + [(rng.uniform(-19, 19), 0.0, jz + rng.normal(0, 0.015)) for jz in (-9, 9) for _ in range(5)]
    pts = [p for p in pts if float(evaluate_surface_details(p[0], p[2])[1]["d_pool"]) > 1.0 and abs(float(evaluate_surface_height(p[0], p[2]))) < 0.002]
    tufts(G, rng, pts, 0.032, [F_GRASS, F_FERN], (0.85, 0.95, 0.6), 0.2)
    # Jacaranda litter under the tree
    n = 60
    C = np.stack([-20.3 + np.abs(rng.normal(0, 2.4, n)), np.full(n, 0.012), np.clip(rng.normal(12.0, 2.8, n), 4, 18.3)], 1)
    C = C[[abs(float(evaluate_surface_height(c[0], c[2]))) < 0.004 for c in C]]
    C[:, 1] += np.linspace(0, 0.006, len(C))
    a_ = rng.uniform(0, math.tau, len(C))
    s_ = 0.34
    G.cards("foliage", C, np.stack([np.cos(a_), 0 * a_, np.sin(a_)], 1) * s_, np.stack([np.sin(a_), 0 * a_, -np.cos(a_)], 1) * s_, np.full(len(C), F_PETAL), (1, 1, 1), np.tile([0, 1.0, 0], (len(C), 1)))
    G.group = "Dogtown_Yard"
    # Planted strip under the west bougainvillea
    tufts(G, rng, [(-20.0 + rng.normal(0, 0.12), 0.0, z_) for z_ in np.linspace(-3.2, 3.6, 12)], 0.34, [F_FERN, F_LAV, F_STREL], (0.95, 1, 0.9))

    # --- Lounge corner, south-west --------------------------------------------------------
    def chaise(c, yaw, cloth, back=0.62):
        """Aluminium folding lounger with woven webbing."""
        R = rot_y(yaw)
        O = np.array(c)
        T = lambda p: np.asarray(p, dtype=float) @ R.T + O
        hw = 0.31
        hz, bl = -0.35, 0.75
        up = np.array([0, math.sin(back), -math.cos(back)])
        for s in (-1, 1):
            G.tube("metal", [T((s * hw, 0.32, 1.05)), T((s * hw, 0.32, hz)), T(np.array([s * hw, 0.32, hz]) + up * bl)], 0.013, CH, 7)
            for z_ in (0.85, -0.25):
                G.tube("metal", [T((s * hw, 0.32, z_)), T((s * (hw + 0.02), 0.013, z_ + 0.09)), T((s * (hw + 0.02), 0.013, z_ - 0.10)), T((s * hw, 0.32, z_ - 0.02))], 0.011, CH, 6)
            G.tube("metal", [T((s * (hw + 0.03), 0.33, 0.05)), T((s * (hw + 0.03), 0.54, 0.0)), T((s * (hw + 0.03), 0.55, -0.42))], 0.011, CH, 6)
            G.box("gloss", T((s * (hw + 0.03), 0.562, -0.20)), (0.045, 0.02, 0.34), lin(240, 236, 224), R=R)
        c2 = lin(244, 238, 222)
        for k in range(17):
            z_ = 1.0 - k * 0.08
            G.box("paint", T((0, 0.33 - 0.012 * math.sin(k * 0.9), z_)), (2 * hw, 0.004, 0.062), cloth if k % 3 else c2, R=R, bevel=0)
        Rb = R @ rot_x(back)
        for k in range(9):
            G.box("paint", T(np.array([0, 0.33, hz]) + up * (0.05 + k * 0.08)), (2 * hw, 0.004, 0.062), cloth if k % 3 else c2, R=Rb, bevel=0)
        for q in (-0.2, 0, 0.2):
            G.box("paint", T((q, 0.336, 0.36)), (0.055, 0.004, 1.36), cloth, R=R, bevel=0)

    # Chairs look north-east over the yard
    chaise((-18.9, 0.0, 14.0), 2.0, lin(226, 104, 40))
    chaise((-17.6, 0.0, 16.6), 2.6, lin(40, 142, 150))
    # Striped umbrella with sagging panels and a scalloped valance
    ux, uz = -19.1, 15.9
    G.lathe("paint", (ux, 0, uz), [(0.28, 0), (0.28, 0.05), (0.20, 0.09), (0.04, 0.10), (0.03, 0.30), (0, 0.30)], lin(226, 220, 206), 20)
    G.tube("gloss", [(ux, 0.05, uz), (ux + 0.06, 2.62, uz - 0.06)], 0.021, lin(240, 236, 224), 9)
    nP, rP, sub = 10, 1.62, 4
    Rt = rot_z(-0.10) @ rot_x(-0.08)
    OO = np.array([ux + 0.06, 2.62, uz - 0.06])
    for k in range(nP):
        V = []
        for i in range(7):
            f = i / 6
            for j in range(sub + 1):
                aa = (k + j / sub) / nP * math.tau
                scal = math.sin(j / sub * math.pi)
                rr = rP * f * (1 - 0.045 * scal * f)
                y = -0.56 * f**1.7 - 0.05 * scal * f
                V.append(np.array([math.cos(aa) * rr, y, math.sin(aa) * rr]) @ Rt.T + OO)
        for j in range(sub + 1):
            aa = (k + j / sub) / nP * math.tau
            scal = math.sin(j / sub * math.pi)
            V.append(np.array([math.cos(aa) * rP * 0.99, -0.62 - 0.12 - 0.05 * scal, math.sin(aa) * rP * 0.99]) @ Rt.T + OO)
        m = sub + 1
        F = [(i * m + j, i * m + j + 1, (i + 1) * m + j + 1, (i + 1) * m + j) for i in range(7) for j in range(sub)]
        G.mesh("cloth", V, F, lin(236, 126, 44) if k % 2 else lin(246, 238, 218))
    # Cooler with white lid, drinks
    G.box("gloss", (-17.55, 0.20, 13.15), (0.62, 0.38, 0.36), lin(198, 44, 40), R=rot_y(0.4), bevel=0.035)
    G.box("gloss", (-17.55, 0.425, 13.15), (0.65, 0.08, 0.39), lin(244, 242, 236), R=rot_y(0.4), bevel=0.03)
    for bx_, bz_, c in ((-18.35, 13.35, lin(110, 66, 30)), (-18.22, 13.45, lin(40, 110, 60)), (-17.0, 15.55, lin(110, 66, 30))):
        G.lathe("gloss", (bx_, 0, bz_), [(0, 0), (0.03, 0), (0.031, 0.12), (0.013, 0.18), (0.013, 0.23), (0, 0.23)], c, 12)
    # Inflatable ring against the fence, striped lilo leaning beside it
    for k in range(16):
        aa = np.linspace(k, k + 1.0, 4) / 16 * math.tau
        P = [np.array([0.0, math.cos(q) * 0.36, math.sin(q) * 0.36]) @ rot_z(-0.22).T + (-20.22, 0.50, 11.9) for q in aa]
        G.tube("gloss", P, 0.13, lin(240, 80, 120) if k % 2 else lin(248, 244, 236), 14, caps=False)
    RL = rot_y(0) @ rot_x(0.16)
    for k in range(7):
        x_ = -16.9 + (k - 3) * 0.125
        P = [np.array([0, y, 0]) @ RL.T + (x_, 0.03, 18.10) for y in np.linspace(0, 1.78, 12)]
        G.tube("gloss", P, [0.03] + [0.068] * 10 + [0.03], [lin(60, 170, 190), lin(250, 220, 90)][k % 2], 10)
    # Metal side table with radio
    G.lathe("gloss", (-18.45, 0.0, 15.35), [(0, 0.44), (0.24, 0.44), (0.25, 0.46), (0.25, 0.42), (0.02, 0.41), (0.02, 0.02), (0.16, 0.0)], lin(248, 206, 80), 20)
    G.box("gloss", (-18.45, 0.56, 15.35), (0.30, 0.18, 0.09), lin(222, 90, 50), R=rot_y(2.2), bevel=0.025)

    # --- Record corner on the patio ------------------------------------------------------
    cxr, czr = -6.0, -18.35
    G.box("plank", (cxr, 0.36, czr), (1.5, 0.52, 0.44), lin(190, 128, 78), bevel=0.015, uvscale=0.7, uvrot=True)
    for lx in (-0.66, 0.66):
        for lz in (-0.16, 0.16):
            G.cyl("paint", (cxr + lx, 0.05, czr + lz), 0.013, 0.12, lin(60, 40, 28), 8, r2=0.02)
    for q in (-0.25, 0.25):
        G.box("paint", (cxr + q, 0.36, czr + 0.222), (0.47, 0.44, 0.012), lin(168, 108, 62), bevel=0.004)
    G.box("gloss", (cxr - 0.35, 0.68, czr), (0.46, 0.11, 0.36), lin(156, 98, 56), bevel=0.012)
    G.cyl("metal", (cxr - 0.40, 0.745, czr), 0.155, 0.014, CH, 30)
    G.tube("metal", [(cxr - 0.17, 0.78, czr - 0.12), (cxr - 0.18, 0.78, czr + 0.02), (cxr - 0.28, 0.766, czr + 0.08)], 0.006, CH, 6)
    for sx in (-1, 1):
        px = cxr + sx * 1.06
        G.box("plank", (px, 0.42, czr), (0.40, 0.82, 0.36), lin(170, 108, 66), bevel=0.012, uvscale=0.7)
        G.box("paint", (px, 0.42, czr + 0.182), (0.35, 0.76, 0.012), lin(58, 48, 42), bevel=0.004)
    # Crate of records in front, sleeves leaning
    kx, kz = cxr + 0.35, czr + 0.02
    for yq in (0.68, 0.80):
        for s in (-1, 1):
            G.box("plank", (kx, yq, kz + s * 0.17), (0.38, 0.075, 0.012), lin(206, 164, 112), bevel=0.003)
            G.box("plank", (kx + s * 0.19, yq, kz), (0.012, 0.075, 0.34), lin(206, 164, 112), bevel=0.003)
    sl = [lin(214, 60, 44), lin(240, 196, 70), lin(46, 110, 130), lin(236, 228, 210), lin(120, 60, 110), lin(226, 128, 50), lin(60, 80, 60)]
    for k in range(18):
        G.box("paint", (kx - 0.165 + k * 0.0185, 0.80, kz), (0.005, 0.30, 0.30), sl[k % 7], R=rot_z(-0.10 + 0.01 * math.sin(k * 3)), bevel=0)

    # --- Washing line, south-east (the laundry itself moves: DogtownYardLife) --------------
    for px in (14.95, 20.1):
        G.tube("paint", [(px, -0.1, 17.35), (px, 2.12, 17.35)], 0.034, lin(226, 226, 220), 10)
        G.box("paint", (px, 2.08, 17.35), (0.06, 0.06, 1.15), lin(226, 226, 220), bevel=0.012)
    for q in (-0.5, 0.0, 0.5):
        G.tube("paint", catenary((14.95, 2.12, 17.35 + q), (20.1, 2.12, 17.35 + q), 0.07), 0.004, lin(230, 230, 224), 4, caps=False)
    # Wicker basket
    G.lathe("paint", (16.2, 0, 16.4), [(0.20, 0.0), (0.27, 0.30), (0.285, 0.32), (0.27, 0.33), (0.25, 0.30), (0.19, 0.04), (0, 0.04)], lin(198, 160, 108), 20)
    for k in range(5):
        G.box("cloth", (16.2 + 0.09 * math.cos(k * 1.3), 0.26 + 0.02 * k, 16.4 + 0.09 * math.sin(k * 1.3)), (0.24, 0.07, 0.2), [WH, lin(120, 170, 200), lin(236, 200, 190)][k % 3], R=rot_y(k), bevel=0.03)

    # --- String lights: four strands over the yard, poles in the corners, >= 4.6 m high ------
    G.group = "Dogtown_StringLights"
    PO = lin(120, 96, 74)
    A = {"nw": (-13.0, 4.85, -16.9), "ne": (15.6, 5.0, -18.0), "w": (-20.3, 5.9, 2.5), "sw": (-14.2, 5.9, 18.4), "se": (13.8, 5.9, 18.4), "e": (20.3, 5.9, 1.4)}
    for k in ("w", "sw", "se", "e"):
        px, py, pz = A[k]
        G.tube("paint", [(px, 0, pz), (px, py + 0.12, pz)], [0.055, 0.04], PO, 9)
    bulbs = []
    for p, q, sag in (("nw", "se", 1.0), ("ne", "sw", 1.05), ("w", "e", 1.15), ("w", "sw", 0.5), ("e", "se", 0.5)):
        c = catenary(A[p], A[q], sag, 40)
        G.tube("paint", c, 0.009, (0.03, 0.03, 0.03), 4, caps=False)
        L = np.linalg.norm(np.diff(c, axis=0), axis=1).sum()
        for t in np.arange(0.5, L - 0.3, 1.15) / L * 39:
            i = min(38, int(t))
            b_ = c[i] + (c[i + 1] - c[i]) * (t - i)
            bulbs.append(b_)
            G.cyl("paint", b_ - [0, 0.04, 0], 0.017, 0.055, (0.03, 0.03, 0.03), 5)
            G.lathe("bulb", b_ - [0, 0.065, 0], [(0.014, 0.0), (0.033, -0.045), (0.022, -0.085), (0, -0.095)][::-1], (1.0, 0.80, 0.46), 6)
    for i in range(15):  # and along the patio eave
        b_ = np.array([-13.0 + i * 1.5, 3.42, -14.78])
        bulbs.append(b_)
        G.lathe("bulb", b_, [(0.014, 0.0), (0.033, -0.045), (0.022, -0.085), (0, -0.095)][::-1], (1.0, 0.80, 0.46), 6)
    print("String light bulbs:", len(bulbs), "lowest", round(min(b_[1] for b_ in bulbs[:-15]), 2))


def surface_frame(x, z):
    """Position, wall normal, tangent along the coping and up-slope direction on the pool wall."""
    e = 0.02
    y = float(evaluate_surface_height(x, z))
    gx = (float(evaluate_surface_height(x + e, z)) - float(evaluate_surface_height(x - e, z))) / (2 * e)
    gz = (float(evaluate_surface_height(x, z + e)) - float(evaluate_surface_height(x, z - e))) / (2 * e)
    n = _unit(np.array([-gx, 1.0, -gz]))
    _, dx, dz = _pool_sdf_grad(x, z)
    up = np.array([dx, 0, dz])
    up = _unit(up - n * np.dot(up, n))
    return np.array([x, y, z]), n, np.cross(n, up), up


def build_pool_fittings(G):
    """Lamp, skimmer, step markings and rails, diving board, drain. Keep in step with the scoring spots."""
    G.group = "Dogtown_Yard"
    CH = lin(222, 224, 228)
    # Underwater lamp, deep end west
    p, n, t, up = surface_frame(-9.996, 0.5)
    R = np.stack([t, n, up], 1)
    G.lathe("metal", p, [(0.205, -0.02), (0.205, 0.012), (0.185, 0.020), (0.160, 0.018), (0.152, 0.004)], CH, 36, R)
    G.lathe("poolLight", p, [(0.154, 0.004), (0.10, 0.014), (0, 0.018)], (1.0, 1.0, 0.92), 30, R)
    for k in range(8):
        a = k * math.tau / 8
        G.cyl("metal", np.array([math.cos(a) * 0.180, 0.020, math.sin(a) * 0.180]) @ R.T + p, 0.008, 0.008, lin(120, 122, 126), 8, R=R)
    # Skimmer mouth ("death box") in the tile band, deep end south
    p, n, t, up = surface_frame(-5.2, 6.30)
    R = np.stack([t, n, up], 1)
    T = lambda q: np.asarray(q, dtype=float) @ R.T + p
    G.box("gloss", T((0, 0.004, 0)), (0.50, 0.012, 0.16), (0.004, 0.006, 0.008), R=R, bevel=0)
    for s in (-1, 1):
        G.box("gloss", T((0, 0.012, s * 0.095)), (0.60, 0.022, 0.035), lin(244, 242, 234), R=R)
        G.box("gloss", T((s * 0.275, 0.012, 0)), (0.05, 0.022, 0.20), lin(244, 242, 234), R=R)
    G.box("gloss", T((0, 0.012, 0.045)), (0.50, 0.008, 0.055), lin(210, 214, 214), R=R)
    # Steps of the shallow end: tile nosings and riser lines laid on the plaster
    rimx = [None, None]
    for li, dep in enumerate((0.22, 0.50, 0.85)):
        for row, (w0, w1, cols) in enumerate(((0.0, 0.095, 1), (0.105, 0.125, 0))):
            nZ = 24
            V, N, UV = [], [], []
            for i in range(nZ + 1):
                z = 0.4 + 2.4 * i / nZ
                lo, hi = 7.5, 11.6
                for _ in range(40):
                    m = (lo + hi) / 2
                    if float(evaluate_surface_height(m, z)) < -dep:
                        lo = m
                    else:
                        hi = m
                for w in (w0, w1):
                    q, nn, _, u_ = surface_frame(lo - w * 0.8, z)
                    V.append(q + nn * 0.013)
                    N.append(nn)
                    UV.append((z / 0.85 * 1.0, 0.02 + (w - w0) / (w1 - w0) * 0.36))
            F = [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(nZ)]
            a, b, c = (np.array(V[k]) for k in F[0][:3])
            if np.dot(np.cross(b - a, c - a), N[0]) < 0:
                F = [f[::-1] for f in F]
            if cols:
                G.mesh("tile", V, F, (1, 1, 1), uv=UV, N=N)
            else:
                G.mesh("gloss", V, F, lin(238, 240, 236), uv=UV, N=N)
    # Chrome grab rails beside the steps: deck to coping, clear of the wall that is ridden
    for z in (0.12, 3.08):
        rx = 11.6
        for _ in range(30):
            d, gx, gz = _pool_sdf_grad(rx, z)
            rx -= d / max(0.3, gx)
        P = [(rx + 0.78, 0.0, z), (rx + 0.78, 0.55, z)]
        for k in range(1, 9):
            a = k / 9 * math.pi * 0.5
            P.append((rx + 0.78 - 0.28 * (1 - math.cos(a)), 0.55 + 0.28 * math.sin(a), z))
        P += [(rx + 0.30, 0.83, z)]
        for k in range(1, 9):
            a = k / 9 * math.pi * 0.5
            P.append((rx + 0.30 - 0.22 * math.sin(a), 0.83 - 0.22 * (1 - math.cos(a)), z))
        P += [(rx + 0.08, 0.45, z), (rx + 0.08, 0.02, z)]
        G.tube("metal", P, 0.021, CH, 10)
        for qx in (0.78, 0.08):
            G.lathe("metal", (rx + qx, 0.0, z), [(0.052, 0.0), (0.048, 0.022), (0.022, 0.03)], CH, 16)
    # Diving board on a chrome stand
    x0, z0 = -12.85, 0.50
    G.box("concrete", (x0 - 0.55, 0.03, z0), (1.5, 0.10, 0.80), (0.82, 0.80, 0.76), bevel=0.02, uvscale=0.33)
    for s in (-1, 1):
        G.tube("metal", [(x0 - 1.15, 0.06, z0 + s * 0.22), (x0 - 1.10, 0.52, z0 + s * 0.22), (x0 - 0.98, 0.60, z0 + s * 0.22), (x0 - 0.10, 0.60, z0 + s * 0.22), (x0 + 0.02, 0.52, z0 + s * 0.22), (x0 + 0.06, 0.06, z0 + s * 0.22)], 0.024, CH, 9)
    G.cyl("gloss", (x0 - 0.10, 0.625, z0), 0.035, 0.52, (0.03, 0.03, 0.03), 12, R=rot_x(math.pi / 2))
    rings = []
    for i in range(16):
        t_ = i / 15
        x = x0 - 1.18 + 2.92 * t_
        e = min(t_, 1 - t_) * 2.92
        hw = 0.255 * math.sqrt(max(0.05, 1 - max(0, 1 - e / 0.09) ** 2))
        th = 0.034 - 0.012 * max(0, t_ - 0.4)
        y = 0.68 + 0.02 * t_
        rings.append([(x, y + dy * th, z0 + dz * hw) for dz, dy in ((-1, 0.3), (-0.94, 1), (0.94, 1), (1, 0.3), (1, -0.6), (0.92, -1), (-0.92, -1), (-1, -0.6))])
    G.loft("gloss", rings, lin(246, 244, 236))
    G.box("paint", (x0 + 0.30, 0.728, z0), (2.6, 0.006, 0.40), lin(64, 146, 170), R=rot_z(0.007), bevel=0.002)
    # Drain
    y = float(evaluate_surface_height(*DEEP_CENTER))
    G.lathe("metal", (DEEP_CENTER[0], y, DEEP_CENTER[1]), [(0.20, 0.0), (0.195, 0.012), (0.16, 0.014)], CH, 28)
    G.lathe("gloss", (DEEP_CENTER[0], y, DEEP_CENTER[1]), [(0.16, 0.008), (0, 0.009)], (0.02, 0.025, 0.03), 28)
    for k in range(7):
        q = -0.12 + k * 0.04
        G.box("metal", (DEEP_CENTER[0] + q, y + 0.011, DEEP_CENTER[1]), (0.016, 0.008, 2 * math.sqrt(0.155**2 - q * q)), CH, bevel=0.002)


def build_parked_car(G, mats):
    """The vintage wagon of Farol, repainted, standing in the drive behind the open gate."""
    path = os.path.join(ROOT_DIR, "public", "models", "farol_vintage_car.glb")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    paint = {
        "Car_CoastalTeal_Mat": ("gloss", lin(226, 150, 48)), "Car_VintageCream_Mat": ("gloss", lin(244, 236, 214)), "Car_Chrome_Mat": ("metal", lin(222, 224, 228)),
        "Car_DarkTrim_Mat": ("paint", (0.025, 0.025, 0.03)), "Car_Interior_Mat": ("paint", lin(120, 84, 56)), "Car_Seat_Mat": ("paint", lin(150, 96, 60)),
        "Car_Headlight_Mat": ("gloss", (0.95, 0.93, 0.85)), "Car_BrakeLens_Mat": ("gloss", (0.5, 0.02, 0.02)), "Car_IndicatorL_Mat": ("gloss", (0.8, 0.25, 0.02)),
        "Car_IndicatorR_Mat": ("gloss", (0.8, 0.25, 0.02)), "Car_PlateWhite_Mat": ("gloss", lin(40, 70, 130)), "Car_RubberTire_Mat": ("paint", (0.02, 0.02, 0.022)), "Car_Glass_Mat": ("glass", (0.35, 0.45, 0.45)),
    }
    G.group = "Dogtown_Driveway"
    G.xf = (rot_y(0.10), np.array([18.35, 0.02, -24.4]))
    for o in new:
        if o.type != "MESH" or o.name.startswith(("Driver_Head",)):
            continue
        # Seen from the yard only: weld and thin it out
        w = bmesh.new()
        w.from_mesh(o.data)
        bmesh.ops.remove_doubles(w, verts=w.verts, dist=0.0004)
        w.to_mesh(o.data)
        w.free()
        if len(o.data.polygons) > 250:
            dm = o.modifiers.new("Thin", "DECIMATE")
            dm.ratio = 0.42
        me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        me.shade_smooth()
        me.set_sharp_from_angle(angle=math.radians(38))
        me.calc_loop_triangles()
        M = np.array(o.matrix_world)
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
        nm = np.empty(len(me.loops) * 3, dtype=np.float32)
        me.corner_normals.foreach_get("vector", nm)
        nm = nm.reshape(-1, 3) @ np.linalg.inv(M[:3, :3])
        lt = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
        me.loop_triangles.foreach_get("loops", lt)
        vt = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
        me.loop_triangles.foreach_get("vertices", vt)
        mi = np.repeat([tr.material_index for tr in me.loop_triangles], 3)
        P = np.stack([co[vt][:, 0], co[vt][:, 2], -co[vt][:, 1]], 1)
        N = np.stack([nm[lt][:, 0], nm[lt][:, 2], -nm[lt][:, 1]], 1)
        for k, sl in enumerate(me.materials):
            key = sl.name.split(".")[0]
            if key not in paint:
                continue
            m = mi == k
            if m.any():
                G.tris(paint[key][0], P[m], N[m], np.zeros((m.sum(), 2)), paint[key][1])
    G.xf = None
    for o in new:
        bpy.data.objects.remove(o, do_unlink=True)


# Lawn patches (x0, x1, z0, z1) on the 0.25 m grid, clear of every line and landing
LAWNS = [(-20.5, -15.5, 11.5, 18.5), (14.75, 20.5, 12.0, 18.5), (-20.5, -19.5, -4.0, 11.5), (19.5, 20.5, -18.5, -10.0)]


def flatten_old_objects():
    """Untextured props share three vertex-coloured materials; everything static of one kind becomes one mesh."""
    buckets = {}
    for name in ("Dogtown_Paint_Mat", "Dogtown_Gloss_Mat", "Dogtown_Metal_Mat"):
        buckets[name] = bpy.data.materials[name]
    keep = {"Dogtown_SkateWood_Mat", "Dogtown_BrickPlanter_Mat", "Dogtown_PoolCoping_Mat"}
    objs = [bpy.data.objects[n] for n in ("Dogtown_Skateable_Details", "Dogtown_Backyard_Props", "Dogtown_Coastal_Landscaping")]
    for o in objs:
        me = o.data
        while me.color_attributes:
            me.color_attributes.remove(me.color_attributes[0])
        for l in list(me.uv_layers):
            if l.name != "UVMap":
                me.uv_layers.remove(l)
        slots = []
        for m in me.materials:
            if m.name in keep:
                slots.append((m, (1, 1, 1)))
                continue
            b = m.node_tree.nodes["Principled BSDF"]
            c = tuple(b.inputs["Base Color"].default_value)[:3]
            metal, rough = b.inputs["Metallic"].default_value, b.inputs["Roughness"].default_value
            slots.append((buckets["Dogtown_Metal_Mat" if metal > 0.5 else "Dogtown_Gloss_Mat" if rough < 0.45 else "Dogtown_Paint_Mat"], c))
        mi = np.empty(len(me.polygons), dtype=np.int32)
        me.polygons.foreach_get("material_index", mi)
        tot = np.empty(len(me.polygons), dtype=np.int32)
        me.polygons.foreach_get("loop_total", tot)
        cols = np.array([(*c, 1.0) for _, c in slots], dtype=np.float32)
        uniq = []
        remap = []
        for m, _ in slots:
            if m not in uniq:
                uniq.append(m)
            remap.append(uniq.index(m))
        me.materials.clear()
        for m in uniq:
            me.materials.append(m)
        me.polygons.foreach_set("material_index", np.array(remap, dtype=np.int32)[mi])
        ca = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
        ca.data.foreach_set("color", np.repeat(cols[mi], tot, 0).ravel())
        me.update()
    bpy.ops.object.select_all(action="DESELECT")
    yard = bpy.data.objects["Dogtown_Yard"]
    for o in objs + [yard]:
        o.select_set(True)
    bpy.context.view_layer.objects.active = yard
    bpy.ops.object.join()



# --- The cat on the planter wall --------------------------------------------------------
CAT_AT = np.array([11.9, 1.68, 16.63])


def cat_field(p):
    """Sitting cat as one smooth solid (metres, looks along -z): distance, pale fur, stripe coordinate."""
    x, y, z = np.abs(p[..., 0]), p[..., 1], p[..., 2]
    q = np.stack([x, y, z], -1)

    def ell(c, r):
        c, r = np.array(c), np.array(r)
        k0 = np.linalg.norm((q - c) / r, axis=-1)
        k1 = np.linalg.norm((q - c) / (r * r), axis=-1)
        return k0 * (k0 - 1) / np.maximum(k1, 1e-6)

    def cap(a, b, ra, rb, pts=q):
        a, b = np.array(a), np.array(b)
        t = np.clip(((pts - a) @ (b - a)) / np.dot(b - a, b - a), 0, 1)
        return np.linalg.norm(pts - a - t[..., None] * (b - a), axis=-1) - (ra + (rb - ra) * t), t

    D = [None, None, None]

    def add(d, k, pale, s):
        if D[0] is None:
            D[0], D[1], D[2] = d, np.full(d.shape, float(pale)), np.broadcast_to(s, d.shape).copy()
            return
        h = np.clip(0.5 + 0.5 * (D[0] - d) / k, 0, 1)
        D[0] = D[0] * (1 - h) + d * h - k * h * (1 - h)
        D[1] = D[1] * (1 - h) + pale * h
        g = np.clip(0.5 + 2.0 * (h - 0.5), 0, 1)
        D[2] = D[2] * (1 - g) + s * g

    spine = 0.16 + y * 0.80 - z * 0.60
    add(ell((0, 0.088, 0.072), (0.074, 0.088, 0.092)), 0.02, 0, spine)
    add(cap((0, 0.120, 0.055), (0, 0.232, -0.030), 0.074, 0.053)[0], 0.035, 0, spine)
    add(ell((0, 0.195, -0.052), (0.044, 0.068, 0.040)), 0.030, 0.75, spine)
    add(cap((0, 0.245, -0.035), (0, 0.310, -0.058), 0.046, 0.037)[0], 0.030, 0.1, spine)
    # Hind legs folded, front legs straight
    add(ell((0.054, 0.072, 0.040), (0.034, 0.066, 0.074)), 0.018, 0, 0.30 + np.linalg.norm(q - np.array([0.06, 0.03, 0.10]), axis=-1))
    add(cap((0.058, 0.016, 0.015), (0.054, 0.0135, -0.050), 0.018, 0.0155)[0], 0.012, 0.25, 0.5 + z)
    add(cap((0.029, 0.185, -0.045), (0.0255, 0.030, -0.080), 0.027, 0.0135)[0], 0.020, 0.15, 0.4 + y)
    paw = np.minimum(ell((0.0255, 0.0135, -0.094), (0.0175, 0.0140, 0.0235)), 9)
    add(paw, 0.010, 0.95, 0.4 + y)
    # Skull, cheeks, brow, muzzle, chin
    add(ell((0, 0.337, -0.068), (0.0465, 0.0400, 0.0440)), 0.022, 0, 0.5)
    add(ell((0.024, 0.323, -0.079), (0.0245, 0.0215, 0.0245)), 0.012, 0.15, 0.5)
    add(cap((0, 0.349, -0.100), (0, 0.3275, -0.1235), 0.0125, 0.0072)[0], 0.010, 0, 0.5)
    add(ell((0.0085, 0.3185, -0.1160), (0.0115, 0.0092, 0.0115)), 0.005, 1.0, 0.5)
    add(ell((0, 0.3090, -0.1090), (0.0100, 0.0075, 0.0100)), 0.006, 1.0, 0.5)
    add(np.linalg.norm(q - np.array([0.0205, 0.3410, -0.0995]), axis=-1) - 0.0118, 0.003, 0, 0.5)
    # Ears: broad at the skull, cupped forwards and outwards
    a, b = np.array([0.0275, 0.358, -0.060]), np.array([0.0415, 0.411, -0.056])
    ax = (b - a) / np.linalg.norm(b - a)
    fw = _unit(np.array([0.42, 0.0, -1.0]))
    fw = _unit(fw - ax * np.dot(fw, ax))
    sd = np.cross(ax, fw)
    L = np.linalg.norm(b - a)
    t = (q - a) @ ax / L
    w = 0.0225 * np.clip(1.0 - np.clip(t, -0.3, 1.0), 0, 1.3) ** 0.80 + 0.0022
    u, v = (q - a) @ sd, (q - a) @ fw
    shell = np.maximum((np.sqrt((u / w) ** 2 + ((v + 3.5 * u * u / 0.0225 * 0.3) / (0.36 * w + 0.0014)) ** 2) - 1) * (0.36 * w + 0.0014), (np.abs(t - 0.35) - 0.68) * L)
    cup = (np.sqrt((u / (0.68 * w)) ** 2 + ((v - 0.44 * w) / (0.40 * w)) ** 2) - 1) * 0.40 * w
    ear = np.maximum(shell, np.where(t > 0.08, -cup, -1.0))
    add(ear, 0.006, 0, 0.5)
    # Tail laid round the right side to the front paws
    T = np.array([(0.0, 0.040, 0.140), (0.050, 0.022, 0.150), (0.092, 0.018, 0.110), (0.106, 0.0165, 0.050), (0.104, 0.016, -0.010), (0.088, 0.0155, -0.062), (0.060, 0.0150, -0.097)])
    fine = np.stack([np.interp(np.linspace(0, 6, 25), range(7), T[:, k]) for k in range(3)], 1)
    fine[1:-1] = (fine[:-2] + 2 * fine[1:-1] + fine[2:]) / 4
    dt, st, run = np.full(x.shape, 9.0), np.zeros(x.shape), 0.0
    for i in range(24):
        r0, r1 = 0.0195 - 0.0060 * i / 24, 0.0195 - 0.0060 * (i + 1) / 24
        d, tt = cap(fine[i], fine[i + 1], r0, r1, p)
        ln = np.linalg.norm(fine[i + 1] - fine[i])
        st = np.where(d < dt, run + tt * ln, st)
        dt = np.minimum(dt, d)
        run += ln
    add(dt, 0.008, 0, 0.3 + st)
    return D


def build_cat(G):
    """Surface nets over the field, thinned by curvature, normals and shading straight from the field."""
    h = 0.0042
    lo = np.array([-0.125, -0.012, -0.145])
    n = np.ceil((np.array([0.140, 0.430, 0.185]) - lo) / h).astype(int)
    gx = np.stack(np.meshgrid(*[lo[k] + np.arange(n[k]) * h for k in range(3)], indexing="ij"), -1)
    d = cat_field(gx)[0]
    ins = d < 0
    corners = [(i, j, k) for i in (0, 1) for j in (0, 1) for k in (0, 1)]
    sl = lambda c: tuple(slice(c[a], n[a] - 1 + c[a]) for a in range(3))
    cnt = sum(ins[sl(c)].astype(int) for c in corners)
    act = (cnt > 0) & (cnt < 8)
    pos, wt = np.zeros(act.shape + (3,)), np.zeros(act.shape)
    for c0 in corners:
        for a in range(3):
            if c0[a]:
                continue
            c1 = tuple(1 if k == a else c0[k] for k in range(3))
            d0, d1 = d[sl(c0)], d[sl(c1)]
            m = (d0 < 0) != (d1 < 0)
            t = np.where(m, d0 / np.where(m, d0 - d1, 1), 0)
            e = np.array(c0, dtype=float) + np.eye(3)[a] * t[..., None]
            pos += e * m[..., None]
            wt += m
    vid = np.full(act.shape, -1)
    vid[act] = np.arange(act.sum())
    V = lo + (np.argwhere(act) + (pos[act] / wt[act][:, None])) * h
    F = []
    for a in range(3):
        b, c = (a + 1) % 3, (a + 2) % 3
        s0 = [slice(1, n[k] - 1) for k in range(3)]
        s0[a] = slice(0, n[a] - 1)
        s1 = list(s0)
        s1[a] = slice(1, n[a])
        for flip in (False, True):
            m = ins[tuple(s0)] & ~ins[tuple(s1)] if not flip else ~ins[tuple(s0)] & ins[tuple(s1)]
            ix = np.argwhere(m) + np.array([s.start for s in s0])
            eb, ec = np.eye(3, dtype=int)[b], np.eye(3, dtype=int)[c]
            quad = [vid[tuple((ix - o).T)] for o in (eb + ec, ec, 0 * eb, eb)]
            quad = np.stack(quad[::-1] if flip else quad, 1)
            F.append(quad)
    F = np.concatenate(F)
    me = bpy.data.meshes.new("CatTmp")
    me.from_pydata(V.tolist(), [], F.tolist())
    ob = bpy.data.objects.new("CatTmp", me)
    bpy.context.collection.objects.link(ob)
    me.calc_loop_triangles()
    dm = ob.modifiers.new("Thin", "DECIMATE")
    dm.ratio = 4600 / len(me.loop_triangles)
    ev = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    ev.calc_loop_triangles()
    V = np.array([v.co for v in ev.vertices])
    F = [tuple(t.vertices) for t in ev.loop_triangles]
    bpy.data.objects.remove(ob, do_unlink=True)

    def grad(q, e=0.0012):
        return np.stack([cat_field(q + np.eye(3)[k] * e)[0] - cat_field(q - np.eye(3)[k] * e)[0] for k in range(3)], -1) / (2 * e)

    for _ in range(2):
        g = grad(V)
        V = V - g * (cat_field(V)[0] / np.maximum(1e-3, (g * g).sum(-1)))[:, None].clip(-0.003, 0.003)
    N = _unit(grad(V))
    _, pale, s = cat_field(V)
    ao = np.minimum(np.clip(cat_field(V + N * 0.012)[0] / 0.012, 0, 1), np.clip(cat_field(V + N * 0.03)[0] / 0.03 * 1.15, 0, 1))
    V[:, 1] = np.maximum(V[:, 1], 0.0)
    G.group = "Dogtown_Cat"
    G.mesh("cat", V + CAT_AT, F, np.stack([pale, np.clip(s, 0, 1), ao], 1), uv=np.zeros((len(V), 2)), N=N)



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
    if os.path.exists(OUTPUT_LIDAR):
        with open(OUTPUT_LIDAR, encoding="utf-8") as f:
            old = json.load(f)
        diff = float(np.max(np.abs(np.array(old["grid"]) - np.array(grid_list)))) if (old["nx"], old["nz"]) == (LIDAR_NX, LIDAR_NZ) else 1.0
        print(f"LiDAR vs committed file: max difference {diff * 1000:.3f} mm")
        if diff == 0.0:
            return
    with open(OUTPUT_LIDAR, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    print(f"Exported LiDAR heightfield ({LIDAR_NX}x{LIDAR_NZ}) -> {OUTPUT_LIDAR} ({os.path.getsize(OUTPUT_LIDAR)/1024:.1f} KB)")


def compact_glb():
    """Rewrites the vertex data: 8-bit colours and normals (KHR_mesh_quantization), no unused UVs, welded vertices."""
    with open(OUTPUT_GLB, "rb") as f:
        data = f.read()
    jl = struct.unpack("<I", data[12:16])[0]
    g = json.loads(data[20 : 20 + jl])
    blob = data[28 + jl :]
    ctype = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

    def read(i):
        a = g["accessors"][i]
        bv = g["bufferViews"][a["bufferView"]]
        t, c = ctype[a["componentType"]], ncomp[a["type"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        v = np.frombuffer(blob, dtype=t, count=a["count"] * c, offset=off).reshape(-1, c)
        if a.get("normalized"):
            v = v.astype(np.float32) / np.iinfo(t).max
        return v

    out, views, accs = bytearray(), [], []

    def push(arr, target=None):
        while len(out) % 4:
            out.append(0)
        bv = {"buffer": 0, "byteOffset": len(out), "byteLength": arr.nbytes}
        if target:
            bv["target"] = target
            if target == 34962:
                bv["byteStride"] = arr.nbytes // len(arr)
        out.extend(arr.tobytes())
        views.append(bv)
        return len(views) - 1

    def acc(arr, ct, ty, target, **kw):
        accs.append({"bufferView": push(arr, target), "componentType": ct, "count": arr.size if ty == "SCALAR" else len(arr), "type": ty, **kw})
        return len(accs) - 1

    def used_uvs(m):
        s = json.dumps(m)
        if '"index"' not in s:
            return set()
        n = set()

        def walk(o):
            if isinstance(o, dict):
                if "index" in o:
                    n.add(o.get("texCoord", 0))
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)

        walk(m)
        return n

    for m in g["meshes"]:
        for p in m["primitives"]:
            A = p["attributes"]
            pos = read(A["POSITION"]).astype(np.float32)
            nrm = np.zeros((len(pos), 4), dtype=np.int8)
            nrm[:, :3] = np.round(np.clip(read(A["NORMAL"]), -1, 1) * 127)
            cols = [pos.view(np.uint8).reshape(len(pos), -1), nrm.view(np.uint8)]
            uvs = used_uvs(g["materials"][p["material"]])
            uv = {k: read(A[f"TEXCOORD_{k}"]).astype(np.float32) for k in sorted(uvs) if f"TEXCOORD_{k}" in A}
            cols += [v.view(np.uint8).reshape(len(pos), -1) for v in uv.values()]
            col = None
            if "COLOR_0" in A:
                c = read(A["COLOR_0"])
                col = np.full((len(pos), 4), 255, dtype=np.uint8)
                col[:, :3] = np.round(np.clip(c[:, :3], 0, 1) * 255)
                if (col == 255).all():
                    col = None
                else:
                    cols.append(col)
            rows = np.ascontiguousarray(np.concatenate(cols, 1))
            _, first, inv = np.unique(rows.view(np.dtype((np.void, rows.shape[1]))).ravel(), return_index=True, return_inverse=True)
            idx = inv.ravel()[read(p["indices"]).ravel()]
            # Vertices in order of first use: good for the vertex cache
            order, fu = np.unique(idx, return_index=True)
            seq = order[np.argsort(fu)]
            remap = np.empty(len(first), dtype=np.int64)
            remap[seq] = np.arange(len(seq))
            idx, take = remap[idx], first[seq]
            na = {"POSITION": acc(pos[take], 5126, "VEC3", 34962, min=[float(v) for v in pos[take].min(0)], max=[float(v) for v in pos[take].max(0)]), "NORMAL": acc(nrm[take], 5120, "VEC3", 34962, normalized=True)}
            for k, v in uv.items():
                na[f"TEXCOORD_{k}"] = acc(v[take], 5126, "VEC2", 34962)
            if col is not None:
                na["COLOR_0"] = acc(col[take], 5121, "VEC4", 34962, normalized=True)
            small = len(take) < 65536
            p["indices"] = acc(idx.astype(np.uint16 if small else np.uint32), 5123 if small else 5125, "SCALAR", 34963)
            p["attributes"] = na
    for im in g.get("images", []):
        bv = g["bufferViews"][im["bufferView"]]
        o = bv.get("byteOffset", 0)
        im["bufferView"] = push(np.frombuffer(blob[o : o + bv["byteLength"]], dtype=np.uint8))
    while len(out) % 4:
        out.append(0)
    g["accessors"], g["bufferViews"], g["buffers"] = accs, views, [{"byteLength": len(out)}]
    for k in ("extensionsUsed", "extensionsRequired"):
        g[k] = sorted(set(g.get(k, [])) | {"KHR_mesh_quantization"})
    js = json.dumps(g, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    with open(OUTPUT_GLB, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(out)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        f.write(struct.pack("<II", len(out), 0x004E4942) + bytes(out))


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
    expected_y, inf = evaluate_surface_details(sub[:, 0], sub[:, 2])
    under_ramps = np.abs(sub[:, 1]) < 1e-6  # deck that runs on below the wooden structures
    expected_y = np.where(under_ramps & (inf["wood_footprint"] > 0.5), 0.0, expected_y)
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
        normal_strength=0.10,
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
        normal_strength=0.38,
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
    grass_a, grass_n, plank_a, plank_n, sh_a, sh_n, sd_a, sd_n = generate_yard_textures()
    grass_mat = make_pbr_mat("Dogtown_Lawn_Mat", albedo_img=grass_a, normal_img=grass_n, normal_strength=0.8, roughness=0.95, use_vertex_color=True)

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

    chrome_mat = make_pbr_mat("Dogtown_Chrome_Mat", base_color=(0.86, 0.88, 0.90, 1.0), roughness=0.20, metallic=0.90)
    cinderblock_mat = make_pbr_mat("Dogtown_Cinderblock_Mat", base_color=(0.60, 0.59, 0.57, 1.0), roughness=0.92)
    foliage_img = generate_foliage_atlas()
    vc = dict(use_vertex_color=True)
    kit = {
        "paint": make_pbr_mat("Dogtown_Paint_Mat", roughness=0.74, **vc),
        "gloss": make_pbr_mat("Dogtown_Gloss_Mat", roughness=0.24, **vc),
        "metal": make_pbr_mat("Dogtown_Metal_Mat", roughness=0.26, metallic=0.9, **vc),
        "plank": make_pbr_mat("Dogtown_Plank_Mat", albedo_img=plank_a, normal_img=plank_n, normal_strength=0.6, roughness=0.82, **vc),
        "siding": make_pbr_mat("Dogtown_Siding_Mat", albedo_img=sd_a, normal_img=sd_n, normal_strength=0.8, roughness=0.7, **vc),
        "shingle": make_pbr_mat("Dogtown_Shingle_Mat", albedo_img=sh_a, normal_img=sh_n, normal_strength=0.9, roughness=0.92, **vc),
        "brick": brick_surf_mat,
        "concrete": make_pbr_mat("Dogtown_Drive_Mat", albedo_img=conc_alb, normal_img=conc_norm, normal_strength=0.35, roughness=0.85, **vc),
        "interior": make_pbr_mat("Dogtown_Interior_Mat", roughness=0.8, emission_color=(1, 0.8, 0.55, 1), emission_strength=0.1, **vc),
        "window": make_pbr_mat("Dogtown_Window_Mat", roughness=0.08, emission_color=(1, 1, 1, 1), emission_strength=0.1, **vc),
        "bulb": make_pbr_mat("Dogtown_EdisonBulb_Mat", roughness=0.2, emission_color=(1.0, 0.8, 0.5, 1.0), emission_strength=1.0, **vc),
        "cat": make_pbr_mat("Dogtown_Cat_Mat", roughness=0.9, **vc),
        "poolLight": make_pbr_mat("Dogtown_PoolLight_Mat", base_color=(0.92, 0.96, 0.92, 1.0), roughness=0.12, emission_color=(0.75, 1.0, 0.95, 1.0), emission_strength=0.2),
        "glass": make_pbr_mat("Dogtown_Glass_Mat", base_color=(0.55, 0.65, 0.66, 1.0), roughness=0.04, specular_ior=0.8),
        "cloth": make_pbr_mat("Dogtown_Cloth_Mat", roughness=0.85, double_sided=True, **vc),
        "tile": tile_mat,
        "foliage": make_pbr_mat("Dogtown_Foliage_Mat", albedo_img=foliage_img, roughness=0.72, tex_extend="EXTEND", alpha_cutoff=0.42, double_sided=True, specular_ior=0.3, **vc),
    }
    gb = kit["glass"].node_tree.nodes["Principled BSDF"]
    gb.inputs["Alpha"].default_value = 0.22
    kit["glass"].surface_render_method = "BLENDED"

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

    bbq_black = make_pbr_mat("Dogtown_BBQ_Mat", base_color=(0.03, 0.03, 0.035, 1.0), roughness=0.20, metallic=0.35)
    hose_green = make_pbr_mat("Dogtown_Hose_Mat", base_color=(0.08, 0.36, 0.14, 1.0), roughness=0.28, specular_ior=0.62)
    board_yellow = make_pbr_mat("Dogtown_Surfboard_Mat", base_color=(0.94, 0.72, 0.12, 1.0), roughness=0.16, specular_ior=0.65)
    terracotta = make_pbr_mat("Dogtown_Terracotta_Mat", base_color=(0.64, 0.27, 0.14, 1.0), roughness=0.82)
    agave_mat = make_pbr_mat("Dogtown_Agave_Mat", base_color=(0.24, 0.38, 0.28, 1.0), roughness=0.54, double_sided=True)
    soil_mat = make_pbr_mat("Dogtown_Soil_Mat", base_color=(0.14, 0.09, 0.06, 1.0), roughness=0.96)
    brass_mat = make_pbr_mat("Dogtown_Brass_Mat", base_color=(0.84, 0.66, 0.26, 1.0), roughness=0.24, metallic=0.92)
    wood_grip_mat = make_pbr_mat("Dogtown_WoodGrip_Mat", base_color=(0.48, 0.28, 0.14, 1.0), roughness=0.62)

    print("2/4 Building 3D meshes (kidney pool, crisp planar wooden ramps, ranch house, fences, Pacifica palms, realistic 1975 props)...")
    build_terrain_mesh(pool_mat, patio_mat, wood_surf_mat, brick_surf_mat, grass_mat, conc_actual_lin)
    build_pool_tiles_and_coping(tile_mat, coping_mat)
    build_skateable_object_details([cinderblock_mat, wood_surf_mat, brick_surf_mat, coping_mat, steel_plate_mat, steel_plate_mat, wood_surf_mat])
    build_socal_greenery(bark_mat, thatch_mat, frond_mat, agave_mat, soil_mat, wood_surf_mat)
    # Slots nobody uses any more keep their index
    build_backyard_props([
        bbq_black, chrome_mat, hose_green, chrome_mat, bbq_black,
        bbq_black, board_yellow, bbq_black, chrome_mat, terracotta,
        agave_mat, soil_mat, brass_mat, bbq_black, wood_grip_mat,
    ])
    G = Geo()
    build_neighbourhood(G)
    build_house_and_yard(G)
    build_pool_fittings(G)
    build_parked_car(G, kit)
    build_cat(G)
    G.write(kit)
    flatten_old_objects()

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
    compact_glb()
    glb_mb = os.path.getsize(OUTPUT_GLB) / (1024 * 1024)
    print(f"Exported GLB -> {OUTPUT_GLB} ({glb_mb:.2f} MB)")
    verify_glb_against_lidar()
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
