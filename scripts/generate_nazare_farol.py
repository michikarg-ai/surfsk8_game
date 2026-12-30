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

Road coordinates: everything along the hill is still designed on a straight road (tz = metres along
the centreline, tx = metres sideways). warp_scene_to_world() bends the finished meshes into the
S-shaped road at the very end and the LiDAR grid is sampled through the inverse of the same mapping.
src/world/FarolRoad.ts is the TypeScript twin (check: node scripts/check_farol_road.mjs).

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
import subprocess
import time

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_GLB = os.path.join(ROOT_DIR, "public", "models", "nazare_farol_game.glb")
OUTPUT_LIDAR = os.path.join(ROOT_DIR, "public", "models", "nazare_farol_lidar.json")
POLYHAVEN_CACHE_DIR = "/tmp/nazare_pbr_cache"

# Real Nazaré reference photo & video keyframe paths for photo-extracted seamless PBR textures
# (Gracefully falls back to procedural generation if any source file is unavailable)
REF_FRAME_01 = "/Users/kargm/.gemini/antigravity/brain/b4de77f2-79ba-467a-b311-2346894a9f26/scratch/nazare_video_frames/frame_01.jpg"
REF_FRAME_05 = "/Users/kargm/.gemini/antigravity/brain/b4de77f2-79ba-467a-b311-2346894a9f26/scratch/nazare_video_frames/frame_05.jpg"
REF_PHOTO_FORT = "/Users/kargm/.gemini/antigravity/brain/b4de77f2-79ba-467a-b311-2346894a9f26/.user_uploaded/media_1797580752879_2fb98aff.jpg"
REF_PHOTO_CLIFF = "/Users/kargm/.gemini/antigravity/brain/b4de77f2-79ba-467a-b311-2346894a9f26/.user_uploaded/media_1797580783697_98fd1e97.jpg"
REF_PHOTO_SCRUB = "/Users/kargm/.gemini/antigravity/brain/b4de77f2-79ba-467a-b311-2346894a9f26/.user_uploaded/media_1797580726734_91197241.jpg"
CUSTOM_FORT_WALL = os.path.join(ROOT_DIR, "design", "farol_wall.jpeg")
CUSTOM_RED_IRON = os.path.join(ROOT_DIR, "design", "red_iron.jpeg")

# ---------------------------------------------------------------------------
# Park Dimensions & LiDAR Bounds (Three.js World Coordinates, meters)
# Extended 160m steeper Estrada do Farol downhill corridor (-114m .. +50m)
# ---------------------------------------------------------------------------
# (road coordinates; the exported world grid is WORLD_* below)
LIDAR_MIN_X = -18.0
LIDAR_MAX_X = 18.0
LIDAR_MIN_Z = -114.0
LIDAR_MAX_Z = 78.0
LIDAR_NX = 113  # ~0.321m X step
LIDAR_NZ = 545  # ~0.353m Z step
LIDAR_STEP_X = (LIDAR_MAX_X - LIDAR_MIN_X) / (LIDAR_NX - 1)
LIDAR_STEP_Z = (LIDAR_MAX_Z - LIDAR_MIN_Z) / (LIDAR_NZ - 1)

# World grid of nazare_farol_lidar.json: same cells as the road grid, extended so the bent road fits.
# Nodes coincide with the road grid for z >= 20, so plaza and fort heights are unchanged.
WORLD_PAD_WEST = 46   # cells
WORLD_PAD_EAST = 2
WORLD_MIN_X = LIDAR_MIN_X - WORLD_PAD_WEST * LIDAR_STEP_X
WORLD_MAX_X = LIDAR_MAX_X + WORLD_PAD_EAST * LIDAR_STEP_X
WORLD_NX = LIDAR_NX + WORLD_PAD_WEST + WORLD_PAD_EAST

PLAYABLE_MIN_Z = -112.0
PLAYABLE_MAX_Z = 75.5

# Player spawn at the high top of Estrada do Farol facing straight downhill (+Z) toward the Fort
PLAYER_SPAWN = (0.0, -106.0)

# Ocean water level deep below the Nazaré promontory cliffs
OCEAN_Y = -18.0

# Fortress Turnaround Plaza center & Inner Fort Courtyard Skate Pool center
PLAZA_CENTER_Z = 35.5
FORT_GATE_Z0 = 51.8
FORT_GATE_Z1 = 55.4
FORT_GATE_HALF_W = 2.40  # 4.8m wide open arched stone doorway!
FORT_POOL_CENTER_Z = 65.5
FORT_POOL_RX = 6.4
FORT_POOL_RZ = 5.4
FORT_POOL_DEPTH = 1.65

# 7 Crisp Alternating CONCAVE Roadside Quarterpipes along Estrada do Farol
# (side: +1 = East/Left downhill, -1 = West/Right downhill)
QUARTERPIPE_SPECS = [
    {"name": "QP_01_UpperEast",   "side":  1, "z_center": -91.0, "length": 8.2, "h": 1.68},
    {"name": "QP_02_UpperWest",   "side": -1, "z_center": -77.0, "length": 8.2, "h": 1.72},
    {"name": "QP_03_MidHighEast", "side":  1, "z_center": -65.0, "length": 8.2, "h": 1.76},
    {"name": "QP_04_MidWest",     "side": -1, "z_center": -36.0, "length": 8.4, "h": 1.76},
    {"name": "QP_05_MidLowEast",  "side":  1, "z_center": -18.0, "length": 8.4, "h": 1.80},
    {"name": "QP_06_LowerWest",   "side": -1, "z_center":   0.0, "length": 8.4, "h": 1.78},
    {"name": "QP_07_PlazaEast",   "side":  1, "z_center":  16.0, "length": 8.0, "h": 1.70},
]
QP_X_IN = 5.2    # flush & tangent with road asphalt edge
QP_X_LIP = 8.6   # top steel coping lip (3.4m wide STRICTLY CONCAVE u^2.2 transition, steepest right at lip!)
QP_X_BACK = 10.4 # flat horizontal top deck behind coping
QP_CONCAVE_EXP = 2.2  # h(u) = H * u^2.2 -> h'(0)=0, h''(u)>0 strictly concave, max slope ~1.16 at coping!

# Detailed Surf Pickup / Flatbed Truck parked RIGHT ON Estrada do Farol with continuous rideable
# wooden ramp planks running up the rear tailgate, across the flatbed, AND up over the Cab Roof (Führerhaus)!
ROAD_TRUCK_SPEC = {
    "x": 2.35,           # parked cleanly in one lane, leaving the opposite lane wide open to pass
    "z": -50.0,          # constant-grade mid slope between the two steep pitches
    "bed_h": 0.96,       # flatbed deck height above road asphalt
    "cab_h": 2.08,       # wooden launch deck right atop the cab roof (Führerhaus)!
    "half_w": 1.12,      # rideable ramp planks & flatbed half-width (2.24m wide!)
    "plank_z0": -57.35,  # uphill road entry of rear tailgate wooden planks (4.7m -> ~11.5° smooth incline)
    "plank_z1": -52.65,  # open rear tailgate lip meeting flatbed deck
    "cab_ramp_z0": -51.65, # start of 2nd plank ramp climbing from flatbed up onto the Führerhaus roof
    "cab_ramp_z1": -48.75, # top lip meeting cab roof deck (2.9m long -> ~21° smooth launch!)
    "cab_deck_z1": -47.65, # front launch edge of Führerhaus roof deck!
}

# Wave 2 (#139): Rescue Jet-Ski on 2-Wheel Galvanized Trailer + Wooden Gap Kicker & Landing ("RESCUE GAP!")
# Parked cleanly on the West/Right lane (x = -2.65, leaving East lane wide open!) with a 7.5m air gap!
JETSKI_GAP_SPEC = {
    "x": -2.65,
    "half_w": 1.15,
    "trailer_z": -12.0,
    "takeoff_z0": -19.5,
    "takeoff_z1": -15.5,
    "takeoff_h": 1.15,
    "landing_z0": -8.0,
    "landing_z1": -2.0,
    "landing_h": 0.95,
}

# Wave 2 (#139): Cliffside Sky-Deck High-Line ("SKYLINE TRANSFER!")
# Elevated weathered timber boardwalk on the open West cliffside between QP_02 (-67.9) and QP_04 (-40.2)!
SKYDECK_SPEC = {
    "x0": -9.6,
    "x1": -6.6,
    "entry_z0": -66.5,
    "deck_z0": -60.5,
    "deck_z1": -48.0,
    "exit_z1": -42.5,
    "h": 1.68,
}

# Wave 2 (#139): Roadside Speed-Trap Radar Gantry Post on the fastest steep downhill straightaway!
SPEED_TRAP_SPEC = {
    "x": 6.15,
    "z": 7.0,            # bottom of the second steep pitch: the fastest spot of the hill
    "screen_h_above_road": 2.55,
    "screen_z_face": 6.80,
}

# Wave 2 (#139): 3 Weathered Blue-and-White Portuguese Azulejo Tile Stone Markers beside Estrada do Farol
AZULEJO_MARKERS = [
    (-6.0, -102.5,  0.18),
    ( 6.3,  -83.0, -0.22),
    ( 6.4,   24.5, -0.25),
]

# 3 Surf Van Pullouts + Crisp Straight Planar Wooden Ramps tucked cleanly opposite the Quarterpipes
PULLOUT_SPECS = [
    # 1. Upper-West Pullout: Classic Ocean-Blue & Cream VW Surf Camper + Launch Kicker
    {
        "name": "UpperWest",
        "side": -1,
        "z_center": -86.0,
        "van_x": -11.0,
        "van_z": -86.0,
        "van_yaw": 0.08,
        "van_color": (0.14, 0.34, 0.52, 1.0),  # classic Atlantic ocean-blue lower body
        "van_upper": "cream",
        "ramp_x0": -8.2,
        "ramp_x1": -5.6,
        "ramp_z0": -90.0,
        "ramp_z1": -82.5,
        "ramp_h": 0.84,
        "ramp_dir": "downhill",
    },
    # 2. Mid-East Pullout: Warm Terracotta-Sand & Cream Surf Camper + Bank-to-Bank Kicker
    {
        "name": "MidEast",
        "side": 1,
        "z_center": -36.0,
        "van_x": 11.0,
        "van_z": -36.0,
        "van_yaw": -0.07,
        "van_color": (0.74, 0.52, 0.16, 1.0),  # faded coastal mustard-ochre lower body
        "van_upper": "cream",
        "ramp_x0": 5.6,
        "ramp_x1": 8.4,
        "ramp_z0": -40.5,
        "ramp_z1": -32.0,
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
        "van_color": (0.24, 0.46, 0.42, 1.0),  # vintage coastal seafoam-sage lower body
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
# The road: bends, grades, banking, rollers (mirrored in src/world/FarolRoad.ts)
# ---------------------------------------------------------------------------
ROAD_S_TOP = -114.0
ROAD_S_END = 20.0  # from here on road coordinates == world coordinates
# (s start, s end, change of direction in rad; + turns towards +X)
ROAD_BENDS = [(-101.0, -71.0, -0.42), (-70.5, -10.5, 0.84), (-10.5, 19.5, -0.42)]
ROAD_GRADE_TOP = 0.06
# (s start, s end, new grade)
ROAD_GRADES = [
    (-108.0, -94.0, 0.305),
    (-67.0, -58.0, 0.20),
    (-44.0, -37.0, 0.06),
    (-22.0, -14.0, 0.305),
    (6.0, 20.0, 0.0855274508),
]
ROAD_END_Y = 0.5053159884
FRENET_LIMIT = 20.0
BANK_GAIN = 2.9
BANK_HALF = 7.5

# Pump rollers on the breather: C2 bumps (1 - u^2)^3 across the asphalt
ROLLER_CENTERS = [-37.5, -31.0, -24.5]
ROLLER_HALF_LEN = 3.25
ROLLER_H = 0.42

# Level shoulder instead of rock wall at the top of the hill (side, centre s, half length).
# Hill side (+1): open soil that rises into a natural bank behind the skateable strip; seaward side: paved yard.
STREET_SPECS = [(1, -104.5, 8.0), (-1, -103.5, 7.0)]
HILL_BANK_D = 11.0  # the bank starts here, outside the skateable corridor

# The one whitewashed house at the top (road coordinates); the hill side is open headland.
# d_front = facade line; the house extends away from the road.
#   s, side, d_front, width along the road, depth, floors, trim colour, ridge along the road?
HOUSE_SPECS = [
    (-103.6, -1, 12.6, 6.4, 5.0, 1, "blue",   True),
]

# Natural rock arch over the breather, on the big left bend
ARCH_SPEC = {"s": -28.0, "half_span": 15.4, "rise": 11.6, "r_leg": 4.0, "r_top": 2.5, "clear_w": 11.5, "clear_h": 8.6}


def smooth3(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _smooth3_integral(t):
    c = np.clip(t, 0.0, 1.0)
    return c * c * c * (1.0 - 0.5 * c) + np.maximum(np.asarray(t, dtype=np.float64) - 1.0, 0.0)


def road_direction(s):
    s = np.asarray(s, dtype=np.float64)
    return sum(turn * smooth3((s - a) / (b - a)) for a, b, turn in ROAD_BENDS)


def road_curvature(s):
    s = np.asarray(s, dtype=np.float64)
    k = np.zeros_like(s)
    for a, b, turn in ROAD_BENDS:
        t = np.clip((s - a) / (b - a), 0.0, 1.0)
        k = k + turn * 6.0 * t * (1.0 - t) / (b - a)
    return k


_ROAD_STEP = 0.05
_road_n = int(round((ROAD_S_END - ROAD_S_TOP) / _ROAD_STEP))
_road_s = ROAD_S_END - np.arange(_road_n + 1) * _ROAD_STEP
_road_mid = road_direction(_road_s[:-1] - 0.5 * _ROAD_STEP)
_road_th = road_direction(_road_s)
_road_x = np.concatenate([[0.0], -np.cumsum((np.sin(_road_th[:-1]) + 4 * np.sin(_road_mid) + np.sin(_road_th[1:])) * _ROAD_STEP / 6)])
_road_z = ROAD_S_END + np.concatenate([[0.0], -np.cumsum((np.cos(_road_th[:-1]) + 4 * np.cos(_road_mid) + np.cos(_road_th[1:])) * _ROAD_STEP / 6)])


def _road_centre(s):
    """Centreline x, z, sin, cos for s <= ROAD_S_END (straight on above ROAD_S_TOP)."""
    sc = np.maximum(s, ROAD_S_TOP)
    i = np.clip(np.rint((ROAD_S_END - sc) / _ROAD_STEP).astype(np.int64), 0, _road_n)
    e = sc - _road_s[i]
    mid = road_direction(sc - 0.5 * e)
    th = road_direction(sc)
    over = np.minimum(s - ROAD_S_TOP, 0.0)
    return (
        _road_x[i] + e * np.sin(mid) + over * np.sin(th),
        _road_z[i] + e * np.cos(mid) + over * np.cos(th),
        np.sin(th),
        np.cos(th),
    )


def road_to_world(s, d):
    s, d = np.broadcast_arrays(np.asarray(s, dtype=np.float64), np.asarray(d, dtype=np.float64))
    cx, cz, sn, cs = _road_centre(np.minimum(s, ROAD_S_END))
    dn = np.clip(d, -FRENET_LIMIT, FRENET_LIMIT)
    bent = s < ROAD_S_END
    return np.where(bent, cx + dn * cs + (d - dn), d), np.where(bent, cz - dn * sn, s)


def world_to_road(x, z):
    x, z = np.broadcast_arrays(np.asarray(x, dtype=np.float64), np.asarray(z, dtype=np.float64))
    s = np.minimum(z.copy(), ROAD_S_END)
    d = np.zeros_like(s)
    for _ in range(14):
        cx, cz, sn, cs = _road_centre(s)
        along = (x - cx) * sn + (z - cz) * cs
        d = (x - cx) * cs - (z - cz) * sn
        s = s + along / np.maximum(0.35, 1.0 - road_curvature(s) * d)
    dn = np.clip(d, -FRENET_LIMIT, FRENET_LIMIT)
    far = np.abs(d) > FRENET_LIMIT
    s2 = s.copy()
    for _ in range(14):
        cx, cz, sn, cs = _road_centre(s2)
        s2 = s2 + (z - (cz - dn * sn)) / (cs * np.maximum(0.35, 1.0 - road_curvature(s2) * dn))
    cx, cz, sn, cs = _road_centre(s2)
    d2 = dn + (x - cx - dn * cs)
    straight = z >= ROAD_S_END
    return np.where(straight, z, np.where(far, s2, s)), np.where(straight, x, np.where(far, d2, d))


def road_bank_y(s, d):
    """Banking (outside of the bend higher), added to every finished vertex and to the heightfield."""
    s, d = np.broadcast_arrays(np.asarray(s, dtype=np.float64), np.asarray(d, dtype=np.float64))
    fade = 1.0 - smooth3((np.abs(d) - 20.0) / 25.0)
    return np.where(s < ROAD_S_END, -BANK_GAIN * road_curvature(s) * BANK_HALF * np.tanh(d / BANK_HALF) * fade, 0.0)


# ---------------------------------------------------------------------------
# C2 Smooth Analytical Math Primitives
# ---------------------------------------------------------------------------
def smoothstep5(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)


def evaluate_road_base_y(z):
    """
    Height of the road centreline (z = road coordinate s):
      flat start -> 17 deg pitch -> 11 deg mid slope -> 3 deg breather (rollers) -> 17 deg pitch -> run-out.
      z >= 20: the original plaza approach, unchanged (flat y = 0 from z = 26).
    """
    z = np.asarray(z, dtype=np.float64)
    t = np.clip((26.0 - z) / 140.0, 0.0, 1.0)
    plaza = 17.20 * (0.68 * t + 0.32 * smoothstep5(t))
    g0 = ROAD_GRADE_TOP
    drop = ROAD_GRADE_TOP * (ROAD_S_END - z)
    for a, b, g in ROAD_GRADES:
        ln = b - a
        drop = drop + (g - g0) * ln * (_smooth3_integral((ROAD_S_END - a) / ln) - _smooth3_integral((z - a) / ln))
        g0 = g
    return np.where(z >= ROAD_S_END, plaza, ROAD_END_Y + drop)


def evaluate_rollers(x, z):
    lat = 1.0 - smoothstep5((np.abs(x) - 3.5) / 1.7)  # flush again at the quarterpipe edge (5.2 m)
    h = np.zeros_like(z)
    for c in ROLLER_CENTERS:
        u = np.clip((z - c) / ROLLER_HALF_LEN, -1.0, 1.0)
        h = h + ROLLER_H * (1.0 - u * u) ** 3
    return h * lat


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
    crown = 0.04 * (1.0 - smoothstep5(np.abs(x) / 6.0)) * (1.0 - plaza_blend) + evaluate_rollers(x, z)

    pullout_west_cut = np.zeros_like(x, dtype=np.float64)
    pullout_east_cut = np.zeros_like(x, dtype=np.float64)
    for spec in PULLOUT_SPECS:
        zc = spec["z_center"]
        mz = 1.0 - smoothstep5((np.abs(z - zc) - 4.6) / 5.0)
        if spec["side"] < 0:
            pullout_west_cut = np.maximum(pullout_west_cut, mz)
        else:
            pullout_east_cut = np.maximum(pullout_east_cut, mz)
    # Also carve clean roadside pockets in the rock halfpipe walls for the 7 wooden CONCAVE Quarterpipes
    for qp in QUARTERPIPE_SPECS:
        zc = qp["z_center"]
        half_l = 0.5 * qp["length"]
        mz = 1.0 - smoothstep5((np.abs(z - zc) - (half_l + 1.2)) / np.where(z > 16.0, 4.2, 5.2))
        if qp["side"] < 0:
            pullout_west_cut = np.maximum(pullout_west_cut, mz)
        else:
            pullout_east_cut = np.maximum(pullout_east_cut, mz)

    for side, zc, half_l in STREET_SPECS:
        mz = 1.0 - smoothstep5((np.abs(z - zc) - half_l) / 5.0)
        if side < 0:
            pullout_west_cut = np.maximum(pullout_west_cut, mz)
        else:
            pullout_east_cut = np.maximum(pullout_east_cut, mz)

    # 1. Natural Coastal Limestone Rock Halfpipe Walls along Estrada do Farol (z in [-113.5..+26])
    road_corridor_mask = (1.0 - smoothstep5((z - 21.0) / 6.5)) * smoothstep5((z + 113.5) / 4.5)

    u_west = np.clip((-x - 6.0) / 4.6, 0.0, 1.0)
    west_h = 2.05 + 0.22 * np.sin(z * 0.14 + 0.6) + 0.10 * np.cos(z * 0.29)
    rock_west_y = west_h * smoothstep5(u_west) * road_corridor_mask * (1.0 - pullout_west_cut)

    u_east = np.clip((x - 6.0) / 4.6, 0.0, 1.0)
    east_h = 2.20 + 0.24 * np.sin(z * 0.12 - 0.9) + 0.12 * np.cos(z * 0.25 + 0.4)
    rock_east_y = east_h * smoothstep5(u_east) * road_corridor_mask * (1.0 - pullout_east_cut)

    # Natural bank closing the level shoulder at the top (outside the corridor)
    _, st_zc, st_hl = STREET_SPECS[0]
    st_m = 1.0 - smoothstep5((np.abs(z - st_zc) - st_hl) / 5.0)
    bank_h = 2.0 + 0.45 * np.sin(z * 0.31 + 0.4) + 0.25 * np.sin(z * 0.83 + x * 0.6)
    bank_y = bank_h * smoothstep5((x - HILL_BANK_D) / 6.0) * st_m * smoothstep5((z + 113.5) / 4.5)

    rock_y = np.maximum(np.maximum(rock_west_y, rock_east_y), bank_y)
    rock_mask = np.clip(rock_y / 0.12, 0.0, 1.0)

    # 2a. Crisp STRAIGHT PLANAR Wooden Funboxes at the 3 Surf Van Pullouts (LiDAR synced < 1mm to 3D carpentry!)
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

        # Full uniform height across the entire visual funbox width [x0, x1], smooth 0.90m LiDAR skirt outside
        in_z = (z >= z0) & (z <= z1)
        lat_l = np.clip((x - (x0 - 0.90)) / 0.90, 0.0, 1.0)
        lat_r = np.clip(((x1 + 0.90) - x) / 0.90, 0.0, 1.0)
        lat_w = np.minimum(lat_l, lat_r)

        this_ramp = np.where(in_z & (x >= x0 - 0.90) & (x <= x1 + 0.90), rh * prof_z * lat_w, 0.0)
        ramp_y = np.maximum(ramp_y, this_ramp)
        ramp_mask = np.maximum(ramp_mask, np.where(in_z & (x >= x0) & (x <= x1), 1.0, 0.0))

    # 2b. 7 Crisp Alternating TRUE CONCAVE Roadside Quarterpipes (h(u) = H * u^2.2, steepest at steel coping!)
    #     Inside |z - zc| <= half_l: 100% uniform concave profile (ZERO Z pillowing!).
    #     Outside the vertical wooden side walls (|z - zc| > half_l): smooth LiDAR skirt so max slope <= 1.42.
    qp_y = np.zeros_like(x, dtype=np.float64)
    qp_hole_mask = np.zeros_like(x, dtype=np.float64)
    for qp in QUARTERPIPE_SPECS:
        side = qp["side"]
        zc = qp["z_center"]
        half_l = 0.5 * qp["length"]
        qh = qp["h"]
        sx = x * side  # positive going outward from road center toward this QP
        # Strictly CONCAVE transition: u^2.2 from QP_X_IN (5.2m) -> QP_X_LIP (8.6m), flat deck -> QP_X_BACK (10.4m)
        u_up = np.clip((sx - QP_X_IN) / (QP_X_LIP - QP_X_IN), 0.0, 1.0)
        u_bk = np.clip((13.4 - sx) / (13.4 - QP_X_BACK), 0.0, 1.0)
        prof_x = np.power(u_up, QP_CONCAVE_EXP) * np.where(sx > QP_X_BACK, smoothstep5(u_bk), 1.0)
        dz_abs = np.abs(z - zc)
        # Uniform height across the entire visual quarterpipe span (<= half_l), smooth LiDAR skirt outside
        prof_z = np.where(dz_abs <= half_l, 1.0, 1.0 - smoothstep5((dz_abs - half_l) / np.where(z > 16.0, 2.75, 4.0)))  # z > 16: plaza side stays as it was
        this_qp = qh * prof_x * prof_z
        qp_y = np.maximum(qp_y, this_qp)
        # Mark terrain mesh cutout inside the exact visual 3D Quarterpipe footprint (so ZERO grey terrain pokes through!)
        qp_hole_mask = np.maximum(
            qp_hole_mask,
            np.where((dz_abs <= half_l - 0.05) & (sx >= QP_X_IN + 0.05) & (sx <= QP_X_BACK + 0.15), 1.0, 0.0),
        )

    # 2c. Continuous Rideable Wooden Ramp Planks: Road -> Tailgate -> Flatbed -> Cab Roof (Führerhaus) Launch!
    tx_c = ROAD_TRUCK_SPEC["x"]
    tb_h = ROAD_TRUCK_SPEC["bed_h"]
    tc_h = ROAD_TRUCK_SPEC["cab_h"]
    th_w = ROAD_TRUCK_SPEC["half_w"]
    pz0 = ROAD_TRUCK_SPEC["plank_z0"]
    pz1 = ROAD_TRUCK_SPEC["plank_z1"]
    cz0 = ROAD_TRUCK_SPEC["cab_ramp_z0"]
    cz1 = ROAD_TRUCK_SPEC["cab_ramp_z1"]
    cd1 = ROAD_TRUCK_SPEC["cab_deck_z1"]
    exit_z1 = cd1 + 2.45  # smooth 2.45m front launch drop-off over hood (slope ~0.85 <= 1.45, zero wall trap!)

    # Piecewise linear exact height along Z:
    #   [pz0..pz1]: 0 -> bed_h | [pz1..cz0]: bed_h | [cz0..cz1]: bed_h -> cab_h | [cz1..cd1]: cab_h | [cd1..exit_z1]: cab_h -> 0
    tr_h_z = np.zeros_like(z, dtype=np.float64)
    tr_h_z = np.where((z >= pz0) & (z < pz1), tb_h * ((z - pz0) / (pz1 - pz0)), tr_h_z)
    tr_h_z = np.where((z >= pz1) & (z < cz0), tb_h, tr_h_z)
    tr_h_z = np.where((z >= cz0) & (z < cz1), tb_h + (tc_h - tb_h) * ((z - cz0) / (cz1 - cz0)), tr_h_z)
    tr_h_z = np.where((z >= cz1) & (z <= cd1), tc_h, tr_h_z)
    tr_h_z = np.where((z > cd1) & (z <= exit_z1), tc_h * ((exit_z1 - z) / (exit_z1 - cd1)), tr_h_z)

    dx_tr = np.abs(x - tx_c)
    truck_lat = np.where(dx_tr <= th_w, 1.0, np.clip(1.0 - (dx_tr - th_w) / 1.75, 0.0, 1.0))
    truck_ramp_y = tr_h_z * truck_lat

    # 2d. Wave 2 (#139): Rescue Jet-Ski Gap Wooden Launch Kicker & Downhill Landing Ramp ("RESCUE GAP!")
    jx_c = JETSKI_GAP_SPEC["x"]
    jh_w = JETSKI_GAP_SPEC["half_w"]
    jt0, jt1, jth = JETSKI_GAP_SPEC["takeoff_z0"], JETSKI_GAP_SPEC["takeoff_z1"], JETSKI_GAP_SPEC["takeoff_h"]
    jl0, jl1, jlh = JETSKI_GAP_SPEC["landing_z0"], JETSKI_GAP_SPEC["landing_z1"], JETSKI_GAP_SPEC["landing_h"]
    # Takeoff kicker [jt0..jt1]: 0 -> jth, smooth 1.15m drop skirt after jt1 so max slope <= 1.0
    js_tk = np.where((z >= jt0) & (z <= jt1), jth * ((z - jt0) / (jt1 - jt0)), 0.0)
    js_tk = np.where((z > jt1) & (z <= jt1 + 1.15), jth * ((jt1 + 1.15 - z) / 1.15), js_tk)
    # Landing down-ramp [jl0..jl1]: jlh -> 0, smooth 1.05m rise skirt before jl0 so max slope <= 0.91
    js_ld = np.where((z >= jl0) & (z <= jl1), jlh * ((jl1 - z) / (jl1 - jl0)), 0.0)
    js_ld = np.where((z >= jl0 - 1.05) & (z < jl0), jlh * ((z - (jl0 - 1.05)) / 1.05), js_ld)
    dx_js = np.abs(x - jx_c)
    js_lat = np.where(dx_js <= jh_w, 1.0, np.clip(1.0 - (dx_js - jh_w) / 1.15, 0.0, 1.0))
    jetski_gap_y = np.maximum(js_tk, js_ld) * js_lat

    # 2e. Wave 2 (#139): Cliffside Sky-Deck High-Line ("SKYLINE TRANSFER!")
    #     Entry ramp [-66.5..-60.5] -> Elevated timber deck [-60.5..-48.0] (+1.68m) -> Drop-in exit [-48.0..-42.5]
    sx0, sx1 = SKYDECK_SPEC["x0"], SKYDECK_SPEC["x1"]
    se0, sd0, sd1, se1 = SKYDECK_SPEC["entry_z0"], SKYDECK_SPEC["deck_z0"], SKYDECK_SPEC["deck_z1"], SKYDECK_SPEC["exit_z1"]
    sh = SKYDECK_SPEC["h"]
    sd_z = np.zeros_like(z, dtype=np.float64)
    sd_z = np.where((z >= se0) & (z < sd0), sh * ((z - se0) / (sd0 - se0)), sd_z)
    sd_z = np.where((z >= sd0) & (z <= sd1), sh, sd_z)
    sd_z = np.where((z > sd1) & (z <= se1), sh * ((se1 - z) / (se1 - sd1)), sd_z)
    sd_lat_l = np.clip((x - (sx0 - 1.65)) / 1.65, 0.0, 1.0)
    sd_lat_r = np.clip(((sx1 + 1.55) - x) / 1.55, 0.0, 1.0)
    sd_lat = np.where((x >= sx0) & (x <= sx1), 1.0, np.minimum(sd_lat_l, sd_lat_r))
    skydeck_y = sd_z * sd_lat

    # 3. Fortress Turnaround Plaza & 180° Cliffside Banked Bowl (centered at (0, 35.5))
    #    With a clean straight flat gateway cutout on the South (+Z) side leading straight into the open Fort Archway!
    dx_p = x
    dz_p = z - PLAZA_CENTER_Z
    r_plaza = np.hypot(dx_p / 1.15, dz_p)
    bowl_z_mask = smoothstep5((z - 24.5) / 4.5) * (1.0 - smoothstep5((z - 47.5) / 4.0))
    # Gateway corridor cut: flat y=0.0 for |x| <= 2.7m when z > 40.0 so riders roll straight into the Fort!
    gate_cut = smoothstep5((z - 39.0) / 3.8) * (1.0 - smoothstep5((np.abs(x) - 2.7) / 3.2))
    u_bowl = np.clip((r_plaza - 8.4) / 3.8, 0.0, 1.0)
    bowl_y = 2.05 * smoothstep5(u_bowl) * bowl_z_mask * (1.0 - gate_cut)
    bowl_mask = smoothstep5((r_plaza - 8.2) / 0.8) * bowl_z_mask * (1.0 - gate_cut)

    r_island = np.hypot(dx_p, dz_p)
    island_y = 0.44 * (1.0 - smoothstep5(r_island / 3.4)) * bowl_z_mask

    # 4. Inner Fort Courtyard Sunken Concrete Skate Pool / Bowl (centered at (0.0, 65.5), 12.8m x 10.8m, 1.65m deep!)
    #    Smooth concave transition walls (max slope ~1.13 <= 1.42) + clean C2 North roll-in ramp facing the open Fort gate!
    dz_pool = z - FORT_POOL_CENTER_Z
    r_pool = np.hypot(x / FORT_POOL_RX, dz_pool / FORT_POOL_RZ)
    u_pool = np.clip((r_pool - 0.54) / 0.46, 0.0, 1.0)
    # Strictly concave pool wall: flat bottom (-1.65m) -> smooth concave climb to courtyard deck (0.0m)
    pool_base_y = -FORT_POOL_DEPTH * (1.0 - np.power(u_pool, 1.60))
    # Smooth, symmetrical, C2-continuous North roll-in ramp facing the open Fort archway!
    # Razor-straight horizontal entry at z = 58.8m (y = 0.00m, ZERO hard boolean cutoff / ZERO V-notch!),
    # smoothly rolling down into the flat pool bottom (-1.65m) by z = 62.6m, with clean side cheeks (|x| in [1.55..2.50]).
    rollin_x = 1.0 - smoothstep5((np.abs(x) - 1.55) / 0.95)
    rollin_t = np.clip((z - 58.8) / 3.8, 0.0, 1.0)
    rollin_y = -FORT_POOL_DEPTH * smoothstep5(rollin_t)
    rollin_z_env = 1.0 - smoothstep5((z - 62.6) / 0.8)
    rollin_w = rollin_x * rollin_z_env
    pool_y = pool_base_y * (1.0 - rollin_w) + np.minimum(pool_base_y, rollin_y) * rollin_w
    # Only active inside Fort courtyard (z > 55.5)
    courtyard_mask = smoothstep5((z - 55.2) / 1.5)
    pool_y = pool_y * courtyard_mask
    pool_mask = np.where(((r_pool < 1.02) | ((rollin_w > 0.05) & (z >= 58.8) & (z <= 63.0))) & (z > 55.5), 1.0, 0.0)
    pool_tile_mask = np.where((r_pool >= 0.87) & (r_pool <= 1.01) & (z > 55.5) & (~((np.abs(x) < 2.55) & (z < 62.0))), 1.0, 0.0)

    # Top-of-hill backstop berm (z < -111.0)
    top_berm_y = 1.65 * smoothstep5((-110.8 - z) / 2.8)

    y_base_terrain = (
        road_y
        + crown
        + np.maximum(
            np.maximum(rock_y, bowl_y),
            top_berm_y,
        )
        + island_y
        + pool_y
    )
    y = (
        road_y
        + crown
        + np.maximum(
            np.maximum(rock_y, bowl_y),
            np.maximum(
                np.maximum(ramp_y, qp_y),
                np.maximum(np.maximum(truck_ramp_y, top_berm_y), np.maximum(jetski_gap_y, skydeck_y)),
            ),
        )
        + island_y
        + pool_y
    )
    plaza_floor_mask = smoothstep5((z - 24.0) / 3.0)

    return y, {
        "rock": rock_mask,
        "ramp": ramp_mask,
        "qp_hole": qp_hole_mask,
        "truck_ramp": np.where((z >= pz0) & (z <= exit_z1) & (dx_tr <= th_w + 1.75), 1.0, 0.0),
        "y_base_terrain": y_base_terrain,
        "bowl": bowl_mask,
        "plaza": plaza_floor_mask,
        "pool": pool_mask,
        "pool_tile": pool_tile_mask,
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


def _ridged_fbm_2d(u, v, octaves=4, seed=0):
    """Sharp ridged multifractal noise (craggy rock crests & fractured crevices, not smooth bumps)."""
    val = np.zeros_like(u, dtype=np.float64)
    amp = 0.55
    freq = 1.0
    weight = np.ones_like(u, dtype=np.float64)
    norm = 0.0
    for i in range(octaves):
        n = _value_noise_2d(u * freq, v * freq, seed + i * 43)
        r = 1.0 - np.abs(2.0 * n - 1.0)
        r = r * r * weight
        weight = np.clip(r * 1.85, 0.25, 1.0)
        val += amp * r
        norm += amp
        freq *= 2.12
        amp *= 0.52
    return val / max(norm, 1e-8)


def _voronoi_fracture_2d(u, v, seed=0):
    """Vectorized 2D Voronoi cellular distance (F2 - F1) for crisp angular rock strata & fractures."""
    iu = np.floor(u).astype(np.int64)
    iv = np.floor(v).astype(np.int64)
    fu = u - iu
    fv = v - iv

    d1 = np.full_like(u, 1e9, dtype=np.float64)
    d2 = np.full_like(u, 1e9, dtype=np.float64)

    for du in (-1, 0, 1):
        for dv in (-1, 0, 1):
            cu = iu + du
            cv = iv + dv
            h1 = ((cu * 374761393 + cv * 668265263 + seed * 1442695041) & 0xFFFFFFFF)
            h1 = (((h1 ^ (h1 >> 13)) * 1274126177) & 0xFFFFFFFF)
            ox = ((h1 ^ (h1 >> 16)) & 0xFFFF) / 65535.0
            h2 = ((cu * 668265263 + cv * 2246822519 + (seed + 97) * 3266489917) & 0xFFFFFFFF)
            h2 = (((h2 ^ (h2 >> 13)) * 1274126177) & 0xFFFFFFFF)
            oy = ((h2 ^ (h2 >> 16)) & 0xFFFF) / 65535.0

            dx = du + ox - fu
            dy = dv + oy - fv
            dist = np.sqrt(dx * dx + dy * dy)
            closer = dist < d1
            d2 = np.where(closer, d1, np.minimum(d2, dist))
            d1 = np.where(closer, dist, d1)

    return np.clip(d2 - d1, 0.0, 1.0), np.clip(d1, 0.0, 1.0)


def _fetch_polyhaven_pbr(asset_id, target_size=1024, resolution="2k"):
    """
    Download & cache CC0 PBR maps (Diffuse, nor_gl, Rough) from the free Poly Haven API
    into /tmp/nazare_pbr_cache/<asset_id>/ and return resized (albedo_rgb, normal_rgb, rough_gray).
    """
    adir = os.path.join(POLYHAVEN_CACHE_DIR, asset_id)
    os.makedirs(adir, exist_ok=True)
    paths = {
        "Diffuse": os.path.join(adir, "diff.jpg"),
        "nor_gl": os.path.join(adir, "nor_gl.jpg"),
        "Rough": os.path.join(adir, "rough.jpg"),
    }

    missing = [k for k, p in paths.items() if not os.path.exists(p) or os.path.getsize(p) < 4096]
    if missing:
        try:
            meta_raw = subprocess.check_output(
                ["curl", "-sL", "--max-time", "20", "-A", "SRFSK8-Nazare-Generator/1.0", f"https://api.polyhaven.com/files/{asset_id}"],
                stderr=subprocess.DEVNULL,
            )
            meta = json.loads(meta_raw.decode("utf-8"))
            for key in missing:
                if key in meta and resolution in meta[key]:
                    fmt = "jpg" if "jpg" in meta[key][resolution] else "png"
                    url = meta[key][resolution][fmt]["url"]
                    subprocess.check_call(
                        ["curl", "-sL", "--max-time", "30", "-A", "SRFSK8-Nazare-Generator/1.0", "-o", paths[key], url],
                        stderr=subprocess.DEVNULL,
                    )
        except Exception as exc:
            print(f"  [WARN] Poly Haven fetch failed for '{asset_id}': {exc}")
            return None

    diff = _load_photo_np(paths["Diffuse"])
    nrm = _load_photo_np(paths["nor_gl"])
    rgh = _load_photo_np(paths["Rough"])
    if diff is None or nrm is None or rgh is None:
        return None

    diff_r = _resize_bilinear_np(diff, target_size, target_size)
    nrm_r = _resize_bilinear_np(nrm, target_size, target_size)
    rgh_r = _resize_bilinear_np(rgh, target_size, target_size)
    rgh_gray = _rgb_luma(rgh_r)
    print(f"  Poly Haven CC0 PBR loaded: '{asset_id}' ({resolution} -> {target_size}x{target_size})")
    return diff_r, nrm_r, rgh_gray


def _height_to_normal_rgba(height_map, strength=2.4):
    # Periodic 3x3 Sobel gradients for crisp seamless normal maps
    hm = height_map.astype(np.float64)
    gx = (
        np.roll(np.roll(hm, -1, axis=1), -1, axis=0)
        + 2.0 * np.roll(hm, -1, axis=1)
        + np.roll(np.roll(hm, -1, axis=1), 1, axis=0)
        - np.roll(np.roll(hm, 1, axis=1), -1, axis=0)
        - 2.0 * np.roll(hm, 1, axis=1)
        - np.roll(np.roll(hm, 1, axis=1), 1, axis=0)
    ) * 0.125
    gy = (
        np.roll(np.roll(hm, -1, axis=0), -1, axis=1)
        + 2.0 * np.roll(hm, -1, axis=0)
        + np.roll(np.roll(hm, -1, axis=0), 1, axis=1)
        - np.roll(np.roll(hm, 1, axis=0), -1, axis=1)
        - 2.0 * np.roll(hm, 1, axis=0)
        - np.roll(np.roll(hm, 1, axis=0), 1, axis=1)
    ) * 0.125
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(hm)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    r = np.clip(nx * inv * 0.5 + 0.5, 0.0, 1.0)
    g = np.clip(ny * inv * 0.5 + 0.5, 0.0, 1.0)
    b = np.clip(nz * inv * 0.5 + 0.5, 0.0, 1.0)
    a = np.ones_like(r)
    return np.stack([r, g, b, a], axis=-1)


def _load_photo_np(filepath):
    """Load an image via Blender's native decoder into a top-down float32 RGB array [0..1]."""
    if not filepath or not os.path.exists(filepath):
        return None
    img = bpy.data.images.load(filepath, check_existing=False)
    try:
        w, h = img.size
        buf = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        arr = buf.reshape((h, w, 4))[:, :, :3]
        # Flip vertically so row 0 is top of image (standard image coordinates)
        return np.flipud(arr).copy()
    finally:
        bpy.data.images.remove(img)


def _resize_bilinear_np(arr, out_h, out_w):
    """Vectorized numpy bilinear resize for (H, W, C) float32 arrays."""
    h, w = arr.shape[:2]
    ys = np.linspace(0.0, h - 1.0001, out_h, dtype=np.float32)
    xs = np.linspace(0.0, w - 1.0001, out_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, h - 1)
    x1 = np.minimum(x0 + 1, w - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = arr[y0[:, None], x0[None, :]] * (1.0 - wx) + arr[y0[:, None], x1[None, :]] * wx
    bot = arr[y1[:, None], x0[None, :]] * (1.0 - wx) + arr[y1[:, None], x1[None, :]] * wx
    return top * (1.0 - wy) + bot * wy


def _make_seamless_photo_tile(patch_rgb, out_size, blend_frac=0.22, detrend=0.60, sharpen=0.25):
    """
    Convert a real photo crop into a seamlessly tileable (out_size x out_size) RGB texture:
      1. Optional linear illumination detrending so tiling has zero brightness bands.
      2. Resize with overlap margin & C2 quintic smoothstep crossfade across X and Y seams.
      3. Subtle unsharp mask for crisp photographic micro-contrast.
    """
    bw = max(16, int(round(out_size * blend_frac)))
    arr = _resize_bilinear_np(patch_rgb.astype(np.float32), out_size + bw, out_size + bw)

    if detrend > 0.0:
        mean_col = arr.mean(axis=(0, 1), keepdims=True)
        row_mean = arr.mean(axis=1, keepdims=True)
        col_mean = arr.mean(axis=0, keepdims=True)
        arr = arr - (row_mean - mean_col) * detrend - (col_mean - mean_col) * detrend
        arr = np.clip(arr, 0.0, 1.0)

    t = np.linspace(0.0, 1.0, bw, dtype=np.float32)
    s = t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)

    tile_x = arr[:, bw:, :].copy()
    tile_x[:, -bw:, :] = tile_x[:, -bw:, :] * (1.0 - s[None, :, None]) + arr[:, :bw, :] * s[None, :, None]

    tile_xy = tile_x[bw:, :, :].copy()
    tile_xy[-bw:, :, :] = tile_xy[-bw:, :, :] * (1.0 - s[:, None, None]) + tile_x[:bw, :, :] * s[:, None, None]

    if sharpen > 0.0:
        blur = (
            tile_xy
            + np.roll(tile_xy, 1, axis=0)
            + np.roll(tile_xy, -1, axis=0)
            + np.roll(tile_xy, 1, axis=1)
            + np.roll(tile_xy, -1, axis=1)
        ) * 0.2
        tile_xy = tile_xy + (tile_xy - blur) * sharpen

    return np.clip(tile_xy, 0.0, 1.0)


def _normalise_detail(rgb):
    """sRGB detail texture with a neutral linear mean of 0.22 (HEADLAND_TEX_GAIN in ImGefildeScene.ts undoes it)."""
    lin = np.clip(rgb, 0.0, 1.0) ** 2.2
    lin = lin * (0.22 / np.maximum(lin.mean(axis=(0, 1), keepdims=True), 1e-4))
    return np.clip(lin, 0.0, 1.0) ** (1.0 / 2.2)


def _gray_to_rgba(gray):
    g = np.clip(gray, 0.0, 1.0)
    return np.stack([g, g, g, np.ones_like(g)], axis=-1)


def _rgb_to_rgba(rgb):
    return np.concatenate([np.clip(rgb, 0.0, 1.0), np.ones((rgb.shape[0], rgb.shape[1], 1), dtype=rgb.dtype)], axis=-1)


def _rgb_luma(rgb):
    return 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]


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


def _paint_sticker(alb, rgh, cx, cy, rx, ry, angle_deg, kind="wave", seed=0):
    """
    Paint a crisp, anti-aliased retro surf/skate/travel vinyl sticker with a clean white die-cut border
    directly into the (H, W, 3) albedo & (H, W) roughness arrays.
    cx, cy, rx, ry are in normalized [0..1] UV coordinates.
    """
    h, w, _ = alb.shape
    pad = int(max(rx, ry) * max(h, w) * 1.65) + 4
    ix0 = max(0, int(cx * w) - pad)
    ix1 = min(w, int(cx * w) + pad)
    iy0 = max(0, int(cy * h) - pad)
    iy1 = min(h, int(cy * h) + pad)
    if ix1 <= ix0 or iy1 <= iy0:
        return

    yy, xx = np.mgrid[iy0:iy1, ix0:ix1]
    dx = (xx / float(w) - cx)
    dy = (yy / float(h) - cy)
    ca = math.cos(math.radians(angle_deg))
    sa = math.sin(math.radians(angle_deg))
    # Local sticker coords in [-1..1]
    u = (dx * ca + dy * sa) / max(rx, 1e-4)
    v = (-dx * sa + dy * ca) / max(ry, 1e-4)

    sub_alb = alb[iy0:iy1, ix0:ix1]
    sub_rgh = rgh[iy0:iy1, ix0:ix1]

    if kind in ("wave", "sun", "oval_fg", "shaka_badge", "yin_yang"):
        dist = np.hypot(u, v)
        outer = dist <= 1.0
        inner = dist <= 0.86
    elif kind == "diamond":
        dist = np.abs(u) + np.abs(v)
        outer = dist <= 1.0
        inner = dist <= 0.84
    else:
        # Rounded rectangle / strip sticker (checker, portugal, stripe, lightning)
        outer = (np.abs(u) <= 1.0) & (np.abs(v) <= 1.0)
        inner = (np.abs(u) <= 0.88) & (np.abs(v) <= 0.82)

    # White vinyl die-cut border
    border_col = np.array([0.93, 0.91, 0.86], dtype=np.float32)
    sub_alb[outer] = border_col
    sub_rgh[outer] = 0.28  # vinyl sticker sheen!

    if kind == "wave":
        # Retro sunset & teal Atlantic wave crest round badge
        col = np.zeros((iy1 - iy0, ix1 - ix0, 3), dtype=np.float32)
        col[:, :] = np.array([0.95, 0.56, 0.16], dtype=np.float32)  # warm sunset orange top
        sun_m = np.hypot(u - 0.18, v + 0.25) < 0.32
        col[sun_m] = np.array([0.98, 0.86, 0.28], dtype=np.float32)
        wave_y = 0.08 + 0.24 * np.sin(u * 3.8 + 0.6)
        sea_m = v > wave_y
        col[sea_m] = np.array([0.07, 0.44, 0.54], dtype=np.float32)
        foam_m = (v > wave_y - 0.09) & (v <= wave_y + 0.06)
        col[foam_m] = np.array([0.94, 0.96, 0.97], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "checker":
        # Classic black & white skate checkerboard strip
        chk = (((np.floor((u + 1.0) * 4.0).astype(np.int32) + np.floor((v + 1.0) * 2.0).astype(np.int32)) & 1) == 0)
        col = np.where(chk[:, :, None], np.array([0.08, 0.08, 0.09], dtype=np.float32), np.array([0.94, 0.93, 0.90], dtype=np.float32))
        sub_alb[inner] = col[inner]

    elif kind == "portugal":
        # Portuguese coastal flag strip (deep green left 40%, crimson red right 60%, gold emblem)
        col = np.where((u < -0.18)[:, :, None], np.array([0.06, 0.42, 0.18], dtype=np.float32), np.array([0.78, 0.12, 0.12], dtype=np.float32))
        emblem = np.hypot(u + 0.18, v) < 0.34
        col[emblem] = np.array([0.94, 0.78, 0.16], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "lightning":
        # Bold retro yellow lightning bolt on dark navy/black rectangle
        col = np.full((iy1 - iy0, ix1 - ix0, 3), np.array([0.10, 0.13, 0.20], dtype=np.float32))
        bolt = ((v < 0.05) & (np.abs(u - (-0.15 - v * 0.45)) < 0.22)) | ((v >= -0.05) & (np.abs(u - (0.12 - v * 0.45)) < 0.22))
        col[bolt] = np.array([0.98, 0.80, 0.10], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "stripe":
        # Retro 70s surf horizontal tricolor stripes (coral-red, golden-yellow, turquoise)
        col = np.full((iy1 - iy0, ix1 - ix0, 3), np.array([0.86, 0.24, 0.16], dtype=np.float32))
        col[v > -0.26] = np.array([0.95, 0.70, 0.14], dtype=np.float32)
        col[v > 0.26] = np.array([0.10, 0.58, 0.62], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "oval_fg":
        # Classic Euro oval coastal surf spot sticker (bold dark ring + turquoise/coral center bar)
        col = np.full((iy1 - iy0, ix1 - ix0, 3), np.array([0.95, 0.94, 0.90], dtype=np.float32))
        ring = (np.hypot(u, v) > 0.70) & (np.hypot(u, v) <= 0.84)
        col[ring] = np.array([0.12, 0.14, 0.18], dtype=np.float32)
        bar = (np.abs(v) < 0.22) & (np.abs(u) < 0.64)
        col[bar] = np.array([0.09, 0.48, 0.58], dtype=np.float32)
        dot = (np.abs(v) < 0.10) & (np.abs(u) < 0.46)
        col[dot] = np.array([0.95, 0.45, 0.14], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "diamond":
        # Retro coral/teal surf fin diamond badge
        col = np.full((iy1 - iy0, ix1 - ix0, 3), np.array([0.12, 0.54, 0.56], dtype=np.float32))
        fin = (u > -0.25) & (u < 0.35) & (v > -0.45) & (v < 0.45) & ((u + v * 0.5) > -0.15)
        col[fin] = np.array([0.96, 0.86, 0.24], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "sun":
        # Retro crimson/gold sunburst round sticker
        ang = np.arctan2(v, u)
        rays = (np.sin(ang * 10.0) > 0.0)
        col = np.where(rays[:, :, None], np.array([0.88, 0.22, 0.14], dtype=np.float32), np.array([0.96, 0.80, 0.22], dtype=np.float32))
        core = np.hypot(u, v) < 0.35
        col[core] = np.array([0.96, 0.94, 0.88], dtype=np.float32)
        sub_alb[inner] = col[inner]

    elif kind == "yin_yang":
        # Classic surf-skate yin-yang circle
        ang_m = u < 0.0
        col = np.where(ang_m[:, :, None], np.array([0.09, 0.10, 0.12], dtype=np.float32), np.array([0.94, 0.93, 0.90], dtype=np.float32))
        top_c = np.hypot(u, v + 0.42) < 0.42
        bot_c = np.hypot(u, v - 0.42) < 0.42
        col[top_c] = np.array([0.09, 0.10, 0.12], dtype=np.float32)
        col[bot_c] = np.array([0.94, 0.93, 0.90], dtype=np.float32)
        dot_t = np.hypot(u, v + 0.42) < 0.14
        dot_b = np.hypot(u, v - 0.42) < 0.14
        col[dot_t] = np.array([0.94, 0.93, 0.90], dtype=np.float32)
        col[dot_b] = np.array([0.09, 0.10, 0.12], dtype=np.float32)
        sub_alb[inner] = col[inner]

    else:
        # Shaka / retro coral-teal surf badge
        col = np.full((iy1 - iy0, ix1 - ix0, 3), np.array([0.88, 0.32, 0.18], dtype=np.float32))
        stripe_m = np.abs(v) < 0.24
        col[stripe_m] = np.array([0.96, 0.86, 0.32], dtype=np.float32)
        sub_alb[inner] = col[inner]


def _generate_van_livery_pbr(name_prefix, base_rgb, size=768, rust_amount=0.85, sticker_bomb=True, seed=700):
    """
    Generate a rich weathered coastal automotive PBR livery (Albedo, Normal, Roughness):
      - Sun-faded oxidized two-tone paint + subtle salt-spray grime & door/panel seam lines
      - Multi-octave coastal rust streaks & flaking oxide corrosion patches (with rough matte finish!)
      - Crisp colorful retro surf/skate/travel vinyl stickers with white die-cut borders!
    UV mapping convention on van body:
      u in [0..1] along vehicle length/width, v in [0..1] from rocker bottom (0.0) to roof (1.0).
    """
    yy, xx = np.mgrid[0:size, 0:size] / float(size)
    # Flip yy so row 0 = bottom (v=0) and row size-1 = top (v=1) for intuitive painting
    v = 1.0 - yy

    # 1. Sun-faded oxidized coastal paint base + subtle salt grime
    fade_n = _tileable_fbm_2d(xx, yy, 6, 6, octaves=4, seed=seed + 1)
    fine_n = _tileable_fbm_2d(xx, yy, 24, 24, octaves=3, seed=seed + 7)
    base = np.array(base_rgb, dtype=np.float32)[None, None, :]
    chalk = np.array([0.84, 0.82, 0.77], dtype=np.float32)[None, None, :]
    # Subtle sun-oxidation toward chalky faded tone near upper shoulders
    ox_mask = np.clip((fade_n - 0.35) * 0.45 * (0.4 + 0.6 * v), 0.0, 0.28)
    alb = base * (1.0 - ox_mask[:, :, None]) + chalk * ox_mask[:, :, None]
    alb = np.clip(alb * (0.94 + 0.10 * (fine_n[:, :, None] - 0.5)), 0.0, 1.0).astype(np.float32)
    rgh = np.clip(0.32 + 0.16 * ox_mask + 0.06 * fine_n, 0.24, 0.58).astype(np.float32)
    hgt = (0.50 + 0.06 * fine_n).astype(np.float32)

    # Crisp dark automotive panel seam lines (door gaps & horizontal beltline groove)
    seam_v = (np.abs(v - 0.52) < 0.005) | (np.abs(v - 0.06) < 0.004)
    seam_u = (np.abs((xx * 3.0) % 1.0 - 0.5) < 0.004) & (v < 0.88)
    seam_m = seam_v | seam_u
    alb[seam_m] *= 0.42
    rgh[seam_m] = 0.82
    hgt[seam_m] -= 0.28

    # 2. Realistic Coastal Salt-Rust Streaks & Flaking Oxide Corrosion Patches!
    if rust_amount > 0.05:
        rust_macro = _tileable_fbm_2d(xx, yy, 5, 5, octaves=4, seed=seed + 19)
        rust_detail = _tileable_fbm_2d(xx, yy, 20, 20, octaves=4, seed=seed + 31)
        # Vertical drip streaks running downward from window corners & beltline seams!
        drip_n = _tileable_fbm_2d(xx, yy * 0.22, 18, 3, octaves=3, seed=seed + 43)

        # Concentrate rust along lower rocker panels (v < 0.22), beltline seam (v ~ 0.52), and random body spots
        rocker_zone = np.clip((0.26 - v) / 0.24, 0.0, 1.0)
        belt_zone = np.exp(-((v - 0.50) ** 2) / 0.0065) * 0.72
        wheel_zone = (np.exp(-((xx - 0.22) ** 2) / 0.008) + np.exp(-((xx - 0.78) ** 2) / 0.008)) * np.clip((0.42 - v) / 0.35, 0.0, 1.0)
        drip_zone = np.clip((drip_n - 0.52) * 2.2, 0.0, 1.0) * np.clip((0.62 - v) / 0.40, 0.0, 1.0) * 0.65
        spot_zone = np.clip((rust_macro - 0.56) * 2.8, 0.0, 1.0) * 0.75

        rust_field = np.maximum.reduce([rocker_zone * 0.95, belt_zone, wheel_zone * 0.92, drip_zone, spot_zone])
        rust_mask = np.clip((rust_field * (0.55 + 0.75 * rust_detail) - (0.42 - 0.16 * rust_amount)) * 3.8, 0.0, 1.0)

        # Two-tone rust oxide: bright flaky rust-orange core + dark burnt-sienna/brown corrosion edges
        rust_orange = np.array([0.52, 0.21, 0.07], dtype=np.float32)[None, None, :]
        rust_dark = np.array([0.22, 0.10, 0.05], dtype=np.float32)[None, None, :]
        rust_col = rust_dark * (1.0 - rust_detail[:, :, None]) + rust_orange * rust_detail[:, :, None]

        alb = alb * (1.0 - rust_mask[:, :, None]) + rust_col * rust_mask[:, :, None]
        rgh = rgh * (1.0 - rust_mask) + (0.88 + 0.08 * rust_detail) * rust_mask
        hgt = hgt + (0.14 * rust_detail - 0.06) * rust_mask

    # 3. Retro Surf / Skate / Travel Vinyl Stickers!
    if sticker_bomb:
        stickers = [
            # Dense playful cluster across lower/mid panels & rear hatch!
            (0.14, 0.64, 0.058, 0.058, -12, "wave"),
            (0.24, 0.58, 0.068, 0.036, 6,   "checker"),
            (0.33, 0.66, 0.054, 0.034, -8,  "portugal"),
            (0.42, 0.56, 0.052, 0.044, 14,  "lightning"),
            (0.51, 0.64, 0.072, 0.036, -5,  "stripe"),
            (0.60, 0.59, 0.060, 0.042, 9,   "oval_fg"),
            (0.69, 0.65, 0.054, 0.054, -15, "diamond"),
            (0.79, 0.60, 0.056, 0.056, 11,  "sun"),
            (0.88, 0.66, 0.050, 0.050, -7,  "yin_yang"),
            (0.18, 0.44, 0.062, 0.040, 8,   "oval_fg"),
            (0.30, 0.46, 0.055, 0.055, -18, "sun"),
            (0.45, 0.43, 0.068, 0.034, 4,   "portugal"),
            (0.57, 0.46, 0.052, 0.052, -10, "wave"),
            (0.68, 0.42, 0.066, 0.032, 7,   "checker"),
            (0.82, 0.45, 0.056, 0.046, -13, "lightning"),
            (0.11, 0.78, 0.052, 0.036, 10,  "stripe"),
            (0.37, 0.77, 0.048, 0.048, -6,  "yin_yang"),
            (0.63, 0.76, 0.052, 0.042, 12,  "shaka_badge"),
            (0.85, 0.78, 0.054, 0.036, -9,  "oval_fg"),
            (0.26, 0.72, 0.050, 0.050, 16,  "diamond"),
            (0.74, 0.72, 0.058, 0.034, -4,  "stripe"),
        ]
    else:
        # Tasteful scattered retro surf stickers for the other weathered coastal vans
        stickers = [
            (0.22, 0.62, 0.052, 0.052, -9,  "wave"),
            (0.54, 0.60, 0.056, 0.036, 6,   "portugal"),
            (0.76, 0.63, 0.058, 0.038, -7,  "oval_fg"),
            (0.38, 0.46, 0.062, 0.030, 4,   "stripe"),
            (0.66, 0.48, 0.048, 0.048, 12,  "sun"),
        ]

    for idx_s, (sx, sy, srx, sry, sang, skind) in enumerate(stickers):
        _paint_sticker(alb, rgh, sx, sy, srx, sry, sang, kind=skind, seed=seed + idx_s * 13)

    alb_img = _make_blender_image(f"{name_prefix}_Alb", _rgb_to_rgba(alb))
    nrm_img = _make_blender_image(f"{name_prefix}_Nrm", _height_to_normal_rgba(hgt, 2.6), is_data=True)
    rgh_img = _make_blender_image(f"{name_prefix}_Rgh", _gray_to_rgba(rgh), is_data=True)
    return alb_img, nrm_img, rgh_img


def generate_textures():
    """
    Generate real photo-extracted seamless PBR textures (Albedo, Sobel Normal, Roughness)
    from the user's Nazaré video keyframes & real location photos, with graceful procedural fallback.
    """
    n = 1024
    yy, xx = np.mgrid[0:n, 0:n] / float(n)
    ns = 512
    ys, xs = np.mgrid[0:ns, 0:ns] / float(ns)

    # Load real reference photos once
    ph_f1 = _load_photo_np(REF_FRAME_01)
    ph_f5 = _load_photo_np(REF_FRAME_05)
    ph_cliff = _load_photo_np(REF_PHOTO_CLIFF)
    ph_scrub = _load_photo_np(REF_PHOTO_SCRUB)
    print(
        f"  Photo-extracted PBR sources loaded: "
        f"frame_01={ph_f1 is not None}, frame_05={ph_f5 is not None}, "
        f"cliff/fort={ph_cliff is not None}, scrub={ph_scrub is not None}"
    )

    # ------------------------------------------------------------------
    # 1. Crisp High-Res Poly Haven CC0 Asphalt Road (`asphalt_02`, 1024x1024)
    #    Tiled 2x2 from real 2K CC0 asphalt PBR for razor-sharp aggregate (ZERO giant blurry pixels!)
    #    UV layout: u in [0..1] maps across road width x in [-6m..+6m]
    #      - u in [0.00..0.088]: Portuguese calçada cobblestone walkway (seaward/right shoulder)
    #      - u in [0.088..0.106]: Concrete roadside curb
    #      - u in [0.118..0.130] & [0.870..0.882]: Weathered solid white edge lines
    #      - u in [0.491..0.509]: Crisp dashed white center road line (2 dashes / 6m tile)
    #      - u in [0.905..0.925]: Inland concrete curb
    # ------------------------------------------------------------------
    agg = _tileable_value_noise_2d(xx * 256.0, yy * 256.0, 256, 256, seed=113)
    pebble = _tileable_value_noise_2d(xx * 128.0, yy * 128.0, 128, 128, seed=127)
    damp_macro = _tileable_fbm_2d(xx, yy, 4, 4, octaves=4, seed=101)
    damp_med = _tileable_fbm_2d(xx, yy, 12, 12, octaves=4, seed=109)

    ph_asphalt = _fetch_polyhaven_pbr("asphalt_02", target_size=512, resolution="2k")
    if ph_asphalt is not None:
        a_diff_512, a_nrm_512, a_rgh_512 = ph_asphalt
        # Tile 2x2 into 1024x1024 for ultra-crisp fine mineral aggregate with zero blotchiness!
        a_diff_tile = np.tile(a_diff_512, (2, 2, 1))
        a_nrm_tile = np.tile(a_nrm_512, (2, 2, 1))
        a_rgh_tile = np.tile(a_rgh_512, (2, 2))
        # Cool damp Atlantic slate-grey tarmac grade matching stormy Nazaré overcast
        a_luma = _rgb_luma(a_diff_tile)[:, :, None]
        slate_tint = np.concatenate([a_luma * 0.92, a_luma * 0.98, a_luma * 1.07], axis=-1)
        asphalt_rgb = np.clip(a_diff_tile * 0.35 + slate_tint * 0.65, 0.0, 1.0)
        # Subtle damp darkening
        asphalt_rgb = np.clip(asphalt_rgb * (0.84 + 0.08 * damp_macro[:, :, None]), 0.0, 1.0)
    else:
        a_nrm_tile = None
        a_rgh_tile = None
        base_a = 0.31 + 0.05 * damp_macro + 0.04 * damp_med + 0.055 * (agg - 0.5) + 0.03 * (pebble - 0.5)
        asphalt_rgb = np.stack([base_a * 0.94, base_a * 0.99, base_a * 1.06], axis=-1)

    # Subtle darkened damp tire tracks along both lanes (u ~ 0.30 and u ~ 0.70)
    tire_l = np.exp(-((xx - 0.30) ** 2) / 0.0045)
    tire_r = np.exp(-((xx - 0.70) ** 2) / 0.0045)
    tire_mask = np.clip(tire_l + tire_r, 0.0, 1.0)
    asphalt_rgb = asphalt_rgb * (1.0 - 0.08 * tire_mask[:, :, None])

    # Wave 1 (#138): Irregular Atlantic sea-spray wet puddles (roughness 0.08..0.16, 22% darker wet albedo, mirror flat normal!)
    # contrasting sharply against dry grainy matte asphalt (0.84..0.92) + blown coastal sand/gravel along curbs!
    puddle_field = damp_macro * 0.62 + damp_med * 0.38 + 0.14 * tire_mask
    puddle_raw = np.clip((puddle_field - 0.57) / 0.13, 0.0, 1.0)
    puddle_mask = puddle_raw * puddle_raw * (3.0 - 2.0 * puddle_raw)
    # Blown coastal sand/gravel dust & damp gutter darkening along outer curbs (u in [0.10..0.18] and [0.82..0.90])
    gutter_mask = np.clip(np.exp(-((xx - 0.135) ** 2) / 0.0012) + np.exp(-((xx - 0.865) ** 2) / 0.0012), 0.0, 1.0)
    sand_dust = np.array([0.52, 0.48, 0.42], dtype=np.float64)[None, None, :]
    asphalt_rgb = asphalt_rgb * (1.0 - 0.18 * gutter_mask[:, :, None]) + sand_dust * (0.14 * gutter_mask[:, :, None])
    # Wet puddles darken the tarmac noticeably
    asphalt_rgb = asphalt_rgb * (1.0 - 0.24 * puddle_mask[:, :, None])

    if a_rgh_tile is not None:
        dry_rough = np.clip(a_rgh_tile * 0.45 + 0.56 + 0.05 * gutter_mask, 0.78, 0.94)
    else:
        dry_rough = np.clip(0.86 + 0.06 * (agg - 0.5) + 0.04 * gutter_mask, 0.78, 0.94)
    wet_rough = 0.09 + 0.06 * damp_med
    road_rough = dry_rough * (1.0 - puddle_mask) + wet_rough * puddle_mask
    road_height = (0.45 * _rgb_luma(asphalt_rgb) + 0.35 * agg + 0.20 * pebble) * (1.0 - 0.82 * puddle_mask)

    # Portuguese calçada cobblestone walkway on seaward/right shoulder (u in [0.00..0.088])
    calcada_mask = (xx < 0.088).astype(np.float64)
    if ph_f1 is not None:
        calc_small = _make_seamless_photo_tile(ph_f1[524:566, 1105:1240], 256, blend_frac=0.22, detrend=0.55, sharpen=0.45)
        calc_tile = np.tile(calc_small, (4, 4, 1))
    else:
        cob_x = np.abs(np.sin(xx * math.tau * 72.0))
        cob_y = np.abs(np.sin(yy * math.tau * 64.0))
        cob = 0.58 + 0.14 * np.minimum(cob_x, cob_y)
        calc_tile = np.stack([cob * 1.02, cob * 1.00, cob * 0.94], axis=-1)
    # Enhance calçada cobblestone crispness with micro-stone grid
    cob_grid = (np.sin(xx * math.tau * 90.0) * np.sin(yy * math.tau * 80.0)) * 0.5 + 0.5
    calc_tile = np.clip(calc_tile * (0.90 + 0.16 * cob_grid[:, :, None]), 0.0, 1.0)
    asphalt_rgb = asphalt_rgb * (1.0 - calcada_mask[:, :, None]) + calc_tile * calcada_mask[:, :, None]
    road_rough = road_rough * (1.0 - calcada_mask) + 0.72 * calcada_mask
    road_height = road_height * (1.0 - calcada_mask) + (0.45 * _rgb_luma(calc_tile) + 0.35 * cob_grid) * calcada_mask

    # Concrete roadside curbs (seaward curb u in [0.088..0.106], inland curb u in [0.905..0.925])
    curb_mask = (((xx >= 0.088) & (xx <= 0.106)) | ((xx >= 0.905) & (xx <= 0.925))).astype(np.float64)
    curb_joint = ((yy * 8.0) % 1.0 < 0.025).astype(np.float64)
    curb_val = (0.56 + 0.05 * (damp_med - 0.5)) * (1.0 - 0.25 * curb_joint)
    curb_col = np.stack([curb_val * 0.98, curb_val * 0.99, curb_val * 1.00], axis=-1)
    asphalt_rgb = asphalt_rgb * (1.0 - curb_mask[:, :, None]) + curb_col * curb_mask[:, :, None]
    road_rough = road_rough * (1.0 - curb_mask) + 0.78 * curb_mask
    road_height = road_height + 0.28 * curb_mask * (1.0 - curb_joint)

    # Crisp weathered dashed white center line (u in [0.491..0.509], 2 dashes per 8m tile)
    dash_v = (((yy >= 0.06) & (yy <= 0.38)) | ((yy >= 0.56) & (yy <= 0.88))).astype(np.float64)
    center_line = ((xx >= 0.491) & (xx <= 0.509)).astype(np.float64) * dash_v
    # Crisp weathered solid white edge lines (u in [0.118..0.129] and [0.871..0.882])
    edge_line = (((xx >= 0.118) & (xx <= 0.129)) | ((xx >= 0.871) & (xx <= 0.882))).astype(np.float64)
    paint_wear = np.clip(0.84 + 0.22 * (damp_med - 0.5) - 0.10 * agg, 0.55, 0.95)
    paint_mask = np.clip(np.maximum(center_line, edge_line) * paint_wear, 0.0, 1.0)
    paint_col = np.array([0.88, 0.89, 0.90], dtype=np.float64)[None, None, :]
    asphalt_rgb = asphalt_rgb * (1.0 - paint_mask[:, :, None]) + paint_col * paint_mask[:, :, None]
    road_rough = road_rough * (1.0 - paint_mask) + 0.64 * paint_mask

    asphalt_alb = _make_blender_image("Nazare_Asphalt_Alb", _rgb_to_rgba(asphalt_rgb))
    asphalt_nrm = _make_blender_image("Nazare_Asphalt_Nrm", _height_to_normal_rgba(road_height, 2.0), is_data=True)
    asphalt_rgh = _make_blender_image("Nazare_Asphalt_Rgh", _gray_to_rgba(np.clip(road_rough, 0.08, 0.94)), is_data=True)

    # ------------------------------------------------------------------
    # 2. Fortress Turnaround Plaza, Courtyard & Roadside Shoulder Aprons (512x512 tiled at 2m/tile = 256 px/m!)
    #    Crisp Poly Haven CC0 `asphalt_02` PBR with gentle organic coastal dampness (roughness 0.42..0.86,
    #    NO sharp high-contrast specular puddle dots so large flat courtyards have ZERO visible 2m repeat!)
    # ------------------------------------------------------------------
    p_damp = np.clip((damp_macro[::2, ::2] * 0.55 + damp_med[::2, ::2] * 0.45 - 0.35) / 0.45, 0.0, 1.0)
    if ph_asphalt is not None:
        a_diff_p, a_nrm_p, a_rgh_p = ph_asphalt
        a_luma_p = _rgb_luma(a_diff_p)[:, :, None]
        slate_p = np.concatenate([a_luma_p * 0.94, a_luma_p * 0.98, a_luma_p * 1.05], axis=-1)
        plaza_rgb = np.clip((a_diff_p * 0.35 + slate_p * 0.65) * (0.86 - 0.06 * p_damp[:, :, None]), 0.0, 1.0)
        plaza_nrm_rgba = _rgb_to_rgba(a_nrm_p)
        plaza_rough = np.clip(a_rgh_p * 0.48 + 0.46 - 0.14 * p_damp, 0.42, 0.88)
    else:
        p_base = (0.34 + 0.05 * damp_macro[::2, ::2] + 0.04 * damp_med[::2, ::2] + 0.04 * (agg[::2, ::2] - 0.5)) * (1.0 - 0.06 * p_damp)
        plaza_rgb = np.stack([p_base * 0.96, p_base * 0.99, p_base * 1.04], axis=-1)
        plaza_nrm_rgba = _height_to_normal_rgba(0.50 * _rgb_luma(plaza_rgb) + 0.50 * agg[::2, ::2], 1.8)
        plaza_rough = np.clip(0.78 - 0.22 * p_damp, 0.42, 0.88)
    plaza_alb = _make_blender_image("Nazare_PlazaAsphalt_Alb", _rgb_to_rgba(plaza_rgb))
    plaza_nrm = _make_blender_image("Nazare_PlazaAsphalt_Nrm", plaza_nrm_rgba, is_data=True)
    plaza_rgh = _make_blender_image("Nazare_PlazaAsphalt_Rgh", _gray_to_rgba(plaza_rough), is_data=True)

    # ------------------------------------------------------------------
    # 3. Real CC0 Poly Haven Stratified Craggy Limestone Cliff PBR (`cliff_side`, 1024x1024)
    #    Enhanced with authentic Nazaré horizontal ochre/warm-sandstone/terracotta/slate sedimentary strata!
    # ------------------------------------------------------------------
    ph_cliff_pbr = _fetch_polyhaven_pbr("cliff_side", target_size=n, resolution="2k")
    if ph_cliff_pbr is not None:
        rock_diff, rock_nrm_rgb, _ = ph_cliff_pbr
        # Pull the red sandstone towards the ochre-grey limestone of Nazare; the hue comes from vertex colours
        luma = _rgb_luma(rock_diff)[:, :, None]
        rock_rgb = _normalise_detail(luma * 0.62 + rock_diff * 0.38)
        rock_alb = _make_blender_image("Nazare_Limestone_Alb", _rgb_to_rgba(rock_rgb))
        rock_nrm = _make_blender_image("Nazare_Limestone_Nrm", _rgb_to_rgba(rock_nrm_rgb), is_data=True)
        rock_rgh = None
    else:
        rock_micro = _tileable_fbm_2d(xx, yy, 32, 32, octaves=4, seed=317)
        if ph_cliff is not None:
            rock_rgb = _make_seamless_photo_tile(ph_cliff[420:595, 260:610], n, blend_frac=0.22, detrend=0.45, sharpen=0.42)
            rock_rgb = np.clip(rock_rgb * 0.92 + (rock_micro[:, :, None] - 0.5) * 0.05, 0.0, 1.0)
            rock_luma = _rgb_luma(rock_rgb)
            rock_h = 0.78 * rock_luma + 0.22 * rock_micro
            rock_rough = np.clip(0.76 + 0.18 * rock_luma, 0.72, 0.95)
        else:
            warp = _tileable_fbm_2d(xx, yy, 4, 4, octaves=3, seed=307) * 0.08
            yy_w = (yy + warp) % 1.0
            strata_val = 0.50 * (np.sin(yy_w * math.tau * 7.0) * 0.5 + 0.5) + 0.32 * (np.sin(yy_w * math.tau * 19.0 + 1.1) * 0.5 + 0.5)
            rock_rgb = np.stack([0.58 + 0.16 * strata_val, 0.50 + 0.18 * strata_val, 0.39 + 0.18 * strata_val], axis=-1)
            rock_h = 0.55 * strata_val + 0.45 * rock_micro
            rock_rough = np.full_like(rock_h, 0.90)
        rock_alb = _make_blender_image("Nazare_Limestone_Alb", _rgb_to_rgba(_normalise_detail(rock_rgb)))
        rock_nrm = _make_blender_image("Nazare_Limestone_Nrm", _height_to_normal_rgba(rock_h, 5.8), is_data=True)
        rock_rgh = None

    # ------------------------------------------------------------------
    # 4. Custom Nano Banana 3 Fieldstone Fort Wall PBR (`design/farol_wall.jpeg`, 768x768)
    #    Seamless Portuguese fortress masonry with height-derived Normal & matte stone Roughness!
    # ------------------------------------------------------------------
    ph_fort_wall = _load_photo_np(CUSTOM_FORT_WALL)
    if ph_fort_wall is not None:
        fort_rgb = _resize_bilinear_np(ph_fort_wall, 640, 640)
        fort_luma = _rgb_luma(fort_rgb)
        fort_h = fort_luma
        # Matte stone & mortar roughness (0.78 on stone faces .. 0.96 in recessed dark mortar)
        fort_rough = np.clip(0.78 + 0.18 * (1.0 - fort_luma), 0.78, 0.96)
        print("  Custom Nano Banana 3 PBR loaded: design/farol_wall.jpeg (640x640)")
    else:
        stone_micro = _tileable_fbm_2d(xx, yy, 48, 48, octaves=4, seed=419)
        fort_rgb = np.stack([0.52 + 0.14 * stone_micro, 0.46 + 0.12 * stone_micro, 0.39 + 0.10 * stone_micro], axis=-1)
        fort_h = stone_micro
        fort_rough = np.full_like(fort_h, 0.90)

    fort_alb = _make_blender_image("Nazare_FortStone_Alb", _rgb_to_rgba(fort_rgb))
    fort_nrm = _make_blender_image("Nazare_FortStone_Nrm", _height_to_normal_rgba(fort_h, 4.6), is_data=True)
    fort_rgh = _make_blender_image("Nazare_FortStone_Rgh", _gray_to_rgba(fort_rough), is_data=True)

    # ------------------------------------------------------------------
    # 4b. Custom Nano Banana 3 Red Lighthouse Riveted Marine Iron PBR (`design/red_iron.jpeg`, 384x384)
    # ------------------------------------------------------------------
    ph_red_iron = _load_photo_np(CUSTOM_RED_IRON)
    if ph_red_iron is not None:
        iron_rgb = _resize_bilinear_np(ph_red_iron, 384, 384)
        iron_luma = _rgb_luma(iron_rgb)
        # Slightly chalky weathered marine paint (0.48 on clean red enamel .. 0.72 on salt/rust streaks)
        iron_rough = np.clip(0.48 + 0.24 * (1.0 - iron_luma), 0.48, 0.72)
        iron_alb = _make_blender_image("Nazare_FarolRedIron_Alb", _rgb_to_rgba(iron_rgb))
        iron_nrm = _make_blender_image("Nazare_FarolRedIron_Nrm", _height_to_normal_rgba(iron_luma, 3.8), is_data=True)
        iron_rgh = _make_blender_image("Nazare_FarolRedIron_Rgh", _gray_to_rgba(iron_rough), is_data=True)
        print("  Custom Nano Banana 3 PBR loaded: design/red_iron.jpeg (384x384)")
    else:
        iron_alb = iron_nrm = iron_rgh = None

    # ------------------------------------------------------------------
    # 5. Real CC0 Poly Haven Coastal Grass, Moss & Red-Ochre Soil PBR (`sparse_grass`, 768x768)
    #    Used for slope-blended (Normal.Z > 0.74) cliff ledges & upper headland hills!
    # ------------------------------------------------------------------
    ph_grass_pbr = _fetch_polyhaven_pbr("sparse_grass", target_size=640, resolution="2k")
    if ph_grass_pbr is not None:
        grass_diff, grass_nrm_rgb, _ = ph_grass_pbr
        # Near-neutral ground detail (stalks, crumbs); green and ochre come from vertex colours
        luma = _rgb_luma(grass_diff)[:, :, None]
        grass_rgb = _normalise_detail(luma * 0.75 + grass_diff * 0.25)
        grass_alb = _make_blender_image("Nazare_CoastalGrass_Alb", _rgb_to_rgba(grass_rgb))
        grass_nrm = _make_blender_image("Nazare_CoastalGrass_Nrm", _rgb_to_rgba(grass_nrm_rgb), is_data=True)
        grass_rgh = None
    else:
        clump = _tileable_fbm_2d(xs, ys, 8, 8, octaves=4, seed=503)
        leaf = _tileable_value_noise_2d(xs * 96.0, ys * 96.0, 96, 96, seed=509)
        grass_rgb = np.stack([0.24 + 0.14 * clump, 0.28 + 0.14 * clump, 0.14 + 0.08 * clump], axis=-1)
        grass_h = 0.6 * clump + 0.4 * leaf
        grass_alb = _make_blender_image("Nazare_CoastalGrass_Alb", _rgb_to_rgba(_normalise_detail(grass_rgb)))
        grass_nrm = _make_blender_image("Nazare_CoastalGrass_Nrm", _height_to_normal_rgba(grass_h, 5.4), is_data=True)
        grass_rgh = None

    # ------------------------------------------------------------------
    # 6. Real Photo-Extracted Dark-Stone Parapet Wall Masonry (512x512)
    #    Matches the seaward low stone wall in frame_01.jpg!
    # ------------------------------------------------------------------
    p_micro = _tileable_fbm_2d(xs, ys, 32, 32, octaves=4, seed=577)
    if ph_f1 is not None:
        parapet_rgb = _make_seamless_photo_tile(ph_f1[422:472, 1020:1245], ns, blend_frac=0.20, detrend=0.50, sharpen=0.50)
        parapet_rgb = np.clip(parapet_rgb * 0.95 + (p_micro[:, :, None] - 0.5) * 0.05, 0.0, 1.0)
        parapet_h = 0.78 * _rgb_luma(parapet_rgb) + 0.22 * p_micro
    else:
        parapet_rgb = np.stack([0.22 + 0.10 * p_micro, 0.24 + 0.10 * p_micro, 0.25 + 0.10 * p_micro], axis=-1)
        parapet_h = p_micro
    parapet_alb = _make_blender_image("Nazare_ParapetStone_Alb", _rgb_to_rgba(parapet_rgb))
    parapet_nrm = _make_blender_image("Nazare_ParapetStone_Nrm", _height_to_normal_rgba(parapet_h, 5.8), is_data=True)

    # ------------------------------------------------------------------
    # 7. Weathered Skatepark Birch/Plywood Ramp Deck with Urethane Wheel Scuffs & Patina (512x512)
    # ------------------------------------------------------------------
    w_grain = _tileable_fbm_2d(xs, ys, 4, 32, octaves=4, seed=601)
    w_patina = _tileable_fbm_2d(xs, ys, 6, 6, octaves=3, seed=617)
    planks = ((xs * 6.0) % 1.0 < 0.028).astype(np.float64)
    # Subtle diagonal/curved urethane skate wheel scuff marks across the riding deck!
    scuff_n = _tileable_fbm_2d(xs * 2.0 + ys * 0.5, ys * 8.0, 8, 24, octaves=3, seed=631)
    scuff_m = np.clip((scuff_n - 0.68) * 3.8, 0.0, 1.0)
    w_val = (0.47 + 0.15 * w_grain - 0.09 * w_patina) * (1.0 - 0.34 * planks) * (1.0 - 0.16 * scuff_m)
    wood_rgba = np.stack([w_val * 1.10, w_val * 0.89, w_val * 0.64, np.ones_like(w_val)], axis=-1)
    wood_alb = _make_blender_image("Nazare_RampWood_Alb", np.clip(wood_rgba, 0.0, 1.0))
    wood_nrm = _make_blender_image("Nazare_RampWood_Nrm", _height_to_normal_rgba((1.0 - planks) * 0.45 + w_grain * 0.55, 3.0), is_data=True)

    # ------------------------------------------------------------------
    # 7b. Wave 1 (#138): Weathered Portuguese Whitewashed Limewash Stucco (256x256)
    #     For the Fort Service Building under the red Farol lighthouse (rain streaks + salt base + plaster normal!)
    # ------------------------------------------------------------------
    nq = 256
    xq, yq = np.meshgrid(np.linspace(0.0, 1.0, nq, endpoint=False), np.linspace(0.0, 1.0, nq, endpoint=False))
    lw_plaster = _tileable_fbm_2d(xq, yq, 14, 14, octaves=4, seed=641)
    lw_streaks = _tileable_fbm_2d(xq, yq, 18, 3, octaves=3, seed=647)
    rain_stain = np.clip((lw_streaks - 0.52) * 2.2, 0.0, 1.0) * (0.35 + 0.65 * yq)
    salt_base = np.clip((yq - 0.68) / 0.32, 0.0, 1.0) * (0.45 + 0.55 * lw_plaster)
    lw_val = 0.87 + 0.06 * (lw_plaster - 0.5) - 0.14 * rain_stain - 0.12 * salt_base
    lw_rgb = np.stack([lw_val * 1.00, lw_val * 0.98, lw_val * 0.93], axis=-1)
    lw_rgh = np.clip(0.80 + 0.12 * lw_plaster + 0.06 * salt_base, 0.78, 0.94)
    limewash_alb = _make_blender_image("Nazare_Limewash_Alb", _rgb_to_rgba(lw_rgb))
    limewash_nrm = _make_blender_image("Nazare_Limewash_Nrm", _height_to_normal_rgba(lw_plaster * 0.7 + lw_streaks * 0.3, 2.4), is_data=True)
    limewash_rgh = _make_blender_image("Nazare_Limewash_Rgh", _gray_to_rgba(lw_rgh), is_data=True)

    # ------------------------------------------------------------------
    # 7c. Wave 1 (#138): Weathered Stained Coastal Limestone Trim PBR (256x256)
    #     Replaces flat #CCC grey on bullnose pool coping, roll-in threshold, fort parapet & arch trim!
    # ------------------------------------------------------------------
    ls_grain = _tileable_fbm_2d(xq, yq, 16, 16, octaves=4, seed=653)
    ls_mottle = _tileable_fbm_2d(xq, yq, 5, 5, octaves=3, seed=659)
    ls_val = 0.75 + 0.12 * (ls_grain - 0.5) - 0.14 * np.clip(ls_mottle - 0.45, 0.0, 1.0)
    ls_rgb = np.stack([ls_val * 1.04, ls_val * 0.98, ls_val * 0.87], axis=-1)
    ls_rgh = np.clip(0.78 + 0.14 * ls_grain, 0.76, 0.94)
    limestone_trim_alb = _make_blender_image("Nazare_LimestoneTrim_Alb", _rgb_to_rgba(ls_rgb))
    limestone_trim_nrm = _make_blender_image("Nazare_LimestoneTrim_Nrm", _height_to_normal_rgba(ls_grain * 0.75 + ls_mottle * 0.25, 3.2), is_data=True)
    limestone_trim_rgh = _make_blender_image("Nazare_LimestoneTrim_Rgh", _gray_to_rgba(ls_rgh), is_data=True)

    # ------------------------------------------------------------------
    # 8. Custom Coastal Vintage Surf Van & Pickup PBR Livery Textures
    #    - Hero Rusted Sticker-Bombed Coastal Blue Van (768x768)
    #    - Oxidized Cream Upper Cabin with Window-Corner Rust & Stickers (512x512)
    #    - Weathered Coastal Paint + Subtle Rust & Stickers (512x512, vertex-tinted for other vans/pickup)
    # ------------------------------------------------------------------
    van_hero = _generate_van_livery_pbr("Nazare_VanHeroRust", (0.17, 0.36, 0.52), size=768, rust_amount=0.92, sticker_bomb=True, seed=701)
    van_cream_rust = _generate_van_livery_pbr("Nazare_VanCreamRust", (0.90, 0.87, 0.80), size=512, rust_amount=0.58, sticker_bomb=False, seed=733)
    van_weathered = _generate_van_livery_pbr("Nazare_VanWeathered", (0.86, 0.85, 0.82), size=512, rust_amount=0.38, sticker_bomb=False, seed=769)

    return {
        "asphalt": (asphalt_alb, asphalt_nrm, asphalt_rgh),
        "plaza": (plaza_alb, plaza_nrm, plaza_rgh),
        "rock": (rock_alb, rock_nrm, rock_rgh),
        "fort": (fort_alb, fort_nrm, fort_rgh),
        "red_iron": (iron_alb, iron_nrm, iron_rgh),
        "grass": (grass_alb, grass_nrm, grass_rgh),
        "parapet": (parapet_alb, parapet_nrm),
        "wood": (wood_alb, wood_nrm),
        "limewash": (limewash_alb, limewash_nrm, limewash_rgh),
        "limestone_trim": (limestone_trim_alb, limestone_trim_nrm, limestone_trim_rgh),
        "van_hero": van_hero,
        "van_cream_rust": van_cream_rust,
        "van_weathered": van_weathered,
    }


# Vertex alpha of these is data for ImGefildeScene.ts (soil share, plant kind), not transparency.
# The exporter wants all materials of the riding terrain to treat vertex colours alike.
ALPHA_DATA_MATERIALS = ("Nazare_Cliff_Mat", "Nazare_CoastalFoliage_Mat", "Nazare_Asphalt_Mat", "Nazare_PlazaAsphalt_Mat")


def make_pbr_mat(
    name,
    base_color=(0.8, 0.8, 0.8, 1.0),
    albedo_img=None,
    normal_img=None,
    normal_strength=0.85,
    roughness=0.84,
    roughness_img=None,
    metallic=0.0,
    coat=0.0,
    coat_rough=0.07,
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
    if "Coat Weight" in bsdf.inputs and coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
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

    if name in ALPHA_DATA_MATERIALS:  # the exporter only writes vertex alpha that a material uses
        nt.links.new(vc.outputs["Alpha"], bsdf.inputs["Alpha"])

    if roughness_img is not None:
        rtex = nt.nodes.new("ShaderNodeTexImage")
        rtex.image = roughness_img
        nt.links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])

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


def _add_cylinder(bm, center_xyz, radius_bot, radius_top, height, segments=20, rot_euler=(0.0, 0.0, 0.0), mat_idx=0):
    """Add a cylinder in Three.js coordinates (vertical by default, optional Three.js rot_euler)."""
    rx, ry, rz = rot_euler
    mat_rot = Euler((rx, -rz, ry), "XYZ").to_matrix().to_4x4()
    mat_trans = Matrix.Translation(Vector(_to_blender(*center_xyz)))
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius_bot,
        radius2=radius_top,
        depth=height,
        matrix=mat_trans @ mat_rot,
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
    _, masks = evaluate_surface_details(XX, ZZ)
    # Visual terrain uses flat asphalt under the road pickup truck & crisp ground around the 3D concave Quarterpipes
    # (while nazare_farol_lidar.json carries the exact 3D concave QP & wooden truck ramp heights < 1 mm!)
    YY = masks["y_base_terrain"]

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    verts, vkey = [], {}
    for iz in range(LIDAR_NZ):
        row = []
        for ix in range(LIDAR_NX):
            v = bm.verts.new(_to_blender(XX[iz, ix], YY[iz, ix], ZZ[iz, ix]))
            vkey[v] = (iz, ix)
            row.append(v)
        verts.append(row)

    # Precompute crisp axis-aligned rectangular shoulder pocket mask for all 7 Quarterpipes & 3 Van Pullouts
    # so the shoulder/rock seam is 100% straight along grid lines (ZERO jagged diagonal sawtooth teeth!)
    def _is_in_shoulder_pocket(qx, qz):
        for qp in QUARTERPIPE_SPECS:
            if (qx * qp["side"] > 5.8) and (abs(qz - qp["z_center"]) <= 0.5 * qp["length"] + 1.4):
                return True
        for spec in PULLOUT_SPECS:
            if (qx * spec["side"] > 5.8) and (abs(qz - spec["z_center"]) <= 5.8):
                return True
        if (qx < -5.8) and (SKYDECK_SPEC["entry_z0"] - 1.2 <= qz <= SKYDECK_SPEC["exit_z1"] + 1.2):
            return True
        for side, zc, half_l in STREET_SPECS:
            if side < 0 and (qx * side > 5.8) and (abs(qz - zc) <= half_l + 2.4):
                return True
        return False

    def _is_headland(qx, qz):
        """Open ground behind the ramps, vans and pavements: soil and plants instead of asphalt."""
        if qz > 21.5:
            return False
        ax = abs(qx)
        if qx < 0 and -112.9 < qz < -93.0:  # yard of the house
            return ax > 17.0
        if any(qx * sp["side"] > 0 and abs(qz - sp["z_center"]) <= 5.2 for sp in PULLOUT_SPECS):
            return ax > 13.4
        return ax > 10.5

    paint = headland_paint(np.stack([XX, YY, ZZ], axis=-1), _grid_normal_y(YY, xs, zs))

    # Material indices: 0 = road asphalt (|x| <= 6.0 ONLY), 1 = stratified limestone rock, 2 = seamless plaza/shoulder/pool concrete, 3 = ramp wood
    for iz in range(LIDAR_NZ - 1):
        for ix in range(LIDAR_NX - 1):
            qx = 0.5 * (XX[iz, ix] + XX[iz, ix + 1])
            qz = 0.5 * (ZZ[iz, ix] + ZZ[iz + 1, ix])
            # Trim terrain quads outside the Fort bastion footprint for z > 52.0 so no floor sticks out past the stone walls!
            if qz > 52.0 and (abs(qx) > 13.6 or qz > 76.2):
                continue

            v00 = verts[iz][ix]
            v10 = verts[iz][ix + 1]
            v11 = verts[iz + 1][ix + 1]
            v01 = verts[iz + 1][ix]

            f = bm.faces.new((v00, v01, v11, v10))
            f.smooth = True

            m_ramp = masks["ramp"][iz, ix]
            m_plaza = masks["plaza"][iz, ix]
            m_bowl = masks["bowl"][iz, ix]
            m_pool = masks["pool"][iz, ix]
            m_pool_tile = masks["pool_tile"][iz, ix]

            if m_plaza > 0.45 or m_bowl > 0.35 or qz > 48.0:
                f.material_index = 2
            elif abs(qx) <= 6.0:
                f.material_index = 0
            elif _is_headland(qx, qz):
                f.material_index = 1
            elif _is_in_shoulder_pocket(qx, qz):
                # Crisp axis-aligned shoulder/apron pad under & beside Quarterpipes and Surf Vans (ZERO UV clamping!)
                f.material_index = 2
            else:
                f.material_index = 1

            for loop in f.loops:
                vx = loop.vert.co.x
                vz = -loop.vert.co.y
                vy = loop.vert.co.z

                if f.material_index == 0:
                    # Road-aligned UV strictly within [-6m..+6m], v = 1 crisp tile per 6m downhill!
                    u_road = max(0.0, min(1.0, (vx + 6.0) / 12.0))
                    loop[uv_layer].uv = (u_road, vz / 6.0)
                    loop[col_layer] = (0.97, 0.98, 1.00, 1.0)

                elif f.material_index == 1:
                    # Shared rock / soil / plant shading of the headland (see headland_paint)
                    loop[col_layer] = tuple(paint[vkey[loop.vert]])

                elif f.material_index == 2:
                    # Uniform world-space metric UVs (2m per 512px tile -> 256 px/m, ZERO stretching!)
                    # Used on Fortress Plaza, Banked Bowl, Quarterpipe aprons & Inner Fort Courtyard Skate Pool!
                    loop[uv_layer].uv = (vx * 0.50, vz * 0.50)
                    if vz > 54.0:
                        if m_pool_tile > 0.5 and vy < -0.02 and vy > -0.45:
                            # Iconic Portuguese blue-and-white ceramic waterline pool tile band!
                            tile_alt = ((int(math.floor(vx * 3.0)) + int(math.floor(vz * 3.0))) & 1) == 0
                            loop[col_layer] = (0.14, 0.48, 0.86, 1.0) if tile_alt else (0.92, 0.96, 1.00, 1.0)
                        elif m_pool > 0.5 or vy < -0.05:
                            # Smooth weathered concrete skate pool marcite plaster + subtle urethane wheel scuff rings + damp darkened floor!
                            depth_t = max(0.0, min(1.0, -vy / FORT_POOL_DEPTH))
                            scuff = 0.05 * math.sin(vx * 2.7 + vz * 1.9) * math.cos(vx * 1.3 - vz * 2.3)
                            damp_bot = 0.86 if depth_t > 0.85 else (1.0 - 0.14 * depth_t)
                            loop[col_layer] = (
                                max(0.45, min(0.95, (0.86 - 0.18 * depth_t + scuff) * damp_bot)),
                                max(0.50, min(0.98, (0.94 - 0.10 * depth_t + scuff) * damp_bot)),
                                max(0.54, min(1.00, (0.98 - 0.05 * depth_t + scuff) * damp_bot)),
                                1.0,
                            )
                        else:
                            # Warm sunlit Portuguese limestone courtyard flagstone deck + baked perimeter wall AO!
                            wall_dist = min(13.2 - abs(vx), abs(vz - 55.2), abs(75.5 - vz))
                            wall_ao = 0.72 + 0.28 * max(0.0, min(1.0, wall_dist / 1.4))
                            loop[col_layer] = (0.94 * wall_ao, 0.90 * wall_ao, 0.82 * wall_ao, 1.0)
                    elif vz > 24.0:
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
                        loop[col_layer] = (0.92, 0.93, 0.95, 1.0)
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
def _add_extruded_van_section(bm, profile_yz, x_half_fn, mat_idx, smooth=True, bevel_offset=0.065):
    """
    Extrude a closed 2D side-profile [(ly, lz), ...] symmetrically across X with automotive tumblehome,
    then smoothly bevel all perimeter edges so every van & pickup gets curved rounded automotive bodywork!
    """
    sec_bm = bmesh.new()
    n = len(profile_yz)
    left_v = []
    right_v = []
    for ly, lz in profile_yz:
        xh = x_half_fn(ly, lz)
        left_v.append(sec_bm.verts.new(_to_blender(-xh, ly, lz)))
        right_v.append(sec_bm.verts.new(_to_blender(xh, ly, lz)))

    sec_bm.faces.new(left_v)
    sec_bm.faces.new(list(reversed(right_v)))
    for i in range(n):
        j = (i + 1) % n
        sec_bm.faces.new((left_v[i], right_v[i], right_v[j], left_v[j]))

    bmesh.ops.recalc_face_normals(sec_bm, faces=sec_bm.faces)
    if bevel_offset > 0.0:
        bmesh.ops.bevel(
            sec_bm,
            geom=list(sec_bm.edges),
            offset=bevel_offset,
            offset_type="OFFSET",
            segments=2,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )

    vmap = {v.index: bm.verts.new(v.co) for v in sec_bm.verts}
    for f in sec_bm.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = smooth
        except ValueError:
            pass
    sec_bm.free()


class _Sculpt:
    """
    Collects smooth, vertex-coloured parts in local Three.js axes (x across, y up, z forward) and appends them
    to a bmesh. Every part is a closed shell, so recalc_face_normals() finds the outside by itself.
    Colours are sRGB.
    """

    def __init__(self):
        self.v, self.f = [], []  # f: (indices, colour, material, smooth)

    def loft(self, rings, col, mat, smooth=True, caps=True):
        """Closed rings of equal length joined along the list; col is a colour or fn(i, j) per face."""
        i0, n = len(self.v), len(rings[0])
        for r in rings:
            self.v += [tuple(map(float, p)) for p in r]
        fn = col if callable(col) else (lambda i, j: col)
        for i in range(len(rings) - 1):
            for j in range(n):
                a, b = i0 + i * n + j, i0 + i * n + (j + 1) % n
                self.f.append(((a, a + n, b + n, b), fn(i, j), mat, smooth))
        if caps:
            for i, base in ((0, i0), (len(rings) - 2, i0 + (len(rings) - 1) * n)):
                self.f.append((tuple(range(base, base + n)), fn(i, 0), mat, False))

    def tube(self, path, r, col, mat, seg=8):
        """Round bar along a polyline; r is a radius or one per point."""
        path = [Vector(p) for p in path]
        rr = r if isinstance(r, (list, tuple)) else [r] * len(path)
        rings, side = [], None
        for i, p in enumerate(path):
            t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            if side is None:
                side = t.cross(Vector((0, 1, 0)) if abs(t.y) < 0.9 else Vector((1, 0, 0)))
            side = (side - t * side.dot(t)).normalized()
            up = t.cross(side)
            rings.append([p + (side * math.cos(a) + up * math.sin(a)) * rr[i] for a in (math.tau * k / seg for k in range(seg))])
        self.loft(rings, col, mat)

    def box(self, c, size, col, mat, rx=0.0, ry=0.0, bevel=0.0):
        """Box around c, optional pitch / yaw and a small rounded edge."""
        rot = Matrix.Rotation(ry, 3, "Y") @ Matrix.Rotation(rx, 3, "X")
        hx, hy, hz = (0.5 * v for v in size)
        b = min(bevel, hx, hy, hz)
        rings = []
        for z, k in ((-hz, b), (-hz + b, 0.0), (hz - b, 0.0), (hz, b)) if b > 0.0 else ((-hz, 0.0), (hz, 0.0)):
            x, y = hx - k, hy - k
            if b > 0.0:
                pts = [(x - b, -y), (x, -y + b), (x, y - b), (x - b, y), (-x + b, y), (-x, y - b), (-x, -y + b), (-x + b, -y)]
            else:
                pts = [(x, -y), (x, y), (-x, y), (-x, -y)]
            rings.append([Vector(c) + rot @ Vector((px, py, z)) for px, py in pts])
        self.loft(rings, col, mat, smooth=False)

    def pod(self, c, size, col, mat, n=10, m=7, rx=0.0, power=1.0):
        """Rounded (super)ellipsoid."""
        rot = Matrix.Rotation(rx, 3, "X")
        rings = []
        for i in range(m + 1):
            a = -0.5 * math.pi + math.pi * (0.04 + 0.92 * i / m)
            ring = []
            for j in range(n):
                b = math.tau * j / n
                cb, sb = math.cos(b), math.sin(b)
                x = math.copysign(abs(cb) ** power, cb) * math.cos(a) ** power
                y = math.copysign(abs(sb) ** power, sb) * math.cos(a) ** power
                ring.append(Vector(c) + rot @ Vector((0.5 * size[0] * x, 0.5 * size[1] * y, 0.5 * size[2] * math.sin(a))))
            rings.append(ring)
        self.loft(rings, col, mat)

    def wheel(self, c, r, w, tire_col, tire_mat, rim_col, rim_mat, seg=22):
        """Rounded tyre with a dished rim, axle along x."""
        def ring(prof):
            return [
                [(c[0] + x, c[1] + q * math.cos(a), c[2] + q * math.sin(a)) for x, q in prof]
                for a in (math.tau * k / seg for k in range(seg + 1))
            ]
        h = 0.5 * w
        self.loft(ring([(-h * 0.8, r * 0.60), (-h, r * 0.80), (-h * 0.82, r * 0.96), (-h * 0.4, r), (h * 0.4, r), (h * 0.82, r * 0.96), (h, r * 0.80), (h * 0.8, r * 0.60)]), tire_col, tire_mat, caps=False)
        self.loft(ring([(-h * 0.8, r * 0.61), (-h * 0.62, r * 0.55), (-h * 0.45, r * 0.30), (-h * 0.75, r * 0.16), (-h * 0.8, 0.002), (h * 0.8, 0.002), (h * 0.75, r * 0.16), (h * 0.45, r * 0.30), (h * 0.62, r * 0.55), (h * 0.8, r * 0.61)]), rim_col, rim_mat, caps=False)

    def text(self, body, size, place, col, mat):
        """Flat lettering; place(a, b) maps text coordinates to the surface it is painted on."""
        cu = bpy.data.curves.new("txt", "FONT")
        cu.body, cu.size, cu.resolution_u, cu.align_x = body, size, 1, "CENTER"
        ob = bpy.data.objects.new("txt", cu)
        bpy.context.collection.objects.link(ob)
        me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        i0 = len(self.v)
        self.v += [tuple(place(v.co.x, v.co.y)) for v in me.vertices]
        self.f += [(tuple(i0 + i for i in p.vertices), col, mat, False) for p in me.polygons]
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.curves.remove(cu)

    def emit(self, bm, xform=lambda p: p):
        uv, cl = bm.loops.layers.uv["UVMap"], bm.loops.layers.color["Col"]
        vs = [bm.verts.new(_to_blender(*xform(p))) for p in self.v]
        for idx, col, mat, smooth in self.f:
            f = bm.faces.new([vs[i] for i in idx])
            f.material_index, f.smooth = mat, smooth
            for lp in f.loops:
                lp[uv].uv = (0.5, 0.5)
                lp[cl] = (*col, 1.0)


# --- Surfboards -------------------------------------------------------------------------------------------
# Outline per type: widest point, nose curve (power, roundness), tail width, nose / tail rocker, fins
BOARD_KINDS = {
    "long": {"tw": 0.52, "nose": (2.6, 0.50), "tail": 0.62, "rock": (0.13, 0.05), "fins": "single"},
    "short": {"tw": 0.54, "nose": (1.80, 0.80), "tail": 0.66, "rock": (0.12, 0.055), "fins": "thruster"},
    "fish": {"tw": 0.56, "nose": (2.05, 0.66), "tail": 0.74, "rock": (0.09, 0.04), "fins": "thruster", "swallow": 0.13},
    "gun": {"tw": 0.55, "nose": (1.60, 0.92), "tail": 0.28, "rock": (0.15, 0.06), "fins": "thruster"},
}
# Ring stations across the board, u = -1 .. 1 over the deck and back under the bottom
_BOARD_U = [-1.0, -0.95, -0.86, -0.66, -0.36, -0.13, -0.018, 0.018, 0.13, 0.36, 0.66, 0.86, 0.95]
BOARD_FACE_MAT = 7


def _board_mesh(kind, length, width, thick, base, accent, design, pad=False):
    """
    Surfboard as a _Sculpt: x across, y = deck side, z from the tail (0) to the nose (length).
    design: "stripe" (centre band), "rails" (coloured rails), "blocks" (nose and tail blocks), "bands" (two rings)
    """
    k = BOARD_KINDS[kind]
    sc = _Sculpt()
    n = 30
    stringer = (0.42, 0.27, 0.15)
    us = _BOARD_U + [-u for u in _BOARD_U]  # deck left -> right, bottom right -> left
    n_top = len(_BOARD_U)

    def half_width(t):
        if t >= k["tw"]:
            a = (t - k["tw"]) / (1.0 - k["tw"])
            w = max(0.0, 1.0 - a ** k["nose"][0]) ** k["nose"][1]
        else:
            b = (k["tw"] - t) / k["tw"]
            w = 1.0 - (1.0 - k["tail"]) * b ** 2.1
        tc = 0.022
        if t < tc:
            w *= 0.62 + 0.38 * math.sqrt(max(0.0, 1.0 - ((tc - t) / tc) ** 2))
        return max(0.003, 0.5 * width * w)

    def half_thick(t):
        return 0.5 * thick * (0.30 + 0.70 * math.sin(math.pi * min(1.0, max(0.0, 0.05 + 0.90 * t))) ** 0.6)

    def mid_y(t):
        nr, tr = k["rock"]
        return nr * max(0.0, (t - 0.42) / 0.58) ** 2.5 + tr * max(0.0, (0.40 - t) / 0.40) ** 2.0

    ts = [0.5 - 0.5 * math.cos(math.pi * i / n) for i in range(n + 1)]
    rings = []
    for t in ts:
        hw, ht, y0 = half_width(t), half_thick(t), mid_y(t)
        ring = []
        for j, u in enumerate(us):
            rail = max(0.0, 1.0 - abs(u) ** 3.0) ** 0.5
            y = y0 + (ht * rail * 1.06 if j < n_top else -ht * rail * (0.92 - 0.10 * math.exp(-((u / 0.35) ** 2))))
            z = t * length
            if "swallow" in k:
                z += k["swallow"] * max(0.0, 1.0 - abs(u) * 1.25) * max(0.0, 1.0 - t / 0.10) ** 1.5
            ring.append((u * hw, y, z))
        rings.append(ring)

    def colour(i, j):
        t = 0.5 * (ts[i] + ts[i + 1])
        top = j < n_top
        u = 0.5 * (us[j] + us[(j + 1) % len(us)]) if j != n_top - 1 else 0.97
        if abs(u) < 0.015 and 0.01 < t < 0.985:
            return stringer
        if top and pad and 0.035 < t < 0.17 and abs(u) < 0.66:
            return (0.10, 0.10, 0.11)
        if design == "stripe" and abs(u) < 0.36:
            return accent if abs(u) > 0.13 or not top else base
        if design == "rails" and abs(u) > 0.66:
            return accent
        if design == "blocks" and (t > 0.80 or t < 0.10):
            return accent
        if design == "bands" and (0.60 < t < 0.70 or 0.735 < t < 0.76):
            return accent
        return base

    sc.loft(rings, colour, BOARD_FACE_MAT)

    # Fins on the bottom, raked towards the tail
    fin_col = (0.12, 0.13, 0.15) if kind != "long" else accent
    fins = [(0.0, 0.115, 0.125, 0.115, 0.0)]
    if k["fins"] == "single":
        fins = [(0.0, 0.30, 0.20, 0.20, 0.0)]
    else:
        fins += [(sg, 0.285, 0.115, 0.115, sg * 0.10) for sg in (-1, 1)]
    for sg, z0, base_l, depth, toe in fins:
        t = (z0 + 0.5 * base_l) / length
        x0 = sg * (half_width(t) - 0.055)
        yb = mid_y(t) - half_thick(t) * (0.90 if sg == 0 else 0.62)
        rings_f = []
        for m in range(6):
            v = m / 5.0
            chord = base_l * (1.0 - 0.72 * v ** 1.6)
            z_lead = z0 + base_l - 0.95 * base_l * v ** 1.35
            th = 0.0055 * (1.0 - 0.6 * v)
            y = yb + 0.008 - (depth + 0.008) * v
            x = x0 + sg * 0.09 * depth * v
            rings_f.append([
                (x + dx * th + toe * (f - 0.5) * chord * 0.4, y, z_lead - f * chord)
                for f, dx in ((0.0, 0.0), (0.30, 1.0), (0.75, 0.7), (1.0, 0.0), (0.75, -0.7), (0.30, -1.0))
            ])
        sc.loft(rings_f, fin_col, BOARD_FACE_MAT)
    return sc


def _van_half_width(y):
    """Outside of the van bodywork (with trim and door handles) at height y above its wheels' contact line."""
    if y < 0.40:
        return 0.95
    if y < 1.215:
        return 1.062 if 1.0 < y < 1.08 else 1.045
    if y < 2.06:
        t = (y - 1.19) / 0.85
        return 1.01 - 0.14 * t ** 1.25 + 0.012
    return 0.0


def _lean_board_on_van(van_bm, sc, side, z_foot, lean, roll, deck_out):
    """Stand a board on its tail beside the van: tail on the ground, body just touching the bodywork."""
    a = Vector((-side * math.sin(lean), math.cos(lean), 0.0))
    o = Vector((side * math.cos(lean), math.sin(lean), 0.0))
    w = Vector((0.0, 0.0, 1.0))
    a, w = a * math.cos(roll) + w * math.sin(roll), w * math.cos(roll) - a * math.sin(roll)
    sg = 1.0 if deck_out else -1.0
    pts = [a * p[2] + o * (sg * p[1]) + w * p[0] for p in sc.v]
    y0 = min(p.y for p in pts)
    x0 = max(_van_half_width(p.y - y0) - side * p.x for p in pts) + 0.003
    base = Vector((side * x0, -y0 - 0.004, z_foot))
    lut = {p: q + base for p, q in zip(sc.v, pts)}
    sc.emit(van_bm, lambda p: lut[p])


_CREAM, _WHITE_B = (0.95, 0.91, 0.80), (0.95, 0.95, 0.93)
# Per van: (type, length, width, thickness, base, accent, design, tail pad, deck to the road?, foot along the van, roll)
QUIVER_SPECS = [
    [
        ("long", 2.70, 0.57, 0.072, _CREAM, (0.78, 0.13, 0.10), "stripe", False, True, -0.70, 0.03),
        ("short", 1.90, 0.49, 0.062, _WHITE_B, (0.05, 0.50, 0.60), "rails", True, True, -0.02, -0.05),
        ("gun", 2.62, 0.51, 0.070, (0.96, 0.72, 0.13), (0.10, 0.16, 0.34), "blocks", False, False, 0.60, 0.02),
    ],
    [
        ("long", 2.62, 0.57, 0.072, (0.10, 0.52, 0.56), _CREAM, "bands", False, True, -0.42, -0.04),
        ("fish", 1.92, 0.54, 0.064, _WHITE_B, (0.93, 0.36, 0.10), "stripe", False, False, 0.38, 0.05),
    ],
    [
        ("gun", 2.66, 0.51, 0.070, (0.80, 0.14, 0.11), _WHITE_B, "rails", False, True, -0.38, 0.04),
        ("fish", 1.98, 0.54, 0.064, (0.62, 0.84, 0.70), (0.12, 0.20, 0.36), "blocks", True, True, 0.40, -0.04),
    ],
]
ROOF_BOARDS = [
    (("long", 2.75, 0.56, 0.072, (0.96, 0.74, 0.18), (0.80, 0.16, 0.12), "stripe"), ("short", 2.05, 0.50, 0.062, _WHITE_B, (0.10, 0.35, 0.62), "rails")),
    (("gun", 2.80, 0.52, 0.070, _CREAM, (0.10, 0.45, 0.42), "stripe"), ("long", 2.65, 0.55, 0.072, (0.90, 0.38, 0.22), _CREAM, "bands")),
    (("long", 2.75, 0.56, 0.072, _WHITE_B, (0.12, 0.42, 0.62), "blocks"), ("fish", 1.95, 0.54, 0.064, (0.96, 0.72, 0.16), (0.16, 0.18, 0.22), "rails")),
]


# --- Rescue jet ski and its trailer ----------------------------------------------------------------------
JETSKI_KEEL_Y = 0.39    # keel above the road
JETSKI_STERN_Z = -1.17  # stern relative to the trailer centre (bow points down the hill)
JETSKI_LEN = 3.12
# material slots of build_surf_vans_and_ramp_carpentry
_M_PAINT, _M_VINYL, _M_STEEL, _M_GLASS, _M_RUBBER, _M_CHROME, _M_RED = 7, 8, 2, 4, 5, 6, 15


def _lerp(a, b, t):
    return a + (b - a) * t


def _jet_ski():
    """Three-seat rescue PWC: x across, y above the keel, z from the stern (0) to the bow (JETSKI_LEN)."""
    sc = _Sculpt()
    orange, white, black = (0.95, 0.33, 0.05), (0.93, 0.93, 0.91), (0.07, 0.07, 0.08)
    grey, yellow = (0.20, 0.21, 0.23), (0.97, 0.78, 0.10)
    ln = JETSKI_LEN

    def beam(u):  # half beam at the gunwale
        w = _lerp(0.52, 0.575, float(smooth3(u / 0.35)))
        return max(0.035, w * max(0.0, 1.0 - max(0.0, (u - 0.52) / 0.48) ** 2.9) ** 0.62)

    def y_keel(u):
        return 0.52 * max(0.0, (u - 0.60) / 0.40) ** 2.8

    def y_gun(u):
        return 0.36 + 0.05 * u + 0.25 * max(0.0, (u - 0.45) / 0.55) ** 1.6

    def y_chine(u):
        return min(0.15 + 0.38 * max(0.0, (u - 0.42) / 0.58) ** 1.7, y_gun(u) - 0.05)

    us = [0.0, 0.03, 0.08, 0.13, 0.17, 0.21, 0.27, 0.34, 0.41, 0.48, 0.54, 0.58, 0.62, 0.66, 0.71, 0.76, 0.81, 0.86, 0.90, 0.935, 0.965, 0.985, 1.0]

    def hull_side(u, v):  # v = 0 chine .. 1 gunwale
        bc = beam(u) * _lerp(0.86, 0.50, max(0.0, (u - 0.5) / 0.5))
        return Vector((_lerp(bc + 0.012, beam(u), v ** 0.8), _lerp(y_chine(u) + 0.018, y_gun(u), v), u * ln))

    rings = []
    for u in us:
        bc = beam(u) * _lerp(0.86, 0.50, max(0.0, (u - 0.5) / 0.5))
        yk, yc = y_keel(u), y_chine(u)
        half = [(bc * 0.52, _lerp(yk, yc, 0.42)), (bc * 0.55, _lerp(yk, yc, 0.42) + 0.022), (bc, yc)]
        half += [tuple(hull_side(u, v)[:2]) for v in (0.0, 0.30, 0.52, 0.72, 1.0)]
        # deck, from the gunwale to the middle
        b, yg = beam(u), y_gun(u)
        yh = 0.83 - 0.03 * float(smooth3((u - 0.62) / 0.2)) - 0.09 * max(0.0, (u - 0.80) / 0.20) ** 2.2  # hood line
        rear = [(b * f, yg + dy) for f, dy in ((0.93, 0.03), (0.84, 0.035), (0.76, 0.012), (0.46, 0.010), (0.34, 0.012), (0.24, 0.014))] + [(0.0, yg + 0.015)]
        mid = [(b - 0.03, yg + 0.05), (b - 0.09, yg + 0.05), (b - 0.125, 0.245), (0.245, 0.245), (0.205, 0.42), (0.17, 0.58), (0.0, 0.60)]
        front = [(b * f, yg + (yh - yg) * (1.0 - f ** 2.4) ** 0.8) for f in (0.94, 0.84, 0.70, 0.52, 0.36, 0.18, 0.0)]
        k_mid = float(smooth3((u - 0.12) / 0.06))
        k_fr = float(smooth3((u - 0.55) / 0.10))
        for r_p, m_p, f_p in zip(rear, mid, front):
            half.append(tuple(_lerp(_lerp(r_p[q], m_p[q], k_mid), f_p[q], k_fr) for q in (0, 1)))
        ring = [(0.0, yk, u * ln)] + [(x, y, u * ln) for x, y in half]
        ring += [(-x, y, u * ln) for x, y in half[:-1][::-1]]
        rings.append(ring)
    nr = len(rings[0])

    def hull_col(i, j):
        jj = min(j, nr - 1 - j)  # mirrored face index: 0-2 bottom, 3 chine, 4-7 side, 8.. deck
        u = 0.5 * (us[i] + us[i + 1])
        if jj <= 3:
            return white
        if jj <= 7:
            return (black if jj == 4 else white if jj == 5 else orange)
        if u < 0.56 and jj >= 10:
            return grey if jj <= 11 or u < 0.15 else black  # footwells and rear platform mats
        return orange
    sc.loft(rings, hull_col, _M_PAINT)

    # Rubber bumper along the gunwale, stern to stern around the bow
    path = [(beam(u) + 0.006, y_gun(u) + 0.004, u * ln) for u in us]
    sc.tube(path + [(-x, y, z) for x, y, z in path[::-1]], 0.026, black, _M_RUBBER, seg=6)
    sc.tube([(-beam(0) + 0.02, y_gun(0), 0.0), (beam(0) - 0.02, y_gun(0), 0.0)], 0.026, black, _M_RUBBER, seg=6)

    # Raised hood panel with a black vent on each side
    hz = np.linspace(1.86, 2.96, 12)
    rings = []
    for q, z in enumerate(hz):
        t = q / (len(hz) - 1)
        u = z / ln
        yh = 0.83 - 0.03 * float(smooth3((u - 0.62) / 0.2)) - 0.09 * max(0.0, (u - 0.80) / 0.20) ** 2.2
        w = _lerp(0.30, 0.09, t ** 1.6)
        h = 0.055 * math.sin(math.pi * min(1.0, 0.18 + 0.80 * t)) ** 0.7
        top = [(f * w, yh + h * (1.0 - abs(f) ** 3) - 0.10 * abs(f) ** 2 * w / 0.30, z) for f in (-1.0, -0.72, -0.34, 0.0, 0.34, 0.72, 1.0)]
        rings.append(top + [(w * 0.8, yh - 0.16, z), (-w * 0.8, yh - 0.16, z)])
    sc.loft(rings, lambda i, j: yellow if j in (2, 3) else white if j in (1, 4) else black if j in (0, 5) and 2 <= i <= 5 else orange, _M_PAINT)

    # Stepped saddle: rear seat higher, narrow where the rider's knees are
    rings = []
    sz = np.linspace(0.36, 1.74, 19)
    for z in sz:
        top = 0.865 - 0.095 * float(smooth3((z - 0.88) / 0.14)) + 0.07 * float(smooth3((z - 1.42) / 0.30))
        end = max(0.0, 1.0 - max(0.0, (0.48 - z) / 0.12) ** 2) ** 0.5
        w = _lerp(0.215, 0.135, float(smooth3((z - 0.55) / 0.95)))
        top = 0.56 + (top - 0.56) * (0.35 + 0.65 * end)
        half = [(w + 0.035, 0.50), (w + 0.03, 0.62), (w + 0.012, top - 0.085), (w - 0.025, top - 0.028), (w - 0.085, top - 0.004)]
        rings.append([(x, y, z) for x, y in half] + [(0.0, top, z)] + [(-x, y, z) for x, y in half[::-1]])

    def seat_col(i, j):
        jj = min(j, 9 - j)
        z = 0.5 * (sz[i] + sz[i + 1])
        if jj == 0:
            return orange
        if jj == 2 or 0.92 < z < 0.99:
            return yellow
        return black
    sc.loft(rings, seat_col, _M_VINYL)

    # Dash pod, instrument, windscreen, handlebar with grips
    sc.pod((0.0, 0.80, 1.88), (0.36, 0.30, 0.46), black, _M_VINYL, n=14, m=8, rx=0.35, power=0.75)
    sc.box((0.0, 0.915, 1.80), (0.17, 0.02, 0.10), (0.35, 0.62, 0.70), _M_GLASS, rx=0.9)
    rings = []
    for q in range(6):
        t = q / 5.0
        y, z, w = 0.82 + 0.185 * t, 2.10 - 0.17 * t, 0.235 - 0.075 * t ** 2
        arc = [(w * math.sin(a), y, z - 0.10 * (1.0 - math.cos(a))) for a in np.linspace(-1.25, 1.25, 9)]
        rings.append(arc + [(x * 0.96, y, zz - 0.012) for x, y, zz in arc[::-1]])
    sc.loft(rings, (0.1, 0.1, 0.1), _M_GLASS)
    sc.tube([(0.0, 0.86, 1.80), (0.0, 0.965, 1.70)], [0.05, 0.035], black, _M_RUBBER, seg=8)
    sc.tube([(-0.36, 0.975, 1.56), (-0.20, 0.985, 1.64), (-0.09, 0.965, 1.70), (0.09, 0.965, 1.70), (0.20, 0.985, 1.64), (0.36, 0.975, 1.56)], 0.014, grey, _M_STEEL, seg=8)
    sc.pod((0.0, 0.975, 1.69), (0.17, 0.05, 0.10), black, _M_VINYL, n=8, m=5)
    for sg in (-1, 1):
        sc.tube([(sg * 0.255, 0.982, 1.612), (sg * 0.385, 0.973, 1.547)], 0.021, black, _M_RUBBER, seg=8)
        sc.tube([(sg * 0.24, 0.985, 1.645), (sg * 0.32, 0.968, 1.66), (sg * 0.37, 0.962, 1.625)], 0.007, grey, _M_STEEL, seg=5)
        # Mirrors on short arms beside the hood
        sc.tube([(sg * 0.24, 0.78, 2.06), (sg * 0.345, 0.875, 2.02)], 0.018, black, _M_RUBBER, seg=6)
        sc.pod((sg * 0.375, 0.90, 2.02), (0.17, 0.105, 0.09), orange, _M_PAINT, n=10, m=6, power=0.8)
        sc.box((sg * 0.375, 0.90, 1.972), (0.135, 0.075, 0.012), (0.8, 0.8, 0.8), _M_CHROME, bevel=0.005)
        # Sponson on the hull side, footrest wedge, hull lettering
        sc.box((sg * (beam(0.14) * 0.92 + 0.03), 0.215, 0.46), (0.05, 0.05, 0.78), black, _M_RUBBER, bevel=0.02)
        for body, size, uc, v0 in (("RESGATE", 0.115, 0.375, 0.55), ("PT-07", 0.085, 0.645, 0.62)):
            def on_hull(a, b, sg=sg, uc=uc, v0=v0):
                u = uc + sg * a / ln * -1.0
                span = y_gun(u) - y_chine(u) - 0.018
                p = hull_side(u, min(0.95, v0 + b / span))
                return (sg * (p.x + 0.005), p.y, p.z)
            sc.text(body, size, on_hull, white if body == "RESGATE" else black, _M_PAINT)
    # Rear deck: grab rail behind the seat, boarding step, tow eye, jet nozzle with steering bucket
    sc.tube([(-0.15, 0.56, 0.37), (-0.155, 0.78, 0.33), (-0.10, 0.835, 0.30), (0.10, 0.835, 0.30), (0.155, 0.78, 0.33), (0.15, 0.56, 0.37)], 0.016, black, _M_RUBBER, seg=6)
    sc.tube([(-0.17, 0.26, 0.02), (-0.17, 0.07, -0.06), (0.17, 0.07, -0.06), (0.17, 0.26, 0.02)], 0.013, grey, _M_STEEL, seg=6)
    sc.tube([(0.0, 0.17, 0.10), (0.0, 0.17, -0.03), (0.0, 0.17, -0.12)], [0.105, 0.09, 0.066], black, _M_RUBBER, seg=14)
    sc.tube([(0.0, 0.17, -0.121), (0.0, 0.17, -0.126)], 0.050, (0.55, 0.56, 0.58), _M_STEEL, seg=12)
    # Bow eye
    sc.tube([(0.0, 0.47, 3.04), (0.0, 0.44, 3.10), (0.0, 0.50, 3.13)], 0.010, grey, _M_STEEL, seg=5)
    return sc


def _boat_trailer():
    """Galvanised single-axle trailer, bunks under the hull, rescue sled on the tail: y = 0 is the road."""
    sc = _Sculpt()
    galv, black, red = (0.9, 0.9, 0.9), (0.07, 0.07, 0.08), (0.8, 0.05, 0.04)
    for sg in (-1, 1):
        sc.tube([(sg * 0.47, 0.30, -2.22), (sg * 0.47, 0.30, 0.95), (sg * 0.34, 0.31, 1.50), (sg * 0.05, 0.33, 2.15)], 0.030, galv, _M_STEEL, seg=8)
        # Carpeted bunk touching the V of the hull
        sc.box((sg * 0.29, 0.415, -0.42), (0.10, 0.075, 2.55), (0.12, 0.12, 0.13), _M_VINYL, bevel=0.015)
        for z in (-1.45, -0.15, 0.70):
            sc.tube([(sg * 0.29, 0.30, z), (sg * 0.29, 0.39, z)], 0.018, galv, _M_STEEL, seg=6)
        # Wheel, hub, curved mudguard with stays
        sc.wheel((sg * 0.80, 0.275, -0.15), 0.275, 0.165, (0.05, 0.05, 0.055), _M_RUBBER, galv, _M_CHROME)
        rings = []
        for k in range(13):
            a = math.radians(-82.0 + 164.0 * k / 12.0)
            ca, sa = math.cos(a), math.sin(a)
            rings.append([(sg * x, 0.275 + r * ca, -0.15 + r * sa) for x, r in ((0.70, 0.325), (0.905, 0.325), (0.918, 0.312), (0.905, 0.337), (0.70, 0.337))])
        sc.loft(rings, galv, _M_STEEL)
        sc.tube([(sg * 0.47, 0.31, -0.15), (sg * 0.58, 0.46, -0.15), (sg * 0.71, 0.585, -0.15)], 0.014, galv, _M_STEEL, seg=6)
        # Lights
        sc.box((sg * 0.62, 0.33, -2.26), (0.20, 0.10, 0.045), black, _M_RUBBER, bevel=0.012)
        sc.box((sg * 0.62, 0.33, -2.287), (0.17, 0.07, 0.015), (1.0, 1.0, 1.0), _M_RED)
    for z in (-2.22, -1.45, -0.15, 0.70):
        sc.tube([(-0.47, 0.30, z), (0.47, 0.30, z)], 0.026, galv, _M_STEEL, seg=8)
    sc.tube([(-0.72, 0.31, -2.24), (0.72, 0.31, -2.24)], 0.020, galv, _M_STEEL, seg=6)
    sc.tube([(-0.78, 0.275, -0.15), (0.78, 0.275, -0.15)], 0.028, galv, _M_STEEL, seg=8)
    sc.box((0.0, 0.33, -2.28), (0.36, 0.09, 0.012), (0.95, 0.95, 0.93), _M_PAINT)
    # Tongue, coupler, jockey wheel
    sc.tube([(0.0, 0.33, 0.70), (0.0, 0.34, 2.62)], 0.036, galv, _M_STEEL, seg=8)
    sc.pod((0.0, 0.35, 2.66), (0.10, 0.10, 0.24), black, _M_RUBBER, n=8, m=5)
    sc.tube([(0.09, 0.62, 2.36), (0.09, 0.10, 2.36)], 0.022, galv, _M_STEEL, seg=8)
    sc.wheel((0.09, 0.085, 2.36), 0.085, 0.05, (0.05, 0.05, 0.055), _M_RUBBER, galv, _M_CHROME, seg=12)
    # Winch post with bow roller, strap to the bow eye
    sc.tube([(0.0, 0.34, 2.16), (0.0, 0.86, 2.08)], 0.030, galv, _M_STEEL, seg=8)
    sc.tube([(-0.07, 0.80, 2.045), (0.07, 0.80, 2.045)], 0.040, black, _M_RUBBER, seg=10)
    sc.pod((0.0, 0.90, 2.10), (0.12, 0.11, 0.12), red, _M_PAINT, n=10, m=6)
    sc.tube([(0.06, 0.90, 2.10), (0.12, 0.90, 2.10), (0.12, 0.98, 2.13)], 0.008, galv, _M_STEEL, seg=5)
    sc.box((0.0, 0.885, 2.02), (0.045, 0.006, 0.14), yellow_strap, _M_VINYL, rx=0.1)
    # Tie-down over the stern platform
    y_d = JETSKI_KEEL_Y + 0.40
    strap = [(-0.47, 0.32), (-0.55, 0.62), (-0.555, y_d - 0.02), (-0.50, y_d + 0.025), (0.0, y_d + 0.012), (0.50, y_d + 0.025), (0.555, y_d - 0.02), (0.55, 0.62), (0.47, 0.32)]
    sc.loft([[(x, y, -0.96 - q) for q in (0.0, 0.05)] + [(x * 0.985, y - 0.008, -0.96 - q) for q in (0.05, 0.0)] for x, y in strap], yellow_strap, _M_VINYL, smooth=False)
    # Rescue sled: flat foam mat with rope handles, its front on the ski's stern platform
    rings = []
    zs = [-2.36, -2.33, -2.26, -2.05, -1.75, -1.45, -1.20, -1.10, -1.04, -1.01]
    for z in zs:
        t = (z - zs[0]) / (zs[-1] - zs[0])
        w = 0.40 * (1.0 - 0.55 * max(0.0, (0.10 - t) / 0.10) ** 2 - 0.45 * max(0.0, (t - 0.88) / 0.12) ** 2)
        y = 0.80 + 0.05 * max(0.0, (0.15 - t) / 0.15) ** 2
        rings.append([(w, y - 0.015, z), (w * 0.98, y + 0.03, z), (w * 0.62, y + 0.042, z), (w * 0.12, y + 0.042, z), (-w * 0.12, y + 0.042, z), (-w * 0.62, y + 0.042, z), (-w * 0.98, y + 0.03, z), (-w, y - 0.015, z), (-w * 0.9, y - 0.035, z), (w * 0.9, y - 0.035, z)])
    sc.loft(rings, lambda i, j: (0.10, 0.10, 0.11) if j in (7, 8, 9, 0, 6) else (0.93, 0.30, 0.06) if j == 3 else yellow_strap, _M_VINYL)
    for sg in (-1, 1):
        for z in (-2.10, -1.72, -1.34):
            sc.tube([(sg * 0.33, 0.835, z - 0.09), (sg * 0.36, 0.885, z - 0.05), (sg * 0.36, 0.885, z + 0.05), (sg * 0.33, 0.835, z + 0.09)], 0.011, black, _M_RUBBER, seg=5)
        # Stand that carries the sled behind the ski
        sc.tube([(sg * 0.30, 0.30, -2.18), (sg * 0.30, 0.775, -2.10)], 0.018, galv, _M_STEEL, seg=6)
    sc.tube([(-0.34, 0.775, -2.10), (0.34, 0.775, -2.10)], 0.018, galv, _M_STEEL, seg=6)
    return sc


yellow_strap = (0.95, 0.70, 0.08)


def _add_detailed_wheel(bm, wx, wy, wz, tire_mat_idx, rim_mat_idx, side_sign):
    """Build a true lathe-revolved rounded automotive tire + deep metallic dish rim, 5 spokes & chrome hubcap."""
    n_seg = 20
    hw = 0.125
    r_rim, r_mid, r_out = 0.215, 0.315, 0.370
    tire_prof = [
        (-hw * 0.85, r_rim),
        (-hw * 1.03, r_mid),
        (-hw * 0.86, r_out - 0.014),
        (-hw * 0.56, r_out),
        ( hw * 0.56, r_out),
        ( hw * 0.86, r_out - 0.014),
        ( hw * 1.03, r_mid),
        ( hw * 0.85, r_rim),
    ]
    rings = []
    for i in range(n_seg):
        ang = (i / float(n_seg)) * math.tau
        ca, sa = math.cos(ang), math.sin(ang)
        rings.append([bm.verts.new(_to_blender(wx + lx, wy + rr * ca, wz + rr * sa)) for lx, rr in tire_prof])
    np_t = len(tire_prof)
    for i in range(n_seg):
        inext = (i + 1) % n_seg
        for j in range(np_t):
            jn = (j + 1) % np_t
            f = bm.faces.new((rings[i][j], rings[inext][j], rings[inext][jn], rings[i][jn]))
            f.material_index = tire_mat_idx
            f.smooth = True

    # Deep metallic dish rim barrel + 5 spokes + raised chrome center hubcap
    rmat = Matrix.Translation(Vector(_to_blender(wx + side_sign * 0.04, wy, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
    res_r = bmesh.ops.create_cone(bm, cap_ends=True, segments=18, radius1=r_rim + 0.008, radius2=r_rim + 0.008, depth=hw * 1.35, matrix=rmat)
    vset_r = set(res_r["verts"])
    for f in bm.faces:
        if all(v in vset_r for v in f.verts):
            f.material_index = rim_mat_idx
            f.smooth = True

    hmat = Matrix.Translation(Vector(_to_blender(wx + side_sign * 0.132, wy, wz))) @ Matrix.Rotation(math.pi * 0.5, 4, "Y")
    res_h = bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.095, radius2=0.072, depth=0.045, matrix=hmat)
    vset_h = set(res_h["verts"])
    for f in bm.faces:
        if all(v in vset_h for v in f.verts):
            f.material_index = rim_mat_idx
            f.smooth = True


def _apply_vehicle_livery_uvs(veh_bm, uv_l, col_l, tint_rgba, z_min=-2.40, z_max=2.45, y_min=0.32, y_max=2.04):
    """
    Box-project clean [0..1]x[0..1] automotive livery UVs onto vehicle body panels in local Blender coords
    (bx=local_x, by=-local_z, bz=local_y) so rust streaks hug the rocker panels (v~0..0.25) and retro
    surf/skate stickers wrap crisply across side doors & the rear hatch!
    """
    veh_bm.normal_update()
    z_span = max(z_max - z_min, 1.0)
    y_span = max(y_max - y_min, 0.5)
    for f in veh_bm.faces:
        nrm = f.normal
        # Only tint weathered shared-livery body panels (mat_idx 11, 12, 18); keep hero & trim white!
        use_tint = f.material_index in (11, 12, 18)
        c_val = tint_rgba if use_tint else (1.0, 1.0, 1.0, 1.0)
        for loop in f.loops:
            co = loop.vert.co
            lx, ly, lz = co.x, co.z, -co.y
            v_uv = max(0.0, min(1.0, (ly - y_min) / y_span))
            if abs(nrm.x) >= abs(nrm.y) and abs(nrm.x) >= abs(nrm.z):
                # Left / right side body panels
                u_uv = max(0.0, min(1.0, (lz - z_min) / z_span))
            elif abs(nrm.y) >= abs(nrm.z):
                # Front fascia / rear hatch
                u_uv = max(0.0, min(1.0, (lx + 1.05) / 2.10))
            else:
                # Roof / horizontal hood
                u_uv = max(0.0, min(1.0, (lx + 1.05) / 2.10))
                v_uv = max(0.0, min(1.0, (lz - z_min) / z_span))
            loop[uv_l].uv = (u_uv, v_uv)
            loop[col_l] = c_val


def build_surf_vans_and_ramp_carpentry(mats):
    """
    mats: [0:wood, 1:dark_timber, 2:steel, 3:van_cream, 4:glass, 5:tire_trim, 6:chrome,
           7:board_paint, 8:vinyl, 9:board_paint, 10:van_body_0, 11:van_body_1, 12:van_body_2,
           13:headlight, 14:amber_light, 15:taillight_red, 16:plate_white, 17:bumper_grey]
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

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
        pitch_z0 = math.atan2(float(evaluate_road_base_y(z0 - 0.5)) - float(evaluate_road_base_y(z0 + 0.5)), 1.0)
        pitch_z1 = math.atan2(float(evaluate_road_base_y(z1 - 0.5)) - float(evaluate_road_base_y(z1 + 0.5)), 1.0)

        # Crisp Watertight 3D Skatepark Carpentry Funbox (ZERO convex pillow curve, ZERO grey shoulder bulge!):
        # 4 profile stations along Z: entry (z0), top front lip (z_top0), top rear lip (z_top1), exit (z1)
        # (extra stations in between: the hill is not a straight line under the ramp)
        fb_z = []
        for za_f, zb_f in ((z0, z_top0), (z_top0, z_top1), (z_top1, z1)):
            n_f = max(1, int(math.ceil((zb_f - za_f) / 0.75)))
            fb_z += [za_f + (zb_f - za_f) * k / n_f for k in range(n_f)]
        fb_z.append(z1)
        fb_prof = [
            (pz, float(evaluate_road_base_y(pz)) + rh * min(1.0, (pz - z0) / (z_top0 - z0), (z1 - pz) / (z1 - z_top1)))
            for pz in fb_z
        ]
        l_top = [bm.verts.new(_to_blender(x0, py, pz)) for pz, py in fb_prof]
        r_top = [bm.verts.new(_to_blender(x1, py, pz)) for pz, py in fb_prof]
        l_bot0 = bm.verts.new(_to_blender(x0, y_z0 - 0.08, z0))
        l_bot1 = bm.verts.new(_to_blender(x0, y_z1 - 0.08, z1))
        r_bot0 = bm.verts.new(_to_blender(x1, y_z0 - 0.08, z0))
        r_bot1 = bm.verts.new(_to_blender(x1, y_z1 - 0.08, z1))

        # 3 crisp flat planar riding faces: entry bank wedge, flat top deck, exit bank wedge (birch wood, mat_idx=0)
        for k in range(len(fb_prof) - 1):
            f_ride = bm.faces.new((l_top[k], l_top[k + 1], r_top[k + 1], r_top[k]))
            f_ride.material_index = 0
            f_ride.smooth = False
            for loop in f_ride.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * 0.42, -co.y * 0.28)

        # Crisp vertical dark-framed plywood side walls capping BOTH X sides (x0 and x1) cleanly down to flat asphalt!
        f_side_l = bm.faces.new([l_bot0] + l_top + [l_bot1])
        f_side_l.material_index = 1
        f_side_l.smooth = False
        f_side_r = bm.faces.new([r_bot1] + r_top[::-1] + [r_bot0])
        f_side_r.material_index = 1
        f_side_r.smooth = False

        # Watertight bottom cap so recalc_face_normals guarantees 100% outward normals
        f_bot_fb = bm.faces.new((l_bot0, l_bot1, r_bot1, r_bot0))
        f_bot_fb.material_index = 1
        f_bot_fb.smooth = False

        # Flush galvanized steel entry/exit threshold plates & anchored steel deck coping bars!
        _add_box(bm, (xc, y_z0 + 0.012, z0 + 0.14), (w + 0.02, 0.022, 0.30), rot_euler=(pitch_z0, 0.0, 0.0), mat_idx=2)
        _add_box(bm, (xc, y_z1 + 0.012, z1 - 0.14), (w + 0.02, 0.022, 0.30), rot_euler=(pitch_z1, 0.0, 0.0), mat_idx=2)
        _add_cable_segment(bm, (x0 - 0.02, y_t0 + rh + 0.018, z_top0), (x1 + 0.02, y_t0 + rh + 0.018, z_top0), radius=0.042, mat_idx=2)
        _add_cable_segment(bm, (x0 - 0.02, y_t1 + rh + 0.018, z_top1), (x1 + 0.02, y_t1 + rh + 0.018, z_top1), radius=0.042, mat_idx=2)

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
        van_uv = van_bm.loops.layers.uv.new("UVMap")
        van_col = van_bm.loops.layers.color.new("Col")

        # 1. Sculpted Chamfered Lower Body Hull (rounded rocker sill, mid-body crease, nose & tail bevels)
        lower_prof = [
            (0.32, -2.18),
            (0.32, 2.16),
            (0.42, 2.36),
            (0.56, 2.44),
            (0.92, 2.45),   # rounded front nose
            (1.14, 2.38),   # chamfered cowl edge
            (1.19, 2.32),   # beltline front
            (1.19, -2.32),  # rear beltline
            (0.98, -2.37),  # rear hatch taper
            (0.46, -2.35),
        ]
        _add_extruded_van_section(
            van_bm,
            lower_prof,
            lambda ly, lz: 0.93 if ly < 0.44 else (0.98 if abs(lz) > 2.22 else (1.03 if ly < 0.96 else 1.01)),
            mat_idx=van_mat_idx,
            smooth=True,
            bevel_offset=0.068,
        )

        # 2. Sculpted Upper Cabin with Sloped Front Windshield & Rounded Roof Crown (y = 1.19 .. 2.04)
        upper_prof = [
            (1.19, -2.31),
            (1.19, 2.31),   # base of windshield
            (1.31, 2.16),   # short sloped VW nose/cowl
            (1.88, 1.70),   # top of sloped windshield (~37 deg rake!)
            (1.99, 1.50),   # rounded front roof brow
            (2.04, 1.24),   # crowned camper roof front
            (2.04, -1.82),  # crowned camper roof rear
            (1.98, -2.08),  # rounded rear roof brow
            (1.86, -2.23),  # rear hatch upper slope
        ]
        def _upper_half_w(ly, lz):
            # Realistic automotive tumblehome + subtle roof-edge bevel
            t_h = max(0.0, min(1.0, (ly - 1.19) / 0.85))
            base_w = 1.01 - 0.14 * (t_h ** 1.25) - (0.04 if ly > 1.97 else 0.0)
            end_taper = 0.04 if abs(lz) > 2.04 else 0.0
            return base_w - end_taper

        _add_extruded_van_section(van_bm, upper_prof, _upper_half_w, mat_idx=upper_mat_idx, smooth=True, bevel_offset=0.072)

        # Subtle chrome/black two-tone beltline trim molding + rocker rub strip
        _add_box(van_bm, (0.0, 1.19, 0.0), (2.06, 0.045, 4.68), mat_idx=6)

        # 3. Sloped Recessed Front Windshield + Dual Windshield Wipers!
        ws_ang = -math.atan2(2.16 - 1.70, 1.88 - 1.31)
        _add_box(van_bm, (0.0, 1.59, 1.95), (1.76, 0.70, 0.055), rot_euler=(ws_ang, 0.0, 0.0), mat_idx=5)
        _add_box(van_bm, (0.0, 1.59, 1.965), (1.66, 0.61, 0.055), rot_euler=(ws_ang, 0.0, 0.0), mat_idx=4)
        # Dual black windshield wiper blades resting at the cowl base
        for wx_w in (-0.38, 0.34):
            _add_box(van_bm, (wx_w, 1.33, 2.15), (0.52, 0.022, 0.022), rot_euler=(ws_ang, 0.0, 0.14), mat_idx=5)

        # 4. Side Cab & Camper Windows with Crisp A/B/C/D Pillars, Fuel Cap & Black Rubber Trim
        side_windows = [
            (1.36, 0.88),   # Front cab door window
            (0.14, 1.24),   # Mid sliding-door camper window
            (-1.38, 1.30),  # Rear camper quarter window
        ]
        for side_s in (-1, 1):
            tumble_ang = -side_s * 0.14
            for wz_c, w_len in side_windows:
                _add_box(van_bm, (side_s * 0.945, 1.56, wz_c), (0.045, 0.56, w_len + 0.06), rot_euler=(0.0, 0.0, tumble_ang), mat_idx=5)
                _add_box(van_bm, (side_s * 0.955, 1.56, wz_c), (0.040, 0.48, w_len - 0.02), rot_euler=(0.0, 0.0, tumble_ang), mat_idx=4)
            # Door handles, sliding door rail groove, and lower rocker trim
            _add_box(van_bm, (side_s * 1.035, 1.04, 0.96), (0.04, 0.055, 0.16), mat_idx=5)
            _add_box(van_bm, (side_s * 1.035, 1.04, -0.42), (0.04, 0.055, 0.16), mat_idx=5)
            _add_box(van_bm, (side_s * 1.030, 0.96, -1.35), (0.025, 0.032, 1.55), mat_idx=5)
            # Angled twin-stalk side-view wing mirrors
            _add_box(van_bm, (side_s * 1.09, 1.25, 1.72), (0.18, 0.028, 0.028), mat_idx=5)
            _add_box(van_bm, (side_s * 1.09, 1.40, 1.72), (0.16, 0.028, 0.028), mat_idx=5)
            _add_box(van_bm, (side_s * 1.19, 1.33, 1.70), (0.065, 0.25, 0.14), rot_euler=(0.0, side_s * 0.18, 0.0), mat_idx=5)
        # Round fuel filler cap on right side + rear steel exhaust tailpipe
        _add_box(van_bm, (1.032, 0.82, 0.62), (0.02, 0.14, 0.14), mat_idx=5)
        _add_box(van_bm, (-0.58, 0.28, -2.42), (0.065, 0.065, 0.28), mat_idx=6)

        # Rear Hatch Window + Rear Wiper + Rear Hatch Handle
        _add_box(van_bm, (0.0, 1.56, -2.27), (1.58, 0.54, 0.06), rot_euler=(0.14, 0.0, 0.0), mat_idx=5)
        _add_box(van_bm, (0.0, 1.56, -2.285), (1.48, 0.46, 0.06), rot_euler=(0.14, 0.0, 0.0), mat_idx=4)
        _add_box(van_bm, (0.12, 1.34, -2.33), (0.44, 0.022, 0.022), rot_euler=(0.14, 0.0, -0.08), mat_idx=5)
        _add_box(van_bm, (0.0, 1.06, -2.375), (0.28, 0.045, 0.04), mat_idx=5)

        # 5. Front Fascia: Matte-Black Slat Radiator Grille, Chrome Badge, Recessed Headlight Bezels & Multi-Segment Taillights
        _add_box(van_bm, (0.0, 0.88, 2.44), (1.16, 0.28, 0.06), mat_idx=5)
        for gy in (0.81, 0.88, 0.95):
            _add_box(van_bm, (0.0, gy, 2.465), (1.08, 0.022, 0.025), mat_idx=17)
        bmat = Matrix.Translation(Vector(_to_blender(0.0, 0.92, 2.47))) @ Matrix.Rotation(math.pi * 0.5, 4, "X")
        res_b = bmesh.ops.create_cone(van_bm, cap_ends=True, segments=14, radius1=0.095, radius2=0.095, depth=0.035, matrix=bmat)
        for f in van_bm.faces:
            if all(v in set(res_b["verts"]) for v in f.verts):
                f.material_index = 6

        for hx in (-1, 1):
            # Dark recessed headlight housing bezel + bright glass lens + amber corner turn signal
            _add_box(van_bm, (hx * 0.72, 0.88, 2.435), (0.44, 0.27, 0.05), mat_idx=5)
            _add_box(van_bm, (hx * 0.68, 0.88, 2.452), (0.28, 0.21, 0.04), mat_idx=13)
            _add_box(van_bm, (hx * 0.89, 0.88, 2.438), (0.11, 0.20, 0.05), mat_idx=14)
            # Multi-segment rear taillight cluster (dark housing + red brake + amber turn + white reverse!)
            _add_box(van_bm, (hx * 0.84, 0.86, -2.365), (0.26, 0.48, 0.05), mat_idx=5)
            _add_box(van_bm, (hx * 0.84, 0.76, -2.382), (0.21, 0.22, 0.04), mat_idx=15)
            _add_box(van_bm, (hx * 0.84, 0.95, -2.382), (0.21, 0.11, 0.04), mat_idx=14)
            _add_box(van_bm, (hx * 0.84, 1.04, -2.382), (0.21, 0.07, 0.04), mat_idx=16)

        # Sculpted wrap-around bumpers with end-caps + European white license plates
        _add_box(van_bm, (0.0, 0.42, 2.45), (2.10, 0.20, 0.18), mat_idx=17)
        _add_box(van_bm, (0.0, 0.42, -2.41), (2.10, 0.20, 0.18), mat_idx=17)
        for ex in (-1, 1):
            _add_box(van_bm, (ex * 1.03, 0.42, 2.34), (0.08, 0.20, 0.28), mat_idx=5)
            _add_box(van_bm, (ex * 1.03, 0.42, -2.30), (0.08, 0.20, 0.28), mat_idx=5)
        _add_box(van_bm, (0.0, 0.44, 2.545), (0.52, 0.12, 0.02), mat_idx=16)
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

        # Black surf-rack tie-down straps wrapping over the boards at front & rear crossbars
        for rz in (-0.85, 0.65):
            for bx in (-0.34, 0.34):
                _add_box(van_bm, (bx, rack_y + 0.098, rz), (0.56, 0.008, 0.035), mat_idx=5)

        # Apply crisp automotive livery UVs & vertex tint in local coordinates BEFORE world transform!
        _apply_vehicle_livery_uvs(van_bm, van_uv, van_col, spec["van_color"], z_min=-2.40, z_max=2.45, y_min=0.32, y_max=2.04)

        # Surfboards: two strapped deck-down on the roof rack (fins up), a quiver leaning on the road side
        for bx, z0, b_spec in ((-0.34, -1.42, ROOF_BOARDS[idx][0]), (0.34, -1.20, ROOF_BOARDS[idx][1])):
            r_sc = _board_mesh(*b_spec)
            y_lift = rack_y + 0.018 + max(p[1] for p in r_sc.v if 0.25 < p[2] / b_spec[1] < 0.75)
            r_sc.emit(van_bm, lambda p, bx=bx, z0=z0, y_lift=y_lift: (bx - p[0], y_lift - p[1], z0 + p[2]))
        side_in = -spec["side"]
        van_pitch = math.atan2(float(evaluate_road_base_y(vz - 1.5)) - float(evaluate_road_base_y(vz + 1.5)), 3.0)
        for kind, b_l, b_w, b_t, b_c, b_a, b_d, pad, deck_out, z_foot, roll in QUIVER_SPECS[idx]:
            q_sc = _board_mesh(kind, b_l, b_w, b_t, b_c, b_a, b_d, pad)
            _lean_board_on_van(van_bm, q_sc, side_in, z_foot, 0.20, roll - 0.45 * van_pitch, deck_out)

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
                for src_l, dst_l in zip(f.loops, nf.loops):
                    dst_l[uv_layer].uv = src_l[van_uv].uv
                    dst_l[col_layer] = src_l[van_col]
            except ValueError:
                pass
        van_bm.free()

    # ------------------------------------------------------------------
    # 7 Authentic TRUE CONCAVE Wooden Skate Quarterpipes along Estrada do Farol!
    #   - 16-segment strictly CONCAVE curve h(u) = H * u^2.2 (flat & tangent to road, steepest at coping!)
    #   - Flat horizontal birch top deck behind the steel coping pipe
    #   - Crisp vertical dark-framed plywood side walls & rear wall (ZERO convex S-bump, ZERO pillow taper!)
    # ------------------------------------------------------------------
    n_curve = 16
    for qp in QUARTERPIPE_SPECS:
        side = qp["side"]
        zc = qp["z_center"]
        length = qp["length"]
        qh = qp["h"]
        z0 = zc - 0.5 * length
        z1 = zc + 0.5 * length
        eff_len = z1 - z0

        # Build exact 2D concave profile cross-section at both Z ends (z0 and z1)
        # Profile stations along local outward X: 17 concave ramp points (QP_X_IN -> QP_X_LIP) + rear deck edge (QP_X_BACK)
        prof_x_vals = [QP_X_IN + (QP_X_LIP - QP_X_IN) * (k / float(n_curve)) for k in range(n_curve + 1)]
        prof_h_vals = [qh * ((k / float(n_curve)) ** QP_CONCAVE_EXP) for k in range(n_curve + 1)]
        prof_x_vals.append(QP_X_BACK)
        prof_h_vals.append(qh)

        # Slices along the hill, so the ramp follows the curved road profile
        n_sl = 6
        sl_z = [z0 + eff_len * k / n_sl for k in range(n_sl + 1)]
        sl_y = [float(evaluate_road_base_y(zz)) for zz in sl_z]
        rings = [
            [bm.verts.new(_to_blender(side * sx_v, yy + sh_v, zz)) for sx_v, sh_v in zip(prof_x_vals, prof_h_vals)]
            for zz, yy in zip(sl_z, sl_y)
        ]
        bots = [
            (bm.verts.new(_to_blender(side * QP_X_IN, yy - 0.12, zz)), bm.verts.new(_to_blender(side * QP_X_BACK, yy - 0.12, zz)))
            for zz, yy in zip(sl_z, sl_y)
        ]

        def _quad(a, b, c, d_v, mat_i, smooth_f):
            fq = bm.faces.new((a, b, c, d_v) if side > 0 else (a, d_v, c, b))
            fq.material_index = mat_i
            fq.smooth = smooth_f
            return fq

        for r0, r1, b0, b1 in zip(rings[:-1], rings[1:], bots[:-1], bots[1:]):
            # Riding surface & flat top deck (birch plywood, mat_idx=0)
            for k in range(len(prof_x_vals) - 1):
                f = _quad(r0[k], r1[k], r1[k + 1], r0[k + 1], 0, k < n_curve)
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = (abs(co.x) * 0.42, -co.y * 0.25)
            _quad(r0[-1], r1[-1], b1[1], b0[1], 1, False)  # rear plywood wall
            _quad(b0[0], b0[1], b1[1], b1[0], 1, False)    # bottom
            _quad(b0[0], b1[0], r1[0], r0[0], 1, False)    # low front edge

        # Vertical side walls capping both ends
        f_s0 = bm.faces.new([bots[0][0]] + rings[0] + [bots[0][1]])
        f_s1 = bm.faces.new([bots[-1][1]] + rings[-1][::-1] + [bots[-1][0]])
        for fs in (f_s0, f_s1):
            fs.material_index = 1
            fs.smooth = False

        for k in range(n_sl):
            za_s, zb_s, ya_s, yb_s = sl_z[k], sl_z[k + 1], sl_y[k], sl_y[k + 1]
            zm_s, ym_s, ln_s = 0.5 * (za_s + zb_s), 0.5 * (ya_s + yb_s), math.hypot(zb_s - za_s, yb_s - ya_s)
            pitch_qp = math.atan2(ya_s - yb_s, zb_s - za_s)
            # Steel entry threshold plate, coping pipe and rear safety rails
            _add_box(bm, (side * (QP_X_IN + 0.14), ym_s + 0.012, zm_s), (0.30, 0.022, ln_s + 0.01), rot_euler=(pitch_qp, 0.0, 0.0), mat_idx=2)
            _add_cable_segment(bm, (side * QP_X_LIP, ya_s + qh + 0.028, za_s), (side * QP_X_LIP, yb_s + qh + 0.028, zb_s), radius=0.058, mat_idx=2)
            _add_box(bm, (side * (QP_X_BACK - 0.06), ym_s + qh + 0.94, zm_s), (0.048, 0.048, ln_s), rot_euler=(pitch_qp, 0.0, 0.0), mat_idx=2)
            _add_box(bm, (side * (QP_X_BACK - 0.06), ym_s + qh + 0.50, zm_s), (0.036, 0.036, ln_s), rot_euler=(pitch_qp, 0.0, 0.0), mat_idx=2)
        for k_post in range(4):
            zp = z0 + 0.12 + (eff_len - 0.24) * (k_post / 3.0)
            yp = float(evaluate_road_base_y(zp)) + qh
            _add_box(bm, (side * (QP_X_BACK - 0.06), yp + 0.48, zp), (0.045, 0.96, 0.045), mat_idx=2)

    # ------------------------------------------------------------------
    # Detailed European Surf Pickup / Flatbed Truck Parked RIGHT ON Estrada do Farol
    # with Continuous Rideable Wooden Ramp Planks up the Tailgate, Flatbed & Over the Cab Roof (Führerhaus)!
    # ------------------------------------------------------------------
    tr_x = ROAD_TRUCK_SPEC["x"]
    tr_z = ROAD_TRUCK_SPEC["z"]
    tr_bed_h = ROAD_TRUCK_SPEC["bed_h"]
    tr_cab_h = ROAD_TRUCK_SPEC["cab_h"]
    tr_hw = ROAD_TRUCK_SPEC["half_w"]
    pz0 = ROAD_TRUCK_SPEC["plank_z0"]
    pz1 = ROAD_TRUCK_SPEC["plank_z1"]
    cz0 = ROAD_TRUCK_SPEC["cab_ramp_z0"]
    cz1 = ROAD_TRUCK_SPEC["cab_ramp_z1"]
    cd1 = ROAD_TRUCK_SPEC["cab_deck_z1"]

    tr_y = float(evaluate_road_base_y(tr_z))
    y_tr_fwd = float(evaluate_road_base_y(tr_z + 1.5))
    y_tr_bwd = float(evaluate_road_base_y(tr_z - 1.5))
    tr_pitch = math.atan2(y_tr_bwd - y_tr_fwd, 3.0)

    tr_bm = bmesh.new()
    tr_uv = tr_bm.loops.layers.uv.new("UVMap")
    tr_col = tr_bm.loops.layers.color.new("Col")
    # 1. Steel chassis frame rails & sculpted wrap-around bumpers (local z: -2.65 rear .. +2.75 front nose)
    _add_box(tr_bm, (0.0, 0.52, 0.05), (1.42, 0.24, 5.10), mat_idx=5)
    _add_box(tr_bm, (0.0, 0.44, 2.75), (2.16, 0.20, 0.18), mat_idx=17)  # front bumper
    _add_box(tr_bm, (0.0, 0.42, -2.68), (2.16, 0.18, 0.16), mat_idx=17) # rear bumper
    for ex in (-1, 1):
        _add_box(tr_bm, (ex * 1.04, 0.44, 2.64), (0.08, 0.20, 0.26), mat_idx=5)
        _add_box(tr_bm, (ex * 1.04, 0.42, -2.58), (0.08, 0.18, 0.24), mat_idx=5)
    _add_box(tr_bm, (0.0, 0.46, 2.85), (0.52, 0.12, 0.02), mat_idx=16)  # front plate
    _add_box(tr_bm, (0.0, 0.44, -2.77), (0.52, 0.12, 0.02), mat_idx=16) # rear plate
    _add_box(tr_bm, (-0.56, 0.30, -2.72), (0.065, 0.065, 0.28), mat_idx=6)  # exhaust tailpipe

    # 2. Sculpted Chamfered Two-Tone Coastal Blue & Cream Pickup Cab (Führerhaus, local z: +0.62 .. +2.75)
    cab_lower = [
        (0.40, 0.62),
        (0.40, 2.54),
        (0.52, 2.73),
        (0.96, 2.75),
        (1.16, 2.66),
        (1.22, 2.56),
        (1.22, 0.62),
    ]
    _add_extruded_van_section(tr_bm, cab_lower, lambda ly, lz: 0.96 if ly < 0.54 else (1.01 if lz > 2.55 else 1.05), mat_idx=18, smooth=True, bevel_offset=0.065)
    cab_upper = [
        (1.22, 0.64),
        (1.22, 2.50),
        (1.36, 2.32),
        (1.92, 1.88),
        (2.02, 1.66),
        (2.02, 0.72),
    ]
    _add_extruded_van_section(
        tr_bm,
        cab_upper,
        lambda ly, lz: 1.02 - 0.14 * max(0.0, min(1.0, (ly - 1.22) / 0.80)) - (0.03 if ly > 1.96 else 0.0),
        mat_idx=3,
        smooth=True,
        bevel_offset=0.068,
    )
    # Sloped front windshield + dual windshield wipers + cab side windows + twin-stalk wing mirrors
    ws_ang_tr = -math.atan2(2.32 - 1.88, 1.92 - 1.36)
    _add_box(tr_bm, (0.0, 1.64, 2.10), (1.78, 0.68, 0.055), rot_euler=(ws_ang_tr, 0.0, 0.0), mat_idx=5)
    _add_box(tr_bm, (0.0, 1.64, 2.115), (1.68, 0.58, 0.055), rot_euler=(ws_ang_tr, 0.0, 0.0), mat_idx=4)
    for wx_w in (-0.38, 0.34):
        _add_box(tr_bm, (wx_w, 1.38, 2.30), (0.50, 0.022, 0.022), rot_euler=(ws_ang_tr, 0.0, 0.14), mat_idx=5)
    _add_box(tr_bm, (0.0, 1.62, 0.64), (1.42, 0.46, 0.05), mat_idx=4)  # rear cab window
    for side_s in (-1, 1):
        _add_box(tr_bm, (side_s * 0.96, 1.60, 1.46), (0.045, 0.52, 0.92), rot_euler=(0.0, 0.0, -side_s * 0.14), mat_idx=5)
        _add_box(tr_bm, (side_s * 0.97, 1.60, 1.46), (0.040, 0.44, 0.82), rot_euler=(0.0, 0.0, -side_s * 0.14), mat_idx=4)
        _add_box(tr_bm, (side_s * 1.06, 1.06, 1.15), (0.04, 0.05, 0.16), mat_idx=5)  # door handle
        _add_box(tr_bm, (side_s * 1.12, 1.25, 1.88), (0.18, 0.028, 0.028), mat_idx=5)
        _add_box(tr_bm, (side_s * 1.12, 1.40, 1.88), (0.16, 0.028, 0.028), mat_idx=5)
        _add_box(tr_bm, (side_s * 1.22, 1.33, 1.86), (0.065, 0.25, 0.14), rot_euler=(0.0, side_s * 0.18, 0.0), mat_idx=5)
    # Front slatted grille, chrome emblem, recessed headlight bezels & multi-segment rear taillights
    _add_box(tr_bm, (0.0, 0.90, 2.75), (1.18, 0.28, 0.06), mat_idx=5)
    for gy in (0.83, 0.90, 0.97):
        _add_box(tr_bm, (0.0, gy, 2.775), (1.10, 0.022, 0.025), mat_idx=17)
    for hx in (-1, 1):
        _add_box(tr_bm, (hx * 0.76, 0.90, 2.745), (0.44, 0.26, 0.05), mat_idx=5)
        _add_box(tr_bm, (hx * 0.72, 0.90, 2.762), (0.28, 0.21, 0.04), mat_idx=13)
        _add_box(tr_bm, (hx * 0.93, 0.90, 2.748), (0.11, 0.20, 0.05), mat_idx=14)
        _add_box(tr_bm, (hx * 0.94, 0.72, -2.67), (0.24, 0.34, 0.05), mat_idx=5)
        _add_box(tr_bm, (hx * 0.94, 0.67, -2.688), (0.19, 0.18, 0.04), mat_idx=15)
        _add_box(tr_bm, (hx * 0.94, 0.82, -2.688), (0.19, 0.09, 0.04), mat_idx=14)
    # Heavy-duty tubular steel cab roof rack supporting the overhead wooden launch deck!
    for rx_rack in (-0.82, 0.82):
        _add_box(tr_bm, (rx_rack, 2.04, 1.32), (0.05, 0.06, 1.35), mat_idx=5)
    for rz_rack in (0.78, 1.32, 1.86):
        _add_box(tr_bm, (0.0, 2.04, rz_rack), (1.82, 0.05, 0.06), mat_idx=5)

    # 3. Rideable Flatbed Cargo Deck (local z: -2.65 .. +0.60, exact height = tr_bed_h = 0.96m!)
    _add_box(tr_bm, (0.0, tr_bed_h - 0.05, -1.025), (tr_hw * 2.0, 0.10, 3.28), mat_idx=0)
    # Steel perimeter frame & low side rails flanking flatbed (leaving rear tailgate wide open!)
    for side_s in (-1, 1):
        _add_box(tr_bm, (side_s * (tr_hw + 0.04), tr_bed_h + 0.09, -1.025), (0.08, 0.28, 3.30), mat_idx=18)
        _add_box(tr_bm, (side_s * (tr_hw + 0.04), tr_bed_h + 0.24, -1.025), (0.09, 0.04, 3.32), mat_idx=2)
    # Open fold-down rear tailgate hinged horizontally at rear edge (local z: -2.65 .. -3.10)
    _add_box(tr_bm, (0.0, tr_bed_h - 0.08, -2.86), (tr_hw * 2.0, 0.08, 0.44), rot_euler=(-0.18, 0.0, 0.0), mat_idx=18)

    # 4. 4 Detailed Multi-Piece Wheels tucked cleanly inside dark recessed wheel wells + front fender flares!
    for side_s in (-1, 1):
        for wz in (-1.62, 1.72):
            _add_box(tr_bm, (side_s * 0.88, 0.46, wz), (0.34, 0.56, 0.84), mat_idx=5)
            _add_detailed_wheel(tr_bm, side_s * 0.94, 0.37, wz, tire_mat_idx=5, rim_mat_idx=6, side_sign=side_s)

    _apply_vehicle_livery_uvs(tr_bm, tr_uv, tr_col, (0.18, 0.38, 0.54, 1.0), z_min=-2.70, z_max=2.75, y_min=0.40, y_max=2.04)

    # Big-wave gun strapped on edge to the outside of the right side rail, deck to the rail, fins outwards
    gun = _board_mesh("gun", 2.45, 0.52, 0.066, (0.96, 0.74, 0.18), (0.78, 0.14, 0.10), "stripe")
    x_rail = tr_hw + 0.092 + max(p[1] for p in gun.v if 0.2 < p[2] / 2.45 < 0.72)
    gun.emit(tr_bm, lambda p: (x_rail - p[1], tr_bed_h + 0.07 + p[0], -2.35 + p[2]))
    for sz in (-1.75, -0.45):
        _add_box(tr_bm, (tr_hw + 0.172, tr_bed_h + 0.07, sz), (0.008, 0.56, 0.04), mat_idx=5)

    tr_xform = (
        Matrix.Translation(Vector(_to_blender(tr_x, tr_y, tr_z)))
        @ Euler((tr_pitch, 0.0, 0.0), "XYZ").to_matrix().to_4x4()
    )
    bmesh.ops.transform(tr_bm, matrix=tr_xform, verts=tr_bm.verts)
    vmap_tr = {v.index: bm.verts.new(v.co) for v in tr_bm.verts}
    for f in tr_bm.faces:
        try:
            nf = bm.faces.new([vmap_tr[v.index] for v in f.verts])
            nf.material_index = f.material_index
            nf.smooth = f.smooth
            for src_l, dst_l in zip(f.loops, nf.loops):
                if nf.material_index == 0:
                    co = dst_l.vert.co
                    dst_l[uv_layer].uv = (co.x * 0.35, -co.y * 0.35)
                    dst_l[col_layer] = (1.0, 1.0, 1.0, 1.0)
                else:
                    dst_l[uv_layer].uv = src_l[tr_uv].uv
                    dst_l[col_layer] = src_l[tr_col]
        except ValueError:
            pass
    tr_bm.free()

    # 5. Continuous Rideable Wooden Ramp Planks:
    #    Section A: Road (pz0=-51.35) -> Rear Tailgate (pz1=-46.65) [0.00m -> 0.96m]
    #    Section B: Flatbed (cz0=-45.65) -> Cab Roof / Führerhaus (cz1=-42.75) [0.96m -> 2.08m]
    #    Section C: Cab Roof Launch Deck (cz1=-42.75 .. cd1=-41.65) [2.08m flat launch deck!]
    def _add_plank_run(z_start, y_rel_start, z_end, y_rel_end, width_half):
        ya = float(evaluate_road_base_y(z_start)) + y_rel_start
        yb = float(evaluate_road_base_y(z_end)) + y_rel_end
        seg_l = math.hypot(z_end - z_start, yb - ya)
        seg_pitch = math.atan2(ya - yb, z_end - z_start)
        ym = 0.5 * (ya + yb)
        zm = 0.5 * (z_start + z_end)
        pw = (width_half * 2.0 - 0.08) / 3.0
        for p_idx in range(3):
            px = tr_x - width_half + 0.04 + pw * (p_idx + 0.5)
            p_verts = _add_box(bm, (px, ym - 0.035, zm), (pw - 0.03, 0.07, seg_l + 0.04), rot_euler=(seg_pitch, 0.0, 0.0), mat_idx=0)
            pvset = set(p_verts)
            for f in bm.faces:
                if all(v in pvset for v in f.verts):
                    for loop in f.loops:
                        co = loop.vert.co
                        loop[uv_layer].uv = (co.x * 0.45, -co.y * 0.32)
        for side_s in (-1, 1):
            _add_box(bm, (tr_x + side_s * (width_half - 0.03), ym + 0.03, zm), (0.07, 0.09, seg_l + 0.04), rot_euler=(seg_pitch, 0.0, 0.0), mat_idx=1)
        return ya, yb, ym, zm

    # Section A: Road -> Tailgate
    y_a0, y_a1, y_am, z_am = _add_plank_run(pz0, 0.0, pz1, tr_bed_h, tr_hw)
    for side_s in (-1, 1):
        _add_box(bm, (tr_x + side_s * (tr_hw - 0.14), y_a1 - tr_bed_h * 0.55, pz1 - 0.45), (0.10, tr_bed_h * 0.90, 0.10), mat_idx=1)
        _add_box(bm, (tr_x + side_s * (tr_hw - 0.14), y_am - 0.28, z_am), (0.10, 0.48, 0.10), mat_idx=1)
    _add_box(bm, (tr_x, y_a0 + 0.012, pz0 + 0.12), (tr_hw * 2.0, 0.024, 0.28), mat_idx=2)

    # Section B: Flatbed -> Cab Roof (Führerhaus)
    y_b0, y_b1, y_bm, z_bm = _add_plank_run(cz0, tr_bed_h, cz1, tr_cab_h, tr_hw * 0.94)
    # Sturdy timber A-frame support struts resting cleanly on the flatbed under the cab ramp!
    for side_s in (-1, 1):
        bed_y_mid = float(evaluate_road_base_y(z_bm)) + tr_bed_h
        strut_h = max(0.25, (y_bm - 0.05) - bed_y_mid)
        _add_box(bm, (tr_x + side_s * (tr_hw * 0.82), bed_y_mid + strut_h * 0.5, z_bm), (0.10, strut_h, 0.10), mat_idx=1)
        bed_y_front = float(evaluate_road_base_y(cz1 - 0.65)) + tr_bed_h
        strut_hf = max(0.35, (y_b1 - 0.22) - bed_y_front)
        _add_box(bm, (tr_x + side_s * (tr_hw * 0.82), bed_y_front + strut_hf * 0.5, cz1 - 0.65), (0.10, strut_hf, 0.10), mat_idx=1)

    # Section C: Cab Roof (Führerhaus) Launch Deck + Steel Launch Lip!
    _, y_c1, _, _ = _add_plank_run(cz1, tr_cab_h, cd1, tr_cab_h, tr_hw * 0.94)
    _add_box(bm, (tr_x, y_c1 + 0.015, cd1), (tr_hw * 1.88, 0.04, 0.10), mat_idx=2)

    # ------------------------------------------------------------------
    # Wave 1 (#138): Baked Ground Contact Shadow Pads + Surfboard Quivers leaning against all 3 Surf Vans!
    # ------------------------------------------------------------------
    def _add_contact_shadow(cx, cz, rx, rz, yaw=0.0):
        yc = float(evaluate_road_base_y(cz)) + 0.014
        # Thin dark matte octagonal pad flush with road grade under each parked vehicle (zero z-fighting!)
        ya_s = float(evaluate_road_base_y(cz - rz))
        yb_s = float(evaluate_road_base_y(cz + rz))
        pitch_s = math.atan2(ya_s - yb_s, 2.0 * rz)
        _add_box(bm, (cx, yc, cz), (rx * 2.0, 0.014, rz * 2.0), rot_euler=(pitch_s, yaw, 0.0), mat_idx=19)

    for v_idx, spec in enumerate(PULLOUT_SPECS):
        vx, vz, vyaw = spec["van_x"], spec["van_z"], spec["van_yaw"]
        _add_contact_shadow(vx, vz, 0.96, 2.22, yaw=vyaw)
    # Contact shadow under Road-Parked Surf Pickup Truck
    _add_contact_shadow(tr_x, tr_z, 0.98, 2.55, yaw=0.0)

    # ------------------------------------------------------------------
    # Wave 2 (#139): Rescue Jet-Ski on 2-Wheel Galvanized Trailer + Wooden Gap Kicker & Landing ("RESCUE GAP!")
    #   Parked cleanly in West/Right lane (x = -2.65, z = -12.0), 7.5m air gap between z=-15.5 and z=-8.0!
    # ------------------------------------------------------------------
    jx_c = JETSKI_GAP_SPEC["x"]
    jh_w = JETSKI_GAP_SPEC["half_w"]
    jt0, jt1, jth = JETSKI_GAP_SPEC["takeoff_z0"], JETSKI_GAP_SPEC["takeoff_z1"], JETSKI_GAP_SPEC["takeoff_h"]
    jl0, jl1, jlh = JETSKI_GAP_SPEC["landing_z0"], JETSKI_GAP_SPEC["landing_z1"], JETSKI_GAP_SPEC["landing_h"]
    jtz = JETSKI_GAP_SPEC["trailer_z"]

    def _build_planar_wedge(cx, hw, za, ha, zb, hb):
        """Crisp straight planar birch ramp wedge with vertical plywood side walls & flush steel threshold plates."""
        ya_g = float(evaluate_road_base_y(za))
        yb_g = float(evaluate_road_base_y(zb))
        x_l, x_r = cx - hw, cx + hw
        n_w = max(1, int(math.ceil((zb - za) / 0.75)))  # follow the curved hill
        tl, tr_v, bl, br = [], [], [], []
        for k in range(n_w + 1):
            u = k / n_w
            zz = za + (zb - za) * u
            yy = float(evaluate_road_base_y(zz))
            hh = ha + (hb - ha) * u
            tl.append(bm.verts.new(_to_blender(x_l, yy + hh, zz)))
            tr_v.append(bm.verts.new(_to_blender(x_r, yy + hh, zz)))
            bl.append(bm.verts.new(_to_blender(x_l, yy - 0.12, zz)))
            br.append(bm.verts.new(_to_blender(x_r, yy - 0.12, zz)))
        for k in range(n_w):
            f_top = bm.faces.new((tl[k], tl[k + 1], tr_v[k + 1], tr_v[k]))  # riding deck (birch)
            f_top.material_index = 0
            f_top.smooth = False
            for loop in f_top.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * 0.45, -co.y * 0.30)
            for quad in [(bl[k], bl[k + 1], tl[k + 1], tl[k]), (tr_v[k], tr_v[k + 1], br[k + 1], br[k])]:
                fs = bm.faces.new(quad)
                fs.material_index = 1
                fs.smooth = False
        for quad in [(bl[0], tl[0], tr_v[0], br[0]), (br[-1], tr_v[-1], tl[-1], bl[-1])]:
            fs = bm.faces.new(quad)
            fs.material_index = 1
            fs.smooth = False
        # Steel entry/exit threshold plate & coping lip
        pitch_w = math.atan2((ya_g + ha) - (yb_g + hb), zb - za)
        if ha < hb:
            _add_box(bm, (cx, ya_g + 0.012, za + 0.14), (hw * 2.0, 0.022, 0.28), rot_euler=(pitch_w, 0.0, 0.0), mat_idx=2)
            _add_box(bm, (cx, yb_g + hb + 0.012, zb - 0.04), (hw * 2.0, 0.04, 0.09), mat_idx=2)
        else:
            _add_box(bm, (cx, ya_g + ha + 0.012, za + 0.04), (hw * 2.0, 0.04, 0.09), mat_idx=2)
            _add_box(bm, (cx, yb_g + 0.012, zb - 0.14), (hw * 2.0, 0.022, 0.28), rot_euler=(pitch_w, 0.0, 0.0), mat_idx=2)

    _build_planar_wedge(jx_c, jh_w, jt0, 0.0, jt1, jth)
    _build_planar_wedge(jx_c, jh_w, jl0, jlh, jl1, 0.0)

    # Two-wheel boat trailer with the rescue jet ski, built as one rigid group on the slope
    jy_g = float(evaluate_road_base_y(jtz))
    j_pitch = math.atan2(float(evaluate_road_base_y(jtz - 2.0)) - float(evaluate_road_base_y(jtz + 2.0)), 4.0)
    _add_contact_shadow(jx_c, jtz, 0.80, 1.95, yaw=0.0)
    cp, sp = math.cos(j_pitch), math.sin(j_pitch)

    def _on_trailer(p):  # rigid group -> road coordinates, nose down the hill
        return (jx_c + p[0], jy_g + p[1] * cp - p[2] * sp, jtz + p[2] * cp + p[1] * sp)

    trailer = _boat_trailer()
    trailer.emit(bm, _on_trailer)
    ski = _jet_ski()
    ski.emit(bm, lambda p: _on_trailer((p[0], p[1] + JETSKI_KEEL_Y, p[2] + JETSKI_STERN_Z)))

    # ------------------------------------------------------------------
    # Wave 2 (#139): Cliffside Sky-Deck High-Line ("SKYLINE TRANSFER!")
    #   Elevated weathered timber coastal boardwalk on the open West cliffside (x in [-9.6..-6.6], z in [-66.5..-42.5])!
    # ------------------------------------------------------------------
    sx0, sx1 = SKYDECK_SPEC["x0"], SKYDECK_SPEC["x1"]
    se0, sd0, sd1, se1 = SKYDECK_SPEC["entry_z0"], SKYDECK_SPEC["deck_z0"], SKYDECK_SPEC["deck_z1"], SKYDECK_SPEC["exit_z1"]
    sh = SKYDECK_SPEC["h"]
    sd_cx = 0.5 * (sx0 + sx1)
    sd_hw = 0.5 * (sx1 - sx0)

    def _add_skydeck_span(za, ha, zb, hb):
        n_sp = max(1, int(math.ceil((zb - za) / 1.6)))
        for k in range(n_sp):
            u0, u1 = k / n_sp, (k + 1) / n_sp
            _add_skydeck_piece(za + (zb - za) * u0, ha + (hb - ha) * u0, za + (zb - za) * u1, ha + (hb - ha) * u1)

    def _add_skydeck_piece(za, ha, zb, hb):
        ya = float(evaluate_road_base_y(za)) + ha
        yb = float(evaluate_road_base_y(zb)) + hb
        ym = 0.5 * (ya + yb)
        zm = 0.5 * (za + zb)
        span_l = math.hypot(zb - za, yb - ya)
        pitch_sp = math.atan2(ya - yb, zb - za)
        # Weathered timber boardwalk planks across width (mat_idx=0 birch deck)
        n_pl = 6
        pw = (sx1 - sx0) / float(n_pl)
        for pi in range(n_pl):
            px = sx0 + pw * (pi + 0.5)
            pv = _add_box(bm, (px, ym - 0.045, zm), (pw - 0.03, 0.09, span_l + 0.04), rot_euler=(pitch_sp, 0.0, 0.0), mat_idx=0)
            pvset = set(pv)
            for f in bm.faces:
                if all(v in pvset for v in f.verts):
                    for loop in f.loops:
                        co = loop.vert.co
                        loop[uv_layer].uv = (co.x * 0.45, -co.y * 0.30)
        # Heavy timber side stringer beams (mat_idx=1 dark weathered timber)
        for sx_b in (sx0 + 0.08, sx1 - 0.08):
            _add_box(bm, (sx_b, ym - 0.16, zm), (0.14, 0.24, span_l + 0.06), rot_euler=(pitch_sp, 0.0, 0.0), mat_idx=1)

    _add_skydeck_span(se0, 0.0, sd0, sh)
    _add_skydeck_span(sd0, sh, sd1, sh)
    _add_skydeck_span(sd1, sh, se1, 0.0)
    # Flush steel entry & exit threshold plates
    _add_box(bm, (sd_cx, float(evaluate_road_base_y(se0)) + 0.012, se0 + 0.14), (sd_hw * 2.0, 0.022, 0.30), mat_idx=2)
    _add_box(bm, (sd_cx, float(evaluate_road_base_y(se1)) + 0.012, se1 - 0.14), (sd_hw * 2.0, 0.022, 0.30), mat_idx=2)
    # Sturdy timber scaffolding support legs + diagonal cross-braces grounded to the cliff/shoulder!
    for pz in np.linspace(sd0 - 2.0, sd1 + 2.0, 7):
        pz_f = float(pz)
        h_rel = sh if (sd0 <= pz_f <= sd1) else (sh * ((pz_f - se0) / (sd0 - se0)) if pz_f < sd0 else sh * ((se1 - pz_f) / (se1 - sd1)))
        y_top = float(evaluate_road_base_y(pz_f)) + h_rel - 0.12
        for lx in (sx0 + 0.16, sx1 - 0.16):
            y_bot = float(evaluate_road_base_y(pz_f)) - 0.35
            lh = max(0.30, y_top - y_bot)
            _add_box(bm, (lx, y_bot + lh * 0.5, pz_f), (0.16, lh, 0.16), mat_idx=1)
        # Horizontal tie beam between legs
        _add_box(bm, (sd_cx, y_top - 0.35, pz_f), (sd_hw * 1.9, 0.12, 0.12), mat_idx=1)
    # Rusted/weathered tubular steel safety railing along the outer West cliff edge (x = sx0 + 0.06)
    rail_x = sx0 + 0.06
    def _deck_h(zz):
        return sh * max(0.0, min(1.0, (zz - se0) / (sd0 - se0), (se1 - zz) / (se1 - sd1)))

    rail_z = np.linspace(se0 + 1.5, se1 - 1.5, 15)
    for za_r, zb_r in zip(rail_z[:-1], rail_z[1:]):
        ha_r, hb_r = _deck_h(za_r), _deck_h(zb_r)
        ya_r = float(evaluate_road_base_y(za_r)) + ha_r
        yb_r = float(evaluate_road_base_y(zb_r)) + hb_r
        seg_lr = math.hypot(zb_r - za_r, yb_r - ya_r)
        pitch_r = math.atan2(ya_r - yb_r, zb_r - za_r)
        _add_box(bm, (rail_x, 0.5 * (ya_r + yb_r) + 0.92, 0.5 * (za_r + zb_r)), (0.055, 0.055, seg_lr + 0.04), rot_euler=(pitch_r, 0.0, 0.0), mat_idx=2)
        _add_box(bm, (rail_x, 0.5 * (ya_r + yb_r) + 0.50, 0.5 * (za_r + zb_r)), (0.042, 0.042, seg_lr + 0.04), rot_euler=(pitch_r, 0.0, 0.0), mat_idx=2)
    for pz_r in np.linspace(se0 + 1.5, se1 - 1.5, 11):
        pz_f = float(pz_r)
        h_rel = sh if (sd0 <= pz_f <= sd1) else (sh * ((pz_f - se0) / (sd0 - se0)) if pz_f < sd0 else sh * ((se1 - pz_f) / (se1 - sd1)))
        yr = float(evaluate_road_base_y(pz_f)) + h_rel
        _add_box(bm, (rail_x, yr + 0.46, pz_f), (0.055, 0.94, 0.055), mat_idx=2)

    # Wave 1 (#138): Bake grounded bottom 0.35m Vertex AO + weathered timber UVs onto ALL Quarterpipes, Funboxes & Ramps!
    col_layer_r = bm.loops.layers.color.get("Col") or bm.loops.layers.color.new("Col")
    for f in bm.faces:
        if f.material_index in (0, 1):
            nrm_f = f.normal
            for loop in f.loops:
                co = loop.vert.co
                vy = co.z
                vz = -co.y
                # Ensure weathered plywood/timber side walls (mat_idx=1) get crisp box-projected plank UVs!
                if f.material_index == 1:
                    if abs(nrm_f.x) > abs(nrm_f.y) and abs(nrm_f.x) > abs(nrm_f.z):
                        loop[uv_layer].uv = (-co.y * 0.45, co.z * 0.45)
                    elif abs(nrm_f.y) > abs(nrm_f.z):
                        loop[uv_layer].uv = (co.x * 0.45, co.z * 0.45)
                    else:
                        loop[uv_layer].uv = (co.x * 0.45, -co.y * 0.45)
                # Bottom 0.35m Ambient Occlusion where ramp meets road asphalt!
                h_above_road = max(0.0, vy - float(evaluate_road_base_y(vz)))
                ao = 0.56 + 0.44 * min(1.0, h_above_road / 0.35)
                if f.material_index == 1:
                    # Weathered dark marine-plywood tint on structural side walls
                    loop[col_layer_r] = (0.48 * ao, 0.40 * ao, 0.32 * ao, 1.0)
                else:
                    loop[col_layer_r] = (ao, ao, ao, 1.0)

    # Recalculate outward normals across all vans, Quarterpipes & road truck ramp so zero faces are ever backface-culled!
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()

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
    Hollowed Open-Courtyard Forte de São Miguel Arcanjo & Red Farol Lighthouse:
      - Wide OPEN arched stone entrance gate (4.8m wide x 3.9m tall, z = 51.8..55.2)
      - Thick solid stone perimeter bastion walls (100% outward normals from BOTH outside & inside!)
      - Open-sky inner courtyard enclosing the sunken concave skate pool (center=(0, 65.5))
      - 3D white bullnose coping ring & Portuguese blue-white ceramic waterline tile trim around pool lip
      - White service block & crimson-red Farol lighthouse on the seaward upper bastion terrace!
    mats: [fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
           farol_white_mat, lantern_glow_mat, iron_dark_mat, spectator_dark_mat]
    """
    bm = bmesh.new()

    y_bot = OCEAN_Y - 1.0
    y_deck = 5.2
    y_parapet = 6.35
    wall_h = y_parapet - y_bot
    wall_cy = 0.5 * (y_bot + y_parapet)

    # 1. Solid Lower Foundation Pedestal deep beneath the courtyard & sunken pool (y = -19.0 .. -2.1)
    #    Keeps the exterior cliff base of the Fort 100% solid rock/masonry with zero under-floor gaps!
    _add_box(bm, (0.0, 0.5 * (y_bot - 2.1), 66.5), (29.5, abs(y_bot - (-2.1)), 29.0), mat_idx=0)

    # 2. Front Bastion Wall with WIDE OPEN 4.8m x 3.9m Arched Stone Entrance Gate!
    #    Left Front Wing (x = -14.2 .. -2.4, z = 51.8 .. 55.2)
    _add_box(bm, (-8.3, wall_cy, 53.5), (11.8, wall_h, 3.4), mat_idx=0)
    _add_box(bm, (-8.3, y_parapet + 0.08, 53.5), (12.0, 0.18, 3.6), mat_idx=1)
    #    Right Front Wing (x = +2.4 .. +14.2, z = 51.8 .. 55.2)
    _add_box(bm, (8.3, wall_cy, 53.5), (11.8, wall_h, 3.4), mat_idx=0)
    _add_box(bm, (8.3, y_parapet + 0.08, 53.5), (12.0, 0.18, 3.6), mat_idx=1)
    #    TRUE SOLID WATERTIGHT SEMICIRCULAR BARREL-VAULT ARCHWAY (x in [-2.40..+2.40], z in [51.8..55.2]):
    #    - Springline y = 1.75m, inner radius = 2.40m -> 4.15m tall arched crown clearance!
    #    - Solid fieldstone spandrels filling every millimeter above the curved arch up to y_parapet (6.35m)
    #    - Continuous curved barrel-vault tunnel ceiling all the way from z=51.8 to z=55.2 (ZERO sky leaks!)
    #    - Continuous interlocking carved limestone arch trim ring flush on BOTH outer & inner faces (ZERO floating blocks!)
    arch_cy = 1.75
    arch_r = 2.40
    z_out = 51.80
    z_in = 55.20
    n_arch = 16

    # Build solid fieldstone spandrel + curved barrel-vault tunnel block (mat_idx=0)
    sp_bm = bmesh.new()
    in_f, in_b, top_f, top_b = [], [], [], []
    for k in range(n_arch + 1):
        ang = math.pi * (1.0 - k / float(n_arch))  # pi (left -2.40) -> 0 (right +2.40)
        ax = math.cos(ang) * arch_r
        ay = arch_cy + math.sin(ang) * arch_r
        in_f.append(sp_bm.verts.new(_to_blender(ax, ay, z_out)))
        in_b.append(sp_bm.verts.new(_to_blender(ax, ay, z_in)))
        top_f.append(sp_bm.verts.new(_to_blender(ax, y_parapet, z_out)))
        top_b.append(sp_bm.verts.new(_to_blender(ax, y_parapet, z_in)))

    for k in range(n_arch):
        # Outer front fieldstone spandrel quad
        sp_bm.faces.new((in_f[k], in_f[k + 1], top_f[k + 1], top_f[k]))
        # Inner rear fieldstone spandrel quad
        sp_bm.faces.new((in_b[k + 1], in_b[k], top_b[k], top_b[k + 1]))
        # Curved barrel-vault tunnel ceiling intrados quad (continuous from z_out to z_in!)
        sp_bm.faces.new((in_f[k], in_b[k], in_b[k + 1], in_f[k + 1]))
        # Top parapet wall surface quad
        sp_bm.faces.new((top_f[k], top_f[k + 1], top_b[k + 1], top_b[k]))
    # Cap left & right vertical end walls of spandrel block so it's 100% watertight
    sp_bm.faces.new((in_f[0], top_f[0], top_b[0], in_b[0]))
    sp_bm.faces.new((in_b[-1], top_b[-1], top_f[-1], in_f[-1]))
    bmesh.ops.recalc_face_normals(sp_bm, faces=sp_bm.faces)
    vmap_sp = {v.index: bm.verts.new(v.co) for v in sp_bm.verts}
    for f in sp_bm.faces:
        nf = bm.faces.new([vmap_sp[v.index] for v in f.verts])
        nf.material_index = 0
        nf.smooth = False
    sp_bm.free()

    # Parapet coping cap seamlessly spanning over the archway crown
    _add_box(bm, (0.0, y_parapet + 0.08, 53.5), (5.2, 0.18, 3.6), mat_idx=1)

    # Continuous interlocking carved weathered-limestone arch trim ring + solid jamb pilasters on BOTH faces!
    r_trim_in = arch_r - 0.03
    r_trim_out = arch_r + 0.34
    for z_face0, z_face1 in ((z_out - 0.11, z_out + 0.14), (z_in - 0.14, z_in + 0.11)):
        tr_bm = bmesh.new()
        ri0, ro0, ri1, ro1 = [], [], [], []
        for k in range(n_arch + 1):
            ang = math.pi * (1.0 - k / float(n_arch))
            ca, sa = math.cos(ang), math.sin(ang)
            ri0.append(tr_bm.verts.new(_to_blender(ca * r_trim_in, arch_cy + sa * r_trim_in, z_face0)))
            ro0.append(tr_bm.verts.new(_to_blender(ca * r_trim_out, arch_cy + sa * r_trim_out, z_face0)))
            ri1.append(tr_bm.verts.new(_to_blender(ca * r_trim_in, arch_cy + sa * r_trim_in, z_face1)))
            ro1.append(tr_bm.verts.new(_to_blender(ca * r_trim_out, arch_cy + sa * r_trim_out, z_face1)))
        for k in range(n_arch):
            tr_bm.faces.new((ri0[k], ri0[k + 1], ro0[k + 1], ro0[k]))
            tr_bm.faces.new((ro1[k], ro1[k + 1], ri1[k + 1], ri1[k]))
            tr_bm.faces.new((ri0[k], ri1[k], ri1[k + 1], ri0[k + 1]))
            tr_bm.faces.new((ro0[k + 1], ro1[k + 1], ro1[k], ro0[k]))
        tr_bm.faces.new((ri0[0], ro0[0], ro1[0], ri1[0]))
        tr_bm.faces.new((ro0[-1], ri0[-1], ri1[-1], ro1[-1]))
        bmesh.ops.recalc_face_normals(tr_bm, faces=tr_bm.faces)
        vmap_tr = {v.index: bm.verts.new(v.co) for v in tr_bm.verts}
        for f in tr_bm.faces:
            nf = bm.faces.new([vmap_tr[v.index] for v in f.verts])
            nf.material_index = 1
            nf.smooth = False
        tr_bm.free()
        # Solid vertical stone jamb pilasters meeting the arch ring springline cleanly at y = 1.75m!
        z_j = 0.5 * (z_face0 + z_face1)
        for sx in (-1, 1):
            _add_box(bm, (sx * (0.5 * (r_trim_in + r_trim_out)), arch_cy * 0.5, z_j), (r_trim_out - r_trim_in, arch_cy + 0.04, abs(z_face1 - z_face0)), mat_idx=1)

    #    Carved Stone Niches & Royal Coat-of-Arms Plaque mounted cleanly ABOVE the solid arch crown (y = 5.35)!
    _add_box(bm, (0.0, 5.35, z_out - 0.06), (1.85, 1.10, 0.24), mat_idx=1)
    for nx in (-0.44, 0.44):
        _add_box(bm, (nx, 5.35, z_out - 0.17), (0.34, 0.74, 0.14), mat_idx=2)

    # 3. Thick Solid Perimeter Bastion Walls enclosing the Open-Sky Inner Courtyard (x in [-11.8..+11.8], z in [55.2..75.8])
    #    Every wall is a closed solid manifold box -> 100% outward-facing normals from BOTH outside & inside!
    perimeter_walls = [
        # West courtyard flank wall (x = -13.1, z = 54.0 .. 76.8)
        (-13.1, 65.4, 2.6, 22.8, 0.0),
        # East courtyard flank wall (x = +13.1, z = 54.0 .. 76.8)
        (13.1, 65.4, 2.6, 22.8, 0.0),
        # South seaward rear bastion wall + upper lighthouse terrace deck (z = 76.0 .. 84.5)
        (0.0, 80.2, 28.4, 8.6, 0.0),
        # Angled SE & SW corner bastion buttresses framing the courtyard & seaward prow
        (-11.2, 76.5, 4.2, 5.2, 0.55),
        (11.2, 76.5, 4.2, 5.2, -0.55),
    ]
    for wx, wz, wsx, wsz, wyaw in perimeter_walls:
        _add_box(bm, (wx, wall_cy, wz), (wsx, wall_h, wsz), rot_euler=(0.0, wyaw, 0.0), mat_idx=0)
        _add_box(bm, (wx, y_parapet + 0.08, wz), (wsx + 0.24, 0.18, wsz + 0.24), rot_euler=(0.0, wyaw, 0.0), mat_idx=1)

    # Low exterior stone retaining flank wall on West side of entrance
    _add_box(bm, (-15.2, 1.6, 54.5), (2.8, 3.2, 4.6), mat_idx=0)
    _add_box(bm, (-15.2, 3.28, 54.5), (3.0, 0.16, 4.75), mat_idx=1)

    # 4. Crisp 3D White Bullnose Pool Coping Ring around the Inner Courtyard Skate Pool Lip!
    #    Stops cleanly at the exact outer edges of the North roll-in channel (|x| = 2.58m, on 100% solid flat y=0 deck)
    #    with beveled/tapered flush end-caps (ZERO overhanging square blocks over the drop!) + flush roll-in entry threshold!
    a_gap = math.asin(min(0.95, 2.58 / FORT_POOL_RX))
    a_arc_start = math.pi + a_gap
    a_arc_end = math.tau + (math.pi - a_gap)
    n_cop = 40
    for k in range(n_cop):
        a0 = a_arc_start + (k / float(n_cop)) * (a_arc_end - a_arc_start)
        a1 = a_arc_start + ((k + 1) / float(n_cop)) * (a_arc_end - a_arc_start)
        px0, pz0 = FORT_POOL_RX * math.sin(a0), FORT_POOL_CENTER_Z + FORT_POOL_RZ * math.cos(a0)
        px1, pz1 = FORT_POOL_RX * math.sin(a1), FORT_POOL_CENTER_Z + FORT_POOL_RZ * math.cos(a1)
        mx, mz = 0.5 * (px0 + px1), 0.5 * (pz0 + pz1)
        seg_l = math.hypot(px1 - px0, pz1 - pz0)
        ang_c = math.atan2(px1 - px0, pz1 - pz0)
        # Taper the first & last 2 segments smoothly down flush onto the solid courtyard deck!
        end_dist = min(k, n_cop - 1 - k)
        if end_dist == 0:
            h_cop, y_cop = 0.045, 0.015
        elif end_dist == 1:
            h_cop, y_cop = 0.075, 0.025
        else:
            h_cop, y_cop = 0.105, 0.035
        _add_box(bm, (mx, y_cop, mz), (0.34, h_cop, seg_l + 0.04), rot_euler=(0.0, ang_c, 0.0), mat_idx=1)

    # Flush weathered coastal limestone pro roll-in entry threshold plate along the razor-straight entry lip (z = 58.80m)
    _add_box(bm, (0.0, 0.008, 58.80), (4.60, 0.018, 0.24), mat_idx=1)

    # Wave 1 (#138): Realistic Rusted Cast-Iron Floor Drain Grate at the center of the sunken pool bottom (0.0, -1.642, 65.5)!
    _add_cylinder(bm, (0.0, -FORT_POOL_DEPTH + 0.010, FORT_POOL_CENTER_Z), 0.34, 0.34, 0.022, segments=16, mat_idx=6)
    for gi in range(-2, 3):
        _add_box(bm, (gi * 0.10, -FORT_POOL_DEPTH + 0.023, FORT_POOL_CENTER_Z), (0.028, 0.012, 0.56), mat_idx=2)

    # 5. Wave 1 (#138): Weathered Whitewashed Limewash Lighthouse Service Building + Shuttered Windows & Red Farol Lighthouse!
    #    Positioned on the South Seaward Upper Bastion Terrace (z = 80.5) overlooking the courtyard pool & ocean!
    sb_cx, sb_cy, sb_cz = -2.0, y_parapet + 1.45, 80.5
    sb_yaw = -0.06
    _add_box(bm, (sb_cx, sb_cy, sb_cz), (12.0, 2.9, 6.4), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=4)
    # Terracotta / weathered limestone roof cornice coping rim & base plinth trim
    _add_box(bm, (sb_cx, y_parapet + 2.98, sb_cz), (12.5, 0.24, 6.9), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=1)
    _add_box(bm, (sb_cx, y_parapet + 0.14, sb_cz), (12.18, 0.28, 6.56), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=1)
    # 3 Recessed Dark Atlantic-Green Shuttered Windows + 1 Recessed Doorway on the front courtyard-facing facade!
    cs_y, sn_y = math.cos(sb_yaw), math.sin(sb_yaw)
    def _sb_pt(lx, ly, lz):
        return (sb_cx + lx * cs_y + lz * sn_y, y_parapet + ly, sb_cz - lx * sn_y + lz * cs_y)
    # Recessed weathered wooden doorway (center-right)
    _add_box(bm, _sb_pt(0.6, 1.05, -3.22), (1.10, 2.05, 0.14), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=8)
    _add_box(bm, _sb_pt(0.6, 2.12, -3.24), (1.28, 0.14, 0.18), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=1)
    # 3 Shuttered Portuguese windows (dark glass recess + left/right Atlantic-green shutters + stone sills!)
    for wx_l in (-3.8, -1.6, 3.4):
        _add_box(bm, _sb_pt(wx_l, 1.58, -3.21), (0.96, 1.18, 0.12), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=2)
        _add_box(bm, _sb_pt(wx_l - 0.62, 1.58, -3.25), (0.34, 1.16, 0.08), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=8)
        _add_box(bm, _sb_pt(wx_l + 0.62, 1.58, -3.25), (0.34, 1.16, 0.08), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=8)
        _add_box(bm, _sb_pt(wx_l, 0.94, -3.26), (1.16, 0.12, 0.18), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=1)
        _add_box(bm, _sb_pt(wx_l, 2.22, -3.24), (1.14, 0.12, 0.16), rot_euler=(0.0, sb_yaw, 0.0), mat_idx=1)

    fx, fz = -3.4, 79.5
    fy0 = y_parapet + 1.2
    _add_cylinder(bm, (fx, fy0 + 0.55, fz), 1.85, 1.75, 1.10, segments=20, mat_idx=4)
    _add_cylinder(bm, (fx, fy0 + 2.35, fz), 1.45, 1.38, 2.60, segments=24, mat_idx=3)
    _add_cylinder(bm, (fx, fy0 + 3.75, fz), 1.85, 1.85, 0.24, segments=24, mat_idx=3)
    for k in range(12):
        a = (k / 12.0) * math.tau
        px = fx + 1.74 * math.cos(a)
        pz = fz + 1.74 * math.sin(a)
        _add_box(bm, (px, fy0 + 4.22, pz), (0.06, 0.78, 0.06), mat_idx=6)
    _add_cylinder(bm, (fx, fy0 + 4.58, fz), 1.78, 1.78, 0.07, segments=24, mat_idx=6)
    _add_cylinder(bm, (fx, fy0 + 4.60, fz), 1.08, 1.08, 1.45, segments=20, mat_idx=5)
    for k in range(8):
        a = (k / 8.0) * math.tau
        px = fx + 1.12 * math.cos(a)
        pz = fz + 1.12 * math.sin(a)
        _add_box(bm, (px, fy0 + 4.60, pz), (0.09, 1.48, 0.09), mat_idx=3)
    _add_cylinder(bm, (fx, fy0 + 5.75, fz), 1.26, 0.16, 0.92, segments=20, mat_idx=3)
    _add_cylinder(bm, (fx, fy0 + 6.55, fz), 0.07, 0.04, 1.05, segments=10, mat_idx=6)
    _add_box(bm, (fx, fy0 + 6.82, fz), (0.65, 0.07, 0.07), mat_idx=6)

    # 6. Subtle Fort Roof Viewing Railings & Coastal Spectator Silhouettes watching the pool & waves!
    spectator_positions = [
        (-11.2, 53.5), (-9.6, 53.5), (-6.4, 53.5),
        (6.4, 53.5), (9.4, 53.5), (11.4, 53.5),
        (-13.0, 60.5), (-13.0, 66.5), (13.0, 61.0), (13.0, 67.5),
    ]
    for idx_s, (sx, sz) in enumerate(spectator_positions):
        h_s = 1.62 + (idx_s % 3) * 0.08
        _add_cylinder(bm, (sx, y_parapet + h_s * 0.44, sz), 0.19, 0.16, h_s * 0.72, segments=7, mat_idx=7)
        _add_cylinder(bm, (sx, y_parapet + h_s * 0.88, sz), 0.11, 0.10, 0.22, segments=7, mat_idx=7)

    for seg_x0, seg_x1, seg_z in [(-13.6, -3.2, 52.1), (3.2, 13.6, 52.1)]:
        _add_box(bm, (0.5 * (seg_x0 + seg_x1), y_parapet + 0.58, seg_z), (seg_x1 - seg_x0, 0.04, 0.04), mat_idx=6)
        n_posts = 6
        for k in range(n_posts):
            px = seg_x0 + (seg_x1 - seg_x0) * (k / float(n_posts - 1))
            _add_box(bm, (px, y_parapet + 0.30, seg_z), (0.04, 0.56, 0.04), mat_idx=6)

    # Recalculate & verify outward normals across ALL exterior & interior Fort walls, archways & lighthouse!
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()

    front_walls_checked = 0
    for f in bm.faces:
        if f.material_index == 0:
            cy_b = sum(v.co.y for v in f.verts) / len(f.verts)
            cz_b = sum(v.co.z for v in f.verts) / len(f.verts)
            if -52.2 <= cy_b <= -51.4 and cz_b < 4.0 and f.calc_area() > 15.0 and abs(f.normal.y) > abs(f.normal.x):
                assert f.normal.y > 0.7, f"Fort front bastion wall normal inverted! normal={f.normal}"
                front_walls_checked += 1
    assert front_walls_checked >= 2, f"Expected >= 2 front bastion walls verified, got {front_walls_checked}"
    print(f"  Fort bastion normals verified: {front_walls_checked} solid front wings + hollow open-gate courtyard!")

    # Uniform Metric World-Space Box-Project UVs (~3.7m/tile for authentic Portuguese fieldstone scale!)
    # + clean cylindrical/metric UVs for the riveted red iron Farol lighthouse!
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")
    for f in bm.faces:
        nrm = f.normal
        cx = sum(v.co.x for v in f.verts) / len(f.verts)
        uv_s = 0.27 if f.material_index == 0 else (0.38 if f.material_index == 3 else 0.18)
        for loop in f.loops:
            co = loop.vert.co
            if f.material_index == 3:
                # Cylindrical wrap around Farol lighthouse center (fx, -fz) so riveted plates align cleanly!
                ang_l = math.atan2(co.y - (-fz), co.x - fx)
                loop[uv_layer].uv = (ang_l / math.tau * 3.0, co.z * uv_s)
            elif abs(nrm.z) > 0.7:
                loop[uv_layer].uv = (co.x * uv_s, co.y * uv_s)
            elif abs(nrm.x) > abs(nrm.y):
                loop[uv_layer].uv = (co.y * uv_s, co.z * uv_s)
            else:
                loop[uv_layer].uv = (co.x * uv_s, co.z * uv_s)

            if f.material_index == 0:
                # Wave 1 (#138): Bake grounded bottom 0.85m Ambient Occlusion along ALL interior & exterior Fort stone walls!
                wall_ao = 0.56 + 0.44 * max(0.0, min(1.0, co.z / 0.85))
                if cx < -1.5:
                    loop[col_layer] = (0.86 * wall_ao, 0.83 * wall_ao, 0.79 * wall_ao, 1.0)
                elif cx > 1.5:
                    loop[col_layer] = (1.00 * wall_ao, 0.98 * wall_ao, 0.94 * wall_ao, 1.0)
                else:
                    loop[col_layer] = (0.93 * wall_ao, 0.90 * wall_ao, 0.86 * wall_ao, 1.0)
            else:
                loop[col_layer] = (1.0, 1.0, 1.0, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Forte_Sao_Miguel")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Forte_Sao_Miguel", mesh, mats)


# ---------------------------------------------------------------------------
# 4. Step 1 & 2: Heavily Subdivided 3D Displaced Craggy Cliffs,
#    Automatic Slope (Normal.Z) + Height (Position.Z) Poly Haven PBR Blending,
#    Triplanar UVs & Praia do Norte Beach
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 4. The headland: limestone cliffs, outcrops, rock arch, sea stacks, boulders, soil and coastal plants
#
#    Every surface is modelled finely, shaped by one rock function (strata, joints, weathering) and then reduced
#    with a Decimate modifier, so the vertices end up on the edges. All of it - and the rock walls of the riding
#    terrain - shares Nazare_Cliff_Mat: ImGefildeScene.ts projects stone and soil textures from world space, so
#    there are no UVs, and parts that overlap look like one surface. Vertex colours carry the look:
#      rgb = colour of the ground (stone, ochre soil or green), alpha = 0 stone .. 1 soil / plants
# ---------------------------------------------------------------------------
HEADLAND_MESHES = ("Nazare_Cliffs_And_Beach", "Nazare_Cliff_Outcrops", "Nazare_Scattered_Boulders", "Nazare_Plant_Points")


def _hash3(ix, iy, iz, seed):
    n = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0


def _noise3(p, seed=0):
    i = np.floor(p).astype(np.int64)
    f = p - i
    u = f * f * (3.0 - 2.0 * f)
    out = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (u[..., 0] if dx else 1 - u[..., 0]) * (u[..., 1] if dy else 1 - u[..., 1]) * (u[..., 2] if dz else 1 - u[..., 2])
                out = out + w * _hash3(i[..., 0] + dx, i[..., 1] + dy, i[..., 2] + dz, seed)
    return out


def _fbm3(p, octaves=4, seed=0):
    """Fractal noise around 0.5."""
    val, amp, norm = 0.0, 1.0, 0.0
    for o in range(octaves):
        val = val + amp * _noise3(p * 2.03**o + 17.3 * o, seed + 31 * o)
        norm += amp
        amp *= 0.5
    return val / norm


def _cells3(p, seed=0):
    """Voronoi cells: distance to the cell border (F2 - F1), distance to the centre, random value per cell."""
    i = np.floor(p).astype(np.int64)
    f = p - i
    d1, d2, rnd = np.full(p.shape[:-1], 9.0), np.full(p.shape[:-1], 9.0), np.zeros(p.shape[:-1])
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                c = (i[..., 0] + dx, i[..., 1] + dy, i[..., 2] + dz)
                dist = np.sqrt(
                    (dx + 0.1 + 0.8 * _hash3(*c, seed) - f[..., 0]) ** 2
                    + (dy + 0.1 + 0.8 * _hash3(*c, seed + 7) - f[..., 1]) ** 2
                    + (dz + 0.1 + 0.8 * _hash3(*c, seed + 13) - f[..., 2]) ** 2
                )
                near = dist < d1
                d2 = np.where(near, d1, np.minimum(d2, dist))
                rnd = np.where(near, _hash3(*c, seed + 29), rnd)
                d1 = np.where(near, dist, d1)
    return d2 - d1, d1, rnd


def _mesh_normals(p, quads):
    """Smooth vertex normals of a quad / triangle array."""
    n = np.zeros_like(p)
    a, b, c = p[quads[:, 0]], p[quads[:, 1]], p[quads[:, 2]]
    fn = np.cross(b - a, (p[quads[:, 3]] if quads.shape[1] == 4 else c) - a)
    for k in range(quads.shape[1]):
        np.add.at(n, quads[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)


def _grid_normal_y(yy, xs, zs):
    gz, gx = np.gradient(yy, zs, xs)
    return 1.0 / np.sqrt(1.0 + gx * gx + gz * gz)


def shape_rock(p, n, amount=1.0):
    """
    Weather a stone surface: horizontal beds of different hardness, vertical joints, broken blocks and pitting.
    p, n = positions and normals (N, 3), Three.js axes. Returns the new positions and how deep in a crack each is.
    """
    amount = np.broadcast_to(np.asarray(amount, dtype=np.float64), p.shape[:1])
    warp = (_fbm3(p * 0.11, 2, 5) - 0.5) * 2.6
    bed = (p[:, 1] + warp) / 0.95
    k = np.floor(bed).astype(np.int64)
    f = bed - k
    lay0, lay1 = _hash3(k, k * 0, k * 0, 3), _hash3(k + 1, k * 0, k * 0, 3)
    hard = _lerp(lay0, lay1, smooth3((f - 0.78) / 0.22))
    groove = np.exp(-(((f - 0.88) / 0.075) ** 2)) * _hash3(k, k * 0 + 1, k * 0, 9)
    q = p * np.array([0.46, 0.62, 0.46]) + (_fbm3(p * 0.6, 2, 23)[:, None] - 0.5) * 0.7
    border, _, block = _cells3(q, 41)
    joint = np.exp(-border / 0.055)
    flat = n * np.array([1.0, 0.15, 1.0])  # beds stick out sideways
    side = np.linalg.norm(flat, axis=1)
    big = _fbm3(p * 0.33, 3, 61) - 0.5
    fine = _fbm3(p * 1.7, 2, 71) - 0.5
    out = (hard - 0.5) * 0.75 * side - groove * 0.20 * side + (block - 0.5) * 0.42 - joint * 0.26 + big * 1.1 + fine * 0.22
    return p + flat * (amount * out)[:, None], np.clip(joint * 0.75 + groove * 0.8, 0.0, 1.0)


# Places that must stay free of raised plant cover: (side, s0, s1, d0, d1)
def _open_ground(d, s):
    """1 where plants may grow, 0 on pavements, behind vans and ramps, around the house and the boats."""
    ad, east = np.abs(d), d > 0
    keep = np.ones_like(d, dtype=np.float64)

    def block(mask_side, s0, s1, d0, d1, soft=0.9):
        nonlocal keep
        out = np.maximum(np.maximum(s0 - s, s - s1), np.maximum(d0 - ad, ad - d1))
        keep = keep * np.where(mask_side, np.clip(out / soft, 0.0, 1.0), 1.0)

    for sp in PULLOUT_SPECS:
        block(east == (sp["side"] > 0), sp["z_center"] - 5.0, sp["z_center"] + 5.0, 0.0, 13.7)
    for qp in QUARTERPIPE_SPECS:
        block(east == (qp["side"] > 0), qp["z_center"] - 0.5 * qp["length"], qp["z_center"] + 0.5 * qp["length"], 0.0, 10.7, 0.5)
    block(~east, -113.5, -92.5, 0.0, 18.4)
    block(east, 5.2, 11.4, 12.6, 16.6)  # fishing boat
    block(~east, -200.0, 26.0, 0.0, 11.0, 0.5)  # parapet and sky-deck
    return keep


def _trail(d, s):
    """Worn footpaths: one along the road, one winding up the hill."""
    p1 = np.abs(d - (15.0 + 1.3 * np.sin(s * 0.085 + 0.7) + 0.6 * np.sin(s * 0.23)))
    p2 = np.abs(np.sin(s * 0.055 + np.cos(d * 0.04) * 1.6) * 9.0 + (d - 27.0))
    return np.maximum(np.exp(-((p1 / 0.55) ** 2)), np.exp(-((p2 / 0.7) ** 2)))


def plant_cover(d, s):
    """0 bare soil .. 1 closed carpet of plants."""
    big = _fbm_2d(d * 0.10 + 31.0, s * 0.10 + 7.0, 3, 811) / 0.875
    small = _fbm_2d(d * 0.52 + 3.0, s * 0.52 + 71.0, 3, 823) / 0.875
    edge = np.maximum(np.abs(d) - 10.4, 0.0)
    v = 0.62 * big + 0.38 * small + 0.16 - 0.16 * np.exp(-edge / 1.6)
    return smooth3((v - 0.45) / 0.11) * (1.0 - 0.95 * _trail(d, s))


def _srgb(*c):
    return np.array(c, dtype=np.float64)


def headland_paint(p, ny, crack=None):
    """Vertex colour (sRGB, alpha = soil / plant share) from position (road coordinates) and steepness."""
    d, y, s = p[..., 0], p[..., 1], p[..., 2]
    ny = np.asarray(ny)
    mix = lambda a, b, t: a + (b - a) * np.clip(t, 0.0, 1.0)[..., None]
    n1 = _fbm_2d(d * 0.06 + 5.0, s * 0.06 + 1.0, 3, 901) / 0.875
    n2 = _fbm_2d(d * 0.21 + y * 0.13, s * 0.21 - 4.0, 3, 907) / 0.875
    n3 = _fbm_2d(d * 0.75, s * 0.75 + y * 0.4, 2, 911) / 0.75
    # Stone: warm ochre to grey limestone in beds, lichen on ledges, wet and dark at the sea
    bed = _fbm_2d(y * 0.55 + n1 * 2.0, d * 0.012 + s * 0.012, 3, 919) / 0.875
    stone = mix(_srgb(0.66, 0.58, 0.47), _srgb(0.66, 0.49, 0.33), (bed - 0.44) * 5.0)
    stone = mix(stone, _srgb(0.55, 0.54, 0.51), (n2 - 0.50) * 4.5)
    stone = mix(stone, _srgb(0.62, 0.57, 0.36), (ny - 0.45) * 1.2 * np.clip((n3 - 0.46) * 5.0, 0.0, 1.0))
    wet = smooth3((OCEAN_Y + 5.5 + 2.5 * n2 - y) / 3.0)
    stone = stone * (1.0 - 0.55 * wet)[..., None]
    if crack is not None:
        stone = stone * (1.0 - 0.62 * crack)[..., None]
    # Soil and plants
    cover = plant_cover(d, s)
    soil = mix(_srgb(0.63, 0.48, 0.34), _srgb(0.57, 0.39, 0.26), (n2 - 0.40) * 4.0)
    green = mix(_srgb(0.36, 0.39, 0.19), _srgb(0.43, 0.39, 0.22), (n1 - 0.44) * 6.0)
    green = mix(green, _srgb(0.28, 0.32, 0.16), (n3 - 0.50) * 4.0)
    green = mix(green, _srgb(0.42, 0.33, 0.19), (n2 - 0.56) * 6.0)
    ground = mix(soil, _srgb(0.58, 0.51, 0.31), cover * 2.2)
    ground = mix(ground, green, (cover - 0.40) * 2.4)
    # Beach
    beach = smooth3((-44.0 - d) / 14.0) * (1.0 - smooth3((s - 55.0) / 35.0)) * smooth3((OCEAN_Y + 4.2 - y) / 1.2)
    ground = mix(ground, _srgb(0.80, 0.72, 0.58), beach)
    # Stone where it is steep, with a ragged border
    share = smooth3((ny + 0.16 * (n3 - 0.5) + 0.10 * (n2 - 0.5) - 0.63) / 0.13) * smooth3((y - OCEAN_Y - 9.0 - 4.0 * n1) / 3.0)
    share = np.maximum(share, beach)
    if crack is not None:
        share = share * (1.0 - 0.3 * crack)
    return np.concatenate([np.clip(mix(stone * 1.12, ground, share), 0.0, 1.0), share[..., None]], axis=-1)


def _headland_part(p, faces, crack=None, keep=None):
    """Fine Blender mesh with painted vertices; keep = per vertex resistance against the reduction (0..1)."""
    n = _mesh_normals(p, faces)
    me = bpy.data.meshes.new("part")
    me.from_pydata(np.stack([p[:, 0], -p[:, 2], p[:, 1]], axis=1).tolist(), [], faces.tolist())
    col = headland_paint(p, n[:, 1], crack)
    ca = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    lin = np.concatenate([np.where(col[:, :3] > 0.04045, ((col[:, :3] + 0.055) / 1.055) ** 2.4, col[:, :3] / 12.92), col[:, 3:]], axis=1)
    ca.data.foreach_set("color", lin.astype(np.float32).ravel())
    ob = bpy.data.objects.new("part", me)
    bpy.context.collection.objects.link(ob)
    if keep is not None:
        vg = ob.vertex_groups.new(name="keep")
        lv = np.rint(np.clip(keep, 0.0, 1.0) * 10).astype(int)
        for w in range(11):
            idx = np.nonzero(lv == w)[0]
            if len(idx):
                vg.add(idx.tolist(), w / 10.0, "REPLACE")
    return ob


def _reduce(ob, tris):
    """Decimate to about this many triangles, keeping the vertices on the edges of the rock."""
    have = sum(len(f.vertices) - 2 for f in ob.data.polygons)
    if have > tris:
        mod = ob.modifiers.new("dec", "DECIMATE")
        mod.ratio = tris / have
        mod.use_collapse_triangulate = True
        if ob.vertex_groups:
            mod.vertex_group, mod.invert_vertex_group, mod.vertex_group_factor = "keep", True, 1.0
        me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        old = ob.data
        ob.modifiers.clear()
        ob.vertex_groups.clear()
        ob.data = me
        bpy.data.meshes.remove(old)
    return ob


def _join_parts(parts, name, mat):
    """Merge parts into one smooth-shaded object; only real breaks stay sharp."""
    bm = bmesh.new()
    for ob in parts:
        bm.from_mesh(ob.data)
        me = ob.data
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.meshes.remove(me)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.validate()
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.set_sharp_from_angle(angle=math.radians(58.0))
    return _create_obj(name, me, [mat])


def _ico(subdiv):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    v = np.array([(q.co.x, q.co.z, -q.co.y) for q in bm.verts])
    f = np.array([[q.index for q in fc.verts] for fc in bm.faces])
    bm.free()
    return v, f


def _headland_grid():
    """Cliffs, hill, beach and the raised plant cover beside the road as one displaced height grid."""
    xs = np.concatenate([
        np.linspace(-145.0, -62.0, 14, endpoint=False), np.linspace(-62.0, -44.0, 24, endpoint=False),
        np.linspace(-44.0, -10.5, 84, endpoint=False), np.linspace(-10.5, 10.5, 12, endpoint=False),
        np.linspace(10.5, 34.0, 59, endpoint=False), np.linspace(34.0, 66.0, 44, endpoint=False), np.linspace(66.0, 145.0, 16),
    ])
    zs = np.concatenate([
        np.linspace(-175.0, -124.0, 26, endpoint=False), np.linspace(-124.0, 58.0, 440, endpoint=False),
        np.linspace(58.0, 98.0, 60, endpoint=False), np.linspace(98.0, 125.0, 10),
    ])
    xs = np.unique(np.concatenate([xs, [LIDAR_MIN_X, LIDAR_MAX_X]]))
    zs = np.unique(np.concatenate([zs, [LIDAR_MIN_Z]]))
    nx, nz = len(xs), len(zs)
    XX, ZZ = np.meshgrid(xs, zs)
    aX = np.abs(XX)

    dx_out = np.maximum(aX - LIDAR_MAX_X, 0.0)
    dz_out = np.maximum(np.maximum(LIDAR_MIN_Z - ZZ, ZZ - LIDAR_MAX_Z), 0.0)
    d_out = np.hypot(dx_out, dz_out)
    _, det = evaluate_surface_details(np.clip(XX, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(ZZ, LIDAR_MIN_Z, LIDAR_MAX_Z))
    edge_y = det["y_base_terrain"]

    west_drop = smoothstep5((-18.0 - XX) / 22.0)
    fort_support = 1.0 - smoothstep5((np.hypot(XX * 0.9, ZZ - 66.0) - 16.0) / 14.0)
    south_drop = smoothstep5((ZZ - 48.0) / 20.0) * (1.0 - 0.85 * fort_support)
    cliff_drop = np.maximum(west_drop, south_drop)
    east_hill = smoothstep5((XX - 18.0) / 48.0) * (1.0 - smoothstep5((ZZ - 34.0) / 34.0))
    north_hill = smoothstep5((-114.0 - ZZ) / 46.0) * (1.0 - west_drop)
    beach_mask = smoothstep5((-44.0 - XX) / 14.0) * (1.0 - smoothstep5((ZZ - 55.0) / 35.0))
    beach_y = OCEAN_Y + 2.6 * (1.0 - smoothstep5((-48.0 - XX) / 55.0)) - 1.2 * smoothstep5((-95.0 - XX) / 25.0)

    y = edge_y * (1.0 - cliff_drop) + (OCEAN_Y - 2.2) * cliff_drop + 21.5 * east_hill + 13.5 * north_hill

    # Rounded, uneven slopes; craggier towards the sea
    free = smoothstep5(d_out / 4.5) * (1.0 - beach_mask)
    crag = np.clip(cliff_drop * 1.6, 0.0, 1.0)
    swell = (_fbm_2d(XX * 0.045 + 7.2, ZZ * 0.045 + 4.1, 3, 71) - 0.44) * 9.0 + (_fbm_2d(XX * 0.17, ZZ * 0.17, 3, 73) - 0.44) * 2.2
    ridge = (_ridged_fbm_2d(XX * 0.036 + 7.2, ZZ * 0.036 + 4.1, octaves=4, seed=71) - 0.42) * 7.2
    y = y + free * (swell * (1.0 - 0.6 * crag) + ridge * crag)

    # Bands of bedrock breaking out of the slope: treads and risers instead of an even grade
    exposed = np.maximum(crag, smooth3((_fbm_2d(XX * 0.035 + 2.0, ZZ * 0.055 + 9.0, 3, 79) / 0.875 - 0.56) / 0.10))
    step = 3.3
    yw = (y + (_fbm_2d(XX * 0.05 + 1.5, ZZ * 0.05 - 2.0, 2, 91) - 0.37) * 3.5) / step
    fr = yw - np.floor(yw)
    y = y + (smooth3((fr - 0.42) / 0.42) - fr) * step * 0.85 * exposed * free
    y = y * (1.0 - beach_mask) + np.maximum(y, beach_y) * beach_mask

    # Beside the road the grid lies just under the riding terrain and only rises above it as a cushion of plants
    cover = plant_cover(XX, ZZ) * _open_ground(XX, ZZ)
    _, near, _ = _cells3(np.stack([XX * 0.95, ZZ * 0.0 + 0.5, ZZ * 0.95], axis=-1), 97)
    hump = np.clip(1.0 - near * near * 1.5, 0.0, 1.0) * (0.55 + 0.9 * _fbm_2d(XX * 0.3, ZZ * 0.3, 2, 101))
    far = smooth3((aX - 11.0) / 3.5)
    carpet = -0.32 + smooth3((cover - 0.15) / 0.5) * (0.36 + 0.05 * hump + far * (0.05 + 0.26 * hump))
    rim = np.where(ZZ < 19.0, 10.5, 16.4)
    on_land = (ZZ > LIDAR_MIN_Z) & (aX < LIDAR_MAX_X) & (ZZ < 52.0)
    seam = np.maximum(smooth3((aX - 16.4) / 1.3), smooth3((LIDAR_MIN_Z + 1.9 - ZZ) / 1.5))
    lift = np.where(on_land, _lerp(np.where(aX > rim, carpet, -0.45), np.maximum(carpet, 0.03), seam), 0.0)
    slope_free = _grid_normal_y(y, xs, zs)
    y = y + np.where(on_land, lift, np.maximum(carpet, 0.03) * smooth3((slope_free - 0.72) / 0.12) * (1.0 - beach_mask) * np.where(ZZ < 52.0, 1.0, 0.4))
    y = np.where((aX < 15.0) & (ZZ >= 49.0) & (ZZ <= 79.0), np.minimum(y, -2.8), y)  # below the courtyard pool
    skip = ((aX < rim - 0.2) & (ZZ > LIDAR_MIN_Z + 2.4) & (ZZ < 50.0))

    p = np.stack([XX, y, ZZ], axis=-1).reshape(-1, 3)
    idx = np.arange(nx * nz).reshape(nz, nx)
    quads = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], axis=-1).reshape(-1, 4)
    quads = quads[~skip.ravel()[quads].all(axis=1)]
    n = _mesh_normals(p, quads)
    steep = smooth3((0.80 - n[:, 1]) / 0.22) * free.ravel()
    p2, crack = shape_rock(p, n, steep)
    # Reduce little beside the road, a lot far away
    dist = np.maximum(aX - 18.0, 0.0) + np.maximum(np.maximum(-124.0 - ZZ, ZZ - 60.0), 0.0)
    keep = np.clip(1.0 - dist / 50.0, 0.0, 1.0).ravel() * 0.75
    used = np.unique(quads)
    lut = np.full(len(p2), -1)
    lut[used] = np.arange(len(used))
    return _reduce(_headland_part(p2[used], lut[quads], (crack * steep)[used], keep[used]), 78000)


def _soft_limit(v, lo):
    """v pushed above lo with a rounded shoulder instead of a flat cut."""
    return np.where(v > lo + 1.0, v, lo + np.exp(np.minimum(v - lo - 1.0, 0.0)))


# (d, s, half size d, height, half size s, yaw, foot below the ground)
OUTCROP_SPECS = [
    # Hill side
    (24.0, -109.0, 4.6, 5.2, 6.4, 0.14, -0.40), (16.6, -87.0, 3.0, 3.6, 3.8, 0.12, -0.40),
    (17.0, -68.0, 4.2, 4.6, 5.6, -0.12, -0.45), (15.6, -56.0, 3.4, 3.4, 4.6, 0.10, -0.35),
    (24.5, -92.0, 6.0, 6.4, 7.6, 0.16, -0.60), (25.5, -65.0, 6.2, 6.8, 7.8, -0.14, -0.60),
    (14.8, -45.5, 2.8, 2.4, 3.8, 0.12, -0.35), (18.8, -36.0, 4.0, 4.2, 5.6, -0.08, -0.45),
    (20.5, -27.0, 7.6, 13.5, 8.2, 0.15, -0.60),  # headland the rock arch grows out of
    (15.2, -17.0, 3.0, 3.0, 4.2, -0.10, -0.35), (24.0, -10.0, 5.6, 6.0, 7.0, -0.12, -0.60),
    (22.5, 11.0, 4.6, 4.8, 5.6, 0.14, -0.55), (17.6, 22.5, 3.6, 3.0, 4.6, -0.18, -0.40), (22.0, 33.0, 4.6, 3.8, 5.6, -0.22, -0.45),
    # Seaward side: low ledges, the ocean stays in view
    (-15.8, -113.6, 3.2, 1.9, 3.0, -0.10, -0.50), (-18.4, -86.5, 3.6, 2.2, 5.0, 0.12, -0.70),
    (-15.4, -72.5, 3.2, 1.9, 4.2, -0.14, -0.55), (-15.4, -57.0, 3.0, 1.7, 3.8, 0.10, -0.50),
    (-15.2, -41.5, 2.8, 1.7, 3.6, -0.12, -0.45), (-15.0, -12.5, 2.8, 1.6, 3.8, 0.14, -0.45),
    (-15.2, 5.0, 3.0, 1.8, 3.6, 0.09, -0.50), (-18.8, 17.0, 3.8, 2.2, 4.4, -0.14, -0.75), (-19.4, 28.0, 3.8, 2.4, 4.8, 0.22, -0.80),
    # Promontory under the fort
    (-17.5, 53.5, 5.6, 8.5, 6.8, 0.25, -5.2), (-19.5, 64.0, 6.4, 10.5, 7.8, -0.18, -6.5), (-14.0, 76.5, 6.8, 11.0, 7.2, 0.32, -7.2),
    (17.5, 54.5, 5.8, 8.2, 6.6, -0.24, -5.0), (19.2, 66.0, 6.2, 9.8, 7.5, 0.20, -6.2), (11.5, 78.5, 6.5, 10.8, 7.0, -0.28, -7.0),
    (0.5, 86.5, 7.4, 12.0, 6.5, 0.05, -7.8),
]
SEA_STACKS = [(-54.0, 74.0, 9.8, 12.2), (-38.0, 92.0, 6.5, 8.4), (-74.0, 42.0, 7.8, 8.8), (26.0, 88.0, 8.4, 10.2)]


def _outcrop_parts():
    parts = []
    ball, faces = _ico(6)
    for i, (ox, oz, rx, ry, rz, yaw, foot) in enumerate(OUTCROP_SPECS):
        g = float(evaluate_surface_height(np.clip(ox, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(oz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        # Rounded block with an uneven outline and a sloping, flattened top
        r = 0.80 + 0.75 * (_fbm3(ball * 1.25 + 11.0 * i, 3, 131) - 0.5)
        up = ball[:, 1]
        top = np.where(up > 0.35, 0.35 + (up - 0.35) * 0.55, up)
        lx, lz = ball[:, 0] * rx * r, ball[:, 2] * rz * r
        c, sn = math.cos(yaw), math.sin(yaw)
        p = np.stack([ox + lx * c - lz * sn, g + foot + (top * (0.75 + 0.45 * r) + 0.35) * ry, oz + lx * sn + lz * c], axis=1)
        p, crack = shape_rock(p, _mesh_normals(p, faces), min(1.0, 0.28 + ry / 7.0))
        if abs(ox) < 26.0 and oz < 46.0:  # never into the skateable corridor
            sg = 1.0 if ox > 0 else -1.0
            p[:, 0] = sg * _soft_limit(sg * p[:, 0], 11.4 if oz < 22.0 else 15.6)
        below = p[:, 1] < g - 2.5 if oz < 46.0 else p[:, 1] < OCEAN_Y - 1.0
        keep_f = faces[~below[faces].all(axis=1)]
        parts.append(_reduce(_headland_part(p, keep_f, crack), int(np.clip(84 * (rx * ry + rz * ry), 900, 3600))))
    for i, (ox, oz, rad, h) in enumerate(SEA_STACKS):
        r = 0.86 + 0.8 * (_fbm3(ball * 1.4 + 7.0 * i, 3, 149) - 0.5)
        taper = 1.0 - 0.45 * np.clip(ball[:, 1], 0.0, 1.0)
        p = np.stack([ox + ball[:, 0] * rad * r * taper, OCEAN_Y - 1.5 + (ball[:, 1] + 1.0) * 0.5 * h, oz + ball[:, 2] * rad * r * taper], axis=1)
        p, crack = shape_rock(p, _mesh_normals(p, faces), 1.3)
        parts.append(_reduce(_headland_part(p, faces, crack), 1300))
    return parts


def _arch_part():
    """Natural limestone arch over the road: a tube swept over a flat-topped arc, the opening kept clear."""
    s0 = ARCH_SPEC["s"]
    y0 = float(evaluate_road_base_y(s0))
    n_len, n_ring = 230, 88
    a = np.pi * np.arange(n_len + 1)[:, None] / n_len  # 0 = hill foot, pi = seaward foot
    b = math.tau * np.arange(n_ring)[None, :] / n_ring
    ca, sa = np.cos(a), np.clip(np.sin(a), 0.0, 1.0)
    px = ARCH_SPEC["half_span"] * np.copysign(np.abs(ca) ** 0.62, ca)
    py = ARCH_SPEC["rise"] * sa**0.72 - 3.0 * (1.0 - sa) ** 4
    top = smooth3(sa * 1.15)
    r_in = ARCH_SPEC["r_leg"] * (1.0 - top) + ARCH_SPEC["r_top"] * top
    r_s = r_in * (1.05 + 0.25 * (1.0 - top))
    nl = np.hypot(ca, sa * 1.1)
    ux, uy = ca / nl, sa * 1.1 / nl
    ring = np.stack(np.broadcast_arrays(np.cos(b) * 1.1, np.sin(b) * 1.1, a * 5.2), axis=-1)
    lump = 0.94 + 0.75 * (_fbm3(ring + 40.0, 3, 163) - 0.5)
    wx = px + ux * np.cos(b) * r_in * lump
    wy = py + uy * np.cos(b) * r_in * lump
    wz = s0 + np.sin(b) * r_s * lump + 1.1 * np.sin(a * 2.1)
    p = np.stack([wx, y0 + wy, wz], axis=-1).reshape(-1, 3)
    i = np.arange(n_len)[:, None] * n_ring
    j = np.arange(n_ring)[None, :]
    jn = (j + 1) % n_ring
    faces = np.stack([i + j, i + jn, i + n_ring + jn, i + n_ring + j], axis=-1).reshape(-1, 4)
    n = _mesh_normals(p, faces)
    if n[np.argmax(p[:, 1]), 1] < 0.0:
        faces, n = faces[:, ::-1], -n
    p, crack = shape_rock(p, n, 0.95)
    # Never inside the opening (a little margin for the reduction)
    y = p[:, 1] - y0
    q = np.hypot(p[:, 0] / ARCH_SPEC["clear_w"], np.maximum(y, 0.0) / ARCH_SPEC["clear_h"]) / 1.025
    k = np.where(q < 1.12, _soft_limit((q - 1.0) * 8.0, 0.0) / 8.0 + 1.0, q) / np.maximum(q, 0.2)
    k = np.maximum(k, 1.0)
    p[:, 0] *= k
    p[:, 1] = y0 + np.where(y > 0.0, y * k, y)
    return _reduce(_headland_part(p, faces, crack), 8000)


def _tris(ob):
    ob.data.calc_loop_triangles()
    t = np.empty(len(ob.data.loop_triangles) * 3, dtype=np.int32)
    ob.data.loop_triangles.foreach_get("vertices", t)
    return t.reshape(-1, 3)


def _coords(ob):
    c = np.empty(len(ob.data.vertices) * 3, dtype=np.float32)
    ob.data.vertices.foreach_get("co", c)
    return c.reshape(-1, 3).astype(np.float64)


def _bvh(objs):
    from mathutils.bvhtree import BVHTree

    vs, fs, off = [], [], 0
    for ob in objs:
        v = _coords(ob)
        vs.append(v)
        fs.append(_tris(ob) + off)
        off += len(v)
    return BVHTree.FromPolygons(np.concatenate(vs).tolist(), np.concatenate(fs).tolist())


def _bake_occlusion(ob, tree, reach=5.0, rays=14):
    """Darken folds, cracks and the foot of the rocks in the vertex colours."""
    me = ob.data
    co = _coords(ob)
    nr = np.empty(len(co) * 3, dtype=np.float32)
    me.vertices.foreach_get("normal", nr)
    nr = nr.reshape(-1, 3)
    rng = np.random.RandomState(5)
    dirs = rng.normal(size=(rays, 3))
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    occ = np.zeros(len(co))
    near = (co[:, 0] > -60.0) & (co[:, 0] < 62.0) & (co[:, 1] < 126.0)
    for i in np.nonzero(near)[0]:
        n = nr[i]
        o = Vector(co[i] + n * 0.06)
        for d in dirs:
            v = d + n * 1.02  # cosine weighted
            hit = tree.ray_cast(o, Vector(v), reach)[3]
            if hit is not None:
                occ[i] += 1.0 - 0.6 * hit / reach
    ca = me.color_attributes["Col"]
    col = np.empty(len(co) * 4, dtype=np.float32)
    ca.data.foreach_get("color", col)
    col = col.reshape(-1, 4)
    col[:, :3] *= (1.0 - 0.66 * np.clip(occ / rays, 0.0, 1.0) ** 0.8)[:, None]
    ca.data.foreach_set("color", col.ravel())


def _build_boulders(tree, cliff_mat):
    """Broken limestone blocks, about half sunk into the slopes and lying where they would come to rest."""
    rng = np.random.RandomState(77)
    ball, faces = _ico(5)
    shapes = []
    for k in range(6):
        # Block: ball cut by a few worn planes, then weathered
        p = ball * (1.0 + 0.5 * (_fbm3(ball * 1.1 + 9.0 * k, 2, 171)[:, None] - 0.5))
        for _ in range(8):
            v = rng.normal(size=3)
            v /= np.linalg.norm(v)
            h = p @ v - rng.uniform(0.52, 0.74)
            p = p - v[None, :] * (np.log1p(np.exp(np.clip(h * 26.0, -40, 40))) / 26.0)[:, None]
        p = p * np.array([1.15, rng.uniform(0.62, 0.88), 0.92])
        q, crack = shape_rock(p * 2.4 + 50.0 * k, _mesh_normals(p, faces), 0.42)
        p = (q - 50.0 * k) / 2.4
        part = _reduce(_headland_part(p, faces, crack), 420)
        shapes.append((_coords(part), _tris(part), np.array([tuple(c.color) for c in part.data.color_attributes["Col"].data])))
        me = part.data
        bpy.data.objects.remove(part, do_unlink=True)
        bpy.data.meshes.remove(me)

    vs, fs, cs, off, placed = [], [], [], 0, []
    for _ in range(9000):
        if len(placed) >= 150:
            break
        d = rng.uniform(11.8, 38.0) if rng.rand() < 0.62 else -rng.uniform(12.2, 27.0)
        s = rng.uniform(-120.0, 48.0)
        if _open_ground(np.array(d), np.array(s)) < 0.99 or (s > 19.0 and abs(d) < 18.6):
            continue
        loc, nrm, _, _ = tree.ray_cast(Vector((d, -s, 60.0)), Vector((0, 0, -1)))
        if loc is None or loc.z < -8.0 or not 0.62 < nrm.z < 0.97:
            continue
        size = 0.22 + 0.85 * rng.rand() ** 2.6
        if any((d - a) ** 2 + (s - b) ** 2 < (1.4 * (size + c)) ** 2 for a, b, c in placed):
            continue
        placed.append((d, s, size))
        v, f, c = shapes[rng.randint(len(shapes))]
        up = (Vector((0, 0, 1)) + nrm).normalized()
        rot = np.array((up.to_track_quat("Z", "Y") @ Euler((rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), rng.uniform(0, 6.28))).to_quaternion()).to_matrix())
        w = (v * size * rng.uniform(0.85, 1.15, 3)) @ rot.T + np.array(loc) - np.array(up) * size * rng.uniform(0.02, 0.22)
        p3 = np.stack([w[:, 0], w[:, 2], -w[:, 1]], axis=1)
        n3 = _mesh_normals(p3, f)
        col = headland_paint(p3, np.minimum(n3[:, 1], 0.55))  # bare stone
        lin = col.copy()
        lin[:, :3] = col[:, :3] ** 2.2 * (0.55 + 0.45 * np.clip((w[:, 2] - loc.z) / (0.35 * size), 0.0, 1.0))[:, None]
        lin[:, :3] *= np.clip(c[:, :3].mean(axis=1) / max(1e-3, np.percentile(c[:, :3].mean(axis=1), 80)), 0.35, 1.1)[:, None]
        # Soil creeps up at the foot
        lin[:, 3] = np.clip(0.75 - (w[:, 2] - loc.z) / (0.22 * size + 0.05), 0.0, 0.75)
        vs.append(w)
        fs.append(f + off)
        cs.append(lin)
        off += len(w)
    me = bpy.data.meshes.new("Nazare_Scattered_Boulders")
    me.from_pydata(np.concatenate(vs).tolist(), [], np.concatenate(fs).tolist())
    ca = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    ca.data.foreach_set("color", np.clip(np.concatenate(cs), 0.0, 1.0).astype(np.float32).ravel())
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.set_sharp_from_angle(angle=math.radians(50.0))
    return _create_obj("Nazare_Scattered_Boulders", me, [cliff_mat]), placed


# Plant kinds = cells of the leaf atlas painted in ImGefildeScene.ts
P_ICEPLANT, P_ICEPLANT_FLOWER, P_SCRUB, P_HEATH, P_GRASS, P_DRY_GRASS = range(6)


def _build_plant_points(tree, boulders, foliage_mat):
    """
    One small triangle per plant: corner 0 = foot, corner 1 = foot + up * height, corner 2 = foot + sideways * half width.
    Colour = tint, alpha = kind. ImGefildeScene.ts turns them into instanced leaf clusters.
    """
    rng = np.random.RandomState(404)
    step = 0.46
    dd, ss = np.meshgrid(np.concatenate([np.arange(-30.0, -10.2, step), np.arange(10.2, 40.0, step)]), np.arange(-121.0, 62.0, step))
    d = dd.ravel() + rng.uniform(-0.5, 0.5, dd.size) * step
    s = ss.ravel() + rng.uniform(-0.5, 0.5, dd.size) * step
    ad = np.abs(d)
    cover = plant_cover(d, s)
    ok = _open_ground(d, s)
    dens = np.where(cover > 0.55, 0.95, 0.30 * smooth3(cover / 0.5) + 0.05) * ok
    dens *= np.clip(1.15 - (ad - 14.0) / 24.0, 0.16, 1.0)
    dens *= np.where((s > 19.0) & (ad < 17.4), 0.0, 1.0) * np.where((s > 50.0) & (ad < 16.0), 0.0, 1.0)
    pick = rng.rand(len(d)) < dens
    d, s, cover = d[pick], s[pick], cover[pick]
    n1 = _fbm_2d(d * 0.13 + 50.0, s * 0.13, 2, 951) / 0.75
    n2 = _fbm_2d(d * 0.30, s * 0.30 + 20.0, 2, 953) / 0.75
    tint = headland_paint(np.stack([d, np.zeros_like(d), s], axis=-1), np.ones_like(d))[:, :3]
    verts, cols = [], []
    counts = [0] * 6

    def add(pos, up, h, w, kind, col):
        a = rng.uniform(0.0, math.tau)
        side = Vector((math.cos(a), math.sin(a), 0.0))
        side = (side - up * side.dot(up)).normalized()
        verts.extend([tuple(pos), tuple(pos + up * h), tuple(pos + side * w)])
        lin = [float(c) ** 2.2 for c in np.clip(col, 0.02, 1.0)]
        cols.extend([(*lin, (kind + 0.5) / 8.0)] * 3)
        counts[kind] += 1

    for i in range(len(d)):
        loc, nrm, _, _ = tree.ray_cast(Vector((d[i], -s[i], 60.0)), Vector((0, 0, -1)))
        if loc is None or nrm.z < 0.66 or loc.z < -9.0:
            continue
        r = rng.rand()
        edge = float(smooth3((abs(d[i]) - 10.8) / 2.6))  # ankle-low next to the riding surface
        if cover[i] < 0.55:
            kind = P_DRY_GRASS if r < 0.75 else P_GRASS
            h, w = rng.uniform(0.16, 0.34), rng.uniform(0.16, 0.30)
            col = _srgb(0.62, 0.55, 0.34) if kind == P_DRY_GRASS else _srgb(0.45, 0.47, 0.24)
        elif n1[i] > 0.52:
            flower = n2[i] > 0.56 and r < 0.55
            kind = P_ICEPLANT_FLOWER if flower else P_ICEPLANT
            h, w = rng.uniform(0.15, 0.26), rng.uniform(0.34, 0.58)
            col = tint[i] * rng.uniform(1.0, 1.25) + _srgb(0.03, 0.05, 0.0)
        elif r < 0.52:
            kind = P_SCRUB
            h, w = rng.uniform(0.24, 0.50), rng.uniform(0.34, 0.62)
            col = tint[i] * rng.uniform(0.92, 1.2)
        elif r < 0.85:
            kind = P_HEATH
            h, w = rng.uniform(0.20, 0.38), rng.uniform(0.30, 0.55)
            col = tint[i] * rng.uniform(0.95, 1.2) + _srgb(0.05, 0.02, 0.01)
        else:
            kind = P_GRASS
            h, w = rng.uniform(0.25, 0.45), rng.uniform(0.18, 0.32)
            col = _srgb(0.50, 0.50, 0.27)
        k = 0.45 + 0.55 * edge
        up = (Vector((0, 0, 1)) * 1.5 + nrm).normalized()
        add(loc - up * 0.03, up, h * k, w * (0.6 + 0.4 * edge), kind, col)
    # Grass around the foot of the boulders and in the corners of the fort courtyard
    for bd, bs, size in boulders:
        for _ in range(int(3 + 6 * size)):
            a = rng.uniform(0.0, math.tau)
            q = Vector((bd + math.cos(a) * size * 1.05, -bs + math.sin(a) * size * 1.05, 60.0))
            loc, nrm, _, _ = tree.ray_cast(q, Vector((0, 0, -1)))
            if loc is not None and nrm.z > 0.6:
                add(loc, Vector((0, 0, 1)), rng.uniform(0.18, 0.34), rng.uniform(0.16, 0.28), P_DRY_GRASS if rng.rand() < 0.5 else P_GRASS, _srgb(0.55, 0.51, 0.30))
    for wx, wz in [(-11.4, 56.0), (-11.5, 59.5), (-11.3, 68.5), (-10.8, 73.6), (-7.2, 74.8), (11.4, 56.2), (11.5, 61.0), (11.3, 69.2), (10.6, 73.5), (6.8, 74.8)]:
        for _ in range(3):
            add(Vector((wx + rng.uniform(-0.2, 0.2), -wz + rng.uniform(-0.2, 0.2), 0.0)), Vector((0, 0, 1)), rng.uniform(0.18, 0.32), 0.2, P_GRASS, _srgb(0.42, 0.46, 0.24))

    # Shuffled, so that drawing only the first part (Low quality) thins them out evenly
    order = rng.permutation(len(verts) // 3)
    idx = (order[:, None] * 3 + np.arange(3)).ravel()
    me = bpy.data.meshes.new("Nazare_Plant_Points")
    me.from_pydata(np.array(verts)[idx].tolist(), [], np.arange(len(idx)).reshape(-1, 3).tolist())
    ca = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    ca.data.foreach_set("color", np.array(cols, dtype=np.float32)[idx].ravel())
    _create_obj("Nazare_Plant_Points", me, [foliage_mat])
    return counts


def build_headland(cliff_mat, grass_mat, foliage_mat):
    t0 = time.time()
    cliffs = _join_parts([_headland_grid()], "Nazare_Cliffs_And_Beach", cliff_mat)
    arch = _arch_part()
    # The reduced arch must still leave the opening free
    ac = _coords(arch)
    ay = np.maximum(ac[:, 2] - float(evaluate_road_base_y(ARCH_SPEC["s"])), 0.0)
    clear = float(np.hypot(ac[:, 0] / ARCH_SPEC["clear_w"], ay / ARCH_SPEC["clear_h"]).min())
    assert clear >= 1.0, f"arch reaches into its opening ({clear:.3f})"
    rocks = _join_parts(_outcrop_parts() + [arch], "Nazare_Cliff_Outcrops", cliff_mat)
    for ob in (cliffs, rocks):
        c = _coords(ob)
        inside = (np.abs(c[:, 0]) < 10.31) & (c[:, 1] > -20.0) & (c[:, 1] < 111.0)
        g = evaluate_surface_height(c[:, 0], np.clip(-c[:, 1], LIDAR_MIN_Z, LIDAR_MAX_Z))
        over = (c[:, 2] - g)[inside]
        assert not np.any((over > 0.0) & (over < 3.6)), f"{ob.name} reaches into the corridor"  # higher up is the arch
    # Tiny carrier so that the ground textures travel in the GLB (buried under the fort)
    me = bpy.data.meshes.new("Nazare_Ground_Textures")
    me.from_pydata([(0, -66, -9), (0.1, -66, -9), (0, -66.1, -9)], [], [(0, 1, 2)])
    me.uv_layers.new(name="UVMap")
    _create_obj("Nazare_Ground_Textures", me, [grass_mat])

    terrain = bpy.data.objects["Nazare_Playable_Terrain"]
    tree = _bvh([cliffs, rocks, terrain])
    for ob in (cliffs, rocks):
        _bake_occlusion(ob, tree)
    stones, placed = _build_boulders(tree, cliff_mat)
    counts = _build_plant_points(tree, placed, foliage_mat)
    print(
        f"  Headland: cliffs {len(_tris(cliffs)):,} tris, outcrops + arch {len(_tris(rocks)):,}, {len(placed)} boulders {len(_tris(stones)):,}, "
        f"arch clearance x{clear:.3f}, plants {sum(counts):,} (ice plant {counts[0]}, flowering {counts[1]}, scrub {counts[2]}, "
        f"heath {counts[3]}, grass {counts[4]}, dry {counts[5]}) in {time.time() - t0:.1f}s"
    )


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
# 6. Authentic Nazaré Utility Poles + Overhead Wires,
#    Low Dark-Stone Parapet Wall + Galvanized Railings & Concrete Jersey Barriers
#    (Smooth green blob cushions DELETED -> replaced by Step-3 Geometry Nodes Scatter!)
# ---------------------------------------------------------------------------
def build_coastal_greenery_and_props(mats):
    """
    100% authentic Nazaré headland infrastructure matching real location photos:
      - Weathered Portuguese wooden/concrete utility poles + thin sagging black overhead power cables
      - Low dark-stone parapet wall + galvanized double-bar metal pipe railings
      - Weathered grey concrete Jersey barriers near the Fortress Plaza edge
    mats: [0:unused_placeholder, 1:timber, 2:concrete_curb, 3:pole_wood, 4:cable_black, 5:galv_metal, 6:parapet_stone]
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    # ------------------------------------------------------------------
    # B. Weathered Portuguese Wooden/Concrete Utility Poles + Sagging Black Overhead Power Cables!
    #    Iconic real-Nazaré visual signature from Photos 1, 2, 3, 4, 5!
    # ------------------------------------------------------------------
    west_poles = [
        (-11.8, -108.0),
        (-11.8, -79.0),
        (-11.8, -52.0),
        (-11.8, -21.0),
        (-12.2, 7.5),
        (-14.6, 29.0),
        (-11.2, 47.5),
    ]
    east_poles = [
        (11.3, -106.6),
        (11.6, -84.5),
        (12.0, -48.0),
        (12.2, -14.0),
        (12.6, 23.0),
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

    # No wires through the rock arch
    def _spans_arch(a, b):
        return a[2] < ARCH_SPEC["s"] < b[2]

    for i in range(len(west_tops) - 1):
        if _spans_arch(west_tops[i], west_tops[i + 1]):
            continue
        _string_catenary_wires(west_tops[i], west_tops[i + 1], sag=0.62, n_segs=10)
    for i in range(len(east_tops) - 1):
        if _spans_arch(east_tops[i], east_tops[i + 1]):
            continue
        _string_catenary_wires(east_tops[i], east_tops[i + 1], sag=0.62, n_segs=10)
    # Iconic diagonal power lines crossing from West pole to Fort entrance corner (Photo 3!)
    _string_catenary_wires(west_tops[-1], (-8.8, 5.8, 52.2), sag=0.45, n_segs=8)
    _string_catenary_wires(east_tops[-1], (9.2, 5.8, 52.0), sag=0.55, n_segs=8)

    # ------------------------------------------------------------------
    # C. Low Dark-Stone Parapet Wall + Galvanized Metal Pipe Railing
    #    Directly matching frame_01.jpg & frame_05.jpg along the seaward/right cliffside
    #    and continuing around the Fortress Plaza rim!
    #    mats: [0:scrub, 1:timber, 2:curb, 3:pole_wood, 4:cable, 5:galv_metal, 6:parapet_stone]
    # ------------------------------------------------------------------
    # Seaward (-X) low dark-stone parapet wall + galvanized double-bar pipe railing (z = -110 .. +25.5)
    # Skips the west house, van pullouts (-86, +15.5), quarterpipes (-77, -36, 0) and the rock arch (-28)
    seaward_runs = [(-94.0, -92.0), (-69.0, -43.5), (-22.5, -7.5), (7.5, 10.5), (20.5, 25.5)]
    for z_start, z_end in seaward_runs:
        n_segs = max(2, int(round((z_end - z_start) / 2.4)))
        for k in range(n_segs):
            za = z_start + (z_end - z_start) * (k / float(n_segs))
            zb = z_start + (z_end - z_start) * ((k + 1) / float(n_segs))
            zm = 0.5 * (za + zb)
            seg_len = zb - za
            bx = -10.8
            ya = float(evaluate_surface_height(bx, za))
            yb = float(evaluate_surface_height(bx, zb))
            ym = 0.5 * (ya + yb)
            pitch_seg = math.atan2(ya - yb, seg_len)
            # Low dark-stone parapet wall (0.58m tall, 0.42m thick)
            _add_box(bm, (bx, ym + 0.28, zm), (0.42, 0.62, seg_len + 0.05), rot_euler=(pitch_seg, 0.0, 0.0), mat_idx=6)
            # Weathered stone coping slab on top of parapet
            _add_box(bm, (bx, ym + 0.61, zm), (0.48, 0.07, seg_len + 0.06), rot_euler=(pitch_seg, 0.0, 0.0), mat_idx=2)
            # Galvanized metal double-bar pipe railing atop/beside parapet (frame_01 & frame_05!)
            _add_box(bm, (bx + 0.24, ym + 0.96, zm), (0.045, 0.045, seg_len + 0.04), rot_euler=(pitch_seg, 0.0, 0.0), mat_idx=5)
            _add_box(bm, (bx + 0.24, ym + 0.62, zm), (0.038, 0.038, seg_len + 0.04), rot_euler=(pitch_seg, 0.0, 0.0), mat_idx=5)
            # Vertical galvanized stanchion post at segment start
            _add_box(bm, (bx + 0.24, ya + 0.50, za), (0.045, 1.00, 0.045), mat_idx=5)
        # End stanchion post
        y_end = float(evaluate_surface_height(-10.8, z_end))
        _add_box(bm, (-10.8 + 0.24, y_end + 0.50, z_end), (0.045, 1.00, 0.045), mat_idx=5)

    # Plaza rim low dark-stone curb + galvanized metal viewing pipe railing around the 180° cliffside rim
    for k in range(25):
        a = math.radians(-108.0 + k * 9.0)
        rx = 15.2 * 1.12 * math.sin(a)
        rz = PLAZA_CENTER_Z + 13.8 * math.cos(a)
        if rz > 49.0 or (abs(rx) < 4.6 and rz > 43.0):
            continue
        ry = float(evaluate_surface_height(np.clip(rx, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(rz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
        # Galvanized steel railing post
        _add_box(bm, (rx, ry + 0.52, rz), (0.055, 1.04, 0.055), mat_idx=5)
        if k > 0:
            a_prev = math.radians(-108.0 + (k - 1) * 9.0)
            px = 15.2 * 1.12 * math.sin(a_prev)
            pz = PLAZA_CENTER_Z + 13.8 * math.cos(a_prev)
            if pz <= 49.0 and not (abs(px) < 4.6 and pz > 43.0):
                py_prev = float(evaluate_surface_height(np.clip(px, LIDAR_MIN_X, LIDAR_MAX_X), np.clip(pz, LIDAR_MIN_Z, LIDAR_MAX_Z)))
                seg_l = math.hypot(rx - px, rz - pz)
                ang_seg = math.atan2(rx - px, rz - pz)
                mx, my, mz = 0.5 * (rx + px), 0.5 * (ry + py_prev), 0.5 * (rz + pz)
                # Low dark-stone curb + top/mid galvanized horizontal pipe rails
                _add_box(bm, (mx, my + 0.16, mz), (0.30, 0.34, seg_l + 0.08), rot_euler=(0.0, ang_seg, 0.0), mat_idx=6)
                _add_box(bm, (mx, my + 0.98, mz), (0.048, 0.048, seg_l + 0.06), rot_euler=(0.0, ang_seg, 0.0), mat_idx=5)
                _add_box(bm, (mx, my + 0.60, mz), (0.040, 0.040, seg_l + 0.06), rot_euler=(0.0, ang_seg, 0.0), mat_idx=5)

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

    # ------------------------------------------------------------------
    # E. Wave 2 (#139): Roadside Speed-Trap Radar Gantry Post on Steepest Straightaway!
    #    Positioned at (6.15, y_road(-27.5), -27.5), facing straight uphill (-Z) toward oncoming skaters!
    # ------------------------------------------------------------------
    st_x = SPEED_TRAP_SPEC["x"]
    st_z = SPEED_TRAP_SPEC["z"]
    st_y = float(evaluate_road_base_y(st_z))
    st_sh = SPEED_TRAP_SPEC["screen_h_above_road"]
    # Galvanized steel gantry pole + concrete footing pedestal
    _add_cylinder(bm, (st_x, st_y + 0.18, st_z), 0.26, 0.22, 0.38, segments=10, mat_idx=2)
    _add_cylinder(bm, (st_x, st_y + 1.72, st_z), 0.075, 0.068, 3.45, segments=12, mat_idx=5)
    # Dark matte aluminum radar housing (1.24m W x 0.82m H x 0.34m D) + recessed front screen bezel facing -Z!
    _add_box(bm, (st_x, st_y + st_sh, st_z), (1.24, 0.82, 0.34), mat_idx=4)
    # Galvanized outer rain-hood visor above the LED display
    _add_box(bm, (st_x, st_y + st_sh + 0.44, st_z - 0.14), (1.30, 0.05, 0.48), mat_idx=5)
    # Radar horn emitter dome mounted atop housing
    _add_cylinder(bm, (st_x, st_y + st_sh + 0.54, st_z - 0.06), 0.12, 0.10, 0.16, segments=12, mat_idx=5)

    # ------------------------------------------------------------------
    # F. Wave 2 (#139): 3 Weathered Blue-and-White Portuguese Azulejo Tile Stone Markers
    # ------------------------------------------------------------------
    for ax, az, ayaw in AZULEJO_MARKERS:
        ay = float(evaluate_road_base_y(az))
        cs_a, sn_a = math.cos(ayaw), math.sin(ayaw)
        # Mortared Portuguese limestone bollard body + chamfered cap
        _add_box(bm, (ax, ay + 0.56, az), (0.76, 1.16, 0.36), rot_euler=(0.0, ayaw, 0.0), mat_idx=9)
        _add_box(bm, (ax, ay + 1.18, az), (0.84, 0.10, 0.42), rot_euler=(0.0, ayaw, 0.0), mat_idx=9)
        # Inset glossy cobalt-blue & white Portuguese Azulejo ceramic tile plaque on uphill-facing front!
        px_f = ax - sn_a * 0.185
        pz_f = az - cs_a * 0.185
        _add_box(bm, (px_f, ay + 0.68, pz_f), (0.56, 0.56, 0.03), rot_euler=(0.0, ayaw, 0.0), mat_idx=8)
        # Subtle white ceramic border frame tiles around the cobalt plaque
        for bx_o, by_o, bsx, bsy in [(0.0, 0.23, 0.52, 0.06), (0.0, -0.23, 0.52, 0.06), (-0.23, 0.0, 0.06, 0.44), (0.23, 0.0, 0.06, 0.44)]:
            _add_box(bm, (px_f + bx_o * cs_a - sn_a * 0.012, ay + 0.68 + by_o, pz_f - bx_o * sn_a - cs_a * 0.012), (bsx, bsy, 0.02), rot_euler=(0.0, ayaw, 0.0), mat_idx=9)

    # Box-project UVs for dark-stone parapet masonry, stratified seam rocks & limestone markers
    for f in bm.faces:
        if f.material_index in (6, 7, 9):
            nrm = f.normal
            uv_sc = 0.26 if f.material_index == 7 else 0.45
            for loop in f.loops:
                co = loop.vert.co
                if abs(nrm.z) > 0.7:
                    loop[uv_layer].uv = (co.x * uv_sc, co.y * uv_sc)
                elif abs(nrm.x) > abs(nrm.y):
                    loop[uv_layer].uv = (co.y * uv_sc, co.z * uv_sc)
                else:
                    loop[uv_layer].uv = (co.x * uv_sc, co.z * uv_sc)
                loop[col_layer] = (1.0, 1.0, 1.0, 1.0)
        elif f.material_index != 0:
            for loop in f.loops:
                loop[col_layer] = (1.0, 1.0, 1.0, 1.0)

    mesh = bpy.data.meshes.new("Nazare_Greenery_And_Props")
    bm.to_mesh(mesh)
    bm.free()
    _create_obj("Nazare_Greenery_And_Props", mesh, mats)


# ---------------------------------------------------------------------------
# 6b. Village: whitewashed houses, bunting, laundry, fishing boat, bend signs, road paint
#     One vertex-coloured limewash material (+ window glass), so it costs two draw calls.
# ---------------------------------------------------------------------------
C_WHITE = (0.97, 0.96, 0.93)
C_BLUE = (0.10, 0.30, 0.66)
C_YELLOW = (0.93, 0.66, 0.13)
C_STONE = (0.56, 0.51, 0.44)
C_WOOD = (0.33, 0.21, 0.13)
C_RED = (0.74, 0.09, 0.07)
C_GREEN = (0.12, 0.33, 0.24)
C_DARK = (0.10, 0.11, 0.13)
C_ROPE = (0.42, 0.38, 0.32)


class _PaintMesh:
    """Collects coloured quads / triangles in road coordinates (tx, ty, tz)."""

    def __init__(self):
        self.verts, self.faces, self.cols, self.mats = [], [], [], []

    def face(self, pts, col, mat=0, away_from=None):
        pts = [Vector(p) for p in pts]
        if away_from is not None:
            nrm = (pts[1] - pts[0]).cross(pts[2] - pts[0])
            mid = sum(pts, Vector((0, 0, 0))) / len(pts)
            if nrm.dot(mid - Vector(away_from)) < 0.0:
                pts.reverse()
        i0 = len(self.verts)
        self.verts += [_to_blender(*p) for p in pts]
        self.faces.append(tuple(range(i0, i0 + len(pts))))
        self.cols.append(col)
        self.mats.append(mat)

    def both(self, pts, col):
        self.face(pts, col)
        self.face(pts[::-1], col)

    def box(self, c, size, col, mat=0, yaw=0.0, roll=0.0, skip_bottom=True):
        """Box around c, size (x, y, z); yaw about y, then roll about the road axis z."""
        rot = Matrix.Rotation(yaw, 3, "Y") @ Matrix.Rotation(roll, 3, "Z")
        c = Vector(c)
        hx, hy, hz = 0.5 * size[0], 0.5 * size[1], 0.5 * size[2]
        p = {
            (i, j, k): c + rot @ Vector((i * hx, j * hy, k * hz))
            for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)
        }
        for ax in range(3):
            for sg in (-1, 1):
                if skip_bottom and ax == 1 and sg == -1:
                    continue
                o1, o2 = [a for a in range(3) if a != ax]
                quad = []
                for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    key = [0, 0, 0]
                    key[ax], key[o1], key[o2] = sg, u, v
                    quad.append(p[tuple(key)])
                self.face(quad, col, mat, away_from=c)

    def beam(self, a, b, r, col):
        """Thin square bar between two points."""
        a, b = Vector(a), Vector(b)
        dr = (b - a).normalized()
        up = Vector((0, 1, 0)) if abs(dr.y) < 0.9 else Vector((1, 0, 0))
        e1 = dr.cross(up).normalized() * r
        e2 = dr.cross(e1).normalized() * r
        mid = 0.5 * (a + b)
        cs = [e1 + e2, e1 - e2, -e1 - e2, -e1 + e2]
        for k in range(4):
            self.face([a + cs[k], b + cs[k], b + cs[(k + 1) % 4], a + cs[(k + 1) % 4]], col, away_from=mid)

    def build(self, name, mats):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.verts, [], self.faces)
        me.update()
        uv = me.uv_layers.new(name="UVMap")
        col = me.color_attributes.new(name="Col", type="BYTE_COLOR", domain="CORNER")
        for poly, c, m in zip(me.polygons, self.cols, self.mats):
            poly.material_index = m
            n = poly.normal
            for li in poly.loop_indices:
                co = me.vertices[me.loops[li].vertex_index].co
                if abs(n.z) > 0.7:
                    uvc = (co.x, co.y)
                elif abs(n.x) > abs(n.y):
                    uvc = (co.y, co.z)
                else:
                    uvc = (co.x, co.z)
                uv.data[li].uv = (uvc[0] * 0.22, uvc[1] * 0.22)
                col.data[li].color = (*c, 1.0)
        return _create_obj(name, me, mats)


def _add_house(pm, s, side, d_front, width, depth, floors, trim_name, ridge_along, idx):
    trim = C_BLUE if trim_name == "blue" else C_YELLOW
    y0 = float(evaluate_surface_height(side * (d_front - 0.5), s)) + 0.14
    wall_h = 2.75 * floors + 0.25
    dc = side * (d_front + 0.5 * depth)

    def P(u, o, y):  # u along the road, o away from the road, y above the floor
        return (side * (d_front + o), y0 + y, s + u)

    # Stone plinth (reaches into the sloping ground), walls, painted base band and corner strips
    pm.box((dc, y0 - 1.55, s), (depth + 0.12, 3.1, width + 0.12), C_STONE)
    pm.box((dc, y0 + 0.5 * wall_h, s), (depth, wall_h, width), C_WHITE)
    pm.box((dc, y0 + 0.30, s), (depth + 0.07, 0.60, width + 0.07), trim)
    for cu in (-1, 1):
        for co in (0.0, depth):
            pm.box(P(cu * 0.5 * width, co, 0.5 * wall_h), (0.30, wall_h - 0.02, 0.30), trim)

    # Openings on the facade (o = 0) and on both gable walls
    def opening(u, y, w, h, kind, on="front"):
        glass = C_DARK
        if on == "front":
            pm.box(P(u, 0.0, y), (0.10, h + 0.28, w + 0.28), trim)
            pm.box(P(u, -0.03, y), (0.10, h, w), C_WOOD if kind == "door" else glass, 0 if kind == "door" else 1)
            if kind == "window":
                pm.box(P(u, -0.05, y), (0.10, h, 0.06), C_WHITE)
                pm.box(P(u, -0.05, y + 0.1 * h), (0.10, 0.06, w), C_WHITE)
                sh = C_GREEN if idx % 2 else trim
                for q in (-1, 1):
                    pm.box(P(u + q * (0.5 * w + 0.36), -0.04, y), (0.07, h + 0.05, 0.44), sh)
                pm.box(P(u, -0.13, y - 0.5 * h - 0.14), (0.30, 0.08, w + 0.4), C_WHITE)
                # flower box
                pm.box(P(u, -0.20, y - 0.5 * h - 0.02), (0.20, 0.18, w), (0.55, 0.24, 0.12))
                for q in range(4):
                    fc = [(0.86, 0.12, 0.20), (0.95, 0.42, 0.55), (0.18, 0.36, 0.12), (0.92, 0.20, 0.14)][(q + idx) % 4]
                    pm.box(P(u + (q - 1.5) * w * 0.25, -0.20, y - 0.5 * h + 0.14), (0.20, 0.20, 0.20), fc, yaw=0.6 * q)
        else:
            pm.box(P(on * 0.5 * width, u, y), (w + 0.26, h + 0.26, 0.10), trim)
            pm.box(P(on * (0.5 * width + 0.03), u, y), (w, h, 0.10), glass, 1)

    door_u = (0.0, -0.28 * width, 0.28 * width)[idx % 3]
    opening(door_u, 1.05, 0.95, 2.1, "door")
    pm.box(P(door_u, -0.40, -0.07), (0.8, 0.14, 1.5), C_STONE)
    for wu in (-0.28 * width, 0.0, 0.28 * width):
        if abs(wu - door_u) > 0.9:
            opening(wu, 1.55, 0.85, 1.05, "window")
        if floors > 1:
            opening(wu, 4.35, 0.85, 1.15, "window")
    for g in (-1, 1):
        opening(0.5 * depth, 1.6 if floors == 1 else 4.35, 0.8, 1.0, "window", on=g)

    # Gable roof: corrugated terracotta tiles
    eave, pitch = 0.38, 0.50
    ln, sp = (width, depth) if ridge_along else (depth, width)
    half = 0.5 * sp + eave
    ridge_y = wall_h + pitch * 0.5 * sp

    def R(a, b, y):  # a along the ridge, b across it, both centred
        return P(a, 0.5 * depth + b, y) if ridge_along else P(b, 0.5 * depth + a, y)

    n_cor = int(round((ln + 0.5) / 0.15))
    n_row = 5
    rng = np.random.RandomState(100 + idx)
    under = R(0.0, 0.0, wall_h - 40.0)
    for sg in (-1, 1):
        for i in range(n_cor):
            a0 = -0.5 * ln - 0.25 + (ln + 0.5) * i / n_cor
            a1 = -0.5 * ln - 0.25 + (ln + 0.5) * (i + 1) / n_cor
            h0, h1 = 0.075 * (i % 2), 0.075 * ((i + 1) % 2)
            for r in range(n_row):
                b0, b1 = half * r / n_row, half * (r + 1) / n_row
                lift = 0.045  # each course overlaps the one below
                yb0 = ridge_y + 0.10 - pitch * b0
                yb1 = ridge_y + 0.10 - pitch * b1 + lift
                v = 0.80 + 0.28 * rng.rand()
                tile = (min(1.0, 0.80 * v), 0.335 * v, 0.175 * v)
                pm.face([R(a0, sg * b0, yb0 + h0), R(a1, sg * b0, yb0 + h1), R(a1, sg * b1, yb1 + h1), R(a0, sg * b1, yb1 + h0)], tile, away_from=under)
        # white soffit edge under the tiles
        pm.face([R(-0.5 * ln - 0.25, 0.0, ridge_y), R(0.5 * ln + 0.25, 0.0, ridge_y), R(0.5 * ln + 0.25, sg * half, ridge_y - pitch * half), R(-0.5 * ln - 0.25, sg * half, ridge_y - pitch * half)], (0.78, 0.76, 0.72), away_from=R(0.0, 0.0, wall_h + 40.0))
        # gable triangles
        pm.face([R(sg * 0.5 * ln, -0.5 * sp, wall_h), R(sg * 0.5 * ln, 0.5 * sp, wall_h), R(sg * 0.5 * ln, 0.0, ridge_y)], C_WHITE, away_from=R(0.0, 0.0, wall_h))
    pm.beam(R(-0.5 * ln - 0.27, 0.0, ridge_y + 0.15), R(0.5 * ln + 0.27, 0.0, ridge_y + 0.15), 0.10, (0.72, 0.27, 0.13))
    # Chimney
    ch = R(0.27 * ln, 0.22 * sp, ridge_y + 0.15)
    pm.box(ch, (0.60, 1.5, 0.60), C_WHITE)
    pm.box((ch[0], ch[1] + 0.80, ch[2]), (0.76, 0.12, 0.76), trim)
    pm.box((ch[0], ch[1] + 0.94, ch[2]), (0.40, 0.22, 0.40), (0.72, 0.30, 0.16))


def _add_fishing_boat(pm, s, d, yaw, cols):
    """Painted Nazare fishing boat on wooden props, high pointed bow."""
    y0 = float(evaluate_surface_height(d, s)) + 0.35
    cy, sy = math.cos(yaw), math.sin(yaw)

    def W(l, w, y):  # l along the hull, w across
        return (d + w * cy + l * sy, y0 + y, s - w * sy + l * cy)

    n = 14
    rows = []
    for i in range(n + 1):
        u = i / n
        l = -2.9 + 5.8 * u
        hw = 1.0 * math.sin(math.pi * min(1.0, 0.16 + 0.84 * (1.0 - u))) ** 0.55 if u > 0.0 else 0.72
        hw = 0.03 if i == n else max(0.05, min(1.0, hw))
        top = 0.95 + 0.95 * u ** 3.2 + 0.12 * (1 - u) ** 2
        keel = 0.55 * u ** 5
        prof = [(0.0, keel), (0.55 * hw, keel + 0.12), (0.88 * hw, keel + 0.42 * (top - keel)), (0.97 * hw, keel + 0.68 * (top - keel)), (1.03 * hw, keel + 0.90 * (top - keel)), (1.05 * hw, top)]
        rows.append([(l, w, y) for w, y in prof])
    band = [cols[0], cols[0], cols[1], cols[2], C_WHITE]
    for i in range(n):
        for sg in (-1, 1):
            for j in range(5):
                q = [rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]]
                pts = [W(l, sg * w, y) for l, w, y in q]
                pm.face(pts, band[j], away_from=W(0.5 * (q[0][0] + q[1][0]), 0.0, 0.9))
            # inside
            q = [rows[i][5], rows[i + 1][5], rows[i + 1][1], rows[i][1]]
            pts = [W(l, sg * w * 0.93, y + (0.0 if k < 2 else 0.18)) for k, (l, w, y) in enumerate(q)]
            pm.face(pts, C_WOOD, away_from=W(0.5 * (q[0][0] + q[1][0]), sg * 5.0, 0.9))
        pm.face([W(rows[i][1][0], -0.5, 0.35 + 0.5 * (i / n) ** 4), W(rows[i + 1][1][0], -0.5, 0.35), W(rows[i + 1][1][0], 0.5, 0.35), W(rows[i][1][0], 0.5, 0.35)], C_WOOD, away_from=W(0, 0, -20))
    st = rows[0]
    pm.face([W(l, w, y) for l, w, y in st] + [W(l, -w, y) for l, w, y in st[::-1]], cols[1], away_from=W(0, 0, 0.6))
    for l in (-1.6, 0.0):
        pm.box(W(l, 0.0, 0.85), (1.7, 0.06, 0.28), C_WOOD, yaw=yaw)
    for l in (-1.9, 1.2):
        for sg in (-1, 1):
            pm.beam(W(l, sg * 1.25, -0.40), W(l, sg * 0.72, 0.45), 0.05, C_WOOD)
    # painted eye on the bow
    for sg in (-1, 1):
        for sz, c, off in ((0.17, C_WHITE, 0.0), (0.08, C_DARK, 0.02)):
            pm.box(W(1.95, sg * (0.66 + off), 1.28), (0.06, sz, sz), c, yaw=yaw)


def _ground(d, s):
    return float(evaluate_surface_height(d, s))


def build_village(mats):
    """mats: [0: vertex-coloured limewash paint, 1: window glass]"""
    pm = _PaintMesh()
    for idx, spec in enumerate(HOUSE_SPECS):
        i0 = len(pm.verts)
        _add_house(pm, *spec, idx)
        # Houses stay rigid: the warp would bend the small window parts but not the big wall quads
        s0, d0 = spec[0], spec[1] * (spec[2] + 0.5 * spec[4])
        cx, cz = (float(v) for v in road_to_world(s0, d0)[:2])
        th = float(road_direction(s0))
        for i in range(i0, len(pm.verts)):
            vx, vy, vz = pm.verts[i]
            along, across = -vy - s0, vx - d0
            s_r, d_r = world_to_road(
                cx + across * math.cos(th) + along * math.sin(th), cz - across * math.sin(th) + along * math.cos(th)
            )
            pm.verts[i] = (float(d_r), -float(s_r), vz)

    # Festival bunting across the street, well above the chase camera
    flag_cols = [C_BLUE, C_WHITE, C_RED, C_YELLOW, C_GREEN, (0.93, 0.45, 0.60)]
    for b_i, (sa, sb) in enumerate([(-111.0, -109.0), (-107.6, -101.0), (-98.0, -101.6), (-98.0, -94.6)]):
        a = Vector((-12.5, _ground(0.0, sa) + 5.6, sa))
        b = Vector((11.9, _ground(0.0, sb) + 5.7, sb))
        n = 34
        pts = []
        for i in range(n + 1):
            u = i / n
            p = a.lerp(b, u)
            p.y -= 1.1 * 4 * u * (1 - u) * 0.8
            pts.append(p)
        for i in range(n):
            pm.beam(pts[i], pts[i + 1], 0.012, C_ROPE)
            m0, m1 = pts[i].lerp(pts[i + 1], 0.12), pts[i].lerp(pts[i + 1], 0.88)
            tip = 0.5 * (m0 + m1) + Vector((0.0, -0.48, 0.10 * math.sin(i * 1.7)))
            pm.both([m0, m1, tip], flag_cols[(i + b_i * 2) % len(flag_cols)])
        # poles carrying both ends
        for e in (a, b):
            foot = _ground(e.x, e.z) - 0.3
            pm.box((e.x, 0.5 * (e.y + 0.3 + foot), e.z), (0.11, e.y + 0.3 - foot, 0.11), C_WHITE)

    # Laundry in front of the ocean, between the west house and a post
    l0, l1 = Vector((-13.6, 0, -106.8)), Vector((-13.6, 0, -111.6))
    ly = _ground(-13.0, -109.0) + 2.15
    pm.beam((l0.x, ly, l0.z), (l1.x, ly, l1.z), 0.012, C_ROPE)
    pm.box((l1.x, ly - 1.3, l1.z), (0.10, 2.8, 0.10), C_WOOD)
    cloths = [(0.9, 1.15, C_WHITE), (0.55, 0.75, C_RED), (0.6, 0.9, (0.55, 0.72, 0.86)), (0.9, 1.0, C_YELLOW), (0.45, 0.6, C_BLUE)]
    z = l0.z - 0.35
    for w_c, h_c, col in cloths:
        g = 4
        for k in range(g):  # hanging cloth, blown inland by the wind
            def C(zz, v):
                return (l0.x + 0.55 * h_c * v * v + 0.05 * math.sin(zz * 9.0) * v, ly - h_c * v * (1 - 0.18 * v), zz)
            v0, v1 = k / g, (k + 1) / g
            for q in range(3):
                za, zb = z - w_c * q / 3, z - w_c * (q + 1) / 3
                pm.both([C(za, v0), C(zb, v0), C(zb, v1), C(za, v1)], col)
        z -= w_c + 0.14

    # Low whitewashed garden walls with a blue cap
    for side, d_w, s_a, s_b in [(-1, 11.6, -113.0, -107.4), (-1, 11.6, -99.8, -94.4)]:
        n = max(1, int(round((s_b - s_a) / 1.2)))
        for k in range(n):
            za, zb = s_a + (s_b - s_a) * k / n, s_a + (s_b - s_a) * (k + 1) / n
            g = _ground(side * d_w, 0.5 * (za + zb))
            pm.box((side * d_w, g + 0.18, 0.5 * (za + zb)), (0.34, 1.5, zb - za + 0.01), C_WHITE)
            pm.box((side * d_w, g + 0.97, 0.5 * (za + zb)), (0.44, 0.10, zb - za + 0.01), C_BLUE)

    _add_fishing_boat(pm, -96.9, -13.0, 0.25, [C_RED, C_YELLOW, C_BLUE])
    _add_fishing_boat(pm, 8.4, 14.6, -0.5, [C_GREEN, C_WHITE, C_RED])

    # Bend signs on the outside of the bends: white board, red chevron pointing into the turn
    signs = [(s_c, 11.3, -1) for s_c in (-86.6, -71.4)]
    signs += [(s_c, -11.6, 1) for s_c in (-62.0, -55.0, -48.0, -41.8, -36.0)]
    signs += [(s_c, 11.3, -1) for s_c in (-10.5, 4.4, 9.6)]
    for s_c, d_c, turn in signs:
        g = _ground(d_c, s_c)
        yaw = -0.42 if d_c < 0 else 0.42  # face the rider coming down
        ex = Vector((math.cos(yaw), 0.0, -math.sin(yaw)))
        nz = Vector((-math.sin(yaw), 0.0, -math.cos(yaw)))
        c = Vector((d_c, g + 1.62, s_c))
        pm.box((d_c, g + 0.55, s_c + 0.06), (0.09, 2.3, 0.09), (0.55, 0.57, 0.60))
        pm.box(c, (1.30, 1.10, 0.05), C_WHITE, yaw=yaw)
        up = Vector((0, 1, 0))
        for sh in (-0.30, 0.18):
            tip = c + nz * 0.04 + ex * (turn * (sh + 0.36))
            for v_s in (-1, 1):
                back = c + nz * 0.04 + ex * (turn * (sh - 0.10)) + up * (0.48 * v_s)
                w = ex * (-turn * 0.27)
                pm.face([tip, back, back + w, tip + w], C_RED, away_from=c - nz)

    # Road paint, draped 1.5 cm over the asphalt
    def decal(poly_fn, s0, s1, d0, d1, col, n_s=6, n_d=1):
        for i in range(n_s):
            for j in range(n_d):
                q = []
                for u, v in ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)):
                    zz = s0 + (s1 - s0) * u / n_s
                    xx = d0 + (d1 - d0) * v / n_d
                    if poly_fn:
                        xx = poly_fn(xx, (u / n_s))
                    q.append((xx, _ground(xx, zz) + 0.015, zz))
                pm.face(q, col, away_from=(q[0][0], q[0][1] - 50.0, q[0][2]))

    worn = (0.86, 0.85, 0.80)
    for c in ROLLER_CENTERS:  # shark teeth up every roller, yellow line on the crest
        for k in range(7):
            m = -3.0 + k * 1.0
            decal(lambda xx, u, m=m: m + (xx - m) * (1.0 - u) + 1e-4 * (xx - m), c - 2.4, c - 0.5, m - 0.36, m + 0.36, worn)
        decal(None, c - 0.16, c + 0.16, -3.6, 3.6, C_YELLOW, n_s=2, n_d=8)
    for k in range(9):  # zebra crossing in the village
        decal(None, -100.6, -98.0, -4.9 + k * 1.15, -4.9 + k * 1.15 + 0.58, worn)

    return pm.build("Nazare_Village", mats)


# ---------------------------------------------------------------------------
# 7. Export & Verify LiDAR JSON + GLB Exactness (< 1 mm)
# ---------------------------------------------------------------------------
def warp_scene_to_world():
    """Bend every finished mesh (designed on the straight road) into the S-shaped, banked road."""
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.name == "Nazare_Ocean_Water":
            continue
        me = obj.data
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3).astype(np.float64)
        s, d = -co[:, 1], co[:, 0]
        wx, wz = road_to_world(s, d)
        co[:, 2] += road_bank_y(s, d)
        co[:, 0], co[:, 1] = wx, -wz
        me.vertices.foreach_set("co", co.astype(np.float32).ravel())
        me.update()


def _world_grid():
    """World x / z node positions; z nodes match the road grid so everything at z >= 20 is unchanged."""
    cx, cz = road_to_world(np.array([ROAD_S_TOP, ROAD_S_TOP]), np.array([LIDAR_MIN_X, LIDAR_MAX_X]))
    nz = int(math.ceil((LIDAR_MAX_Z - float(np.min(cz))) / LIDAR_STEP_Z)) + 1
    xs = WORLD_MIN_X + np.arange(WORLD_NX) * LIDAR_STEP_X
    zs = LIDAR_MAX_Z - np.arange(nz)[::-1] * LIDAR_STEP_Z
    return xs, zs


def evaluate_world_height(x, z):
    s, d = world_to_road(x, z)
    return evaluate_surface_height(d, s) + road_bank_y(s, d)


def export_and_verify_lidar_json():
    xs, zs = _world_grid()
    XX, ZZ = np.meshgrid(xs, zs)
    SS, DD = world_to_road(XX, ZZ)
    YY = evaluate_world_height(XX, ZZ)

    # Bends must fit into the grid
    ex, ez = road_to_world(np.linspace(LIDAR_MIN_Z, ROAD_S_END, 400)[:, None], np.array([[-15.0, 15.0]]))
    assert ex.min() > xs[0] and ex.max() < xs[-1] and ez.min() >= zs[0], "world grid too small for the road"
    # The Python mapping must invert itself
    ts, td = np.meshgrid(np.linspace(-150.0, 30.0, 200), np.linspace(-60.0, 60.0, 121))
    bs, bd = world_to_road(*road_to_world(ts, td))
    map_err = float(max(np.abs(bs - ts).max(), np.abs(bd - td).max()))
    print(f"  Road mapping round trip error: {map_err * 1000:.5f} mm, min radius {1 / np.abs(road_curvature(_road_s)).max():.1f} m, "
          f"centreline x {_road_x.min():.2f} .. {_road_x.max():.2f}")
    assert map_err < 1e-4

    dz_h, dx_h = np.gradient(YY, LIDAR_STEP_Z, LIDAR_STEP_X)
    slope = np.hypot(dx_h, dz_h)
    half_w = evaluate_corridor_half_width(SS)
    playable_mask = (np.abs(DD) <= half_w - 0.5) & (SS >= PLAYABLE_MIN_Z) & (SS <= PLAYABLE_MAX_Z)
    max_playable_slope = float(np.max(slope[playable_mask]))
    k = np.argmax(np.where(playable_mask, slope, 0.0))
    print(f"  Steepest playable spot: s={SS.flat[k]:.2f} d={DD.flat[k]:.2f}")
    spawn_y = float(evaluate_road_base_y(PLAYER_SPAWN[1]))

    payload = {
        "parkId": "nazare_farol",
        "xMin": float(xs[0]),
        "xMax": float(xs[-1]),
        "zMin": float(zs[0]),
        "zMax": float(zs[-1]),
        "nx": len(xs),
        "nz": len(zs),
        "grid": [[round(float(v), 4) for v in row] for row in YY],
    }
    os.makedirs(os.path.dirname(OUTPUT_LIDAR), exist_ok=True)
    with open(OUTPUT_LIDAR, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))

    lidar_kb = os.path.getsize(OUTPUT_LIDAR) / 1024.0
    print(f"Exported LiDAR -> {OUTPUT_LIDAR} ({lidar_kb:.1f} KB, {len(xs)}x{len(zs)})")
    print(f"  Max playable slope: {max_playable_slope:.4f} (limit <= 1.45)")
    print(f"  Road height at the spawn (s = {PLAYER_SPAWN[1]}): {spawn_y:.2f} m")
    assert max_playable_slope <= 1.45, f"Playable slope {max_playable_slope:.4f} exceeds 1.45!"


def compact_glb(path):
    """
    Rewrite the vertex streams in place: float RGBA colours -> uint16, normals of matt meshes -> int8
    (KHR_mesh_quantization, which GLTFLoader reads without a decoder). Positions stay exact floats.
    """
    with open(path, "rb") as fh:
        data = fh.read()
    n_json = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + n_json])
    blob = data[28 + n_json :]
    views = [blob[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]] for v in gltf["bufferViews"]]

    def floats(acc):
        n = {"VEC3": 3, "VEC4": 4}[acc["type"]]
        raw = views[acc["bufferView"]]
        return np.frombuffer(raw, np.float32, acc["count"] * n, acc.get("byteOffset", 0)).reshape(-1, n)

    # The exporter writes the projected material twice (meshes with and without UVs): keep one, without UVs
    for m in gltf["materials"]:
        if m["name"] in ALPHA_DATA_MATERIALS:
            m.pop("alphaMode", None)
    twins = [i for i, m in enumerate(gltf["materials"]) if m["name"] == "Nazare_Cliff_Mat"]
    for tex in (gltf["materials"][twins[0]]["normalTexture"], gltf["materials"][twins[0]]["pbrMetallicRoughness"]["baseColorTexture"]):
        tex.pop("texCoord", None)
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            if prim["material"] in twins:
                prim["material"] = twins[0]
                prim["attributes"].pop("TEXCOORD_0", None)

    done = set()
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            att = prim["attributes"]
            i_c, i_n = att.get("COLOR_0"), att.get("NORMAL")
            for i_a, small in ((i_c, True), (i_n, mesh["name"] in HEADLAND_MESHES)):
                if i_a is None or not small or i_a in done:
                    continue
                acc = gltf["accessors"][i_a]
                view = gltf["bufferViews"][acc["bufferView"]]
                if acc["componentType"] != 5126 or view.get("byteStride"):
                    continue
                v = floats(acc)
                if i_a == i_c:
                    if v.shape[1] == 3:
                        v = np.concatenate([v, np.ones((len(v), 1), np.float32)], axis=1)
                    raw, ctype = np.rint(np.clip(v, 0, 1) * 65535).astype("<u2").tobytes(), 5123
                    acc["type"], view["byteStride"] = "VEC4", 8
                else:
                    q = np.zeros((len(v), 4), np.int8)
                    q[:, :3] = np.rint(np.clip(v, -1, 1) * 127)
                    raw, ctype = q.tobytes(), 5120
                    view["byteStride"] = 4
                views[acc["bufferView"]] = raw
                acc.update(componentType=ctype, normalized=True)
                acc.pop("byteOffset", None)
                acc.pop("min", None)
                acc.pop("max", None)
                done.add(i_a)
    # Drop accessors and buffer views nobody uses any more
    prims = [p for m in gltf["meshes"] for p in m["primitives"]]
    used = sorted({i for p in prims for i in (*p["attributes"].values(), p["indices"])})
    for p in prims:
        p["attributes"] = {k: used.index(i) for k, i in p["attributes"].items()}
        p["indices"] = used.index(p["indices"])
    gltf["accessors"] = [gltf["accessors"][i] for i in used]
    owners = gltf["accessors"] + gltf["images"]
    kept = sorted({o["bufferView"] for o in owners})
    for o in owners:
        o["bufferView"] = kept.index(o["bufferView"])
    gltf["bufferViews"] = [gltf["bufferViews"][i] for i in kept]
    views = [views[i] for i in kept]

    out = bytearray()
    for v, raw in zip(gltf["bufferViews"], views):
        out += b"\0" * (-len(out) % 4)
        v["byteOffset"], v["byteLength"] = len(out), len(raw)
        out += raw
    out += b"\0" * (-len(out) % 4)
    gltf["buffers"][0]["byteLength"] = len(out)
    for key in ("extensionsUsed", "extensionsRequired"):
        gltf[key] = sorted(set(gltf.get(key, [])) | {"KHR_mesh_quantization"})
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(out)))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        fh.write(struct.pack("<II", len(out), 0x004E4942) + out)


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
            vs, vd = world_to_road(coords[:, 0], coords[:, 2])
            _, det = evaluate_surface_details(vd, vs)
            pred_y = det["y_base_terrain"] + road_bank_y(vs, vd)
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

    print("1/4 Generating photo-extracted seamless Nazaré PBR textures (1024x1024)...")
    tex = generate_textures()

    asphalt_mat = make_pbr_mat(
        "Nazare_Asphalt_Mat",
        albedo_img=tex["asphalt"][0],
        normal_img=tex["asphalt"][1],
        normal_strength=0.38,
        roughness=0.46,
        roughness_img=tex["asphalt"][2],
        use_vertex_color=True,
    )
    plaza_mat = make_pbr_mat(
        "Nazare_PlazaAsphalt_Mat",
        albedo_img=tex["plaza"][0],
        normal_img=tex["plaza"][1],
        normal_strength=0.36,
        roughness=0.48,
        roughness_img=tex["plaza"][2],
        use_vertex_color=True,
    )
    wood_mat = make_pbr_mat(
        "Nazare_RampWood_Mat",
        albedo_img=tex["wood"][0],
        normal_img=tex["wood"][1],
        normal_strength=0.90,
        roughness=0.76,
        use_vertex_color=True,
    )
    dark_timber_mat = make_pbr_mat(
        "Nazare_DarkTimber_Mat",
        albedo_img=tex["wood"][0],
        normal_img=tex["wood"][1],
        normal_strength=0.95,
        roughness=0.88,
        use_vertex_color=True,
    )
    steel_mat = make_pbr_mat("Nazare_Steel_Mat", base_color=(0.62, 0.65, 0.68, 1.0), roughness=0.38, metallic=0.82)
    contact_shadow_mat = make_pbr_mat("Nazare_ContactShadow_Mat", base_color=(0.03, 0.035, 0.04, 1.0), roughness=0.96)

    # Realistic European surf campervan & pickup PBR materials (clearcoat paint contrast vs matte rust!)
    van_white = make_pbr_mat(
        "Nazare_VanCream_Mat",
        albedo_img=tex["van_cream_rust"][0],
        normal_img=tex["van_cream_rust"][1],
        normal_strength=0.65,
        roughness=0.34,
        roughness_img=tex["van_cream_rust"][2],
        coat=0.70,
        coat_rough=0.09,
    )
    van_glass = make_pbr_mat("Nazare_VanGlass_Mat", base_color=(0.03, 0.06, 0.10, 1.0), roughness=0.06, metallic=0.45, coat=1.0, coat_rough=0.03)
    van_tire = make_pbr_mat("Nazare_Tire_Mat", base_color=(0.05, 0.05, 0.06, 1.0), roughness=0.88)
    chrome_mat = make_pbr_mat("Nazare_Chrome_Mat", base_color=(0.86, 0.88, 0.90, 1.0), roughness=0.14, metallic=0.95)
    # Boards and jet ski: vertex-coloured gloss paint and matte foam / vinyl
    board_paint = make_pbr_mat("Nazare_SurfboardPaint_Mat", roughness=0.20, coat=0.90, use_vertex_color=True)
    vinyl_mat = make_pbr_mat("Nazare_Vinyl_Mat", roughness=0.62, use_vertex_color=True)
    # Hero Van #1 (UpperWest): Rusted, Sticker-Bombed Vintage Coastal Blue VW Camper!
    van_body_0 = make_pbr_mat(
        "Nazare_VanHeroRustedSticker_Mat",
        albedo_img=tex["van_hero"][0],
        normal_img=tex["van_hero"][1],
        normal_strength=0.88,
        roughness=0.42,
        roughness_img=tex["van_hero"][2],
        metallic=0.16,
        coat=0.55,
        coat_rough=0.10,
    )
    # Vans #2 & #3 + Pickup: Clearcoat Weathered Coastal Metal PBR with subtle rust & stickers!
    van_body_1 = make_pbr_mat(
        "Nazare_VanMustardWeathered_Mat",
        albedo_img=tex["van_weathered"][0],
        normal_img=tex["van_weathered"][1],
        normal_strength=0.70,
        roughness=0.38,
        roughness_img=tex["van_weathered"][2],
        metallic=0.18,
        coat=0.78,
        coat_rough=0.07,
        use_vertex_color=True,
    )
    van_body_2 = make_pbr_mat(
        "Nazare_VanSeafoamWeathered_Mat",
        albedo_img=tex["van_weathered"][0],
        normal_img=tex["van_weathered"][1],
        normal_strength=0.70,
        roughness=0.38,
        roughness_img=tex["van_weathered"][2],
        metallic=0.20,
        coat=0.78,
        coat_rough=0.07,
        use_vertex_color=True,
    )
    pickup_body_mat = make_pbr_mat(
        "Nazare_PickupWeathered_Mat",
        albedo_img=tex["van_weathered"][0],
        normal_img=tex["van_weathered"][1],
        normal_strength=0.72,
        roughness=0.38,
        roughness_img=tex["van_weathered"][2],
        metallic=0.22,
        coat=0.82,
        coat_rough=0.07,
        use_vertex_color=True,
    )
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

    # Forte de São Miguel Arcanjo & Farol Lighthouse materials (custom Nano Banana 3 seamless PBR!)
    fort_stone_mat = make_pbr_mat(
        "Nazare_FortStone_Mat",
        albedo_img=tex["fort"][0],
        normal_img=tex["fort"][1],
        normal_strength=1.15,
        roughness=0.88,
        roughness_img=tex["fort"][2],
        use_vertex_color=True,
    )
    fort_parapet_mat = make_pbr_mat(
        "Nazare_FortParapet_Mat",
        albedo_img=tex["limestone_trim"][0],
        normal_img=tex["limestone_trim"][1],
        normal_strength=0.85,
        roughness=0.86,
        roughness_img=tex["limestone_trim"][2],
    )
    dark_embrasure_mat = make_pbr_mat("Nazare_Embrasure_Mat", base_color=(0.04, 0.04, 0.05, 1.0), roughness=0.94)
    if tex["red_iron"][0] is not None:
        farol_red_mat = make_pbr_mat(
            "Nazare_FarolRed_Mat",
            albedo_img=tex["red_iron"][0],
            normal_img=tex["red_iron"][1],
            normal_strength=1.05,
            roughness=0.58,
            roughness_img=tex["red_iron"][2],
            metallic=0.38,
        )
    else:
        farol_red_mat = make_pbr_mat("Nazare_FarolRed_Mat", base_color=(0.78, 0.08, 0.07, 1.0), roughness=0.36)
    farol_white_mat = make_pbr_mat(
        "Nazare_FarolWhite_Mat",
        albedo_img=tex["limewash"][0],
        normal_img=tex["limewash"][1],
        normal_strength=0.72,
        roughness=0.86,
        roughness_img=tex["limewash"][2],
    )
    shutter_green_mat = make_pbr_mat("Nazare_AtlanticShutterGreen_Mat", base_color=(0.09, 0.24, 0.18, 1.0), roughness=0.78)
    azulejo_blue_mat = make_pbr_mat("Nazare_AzulejoBlue_Mat", base_color=(0.07, 0.28, 0.72, 1.0), roughness=0.16, coat=0.85)
    lantern_glow_mat = make_pbr_mat(
        "Nazare_LanternGlow_Mat",
        base_color=(0.86, 0.92, 0.96, 1.0),
        roughness=0.12,
        emission_color=(1.0, 0.94, 0.78, 1.0),
        emission_strength=1.4,
    )
    iron_dark_mat = make_pbr_mat("Nazare_Iron_Mat", base_color=(0.14, 0.15, 0.16, 1.0), roughness=0.50, metallic=0.72)
    spectator_dark_mat = make_pbr_mat("Nazare_Spectator_Mat", base_color=(0.11, 0.13, 0.16, 1.0), roughness=0.88)

    # Cliff, Coastal Grass, Beach, Ocean & Infrastructure materials
    cliff_mat = make_pbr_mat(
        "Nazare_Cliff_Mat",
        albedo_img=tex["rock"][0],
        normal_img=tex["rock"][1],
        roughness=0.90,
        use_vertex_color=True,
    )
    # Only carries the ground textures into the GLB: ImGefildeScene.ts blends them into Nazare_Cliff_Mat
    grass_mat = make_pbr_mat("Nazare_CoastalGrass_Mat", albedo_img=tex["grass"][0], normal_img=tex["grass"][1], roughness=0.92, use_vertex_color=True)
    foliage_mat = make_pbr_mat("Nazare_CoastalFoliage_Mat", roughness=0.84, use_vertex_color=True, double_sided=True)
    ocean_placeholder = make_pbr_mat("Nazare_Ocean_Mat", base_color=(0.08, 0.22, 0.28, 1.0), roughness=0.14)
    parapet_stone_mat = make_pbr_mat(
        "Nazare_ParapetStone_Mat",
        albedo_img=tex["parapet"][0],
        normal_img=tex["parapet"][1],
        normal_strength=1.25,
        roughness=0.86,
        use_vertex_color=True,
    )
    weathered_timber_mat = make_pbr_mat("Nazare_BollardTimber_Mat", base_color=(0.38, 0.31, 0.24, 1.0), roughness=0.92)
    concrete_curb_mat = make_pbr_mat("Nazare_ConcreteCurb_Mat", base_color=(0.54, 0.55, 0.54, 1.0), roughness=0.84)
    pole_wood_mat = make_pbr_mat("Nazare_UtilityPole_Mat", base_color=(0.34, 0.31, 0.27, 1.0), roughness=0.90)
    cable_black_mat = make_pbr_mat("Nazare_PowerCable_Mat", base_color=(0.06, 0.06, 0.07, 1.0), roughness=0.65)
    galv_metal_mat = make_pbr_mat("Nazare_GalvMetal_Mat", base_color=(0.58, 0.61, 0.64, 1.0), roughness=0.38, metallic=0.80)

    village_mat = make_pbr_mat(
        "Nazare_VillagePaint_Mat",
        albedo_img=tex["limewash"][0],
        normal_img=tex["limewash"][1],
        normal_strength=0.55,
        roughness=0.88,
        use_vertex_color=True,
    )
    # Lamp light behind the panes is switched on at night in ImGefildeScene.ts
    window_mat = make_pbr_mat("Nazare_VillageWindow_Mat", base_color=(0.05, 0.07, 0.10, 1.0), roughness=0.14, emission_color=(1.0, 0.72, 0.36, 1.0), emission_strength=1.0)

    print("2/4 Building 3D meshes (Estrada do Farol, 3D displaced craggy cliffs, Poly Haven slope-blended PBR, Geometry Nodes scatter, surf vans & Forte de São Miguel)...")
    build_playable_terrain_mesh(asphalt_mat, cliff_mat, plaza_mat, wood_mat)
    build_surf_vans_and_ramp_carpentry([
        wood_mat, dark_timber_mat, steel_mat, van_white, van_glass, van_tire, chrome_mat,
        board_paint, vinyl_mat, board_paint, van_body_0, van_body_1, van_body_2,
        headlight_mat, amber_light_mat, taillight_red_mat, plate_white_mat, bumper_grey_mat, pickup_body_mat,
        contact_shadow_mat,
    ])
    build_forte_sao_miguel([
        fort_stone_mat, fort_parapet_mat, dark_embrasure_mat, farol_red_mat,
        farol_white_mat, lantern_glow_mat, iron_dark_mat, spectator_dark_mat, shutter_green_mat,
    ])
    build_headland(cliff_mat, grass_mat, foliage_mat)
    build_ocean_mesh(ocean_placeholder)
    build_coastal_greenery_and_props([
        foliage_mat, weathered_timber_mat, concrete_curb_mat, pole_wood_mat, cable_black_mat, galv_metal_mat, parapet_stone_mat,
        cliff_mat, azulejo_blue_mat, fort_parapet_mat,
    ])

    build_village([village_mat, window_mat])
    warp_scene_to_world()

    print("3/4 Exporting & verifying nazare_farol_lidar.json...")
    export_and_verify_lidar_json()

    print("4/4 Exporting nazare_farol_game.glb...")
    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_image_format="JPEG",
        export_image_quality=62,
        export_jpeg_quality=62,
        export_all_vertex_colors=True,
    )
    compact_glb(OUTPUT_GLB)
    glb_mb = os.path.getsize(OUTPUT_GLB) / (1024 * 1024)
    print(f"Exported GLB -> {OUTPUT_GLB} ({glb_mb:.2f} MB)")
    verify_glb_against_lidar()
    print(f"Done in {time.time() - t0:.2f}s!")


if __name__ == "__main__":
    main()
