"""
Muse + AGY + Blender Proof of Concept:
Rigged 2D stylized arm with smooth elbow weight painting, keyframe animation,
.blend scene save, preview PNG, and MP4 H.264 video render.
"""

import math
from pathlib import Path
import bmesh
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "out"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_flat_material(name: str, rgba: tuple[float, float, float, float], roughness: float = 0.75):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = roughness
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.15
    return mat


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def build_arm_mesh():
    mesh = bpy.data.meshes.new("CharacterArmMesh")
    obj = bpy.data.objects.new("CharacterArm", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    rings = 36
    seg = 20
    z_start = 0.20
    z_end = 2.38

    ring_verts = []
    for i in range(rings + 1):
        t = i / rings
        z = z_start + t * (z_end - z_start)

        # Profile width along arm: shoulder -> elbow -> forearm -> wrist -> rounded hand
        if z < 1.10:
            # Upper arm sleeve
            u = (z - z_start) / (1.10 - z_start)
            rx = 0.21 - 0.04 * u
        elif z < 1.98:
            # Forearm tapering to wrist
            u = (z - 1.10) / (1.98 - 1.10)
            rx = 0.17 - 0.055 * u
        else:
            # Rounded hand paddle
            u = (z - 1.98) / (z_end - 1.98)
            rx = 0.115 + 0.08 * math.sin(u * math.pi) ** 0.7

        # Round tips cleanly at shoulder & fingertips
        if i == 0:
            rx *= 0.45
        elif i == rings:
            rx *= 0.35

        ry = 0.055  # flat 2D card depth
        verts = []
        for j in range(seg):
            ang = (j / seg) * 2.0 * math.pi
            v = bm.verts.new(Vector((rx * math.cos(ang), ry * math.sin(ang), z)))
            verts.append(v)
        ring_verts.append(verts)

    for i in range(rings):
        r0 = ring_verts[i]
        r1 = ring_verts[i + 1]
        for j in range(seg):
            jn = (j + 1) % seg
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))

    # Cap shoulder & fingertip ends
    bm.faces.new(list(reversed(ring_verts[0])))
    bm.faces.new(ring_verts[-1])

    bm.to_mesh(mesh)
    bm.free()

    # Materials: Amber sleeve (slot 0) + Warm skin (slot 1)
    mat_sleeve = make_flat_material("SleeveAmber", (0.85, 0.42, 0.04, 1.0))
    mat_skin = make_flat_material("SkinWarm", (0.94, 0.72, 0.56, 1.0))
    obj.data.materials.append(mat_sleeve)
    obj.data.materials.append(mat_skin)

    # Assign sleeve material below cuff (z <= 1.08), skin above
    for poly in obj.data.polygons:
        poly.material_index = 0 if poly.center.z <= 1.08 else 1
        poly.use_smooth = True

    # Distance-graded vertex groups for smooth elbow & wrist bending
    vg_upper = obj.vertex_groups.new(name="UpperArm")
    vg_forearm = obj.vertex_groups.new(name="Forearm")
    vg_hand = obj.vertex_groups.new(name="Hand")

    for v in obj.data.vertices:
        z = v.co.z
        # Elbow blend zone: 0.90 .. 1.30 (centered at 1.10)
        w_elbow = smoothstep(0.90, 1.30, z)
        # Wrist blend zone: 1.90 .. 2.06 (centered at 1.98)
        w_wrist = smoothstep(1.90, 2.06, z)

        w_upper = max(0.0, 1.0 - w_elbow)
        w_hand = w_wrist
        w_forearm = max(0.0, w_elbow - w_hand)

        if w_upper > 0.001:
            vg_upper.add([v.index], w_upper, "REPLACE")
        if w_forearm > 0.001:
            vg_forearm.add([v.index], w_forearm, "REPLACE")
        if w_hand > 0.001:
            vg_hand.add([v.index], w_hand, "REPLACE")

    return obj


def build_rig_and_animate(arm_obj):
    arm_data = bpy.data.armatures.new("ArmRigData")
    rig = bpy.data.objects.new("ArmRig", arm_data)
    bpy.context.collection.objects.link(rig)

    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    b_upper = arm_data.edit_bones.new("UpperArm")
    b_upper.head = Vector((0.0, 0.0, 0.20))
    b_upper.tail = Vector((0.0, 0.0, 1.10))

    b_forearm = arm_data.edit_bones.new("Forearm")
    b_forearm.head = Vector((0.0, 0.0, 1.10))
    b_forearm.tail = Vector((0.0, 0.0, 1.98))
    b_forearm.parent = b_upper
    b_forearm.use_connect = True

    b_hand = arm_data.edit_bones.new("Hand")
    b_hand.head = Vector((0.0, 0.0, 1.98))
    b_hand.tail = Vector((0.0, 0.0, 2.38))
    b_hand.parent = b_forearm
    b_hand.use_connect = True

    bpy.ops.object.mode_set(mode="OBJECT")

    arm_obj.parent = rig
    mod = arm_obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_vertex_groups = True

    # Shoulder hub disk behind arm for clean visual anchor
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.25, depth=0.06, location=(0.0, 0.09, 0.20))
    hub = bpy.context.active_object
    hub.name = "ShoulderAnchor"
    hub.rotation_euler = (math.radians(90), 0.0, 0.0)
    hub.data.materials.append(make_flat_material("DarkSlate", (0.14, 0.13, 0.12, 1.0)))

    # Keyframe wave animation (frames 1..48 @ 24fps)
    # Note: In Blender EditBone along +Z with roll=0, local Y is length (twist) and local Z points along -Y (screen bend!).
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    p_upper = rig.pose.bones["UpperArm"]
    p_fore = rig.pose.bones["Forearm"]
    p_hand = rig.pose.bones["Hand"]

    for pb in (p_upper, p_fore, p_hand):
        pb.rotation_mode = "XYZ"

    # (frame, upper_z_deg, forearm_z_deg, hand_z_deg)
    keys = [
        (1, -16.0, 18.0, -8.0),
        (12, -8.0, 78.0, 16.0),
        (24, 6.0, 28.0, -14.0),
        (36, -6.0, 82.0, 18.0),
        (48, -16.0, 18.0, -8.0),
    ]
    for frame, u_deg, f_deg, h_deg in keys:
        p_upper.rotation_euler = (0.0, 0.0, math.radians(u_deg))
        p_fore.rotation_euler = (0.0, 0.0, math.radians(f_deg))
        p_hand.rotation_euler = (0.0, 0.0, math.radians(h_deg))
        p_upper.keyframe_insert(data_path="rotation_euler", frame=frame)
        p_fore.keyframe_insert(data_path="rotation_euler", frame=frame)
        p_hand.keyframe_insert(data_path="rotation_euler", frame=frame)

    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def setup_camera_and_lighting(scene: bpy.types.Scene) -> None:
    cam_data = bpy.data.cameras.new("OrthoFrontCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 3.1
    cam_obj = bpy.data.objects.new("OrthoFrontCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = Vector((-0.25, -5.5, 1.25))
    cam_obj.rotation_euler = (math.radians(90), 0.0, 0.0)
    scene.camera = cam_obj

    # Warm clean studio backdrop
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.94, 0.91, 0.86, 1.0)
        bg.inputs["Strength"].default_value = 0.85

    # Soft directional key light from front-top
    light_data = bpy.data.lights.new(name="StudioKeyLight", type="SUN")
    light_data.energy = 2.6
    light_data.angle = math.radians(25)
    light_obj = bpy.data.objects.new(name="StudioKeyLight", object_data=light_data)
    bpy.context.collection.objects.link(light_obj)
    light_obj.rotation_euler = (math.radians(55), math.radians(15), math.radians(20))

    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x = 720
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.fps = 24
    scene.frame_start = 1
    scene.frame_end = 48


def render_outputs(scene: bpy.types.Scene) -> None:
    blend_path = ROOT / "proof_arm_bend.blend"
    preview_path = OUT_DIR / "frame_preview.png"
    mp4_path = OUT_DIR / "proof_arm_bend.mp4"

    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    # Render frame 12 (elbow bent cleanly) as PNG preview
    scene.frame_set(12)
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"
    scene.render.filepath = str(preview_path)
    bpy.ops.render.render(write_still=True)

    # Render 48-frame animation directly to H.264 MP4
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "MEDIUM"
    scene.render.filepath = str(mp4_path)
    bpy.ops.render.render(animation=True)


def main() -> None:
    clear_scene()
    scene = bpy.context.scene
    arm = build_arm_mesh()
    build_rig_and_animate(arm)
    setup_camera_and_lighting(scene)
    render_outputs(scene)
    print("PROOF_RENDER_DONE")


if __name__ == "__main__":
    main()
