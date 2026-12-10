"""
Template Shot Builder (POC v4 Hybrid Engine for Blender 5.3.1):
100% Original Illustrated Puppet Sprites + Background Plate combined with
Silky "Hold + Snappy Action" 30fps Motion Engine, Dual Quaternion Skinning,
Counter-Balance Body Lean, Decoupled Head Tilts & Forearm/Wrist Velocity Drag.

Duplicate this file per shot (e.g. build_shot_01.py) and customize Section 6 & 7
to match @Shoyu's timestamped acting beat sheet.

Usage (Windows Blender 5.3.1):
  QA frames only:
    "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" --background --factory-startup --python build_puppet_shot_template.py -- --sprites "<sprites_dir>" --bg "<bg_path>" --out "<out_dir>" --qa-only
  Final MP4:
    "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" --background --factory-startup --python build_puppet_shot_template.py -- --sprites "<sprites_dir>" --bg "<bg_path>" --out "<out_dir>" --mp4-name "shot_01_final.mp4"
"""

import argparse
import json
import math
from pathlib import Path
import sys
import bmesh
import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parent
DEFAULT_POC = ROOT.parent / "poc-bluey"

FPS = 30
FRAME_COUNT = 300  # 10.0s @ 30fps


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build & render 2D Bluey-style hybrid puppet shot in Blender 5.3.1.")
    parser.add_argument("--sprites", type=Path, default=DEFAULT_POC / "sprites", help="Directory with sprites_meta.json and PNGs.")
    parser.add_argument("--bg", type=Path, required=True, help="Path to 16:9 background plate image.")
    parser.add_argument("--out", type=Path, default=DEFAULT_POC / "out", help="Output directory for QA PNGs and final MP4.")
    parser.add_argument("--blend", type=Path, default=None, help="Optional .blend output path (defaults to <out>/<mp4_stem>.blend).")
    parser.add_argument("--mp4-name", type=str, default="shot_render.mp4", help="Output MP4 filename inside --out.")
    parser.add_argument("--qa-only", action="store_true", help="Render QA keyframe PNGs only, skipping full MP4 render.")
    return parser.parse_args(argv)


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


def smootherstep(e0: float, e1: float, x: float) -> float:
    """C2-continuous quintic easing (zero acceleration snaps at start/end)."""
    if e1 <= e0:
        return 1.0 if x >= e1 else 0.0
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def plateau_c2(a: float, b: float, c: float, d: float, x: float) -> float:
    return smootherstep(a, b, x) * (1.0 - smootherstep(c, d, x))


def ease_snappy(a: float, b: float, x: float) -> float:
    """Crisp cartoon in-out-quart curve (fast snappy middle, rock-solid holds)."""
    if x <= a:
        return 0.0
    if x >= b or b <= a:
        return 1.0
    t = (x - a) / (b - a)
    if t < 0.5:
        return 8.0 * (t**4)
    return 1.0 - ((-2.0 * t + 2.0) ** 4) / 2.0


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


def make_solid_opaque_mat(name: str, hex_str: str):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = hex_to_linear(hex_str, 1.0)
    em.inputs["Strength"].default_value = 1.0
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


def create_motion_arc(name: str, p0, p1, p2, width: float, y: float, mat, collection):
    pts = []
    for i in range(13):
        t = i / 12.0
        mt = 1.0 - t
        pts.append((mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0], mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]))

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    bm = bmesh.new()

    half = 0.5 * width
    lv, rv = [], []
    n = len(pts)
    for i, (px, pz) in enumerate(pts):
        p_prev = pts[max(0, i - 1)]
        p_next = pts[min(n - 1, i + 1)]
        tx, tz = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
        tl = math.hypot(tx, tz) or 1.0
        nx, nz = -tz / tl, tx / tl
        taper = math.sin((i / (n - 1)) * math.pi) * 0.75 + 0.25
        lv.append(bm.verts.new(Vector((px + nx * half * taper, 0.0, pz + nz * half * taper))))
        rv.append(bm.verts.new(Vector((px - nx * half * taper, 0.0, pz - nz * half * taper))))

    for i in range(n - 1):
        bm.faces.new((rv[i], rv[i + 1], lv[i + 1], lv[i]))

    bm.to_mesh(mesh)
    bm.free()
    obj.location.y = y
    obj.data.materials.append(mat)
    return obj


def bind_single_bone(obj, rig, bone_name: str):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, "REPLACE")


def bind_torso_weights(obj, rig, torso_z0: float, torso_z1: float):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_deform_preserve_volume = True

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
        w_ear = smoothstep(0.78, 0.94, t) * 0.40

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


def bind_chain_weights(obj, rig, bone_names, axis: str, c0: float, c1: float, splits, blend_half: float = 0.16):
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_deform_preserve_volume = True
    vgs = [obj.vertex_groups.new(name=bn) for bn in bone_names]
    s1, s2 = splits
    span = c1 - c0

    for v in obj.data.vertices:
        val = v.co.x if axis == "x" else v.co.z
        t = (val - c0) / span
        w12 = smoothstep(s1 - blend_half, s1 + blend_half, t)
        w23 = smoothstep(s2 - blend_half, s2 + blend_half, t)
        w0 = max(0.0, 1.0 - w12)
        w2 = w23
        w1 = max(0.0, w12 - w2)
        for vg, w in zip(vgs, (w0, w1, w2)):
            if w > 0.001:
                vg.add([v.index], w, "REPLACE")


def build_scene(sprites_dir: Path, bg_path: Path):
    meta_path = sprites_dir / "sprites_meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"sprites_meta.json not found in: {sprites_dir}")
    if not bg_path.exists():
        raise FileNotFoundError(f"Background image not found: {bg_path}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    meta = json.loads(meta_path.read_text(encoding="utf-8"))

    def spr_file(name: str) -> Path:
        p = Path(meta["sprites"][name]["file"])
        if p.exists():
            return p
        local = sprites_dir / f"{name}.png"
        if local.exists():
            return local
        raise FileNotFoundError(f"Missing sprite '{name}.png' in {sprites_dir}")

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

    scene.world = bpy.data.worlds.new("StudioWorld")
    scene.world.use_nodes = True
    w_bg = scene.world.node_tree.nodes.get("Background")
    if w_bg:
        w_bg.inputs["Color"].default_value = (0.95, 0.90, 0.78, 1.0)
        w_bg.inputs["Strength"].default_value = 1.0

    col_bg = bpy.data.collections.new("01_Background")
    col_fx = bpy.data.collections.new("02_Atmosphere")
    col_rig = bpy.data.collections.new("03_PuppetRig")
    col_cam = bpy.data.collections.new("04_Camera")
    for c in (col_bg, col_fx, col_rig, col_cam):
        scene.collection.children.link(c)

    # 1. Background Plate + Soft Light Shafts + Floor Shadow
    mat_bg = make_flat_opaque_material("SceneBG", bg_path)
    create_subdivided_card("SceneBackdrop", -8.0, 8.0, 0.0, 9.0, 3.0, 4, 4, mat_bg, col_bg)

    mat_beam = make_soft_ellipse_material("SunBeam", hex_to_linear("#FFF6D6"), alpha_peak=0.045, edge_start=0.05)
    beam1 = create_subdivided_card("SunBeam_1", -0.8, 0.8, -4.5, 4.5, 1.60, 2, 2, mat_beam, col_fx)
    beam1.location = Vector((3.2, 1.60, 5.2))
    beam1.rotation_euler = (0.0, math.radians(-38.0), 0.0)
    beam2 = create_subdivided_card("SunBeam_2", -0.6, 0.6, -4.2, 4.2, 1.65, 2, 2, mat_beam, col_fx)
    beam2.location = Vector((4.8, 1.65, 4.6))
    beam2.rotation_euler = (0.0, math.radians(-38.0), 0.0)

    # 2. Puppet Proportions (using original drawn sprites!)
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
    arm_len = meta["sprites"]["arm_near_open"]["width"] / ppu_arm
    arm_h = (meta["sprites"]["arm_near_open"]["height"] / ppu_arm) * 0.82
    sh_near_x, sh_near_z = -0.52, torso_z0 + 1.02
    sh_far_x, sh_far_z = +0.52, torso_z0 + 1.00

    ppu_tail = 215.0
    tail_len = meta["sprites"]["tail"]["width"] / ppu_tail
    tail_h = meta["sprites"]["tail"]["height"] / ppu_tail
    tail_root_x, tail_root_z = -0.52, torso_z0 + 0.30

    # 3. Create Armature (`ARM_Puppet`) with canonical align_roll((0,1,0))
    arm_data = bpy.data.armatures.new("ARM_PuppetData")
    rig = bpy.data.objects.new("ARM_Puppet", arm_data)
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

    b_hip = add_bone("Hip", (0.0, 0.0, torso_z0), (0.0, 0.0, torso_z0 + 0.65))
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

    # 4. Build All 7 Real-Art Torso Expression Meshes + Limbs (strict Y-depth sorted!)
    expr_names = (
        "torso_smile",
        "torso_halfblink",
        "torso_blink",
        "torso_talk_mid",
        "torso_talk",
        "torso_grin_ee",
        "torso_laugh",
    )
    expr_objs = {}
    for expr_name in expr_names:
        mat = make_sprite_material(f"Mat_{expr_name}", spr_file(expr_name))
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

    mat_tail = make_sprite_material("Mat_tail", spr_file("tail"))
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

    mat_motion = make_solid_opaque_mat("TailMotionInk", "#5E564E")
    tip_x = tail_root_x - tail_len + 0.10
    tip_z = tail_root_z + 0.08
    motion_arcs = [
        create_motion_arc("TailMotion_1", (tip_x + 0.10, tip_z + 0.30), (tip_x - 0.12, tip_z + 0.16), (tip_x - 0.18, tip_z - 0.05), 0.022, 0.42, mat_motion, col_fx),
        create_motion_arc("TailMotion_2", (tip_x + 0.00, tip_z + 0.38), (tip_x - 0.24, tip_z + 0.20), (tip_x - 0.30, tip_z - 0.06), 0.018, 0.42, mat_motion, col_fx),
        create_motion_arc("TailMotion_3", (tip_x + 0.12, tip_z - 0.30), (tip_x - 0.08, tip_z - 0.24), (tip_x - 0.18, tip_z - 0.10), 0.018, 0.42, mat_motion, col_fx),
    ]
    for m_arc in motion_arcs:
        bind_single_bone(m_arc, rig, "Tail.3")

    mat_leg_far = make_sprite_material("Mat_leg_far", spr_file("leg_far"))
    leg_far_obj = create_subdivided_card("LegFar", leg_far_x0, leg_far_x1, leg_z0, leg_z1, 0.28, 10, 24, mat_leg_far, col_rig)
    bind_chain_weights(leg_far_obj, rig, ("LegFar.Thigh", "LegFar.Shin", "LegFar.Foot"), "z", leg_z1 - 0.06, floor_z, (0.46, 0.76))

    mat_leg_near = make_sprite_material("Mat_leg_near", spr_file("leg_near"))
    leg_near_obj = create_subdivided_card("LegNear", leg_near_x0, leg_near_x1, leg_z0, leg_z1, 0.12, 10, 24, mat_leg_near, col_rig)
    bind_chain_weights(leg_near_obj, rig, ("LegNear.Thigh", "LegNear.Shin", "LegNear.Foot"), "z", leg_z1 - 0.06, floor_z, (0.46, 0.76))

    mat_arm_far = make_sprite_material("Mat_arm_far", spr_file("arm_far"))
    arm_far_obj = create_subdivided_card(
        "ArmFar",
        sh_far_x - 0.12,
        sh_far_x - 0.12 + arm_len,
        sh_far_z - 0.50 * arm_h,
        sh_far_z + 0.50 * arm_h,
        0.20,
        40,
        10,
        mat_arm_far,
        col_rig,
    )
    bind_chain_weights(arm_far_obj, rig, ("ArmFar.Upper", "ArmFar.Fore", "ArmFar.Hand"), "x", sh_far_x, sh_far_x + arm_len - 0.12, (0.48, 0.78), blend_half=0.28)

    mat_arm_near = make_sprite_material("Mat_arm_near_open", spr_file("arm_near_open"))
    arm_near_obj = create_subdivided_card(
        "ArmNear",
        sh_near_x + 0.12 - arm_len,
        sh_near_x + 0.12,
        sh_near_z - 0.50 * arm_h,
        sh_near_z + 0.50 * arm_h,
        -0.10,
        40,
        10,
        mat_arm_near,
        col_rig,
        flip_u=True,
    )
    bind_chain_weights(arm_near_obj, rig, ("ArmNear.Upper", "ArmNear.Fore", "ArmNear.Hand"), "x", sh_near_x, sh_near_x - arm_len + 0.12, (0.48, 0.78), blend_half=0.28)

    shadow_z = floor_z + 0.055
    mat_shadow = make_soft_ellipse_material("GroundShadowMat", hex_to_linear("#3D241C"), alpha_peak=0.28, edge_start=0.12)
    shadow_obj = create_subdivided_card("GroundShadow", -0.84, 0.84, shadow_z - 0.14, shadow_z + 0.14, 0.60, 4, 4, mat_shadow, col_fx)
    for v in shadow_obj.data.vertices:
        v.co.z -= shadow_z
    shadow_obj.location = Vector((0.02, 0.60, shadow_z))

    # 5. Locked Static Broadcast Camera
    cam_data = bpy.data.cameras.new("CAM_MainData")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 11.40
    cam_obj = bpy.data.objects.new("CAM_Main", cam_data)
    col_cam.objects.link(cam_obj)
    cam_obj.location = Vector((0.05, -10.0, 3.92))
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    # 6. Choreography ("Hold + Snappy Action" @ 30fps — customize per shot beat sheet!)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"

    def k_loc_xz(bname: str, frame: int, world_dx: float = 0.0, world_dz: float = 0.0):
        # Vertical +Z bone with align_roll((0,1,0)) has local +X = world -X, local +Y = world +Z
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

        wave_arm_env = plateau_c2(0.85, 1.55, 4.15, 4.82, t)
        wave_fore_env = plateau_c2(0.91, 1.61, 4.21, 4.88, t)
        wave_hand_env = plateau_c2(0.96, 1.66, 4.26, 4.93, t)
        d_arm = (plateau_c2(0.85, 1.55, 4.15, 4.82, t + 0.02) - plateau_c2(0.85, 1.55, 4.15, 4.82, t - 0.02)) / 0.04
        d_arm_lag = (plateau_c2(0.91, 1.61, 4.21, 4.88, t + 0.02) - plateau_c2(0.91, 1.61, 4.21, 4.88, t - 0.02)) / 0.04
        d_arm_norm = max(-1.0, min(1.0, d_arm / 2.6))
        d_arm_lag_norm = max(-1.0, min(1.0, d_arm_lag / 2.6))
        arm_settle = (3.5 * math.exp(-9.0 * (t - 4.78)) * math.sin(18.0 * (t - 4.78))) if (4.78 <= t <= 5.25) else 0.0

        wave_osc_env = plateau_c2(1.45, 1.85, 3.85, 4.20, t)
        w_osc = 7.4
        tw_w = t - 1.55

        tail_wag_env = plateau_c2(3.15, 3.45, 4.15, 4.50, t)

        ant_env = plateau_c2(5.52, 5.92, 6.32, 6.66, t)
        ant_fore_env = plateau_c2(5.58, 5.98, 6.36, 6.70, t)

        jump_active = 6.45 <= t <= 7.66
        u_jump = clamp01((t - 6.45) / (7.66 - 6.45)) if jump_active else 0.0
        jump_hz = 0.85 * (math.sin(math.pi * u_jump) ** 0.72) if jump_active else 0.0
        jump_pose = plateau_c2(6.42, 6.70, 7.36, 7.68, t)
        jump_arm_env = plateau_c2(6.36, 6.72, 7.35, 7.95, t)
        d_jarm = (plateau_c2(6.36, 6.72, 7.35, 7.95, t + 0.02) - plateau_c2(6.36, 6.72, 7.35, 7.95, t - 0.02)) / 0.04
        d_jarm_norm = max(-1.0, min(1.0, d_jarm / 2.6))
        jump_stretch = (math.sin(math.pi * clamp01((t - 6.45) / 0.25)) ** 2 if 6.45 <= t <= 6.70 else 0.0) + (
            math.sin(math.pi * clamp01((t - 7.42) / 0.24)) ** 2 if 7.42 <= t <= 7.66 else 0.0
        )

        u_land = clamp01((t - 7.65) / 0.36) if (7.65 <= t <= 8.01) else 0.0
        land_sq = math.sin(math.pi * u_land) ** 1.4 if (7.65 <= t <= 8.01) else 0.0

        hip_z = -0.07 * ant_env + jump_hz - 0.095 * land_sq
        sz = (1.0 - 0.045 * ant_env) * (1.0 + 0.065 * jump_stretch) * (1.0 - 0.07 * land_sq)
        sx = 1.0 / sz

        counter_wave = -0.45 * wave_osc_env * math.sin(w_osc * tw_w)
        spine_deg = 1.2 * wave_arm_env + counter_wave + 2.0 * ant_env - 1.0 * jump_pose
        chest_deg = 0.8 * wave_arm_env + 0.8 * counter_wave + 1.6 * ant_env - 0.8 * jump_pose
        head_phrase = (
            -2.2 * plateau_c2(1.50, 1.85, 2.35, 2.55, t)
            + 1.5 * plateau_c2(2.45, 2.70, 3.15, 3.35, t)
            - 1.8 * plateau_c2(3.30, 3.55, 4.10, 4.40, t)
        )
        head_deg = head_phrase - 1.8 * ant_env + 2.0 * jump_pose
        ear_deg = 2.5 * jump_pose - 3.5 * land_sq

        an_u = -88.0 + arm_settle
        an_f = 4.0 + 0.5 * arm_settle
        an_h = 2.0

        an_u = mix(an_u, 24.0 + wave_osc_env * 3.2 * math.sin(w_osc * tw_w), wave_arm_env)
        an_f = mix(an_f, 28.0 + wave_osc_env * 19.0 * math.sin(w_osc * tw_w - 0.55), wave_fore_env) - 16.0 * d_arm_norm
        an_h = mix(an_h, wave_osc_env * 16.0 * math.sin(w_osc * tw_w - 1.35), wave_hand_env) - 14.0 * d_arm_lag_norm

        an_u = mix(an_u, -34.0, ant_env)
        an_f = mix(an_f, -48.0, ant_fore_env)
        an_h = mix(an_h, -8.0, ant_fore_env)

        an_u = mix(an_u, 34.0, jump_arm_env)
        an_f = mix(an_f, 4.0, jump_arm_env) - 12.0 * d_jarm_norm
        an_h = mix(an_h, 4.0, jump_arm_env) - 10.0 * d_jarm_norm

        af_u = 88.0 - 0.5 * arm_settle
        af_f = -4.0
        af_h = -2.0
        af_u = mix(af_u, 50.0, ant_env)
        af_f = mix(af_f, -16.0, ant_fore_env)
        af_u = mix(af_u, -34.0, jump_arm_env)
        af_f = mix(af_f, -4.0, jump_arm_env) + 12.0 * d_jarm_norm
        af_h = mix(af_h, -4.0, jump_arm_env) + 10.0 * d_jarm_norm

        ln_t = mix(0.0, 30.0, jump_pose)
        lf_t = mix(0.0, -30.0, jump_pose)

        wag_val = tail_wag_env * math.sin(18.0 * (t - 3.15))
        t1_deg = -2.0 + 9.0 * wag_val + 8.0 * jump_pose
        t2_deg = -2.0 + 13.0 * tail_wag_env * math.sin(18.0 * (t - 3.15) - 0.6) + 6.0 * jump_pose
        t3_deg = 0.0 + 17.0 * tail_wag_env * math.sin(18.0 * (t - 3.15) - 1.2) + 4.0 * jump_pose

        k_loc_xz("Hip", f, world_dx=0.0, world_dz=hip_z)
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
        k_rot("LegNear.Shin", f, 0.0)
        k_rot("LegNear.Foot", f, 0.0)
        k_rot("LegFar.Thigh", f, lf_t)
        k_rot("LegFar.Shin", f, 0.0)
        k_rot("LegFar.Foot", f, 0.0)

        k_rot("Tail.1", f, t1_deg)
        k_rot("Tail.2", f, t2_deg)
        k_rot("Tail.3", f, t3_deg)

        sh_scale = 1.0 / (1.0 + 0.55 * max(0.0, jump_hz))
        shadow_obj.scale = Vector((sh_scale * sx, 1.0, max(0.45, sh_scale)))
        shadow_obj.keyframe_insert("scale", frame=f)

    bpy.ops.object.mode_set(mode="OBJECT")

    # 7. Synced 7-Sprite Expression Schedule (customize per dialogue/emotion timestamps!)
    schedule = [
        (1, "torso_smile"),
        (12, "torso_halfblink"),
        (14, "torso_blink"),
        (17, "torso_halfblink"),
        (19, "torso_smile"),
        (48, "torso_talk_mid"),
        (50, "torso_talk"),
        (72, "torso_talk_mid"),
        (75, "torso_grin_ee"),
        (98, "torso_talk_mid"),
        (101, "torso_talk"),
        (125, "torso_talk_mid"),
        (128, "torso_smile"),
        (148, "torso_halfblink"),
        (150, "torso_blink"),
        (153, "torso_halfblink"),
        (155, "torso_smile"),
        (195, "torso_talk_mid"),
        (197, "torso_laugh"),
        (226, "torso_talk_mid"),
        (229, "torso_smile"),
        (262, "torso_halfblink"),
        (264, "torso_blink"),
        (267, "torso_halfblink"),
        (269, "torso_smile"),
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


def render_qa_frames(scene, out_dir: Path):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"
    qa_frames = [36, 48, 66, 80, 115, 184, 198, 212]
    for f in qa_frames:
        scene.frame_set(f)
        out_path = out_dir / f"qa_f{f:03d}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        print(f"[shot] Rendered QA frame {out_path}")


def render_final_mp4(scene, out_dir: Path, mp4_name: str):
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    mp4_path = out_dir / mp4_name
    scene.render.filepath = str(mp4_path)
    bpy.ops.render.render(animation=True)
    print(f"[shot] Rendered final MP4: {mp4_path}")


def main():
    args = parse_args()
    sprites_dir = args.sprites.resolve()
    bg_path = args.bg.resolve()
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    scene = build_scene(sprites_dir, bg_path)
    blend_path = args.blend.resolve() if args.blend else (out_dir / f"{Path(args.mp4_name).stem}.blend")
    blend_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    print(f"[shot] Saved {blend_path}")

    if args.qa_only:
        render_qa_frames(scene, out_dir)
    else:
        render_final_mp4(scene, out_dir, args.mp4_name)


if __name__ == "__main__":
    main()
