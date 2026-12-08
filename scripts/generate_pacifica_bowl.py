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
import sys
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
PLAYABLE_MIN_X = -32.0
PLAYABLE_MAX_X = 32.0
PLAYABLE_MIN_Z = -64.0
PLAYABLE_MAX_Z = 22.0

# LiDAR heightfield covers playable concrete deck + 2.0m perimeter sand buffer
LIDAR_MIN_X = -34.0
LIDAR_MAX_X = 34.0
LIDAR_MIN_Z = -66.0
LIDAR_MAX_Z = 24.0
LIDAR_STEP = 0.25
LIDAR_NX = int(round((LIDAR_MAX_X - LIDAR_MIN_X) / LIDAR_STEP)) + 1  # 273
LIDAR_NZ = int(round((LIDAR_MAX_Z - LIDAR_MIN_Z) / LIDAR_STEP)) + 1  # 361

# UV texture domain covering the concrete deck + coastal beach surroundings
TEX_MIN_X = -52.0
TEX_MAX_X = 52.0
TEX_MIN_Z = -84.0
TEX_MAX_Z = 41.0

# Outer visual sand skirt extending seamlessly toward skyDome radius
FAR_SAND_MIN_X = -650.0
FAR_SAND_MAX_X = 650.0
FAR_SAND_MIN_Z = -420.0
FAR_SAND_MAX_Z = 41.0

# Zone 1: Closed-loop Oval Surfskate Pumptrack (z in [-44.5, -23.5], x in [-28.5, +28.5])
PUMPTRACK_CENTER_Z = -33.75
PUMPTRACK_HALF_STRAIGHT = 17.0
PUMPTRACK_RADIUS = 5.75

# Zone 2: 44m Long East-West Recessed Classic Mini-Ramp (z in [-61.5, -47.5], x in [-26.5, +26.5])
MINIRAMP_CENTER_Z = -54.5
MINIRAMP_HALF_Z = 5.00         # Coping lips at z = -49.5 and z = -59.5 (10.0m lip-to-lip)
MINIRAMP_FLAT_HALF_Z = 2.10    # 4.2m wide flat concrete bottom (z in [-56.6, -52.4])
MINIRAMP_DEPTH = 1.35          # Recessed -1.35m flat bottom elevation
MINIRAMP_COPING_HALF_X = 21.0  # 42m straight steel/precast coping lips (x in [-21, +21])
MINIRAMP_END_SPAN_X = 5.5      # Smooth C2 roll-in/roll-out end-hip ramps (|x| in [21.0, 26.5])

# Grand 5-Pool Interconnected Snake-Run Geometry Constants (Three.js X, Z)
# (cx, cz, radius, depth, wall_width, blend_scale)
POOL_SPECS = [
    ( 14.0, -7.2, 6.2, 1.45, 2.75, 4.4),  # Pool 1: Entry Round Pool (East/NE, Shallow Roll-In)
    (  7.4,  4.6, 6.8, 1.95, 3.15, 5.2),  # Pool 2: Snake Bend Round Pool (Center-East, S-bend)
    ( -4.6,  9.8, 7.4, 2.45, 3.60, 5.8),  # Pool 3: Mid-South Round Pool (Center-South)
    ( -7.8, -6.8, 6.6, 2.20, 3.35, 5.2),  # Pool 4: NW Clover / Cradle Round Pool (Center-NW branch)
    (-18.6,  4.4, 8.6, 3.10, 4.30, 6.8),  # Pool 5: Signature Deep-End Round Pool (West/SW, -3.10m)
]

# Smooth S-curved connecting Snake-Run channels + Pool 4 Clover/Cradle branch: (ax, az, bx, bz, half_width)
SNAKE_CHANNELS = [
    ( 14.0, -7.2,  12.4, -0.8, 3.55),  # Pool 1 -> East S-bend
    ( 12.4, -0.8,   7.4,  4.6, 3.70),  # East S-bend -> Pool 2
    (  7.4,  4.6,   1.6,  8.8, 4.00),  # Pool 2 -> South S-bend
    (  1.6,  8.8,  -4.6,  9.8, 4.15),  # South S-bend -> Pool 3
    ( -4.6,  9.8, -11.6,  7.4, 4.45),  # Pool 3 -> Deep-End approach
    (-11.6,  7.4, -18.6,  4.4, 4.65),  # Deep-End throat -> Pool 5
    (-11.6,  6.0, -10.8, -0.8, 4.05),  # Main snake junction -> Pool 4 Clover/Cradle branch
    (-10.8, -0.8,  -7.8, -6.8, 4.05),  # Clover branch -> Pool 4
]

ROLLIN_TOP = (14.8, -15.8)
ROLLIN_BOT = (13.2, -7.8)
ROLLIN_HALF_W = 2.05

WAVE_ARC_CENTER = (16.5, 2.2)
WAVE_ARC_RX = 11.8
WAVE_ARC_RZ = 14.0

NW_WAVE_CENTER = (-16.8, -10.5)
NW_WAVE_RX = 10.90
NW_WAVE_RZ = 7.30
NW_MOUND_CENTER = (-20.2, -11.2)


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
    """Exact 2D signed distance to a rounded capsule segment between (ax, az) and (bx, bz)."""
    pax = x - ax
    paz = z - az
    bax = bx - ax
    baz = bz - az
    denom = bax * bax + baz * baz
    h = np.clip((pax * bax + paz * baz) / denom, 0.0, 1.0)
    return np.hypot(pax - bax * h, paz - baz * h) - r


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
    5-Pool Interconnected Round-Pool Snake-Run Complex + North Boardwalk Roll-In Ramp.
    d_bowl < 0 inside the bowl coping rim, d_bowl == 0 at the coping lip.
    """
    d_bowl = np.full_like(x, 1e6, dtype=np.float64)
    for cx, cz, r, _, _, _ in POOL_SPECS:
        di = np.hypot(x - cx, z - cz) - r
        d_bowl = smin_cubic(d_bowl, di, 2.4)
    for ax, az, bx, bz, r_ch in SNAKE_CHANNELS:
        dc = sd_capsule(x, z, ax, az, bx, bz, r_ch)
        d_bowl = smin_cubic(d_bowl, dc, 2.4)

    weights = [
        np.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (sc ** 2)) + 1e-12
        for cx, cz, _, _, _, sc in POOL_SPECS
    ]
    w_sum = sum(weights)
    bowl_depth = sum(weights[i] * POOL_SPECS[i][3] for i in range(len(POOL_SPECS))) / w_sum
    wall_width = sum(weights[i] * POOL_SPECS[i][4] for i in range(len(POOL_SPECS))) / w_sum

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
    rollin_profile = -POOL_SPECS[0][3] * smoothstep5(s_along)

    w_lat = 1.0 - smoothstep5((lat - ROLLIN_HALF_W) / 1.55)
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

    # 1. 5-Pool Interconnected Snake-Run Complex + North Boardwalk Roll-In
    d_bowl, bowl_depth, wall_width, w_rollin, rollin_y = evaluate_bowl_sdf(x, z)
    u_wall = np.clip(-d_bowl / wall_width, 0.0, 1.0)
    bowl_wall_y = -bowl_depth * smoothstep5(u_wall)
    # Smoothly carve the roll-in ramp downward into Pool 1 lip with zero ridge artifacts
    carved_rollin = smin_cubic(bowl_wall_y, rollin_y, 0.24)
    bowl_y = bowl_wall_y * (1.0 - w_rollin) + carved_rollin * w_rollin

    # 2. East Outer Surf-Wave Bank (+1.6m smooth wave berm on far-east concrete deck)
    dx_w = (x - WAVE_ARC_CENTER[0]) / WAVE_ARC_RX
    dz_w = (z - WAVE_ARC_CENTER[1]) / WAVE_ARC_RZ
    phi = np.arctan2(dz_w, dx_w)

    r_mod = 1.0 + 0.025 * np.sin(3.0 * phi + 0.3)
    ellip_scale = np.hypot(WAVE_ARC_RX * np.cos(phi), WAVE_ARC_RZ * np.sin(phi))
    r_norm = np.hypot(dx_w, dz_w)
    d_wave = (r_norm - r_mod) * ellip_scale

    phi_start = -0.26 * math.pi
    phi_end = 0.44 * math.pi
    w_arc_start = smoothstep5((phi - phi_start) / (0.12 * math.pi))
    w_arc_end = 1.0 - smoothstep5((phi - (phi_end - 0.12 * math.pi)) / (0.12 * math.pi))
    w_arc = np.where((phi >= phi_start) & (phi <= phi_end), w_arc_start * w_arc_end, 0.0)

    h_base = 1.50 + 0.11 * np.exp(-((phi - 0.05) / 0.38) ** 2)
    crest_h = h_base * w_arc

    w_in = 3.25
    w_out = 2.55
    t_wave = np.where(
        d_wave < 0.0,
        smoothstep5(1.0 + d_wave / w_in),
        smoothstep5(1.0 - d_wave / w_out),
    )
    wave_y = crest_h * t_wave * smoothstep5((d_bowl - 0.6) / 1.4)

    # 2b. NW Plaza Surf-Wave Bank (+1.35m curved quarter-berm) & Flow Spine Mound (+0.55m)
    dx_n = -(x - NW_WAVE_CENTER[0]) / NW_WAVE_RX
    dz_n = (z - NW_WAVE_CENTER[1]) / NW_WAVE_RZ
    phi_n = np.arctan2(dz_n, dx_n)

    r_mod_n = 1.0 + 0.02 * np.cos(2.0 * phi_n)
    ellip_scale_n = np.hypot(NW_WAVE_RX * np.cos(phi_n), NW_WAVE_RZ * np.sin(phi_n))
    r_norm_n = np.hypot(dx_n, dz_n)
    d_nw = (r_norm_n - r_mod_n) * ellip_scale_n

    phi_n_start = -0.215 * math.pi
    phi_n_end = 0.205 * math.pi
    w_n_start = smoothstep5((phi_n - phi_n_start) / (0.10 * math.pi))
    w_n_end = 1.0 - smoothstep5((phi_n - (phi_n_end - 0.10 * math.pi)) / (0.10 * math.pi))
    w_n_arc = np.where((phi_n >= phi_n_start) & (phi_n <= phi_n_end), w_n_start * w_n_end, 0.0)

    h_nw = (1.30 + 0.05 * np.exp(-(phi_n / 0.25) ** 2)) * w_n_arc
    t_nw = np.where(
        d_nw < 0.0,
        smoothstep5(1.0 + d_nw / 2.95),
        smoothstep5(1.0 - d_nw / 2.25),
    )
    bowl_guard_nw = smoothstep5((d_bowl - 0.8) / 1.4)
    # Keeps After Hours Sign (-18,-18.5), Pay'n'Spray (-26.5,-18), and patrol (-24,-17.5) strictly at y=0.000m
    north_guard_nw = smoothstep5((z + 15.6) / 1.2)
    nw_wave_y = h_nw * t_nw * bowl_guard_nw * north_guard_nw

    mx = x - NW_MOUND_CENTER[0]
    mz = z - NW_MOUND_CENTER[1]
    ang_m = math.radians(32.0)
    ca_m, sa_m = math.cos(ang_m), math.sin(ang_m)
    u_m = mx * ca_m + mz * sa_m
    v_m = -mx * sa_m + mz * ca_m
    r_mound = np.hypot(u_m / 3.15, v_m / 2.55)
    nw_mound_y = 0.55 * smoothstep5(1.0 - r_mound) * bowl_guard_nw * north_guard_nw

    # 2c. Zone 1: Closed-Loop Oval Surfskate Pumptrack (z in [-44.5, -23.5], x in [-28.5, +28.5])
    # Strictly zero for z >= -23.5 so the existing Bowl, Roll-In, and Spawn (15.5, -18.8) stay 100% untouched.
    d_pt = sd_capsule(
        x, z,
        -PUMPTRACK_HALF_STRAIGHT, PUMPTRACK_CENTER_Z,
        PUMPTRACK_HALF_STRAIGHT, PUMPTRACK_CENTER_Z,
        PUMPTRACK_RADIUS,
    )
    w_pt_straight_lat = smoothstep5(1.0 - np.maximum(0.0, np.abs(d_pt) - 0.70) / 1.85)
    straight_env = 1.0 - smoothstep5((np.abs(x) - 13.8) / 3.2)
    turn_env = smoothstep5((np.abs(x) - 14.0) / 3.2)

    south_side = smoothstep5((z - PUMPTRACK_CENTER_Z + 0.8) / 1.6)
    north_side = 1.0 - south_side
    # Bold Velosolutions-style surfskate pump waves (South: -0.34m to +0.90m, North: -0.36m to +1.00m)
    roller_s = 0.28 - 0.62 * np.cos(math.tau * x / 7.0)
    roller_n = 0.32 - 0.68 * np.cos(math.tau * (x - 1.75) / 7.0)
    pt_straight_y = (roller_s * south_side + roller_n * north_side) * w_pt_straight_lat * straight_env

    # Towering 180-deg East & West Banked Berms (+2.05m Steilkurven, strong radial camber, max slope <= 54.5 deg)
    berm_rise = smoothstep5((d_pt + 1.25) / 2.80)
    berm_fall = 1.0 - smoothstep5((d_pt - 1.70) / 2.75)
    pt_berm_y = 2.05 * berm_rise * berm_fall * turn_env

    # Infield Tabletop Transfer Hip (+0.88m) centered at (0.0, -33.75)
    hip_dx = np.maximum(0.0, np.abs(x) - 2.40) / 3.20
    hip_dz = np.maximum(0.0, np.abs(z - PUMPTRACK_CENTER_Z) - 0.85) / 2.65
    pt_hip_y = 0.88 * smoothstep5(1.0 - np.hypot(hip_dx, hip_dz))

    pumptrack_y = pt_straight_y + pt_berm_y + pt_hip_y
    pt_track_band = np.clip(
        np.maximum(
            smoothstep5(1.0 - np.maximum(0.0, np.abs(d_pt) - 1.20) / 1.25) * straight_env,
            smoothstep5(1.0 - np.maximum(0.0, np.abs(d_pt - 0.40) - 1.65) / 1.35) * turn_env,
        ),
        0.0,
        1.0,
    )

    # 2d. Zone 2: 44m Long East-West Recessed Classic Mini-Ramp (z in [-59.5, -49.5], x in [-26.5, +26.5])
    dz_mr = np.abs(z - MINIRAMP_CENTER_Z)
    w_mr_z = np.clip((dz_mr - MINIRAMP_FLAT_HALF_Z) / (MINIRAMP_HALF_Z - MINIRAMP_FLAT_HALF_Z), 0.0, 1.0)
    wall_prof_z = 1.0 - smoothstep5(w_mr_z ** 1.60)
    end_fade_x = 1.0 - smoothstep5((np.abs(x) - MINIRAMP_COPING_HALF_X) / MINIRAMP_END_SPAN_X)
    miniramp_y = -MINIRAMP_DEPTH * wall_prof_z * end_fade_x

    concrete_y = bowl_y + wave_y + nw_wave_y + nw_mound_y + pumptrack_y + miniramp_y

    # 3. Concrete Deck (64m x 86m: x in [-32, 32], z in [-64, +22]) vs Beach Sand Perimeter Transition
    d_deck = rounded_box_sdf(x, z + 21.0, 32.0, 43.0, 3.2)
    concrete_mask = 1.0 - smoothstep5(d_deck / 0.55)

    sand_dunes = (
        0.22 * np.sin(x * 0.13 + 0.5) * np.cos(z * 0.15 - 0.3)
        + 0.14 * np.cos((x + z) * 0.19)
        + 0.32 * smoothstep5((np.maximum(np.abs(x) - 35.0, -z - 67.0)) / 8.0)
    )
    dune_weight = smoothstep5((d_deck - 2.2) / 5.0) * (1.0 - smoothstep5((z - 20.0) / 6.0))
    # Fade dunes out far offshore / far back for clean horizon blend
    far_fade = 1.0 - smoothstep5((np.hypot(x, z + 21.0) - 78.0) / 30.0)

    ocean_slope = -0.92 * smoothstep5((z - 22.5) / 14.5)
    sand_base = -0.09 * smoothstep5(d_deck / 0.90) + ocean_slope + dune_weight * far_fade * sand_dunes

    final_y = concrete_y * concrete_mask + sand_base * (1.0 - concrete_mask)

    return final_y, {
        "d_bowl": d_bowl,
        "u_wall": u_wall,
        "w_rollin": w_rollin,
        "d_deck": d_deck,
        "concrete_mask": concrete_mask,
        "wave_y": wave_y,
        "nw_wave_y": nw_wave_y,
        "nw_mound_y": nw_mound_y,
        "d_pt": d_pt,
        "pt_track_band": pt_track_band,
        "pt_straight_y": pt_straight_y,
        "pt_berm_y": pt_berm_y,
        "pt_hip_y": pt_hip_y,
        "pumptrack_y": pumptrack_y,
        "miniramp_y": miniramp_y,
        "w_mr_z": w_mr_z,
        "end_fade_x": end_fade_x,
    }


def evaluate_surface_height(x, z):
    y, _ = evaluate_surface_details(x, z)
    return y


# ---------------------------------------------------------------------------
# Shoreline & Ocean Layout Constants (shared with Wave 2 Three.js Shaders)
# ---------------------------------------------------------------------------
WET_SAND_START_Z = 24.00      # Dry sand -> wet sand surf wash zone begins (varies +-0.9m organically along X)
OCEAN_MESH_START_Z = 28.50    # Pacifica_Ocean_Water mesh start (tucked under wet sand at y=-0.46m; glTF v=0)
OCEAN_WATERLINE_Z = 28.98     # Exact centimeter-accurate intersection where ocean (y=-0.46) meets wet sand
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

    # --- Park-wide Macro Roughness & AO/Wear Maps (1536 x 2048 over [-34..34] x [-66..24], ~4.4cm/px) ---
    mw, mh = 1536, 2048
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
    nw_wave_y = info["nw_wave_y"]
    nw_mound_y = info["nw_mound_y"]
    d_pt = info["d_pt"]
    pt_track_band = info["pt_track_band"]
    pt_berm_y = info["pt_berm_y"]
    pt_hip_y = info["pt_hip_y"]
    miniramp_y = info["miniramp_y"]
    w_mr_z = info["w_mr_z"]
    end_fade_x = info["end_fade_x"]

    mn_macro = periodic_fbm(mh, mw, base_freq=8, octaves=4, seed=201)
    mn_fine = periodic_fbm(mh, mw, base_freq=64, octaves=3, seed=202)

    # Windblown sand-over-concrete drift mask along outermost ~1.2m concrete perimeter
    sand_drift = 0.48 * mn_macro + 0.14 * mn_fine
    sand_over_conc = smoothstep5((d_deck + sand_drift + 1.15) / 1.55)

    # Skated/polished flow paths (bowl, waves, roll-in, pumptrack loop & hip, mini-ramp) vs matte deck
    skated_bowl = smoothstep5((u_wall - 0.12) / 0.28) * (1.0 - 0.45 * smoothstep5((u_wall - 0.88) / 0.12)) * (d_bowl < 0.0)
    skated_wave = np.clip(
        np.maximum(wave_y / 0.45, np.maximum(nw_wave_y / 0.40, nw_mound_y / 0.28)),
        0.0,
        1.0,
    )
    skated_roll = w_rollin * 0.85
    skated_pt = np.clip(np.maximum(pt_track_band * 0.90, pt_hip_y / 0.25), 0.0, 1.0)
    skated_mr = smoothstep5(-miniramp_y / 0.15) * 0.92
    skated_mask = np.clip(
        np.maximum(np.maximum(skated_bowl, np.maximum(skated_wave, skated_roll)), np.maximum(skated_pt, skated_mr)),
        0.0,
        1.0,
    )

    # Roughness: 0.82-0.88 matte deck -> 0.56-0.68 smooth troweled/skated features -> 0.91 windblown sand edge
    rough = 0.83 + 0.06 * mn_fine + 0.03 * mn_macro
    rough = rough * (1.0 - skated_mask) + (0.61 + 0.05 * mn_fine) * skated_mask
    rough = rough * (1.0 - sand_over_conc) + (0.91 + 0.02 * mn_fine) * sand_over_conc
    rough_rgb = np.repeat(np.clip(rough, 0.45, 0.96)[:, :, None], 3, axis=-1).astype(np.float32)

    # Analytical Grounded Ambient Occlusion + Crisp Urethane Wheel Carve Arcs
    ao = np.ones((mh, mw), dtype=np.float32)
    # Bowl floor & deep pocket occlusion (calibrated to -3.10m Deep End)
    bowl_depth_ao = np.clip(-ty / 3.10, 0.0, 1.0) * (d_bowl < 0.0)
    bowl_curve_ao = np.exp(-((u_wall - 0.72) / 0.26) ** 2) * (d_bowl < 0.0)
    ao *= 1.0 - 0.24 * bowl_depth_ao - 0.10 * bowl_curve_ao
    # East & NW Surf-Wave Bank concave base crease occlusion
    any_wave = np.maximum(wave_y, nw_wave_y)
    ao *= 1.0 - 0.14 * np.exp(-((any_wave - 0.16) / 0.22) ** 2) * np.clip(any_wave / 0.05, 0.0, 1.0)
    ao *= 1.0 - 0.06 * np.exp(-((nw_mound_y - 0.06) / 0.08) ** 2) * np.clip(nw_mound_y / 0.02, 0.0, 1.0)
    # Pumptrack trough, berm base & hip AO + Long Mini-Ramp floor & transition AO
    pt_trough_ao = np.clip(-info["pt_straight_y"] / 0.36, 0.0, 1.0) * 0.10
    pt_berm_ao = 0.13 * np.exp(-((pt_berm_y - 0.22) / 0.26) ** 2) * np.clip(pt_berm_y / 0.05, 0.0, 1.0)
    pt_hip_ao = 0.08 * np.exp(-((pt_hip_y - 0.10) / 0.12) ** 2) * np.clip(pt_hip_y / 0.03, 0.0, 1.0)
    mr_depth_ao = 0.20 * np.clip(-miniramp_y / MINIRAMP_DEPTH, 0.0, 1.0)
    mr_curve_ao = 0.08 * np.exp(-((w_mr_z - 0.28) / 0.20) ** 2) * end_fade_x
    ao *= 1.0 - pt_trough_ao - pt_berm_ao - pt_hip_ao - mr_depth_ao - mr_curve_ao

    # Sweeping urethane wheel carve marks along all 5 round pools and East & NW Wave faces
    carve_mask = np.zeros((mh, mw), dtype=np.float32)
    for idx_p, (cx, cz, rad_p, _, ww_p, _) in enumerate(POOL_SPECS):
        rr = np.hypot(wx - cx, wz - cz)
        tt = np.arctan2(wz - cz, wx - cx)
        r_min = rad_p - ww_p * 0.78
        r_max = rad_p - 0.45
        freq_t = 2.0 + (idx_p % 2)
        ph = idx_p * 0.9 + 0.3
        for tr_idx in range(4):
            r_track = r_min + (r_max - r_min) * (0.18 + 0.22 * tr_idx) + 0.32 * np.sin(tt * freq_t + ph + tr_idx * 1.1)
            band = np.exp(-((rr - r_track) / 0.085) ** 2)
            in_wall = (d_bowl < -0.20) & (u_wall < 0.92) & (w_rollin < 0.35)
            carve_mask = np.maximum(carve_mask, band * in_wall * (0.55 + 0.45 * np.sin(tt * 2.0 + tr_idx)))

    # East Wave Bank surf carve arcs
    phi_w = np.arctan2((wz - WAVE_ARC_CENTER[1]) / WAVE_ARC_RZ, (wx - WAVE_ARC_CENTER[0]) / WAVE_ARC_RX)
    for tr_idx in range(4):
        target_y = 0.40 + tr_idx * 0.25 + 0.12 * np.sin(phi_w * 4.0 + tr_idx * 1.5)
        band = np.exp(-((wave_y - target_y) / 0.09) ** 2) * (wave_y > 0.22)
        carve_mask = np.maximum(carve_mask, band * 0.85)

    # NW Wave Bank surf carve arcs
    phi_nw = np.arctan2((wz - NW_WAVE_CENTER[1]) / NW_WAVE_RZ, -(wx - NW_WAVE_CENTER[0]) / NW_WAVE_RX)
    for tr_idx in range(4):
        target_y = 0.32 + tr_idx * 0.22 + 0.10 * np.sin(phi_nw * 5.0 + tr_idx * 1.4)
        band = np.exp(-((nw_wave_y - target_y) / 0.085) ** 2) * (nw_wave_y > 0.18)
        carve_mask = np.maximum(carve_mask, band * 0.85)

    # Pumptrack flow lines & Berm high-line wheel arcs
    for tr_off in (-0.42, 0.0, 0.42):
        pt_line = np.exp(-((d_pt - tr_off * (1.0 - 0.5 * (pt_berm_y > 0.2)) - 0.45 * (pt_berm_y > 0.2)) / 0.13) ** 2)
        carve_mask = np.maximum(carve_mask, pt_line * pt_track_band * 0.65)

    # Long Mini-Ramp carving arcs sweeping up & down the North/South quarter-pipe walls
    for tr_idx in range(4):
        target_w = 0.38 + 0.16 * tr_idx + 0.12 * np.sin(wx * 0.42 + tr_idx * 1.7)
        band = np.exp(-((w_mr_z - target_w) / 0.055) ** 2) * (w_mr_z > 0.18) * (w_mr_z < 0.94) * end_fade_x
        carve_mask = np.maximum(carve_mask, band * 0.82)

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


def generate_miniramp_tile_textures():
    """
    Coastal terracotta & turquoise geometric mosaic tile PBR maps (512x512, 8x4 tiles)
    for the Long Mini-Ramp coping accent band.
    """
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    v = (yy + 0.5) / s

    cols, rows = 8.0, 4.0
    tu = u * cols
    tv = v * rows
    iu = np.floor(tu)
    iv = np.floor(tv)
    fu = tu - iu
    fv = tv - iv

    du = np.minimum(fu, 1.0 - fu)
    dv = np.minimum(fv, 1.0 - fv)
    d_edge = np.minimum(du, dv)

    grout_w = 0.055
    grout_mask = 1.0 - smoothstep5((d_edge - grout_w * 0.55) / (grout_w * 0.60))

    tile_dome = np.clip(np.sin(fu * math.pi) * np.sin(fv * math.pi), 0.0, 1.0) ** 0.35
    grout_noise = periodic_fbm(s, s, base_freq=32, octaves=3, seed=321)
    glaze_ripple = periodic_fbm(s, s, base_freq=14, octaves=3, seed=322)
    h_tile = (0.85 + 0.15 * tile_dome + 0.05 * glaze_ripple) * (1.0 - grout_mask) + (-0.35 + 0.14 * grout_noise) * grout_mask

    h1 = np.sin(iu * 19.31 + iv * 47.17) * 43758.5453
    r1 = h1 - np.floor(h1) - 0.5
    edge_pool = 1.0 - 0.16 * np.exp(-((d_edge - grout_w) / 0.07) ** 2)

    # Alternating warm California terracotta & coastal turquoise mosaic rows
    is_terracotta = ((iv.astype(np.int32) + iu.astype(np.int32)) % 2) == 0
    terra_col = np.stack([
        (0.76 + 0.06 * r1 + 0.02 * glaze_ripple) * edge_pool,
        (0.35 + 0.04 * r1 + 0.015 * glaze_ripple) * edge_pool,
        (0.22 + 0.03 * r1 + 0.01 * glaze_ripple) * edge_pool,
    ], axis=-1)
    turq_col = np.stack([
        (0.08 + 0.03 * r1 + 0.015 * glaze_ripple) * edge_pool,
        (0.55 + 0.06 * r1 + 0.02 * glaze_ripple) * edge_pool,
        (0.60 + 0.06 * r1 + 0.02 * glaze_ripple) * edge_pool,
    ], axis=-1)
    tile_col = np.where(is_terracotta[:, :, None], terra_col, turq_col)

    grout_col = np.stack([
        0.88 + 0.04 * grout_noise,
        0.85 + 0.04 * grout_noise,
        0.78 + 0.04 * grout_noise,
    ], axis=-1)

    albedo = np.clip(tile_col * (1.0 - grout_mask[:, :, None]) + grout_col * grout_mask[:, :, None], 0.0, 1.0).astype(np.float32)
    normal = height_to_normal(h_tile, strength=3.6, periodic=True)
    rough = (0.24 + 0.05 * r1 + 0.02 * glaze_ripple) * (1.0 - grout_mask) + (0.90 + 0.04 * grout_noise) * grout_mask
    rough_rgb = np.repeat(np.clip(rough, 0.18, 0.96)[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Pacifica_MiniRampTiles_Albedo", albedo, non_color=False),
        numpy_to_blender_image("Pacifica_MiniRampTiles_Normal", normal, non_color=True),
        numpy_to_blender_image("Pacifica_MiniRampTiles_Roughness", rough_rgb, non_color=True),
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

    # --- Macro Wet-Sand Roughness Map (512x768 over TEX_MIN..TEX_MAX) ---
    rw, rh = 512, 768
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
    Generates photorealistic Southern California Washingtonia robusta fan-palm PBR textures:
      1. Bark Albedo + Normal (512x1024) + Roughness (256x512):
         Sun-bleached silvery-tan / weathered driftwood-grey trunk with horizontal growth-ring scars
         on lower/mid trunk and criss-crossed diamond leaf-base scars below the petticoat.
      2. Thatch Skirt RGBA (512x512) + Normal (512x512):
         Multi-layered shaggy dried dead-fan ribbons in weathered driftwood-grey & straw-brown.
      3. Palmate Fan-Frond RGBA (1024x1024) + Normal (1024x1024) + Roughness (512x512):
         Slender thorny petiole (v_gltf=1.0->0.72) -> triangular hastula -> 52 sharply V-pleated
         costapalmate leaflets across a ~260 deg fan with split drooping tips, dried-tan tip
         browning, fine longitudinal veins, and delicate hanging Washingtonia marginal threads.
    """
    # --- 1. Sun-Bleached Ringed & Diamond-Scarred Palm Bark (512x1024 + 256x512 Roughness) ---
    bw, bh = 512, 1024
    yy, xx = np.mgrid[0:bh, 0:bw].astype(np.float32)
    bu = (xx + 0.5) / bw                       # [0, 1] wraps periodically around trunk
    bv = 1.0 - (yy + 0.5) / bh                 # 0.0 at flared root base -> 1.0 under petticoat

    n_macro = periodic_fbm(bh, bw, base_freq=6, octaves=4, seed=702)
    n_mid = periodic_fbm(bh, bw, base_freq=24, octaves=4, seed=701)
    n_fine = periodic_fbm(bh, bw, base_freq=96, octaves=3, seed=705)

    # Lower/mid horizontal growth rings (~68 weathered ring scars along trunk so 22-28m palms stay crisp)
    ring_phase = bv * 68.0 + 0.35 * n_macro + 0.14 * np.sin(bu * math.tau * 2.0) + 0.08 * n_mid
    ring_frac = np.mod(ring_phase, 1.0)
    rings = np.sin(ring_phase * math.tau)
    ring_scar = np.exp(-((ring_frac - 0.5) / 0.13) ** 2)
    ring_lip = np.exp(-((ring_frac - 0.36) / 0.10) ** 2)

    # Vertical fibrous bark cracks (stronger near flared root base bv < 0.13)
    root_mask = 1.0 - smoothstep5((bv - 0.025) / 0.10)
    fibers = np.sin(bu * math.tau * 44.0 + 2.8 * n_mid + 0.8 * n_fine)
    root_fissures = np.clip(-np.sin(bu * math.tau * 28.0 + 3.2 * n_macro), 0.0, 1.0) * root_mask

    # Upper trunk criss-crossed diamond leaf-base scars (bv in 0.78..1.00 right below petticoat)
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

    # Authentic California sun-bleached silvery-tan / weathered driftwood-grey bark (NOT black-brown)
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
    tv = (tyy + 0.5) / ts  # tv=0 top (collar), tv=1 bottom (jagged frayed hanging tips)

    thatch_noise = periodic_fbm(ts, ts, base_freq=16, octaves=4, seed=703)
    thatch_fine = periodic_fbm(ts, ts, base_freq=64, octaves=3, seed=706)

    # Primary overlapping dead-fan ribbons (24) + shredded inner leaflet filaments (48)
    strip_phase = tu * 24.0 + 0.16 * np.sin(tv * 7.5 + tu * math.tau) + 0.24 * thatch_noise
    strip_id = np.floor(strip_phase)
    strip_f = np.abs(strip_phase - strip_id - 0.5) * 2.0
    strip_hash = np.sin(strip_id * 19.31 + 0.5) * 0.5 + 0.5
    strip_len = 0.62 + 0.35 * strip_hash
    taper = np.clip(1.0 - smoothstep5((tv - 0.28) / 0.60) * 0.78, 0.08, 1.0)
    in_coarse = (strip_f < taper) & (tv < strip_len)

    # Fine shredded fibrous leaflets hanging below coarse ribbons
    fine_phase = tu * 56.0 + 0.22 * thatch_noise + 0.08 * thatch_fine
    fine_id = np.floor(fine_phase)
    fine_f = np.abs(fine_phase - fine_id - 0.5) * 2.0
    fine_hash = np.sin(fine_id * 37.17 + 1.3) * 0.5 + 0.5
    fine_len = 0.68 + 0.30 * fine_hash
    in_fine = (fine_f < (0.62 * (1.0 - 0.55 * tv))) & (tv < fine_len)

    # Solid fibrous collar near top (tv < 0.24)
    in_collar = tv < (0.20 + 0.06 * thatch_noise)
    alpha_th = np.where(in_collar | in_coarse | in_fine, 1.0, 0.0).astype(np.float32)

    # Weathered driftwood-grey outer bleached thatch over warm sun-bleached straw fibers
    pleat_rib = 0.5 + 0.5 * np.cos(strip_f * math.pi * 4.0)
    weathered = smoothstep5((tv - 0.32) / 0.56) * (0.45 + 0.55 * strip_hash)
    th_lum = 0.62 + 0.08 * thatch_noise + 0.04 * thatch_fine - 0.14 * strip_f + 0.06 * pleat_rib
    th_r = th_lum * (1.07 - 0.09 * weathered) + 0.06 * (1.0 - tv)
    th_g = th_lum * (0.89 - 0.01 * weathered) + 0.03 * (1.0 - tv)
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
    # Isotropic pixel-aspect coordinates:
    # row fs-1 (bottom -> Blender uv.y=0 -> glTF v=1.0) is petiole base; row 0 (top -> glTF v=0.0) is tip
    px = (fxx + 0.5) / fs - 0.5                 # [-0.5, +0.5]
    py = 1.0 - (fyy + 0.5) / fs                 # [0.0, 1.0]

    hastula_y = 0.28                            # glTF v = 0.72 at fan base
    dx = px
    dy = py - hastula_y
    r = np.hypot(dx, dy)
    theta = np.arctan2(dx, dy)                  # 0 straight ahead, +-130 deg side/rear lobes

    # Thorny olive-brown petiole stalk (py=0 -> 0.28) widening into a triangular hastula collar
    pet_t = np.clip(py / hastula_y, 0.0, 1.0)
    pet_half_w = 0.028 * (1.0 - 0.36 * pet_t)
    # Hooked marginal saw-tooth thorns along both sides of petiole
    thorn_wave = np.clip(np.sin((py - 0.025) * 145.0 - np.abs(dx) * 40.0), 0.0, 1.0) ** 10
    thorn = 0.014 * thorn_wave * (py > 0.03) * (py < hastula_y - 0.025)
    in_petiole = (py <= hastula_y + 0.015) & (np.abs(dx) <= (pet_half_w + thorn))
    in_thorn = (py <= hastula_y - 0.02) & (np.abs(dx) > pet_half_w) & (np.abs(dx) <= (pet_half_w + thorn))

    # Triangular hastula collar where the fan radiates (py = 0.25..0.34)
    hast_t = np.clip((py - (hastula_y - 0.03)) / 0.095, 0.0, 1.0)
    hast_half_w = np.where(hast_t < 0.55, 0.018 + 0.042 * (hast_t / 0.55), 0.060 * (1.0 - (hast_t - 0.55) / 0.45))
    in_hastula = (py >= hastula_y - 0.03) & (py <= hastula_y + 0.065) & (np.abs(dx) <= hast_half_w)

    # 52 Sharply V-pleated costapalmate fan segments radiating across ~260 deg (+-130 deg)
    max_ang = math.radians(130.0)
    n_rays = 52.0
    # Slight natural ray curvature toward outer split tips
    theta_curved = theta + 0.016 * np.sin(theta * 2.2) * np.clip(r / 0.55, 0.0, 1.0) ** 1.6
    ang_norm = (theta_curved + max_ang) / (2.0 * max_ang)
    ray_pos = ang_norm * n_rays
    ray_idx = np.floor(ray_pos)
    ray_frac = np.abs(ray_pos - ray_idx - 0.5) * 2.0  # 0 at ridge midrib, 1 at valley split

    ray_hash = np.sin(ray_idx * 41.23 + 1.7) * 0.5 + 0.5
    ray_hash2 = np.cos(ray_idx * 73.19 + 0.4) * 0.5 + 0.5

    # Circular fan envelope calibrated cleanly to 1024x1024 isotropic frame:
    # forward (0 deg) = 0.67 (py=0.95), sides (+-90 deg) = 0.46 (px=+-0.46), rear (+-130 deg) = 0.32 (py=0.075)
    ang_ratio = np.abs(theta) / max_ang
    r_base_env = 0.67 - 0.22 * (ang_ratio ** 1.15) - 0.13 * (ang_ratio ** 2.4)
    r_env = r_base_env * (0.87 + 0.13 * ray_hash + 0.03 * np.sin(ray_idx * 9.7))
    r_norm = r / np.maximum(0.03, r_env)

    # Fused palmate body (r_norm < 0.34) -> deeply split feathery pointed drooping segments (0.34..1.0)
    # Keep minimum half-width ~0.12 up to r_norm=0.96 then clean tip taper so mipmaps never speck or dot!
    split_t = np.clip((r_norm - 0.34) / 0.66, 0.0, 1.0)
    tip_taper = np.clip((1.0 - r_norm) / 0.06, 0.0, 1.0)
    leaflet_half_w = (1.0 - (split_t ** 0.84) * 0.88) * (0.25 + 0.75 * tip_taper)
    # Keep rear lobes well clear of the petiole stalk
    clear_of_pet = (dy > -0.02) | (np.abs(dx) > pet_half_w + 0.025)
    in_blade = (
        (np.abs(theta) <= max_ang)
        & (r >= 0.008)
        & (r_norm <= 1.0)
        & (ray_frac <= leaflet_half_w)
        & clear_of_pet
    )

    # Continuous curly Washingtonia marginal threads (filifers) emerging cleanly from clefts without pixel dots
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

    # Sharp V-pleat geometry, prominent midrib ridge, and fine longitudinal leaf veins
    pleat_v = 1.0 - (ray_frac ** 0.88)             # 1.0 sharp peak at midrib -> 0.0 crease at valley
    midrib = np.exp(-(ray_frac / 0.14) ** 2)
    veins = 0.5 + 0.5 * np.cos(ray_frac * math.pi * 10.0)
    n_leaf = periodic_fbm(fs, fs, base_freq=8, octaves=3, seed=704)

    # Calibrated sunlit California base palette (multiplied in 3D by COLOR_0 tier tint <= 1.0):
    # Warm sunlit chartreuse-olive envelope so Tier 1-3 stay vibrant in coastal daylight & Tier 4 hits #9c8254 straw-tan!
    core_dark = np.exp(-(r_norm / 0.25) ** 2) * 0.12
    tip_brown = smoothstep5((r_norm - 0.78) / 0.22) * (0.45 + 0.55 * ray_hash2)

    # Healthy blade body (calibrated sunlit olive-chartreuse sRGB ~ [0.64, 0.63, 0.34])
    b_r = 0.50 + 0.18 * pleat_v + 0.06 * midrib + 0.03 * n_leaf + 0.025 * ray_hash - core_dark * 0.8
    b_g = 0.55 + 0.15 * pleat_v + 0.05 * midrib + 0.03 * n_leaf + 0.025 * ray_hash - core_dark * 0.5
    b_b = 0.25 + 0.08 * pleat_v + 0.02 * midrib + 0.015 * n_leaf - core_dark * 0.4

    # Subtle sun-bleached dried-tan tip browning on outermost split tips
    b_r = b_r * (1.0 - 0.50 * tip_brown) + 0.70 * (0.50 * tip_brown)
    b_g = b_g * (1.0 - 0.52 * tip_brown) + 0.57 * (0.52 * tip_brown)
    b_b = b_b * (1.0 - 0.50 * tip_brown) + 0.32 * (0.50 * tip_brown)

    # Petiole & hastula olive-brown woody stalk + darker curved thorns + bleached cream filifers
    pet_profile = np.sqrt(np.clip(1.0 - (np.abs(dx) / np.maximum(1e-4, pet_half_w)) ** 2, 0.0, 1.0))
    pet_fib = 0.03 * np.sin(dx * 520.0 + 4.0 * n_leaf)
    p_r = 0.50 + 0.10 * pet_profile + pet_fib
    p_g = 0.44 + 0.08 * pet_profile + pet_fib
    p_b = 0.26 + 0.05 * pet_profile + pet_fib

    is_stalk = in_petiole | in_hastula
    fr_r = np.where(is_stalk, p_r, b_r)
    fr_g = np.where(is_stalk, p_g, b_g)
    fr_b = np.where(is_stalk, p_b, b_b)

    # Thorn darkening & filifer cream-tan threads
    fr_r = np.where(in_thorn, 0.38, fr_r)
    fr_g = np.where(in_thorn, 0.25, fr_g)
    fr_b = np.where(in_thorn, 0.14, fr_b)
    fr_r = np.where(in_thread, 0.72, fr_r)
    fr_g = np.where(in_thread, 0.63, fr_g)
    fr_b = np.where(in_thread, 0.42, fr_b)

    # Zero out transparent background BEFORE edge dilation so PNG compresses cleanly (~450-700KB)!
    fr_rgb = np.stack([np.clip(fr_r, 0, 1), np.clip(fr_g, 0, 1), np.clip(fr_b, 0, 1)], axis=-1)
    fr_rgb = np.where(alpha_frond[:, :, None] > 0.5, fr_rgb, 0.0)
    frond_rgba = np.concatenate([fr_rgb, alpha_frond[:, :, None]], axis=-1).astype(np.float32)
    frond_rgba = dilate_alpha_rgb(frond_rgba, iterations=8)

    # High-contrast 1024x1024 normal map catching every single V-pleat ridge, valley & vein
    h_frond = (
        (0.84 * pleat_v + 0.18 * midrib + 0.09 * veins + 0.04 * n_leaf) * in_blade
        + (0.55 * pet_profile + 0.10 * n_leaf) * is_stalk
        + 0.25 * in_thread
    )
    frond_normal = height_to_normal(h_frond, strength=3.2, periodic=False)

    # 512x512 Roughness Map (waxy sunlit cuticle 0.36..0.52 -> matte dried tips & petiole 0.74..0.84)
    rough_full = (
        (0.46 - 0.10 * pleat_v + 0.05 * (1.0 - pleat_v) + 0.32 * tip_brown) * in_blade
        + 0.76 * is_stalk
        + 0.82 * in_thread
        + 0.52 * (1.0 - alpha_frond)
    )
    rough_512 = np.clip(rough_full[::2, ::2], 0.32, 0.90)
    frond_rough = np.repeat(rough_512[:, :, None], 3, axis=-1).astype(np.float32)

    return (
        numpy_to_blender_image("Pacifica_PalmBark_Albedo", bark_albedo, non_color=False),
        numpy_to_blender_image("Pacifica_PalmBark_Normal", bark_normal, non_color=True),
        numpy_to_blender_image("Pacifica_PalmBark_Roughness", bark_rough, non_color=True),
        numpy_to_blender_image("Pacifica_PalmThatch_RGBA", th_rgba, non_color=False),
        numpy_to_blender_image("Pacifica_PalmThatch_Normal", th_normal, non_color=True),
        numpy_to_blender_image("Pacifica_PalmFrond_RGBA", frond_rgba, non_color=False),
        numpy_to_blender_image("Pacifica_PalmFrond_Normal", frond_normal, non_color=True),
        numpy_to_blender_image("Pacifica_PalmFrond_Roughness", frond_rough, non_color=True),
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


def _draw_sdf_text_uv(canvas, u, v, text, u0, v0, u1, v1, fg_col, shadow_col=None, stroke=0.14):
    """Crisp antialiased capsule-stroke vector text rasterized directly into a [0,1] UV canvas."""
    glyphs = {
        "A": [(0.08, 0.0, 0.50, 1.0), (0.50, 1.0, 0.92, 0.0), (0.24, 0.36, 0.76, 0.36)],
        "B": [
            (0.12, 0.0, 0.12, 1.0), (0.12, 1.0, 0.68, 1.0), (0.68, 1.0, 0.86, 0.85),
            (0.86, 0.85, 0.86, 0.62), (0.86, 0.62, 0.65, 0.50), (0.12, 0.50, 0.68, 0.50),
            (0.68, 0.50, 0.88, 0.36), (0.88, 0.36, 0.88, 0.14), (0.88, 0.14, 0.68, 0.0),
            (0.68, 0.0, 0.12, 0.0),
        ],
        "C": [
            (0.86, 0.84, 0.66, 1.0), (0.66, 1.0, 0.34, 1.0), (0.34, 1.0, 0.14, 0.80),
            (0.14, 0.80, 0.14, 0.20), (0.14, 0.20, 0.34, 0.0), (0.34, 0.0, 0.66, 0.0),
            (0.66, 0.0, 0.86, 0.16),
        ],
        "E": [(0.14, 0.0, 0.14, 1.0), (0.14, 1.0, 0.86, 1.0), (0.14, 0.52, 0.72, 0.52), (0.14, 0.0, 0.86, 0.0)],
        "F": [(0.14, 0.0, 0.14, 1.0), (0.14, 1.0, 0.86, 1.0), (0.14, 0.52, 0.72, 0.52)],
        "I": [(0.50, 0.0, 0.50, 1.0), (0.24, 1.0, 0.76, 1.0), (0.24, 0.0, 0.76, 0.0)],
        "J": [(0.74, 1.0, 0.74, 0.22), (0.74, 0.22, 0.56, 0.0), (0.56, 0.0, 0.30, 0.0), (0.30, 0.0, 0.14, 0.18)],
        "N": [(0.14, 0.0, 0.14, 1.0), (0.14, 1.0, 0.86, 0.0), (0.86, 0.0, 0.86, 1.0)],
        "O": [
            (0.34, 1.0, 0.66, 1.0), (0.66, 1.0, 0.88, 0.78), (0.88, 0.78, 0.88, 0.22),
            (0.88, 0.22, 0.66, 0.0), (0.66, 0.0, 0.34, 0.0), (0.34, 0.0, 0.12, 0.22),
            (0.12, 0.22, 0.12, 0.78), (0.12, 0.78, 0.34, 1.0),
        ],
        "P": [
            (0.14, 0.0, 0.14, 1.0), (0.14, 1.0, 0.68, 1.0), (0.68, 1.0, 0.88, 0.84),
            (0.88, 0.84, 0.88, 0.62), (0.88, 0.62, 0.68, 0.48), (0.68, 0.48, 0.14, 0.48),
        ],
        "R": [
            (0.14, 0.0, 0.14, 1.0), (0.14, 1.0, 0.68, 1.0), (0.68, 1.0, 0.88, 0.84),
            (0.88, 0.84, 0.88, 0.62), (0.88, 0.62, 0.68, 0.48), (0.68, 0.48, 0.14, 0.48),
            (0.52, 0.48, 0.88, 0.0),
        ],
        "S": [
            (0.84, 0.86, 0.66, 1.0), (0.66, 1.0, 0.32, 1.0), (0.32, 1.0, 0.14, 0.84),
            (0.14, 0.84, 0.16, 0.62), (0.16, 0.62, 0.84, 0.40), (0.84, 0.40, 0.86, 0.16),
            (0.86, 0.16, 0.66, 0.0), (0.66, 0.0, 0.32, 0.0), (0.32, 0.0, 0.14, 0.14),
        ],
        "T": [(0.06, 1.0, 0.94, 1.0), (0.50, 1.0, 0.50, 0.0)],
        "$": [
            (0.82, 0.82, 0.64, 0.92), (0.64, 0.92, 0.34, 0.92), (0.34, 0.92, 0.18, 0.78),
            (0.18, 0.78, 0.20, 0.58), (0.20, 0.58, 0.80, 0.42), (0.80, 0.42, 0.82, 0.20),
            (0.82, 0.20, 0.64, 0.08), (0.64, 0.08, 0.34, 0.08), (0.34, 0.08, 0.16, 0.18),
            (0.50, 0.0, 0.50, 1.0),
        ],
        "4": [(0.74, 0.0, 0.74, 1.0), (0.74, 1.0, 0.14, 0.34), (0.14, 0.34, 0.90, 0.34)],
        " ": [],
    }
    n = len(text)
    if n == 0:
        return
    cw = (u1 - u0) / (n + 0.28 * max(0, n - 1))
    gap = cw * 0.28
    ch_h = v1 - v0
    aa = 0.045

    def _paint_pass(du_off, dv_off, col_rgb):
        col_arr = np.array(col_rgb, dtype=np.float32)
        for idx, ch in enumerate(text):
            segs = glyphs.get(ch.upper(), [])
            if not segs:
                continue
            cu0 = u0 + idx * (cw + gap) + du_off
            cv0 = v0 + dv_off
            mask = (
                (u >= cu0 - 0.22 * cw) & (u <= cu0 + 1.22 * cw)
                & (v >= cv0 - 0.22 * ch_h) & (v <= cv0 + 1.22 * ch_h)
            )
            lu = (u[mask] - cu0) / cw
            lv = (v[mask] - cv0) / ch_h
            d_min = np.full_like(lu, 1e6)
            for ax, ay, bx, by in segs:
                pax, pay = lu - ax, lv - ay
                bax, bay = bx - ax, by - ay
                denom = bax * bax + bay * bay + 1e-12
                t = np.clip((pax * bax + pay * bay) / denom, 0.0, 1.0)
                d = np.hypot(pax - bax * t, pay - bay * t)
                d_min = np.minimum(d_min, d)
            alpha = np.clip((stroke * 0.5 + aa - d_min) / aa, 0.0, 1.0)
            canvas[mask] = canvas[mask] * (1.0 - alpha[:, None]) + col_arr[None, :] * alpha[:, None]

    if shadow_col is not None:
        _paint_pass(0.08 * cw, -0.07 * ch_h, shadow_col)
    _paint_pass(0.0, 0.0, fg_col)


def generate_taco_truck_atlas():
    """
    Generates a crisp 512x512 RGB texture atlas (`Pacifica_TacoTruck_Atlas`) packing:
      - Top half (v in [0.50, 1.00]): Roof signboard (`PACIFICA TACOS` + California sun, curling wave & taco)
      - Bottom-left (u in [0.00, 0.50], v in [0.00, 0.50]): Coral-and-cream striped canvas awning
      - Bottom-right (u in [0.50, 1.00], v in [0.00, 0.50]): Sidewalk A-frame chalkboard taco menu
    """
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
    u = (xx + 0.5) / s
    # Match numpy_to_blender_image flipud so (u, v) directly matches glTF UV space
    v = 1.0 - (yy + 0.5) / s

    grain = periodic_fbm(s, s, base_freq=12, octaves=3, seed=911)
    weave = np.sin(u * math.tau * 96.0) * np.cos(v * math.tau * 96.0)
    canvas = np.zeros((s, s, 3), dtype=np.float32)

    # --- 1. Top Half: Vintage Roof Signboard ("PACIFICA TACOS" + Taco & Surf Wave Emblem) ---
    top = v >= 0.50
    wood_plank = 0.028 * np.sin(v * 95.0) + 0.025 * grain
    sign_bg = np.array([0.96, 0.91, 0.82], dtype=np.float32)
    canvas[top] = np.clip(sign_bg[None, :] + wood_plank[top, None], 0.0, 1.0)

    # Outer teak border + teal/coral retro pinstripe frame
    dist_edge = np.minimum(np.minimum(u, 1.0 - u), np.minimum(v - 0.50, 1.0 - v))
    teak_frame = top & (dist_edge < 0.022)
    teal_stripe = top & (dist_edge >= 0.024) & (dist_edge < 0.038)
    coral_stripe = top & (dist_edge >= 0.043) & (dist_edge < 0.052)
    canvas[teak_frame] = np.array([0.45, 0.28, 0.14], dtype=np.float32)
    canvas[teal_stripe] = np.array([0.14, 0.52, 0.50], dtype=np.float32)
    canvas[coral_stripe] = np.array([0.90, 0.35, 0.23], dtype=np.float32)

    # Stylized Sun + Curling Surf Wave + Golden Taco Emblem (u in [0.07..0.30], v in [0.56..0.94])
    sun_r = np.hypot((u - 0.175) / 0.095, (v - 0.77) / 0.155)
    sun_m = np.clip((1.02 - sun_r) / 0.06, 0.0, 1.0) * top
    sun_col = np.array([0.96, 0.72, 0.22], dtype=np.float32)
    canvas = canvas * (1.0 - sun_m[:, :, None]) + sun_col[None, None, :] * sun_m[:, :, None]

    # Curling turquoise surf wave beneath sun
    wave_y_c = 0.67 + 0.045 * np.sin((u - 0.08) * 32.0) - 0.22 * np.maximum(0.0, 0.16 - u)
    in_wave = top & (u >= 0.075) & (u <= 0.285) & (v >= 0.585) & (v <= wave_y_c)
    foam_band = top & (u >= 0.08) & (u <= 0.285) & (np.abs(v - wave_y_c) < 0.013)
    canvas[in_wave] = np.array([0.11, 0.56, 0.60], dtype=np.float32)
    canvas[foam_band] = np.array([0.98, 0.96, 0.92], dtype=np.float32)

    # Golden Crispy Taco nestled on right edge of emblem (u_c=0.218, v_c=0.625)
    tu = (u - 0.218) / 0.066
    tv = (v - 0.625) / 0.100
    taco_r = np.hypot(tu, tv)
    taco_fillings = top & (tv >= 0.0) & (taco_r <= 1.08) & (taco_r >= 0.75)
    # Lettuce green + red salsa speckles
    lettuce_m = taco_fillings & (np.sin(tu * 14.0) > -0.25)
    salsa_m = taco_fillings & (np.sin(tu * 22.0 + 1.2) > 0.45)
    canvas[lettuce_m] = np.array([0.28, 0.68, 0.26], dtype=np.float32)
    canvas[salsa_m] = np.array([0.88, 0.24, 0.18], dtype=np.float32)
    taco_shell = top & (tv >= 0.0) & (taco_r <= 0.92)
    shell_toast = 0.06 * np.sin(tu * 18.0) * np.cos(tv * 16.0)
    canvas[taco_shell] = np.clip(np.array([0.93, 0.71, 0.22], dtype=np.float32) + shell_toast[taco_shell, None], 0.0, 1.0)

    # Crisp Sign Lettering: "PACIFICA" & "TACOS"
    _draw_sdf_text_uv(
        canvas, u, v, "PACIFICA", 0.33, 0.765, 0.93, 0.915,
        fg_col=(0.09, 0.38, 0.38), shadow_col=(0.91, 0.69, 0.24), stroke=0.17,
    )
    _draw_sdf_text_uv(
        canvas, u, v, "TACOS", 0.36, 0.585, 0.90, 0.735,
        fg_col=(0.89, 0.31, 0.20), shadow_col=(0.24, 0.15, 0.09), stroke=0.19,
    )

    # --- 2. Bottom-Left Quadrant: Coral-and-Cream Striped Canvas Awning ---
    bl = (u < 0.50) & (v < 0.50)
    stripe_idx = np.floor((u / 0.50) * 11.0).astype(np.int32)
    is_coral = (stripe_idx % 2) == 0
    coral_c = np.array([0.90, 0.34, 0.24], dtype=np.float32)
    cream_c = np.array([0.97, 0.92, 0.83], dtype=np.float32)
    awning_c = np.where(is_coral[:, :, None], coral_c[None, None, :], cream_c[None, None, :])
    # Canvas weave & bottom scalloped valance shading
    valance_shade = 1.0 - 0.18 * np.exp(-((v - 0.08) / 0.03) ** 2) - 0.10 * (v < 0.08)
    awning_c = np.clip(awning_c * (valance_shade[:, :, None] + 0.025 * weave[:, :, None] + 0.02 * grain[:, :, None]), 0.0, 1.0)
    canvas[bl] = awning_c[bl]

    # --- 3. Bottom-Right Quadrant: Sidewalk A-Frame Chalkboard Menu ---
    br = (u >= 0.50) & (v < 0.50)
    chalk_bg = np.clip(np.array([0.12, 0.16, 0.18], dtype=np.float32) + 0.025 * grain[:, :, None], 0.0, 1.0)
    canvas[br] = chalk_bg[br]

    br_dist = np.minimum(np.minimum(u - 0.50, 1.0 - u), np.minimum(v, 0.50 - v))
    br_border = br & (br_dist >= 0.018) & (br_dist < 0.028)
    canvas[br_border] = np.array([0.45, 0.82, 0.75], dtype=np.float32)

    # Mini golden taco header icon on menu
    mtu = (u - 0.75) / 0.055
    mtv = (v - 0.39) / 0.048
    mt_r = np.hypot(mtu, mtv)
    mt_shell = br & (mtv >= 0.0) & (mt_r <= 0.95)
    canvas[mt_shell] = np.array([0.94, 0.74, 0.25], dtype=np.float32)

    _draw_sdf_text_uv(canvas, u, v, "TACOS", 0.58, 0.27, 0.92, 0.355, fg_col=(0.97, 0.94, 0.86), stroke=0.16)
    _draw_sdf_text_uv(canvas, u, v, "BAJA $4", 0.56, 0.17, 0.94, 0.235, fg_col=(0.94, 0.48, 0.35), stroke=0.14)
    _draw_sdf_text_uv(canvas, u, v, "CARNE $4", 0.55, 0.085, 0.95, 0.145, fg_col=(0.50, 0.86, 0.78), stroke=0.14)

    # Turquoise wave underline at bottom of chalkboard
    wave_line = br & (u >= 0.56) & (u <= 0.94) & (np.abs(v - (0.05 + 0.010 * np.sin((u - 0.56) * 45.0))) < 0.006)
    canvas[wave_line] = np.array([0.24, 0.76, 0.80], dtype=np.float32)

    return numpy_to_blender_image("Pacifica_TacoTruck_Atlas", np.clip(canvas, 0.0, 1.0).astype(np.float32), non_color=False)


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
    nw_wave_y = info["nw_wave_y"]
    nw_mound_y = info["nw_mound_y"]
    d_pt = info["d_pt"]
    pt_track_band = info["pt_track_band"]
    pt_berm_y = info["pt_berm_y"]
    pt_hip_y = info["pt_hip_y"]
    miniramp_y = info["miniramp_y"]
    w_mr_z = info["w_mr_z"]
    end_fade_x = info["end_fade_x"]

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

    # Warm coastal terracotta/asphalt-tint along the Pumptrack loop + darker skated center line
    pt_mult = srgb_to_linear(np.array([0.65, 0.55, 0.49])) / np.maximum(1e-4, conc_actual_lin)
    pt_hip_mult = srgb_to_linear(np.array([0.70, 0.63, 0.57])) / np.maximum(1e-4, conc_actual_lin)
    pt_w = np.clip(pt_track_band * 0.88, 0.0, 1.0)
    c_r = c_r * (1.0 - pt_w) + pt_mult[0] * (1.0 + 0.04 * n_drift) * pt_w
    c_g = c_g * (1.0 - pt_w) + pt_mult[1] * (1.0 + 0.035 * n_drift) * pt_w
    c_b = c_b * (1.0 - pt_w) + pt_mult[2] * (1.0 + 0.03 * n_drift) * pt_w

    pt_hip_w = smoothstep5(pt_hip_y / 0.14) * 0.72
    c_r = c_r * (1.0 - pt_hip_w) + pt_hip_mult[0] * pt_hip_w
    c_g = c_g * (1.0 - pt_hip_w) + pt_hip_mult[1] * pt_hip_w
    c_b = c_b * (1.0 - pt_hip_w) + pt_hip_mult[2] * pt_hip_w

    # Darker urethane flow-line racing patina along straight center & high berm line
    flow_center = np.where(pt_berm_y > 0.15, d_pt - 0.50, d_pt)
    pt_flow_patina = np.exp(-(flow_center / 0.72) ** 2) * pt_track_band * 0.14
    pt_berm_crest = 0.08 * np.clip(pt_berm_y / 2.05, 0.0, 1.0)
    c_r = c_r * (1.0 - pt_flow_patina) + pt_berm_crest
    c_g = c_g * (1.0 - pt_flow_patina) + pt_berm_crest * 0.92
    c_b = c_b * (1.0 - pt_flow_patina) + pt_berm_crest * 0.85

    # Crest highlight & base crease AO on East & NW Surf-Wave Banks + Flow Spine Mound
    any_wave = np.maximum(wave_y, nw_wave_y)
    crest = 0.08 * np.clip(
        np.maximum(np.maximum(wave_y / 1.6, nw_wave_y / 1.35), nw_mound_y / 0.85),
        0.0,
        1.0,
    )
    base_ao = 1.0 - 0.16 * np.exp(-((any_wave - 0.16) / 0.22) ** 2) * np.clip(any_wave / 0.05, 0.0, 1.0)
    base_ao *= 1.0 - 0.06 * np.exp(-((nw_mound_y - 0.06) / 0.08) ** 2) * np.clip(nw_mound_y / 0.02, 0.0, 1.0)
    c_r = (c_r + crest) * base_ao
    c_g = (c_g + crest * 0.95) * base_ao
    c_b = (c_b + crest * 0.88) * base_ao

    # Long Mini-Ramp cool coastal shotcrete plaster tint + -1.35m floor AO
    inside_mr = smoothstep5(-miniramp_y / 0.16)
    mr_depth_ao = 1.0 - 0.22 * np.clip(-miniramp_y / MINIRAMP_DEPTH, 0.0, 1.0)
    mr_mult = srgb_to_linear(np.array([0.67, 0.74, 0.76])) / np.maximum(1e-4, conc_actual_lin)
    c_r = c_r * (1.0 - 0.65 * inside_mr) + mr_mult[0] * mr_depth_ao * (0.65 * inside_mr)
    c_g = c_g * (1.0 - 0.65 * inside_mr) + mr_mult[1] * mr_depth_ao * (0.65 * inside_mr)
    c_b = c_b * (1.0 - 0.65 * inside_mr) + mr_mult[2] * mr_depth_ao * (0.65 * inside_mr)

    # Pool marcite plaster tint + deep bowl AO (calibrated to -3.10m Deep End)
    inside_bowl = smoothstep5((-d_bowl) / 0.55) * (1.0 - w_rollin * 0.85)
    depth_ao = 1.0 - 0.30 * np.clip(-yy / 3.10, 0.0, 1.0) * (d_bowl < 0.0)
    wall_curve_ao = 1.0 - 0.11 * np.exp(-((u_wall - 0.72) / 0.25) ** 2) * (d_bowl < 0.0)
    plaster_mult = srgb_to_linear(np.array([0.62, 0.73, 0.78])) / np.maximum(1e-4, conc_actual_lin)
    c_r = c_r * (1.0 - 0.70 * inside_bowl) + plaster_mult[0] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)
    c_g = c_g * (1.0 - 0.70 * inside_bowl) + plaster_mult[1] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)
    c_b = c_b * (1.0 - 0.70 * inside_bowl) + plaster_mult[2] * depth_ao * wall_curve_ao * (0.70 * inside_bowl)

    # Visible sweeping urethane wheel carve tracks along bowl walls, East/NW wave faces & Mini-Ramp transitions
    wave_carve = np.maximum(
        np.clip(wave_y / 1.15, 0.0, 1.0) * np.exp(-((wave_y - 0.88) / 0.38) ** 2),
        np.clip(nw_wave_y / 0.98, 0.0, 1.0) * np.exp(-((nw_wave_y - 0.74) / 0.32) ** 2),
    )
    bowl_carve = np.exp(-((u_wall - 0.50) / 0.22) ** 2) * (d_bowl < -0.20) * (1.0 - w_rollin)
    mr_carve = np.exp(-((w_mr_z - 0.58) / 0.20) ** 2) * (w_mr_z > 0.22) * (w_mr_z < 0.95) * end_fade_x
    carve_streaks = 0.55 + 0.45 * np.sin(xx * 0.95 + zz * 1.15)
    patina = np.clip(wave_carve + 0.9 * bowl_carve + 0.75 * mr_carve, 0.0, 1.0) * carve_streaks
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
      - Exact 0.25m resolution across [-34..+34] x [-24..+24] (matches LiDAR 1:1!)
      - Extra vertex resolution across wet-sand surf wash zone (z in [24..33])
      - Progressive coastal sand skirt out to [-650..+650] x [-420..+41]
    Assigns 3 seamless materials:
      0: Pacifica_Concrete      (5-pool snake-run, transitions, wave bank, sand-blended outer deck)
      1: Pacifica_Concrete_Slab (flat 4m x 4m saw-cut expansion-joint deck slabs)
      2: Pacifica_Beach_Sand    (wind-rippled golden beach sand + glossy wet shoreline)
    """
    xs_far_w = np.array([-650.0, -340.0, -180.0, -100.0, -64.0], dtype=np.float64)
    xs_mid_w = np.linspace(-50.0, LIDAR_MIN_X, 11)[:-1]
    xs_core = np.concatenate([
        np.linspace(LIDAR_MIN_X, -29.5, 9)[:-1],
        np.linspace(-29.5, 29.5, 211),  # ~0.28m fine mesh across all skateable features
        np.linspace(29.5, LIDAR_MAX_X, 9)[1:],
    ])
    xs_mid_e = np.linspace(LIDAR_MAX_X, 50.0, 11)[1:]
    xs_far_e = np.array([64.0, 100.0, 180.0, 340.0, 650.0], dtype=np.float64)
    xs = np.concatenate([xs_far_w, xs_mid_w, xs_core, xs_mid_e, xs_far_e])

    zs_far_n = np.array([-420.0, -240.0, -150.0, -100.0], dtype=np.float64)
    zs_mid_n = np.linspace(-84.0, LIDAR_MIN_Z, 12)[:-1]
    zs_core = np.concatenate([
        np.linspace(LIDAR_MIN_Z, -60.0, 11)[:-1],       # North deck edge (-66..-60, 0.60m)
        np.linspace(-60.0, -49.0, 45)[:-1],             # Long Mini-Ramp quarter-pipes (0.25m exact)
        np.linspace(-49.0, -44.5, 8)[:-1],              # Plaza between Mini-Ramp & Pumptrack (0.64m)
        np.linspace(-44.5, -23.0, 73)[:-1],             # Oval Surfskate Pumptrack (0.30m)
        np.linspace(-23.0, -17.5, 10)[:-1],             # Bowl-to-Pumptrack apron (0.61m)
        np.linspace(-17.5, 20.5, 153)[:-1],             # 5-Pool Snake-Run Bowl + Waves (0.25m exact)
        np.linspace(20.5, LIDAR_MAX_Z, 9),              # South deck edge (+20.5..+24.0, 0.44m)
    ])
    zs_mid_s = np.concatenate([
        np.linspace(LIDAR_MAX_Z, 33.0, 13)[1:],  # 0.75m dense rows along wet-sand surf wash zone!
        np.array([35.5, 38.5, 41.0], dtype=np.float64),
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
    nw_wave_y = info["nw_wave_y"]
    nw_mound_y = info["nw_mound_y"]
    pt_track_band = info["pt_track_band"]
    pumptrack_y = info["pumptrack_y"]
    miniramp_y = info["miniramp_y"]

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
                    nw_wave_y[iz, ix], nw_wave_y[iz + 1, ix], nw_wave_y[iz + 1, ix + 1], nw_wave_y[iz, ix + 1],
                    nw_mound_y[iz, ix], nw_mound_y[iz + 1, ix], nw_mound_y[iz + 1, ix + 1], nw_mound_y[iz, ix + 1],
                    pt_track_band[iz, ix], pt_track_band[iz + 1, ix], pt_track_band[iz + 1, ix + 1], pt_track_band[iz, ix + 1],
                    abs(pumptrack_y[iz, ix]), abs(pumptrack_y[iz + 1, ix]), abs(pumptrack_y[iz + 1, ix + 1]), abs(pumptrack_y[iz, ix + 1]),
                    abs(miniramp_y[iz, ix]), abs(miniramp_y[iz + 1, ix]), abs(miniramp_y[iz + 1, ix + 1]), abs(miniramp_y[iz, ix + 1]),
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


def extract_bowl_coping_contour(n_samples=640):
    """
    Extracts the smooth d_bowl(x, z) == 0 lip contour via marching squares across the entire
    5-pool Snake-Run complex, chains segments into a closed ordered loop, smooths it,
    and excludes the Roll-In mouth.
    """
    gx = np.linspace(-29.5, 22.5, 320)
    gz = np.linspace(-16.5, 19.5, 220)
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
        if best_d > 0.5:
            raise RuntimeError(f"Disconnected coping contour detected (gap={math.sqrt(best_d):.2f}m)")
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
    keep = w_roll < 0.01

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
    arc-length UVs so every turquoise ceramic tile curves cleanly around the 5-pool Snake-Run.
    """
    pts = extract_bowl_coping_contour(n_samples=640)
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
    along the 5-pool Snake-Run lip with clean arc-length UVs for precast seams & grind scuff marks.
    """
    pts = extract_bowl_coping_contour(n_samples=600)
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
        # Smooth end-taper right into the Roll-In concrete cheeks so coping ends sit flush with zero lip step
        end_taper = float(smoothstep5(min(i / 5.0, (n_pts - 1 - i) / 5.0, 1.0)))
        rad_i = rad * (0.35 + 0.65 * end_taper)
        ty_surf = float(evaluate_surface_height(tx, tz))
        # In Blender coords: outward = (gx, -gz, 0), up = (0, 0, 1)
        out_vec = Vector((gx, -gz, 0.0)).normalized()
        up_vec = Vector((0.0, 0.0, 1.0))
        center = Vector((tx, -tz, ty_surf + 0.015 * end_taper - 0.025 * (1.0 - end_taper)))
        ring = []
        for k in range(n_ring):
            ang = (k / n_ring) * math.tau
            # Slight bullnose flattening on top/bottom
            p = center + out_vec * (math.cos(ang) * rad_i) + up_vec * (math.sin(ang) * rad_i * 0.90)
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


def build_miniramp_tiles_and_coping(mr_tile_mat, coping_mat):
    """
    Builds the two dedicated 42m straight precast/steel coping tubes (`Pacifica_MiniRamp_Coping`)
    AND coastal terracotta/turquoise ceramic accent tile bands (`Pacifica_MiniRamp_Tiles`)
    along both the South (z = -49.5) and North (z = -59.5) lips of the Long Mini-Ramp.
    """
    n_pts = 85
    xs = np.linspace(-MINIRAMP_COPING_HALF_X, MINIRAMP_COPING_HALF_X, n_pts)
    south_lip_z = MINIRAMP_CENTER_Z + MINIRAMP_HALF_Z  # -49.5 (inward = -Z, outward = +Z)
    north_lip_z = MINIRAMP_CENTER_Z - MINIRAMP_HALF_Z  # -59.5 (inward = +Z, outward = -Z)

    # --- 1. Coastal Mosaic Accent Tile Bands (`Pacifica_MiniRamp_Tiles`) ---
    s_depths = np.linspace(0.02, 0.70, 6)
    mesh_t = bpy.data.meshes.new("Pacifica_MiniRamp_Tiles")
    obj_t = bpy.data.objects.new("Pacifica_MiniRamp_Tiles", mesh_t)
    bpy.context.collection.objects.link(obj_t)
    bm_t = bmesh.new()
    uv_t = bm_t.loops.layers.uv.new("UVMap")

    for lip_z, inward_dz in ((south_lip_z, -1.0), (north_lip_z, 1.0)):
        grid_verts = []
        for i, tx in enumerate(xs):
            end_taper = float(smoothstep5(min(i / 4.0, (n_pts - 1 - i) / 4.0, 1.0)))
            row = []
            for s in s_depths:
                pz = lip_z + inward_dz * s
                ty_surf = float(evaluate_surface_height(float(tx), float(pz)))
                bot_taper = 1.0 - float(smoothstep5((s - 0.56) / 0.14))
                offset = -0.003 + 0.009 * bot_taper * end_taper
                row.append(bm_t.verts.new((float(tx), -float(pz), ty_surf + offset)))
            grid_verts.append(row)

        for i in range(n_pts - 1):
            u0 = (float(xs[i]) + MINIRAMP_COPING_HALF_X) / 1.20
            u1 = (float(xs[i + 1]) + MINIRAMP_COPING_HALF_X) / 1.20
            for j in range(len(s_depths) - 1):
                v0 = 1.0 - j / (len(s_depths) - 1)
                v1 = 1.0 - (j + 1) / (len(s_depths) - 1)
                verts_q = (
                    (grid_verts[i][j], grid_verts[i][j + 1], grid_verts[i + 1][j + 1], grid_verts[i + 1][j])
                    if inward_dz < 0.0
                    else (grid_verts[i][j], grid_verts[i + 1][j], grid_verts[i + 1][j + 1], grid_verts[i][j + 1])
                )
                f = bm_t.faces.new(verts_q)
                f.smooth = True
                if inward_dz < 0.0:
                    f.loops[0][uv_t].uv = (u0, v0)
                    f.loops[1][uv_t].uv = (u0, v1)
                    f.loops[2][uv_t].uv = (u1, v1)
                    f.loops[3][uv_t].uv = (u1, v0)
                else:
                    f.loops[0][uv_t].uv = (u0, v0)
                    f.loops[1][uv_t].uv = (u1, v0)
                    f.loops[2][uv_t].uv = (u1, v1)
                    f.loops[3][uv_t].uv = (u0, v1)

    bm_t.normal_update()
    for f in bm_t.faces:
        cz_f = -sum(v.co.y for v in f.verts) / 4.0
        inward_y_dir = 1.0 if cz_f > MINIRAMP_CENTER_Z else -1.0  # Blender +Y = -Z
        inward_up = Vector((0.0, inward_y_dir, 0.7)).normalized()
        if f.normal.dot(inward_up) < 0.0:
            f.normal_flip()
    bm_t.normal_update()
    bm_t.to_mesh(mesh_t)
    bm_t.free()
    obj_t.data.materials.append(mr_tile_mat)

    # --- 2. Two 42m Straight Bullnose Coping Tubes (`Pacifica_MiniRamp_Coping`) ---
    n_ring = 14
    rad = 0.082
    mesh_c = bpy.data.meshes.new("Pacifica_MiniRamp_Coping")
    obj_c = bpy.data.objects.new("Pacifica_MiniRamp_Coping", mesh_c)
    bpy.context.collection.objects.link(obj_c)
    bm_c = bmesh.new()
    uv_c = bm_c.loops.layers.uv.new("UVMap")

    for lip_z, out_dz in ((south_lip_z, 1.0), (north_lip_z, -1.0)):
        out_vec = Vector((0.0, -out_dz, 0.0)).normalized()
        up_vec = Vector((0.0, 0.0, 1.0))
        rings = []
        for i, tx in enumerate(xs):
            end_taper = float(smoothstep5(min(i / 4.0, (n_pts - 1 - i) / 4.0, 1.0)))
            rad_i = rad * (0.35 + 0.65 * end_taper)
            ty_surf = float(evaluate_surface_height(float(tx), float(lip_z)))
            center = Vector((float(tx), -float(lip_z), ty_surf + 0.015 * end_taper - 0.025 * (1.0 - end_taper)))
            ring = []
            for k in range(n_ring):
                ang = (k / n_ring) * math.tau
                p = center + out_vec * (math.cos(ang) * rad_i) + up_vec * (math.sin(ang) * rad_i * 0.90)
                ring.append(bm_c.verts.new(p))
            rings.append(ring)

        for i in range(n_pts - 1):
            u0 = (float(xs[i]) + MINIRAMP_COPING_HALF_X) / 2.40
            u1 = (float(xs[i + 1]) + MINIRAMP_COPING_HALF_X) / 2.40
            for k in range(n_ring):
                k2 = (k + 1) % n_ring
                v0 = k / n_ring
                v1 = (k + 1) / n_ring
                f = bm_c.faces.new((rings[i][k], rings[i + 1][k], rings[i + 1][k2], rings[i][k2]))
                f.smooth = True
                f.loops[0][uv_c].uv = (u0, v0)
                f.loops[1][uv_c].uv = (u1, v0)
                f.loops[2][uv_c].uv = (u1, v1)
                f.loops[3][uv_c].uv = (u0, v1)

        for end_ring, flip in [(rings[0], True), (rings[-1], False)]:
            verts_cap = list(reversed(end_ring)) if flip else end_ring
            f_cap = bm_c.faces.new(verts_cap)
            for lp in f_cap.loops:
                lp[uv_c].uv = (0.0, 0.0)

    bmesh.ops.recalc_face_normals(bm_c, faces=bm_c.faces)
    bm_c.normal_update()
    bm_c.to_mesh(mesh_c)
    bm_c.free()
    obj_c.data.materials.append(coping_mat)
    return obj_t, obj_c


def build_ocean_strip(ocean_mat):
    """
    Builds the subdivided Pacific Ocean water mesh named `Pacifica_Ocean_Water` (140 x 70 quads):
      - Starts at z = OCEAN_MESH_START_Z (28.50m) tucked beneath the sloping wet sand at y = -0.46m
      - Emerges cleanly at exact shoreline waterline z = OCEAN_WATERLINE_Z (28.98m)
      - Extends out to z = OCEAN_HORIZON_Z (450.0m)
      - Proper glTF TEXCOORD_0 UVs: v = 0.0 at shoreline (z=28.50) -> v = 1.0 at open horizon (z=450.0)
        (Encoded in Blender as uv.y = 1.0 - v_gltf because Blender glTF exporter flips V!)
    """
    xs_far_w = np.linspace(-650.0, -110.0, 13)[:-1]
    xs_mid = np.linspace(-110.0, 110.0, 117)
    xs_far_e = np.linspace(110.0, 650.0, 13)[1:]
    xs = np.concatenate([xs_far_w, xs_mid, xs_far_e])  # 141 points -> 140 X subdivisions

    zs_near = np.linspace(OCEAN_MESH_START_Z, 88.0, 53)
    zs_far = np.geomspace(88.0, OCEAN_HORIZON_Z, 19)[1:]
    zs = np.concatenate([zs_near, zs_far])  # 71 points -> 70 Z subdivisions

    mesh = bpy.data.meshes.new("Pacifica_Ocean_Water")
    obj = bpy.data.objects.new("Pacifica_Ocean_Water", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    verts = []
    for tz in zs:
        row = []
        # Damp wave height smoothly at shoreline so z < 29.2 stays safely locked at OCEAN_MEAN_Y
        shore_ramp = float(smoothstep5((float(tz) - 29.1) / 3.5))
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


def _palm_fan_r_env(theta_rad):
    """Shared radial fan envelope (in isotropic UV space) for 260-deg Washingtonia fronds."""
    max_ang = math.radians(130.0)
    ang_ratio = abs(theta_rad) / max_ang
    return 0.67 - 0.22 * (ang_ratio ** 1.15) - 0.13 * (ang_ratio ** 2.4)


def build_california_palms(bark_mat, thatch_mat, frond_mat):
    """
    Builds 22 iconic tall Southern California Mexican Fan Palms (Washingtonia robusta),
    heights 12.2m to 28.4m (multi-story SoCal skyscraper silhouettes paired with medium
    companion palms for natural scale contrast), clustered outside the [-34, 34] x [-66, 24] skatepark bounds:
      1. `Pacifica_Palm_Trunks`: Elephant-foot root-flared tapering ringed/diamond-scarred trunks
      2. `Pacifica_Palm_Thatch`: Tall shaggy multi-tiered dried-frond petticoat beards (1.60m-3.10m)
      3. `Pacifica_Palm_Fronds`: 44 golden-angle phyllotactic 3D cupped, pleated & weeping palmate
         fronds per palm in 4 botanical tiers with linear->sRGB COLOR_0 tier tinting and
         glTF TEXCOORD_0.y (1.0 at trunk petiole -> 0.72 at hastula -> 0.0 at tip).
    """
    # (tx, tz, height, lean_x, lean_z, s_curve_x, yaw_rad)
    palm_specs = [
        # NW Boardwalk Grove behind Mini-Ramp (3)
        (-38.0, -68.2, 26.4, 2.9, 1.4, -0.75, 0.4),
        (-35.8, -70.6, 12.8, 0.8, 1.2, 0.3, 1.5),
        (-40.2, -64.8, 21.8, 2.3, 0.7, -0.55, 2.7),
        # North Boardwalk West Pair behind Mini-Ramp (2)
        (-19.5, -70.4, 25.6, -1.7, 2.0, 0.75, 1.1),
        (-16.4, -71.8, 12.2, 0.7, 1.0, -0.2, 2.9),
        # North-Center Pair behind Mini-Ramp (2)
        (2.0, -70.8, 27.2, -2.1, 1.8, 0.8, 0.8),
        (-1.4, -72.2, 13.2, 0.6, 1.2, -0.3, 3.6),
        # NE Boardwalk Grove behind Mini-Ramp (3)
        (37.4, -68.0, 28.4, -2.2, 1.5, 0.85, 2.2),
        (40.0, -65.4, 14.0, -0.9, 0.7, -0.3, 4.1),
        (20.5, -70.6, 22.4, -1.8, 1.7, 0.55, 0.5),
        # East Pumptrack Flank (1, well north of Taco Truck at (37.8, -24.5) and East Bench at (35.2, -35.5))
        (39.2, -41.5, 24.2, -2.6, 1.1, 0.65, 1.3),
        # West Pumptrack Flank (1)
        (-38.8, -36.5, 23.8, 2.6, 1.2, -0.65, 2.4),
        # East Beach Grove (4)
        (38.6, -11.5, 25.4, -2.9, 1.3, 0.75, 1.9),
        (40.4, -8.4, 12.6, -1.0, -0.4, -0.2, 3.3),
        (38.8, 7.6, 26.8, -3.1, 1.5, 0.8, 0.7),
        (37.4, 20.5, 13.8, -1.3, 1.1, -0.3, 2.5),
        # West Beach Grove (4)
        (-38.8, -10.5, 24.6, 2.7, 1.2, -0.75, 1.4),
        (-40.6, -6.5, 12.4, 1.0, 0.9, 0.3, 4.5),
        (-38.5, 8.2, 27.6, 3.2, 1.2, -0.85, 0.9),
        (-40.8, 16.5, 13.0, 1.2, -0.5, 0.3, 3.1),
        # Far SW Coastal Pair behind Lifeguard Tower (2)
        (-43.5, 25.0, 25.8, 2.7, 1.4, -0.75, 2.0),
        (-41.6, 28.4, 12.8, 1.1, 0.5, 0.3, 0.6),
    ]

    bm_trunk = bmesh.new()
    uv_trunk = bm_trunk.loops.layers.uv.new("UVMap")

    bm_thatch = bmesh.new()
    uv_thatch = bm_thatch.loops.layers.uv.new("UVMap")

    bm_fronds = bmesh.new()
    uv_fronds = bm_fronds.loops.layers.uv.new("UVMap")
    col_fronds = bm_fronds.loops.layers.color.new("Color")

    golden_angle = math.pi * (3.0 - math.sqrt(5.0))  # ~137.508 deg phyllotaxis
    up_world = Vector((0.0, 0.0, 1.0))
    max_fan_ang = math.radians(130.0)
    ang_cols = [ -max_fan_ang + (2.0 * max_fan_ang) * (c / 8.0) for c in range(9) ]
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
        segs = 28 if height >= 20.0 else 20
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
            # Classic Washingtonia elephant-foot root flare (0.42-0.50m at sand -> slender 0.15-0.17m at crown)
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

        # --- Tall Shaggy Multi-Tiered Dried-Frond Petticoat Skirt (1.60m - 3.10m) ---
        skirt_h = min(3.10, 1.55 + (height - 11.8) * 0.11)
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
        # Airy coastal starburst silhouette (~4.6m - 5.5m wide) with long 1.0m-1.58m petioles & 1.6m-2.2m cupped blades
        crown_scale = (0.96 + 0.14 * (0.5 + 0.5 * math.cos(idx * 2.9 + 0.3))) * (0.96 if height >= 20.0 else 1.0)
        # (count, pitch_min_deg, pitch_max_deg, pet_min, pet_max, blade_len_min, blade_len_max, droop_min, droop_max, z_hi, z_lo, base_lin_rgb)
        tier_specs = [
            # Tier 1 (8): Upright young spears in bright sunlit olive-chartreuse
            (8,  54.0, 79.0, 1.00, 1.24, 1.02, 1.20, 0.32, 0.48,  0.24,  0.07, (0.62, 1.00, 0.54)),
            # Tier 2 (14): Full radiating crown fronds in lush sunlit California olive-emerald
            (14, 18.0, 48.0, 1.22, 1.54, 1.14, 1.34, 0.68, 0.98,  0.07, -0.07, (0.40, 0.74, 0.41)),
            # Tier 3 (11): Arching mature fronds in warmer golden-olive
            (11, -12.0, 14.0, 1.25, 1.58, 1.10, 1.28, 0.98, 1.36, -0.08, -0.24, (0.56, 0.75, 0.36)),
            # Tier 4 (9): Weathered drooping dead/dying skirt fronds in sun-bleached straw-tan (#9c8254)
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

                # Per-frond subtle organic color depth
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

                # --- Part A: Slender 3D Arching Petiole (3x2 verts, 2 quads) ---
                pet_pts = []
                for pt_i, pt_t in enumerate((0.0, 0.5, 1.0)):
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
                    v_l = bm_fronds.verts.new(p_c - bs * w_p)
                    v_r = bm_fronds.verts.new(p_c + bs * w_p)
                    pet_rows.append((v_l, v_r))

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

                # --- Part B: 3D Cupped, Pleated & Weeping Radial Fan Blade (9x5 grid, 32 quads) ---
                fan_grid = []
                fan_uvs = []
                fan_cols = []
                for ri, rf in enumerate(r_rings):
                    ring_verts_f = []
                    ring_uvs_f = []
                    ring_cols_f = []
                    weep_t = max(0.0, (rf - 0.20) / 0.80)
                    col_r = core_col if ri == 0 else leaf_col
                    for ci, th_a in enumerate(ang_cols):
                        r_uv = rf * r_envs_uv[ci]
                        u_uv = 0.5 + r_uv * math.sin(th_a)
                        v_uv = max(0.01, min(0.99, 0.28 + r_uv * math.cos(th_a)))

                        r_phys = rf * blade_len * r_envs_phys_scale[ci]
                        rad_dir = bf * math.cos(th_a) + bs * math.sin(th_a)

                        # 3D domed umbrella cupping + alternating accordion macro-pleats + weeping droop
                        ang_norm_a = abs(th_a) / max_fan_ang
                        cup_z = (
                            0.13 * math.sin(rf * math.pi * 0.95)
                            - 0.14 * (ang_norm_a ** 1.35) * rf
                        ) * crown_scale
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
    Detailed SoCal Coastal Lifeguard Tower on the SW beach sand at (-36.8, y, +26.5)
    facing NE toward the skatepark & sunset:
      mats = [white_wood, pastel_blue_wood, dark_window, red_buoy, raw_timber]
    Features: support stilts + X-bracing, planked wrap-around deck + balusters + railings,
    dual-stringer stairs + handrails, angled trapezoidal cabin with panoramic reflective
    windows + corner mullions, sloped overhang roof + cupola vent, and red rescue buoy.
    """
    tx0, tz0 = -36.8, 26.5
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
    Builds weathered wooden boardwalk timber planks along the expanded North perimeter (z in [-68.4..-66.8]),
    an upgraded surfboard rack with 4 sculpted striped fiberglass surfboards at (-24.5, -67.6),
    and 4 coastal benches strictly outside playable & LiDAR bounds.
    mats = [timber, concrete_bench, surfboards_mat]
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 1. Weathered Wooden Boardwalk Apron outside North LiDAR edge (z=-67.6, x in [-29.0..+29.0])
    for bx in np.linspace(-29.0, 29.0, 20):
        bz = -67.6
        by = float(evaluate_surface_height(float(bx), bz)) + 0.04
        add_box_uv(bm, uv_layer, (float(bx), by, bz), (2.92, 0.09, 1.48), mat_idx=0, uv_scale=0.55)
    for sx_b in np.linspace(-30.0, 30.0, 21):
        by_b = float(evaluate_surface_height(float(sx_b), -67.6)) + 0.03
        add_box_uv(bm, uv_layer, (float(sx_b), by_b, -68.3), (0.14, 0.14, 0.14), mat_idx=0, uv_scale=0.8)

    # 2. Surfboard Rack at (-24.5, -67.6) overlooking the Long Mini-Ramp
    rx0, rz0 = -24.5, -67.6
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

    # 3. Coastal Boardwalk Benches strictly outside [-34, 34] x [-66, 24] LiDAR grid
    bench_specs = [
        (-14.5, -67.3, 0.0),
        (14.5, -67.3, 0.0),
        (35.2, 2.0, math.pi * 0.5),
        (35.2, -35.5, math.pi * 0.5),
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


def build_taco_truck(mats):
    """
    Builds a charming, low-poly California Vintage Surf Taco Truck (`Pacifica_TacoTruck`)
    parked beside the East Plaza apron at (37.8, y, -24.5), rotated -82 deg so its serving
    window, striped awning, chalkboard menu, and signboard face West (-X) toward the Bowl & Pumptrack
    (strictly outside [-34, 34] x [-66, 24] LiDAR bounds).
    mats = [mint_body, cream_upper, chrome, glass, tire_rubber, atlas, interior_glow, wood_trim, taillight]
    """
    tx0, tz0 = 37.8, -24.5
    rot_z = math.radians(-82.0)
    ca, sa = math.cos(rot_z), math.sin(rot_z)

    def wheel_ground_y(lx, lz):
        wx = tx0 + lx * ca + lz * sa
        wz = tz0 - lx * sa + lz * ca
        return float(evaluate_surface_height(wx, wz))

    y_fr = wheel_ground_y(1.82, 1.06)
    y_fl = wheel_ground_y(1.82, -1.06)
    y_rr = wheel_ground_y(-1.82, 1.06)
    y_rl = wheel_ground_y(-1.82, -1.06)

    base_y = 0.25 * (y_fr + y_fl + y_rr + y_rl) - 0.025
    pitch_y = math.atan2(-(0.5 * (y_fr + y_fl) - 0.5 * (y_rr + y_rl)), 3.64)
    roll_x = math.atan2(-(0.5 * (y_fr + y_rr) - 0.5 * (y_fl + y_rl)), 2.12)

    m_truck = (
        Matrix.Translation((tx0, -tz0, base_y))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Rotation(pitch_y, 4, "Y")
        @ Matrix.Rotation(roll_x, 4, "X")
    )

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    def add_local_box(
        lx, ly, lz, sx, sy, sz, mat_idx=0, rx=0.0, ry=0.0, rz=0.0,
        uv_mode="planar", uv_rect=None, parent_mat=m_truck,
    ):
        m_loc = (
            Matrix.Translation((lx, -lz, ly))
            @ Matrix.Rotation(rz, 4, "Z")
            @ Matrix.Rotation(ry, 4, "Y")
            @ Matrix.Rotation(rx, 4, "X")
            @ Matrix.Diagonal((sx, sz, sy, 1.0))
        )
        ret = bmesh.ops.create_cube(bm, size=1.0)
        verts = ret["verts"]
        # Store normalized unit-cube local positions before transforming
        unit_pos = {v: v.co.copy() for v in verts}
        v_set = set(verts)
        for v in verts:
            v.co = parent_mat @ m_loc @ v.co

        for f in bm.faces:
            if not all(v in v_set for v in f.verts):
                continue
            f.material_index = mat_idx
            # Compute face normal in unit-cube space for crisp non-mirrored atlas mapping
            p0, p1, p2 = unit_pos[f.verts[0]], unit_pos[f.verts[1]], unit_pos[f.verts[2]]
            un = (p1 - p0).cross(p2 - p0).normalized()
            if uv_mode == "signboard" and uv_rect is not None:
                u0, v0, u1, v1 = uv_rect
                for lp in f.loops:
                    c = unit_pos[lp.vert]
                    if un.y < -0.5:
                        ur, vr = c.x + 0.5, c.z + 0.5
                    elif un.y > 0.5:
                        ur, vr = 0.5 - c.x, c.z + 0.5
                    else:
                        ur, vr = 0.01, 0.02
                    lp[uv_layer].uv = (u0 + ur * (u1 - u0), v0 + vr * (v1 - v0))
            elif uv_mode == "awning" and uv_rect is not None:
                u0, v0, u1, v1 = uv_rect
                for lp in f.loops:
                    c = unit_pos[lp.vert]
                    ur = c.x + 0.5
                    if abs(un.z) > 0.5:
                        vr = c.y + 0.5
                    elif un.y < -0.5:
                        vr = (c.z + 0.5) * 0.18
                    else:
                        vr = 0.85
                    lp[uv_layer].uv = (u0 + ur * (u1 - u0), v0 + vr * (v1 - v0))
            elif uv_mode == "chalkboard" and uv_rect is not None:
                u0, v0, u1, v1 = uv_rect
                for lp in f.loops:
                    c = unit_pos[lp.vert]
                    if un.y < -0.5:
                        ur, vr = c.x + 0.5, c.z + 0.5
                    elif un.y > 0.5:
                        ur, vr = 0.5 - c.x, c.z + 0.5
                    else:
                        ur, vr = 0.04, 0.04
                    lp[uv_layer].uv = (u0 + ur * (u1 - u0), v0 + vr * (v1 - v0))
            else:
                n = f.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for lp in f.loops:
                    co = lp.vert.co
                    if az >= ax and az >= ay:
                        lp[uv_layer].uv = (co.x * 0.5, co.y * 0.5)
                    elif ax >= ay:
                        lp[uv_layer].uv = (co.y * 0.5, co.z * 0.5)
                    else:
                        lp[uv_layer].uv = (co.x * 0.5, co.z * 0.5)

    def add_local_cyl(lx, ly, lz, radius, depth, segments, axis, mat_idx, smooth=True):
        if axis == "Z":
            rot_ax = Matrix.Rotation(math.pi * 0.5, 4, "X")
        elif axis == "X":
            rot_ax = Matrix.Rotation(math.pi * 0.5, 4, "Y")
        else:
            rot_ax = Matrix.Identity(4)
        m_cyl = m_truck @ Matrix.Translation((lx, -lz, ly)) @ rot_ax
        ret = bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=segments,
            radius1=radius, radius2=radius, depth=depth, matrix=m_cyl,
        )
        v_set = set(ret["verts"])
        for f in bm.faces:
            if all(v in v_set for v in f.verts):
                f.material_index = mat_idx
                f.smooth = smooth
                for lp in f.loops:
                    lp[uv_layer].uv = (0.5, 0.5)

    # 1. Underbody Chassis + 4 Vintage Whitewall Wheels (radius 0.40m, axles at lx = +-1.82)
    # Split chassis around recessed walk-in kitchen floor well (x in [-2.03, 0.93], z in [-0.14, 1.02])
    add_local_box(-2.51, 0.37, 0.0, 0.96, 0.14, 1.72, mat_idx=4)   # Rear chassis section
    add_local_box(1.91, 0.37, 0.0, 1.96, 0.14, 1.72, mat_idx=4)    # Front chassis section
    add_local_box(-0.55, 0.37, -0.50, 2.96, 0.14, 0.72, mat_idx=4) # North chassis rail behind kitchen
    for wx in (-1.82, 1.82):
        add_local_box(wx, 0.40, 0.0, 0.12, 0.12, 2.04, mat_idx=4)
        for wz, side_s in ((-1.05, -1.0), (1.05, 1.0)):
            add_local_cyl(wx, 0.40, wz, 0.40, 0.25, 14, "Z", mat_idx=4)
            add_local_cyl(wx, 0.40, wz + side_s * 0.015, 0.27, 0.24, 12, "Z", mat_idx=1)
            add_local_cyl(wx, 0.40, wz + side_s * 0.032, 0.15, 0.23, 10, "Z", mat_idx=2)

    # 2. Pastel Seafoam-Mint Lower Body (#72c7b8) hollowed around walk-in kitchen cavity
    add_local_box(-2.66, 0.90, 0.0, 0.78, 0.98, 2.28, mat_idx=0)     # Rear tail skirt
    add_local_box(0.00, 0.90, 1.08, 2.72, 0.98, 0.12, mat_idx=0)     # South (+Z) lower serving wall
    add_local_box(0.00, 0.90, -0.64, 2.72, 0.98, 1.00, mat_idx=0)    # North (-Z) lower body behind kitchen
    add_local_box(1.15, 0.90, 0.44, 0.42, 0.98, 1.18, mat_idx=0)     # Lower cab divider wall
    add_local_box(2.66, 0.85, 0.0, 0.78, 0.88, 2.24, mat_idx=0)      # Front nose cowl
    add_local_box(-1.82, 1.14, 1.08, 0.92, 0.50, 0.12, mat_idx=0)    # South rear wheel-arch header
    add_local_box(-1.82, 1.14, -0.64, 0.92, 0.50, 1.00, mat_idx=0)   # North rear wheel-arch header
    add_local_box(1.82, 1.12, 0.0, 0.92, 0.46, 2.26, mat_idx=0)      # Front wheel-arch header
    # Inner recessed wheel-well backing + mint wheel-arch flare lips
    for wx in (-1.82, 1.82):
        add_local_box(wx, 0.65, -0.45 if wx < 0 else 0.0, 0.92, 0.48, 0.80 if wx < 0 else 1.66, mat_idx=4)
        for wz in (-1.15, 1.15):
            add_local_box(wx, 0.91, wz, 0.98, 0.08, 0.08, mat_idx=0)

    # Classic Chrome Waist Beltline Molding (4 exterior perimeter strips so kitchen interior stays open!)
    add_local_box(0.0, 1.39, 1.135, 6.12, 0.055, 0.06, mat_idx=2)    # South (+Z) chrome beltline
    add_local_box(0.0, 1.39, -1.135, 6.12, 0.055, 0.06, mat_idx=2)   # North (-Z) chrome beltline
    add_local_box(3.03, 1.39, 0.0, 0.06, 0.055, 2.33, mat_idx=2)     # Front (+X) chrome beltline
    add_local_box(-3.03, 1.39, 0.0, 0.06, 0.055, 2.33, mat_idx=2)    # Rear (-X) chrome beltline

    # 3. Warm Vintage Cream Upper Body (#f5ebd8) + Open South (+Z) Serving Window
    add_local_box(-0.75, 2.02, -1.08, 4.60, 1.24, 0.12, mat_idx=1)  # North wall
    add_local_box(-3.00, 2.02, 0.0, 0.12, 1.24, 2.28, mat_idx=1)    # Rear doors wall
    # Twin rear porthole/door windows
    for pz in (-0.52, 0.52):
        add_local_box(-3.07, 2.04, pz, 0.03, 0.44, 0.54, mat_idx=3)
    add_local_box(-3.08, 1.46, 0.08, 0.04, 0.14, 0.05, mat_idx=2)   # Rear door handle

    # South (+Z) serving wall split cleanly around open 3.0m x 0.84m serving cutout
    add_local_box(-2.55, 2.02, 1.08, 1.00, 1.24, 0.12, mat_idx=1)   # South rear corner
    add_local_box(1.25, 2.02, 1.08, 0.60, 1.24, 0.12, mat_idx=1)    # South cab divider
    add_local_box(-0.55, 2.44, 1.08, 3.00, 0.40, 0.12, mat_idx=1)   # South top header
    # Brushed stainless serving window jambs
    add_local_box(-2.03, 1.83, 1.08, 0.06, 0.84, 0.15, mat_idx=2)
    add_local_box(0.93, 1.83, 1.08, 0.06, 0.84, 0.15, mat_idx=2)
    add_local_box(-0.55, 2.25, 1.08, 3.02, 0.06, 0.15, mat_idx=2)

    # 4. Recessed Walk-In Kitchen Interior (Real Floor @ ly = 0.30, Narrow Front Counter Ledge, Warm Back Wall)
    add_local_box(-0.55, 0.275, 0.44, 3.00, 0.05, 1.18, mat_idx=4)   # Real dark non-slip kitchen floor (top @ ly = 0.30)
    add_local_box(-0.55, 0.84, 1.00, 2.98, 1.08, 0.04, mat_idx=2)    # Brushed stainless inner front apron wall
    add_local_box(-0.55, 1.38, 1.04, 3.00, 0.05, 0.22, mat_idx=2)    # Narrow inner stainless window sill (z in [0.93, 1.15])
    add_local_box(-0.55, 1.28, -0.14, 2.98, 1.98, 0.06, mat_idx=1)   # Warm vintage cream full-height kitchen back wall
    add_local_box(-0.55, 1.36, -0.05, 2.90, 0.04, 0.14, mat_idx=2)   # Rear stainless spice/prep ledge on back wall
    add_local_box(-0.55, 2.26, 0.56, 2.84, 0.08, 0.82, mat_idx=6)    # Overhead warm kitchen order light
    add_local_box(-2.06, 1.28, 0.44, 0.06, 1.98, 1.22, mat_idx=1)    # Full-height interior left bulkhead
    add_local_box(0.96, 1.28, 0.44, 0.06, 1.98, 1.22, mat_idx=1)     # Full-height interior right bulkhead

    # Folded outside stainless steel serving counter + 3 support brackets + taco counter props
    add_local_box(-0.55, 1.37, 1.34, 3.02, 0.05, 0.44, mat_idx=2)
    for bx in (-1.75, -0.55, 0.65):
        add_local_box(bx, 1.24, 1.28, 0.06, 0.24, 0.06, mat_idx=2, rx=0.72)
    add_local_box(-1.25, 1.46, 1.36, 0.22, 0.12, 0.14, mat_idx=2)   # Napkin dispenser
    add_local_cyl(-0.15, 1.47, 1.36, 0.045, 0.16, 8, "Y", mat_idx=8)  # Red salsa bottle
    add_local_cyl(-0.02, 1.46, 1.38, 0.045, 0.14, 8, "Y", mat_idx=0)  # Green salsa bottle

    # 5. Front Cab, Flush Windshield, Overhanging Roof Cap & Sun Visor
    for cz in (-1.05, 1.05):
        add_local_box(2.04, 2.02, cz, 1.06, 1.24, 0.12, mat_idx=1)            # Flush full-height cab wall
        add_local_box(2.04, 1.98, cz + (0.05 if cz > 0 else -0.05), 0.72, 0.56, 0.04, mat_idx=3)
        add_local_box(2.56, 1.98, cz, 0.26, 1.24, 0.14, mat_idx=1, ry=-0.20)  # Flush sloped A-pillar
    add_local_box(2.54, 1.98, 0.0, 0.24, 1.22, 2.22, mat_idx=1, ry=-0.20)     # Windshield frame
    add_local_box(2.63, 1.98, 0.0, 0.07, 0.76, 1.94, mat_idx=3, ry=-0.20)     # Tinted windshield
    add_local_box(2.67, 1.98, 0.0, 0.04, 0.78, 0.05, mat_idx=2, ry=-0.20)     # Split center mullion
    add_local_box(-0.18, 2.66, 0.0, 5.76, 0.14, 2.34, mat_idx=1)              # Main roof deck
    add_local_box(-0.22, 2.74, 0.0, 5.44, 0.08, 2.08, mat_idx=1)              # Rounded roof crown
    add_local_box(2.68, 2.52, 0.0, 0.36, 0.06, 2.24, mat_idx=0, ry=0.22)      # Mint sun visor

    # 6. Coral-and-Cream Striped Canvas Awning tilted over serving window
    add_local_box(
        -0.55, 2.13, 1.56, 3.16, 0.045, 0.98, mat_idx=5, rx=0.35,
        uv_mode="awning", uv_rect=(0.01, 0.02, 0.49, 0.48),
    )
    add_local_box(
        -0.55, 1.92, 2.00, 3.16, 0.14, 0.035, mat_idx=5,
        uv_mode="awning", uv_rect=(0.01, 0.01, 0.49, 0.11),
    )
    for ax in (-1.98, 0.88):
        add_local_box(ax, 1.78, 1.54, 0.045, 0.045, 0.92, mat_idx=2, rx=-0.38)

    # 7. Chrome Bumpers, Grille, Round Headlights, Taillights & Wing Mirrors
    add_local_box(3.13, 0.46, 0.0, 0.14, 0.15, 2.30, mat_idx=2)               # Front chrome bumper
    add_local_box(-3.13, 0.46, 0.0, 0.14, 0.15, 2.30, mat_idx=2)              # Rear chrome bumper
    for gz in (-0.56, 0.56):
        add_local_box(3.21, 0.49, gz, 0.08, 0.22, 0.07, mat_idx=2)            # Bumper overriders
    add_local_box(3.06, 0.86, 0.0, 0.06, 0.34, 1.02, mat_idx=2)               # Chrome grille rim
    add_local_box(3.08, 0.86, 0.0, 0.04, 0.24, 0.88, mat_idx=4)               # Recessed grille intake
    for hz in (-0.76, 0.76):
        add_local_cyl(3.05, 0.89, hz, 0.14, 0.08, 10, "X", mat_idx=2)         # Headlight chrome bezel
        add_local_cyl(3.08, 0.89, hz, 0.11, 0.05, 10, "X", mat_idx=6)         # Glowing lens
        add_local_box(3.06, 0.68, hz * 1.12, 0.05, 0.08, 0.14, mat_idx=8)     # Front turn marker
        add_local_box(-3.06, 0.84, hz * 1.12, 0.05, 0.18, 0.10, mat_idx=8)    # Rear taillight
    for mz in (-1.26, 1.26):
        add_local_box(2.44, 1.72, mz, 0.08, 0.18, 0.05, mat_idx=2)            # Wing mirror
        add_local_box(2.44, 1.66, mz * 0.94, 0.04, 0.04, 0.16, mat_idx=2)     # Mirror bracket

    # 8. Roof-Mounted Vintage Wooden Signboard ("PACIFICA TACOS" + wave & taco art)
    add_local_box(-0.55, 3.12, 0.05, 2.66, 0.60, 0.06, mat_idx=5, uv_mode="signboard", uv_rect=(0.015, 0.515, 0.985, 0.985))
    add_local_box(-1.91, 3.09, 0.05, 0.08, 0.68, 0.10, mat_idx=7)             # Left wooden post
    add_local_box(0.81, 3.09, 0.05, 0.08, 0.68, 0.10, mat_idx=7)              # Right wooden post
    add_local_box(-0.55, 3.44, 0.05, 2.84, 0.07, 0.11, mat_idx=7)             # Top wood header
    add_local_box(-0.55, 2.80, 0.05, 2.84, 0.07, 0.11, mat_idx=7)             # Bottom wood sill

    # 9. Small Sidewalk A-Frame Taco Menu Board on sand beside serving counter
    af_lx, af_lz = -2.65, 1.72
    af_wx = tx0 + af_lx * ca + af_lz * sa
    af_wz = tz0 - af_lx * sa + af_lz * ca
    af_y = float(evaluate_surface_height(af_wx, af_wz)) - 0.01
    m_aframe = Matrix.Translation((af_wx, -af_wz, af_y)) @ Matrix.Rotation(rot_z + 0.34, 4, "Z")
    for leg_x in (-0.31, 0.31):
        add_local_box(leg_x, 0.45, 0.11, 0.055, 0.92, 0.055, mat_idx=7, rx=-0.24, parent_mat=m_aframe)
        add_local_box(leg_x, 0.45, -0.11, 0.055, 0.92, 0.055, mat_idx=7, rx=0.24, parent_mat=m_aframe)
    add_local_box(
        0.0, 0.50, 0.12, 0.58, 0.66, 0.035, mat_idx=5, rx=-0.24,
        uv_mode="chalkboard", uv_rect=(0.515, 0.015, 0.985, 0.485), parent_mat=m_aframe,
    )
    add_local_box(
        0.0, 0.50, -0.12, 0.58, 0.66, 0.035, mat_idx=5, rx=0.24,
        uv_mode="chalkboard", uv_rect=(0.515, 0.015, 0.985, 0.485), parent_mat=m_aframe,
    )

    mesh = bpy.data.meshes.new("Pacifica_TacoTruck")
    obj = bpy.data.objects.new("Pacifica_TacoTruck", mesh)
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
    if max_slope > 1.45:
        raise RuntimeError(f"Playable slope exceeded ParkSurface safe gradient limit 1.45: {max_slope:.3f} ({max_deg:.1f} deg)")

    for px, pz, label in [
        (-18.0, -18.5, "AfterHoursSign_NW"),
        (-26.5, -18.0, "PayNSpray_NW"),
        (-24.0, -17.5, "Patrol_NW"),
        (15.5, -18.8, "PlayerSpawn"),
        (6.5, -18.2, "CoachKai"),
        (18.0, -61.8, "Sign3_NorthMiniRamp"),
    ]:
        py = float(evaluate_surface_height(px, pz))
        print(f"Flat Landmark Check {label} ({px}, {pz}): y = {py:.6f}m")
        if abs(py) > 1e-4:
            raise RuntimeError(f"Landmark {label} at ({px}, {pz}) is not flat y=0: {py:.6f}m")

    nw_mask = (xx >= -30.5) & (xx <= -17.0) & (zz >= -15.6) & (zz <= -5.5)
    nw_peak_idx = int(np.argmax(yy[nw_mask]))
    nw_xx, nw_zz, nw_yy = xx[nw_mask][nw_peak_idx], zz[nw_mask][nw_peak_idx], yy[nw_mask][nw_peak_idx]
    nw_max_grad = float(np.max(slope_mag[nw_mask]))
    print(f"NW Surf-Wave Crest: ({nw_xx:.2f}, {nw_yy:.3f}, {nw_zz:.2f}), NW max |grad| = {nw_max_grad:.3f} ({math.degrees(math.atan(nw_max_grad)):.1f} deg)")

    pt_mask = (xx >= -28.5) & (xx <= 28.5) & (zz >= -44.5) & (zz <= -23.5)
    pt_max_grad = float(np.max(slope_mag[pt_mask]))
    pt_y_min, pt_y_max = float(np.min(yy[pt_mask])), float(np.max(yy[pt_mask]))
    print(f"Pumptrack Zone: y in [{pt_y_min:.3f}, {pt_y_max:.3f}]m, max |grad| = {pt_max_grad:.3f} ({math.degrees(math.atan(pt_max_grad)):.1f} deg)")
    if pt_max_grad > 1.45:
        raise RuntimeError(f"Pumptrack slope exceeded 1.45 (55.4 deg): {pt_max_grad:.3f}")

    mr_mask = (xx >= -26.5) & (xx <= 26.5) & (zz >= -60.0) & (zz <= -49.0)
    mr_max_grad = float(np.max(slope_mag[mr_mask]))
    mr_y_min, mr_y_max = float(np.min(yy[mr_mask])), float(np.max(yy[mr_mask]))
    print(f"Long Mini-Ramp Zone: y in [{mr_y_min:.3f}, {mr_y_max:.3f}]m, max |grad| = {mr_max_grad:.3f} ({math.degrees(math.atan(mr_max_grad)):.1f} deg)")
    if mr_max_grad > 1.24:
        raise RuntimeError(f"Mini-Ramp slope exceeded 1.24 (51 deg): {mr_max_grad:.3f}")

    for tx, tz, lbl in [(23.5, -33.75, "Taco4_PumptrackBerm"), (0.0, -54.5, "Taco5_LongMiniRamp"), (0.0, -33.75, "TabletopHip")]:
        print(f"Expansion Feature {lbl} ({tx}, {tz}): y = {float(evaluate_surface_height(tx, tz)):.3f}m")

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

    total_tris = 0
    for m in gltf["meshes"]:
        m_tris = sum(gltf["accessors"][p["indices"]]["count"] // 3 for p in m["primitives"] if "indices" in p)
        m_verts = sum(gltf["accessors"][p["attributes"]["POSITION"]]["count"] for p in m["primitives"])
        total_tris += m_tris
        if "Palm" in m["name"] or "TacoTruck" in m["name"]:
            attrs = list(m["primitives"][0]["attributes"].keys())
            print(f"  {m['name']}: {m_verts} verts, {m_tris} tris, attrs={attrs}")
    print(f"Total GLB Triangles: {total_tris:,}")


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

    # Elevated NE diagonal camera framing the entire 5-pool Snake-Run, East Wave Bank,
    # Washingtonia palms, detailed lifeguard tower, boardwalk, wet shoreline, and Pacific sunset horizon
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 18.5
    cam_data.clip_end = 950.0
    cam_obj = bpy.data.objects.new("HeroCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    cam_pos = Vector((28.0, 36.8, 19.8))
    target_pos = Vector((-3.5, -5.0, -1.8))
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
    mr_tile_alb, mr_tile_norm, mr_tile_rough = generate_miniramp_tile_textures()
    coping_alb, coping_norm, coping_rough = generate_coping_textures()
    sand_alb, sand_norm, sand_rough_mac, sand_actual_lin = generate_sand_textures()
    ocean_alb, ocean_norm = generate_ocean_textures()
    bark_alb, bark_norm, bark_rough, thatch_rgba, thatch_norm, frond_rgba, frond_norm, frond_rough = generate_palm_textures()
    wood_alb, wood_norm, surfboards_alb = generate_prop_textures()
    taco_atlas = generate_taco_truck_atlas()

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
    mr_tile_mat = make_pbr_mat(
        "Pacifica_MiniRamp_Tiles_Mat",
        albedo_img=mr_tile_alb,
        normal_img=mr_tile_norm,
        normal_strength=1.15,
        rough_img=mr_tile_rough,
        tex_extend="REPEAT",
        specular_ior=0.58,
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
        normal_strength=1.25,
        rough_img=bark_rough,
        tex_extend="REPEAT",
    )
    thatch_mat = make_pbr_mat(
        "Palm_Thatch_Mat",
        roughness=0.92,
        albedo_img=thatch_rgba,
        normal_img=thatch_norm,
        normal_strength=1.15,
        tex_extend="REPEAT",
        alpha_cutoff=0.40,
        double_sided=True,
    )
    frond_mat = make_pbr_mat(
        "Pacifica_Palm_Fronds_Mat",
        roughness=0.46,
        albedo_img=frond_rgba,
        normal_img=frond_norm,
        normal_strength=1.25,
        rough_img=frond_rough,
        tex_extend="EXTEND",
        use_vertex_color=True,
        alpha_cutoff=0.42,
        double_sided=True,
        specular_ior=0.40,
        subsurface_weight=0.35,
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

    mint_lin = srgb_to_linear(np.array([0x72 / 255.0, 0xC7 / 255.0, 0xB8 / 255.0]))
    cream_lin = srgb_to_linear(np.array([0xF5 / 255.0, 0xEB / 255.0, 0xD8 / 255.0]))
    taco_mint_mat = make_pbr_mat(
        "TacoTruck_Mint_Mat",
        base_color=(float(mint_lin[0]), float(mint_lin[1]), float(mint_lin[2]), 1.0),
        roughness=0.28,
        metallic=0.05,
        specular_ior=0.60,
    )
    taco_cream_mat = make_pbr_mat(
        "TacoTruck_Cream_Mat",
        base_color=(float(cream_lin[0]), float(cream_lin[1]), float(cream_lin[2]), 1.0),
        roughness=0.30,
        metallic=0.0,
        specular_ior=0.55,
    )
    taco_chrome_mat = make_pbr_mat(
        "TacoTruck_Chrome_Mat",
        base_color=(0.82, 0.85, 0.87, 1.0),
        roughness=0.28,
        metallic=0.82,
        specular_ior=0.80,
    )
    taco_glass_mat = make_pbr_mat(
        "TacoTruck_Glass_Mat",
        base_color=(0.04, 0.09, 0.12, 1.0),
        roughness=0.07,
        metallic=0.10,
        specular_ior=0.85,
    )
    taco_tire_mat = make_pbr_mat(
        "TacoTruck_Tire_Mat",
        base_color=(0.03, 0.03, 0.035, 1.0),
        roughness=0.85,
        metallic=0.0,
    )
    taco_atlas_mat = make_pbr_mat(
        "TacoTruck_Atlas_Mat",
        roughness=0.55,
        albedo_img=taco_atlas,
        tex_extend="EXTEND",
    )
    taco_glow_mat = make_pbr_mat(
        "TacoTruck_Glow_Mat",
        base_color=(1.0, 0.86, 0.58, 1.0),
        roughness=0.40,
        emission_color=(1.0, 0.76, 0.36, 1.0),
        emission_strength=2.2,
    )
    taco_taillight_mat = make_pbr_mat(
        "TacoTruck_Taillight_Mat",
        base_color=(0.82, 0.10, 0.06, 1.0),
        roughness=0.18,
        emission_color=(0.85, 0.12, 0.05, 1.0),
        emission_strength=0.7,
    )

    print("2/5 Building 3D meshes (terrain, pool & mini-ramp tiles/coping, ocean, Washingtonia palms, lifeguard tower, boardwalk, taco truck)...")
    build_terrain_mesh(conc_mat, slab_mat, sand_mat, conc_actual_lin, sand_actual_lin)
    build_pool_tiles(tile_mat)
    build_pool_coping(coping_mat)
    build_miniramp_tiles_and_coping(mr_tile_mat, coping_mat)
    build_ocean_strip(ocean_mat)
    build_california_palms(bark_mat, thatch_mat, frond_mat)
    build_lifeguard_tower([white_wood, pastel_blue, dark_window, red_buoy, timber_mat])
    build_surfboard_rack_and_benches([timber_mat, bench_conc_mat, surfboards_mat])
    build_taco_truck([
        taco_mint_mat, taco_cream_mat, taco_chrome_mat, taco_glass_mat,
        taco_tire_mat, taco_atlas_mat, taco_glow_mat, timber_mat, taco_taillight_mat,
    ])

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

    if "--render-thumb" in sys.argv:
        print("5/5 Rendering Golden Hour 16:9 hero thumbnail...")
        render_hero_thumbnail()
    else:
        print("5/5 Preserving existing pacifica_bowl_thumb.png (pass --render-thumb to overwrite)...")
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
