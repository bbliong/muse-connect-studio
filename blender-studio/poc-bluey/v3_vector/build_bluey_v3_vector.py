"""
POC v3: 100% 2D Vector (CelAction2D-style) Bluey Puppet Rig in Blender 5.3.1.
Calibrated directly to veo_seq (frame_0001..0011, 1280x720, 30fps, 10.0s)
with:
  - Color-coded vector outlines (#4B7596 / #222738 / #8B6D2E)
  - Open-shoulder slim vector sleeves + Dual Quaternion elbow bend
  - 3 swappable hand shapes per arm (idle / open / fist)
  - Independent animated brows, pupils, 3 eyelids, muzzle lift & 5 mouth shapes
  - Tail motion lines + thigh cast shadow
  - Snappy Hold + Action timing (zero floaty continuous sine-wave bob)

Usage:
  blender --background --factory-startup --python build_bluey_v3_vector.py -- --qa-only
  blender --background --factory-startup --python build_bluey_v3_vector.py
"""

import math
from pathlib import Path
import sys
import bpy
from mathutils import Vector

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from bluey_vector_lib import (
    arc_pts,
    chaikin_smooth,
    cubic_bezier,
    ellipse_pts,
    ensure_ccw,
    make_filled_mesh,
    make_opaque_flat_mat,
    make_open_sleeve_mesh,
    make_stroke_ribbon,
    quad_bezier,
    sutherland_hodgman_clip,
    torso_pill_pts,
    build_hand_outline_pts,
)

OUT_DIR = THIS_DIR.parent / "out"
OUT_DIR.mkdir(parents=True, exist_ok=True)

FPS = 30
FRAME_COUNT = 300  # 10.0s @ 30fps (matches veo-test.mp4 duration)


def clamp01(x: float) -> float:
    return 0.0 if x <= 0.0 else (1.0 if x >= 1.0 else x)


def smoothstep(a: float, b: float, x: float) -> float:
    if b <= a:
        return 1.0 if x >= b else 0.0
    t = clamp01((x - a) / (b - a))
    return t * t * (3.0 - 2.0 * t)


def ease_snappy(a: float, b: float, x: float) -> float:
    """Crisp cartoon in-out-quart curve (fast snappy middle, clean hold ends)."""
    if x <= a:
        return 0.0
    if x >= b or b <= a:
        return 1.0
    t = (x - a) / (b - a)
    if t < 0.5:
        return 8.0 * (t**4)
    return 1.0 - ((-2.0 * t + 2.0) ** 4) / 2.0


def ease_out_back(a: float, b: float, x: float, overshoot: float = 0.75) -> float:
    if x <= a:
        return 0.0
    if x >= b or b <= a:
        return 1.0
    t = (x - a) / (b - a) - 1.0
    return 1.0 + (overshoot + 1.0) * (t**3) + overshoot * (t**2)


def plateau_snappy(a: float, b: float, c: float, d: float, x: float) -> float:
    return ease_snappy(a, b, x) * (1.0 - ease_snappy(c, d, x))


def mix(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def iter_fcurves(id_obj):
    ad = getattr(id_obj, "animation_data", None)
    if not ad or not ad.action:
        return
    act = ad.action
    if hasattr(act, "fcurves"):
        for fc in act.fcurves:
            yield fc
        return
    if hasattr(act, "layers"):
        slot = ad.action_slot
        for layer in act.layers:
            for strip in layer.strips:
                try:
                    cb = strip.channelbag(slot)
                except Exception:
                    continue
                if cb and hasattr(cb, "fcurves"):
                    for fc in cb.fcurves:
                        yield fc


def bind_single_bone(obj, rig, bone_name: str):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, "REPLACE")
    return obj


def bind_torso_weights(obj, rig, z0: float, z1: float):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_deform_preserve_volume = True
    vg_hip = obj.vertex_groups.new(name="Hip")
    vg_spine = obj.vertex_groups.new(name="Spine")
    vg_chest = obj.vertex_groups.new(name="Chest")
    vg_head = obj.vertex_groups.new(name="Head")
    th = z1 - z0
    for v in obj.data.vertices:
        t = (v.co.z - z0) / th
        w_sp = smoothstep(0.10, 0.35, t)
        w_ch = smoothstep(0.32, 0.58, t)
        w_hd = smoothstep(0.55, 0.78, t)
        for vg, w in (
            (vg_hip, max(0.0, 1.0 - w_sp)),
            (vg_spine, max(0.0, w_sp - w_ch)),
            (vg_chest, max(0.0, w_ch - w_hd)),
            (vg_head, w_hd),
        ):
            if w > 0.001:
                vg.add([v.index], w, "REPLACE")
    return obj


def bind_chain_weights(obj, rig, bone_names, axis: str, c0: float, c1: float, splits, blend_half: float = 0.14):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_deform_preserve_volume = True
    vgs = [obj.vertex_groups.new(name=bn) for bn in bone_names]
    span = c1 - c0
    for v in obj.data.vertices:
        val = v.co.x if axis == "x" else v.co.z
        t = (val - c0) / span
        if len(bone_names) == 2:
            w1 = smoothstep(splits[0] - blend_half, splits[0] + blend_half, t)
            weights = (max(0.0, 1.0 - w1), w1)
        else:
            w12 = smoothstep(splits[0] - blend_half, splits[0] + blend_half, t)
            w23 = smoothstep(splits[1] - blend_half, splits[1] + blend_half, t)
            weights = (max(0.0, 1.0 - w12), max(0.0, w12 - w23), w23)
        for vg, w in zip(vgs, weights):
            if w > 0.001:
                vg.add([v.index], w, "REPLACE")
    return obj


def build_leg(name: str, cx: float, floor_z: float, hip_z: float, y: float, mats, col, rig, thigh_bone: str):
    """Build slim Bluey leg with upper torso cast shadow, pale paw, and 2 toe creases."""
    w_half = 0.21
    toe_ext = 0.14  # paw front toe extends slightly +X
    paw_top_z = floor_z + 0.42
    shad_bot_z = hip_z - 0.18

    # Full leg silhouette (for outline & upper/mid fills)
    paw_curve = cubic_bezier(
        (cx + w_half, paw_top_z - 0.06),
        (cx + w_half + 0.02, floor_z + 0.28),
        (cx + w_half + toe_ext + 0.02, floor_z + 0.22),
        (cx + w_half + toe_ext, floor_z + 0.05),
        12,
    )
    leg_pts = (
        [(cx - w_half, hip_z + 0.12), (cx - w_half, floor_z + 0.04)]
        + quad_bezier((cx - w_half, floor_z + 0.04), (cx - w_half, floor_z), (cx - w_half + 0.05, floor_z), 5)
        + [(cx + w_half + toe_ext - 0.06, floor_z)]
        + quad_bezier(
            (cx + w_half + toe_ext - 0.06, floor_z),
            (cx + w_half + toe_ext, floor_z),
            (cx + w_half + toe_ext, floor_z + 0.05),
            5,
        )
        + list(reversed(paw_curve))
        + [(cx + w_half, hip_z + 0.12)]
    )
    leg_objs = []
    # Main sky-blue leg body
    leg_objs.append(make_filled_mesh(f"{name}_Fill", leg_pts, y, mats["sky"], col))
    # Upper cast shadow (#70A3C2) under torso
    shad_pts = [
        (cx - w_half, hip_z + 0.12),
        (cx - w_half, shad_bot_z),
        (cx + w_half, shad_bot_z),
        (cx + w_half, hip_z + 0.12),
    ]
    leg_objs.append(make_filled_mesh(f"{name}_Shadow", shad_pts, y - 0.003, mats["leg_shadow"], col))
    # Lower pale-blue paw (#D3E9F6) clipped cleanly inside leg bottom
    paw_clip_pts = (
        [(cx - w_half, paw_top_z), (cx - w_half, floor_z + 0.04)]
        + quad_bezier((cx - w_half, floor_z + 0.04), (cx - w_half, floor_z), (cx - w_half + 0.05, floor_z), 5)
        + [(cx + w_half + toe_ext - 0.06, floor_z)]
        + quad_bezier(
            (cx + w_half + toe_ext - 0.06, floor_z),
            (cx + w_half + toe_ext, floor_z),
            (cx + w_half + toe_ext, floor_z + 0.05),
            5,
        )
        + list(reversed(paw_curve))
        + [(cx + w_half, paw_top_z)]
    )
    leg_objs.append(make_filled_mesh(f"{name}_Paw", paw_clip_pts, y - 0.005, mats["paw"], col))
    # Crisp steel-blue vector outline + 2 toe creases
    leg_objs.append(make_stroke_ribbon(f"{name}_Ink", leg_pts, 0.030, y - 0.008, mats["ink_blue"], col, closed=True))
    leg_objs.append(
        make_stroke_ribbon(
            f"{name}_Toe1",
            [(cx - 0.04, floor_z + 0.01), (cx - 0.04, floor_z + 0.16)],
            0.024,
            y - 0.010,
            mats["ink_blue"],
            col,
        )
    )
    leg_objs.append(
        make_stroke_ribbon(
            f"{name}_Toe2",
            [(cx + 0.12, floor_z + 0.01), (cx + 0.12, floor_z + 0.15)],
            0.024,
            y - 0.010,
            mats["ink_blue"],
            col,
        )
    )
    for o in leg_objs:
        bind_single_bone(o, rig, thigh_bone)
    return leg_objs


def build_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.frame_start = 1
    scene.frame_end = FRAME_COUNT

    # Studio Warm Cream BG matching veo-test.mp4 (#F1F2EC)
    mats = {
        "bg": make_opaque_flat_mat("BG_Cream", "#F1F2EC"),
        "shadow": make_opaque_flat_mat("FloorShadow", "#C2C3BD"),
        "sky": make_opaque_flat_mat("Fur_SkyBlue", "#85C5EB"),
        "belly": make_opaque_flat_mat("Belly_Pale", "#D1E9F3"),
        "navy": make_opaque_flat_mat("Patch_Navy", "#3F4565"),
        "cream": make_opaque_flat_mat("Muzzle_Cream", "#E9C97C"),
        "brow": make_opaque_flat_mat("Brow_Ice", "#C6E3F1"),
        "nose": make_opaque_flat_mat("Nose_Dark", "#2D3341"),
        "nose_shine": make_opaque_flat_mat("Nose_Shine", "#8D94A4"),
        "white": make_opaque_flat_mat("Eye_White", "#FFFFFF"),
        "pupil": make_opaque_flat_mat("Pupil_Black", "#171A24"),
        "leg_shadow": make_opaque_flat_mat("Leg_Shadow", "#70A3C2"),
        "paw": make_opaque_flat_mat("Paw_Pale", "#D3E9F6"),
        "mouth_dark": make_opaque_flat_mat("Mouth_Dark", "#2A1F27"),
        "teeth": make_opaque_flat_mat("Mouth_Teeth", "#FAFBFC"),
        "tongue": make_opaque_flat_mat("Mouth_Tongue", "#E8706E"),
        "ink_blue": make_opaque_flat_mat("Ink_SteelBlue", "#4B7596"),
        "ink_navy": make_opaque_flat_mat("Ink_NavyBlack", "#222738"),
        "ink_muzzle": make_opaque_flat_mat("Ink_OliveBrown", "#8B6D2E"),
        "motion": make_opaque_flat_mat("MotionLines", "#7C7D78"),
    }

    scene.world = bpy.data.worlds.new("StudioWorld")
    scene.world.use_nodes = True
    w_bg = scene.world.node_tree.nodes.get("Background")
    if w_bg:
        w_bg.inputs["Color"].default_value = mats["bg"].node_tree.nodes["Emission"].inputs["Color"].default_value
        w_bg.inputs["Strength"].default_value = 1.0

    col_bg = bpy.data.collections.new("01_StudioBG")
    col_rig = bpy.data.collections.new("02_BlueyVectorRig")
    col_fx = bpy.data.collections.new("03_FaceAndSwaps")
    col_cam = bpy.data.collections.new("04_Camera")
    for c in (col_bg, col_rig, col_fx, col_cam):
        scene.collection.children.link(c)

    # 1. Studio BG + Flat Elliptical Floor Shadow (exact Veo coordinates!)
    floor_z = 0.56
    make_filled_mesh("StudioBG", [(-7.5, -0.5), (7.5, -0.5), (7.5, 7.8), (-7.5, 7.8)], 2.50, mats["bg"], col_bg)
    shadow_obj = make_filled_mesh(
        "FloorShadow", ellipse_pts(0.0, 0.0, 1.06, 0.13, 48), 1.20, mats["shadow"], col_bg
    )
    shadow_obj.location = Vector((-0.02, 1.20, floor_z - 0.02))

    # 2. Rig Constants (100 px = 1.00 BU, calibrated to veo_seq/frame_0001)
    tx0, tx1 = -1.06, 0.96
    tz0, tz1 = 1.65, 5.56
    sh_near_x, sh_near_z = -0.80, 3.60
    sh_far_x, sh_far_z = 0.78, 3.58
    arm_len = 1.15
    arm_r = 0.130
    leg_near_x, leg_far_x = -0.46, 0.34
    tail_rx, tail_rz = -0.96, 2.02
    tail_len = 1.32

    # 3. Create Armature (`BlueyRig`) with canonical align_roll((0,1,0))
    arm_data = bpy.data.armatures.new("BlueyVectorRigData")
    rig = bpy.data.objects.new("BlueyVectorRig", arm_data)
    col_rig.objects.link(rig)

    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    def add_bone(name, head, tail, parent=None, connected=False):
        b = arm_data.edit_bones.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        b.align_roll(Vector((0.0, 1.0, 0.0)))
        if parent is not None:
            b.parent = parent
            b.use_connect = connected
        return b

    b_hip = add_bone("Hip", (0.0, 0.0, tz0), (0.0, 0.0, 2.85))
    b_spine = add_bone("Spine", (0.0, 0.0, 2.85), (0.0, 0.0, 3.90), b_hip, True)
    b_chest = add_bone("Chest", (0.0, 0.0, 3.90), (0.0, 0.0, 4.75), b_spine, True)
    b_head = add_bone("Head", (0.0, 0.0, 4.75), (0.0, 0.0, tz1), b_chest, True)

    add_bone("Ear.L", (-0.64, 0.0, 5.50), (-0.42, 0.0, 6.46), b_head)
    add_bone("Ear.R", (0.38, 0.0, 5.50), (0.58, 0.0, 6.50), b_head)
    add_bone("BrowCtrl", (0.0, 0.0, 5.45), (0.0, 0.0, 5.75), b_head)
    add_bone("PupilCtrl", (0.10, 0.0, 4.80), (0.10, 0.0, 5.10), b_head)
    add_bone("MuzzleCtrl", (0.35, 0.0, 4.25), (0.35, 0.0, 4.65), b_head)

    an_u = add_bone("ArmNear.Upper", (sh_near_x, 0.0, sh_near_z), (sh_near_x - 0.50 * arm_len, 0.0, sh_near_z), b_chest)
    an_f = add_bone("ArmNear.Fore", (sh_near_x - 0.50 * arm_len, 0.0, sh_near_z), (sh_near_x - arm_len, 0.0, sh_near_z), an_u, True)
    add_bone("ArmNear.Hand", (sh_near_x - arm_len, 0.0, sh_near_z), (sh_near_x - arm_len - 0.32, 0.0, sh_near_z), an_f, True)

    af_u = add_bone("ArmFar.Upper", (sh_far_x, 0.0, sh_far_z), (sh_far_x + 0.50 * arm_len, 0.0, sh_far_z), b_chest)
    af_f = add_bone("ArmFar.Fore", (sh_far_x + 0.50 * arm_len, 0.0, sh_far_z), (sh_far_x + arm_len, 0.0, sh_far_z), af_u, True)
    add_bone("ArmFar.Hand", (sh_far_x + arm_len, 0.0, sh_far_z), (sh_far_x + arm_len + 0.32, 0.0, sh_far_z), af_f, True)

    add_bone("LegNear.Thigh", (leg_near_x, 0.0, tz0 + 0.05), (leg_near_x, 0.0, floor_z), b_hip)
    add_bone("LegFar.Thigh", (leg_far_x, 0.0, tz0 + 0.05), (leg_far_x, 0.0, floor_z), b_hip)

    t1 = add_bone("Tail.1", (tail_rx, 0.0, tail_rz), (tail_rx - 0.38 * tail_len, 0.0, tail_rz - 0.05), b_hip)
    t2 = add_bone("Tail.2", (tail_rx - 0.38 * tail_len, 0.0, tail_rz - 0.05), (tail_rx - 0.72 * tail_len, 0.0, tail_rz + 0.02), t1, True)
    add_bone("Tail.3", (tail_rx - 0.72 * tail_len, 0.0, tail_rz + 0.02), (tail_rx - tail_len, 0.0, tail_rz + 0.14), t2, True)

    bpy.ops.object.mode_set(mode="OBJECT")

    # 4. Build Vector Torso & Clipped Markings
    pill = torso_pill_pts(tx0, tx1, tz0, tz1, r_bot=0.35, r_top=0.28)
    torso_fill = make_filled_mesh("Torso_Fill", pill, 0.00, mats["sky"], col_rig, subdiv_z=16)
    bind_torso_weights(torso_fill, rig, tz0, tz1)

    belly_pts = sutherland_hodgman_clip(ellipse_pts(0.10, 2.26, 0.78, 0.96, 48), pill)
    belly_obj = make_filled_mesh("Torso_Belly", belly_pts, -0.010, mats["belly"], col_rig, subdiv_z=10)
    bind_torso_weights(belly_obj, rig, tz0, tz1)

    # Left dark-navy eye patch & Right temple patch clipped strictly to pill
    patch_l_raw = ellipse_pts(-0.62, 4.92, 0.74, 0.72, 48)
    patch_l_pts = sutherland_hodgman_clip(patch_l_raw, pill)
    patch_l = make_filled_mesh("Torso_EyePatchL", patch_l_pts, -0.012, mats["navy"], col_rig, subdiv_z=8)
    bind_torso_weights(patch_l, rig, tz0, tz1)

    patch_r_raw = ellipse_pts(0.66, 5.24, 0.42, 0.48, 40)
    patch_r_pts = sutherland_hodgman_clip(patch_r_raw, pill)
    patch_r = make_filled_mesh("Torso_EyePatchR", patch_r_pts, -0.012, mats["navy"], col_rig, subdiv_z=6)
    bind_torso_weights(patch_r, rig, tz0, tz1)

    # Two dark-navy spots on left lower back clipped cleanly inside pill
    for idx_s, (sx_c, sz_c, srx, srz) in enumerate([(-1.04, 3.24, 0.16, 0.28), (-1.04, 2.52, 0.13, 0.20)]):
        sp_pts = sutherland_hodgman_clip(ellipse_pts(sx_c, sz_c, srx, srz, 32), pill)
        if len(sp_pts) >= 3:
            sp_obj = make_filled_mesh(f"Torso_Spot{idx_s+1}", sp_pts, -0.012, mats["navy"], col_rig, subdiv_z=4)
            bind_torso_weights(sp_obj, rig, tz0, tz1)

    # Color-coded Torso Outlines (navy-black #222738 on upper head, steel-blue #4B7596 on body)
    # Build continuous lower-body arc (from left eye-patch bottom around bottom to right eye-patch bottom)
    z_split_l = 4.26
    z_split_r = 4.80
    # Split closed CCW pill into lower chain & upper chain cleanly by rotation around center
    lower_chain = []
    upper_chain = []
    for p in pill:
        in_upper = (p[1] >= z_split_l and p[0] < 0.05) or (p[1] >= z_split_r and p[0] >= 0.05) or (p[1] >= 5.38)
        if in_upper:
            upper_chain.append(p)
        else:
            lower_chain.append(p)
    # Sort upper chain right->left across top crown, lower chain left->bottom->right
    upper_sorted = sorted(upper_chain, key=lambda p: -math.atan2(p[1] - 4.0, p[0]))
    lower_sorted = sorted(lower_chain, key=lambda p: math.atan2(p[1] - 4.0, p[0]))
    # Order CCW cleanly around center (0, 3.6): right-mid -> bottom -> left-mid
    lower_ccw = [p for p in pill if not ((p[1] >= z_split_l and p[0] < 0.05) or (p[1] >= z_split_r and p[0] >= 0.05) or (p[1] >= 5.38))]
    # Wait: reorder pill starting at the bottom-most point so lower_ccw stays contiguous!
    min_i = min(range(len(pill)), key=lambda i: pill[i][1])
    pill_rot = pill[min_i:] + pill[:min_i]
    # Walk both sides from bottom: separate contiguous runs cleanly
    low_run = []
    up_run = []
    for p in pill_rot:
        is_up = (p[1] >= z_split_l and p[0] < 0.05) or (p[1] >= z_split_r and p[0] >= 0.05) or (p[1] >= 5.38)
        if not is_up:
            low_run.append(p)
        else:
            up_run.append(p)
    # Notice pill_rot starts at bottom (middle of lower_run), so lower_run has left half at end! Rotate pill_rot to start at upper-right split:
    up_start_idx = next(i for i, p in enumerate(pill) if (p[1] >= z_split_r and p[0] > 0.2))
    pill_u = pill[up_start_idx:] + pill[:up_start_idx]
    up_pts = [p for p in pill_u if ((p[1] >= z_split_l and p[0] < 0.05) or (p[1] >= z_split_r and p[0] >= 0.05) or (p[1] >= 5.38))]
    low_pts = [p for p in pill_u if not ((p[1] >= z_split_l and p[0] < 0.05) or (p[1] >= z_split_r and p[0] >= 0.05) or (p[1] >= 5.38))]
    # Include 1 overlap vertex so strokes join seamlessly
    if up_pts and low_pts:
        low_pts = [up_pts[-1]] + low_pts + [up_pts[0]]

    ink_lower = make_stroke_ribbon("Torso_InkLower", low_pts, 0.032, -0.022, mats["ink_blue"], col_rig, closed=False)
    ink_upper = make_stroke_ribbon("Torso_InkUpper", up_pts, 0.032, -0.022, mats["ink_navy"], col_rig, closed=False)
    bind_torso_weights(ink_lower, rig, tz0, tz1)
    bind_torso_weights(ink_upper, rig, tz0, tz1)

    # 5. Pointed Ears (`Ear.L` back-left behind head, `Ear.R` front-right merging cleanly into head without bottom seam)
    ear_specs = [
        ("EarL", "Ear.L", 0.06, [(-0.88, 5.26), (-0.86, 5.75), (-0.36, 6.46), (-0.28, 6.48), (-0.08, 5.64), (-0.18, 5.42)],
         [(-0.70, 5.56), (-0.38, 6.24), (-0.20, 5.62)]),
        ("EarR", "Ear.R", -0.025, [(-0.08, 5.42), (0.04, 5.88), (0.52, 6.50), (0.60, 6.50), (0.76, 5.66), (0.68, 5.32)],
         [(0.12, 5.68), (0.48, 6.26), (0.62, 5.64)]),
    ]
    for ename, bname, ey, outer_raw, inner_raw in ear_specs:
        ep = chaikin_smooth(outer_raw, closed=True, passes=2)
        ei = chaikin_smooth(inner_raw, closed=True, passes=2)
        # Open outline only around upper triangle edges (omit flat bottom base edge so ear merges into head)
        ink_open = chaikin_smooth(outer_raw[:-1], closed=False, passes=2, pin_ends=True)
        bind_single_bone(make_filled_mesh(f"{ename}_Outer", ep, ey, mats["navy"], col_rig), rig, bname)
        bind_single_bone(make_filled_mesh(f"{ename}_Inner", ei, ey - 0.004, mats["cream"], col_rig), rig, bname)
        bind_single_bone(make_stroke_ribbon(f"{ename}_Ink", ink_open, 0.032, ey - 0.008, mats["ink_navy"], col_rig, closed=False), rig, bname)

    # 6. Independent Face Rig (Eyes, Pupils, 3 Swappable Eyelids, Brows, Muzzle + 5 Swappable Mouths)
    # Eyes (clip white_R cleanly above muzzle bottom z >= 4.74)
    eye_l_pts = ellipse_pts(-0.275, 4.80, 0.325, 0.44, 44)
    eye_r_raw = ellipse_pts(0.525, 4.92, 0.255, 0.31, 40)
    clip_above_muzzle = [(-2.0, 4.74), (2.0, 4.74), (2.0, 7.0), (-2.0, 7.0)]
    eye_r_pts = sutherland_hodgman_clip(eye_r_raw, clip_above_muzzle)

    bind_single_bone(make_filled_mesh("EyeWhite_L", eye_l_pts, -0.040, mats["white"], col_rig), rig, "Head")
    bind_single_bone(make_stroke_ribbon("EyeInk_L", eye_l_pts, 0.030, -0.056, mats["ink_navy"], col_rig, closed=True), rig, "Head")
    bind_single_bone(make_filled_mesh("EyeWhite_R", eye_r_pts, -0.040, mats["white"], col_rig), rig, "Head")
    bind_single_bone(make_stroke_ribbon("EyeInk_R", eye_r_pts, 0.028, -0.056, mats["ink_navy"], col_rig, closed=True), rig, "Head")

    # Independent Pupils (animated slight gaze!)
    bind_single_bone(make_filled_mesh("Pupil_L", ellipse_pts(-0.24, 4.76, 0.095, 0.14, 28), -0.048, mats["pupil"], col_rig), rig, "PupilCtrl")
    bind_single_bone(make_filled_mesh("Pupil_R", ellipse_pts(0.50, 4.91, 0.075, 0.105, 28), -0.048, mats["pupil"], col_rig), rig, "PupilCtrl")

    # Eyelid Swaps (Eyelid_Half, Eyelid_Blink, Eyelid_Laugh)
    eyelid_swaps = {}
    # Half-blink (top ~48% of each eye filled navy + horizontal curve rim)
    half_clip = [(-2.0, 4.76), (2.0, 4.76), (2.0, 7.0), (-2.0, 7.0)]
    half_clip_r = [(-2.0, 4.95), (2.0, 4.95), (2.0, 7.0), (-2.0, 7.0)]
    hl_fill = sutherland_hodgman_clip(eye_l_pts, half_clip)
    hr_fill = sutherland_hodgman_clip(eye_r_pts, half_clip_r)
    eyelid_swaps["halfblink"] = [
        bind_single_bone(make_filled_mesh("HalfLid_L", hl_fill, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_filled_mesh("HalfLid_R", hr_fill, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("HalfLid_ArcL", quad_bezier((-0.59, 4.78), (-0.275, 4.70), (0.04, 4.78), 16), 0.032, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("HalfLid_ArcR", quad_bezier((0.28, 4.97), (0.525, 4.91), (0.77, 4.97), 14), 0.028, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
    ]
    # Full closed blink (navy eye interiors + downward curved arc)
    eyelid_swaps["blink"] = [
        bind_single_bone(make_filled_mesh("BlinkLid_L", eye_l_pts, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_filled_mesh("BlinkLid_R", eye_r_pts, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("BlinkLid_ArcL", quad_bezier((-0.52, 4.82), (-0.275, 4.66), (-0.03, 4.82), 16), 0.034, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("BlinkLid_ArcR", quad_bezier((0.33, 4.94), (0.525, 4.84), (0.72, 4.94), 14), 0.030, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
    ]
    # Joyful star-jump squint (^ ^ matching frame_0008!)
    eyelid_swaps["laugh"] = [
        bind_single_bone(make_filled_mesh("LaughLid_L", eye_l_pts, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_filled_mesh("LaughLid_R", eye_r_pts, -0.053, mats["navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("LaughLid_ArcL", quad_bezier((-0.52, 4.76), (-0.275, 5.04), (-0.03, 4.76), 18), 0.038, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
        bind_single_bone(make_stroke_ribbon("LaughLid_ArcR", quad_bezier((0.32, 4.86), (0.525, 5.10), (0.73, 4.86), 16), 0.034, -0.058, mats["ink_navy"], col_fx), rig, "Head"),
    ]

    # Pale Ice-Blue Eyebrows (animated via BrowCtrl!)
    for bname, bcx, bcz, brot in [("BrowL", -0.38, 5.50, 10.0), ("BrowR", 0.45, 5.53, -10.0)]:
        bpts = ellipse_pts(bcx, bcz, 0.22, 0.095, 28, rot_deg=brot)
        bind_single_bone(make_filled_mesh(f"{bname}_Fill", bpts, -0.068, mats["brow"], col_rig), rig, "BrowCtrl")
        bind_single_bone(make_stroke_ribbon(f"{bname}_Ink", bpts, 0.026, -0.072, mats["ink_blue"], col_rig, closed=True), rig, "BrowCtrl")

    # Muzzle + Sky-blue Snout Bridge + Nose + 5 Swappable Mouths (all bound to MuzzleCtrl!)
    bridge_pts = chaikin_smooth([(-0.18, 4.56), (0.56, 4.56), (0.64, 4.77), (-0.06, 4.77)], closed=True, passes=1)
    bind_single_bone(make_filled_mesh("Muzzle_Bridge", bridge_pts, -0.062, mats["sky"], col_rig), rig, "MuzzleCtrl")
    bind_single_bone(make_stroke_ribbon("Muzzle_BridgeInk", [(0.16, 4.75), (0.62, 4.75)], 0.026, -0.064, mats["ink_blue"], col_rig), rig, "MuzzleCtrl")

    muzzle_pts = chaikin_smooth(
        [
            (-0.16, 3.84),
            (0.42, 3.80),
            (0.84, 3.88),
            (0.99, 4.22),
            (0.99, 4.62),
            (0.76, 4.78),
            (0.30, 4.68),
            (0.06, 4.44),
            (-0.28, 4.28),
            (-0.34, 4.02),
        ],
        closed=True,
        passes=2,
    )
    bind_single_bone(make_filled_mesh("Muzzle_Fill", muzzle_pts, -0.076, mats["cream"], col_rig), rig, "MuzzleCtrl")
    bind_single_bone(make_stroke_ribbon("Muzzle_Ink", muzzle_pts, 0.030, -0.080, mats["ink_muzzle"], col_rig, closed=True), rig, "MuzzleCtrl")

    # Dark Charcoal Nose + Specular Shine
    nose_pts = chaikin_smooth([(0.44, 4.64), (0.72, 4.92), (0.98, 4.90), (1.03, 4.66), (0.80, 4.34), (0.66, 4.34)], closed=True, passes=2)
    bind_single_bone(make_filled_mesh("Nose_Fill", nose_pts, -0.086, mats["nose"], col_rig), rig, "MuzzleCtrl")
    bind_single_bone(make_stroke_ribbon("Nose_Ink", nose_pts, 0.028, -0.090, mats["ink_navy"], col_rig, closed=True), rig, "MuzzleCtrl")
    bind_single_bone(make_filled_mesh("Nose_Shine", ellipse_pts(0.77, 4.82, 0.11, 0.04, 18, rot_deg=-5.0), -0.092, mats["nose_shine"], col_rig), rig, "MuzzleCtrl")

    # 5 Crisp Vector Mouth Shapes
    mouth_swaps = {}
    # 1. Calm Smile (frame_0001)
    smile_curve = quad_bezier((-0.14, 4.18), (0.20, 3.88), (0.58, 4.08), 24)
    dimple_curve = quad_bezier((-0.20, 4.14), (-0.15, 4.22), (-0.09, 4.24), 10)
    mouth_swaps["smile"] = [
        bind_single_bone(make_stroke_ribbon("Mouth_Smile", smile_curve, 0.028, -0.096, mats["ink_muzzle"], col_fx), rig, "MuzzleCtrl"),
        bind_single_bone(make_stroke_ribbon("Mouth_Dimple", dimple_curve, 0.024, -0.096, mats["ink_muzzle"], col_fx), rig, "MuzzleCtrl"),
    ]

    def build_open_mouth(tag: str, x0: float, x1: float, y_top: float, dip: float):
        top_c = quad_bezier((x0, y_top), (0.5 * (x0 + x1), y_top - 0.04), (x1, y_top + 0.02), 18)
        bot_c = quad_bezier((x1, y_top + 0.02), (0.52 * x1 + 0.48 * x0, y_top - dip), (x0, y_top), 24)
        poly = ensure_ccw(top_c + bot_c[1:-1])
        # Teeth clipped cleanly inside upper mouth
        teeth_box = ensure_ccw([(x0 - 0.1, y_top - 0.34 * dip), (x1 + 0.1, y_top - 0.34 * dip), (x1 + 0.1, y_top + 0.2), (x0 - 0.1, y_top + 0.2)])
        teeth_poly = sutherland_hodgman_clip(teeth_box, poly) if len(poly) >= 3 else []
        # Rounded coral tongue inside lower mouth
        tongue_oval = ensure_ccw(ellipse_pts(0.42 * x1 + 0.58 * x0, y_top - 0.62 * dip, 0.36 * (x1 - x0), 0.28 * dip, 24))
        tongue_poly = sutherland_hodgman_clip(tongue_oval, poly)
        objs = [
            bind_single_bone(make_filled_mesh(f"Mouth_{tag}_Cav", poly, -0.094, mats["mouth_dark"], col_fx), rig, "MuzzleCtrl"),
        ]
        if len(teeth_poly) >= 3:
            objs.append(bind_single_bone(make_filled_mesh(f"Mouth_{tag}_Teeth", teeth_poly, -0.096, mats["teeth"], col_fx), rig, "MuzzleCtrl"))
        if len(tongue_poly) >= 3:
            objs.append(bind_single_bone(make_filled_mesh(f"Mouth_{tag}_Tongue", tongue_poly, -0.097, mats["tongue"], col_fx), rig, "MuzzleCtrl"))
        objs.append(bind_single_bone(make_stroke_ribbon(f"Mouth_{tag}_Ink", poly, 0.026, -0.099, mats["ink_muzzle"], col_fx, closed=True), rig, "MuzzleCtrl"))
        return objs

    # 2. Talk-Mid bridge
    mouth_swaps["talk_mid"] = build_open_mouth("TalkMid", -0.06, 0.50, 4.14, 0.20)
    # 3. Open Ah (frame_0003 & frame_0005)
    mouth_swaps["open_ah"] = build_open_mouth("OpenAh", -0.10, 0.56, 4.18, 0.36)
    # 4. Wide Closed-Teeth Grin "Ee" (frame_0004!)
    grin_top = quad_bezier((-0.08, 4.16), (0.24, 4.10), (0.58, 4.20), 18)
    grin_bot = quad_bezier((0.58, 4.20), (0.24, 3.92), (-0.08, 4.16), 18)
    grin_poly = grin_top + grin_bot[1:-1]
    mouth_swaps["grin_ee"] = [
        bind_single_bone(make_filled_mesh("Mouth_GrinEe_Teeth", grin_poly, -0.096, mats["teeth"], col_fx), rig, "MuzzleCtrl"),
        bind_single_bone(make_stroke_ribbon("Mouth_GrinEe_Ink", grin_poly, 0.026, -0.099, mats["ink_muzzle"], col_fx, closed=True), rig, "MuzzleCtrl"),
    ]
    # 5. Wide Laugh (frame_0008!)
    mouth_swaps["laugh_wide"] = build_open_mouth("LaughWide", -0.14, 0.62, 4.22, 0.52)

    # 7. Legs (`LegNear` & `LegFar`)
    build_leg("LegNear", leg_near_x, floor_z, tz0 + 0.04, 0.20, mats, col_rig, rig, "LegNear.Thigh")
    build_leg("LegFar", leg_far_x, floor_z, tz0 + 0.04, 0.28, mats, col_rig, rig, "LegFar.Thigh")

    # 8. Open-Shoulder Slim Arms + 3 Hand Swaps per Arm!
    def build_arm(side: str, sh_x: float, sh_z: float, direction: int, y_arm: float, b_prefix: str):
        sleeve, ink_top, ink_bot = make_open_sleeve_mesh(
            side, sh_x, sh_z, arm_len, arm_r, 0.66, y_arm, mats["sky"], mats["paw"], mats["ink_blue"], col_rig, direction=direction, ink_width=0.030
        )
        end_x = sh_x + direction * arm_len
        for obj in (sleeve, ink_top, ink_bot):
            bind_chain_weights(obj, rig, (f"{b_prefix}.Upper", f"{b_prefix}.Fore", f"{b_prefix}.Hand"), "x", sh_x, end_x, (0.48, 0.94), blend_half=0.24)

        r_wrist = arm_r * (1.0 - 0.14)
        hand_swaps = {}
        for hmode in ("idle", "open", "fist"):
            h_pts, h_creases = build_hand_outline_pts(hmode, end_x, sh_z, r_wrist, direction=direction)
            h_fill = bind_single_bone(make_filled_mesh(f"{side}_Hand_{hmode}", h_pts, y_arm - 0.002, mats["paw"], col_fx), rig, f"{b_prefix}.Hand")
            h_ink = bind_single_bone(make_stroke_ribbon(f"{side}_HandInk_{hmode}", h_pts, 0.028, y_arm - 0.006, mats["ink_blue"], col_fx, closed=False), rig, f"{b_prefix}.Hand")
            objs = [h_fill, h_ink]
            for c_idx, c_pts in enumerate(h_creases):
                objs.append(bind_single_bone(make_stroke_ribbon(f"{side}_HandC_{hmode}_{c_idx}", c_pts, 0.022, y_arm - 0.008, mats["ink_blue"], col_fx), rig, f"{b_prefix}.Hand"))
            hand_swaps[hmode] = objs
        return hand_swaps

    hands_near = build_arm("ArmNear", sh_near_x, sh_near_z, -1, -0.12, "ArmNear")
    hands_far = build_arm("ArmFar", sh_far_x, sh_far_z, +1, 0.35, "ArmFar")

    # 9. Bushy Vector Tail (`Tail.1/2/3`) + Curved Cartoon Motion Lines (`frame_0005`!)
    tail_base_raw = [
        (tail_rx + 0.18, tail_rz + 0.12),
        (tail_rx - 0.48, tail_rz - 0.06),
        (tail_rx - 0.68, tail_rz - 0.22),
        (tail_rx - 0.56, tail_rz - 0.42),
        (tail_rx + 0.18, tail_rz - 0.14),
    ]
    tail_base_pts = chaikin_smooth(tail_base_raw, closed=True, passes=2)
    tail_tip_raw = [
        (tail_rx - 0.56, tail_rz - 0.02),
        (tail_rx - 0.96, tail_rz + 0.12),
        (tail_rx - 1.18, tail_rz + 0.09),
        (tail_rx - 1.32, tail_rz - 0.03),
        (tail_rx - 1.24, tail_rz - 0.15),
        (tail_rx - 1.32, tail_rz - 0.27),
        (tail_rx - 1.18, tail_rz - 0.39),
        (tail_rx - 0.96, tail_rz - 0.46),
        (tail_rx - 0.66, tail_rz - 0.42),
    ]
    tail_tip_pts = chaikin_smooth(tail_tip_raw, closed=True, passes=2)
    tail_objs = [
        make_filled_mesh("Tail_Base", tail_base_pts, 0.45, mats["sky"], col_rig),
        make_stroke_ribbon("Tail_BaseInk", tail_base_pts, 0.030, 0.445, mats["ink_blue"], col_rig, closed=True),
        make_filled_mesh("Tail_Tip", tail_tip_pts, 0.44, mats["navy"], col_rig),
        make_stroke_ribbon("Tail_TipInk", tail_tip_pts, 0.030, 0.435, mats["ink_navy"], col_rig, closed=True),
    ]
    for o in tail_objs:
        bind_chain_weights(o, rig, ("Tail.1", "Tail.2", "Tail.3"), "x", tail_rx, tail_rx - tail_len, (0.38, 0.72), blend_half=0.14)

    motion_arcs = [
        bind_single_bone(make_stroke_ribbon("TailMotion_1", quad_bezier((tail_rx - 1.08, tail_rz + 0.22), (tail_rx - 1.26, tail_rz + 0.12), (tail_rx - 1.32, tail_rz - 0.04), 12), 0.018, 0.52, mats["motion"], col_fx), rig, "Tail.3"),
        bind_single_bone(make_stroke_ribbon("TailMotion_2", quad_bezier((tail_rx - 1.20, tail_rz + 0.28), (tail_rx - 1.38, tail_rz + 0.14), (tail_rx - 1.44, tail_rz - 0.06), 12), 0.016, 0.52, mats["motion"], col_fx), rig, "Tail.3"),
        bind_single_bone(make_stroke_ribbon("TailMotion_3", quad_bezier((tail_rx - 1.02, tail_rz - 0.52), (tail_rx - 1.18, tail_rz - 0.48), (tail_rx - 1.28, tail_rz - 0.38), 12), 0.016, 0.52, mats["motion"], col_fx), rig, "Tail.3"),
    ]

    # 10. Orthographic Camera (exact 12.80 x 7.20 matching veo-test.mp4!)
    cam_data = bpy.data.cameras.new("MainCamData")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 12.80
    cam_obj = bpy.data.objects.new("MainCamera", cam_data)
    col_cam.objects.link(cam_obj)
    cam_obj.location = Vector((0.0, -10.0, 3.60))
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    # 11. 10-Second Apple-to-Apple "Hold + Snappy Action" Choreography (300 frames @ 30fps)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"

    def k_loc_xz(bname: str, frame: int, world_dx: float = 0.0, world_dz: float = 0.0):
        # For +Z vertical bones with align_roll((0,1,0)): local +X = world -X, local +Y = world +Z!
        pb = rig.pose.bones[bname]
        pb.location = Vector((-world_dx, world_dz, 0.0))
        pb.keyframe_insert("location", frame=frame)

    def k_rot(bname: str, frame: int, deg_z: float):
        pb = rig.pose.bones[bname]
        pb.rotation_euler = (0.0, 0.0, math.radians(deg_z))
        pb.keyframe_insert("rotation_euler", frame=frame)

    def k_scale(bname: str, frame: int, sx: float, sz: float):
        pb = rig.pose.bones[bname]
        pb.scale = Vector((sx, 1.0, sz))
        pb.keyframe_insert("scale", frame=frame)

    for f in range(1, FRAME_COUNT + 1):
        t = (f - 1) / FPS

        # Beat envelopes (snappy 0.30..0.40s moves, clean grounded HOLDS!)
        # Wave sequence [0.85s .. 4.80s]:
        #   - 0.85..1.25: reach out-left (frame_0002)
        #   - 1.25..1.65: lift up into gentle waving arc (frame_0003)
        #   - 1.65..4.25: relaxed waving arc + happy talk/grin
        #   - 4.25..4.70: snappy return to rock-solid idle (frame_0006)
        reach_out = plateau_snappy(0.85, 1.25, 4.25, 4.70, t)
        lift_high = plateau_snappy(1.25, 1.68, 4.20, 4.65, t)
        wave_osc_env = plateau_snappy(1.65, 1.95, 4.05, 4.30, t)

        # Tail fast happy wag + motion lines during 3.20..4.35s (frame_0005!)
        tail_wag_env = plateau_snappy(3.15, 3.40, 4.20, 4.50, t)

        # Anticipation fist crouch hold [5.55s .. 6.45s] (frame_0007!)
        ant_env = plateau_snappy(5.55, 5.92, 6.42, 6.56, t)

        # Explosive Star-Jump & Laugh [6.45s .. 7.70s] (frame_0008!)
        jump_active = (6.45 <= t <= 7.66)
        u_jump = clamp01((t - 6.45) / (7.66 - 6.45)) if jump_active else 0.0
        # Snappy launch -> buoyant hang at apex (~0.66 BU leaves ear tips cleanly framed!)
        jump_hz = 0.66 * (math.sin(math.pi * u_jump) ** 0.72) if jump_active else 0.0
        jump_pose = plateau_snappy(6.46, 6.70, 7.36, 7.64, t)
        jump_stretch = (math.sin(math.pi * clamp01((t - 6.45) / 0.25)) ** 2 if 6.45 <= t <= 6.70 else 0.0) + (
            math.sin(math.pi * clamp01((t - 7.42) / 0.24)) ** 2 if 7.42 <= t <= 7.66 else 0.0
        )

        # Crisp quick landing squash [7.65s .. 8.05s] -> rock-solid calm end hold [8.05s .. 10.00s]!
        u_land = clamp01((t - 7.65) / 0.36) if (7.65 <= t <= 8.01) else 0.0
        land_sq = math.sin(math.pi * u_land) ** 1.4 if (7.65 <= t <= 8.01) else 0.0

        # Hip Z & Volume Squash/Stretch (zero continuous floaty bob!)
        hip_z = -0.07 * ant_env + jump_hz - 0.09 * land_sq
        sz = (1.0 - 0.04 * ant_env) * (1.0 + 0.06 * jump_stretch) * (1.0 - 0.065 * land_sq)
        sx = 1.0 / sz

        # Torso lean (snappy subtle accents during wave, anticipation, jump)
        wave_tilt = wave_osc_env * 2.2 * math.sin(9.5 * (t - 1.65))
        spine_deg = 1.8 * reach_out + 2.2 * ant_env - 1.2 * jump_pose + 0.5 * wave_tilt
        chest_deg = 1.2 * reach_out + 1.8 * ant_env - 0.8 * jump_pose + 0.6 * wave_tilt
        head_deg = -1.5 * reach_out - 2.0 * ant_env + 2.0 * jump_pose - 0.8 * wave_tilt
        ear_l_deg = 2.0 * jump_pose - 3.0 * land_sq
        ear_r_deg = -2.0 * jump_pose + 3.0 * land_sq

        # Independent Facial Acting (Brows, Pupils, Muzzle Lift!)
        brow_z = (
            0.032 * plateau_snappy(1.65, 1.85, 4.10, 4.35, t)
            + 0.024 * plateau_snappy(2.45, 2.60, 3.15, 3.30, t)
            + 0.095 * jump_pose
        )
        pupil_x = 0.025 * plateau_snappy(1.20, 1.45, 4.30, 4.60, t) - 0.018 * ant_env
        pupil_z = 0.015 * plateau_snappy(1.60, 1.85, 4.20, 4.50, t) - 0.020 * ant_env
        muzzle_z = 0.045 * jump_pose - 0.012 * ant_env

        # ArmNear (rest -X: -90 = straight down inside chest!)
        # - frame_0001 idle: -90, fore=0
        # - frame_0002 reach_out: -14, fore=+14
        # - frame_0003..0005 lift_high wave: +22, fore=+22 + gentle 1.6Hz arc wave!
        # - frame_0007 anticipation fist: elbow back-left (-28), forearm bent forward-down (+82)
        # - frame_0008 star-jump V: +36, fore=+4
        an_u = -90.0
        an_f = 0.0
        an_h = 0.0

        an_u = mix(an_u, -14.0, reach_out)
        an_f = mix(an_f, 14.0, reach_out)
        an_u = mix(an_u, 22.0 + wave_osc_env * 6.0 * math.sin(9.5 * (t - 1.65)), lift_high)
        an_f = mix(an_f, 22.0 + wave_osc_env * 11.0 * math.sin(9.5 * (t - 1.65) - 0.45), lift_high)
        an_h = mix(an_h, wave_osc_env * 10.0 * math.sin(9.5 * (t - 1.65) - 1.05), lift_high)

        an_u = mix(an_u, -28.0, ant_env)
        an_f = mix(an_f, -78.0, ant_env)
        an_h = mix(an_h, -12.0, ant_env)

        an_u = mix(an_u, 36.0, jump_pose)
        an_f = mix(an_f, 4.0, jump_pose)
        an_h = mix(an_h, 4.0, jump_pose)

        # ArmFar (rest +X: +90 = straight down behind right edge!)
        # - frame_0007 anticipation: +46, fore=-20 (fist angled forward-down!)
        # - frame_0008 star-jump V: -36, fore=-4 (symmetrical upper V!)
        af_u = 90.0
        af_f = 0.0
        af_h = 0.0
        af_u = mix(af_u, 46.0, ant_env)
        af_f = mix(af_f, -18.0, ant_env)
        af_u = mix(af_u, -36.0, jump_pose)
        af_f = mix(af_f, -4.0, jump_pose)
        af_h = mix(af_h, -4.0, jump_pose)

        # Legs (100% locked at 0.0 deg on floor until Star-Jump V [frame_0008]: +32/-32!)
        ln_t = mix(0.0, 32.0, jump_pose)
        lf_t = mix(0.0, -32.0, jump_pose)

        # Tail (calm held slightly down-left, crisp wag during 3.15..4.50s + gentle perk on jump)
        wag_val = tail_wag_env * math.sin(18.0 * (t - 3.15))
        t1_deg = -4.0 + 9.0 * wag_val + 8.0 * jump_pose
        t2_deg = -4.0 + 14.0 * tail_wag_env * math.sin(18.0 * (t - 3.15) - 0.6) + 6.0 * jump_pose
        t3_deg = -2.0 + 18.0 * tail_wag_env * math.sin(18.0 * (t - 3.15) - 1.2) + 4.0 * jump_pose

        k_loc_xz("Hip", f, world_dx=0.0, world_dz=hip_z)
        k_scale("Hip", f, sx, sz)
        k_rot("Spine", f, spine_deg)
        k_rot("Chest", f, chest_deg)
        k_rot("Head", f, head_deg)
        k_rot("Ear.L", f, ear_l_deg)
        k_rot("Ear.R", f, ear_r_deg)
        k_loc_xz("BrowCtrl", f, world_dx=0.0, world_dz=brow_z)
        k_loc_xz("PupilCtrl", f, world_dx=pupil_x, world_dz=pupil_z)
        k_loc_xz("MuzzleCtrl", f, world_dx=0.0, world_dz=muzzle_z)

        k_rot("ArmNear.Upper", f, an_u)
        k_rot("ArmNear.Fore", f, an_f)
        k_rot("ArmNear.Hand", f, an_h)
        k_rot("ArmFar.Upper", f, af_u)
        k_rot("ArmFar.Fore", f, af_f)
        k_rot("ArmFar.Hand", f, af_h)

        k_rot("LegNear.Thigh", f, ln_t)
        k_rot("LegFar.Thigh", f, lf_t)

        k_rot("Tail.1", f, t1_deg)
        k_rot("Tail.2", f, t2_deg)
        k_rot("Tail.3", f, t3_deg)

        # Flat Floor Shadow shrinks cleanly during airborne jump!
        sh_scale = 1.0 / (1.0 + 0.52 * max(0.0, jump_hz))
        shadow_obj.scale = Vector((sh_scale * sx, 1.0, sh_scale))
        shadow_obj.keyframe_insert("scale", frame=f)

    bpy.ops.object.mode_set(mode="OBJECT")

    # 12. Discrete Swap Helpers (`CONSTANT` interpolation!)
    def apply_swap_schedule(swaps_dict, schedule):
        for f, active_key in schedule:
            for key, objs in swaps_dict.items():
                hidden = key != active_key
                for o in objs:
                    o.hide_render = hidden
                    o.hide_viewport = hidden
                    o.keyframe_insert("hide_render", frame=f)
                    o.keyframe_insert("hide_viewport", frame=f)
        for objs in swaps_dict.values():
            for o in objs:
                for fc in iter_fcurves(o):
                    for kp in fc.keyframe_points:
                        kp.interpolation = "CONSTANT"

    # Eyelid swaps (smooth halfblink -> blink -> halfblink + joyful squint during Star-Jump!)
    eyelid_schedule = [
        (1, "none"),
        (12, "halfblink"),
        (14, "blink"),
        (17, "halfblink"),
        (19, "none"),
        (148, "halfblink"),
        (150, "blink"),
        (153, "halfblink"),
        (155, "none"),
        (196, "laugh"),
        (228, "none"),
        (262, "halfblink"),
        (264, "blink"),
        (267, "halfblink"),
        (269, "none"),
    ]
    # Add dummy "none" key so all eyelid swaps turn off cleanly
    eyelid_swaps["none"] = []
    apply_swap_schedule(eyelid_swaps, eyelid_schedule)

    # Mouth swaps (smile -> talk_mid -> open_ah -> grin_ee [frame_0004] -> open_ah -> smile -> laugh_wide [frame_0008] -> smile)
    mouth_schedule = [
        (1, "smile"),
        (48, "talk_mid"),
        (50, "open_ah"),
        (72, "talk_mid"),
        (75, "grin_ee"),
        (98, "talk_mid"),
        (101, "open_ah"),
        (125, "talk_mid"),
        (128, "smile"),
        (195, "talk_mid"),
        (197, "laugh_wide"),
        (226, "talk_mid"),
        (229, "smile"),
    ]
    apply_swap_schedule(mouth_swaps, mouth_schedule)

    # Hand swaps (idle -> open [wave] -> idle [hold] -> fist [anticipation!] -> open [jump] -> idle [end hold])
    hand_near_schedule = [
        (1, "idle"),
        (33, "open"),
        (134, "idle"),
        (168, "fist"),
        (195, "open"),
        (232, "idle"),
    ]
    hand_far_schedule = [
        (1, "idle"),
        (168, "fist"),
        (195, "open"),
        (232, "idle"),
    ]
    apply_swap_schedule(hands_near, hand_near_schedule)
    apply_swap_schedule(hands_far, hand_far_schedule)

    # Motion Lines around tail ONLY during active fast wag frames [102..132] (frame_0005!)
    for f, show in [(1, False), (102, True), (108, False), (112, True), (118, False), (122, True), (130, False)]:
        for o in motion_arcs:
            o.hide_render = not show
            o.hide_viewport = not show
            o.keyframe_insert("hide_render", frame=f)
            o.keyframe_insert("hide_viewport", frame=f)
    for o in motion_arcs:
        for fc in iter_fcurves(o):
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT"

    return scene


def render_qa_frames(scene):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"
    # Match exact Veo sampled moments: 0s, 1.1s, 2.0s, 3.0s (grin_ee), 3.8s (motion lines), 6.0s (fist ant), 7.0s (star-jump), 9.0s (end)
    qa_frames = [1, 35, 62, 90, 115, 182, 210, 270]
    for f in qa_frames:
        scene.frame_set(f)
        out_path = OUT_DIR / f"qa3_f{f:03d}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        print(f"[v3] Rendered QA frame {out_path}")


def render_final_mp4(scene):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    mp4_path = OUT_DIR / "bluey_poc_v3_vector.mp4"
    scene.render.filepath = str(mp4_path)
    bpy.ops.render.render(animation=True)
    print(f"[v3] Rendered final MP4: {mp4_path}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    qa_only = "--qa-only" in argv

    scene = build_scene()
    blend_path = THIS_DIR / "bluey_v3_vector.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    print(f"[v3] Saved {blend_path}")

    if qa_only:
        render_qa_frames(scene)
    else:
        render_final_mp4(scene)


if __name__ == "__main__":
    main()
