"""
Build and animate a silky 30fps 2D Bluey-style puppet scene in Blender 5.3.1
using continuous analytic/physics curves, overlapping action, and smooth
in-between facial sprites (half-blink & half-open mouth).

Usage:
  blender --background --factory-startup --python build_bluey_poc.py -- --qa-only
  blender --background --factory-startup --python build_bluey_poc.py
"""

import json
import math
from pathlib import Path
import sys
import bmesh
import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parent
SPRITES_DIR = ROOT / "sprites"
META_PATH = SPRITES_DIR / "sprites_meta.json"
OUT_DIR = ROOT / "out"
OUT_DIR.mkdir(parents=True, exist_ok=True)

BG_PATH = Path(
    r"C:/Users/ariae/.gemini/antigravity/brain/ade468ca-b6fe-4b5f-86d2-58bea0423eb6/.user_uploaded/media_1796865927077_79b3aedd.jpg"
)

FPS = 30
FRAME_COUNT = 240  # 8.0s @ 30fps


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(hex_str: str, alpha: float = 1.0):
    h = hex_str.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


def clamp01(x: float) -> float:
    return 0.0 if x <= 0.0 else (1.0 if x >= 1.0 else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if e1 <= e0:
        return 1.0 if x >= e1 else 0.0
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def bell(a: float, b: float, x: float) -> float:
    """C-infinity raised-cosine bell on [a, b], peaking at 1.0 in the midpoint."""
    if x <= a or x >= b or b <= a:
        return 0.0
    u = (x - a) / (b - a)
    return 0.5 - 0.5 * math.cos(2.0 * math.pi * u)


def plateau(a: float, b: float, c: float, d: float, x: float) -> float:
    """Smooth C1 plateau ramping 0->1 on [a,b], holding 1 on [b,c], ramping 1->0 on [c,d]."""
    return smoothstep(a, b, x) * (1.0 - smoothstep(c, d, x))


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


def make_sprite_material(name: str, image_path: Path):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tex = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(str(image_path), check_existing=True)
    img.colorspace_settings.name = "sRGB"
    img.alpha_mode = "STRAIGHT"
    tex.image = img
    tex.extension = "CLIP"
    tex.interpolation = "Linear"

    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0

    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix_node = nt.nodes.new("ShaderNodeMixShader")

    nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    nt.links.new(tex.outputs["Alpha"], mix_node.inputs["Fac"])
    nt.links.new(tr.outputs[0], mix_node.inputs[1])
    nt.links.new(em.outputs[0], mix_node.inputs[2])
    nt.links.new(mix_node.outputs[0], out.inputs[0])

    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    if hasattr(mat, "use_transparency_overlap"):
        mat.use_transparency_overlap = True
    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"
    return mat


def make_flat_opaque_material(name: str, image_path: Path):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tex = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(str(image_path), check_existing=True)
    img.colorspace_settings.name = "sRGB"
    tex.image = img
    tex.extension = "CLIP"
    tex.interpolation = "Linear"

    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0

    nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs[0])
    return mat


def make_soft_ellipse_material(name: str, linear_rgba, alpha_peak: float = 0.28, edge_start: float = 0.15):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Location"].default_value = (-0.5, -0.5, 0.0)
    mp.inputs["Scale"].default_value = (2.0, 2.0, 1.0)

    vmath = nt.nodes.new("ShaderNodeVectorMath")
    vmath.operation = "LENGTH"

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "EASE"
    ramp.color_ramp.elements[0].position = edge_start
    ramp.color_ramp.elements[0].color = (alpha_peak, alpha_peak, alpha_peak, 1.0)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (0.0, 0.0, 0.0, 1.0)

    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (linear_rgba[0], linear_rgba[1], linear_rgba[2], 1.0)
    em.inputs["Strength"].default_value = 1.0

    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix_node = nt.nodes.new("ShaderNodeMixShader")

    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], vmath.inputs[0])
    nt.links.new(vmath.outputs["Value"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], mix_node.inputs["Fac"])
    nt.links.new(tr.outputs[0], mix_node.inputs[1])
    nt.links.new(em.outputs[0], mix_node.inputs[2])
    nt.links.new(mix_node.outputs[0], out.inputs[0])

    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    if hasattr(mat, "use_transparency_overlap"):
        mat.use_transparency_overlap = True
    return mat


def create_subdivided_card(
    name: str,
    x0: float,
    x1: float,
    z0: float,
    z1: float,
    y: float,
    nx: int,
    nz: int,
    material,
    collection,
    flip_u: bool = False,
):
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    grid = []
    for iz in range(nz + 1):
        vz = iz / nz
        z = z0 + vz * (z1 - z0)
        row = []
        for ix in range(nx + 1):
            ux = ix / nx
            x = x0 + ux * (x1 - x0)
            v = bm.verts.new(Vector((x, 0.0, z)))
            row.append((v, 1.0 - ux if flip_u else ux, vz))
        grid.append(row)

    for iz in range(nz):
        for ix in range(nx):
            v00, u00, w00 = grid[iz][ix]
            v10, u10, w10 = grid[iz][ix + 1]
            v11, u11, w11 = grid[iz + 1][ix + 1]
            v01, u01, w01 = grid[iz + 1][ix]
            face = bm.faces.new((v00, v10, v11, v01))
            uvs = ((u00, w00), (u10, w10), (u11, w11), (u01, w01))
            for loop, uv in zip(face.loops, uvs):
                loop[uv_layer].uv = uv

    bm.to_mesh(mesh)
    bm.free()
    obj.location.y = y
    obj.data.materials.append(material)
    return obj


def bind_torso_weights(obj, rig, torso_z0: float, torso_z1: float):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig

    vg_hip = obj.vertex_groups.new(name="Hip")
    vg_spine = obj.vertex_groups.new(name="Spine")
    vg_chest = obj.vertex_groups.new(name="Chest")
    vg_head = obj.vertex_groups.new(name="Head")
    vg_ears = obj.vertex_groups.new(name="EarTip")

    th = torso_z1 - torso_z0
    for v in obj.data.vertices:
        t = (v.co.z - torso_z0) / th
        w_spine = smoothstep(0.12, 0.36, t)
        w_chest = smoothstep(0.32, 0.56, t)
        w_head = smoothstep(0.54, 0.74, t)
        w_ear = smoothstep(0.78, 0.94, t) * 0.45

        hip_w = max(0.0, 1.0 - w_spine)
        spine_w = max(0.0, w_spine - w_chest)
        chest_w = max(0.0, w_chest - w_head)
        head_w = max(0.0, w_head - w_ear)

        for vg, w in (
            (vg_hip, hip_w),
            (vg_spine, spine_w),
            (vg_chest, chest_w),
            (vg_head, head_w),
            (vg_ears, w_ear),
        ):
            if w > 0.001:
                vg.add([v.index], w, "REPLACE")


def bind_chain_weights(obj, rig, bone_names, axis: str, c0: float, c1: float, splits):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    vgs = [obj.vertex_groups.new(name=bn) for bn in bone_names]
    s1, s2 = splits
    span = c1 - c0
    half_blend = 0.12

    for v in obj.data.vertices:
        val = v.co.x if axis == "x" else v.co.z
        t = (val - c0) / span
        w12 = smoothstep(s1 - half_blend, s1 + half_blend, t)
        w23 = smoothstep(s2 - half_blend, s2 + half_blend, t)
        w0 = max(0.0, 1.0 - w12)
        w2 = w23
        w1 = max(0.0, w12 - w2)
        for vg, w in zip(vgs, (w0, w1, w2)):
            if w > 0.001:
                vg.add([v.index], w, "REPLACE")


def bind_single_bone(obj, rig, bone_name: str):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, "REPLACE")


def build_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    meta = json.loads(META_PATH.read_text(encoding="utf-8"))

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

    scene.world = bpy.data.worlds.new("LivingRoomWorld")
    scene.world.use_nodes = True
    w_bg = scene.world.node_tree.nodes.get("Background")
    if w_bg:
        w_bg.inputs["Color"].default_value = (0.95, 0.90, 0.78, 1.0)
        w_bg.inputs["Strength"].default_value = 1.0

    def get_col(name: str):
        col = bpy.data.collections.new(name)
        scene.collection.children.link(col)
        return col

    col_bg = get_col("01_Background")
    col_fx = get_col("02_Atmosphere")
    col_rig = get_col("03_BlueyRig")
    col_cam = get_col("04_Camera")

    # 1. Living Room Backdrop (16.0 x 9.0 centered at (0, 3.0, 4.5))
    mat_bg = make_flat_opaque_material("LivingRoomBG", BG_PATH)
    create_subdivided_card("LivingRoomBackdrop", -8.0, 8.0, 0.0, 9.0, 3.0, 4, 4, mat_bg, col_bg)

    # Subtle diagonal warm sunlight shafts from right window
    mat_beam = make_soft_ellipse_material("SunBeam", hex_to_linear("#FFF6D6"), alpha_peak=0.055, edge_start=0.05)
    beam1 = create_subdivided_card("SunBeam_1", -0.8, 0.8, -4.5, 4.5, 1.60, 2, 2, mat_beam, col_fx)
    beam1.location = Vector((3.2, 1.60, 5.2))
    beam1.rotation_euler = (0.0, math.radians(-38.0), 0.0)
    beam2 = create_subdivided_card("SunBeam_2", -0.6, 0.6, -4.2, 4.2, 1.65, 2, 2, mat_beam, col_fx)
    beam2.location = Vector((4.8, 1.65, 4.6))
    beam2.rotation_euler = (0.0, math.radians(-38.0), 0.0)

    # 2. Puppet Proportions & Floor Grounding
    floor_z = 1.85
    ppu_torso = 200.0
    tw = meta["sprites"]["torso_smile"]["width"] / ppu_torso
    th = meta["sprites"]["torso_smile"]["height"] / ppu_torso

    torso_z0 = floor_z + 0.60
    torso_z1 = torso_z0 + th
    torso_x0 = -0.5 * tw
    torso_x1 = +0.5 * tw

    ppu_leg = 215.0
    leg_w = meta["sprites"]["leg_near"]["width"] / ppu_leg
    leg_h = meta["sprites"]["leg_near"]["height"] / ppu_leg
    leg_z0 = floor_z - 0.035
    leg_z1 = leg_z0 + leg_h
    leg_near_cx = -0.26
    leg_far_cx = +0.30
    leg_near_x0 = leg_near_cx - 0.38 * leg_w
    leg_near_x1 = leg_near_x0 + leg_w
    leg_far_x0 = leg_far_cx - 0.38 * leg_w
    leg_far_x1 = leg_far_x0 + leg_w

    ppu_arm = 240.0
    arm_len = meta["sprites"]["arm_near"]["width"] / ppu_arm
    arm_h = meta["sprites"]["arm_near"]["height"] / ppu_arm
    sh_near_x, sh_near_z = -0.48, torso_z0 + 1.02
    sh_far_x, sh_far_z = +0.52, torso_z0 + 1.00

    ppu_tail = 215.0
    tail_len = meta["sprites"]["tail"]["width"] / ppu_tail
    tail_h = meta["sprites"]["tail"]["height"] / ppu_tail
    tail_root_x, tail_root_z = -0.52, torso_z0 + 0.30

    # 3. Create Armature (`BlueyRig`) with canonical +Z = world +Y roll
    arm_data = bpy.data.armatures.new("BlueyRigData")
    rig = bpy.data.objects.new("BlueyRig", arm_data)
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

    b_root = add_bone("Root", (0.0, 0.0, floor_z), (0.0, 0.0, floor_z + 0.45))
    b_hip = add_bone("Hip", (0.0, 0.0, torso_z0), (0.0, 0.0, torso_z0 + 0.65), b_root)
    b_spine = add_bone("Spine", (0.0, 0.0, torso_z0 + 0.65), (0.0, 0.0, torso_z0 + 1.35), b_hip, True)
    b_chest = add_bone("Chest", (0.0, 0.0, torso_z0 + 1.35), (0.0, 0.0, torso_z0 + 2.05), b_spine, True)
    b_head = add_bone("Head", (0.0, 0.0, torso_z0 + 2.05), (0.0, 0.0, torso_z0 + 2.75), b_chest, True)
    add_bone("EarTip", (0.0, 0.0, torso_z0 + 2.75), (0.0, 0.0, torso_z1), b_head, True)

    an_u = add_bone("ArmNear.Upper", (sh_near_x, 0.0, sh_near_z), (sh_near_x - 0.50 * arm_len, 0.0, sh_near_z), b_chest)
    an_f = add_bone("ArmNear.Fore", (sh_near_x - 0.50 * arm_len, 0.0, sh_near_z), (sh_near_x - 0.78 * arm_len, 0.0, sh_near_z), an_u, True)
    add_bone("ArmNear.Hand", (sh_near_x - 0.78 * arm_len, 0.0, sh_near_z), (sh_near_x - 1.00 * arm_len, 0.0, sh_near_z), an_f, True)

    af_u = add_bone("ArmFar.Upper", (sh_far_x, 0.0, sh_far_z), (sh_far_x + 0.50 * arm_len, 0.0, sh_far_z), b_chest)
    af_f = add_bone("ArmFar.Fore", (sh_far_x + 0.50 * arm_len, 0.0, sh_far_z), (sh_far_x + 0.78 * arm_len, 0.0, sh_far_z), af_u, True)
    add_bone("ArmFar.Hand", (sh_far_x + 0.78 * arm_len, 0.0, sh_far_z), (sh_far_x + 1.00 * arm_len, 0.0, sh_far_z), af_f, True)

    knee_z = floor_z + 0.54
    ankle_z = floor_z + 0.22
    ln_t = add_bone("LegNear.Thigh", (leg_near_cx, 0.0, leg_z1 - 0.06), (leg_near_cx, 0.0, knee_z), b_hip)
    ln_s = add_bone("LegNear.Shin", (leg_near_cx, 0.0, knee_z), (leg_near_cx, 0.0, ankle_z), ln_t, True)
    add_bone("LegNear.Foot", (leg_near_cx, 0.0, ankle_z), (leg_near_cx + 0.14, 0.0, floor_z), ln_s, True)

    lf_t = add_bone("LegFar.Thigh", (leg_far_cx, 0.0, leg_z1 - 0.06), (leg_far_cx, 0.0, knee_z), b_hip)
    lf_s = add_bone("LegFar.Shin", (leg_far_cx, 0.0, knee_z), (leg_far_cx, 0.0, ankle_z), lf_t, True)
    add_bone("LegFar.Foot", (leg_far_cx, 0.0, ankle_z), (leg_far_cx + 0.14, 0.0, floor_z), lf_s, True)

    t1 = add_bone("Tail.1", (tail_root_x, 0.0, tail_root_z), (tail_root_x - 0.36 * tail_len, 0.0, tail_root_z), b_hip)
    t2 = add_bone("Tail.2", (tail_root_x - 0.36 * tail_len, 0.0, tail_root_z), (tail_root_x - 0.70 * tail_len, 0.0, tail_root_z + 0.04), t1, True)
    add_bone("Tail.3", (tail_root_x - 0.70 * tail_len, 0.0, tail_root_z + 0.04), (tail_root_x - 1.00 * tail_len, 0.0, tail_root_z + 0.10), t2, True)

    bpy.ops.object.mode_set(mode="OBJECT")

    # 4. Build All 6 Expression Torso Cards + Limbs with Strict Y-Depth Ordering
    expr_names = ("torso_smile", "torso_halfblink", "torso_blink", "torso_talk_mid", "torso_talk", "torso_laugh")
    expr_objs = {}
    for expr_name in expr_names:
        mat = make_sprite_material(f"Mat_{expr_name}", Path(meta["sprites"][expr_name]["file"]))
        obj = create_subdivided_card(
            f"Torso_{expr_name}",
            torso_x0,
            torso_x1,
            torso_z0,
            torso_z1,
            0.00,
            18,
            28,
            mat,
            col_rig,
        )
        bind_torso_weights(obj, rig, torso_z0, torso_z1)
        expr_objs[expr_name] = obj

    mat_tail = make_sprite_material("Mat_tail", Path(meta["sprites"]["tail"]["file"]))
    tail_obj = create_subdivided_card(
        "Tail",
        tail_root_x - tail_len + 0.12,
        tail_root_x + 0.12,
        tail_root_z - 0.45 * tail_h,
        tail_root_z + 0.55 * tail_h,
        0.36,
        24,
        10,
        mat_tail,
        col_rig,
        flip_u=True,
    )
    bind_chain_weights(tail_obj, rig, ("Tail.1", "Tail.2", "Tail.3"), "x", tail_root_x, tail_root_x - tail_len, (0.36, 0.70))

    mat_leg_far = make_sprite_material("Mat_leg_far", Path(meta["sprites"]["leg_far"]["file"]))
    leg_far_obj = create_subdivided_card("LegFar", leg_far_x0, leg_far_x1, leg_z0, leg_z1, 0.28, 10, 24, mat_leg_far, col_rig)
    bind_chain_weights(leg_far_obj, rig, ("LegFar.Thigh", "LegFar.Shin", "LegFar.Foot"), "z", leg_z1 - 0.06, floor_z, (0.46, 0.76))

    mat_leg_near = make_sprite_material("Mat_leg_near", Path(meta["sprites"]["leg_near"]["file"]))
    leg_near_obj = create_subdivided_card("LegNear", leg_near_x0, leg_near_x1, leg_z0, leg_z1, 0.12, 10, 24, mat_leg_near, col_rig)
    bind_chain_weights(leg_near_obj, rig, ("LegNear.Thigh", "LegNear.Shin", "LegNear.Foot"), "z", leg_z1 - 0.06, floor_z, (0.46, 0.76))

    mat_arm_far = make_sprite_material("Mat_arm_far", Path(meta["sprites"]["arm_far"]["file"]))
    arm_far_obj = create_subdivided_card(
        "ArmFar",
        sh_far_x - 0.14,
        sh_far_x - 0.14 + arm_len,
        sh_far_z - 0.50 * arm_h,
        sh_far_z + 0.50 * arm_h,
        0.20,
        24,
        10,
        mat_arm_far,
        col_rig,
    )
    bind_chain_weights(arm_far_obj, rig, ("ArmFar.Upper", "ArmFar.Fore", "ArmFar.Hand"), "x", sh_far_x, sh_far_x + arm_len - 0.14, (0.48, 0.77))

    mat_arm_near = make_sprite_material("Mat_arm_near", Path(meta["sprites"]["arm_near"]["file"]))
    arm_near_obj = create_subdivided_card(
        "ArmNear",
        sh_near_x + 0.14 - arm_len,
        sh_near_x + 0.14,
        sh_near_z - 0.50 * arm_h,
        sh_near_z + 0.50 * arm_h,
        -0.10,
        24,
        10,
        mat_arm_near,
        col_rig,
        flip_u=True,
    )
    bind_chain_weights(arm_near_obj, rig, ("ArmNear.Upper", "ArmNear.Fore", "ArmNear.Hand"), "x", sh_near_x, sh_near_x - arm_len + 0.14, (0.48, 0.77))

    tb = meta["torso_blue_rgb"]
    tb_lin = (srgb_to_linear(tb[0]), srgb_to_linear(tb[1]), srgb_to_linear(tb[2]))
    mat_patch = make_soft_ellipse_material("ShoulderPatchMat", tb_lin, alpha_peak=1.0, edge_start=0.72)
    patch_obj = create_subdivided_card(
        "ShoulderPatch",
        sh_near_x - 0.14,
        sh_near_x + 0.15,
        sh_near_z - 0.14,
        sh_near_z + 0.19,
        -0.14,
        4,
        4,
        mat_patch,
        col_rig,
    )
    bind_single_bone(patch_obj, rig, "Chest")

    shadow_z = floor_z + 0.055
    mat_shadow = make_soft_ellipse_material("GroundShadowMat", hex_to_linear("#3D241C"), alpha_peak=0.28, edge_start=0.12)
    shadow_obj = create_subdivided_card("GroundShadow", -0.80, 0.80, shadow_z - 0.14, shadow_z + 0.14, 0.60, 4, 4, mat_shadow, col_fx)
    for v in shadow_obj.data.vertices:
        v.co.z -= shadow_z
    shadow_obj.location = Vector((-4.8, 0.60, shadow_z))

    # 5. Orthographic Camera
    cam_data = bpy.data.cameras.new("MainCamData")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 15.4
    cam_obj = bpy.data.objects.new("MainCamera", cam_data)
    col_cam.objects.link(cam_obj)
    cam_obj.location = Vector((-0.25, -10.0, 4.45))
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    # 6. Pre-compute Smooth Integrated Speed / Walk Phase / Tail Phase across 240 frames @ 30fps
    dt = 1.0 / FPS
    times = [(f - 1) * dt for f in range(1, FRAME_COUNT + 1)]

    # Smooth walk velocity curve (ease-in 0..0.32s, steady cruise 0.32..1.65s, smooth ease-out 1.65..2.18s)
    raw_vx = [plateau(0.0, 0.32, 1.65, 2.18, t) for t in times]
    total_dist = sum(raw_vx) * dt
    scale_vx = 4.80 / total_dist

    x_pos = []
    phi_walk = []
    tail_phase = []
    cur_x = -4.80
    cur_phi = 0.0
    cur_tail = 0.0
    for i, t in enumerate(times):
        v_rel = raw_vx[i]
        vx = v_rel * scale_vx
        cur_x += vx * dt
        # Stride speed tracks actual ground velocity (~11.2 rad/s at cruise -> ~3.6 steps in 2s)
        cur_phi += 11.2 * v_rel * dt
        # Smooth tail wag rate modulation (steady 5.2 rad/s -> excited 9.6 rad/s during wave/laugh)
        excited = plateau(2.25, 2.75, 5.75, 6.35, t)
        wag_rate = 5.2 + 4.4 * excited
        cur_tail += wag_rate * dt
        x_pos.append(cur_x)
        phi_walk.append(cur_phi)
        tail_phase.append(cur_tail)

    # 7. Per-frame Continuous Analytic + Overlapping-Action Evaluation (frames 1..240)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"

    def k_loc(bone_name: str, frame: int, x: float = 0.0, z: float = 0.0):
        pb = rig.pose.bones[bone_name]
        pb.location = Vector((x, 0.0, z))
        pb.keyframe_insert("location", frame=frame)

    def k_rot(bone_name: str, frame: int, deg_z: float):
        pb = rig.pose.bones[bone_name]
        pb.rotation_euler = (0.0, 0.0, math.radians(deg_z))
        pb.keyframe_insert("rotation_euler", frame=frame)

    def k_scale(bone_name: str, frame: int, sx: float, sz: float):
        pb = rig.pose.bones[bone_name]
        pb.scale = Vector((sx, 1.0, sz))
        pb.keyframe_insert("scale", frame=frame)

    for idx, f in enumerate(range(1, FRAME_COUNT + 1)):
        t = times[idx]
        v_rel = raw_vx[idx]
        phi = phi_walk[idx]
        wag = tail_phase[idx]

        # Subtle settle overshoot right as she arrives on the rug (2.05..2.45s)
        arrive_overshoot = 0.045 * bell(1.98, 2.48, t)
        root_x = x_pos[idx] + arrive_overshoot

        # Beat blend envelopes (with subtle frame-lag variants for overlapping action)
        stride_amp = smoothstep(0.0, 0.28, v_rel)
        wave_env = plateau(2.08, 2.48, 3.88, 4.32, t)
        wave_fore_env = plateau(2.14, 2.54, 3.92, 4.36, t)
        wave_hand_env = plateau(2.20, 2.60, 3.96, 4.40, t)

        crouch_env = smoothstep(4.30, 4.66, t) * (1.0 - smoothstep(4.68, 4.82, t))
        crouch_arm_env = smoothstep(4.34, 4.70, t) * (1.0 - smoothstep(4.70, 4.84, t))

        # Airborne hop parabola [4.75 .. 5.72]
        hop_active = 1.0 if (4.75 <= t <= 5.72) else 0.0
        u_hop = clamp01((t - 4.75) / (5.72 - 4.75)) if hop_active else 0.0
        hop_hz = 0.94 * ((4.0 * u_hop * (1.0 - u_hop)) ** 0.88) if hop_active else 0.0
        stretch_env = bell(4.72, 5.02, t) + bell(5.45, 5.74, t)
        laugh_arm_env = plateau(4.73, 5.00, 5.44, 5.76, t)
        laugh_hand_env = plateau(4.79, 5.06, 5.48, 5.82, t)
        hop_kick_env = bell(4.76, 5.70, t)

        # Damped landing squash + soft upward rebound [5.70 .. 6.50]
        land_squash = bell(5.70, 6.08, t)
        land_rebound = bell(6.00, 6.38, t)

        # Continuous soft breathing across idle/wave (muted during vigorous hop)
        breath_amp = (1.0 - max(crouch_env, hop_active, land_squash)) * (1.0 - 0.5 * stride_amp)
        br = math.sin(2.0 * math.pi * 0.42 * t)
        br_lag = math.sin(2.0 * math.pi * 0.42 * t - 0.55)

        # --- Hip Z + Volume-Preserving Squash & Stretch ---
        walk_hz = stride_amp * 0.085 * (0.5 - 0.5 * math.cos(2.0 * phi))
        wave_bob = wave_env * 0.018 * (0.5 - 0.5 * math.cos(2.0 * 13.0 * (t - 2.48)))
        hip_z = (
            walk_hz
            + wave_bob
            - 0.21 * crouch_env
            + hop_hz
            - 0.18 * land_squash
            + 0.045 * land_rebound
            + 0.012 * breath_amp * br
        )

        walk_sz = 1.0 + stride_amp * 0.028 * math.cos(2.0 * phi - 0.45)
        sz = (
            walk_sz
            * (1.0 - 0.115 * crouch_env)
            * (1.0 + 0.085 * stretch_env)
            * (1.0 - 0.11 * land_squash)
            * (1.0 + 0.025 * land_rebound)
            * (1.0 + 0.008 * breath_amp * br)
        )
        sx = 1.0 / max(0.75, sz)

        # --- Spine -> Chest -> Head -> EarTip (Overlapping Phase Lag) ---
        tw_wave = t - 2.48
        w_osc = 13.0
        spine_deg = (
            stride_amp * (2.6 + 1.8 * math.sin(phi - 0.3))
            + wave_env * (2.2 + 1.8 * math.sin(w_osc * tw_wave - 0.25))
            - 6.5 * crouch_env
            + 2.5 * land_squash
            + 0.9 * breath_amp * br
        )
        chest_deg = (
            stride_amp * (2.0 + 1.5 * math.sin(phi - 0.65))
            + wave_fore_env * (2.0 + 2.0 * math.sin(w_osc * tw_wave - 0.60))
            - 5.5 * crouch_env
            + 1.6 * hop_kick_env
            + 2.5 * land_squash
            + 0.9 * breath_amp * br_lag
        )
        head_deg = (
            stride_amp * (-1.5 * math.sin(phi - 0.95))
            + wave_hand_env * (-3.2 + 2.6 * math.sin(w_osc * tw_wave - 0.95))
            + 6.5 * crouch_env
            - 6.8 * hop_kick_env
            + 4.5 * land_squash
            - 1.3 * breath_amp * br_lag
        )
        ear_deg = (
            stride_amp * (3.8 * math.cos(2.0 * phi - 0.9))
            + wave_hand_env * (3.5 * math.sin(w_osc * tw_wave - 1.35))
            - 6.0 * crouch_env
            + 8.5 * hop_kick_env
            - 7.5 * land_squash
            + 1.6 * breath_amp * math.sin(2.0 * math.pi * 0.42 * t - 1.0)
        )

        # --- ArmNear (rest -X: -78 = down, +28 = up-left, +fore = elbow bend up) ---
        base_an_u = -78.0 + 2.2 * breath_amp * br + stride_amp * (18.0 * math.sin(phi))
        base_an_f = 12.0 + stride_amp * (5.0 + 6.0 * math.sin(phi - 0.65))
        base_an_h = 3.0 + stride_amp * (4.0 * math.sin(phi - 1.15))

        wave_an_u = 28.0 + 4.5 * math.sin(w_osc * tw_wave)
        wave_an_f = 55.0 + 21.0 * math.sin(w_osc * tw_wave - 0.50)
        wave_an_h = 18.0 * math.sin(w_osc * tw_wave - 1.15)

        an_u = mix(base_an_u, wave_an_u, wave_env)
        an_f = mix(base_an_f, wave_an_f, wave_fore_env)
        an_h = mix(base_an_h, wave_an_h, wave_hand_env)

        an_u = mix(an_u, -104.0, crouch_arm_env)
        an_f = mix(an_f, 22.0, crouch_arm_env)
        an_h = mix(an_h, 8.0, crouch_arm_env)

        an_u = mix(an_u, 22.0 + 4.0 * math.sin(2.0 * math.pi * u_hop), laugh_arm_env)
        an_f = mix(an_f, 22.0 + 6.0 * math.sin(2.0 * math.pi * u_hop - 0.5), laugh_hand_env)
        an_h = mix(an_h, 12.0, laugh_hand_env)

        an_u += 10.0 * land_squash
        an_f += 12.0 * land_squash

        # --- ArmFar (rest +X: +78 = down, -28 = up-right wide) ---
        af_u = 78.0 - 2.2 * breath_amp * br + stride_amp * (18.0 * math.sin(phi))
        af_f = -10.0 - stride_amp * (5.0 + 5.0 * math.sin(phi - 0.65))
        af_h = -3.0 - stride_amp * (4.0 * math.sin(phi - 1.15))

        af_u = mix(af_u, 72.0 - 4.0 * math.sin(w_osc * tw_wave - 0.4), wave_env)
        af_u = mix(af_u, 102.0, crouch_arm_env)
        af_f = mix(af_f, -20.0, crouch_arm_env)

        af_u = mix(af_u, -28.0 - 4.0 * math.sin(2.0 * math.pi * u_hop), laugh_arm_env)
        af_f = mix(af_f, -22.0 - 6.0 * math.sin(2.0 * math.pi * u_hop - 0.5), laugh_hand_env)
        af_h = mix(af_h, -10.0, laugh_hand_env)

        af_u -= 10.0 * land_squash
        af_f -= 10.0 * land_squash

        # --- Legs (-deg Thigh forward, +deg Shin knee back, -deg Foot level) ---
        ln_t = stride_amp * (-20.0 * math.sin(phi))
        ln_s = stride_amp * (14.0 + 16.0 * math.sin(phi - 1.05))
        ln_f = stride_amp * (-9.0 * math.sin(phi - 0.55))

        lf_t = stride_amp * (20.0 * math.sin(phi))
        lf_s = stride_amp * (14.0 - 16.0 * math.sin(phi - 1.05))
        lf_f = stride_amp * (9.0 * math.sin(phi - 0.55))

        # Crouch & Landing Knee Compression
        knee_flex = min(1.0, crouch_env + 0.85 * land_squash)
        ln_t = mix(ln_t, -24.0, knee_flex)
        ln_s = mix(ln_s, 44.0, knee_flex)
        ln_f = mix(ln_f, -20.0, knee_flex)
        lf_t = mix(lf_t, -24.0, knee_flex)
        lf_s = mix(lf_s, 44.0, knee_flex)
        lf_f = mix(lf_f, -20.0, knee_flex)

        # Joyful airborne kick (asymmetric cute dangle)
        ln_t = mix(ln_t, -16.0, hop_kick_env)
        ln_s = mix(ln_s, 38.0, hop_kick_env)
        ln_f = mix(ln_f, 8.0, hop_kick_env)
        lf_t = mix(lf_t, 16.0, hop_kick_env)
        lf_s = mix(lf_s, 30.0, hop_kick_env)
        lf_f = mix(lf_f, -8.0, hop_kick_env)

        # --- Traveling-Wave Tail ---
        tail_amp = 1.0 + 0.45 * plateau(2.25, 2.70, 5.75, 6.25, t)
        t1_deg = 6.5 * tail_amp * math.sin(wag)
        t2_deg = 9.5 * tail_amp * math.sin(wag - 0.72)
        t3_deg = 13.0 * tail_amp * math.sin(wag - 1.44)

        shadow_scale = 1.0 / (1.0 + 0.85 * max(0.0, hip_z))

        k_loc("Root", f, x=-root_x, z=0.0)
        k_loc("Hip", f, x=0.0, z=hip_z)
        k_scale("Hip", f, sx, sz)
        k_rot("Spine", f, spine_deg)
        k_rot("Chest", f, chest_deg)
        k_rot("Head", f, head_deg)
        k_rot("EarTip", f, ear_deg)

        k_rot("ArmNear.Upper", f, an_u)
        k_rot("ArmNear.Fore", f, an_f)
        k_rot("ArmNear.Hand", f, an_h)

        k_rot("ArmFar.Upper", f, af_u)
        k_rot("ArmFar.Fore", f, af_f)
        k_rot("ArmFar.Hand", f, af_h)

        k_rot("LegNear.Thigh", f, ln_t)
        k_rot("LegNear.Shin", f, ln_s)
        k_rot("LegNear.Foot", f, ln_f)

        k_rot("LegFar.Thigh", f, lf_t)
        k_rot("LegFar.Shin", f, lf_s)
        k_rot("LegFar.Foot", f, lf_f)

        k_rot("Tail.1", f, t1_deg)
        k_rot("Tail.2", f, t2_deg)
        k_rot("Tail.3", f, t3_deg)

        shadow_obj.location = Vector((root_x + 0.04, 0.60, shadow_z))
        shadow_obj.scale = Vector((shadow_scale * sx, 1.0, max(0.45, shadow_scale)))
        shadow_obj.keyframe_insert("location", frame=f)
        shadow_obj.keyframe_insert("scale", frame=f)

        # Smooth Continuous Camera Glide
        zoom_t = smoothstep(0.15, 2.25, t)
        hop_cam = bell(4.70, 5.82, t)
        cam_x = mix(-0.25, 0.05, zoom_t)
        cam_z = mix(4.45, 3.85, zoom_t) + 0.24 * hop_cam
        cam_os = mix(15.40, 10.60, zoom_t) + 0.58 * hop_cam
        cam_obj.location = Vector((cam_x, -10.0, cam_z))
        cam_obj.keyframe_insert("location", frame=f)
        cam_data.ortho_scale = cam_os
        cam_data.keyframe_insert("ortho_scale", frame=f)

    bpy.ops.object.mode_set(mode="OBJECT")

    # 8. Smooth In-Between Facial Expression Schedule (halfblink + talk_mid bridges)
    schedule = [
        (1, "torso_smile"),
        (32, "torso_halfblink"),
        (34, "torso_blink"),
        (37, "torso_halfblink"),
        (39, "torso_smile"),
        (69, "torso_halfblink"),
        (71, "torso_blink"),
        (74, "torso_halfblink"),
        (76, "torso_smile"),
        (78, "torso_talk_mid"),
        (80, "torso_talk"),
        (96, "torso_talk_mid"),
        (98, "torso_smile"),
        (101, "torso_talk_mid"),
        (103, "torso_talk"),
        (120, "torso_talk_mid"),
        (122, "torso_smile"),
        (136, "torso_halfblink"),
        (138, "torso_blink"),
        (141, "torso_halfblink"),
        (143, "torso_smile"),
        (145, "torso_talk_mid"),
        (147, "torso_laugh"),
        (173, "torso_talk"),
        (177, "torso_talk_mid"),
        (180, "torso_smile"),
        (214, "torso_halfblink"),
        (216, "torso_blink"),
        (219, "torso_halfblink"),
        (221, "torso_smile"),
    ]
    for f, active_name in schedule:
        for name, obj in expr_objs.items():
            hidden = name != active_name
            obj.hide_render = hidden
            obj.hide_viewport = hidden
            obj.keyframe_insert("hide_render", frame=f)
            obj.keyframe_insert("hide_viewport", frame=f)

    for obj in expr_objs.values():
        for fc in iter_fcurves(obj):
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT"

    # Gentle drift on window sunbeams
    beam1.keyframe_insert("location", frame=1)
    beam1.location = Vector((3.45, 1.60, 5.25))
    beam1.keyframe_insert("location", frame=FRAME_COUNT)

    return scene


def render_qa_frames(scene):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"

    # Cover walk, halfblink transition, wave+talk, crouch, mid-air laugh, idle
    qa_frames = [22, 70, 90, 140, 158, 225]
    for f in qa_frames:
        scene.frame_set(f)
        out_path = OUT_DIR / f"qa2_f{f:03d}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        print(f"[poc] Rendered QA frame {out_path}")


def render_final_mp4(scene):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    mp4_path = OUT_DIR / "bluey_poc_v2_smooth.mp4"
    scene.render.filepath = str(mp4_path)
    bpy.ops.render.render(animation=True)
    print(f"[poc] Rendered final MP4: {mp4_path}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    qa_only = "--qa-only" in argv

    scene = build_scene()
    blend_path = ROOT / "bluey_poc.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    print(f"[poc] Saved {blend_path}")

    if qa_only:
        render_qa_frames(scene)
    else:
        render_final_mp4(scene)


if __name__ == "__main__":
    main()
