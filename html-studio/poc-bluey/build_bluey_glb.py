import math
from pathlib import Path
import bpy
import bmesh
from mathutils import Matrix, Vector

POC_DIR = Path(__file__).resolve().parent
ASSETS_DIR = POC_DIR / "assets"
OUT_DIR = POC_DIR / "out_scene04"
OUT_GLB = ASSETS_DIR / "bluey_model.glb"
OUT_PREVIEW = OUT_DIR / "qa_blender_glb_preview.png"


def hex_to_linear(hex_str: str):
    h = hex_str.lstrip("#")
    vals = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals]
    return (lin[0], lin[1], lin[2], 1.0)


def make_flat_mat(name: str, hex_str: str):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = hex_to_linear(hex_str)
    emit.inputs["Strength"].default_value = 1.0
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def make_empty(name: str, loc=(0.0, 0.0, 0.0), parent=None, col=None):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.12
    obj.location = Vector(loc)
    if parent is not None:
        obj.parent = parent
    col.objects.link(obj)
    return obj


def make_mesh_obj(name: str, bm: bmesh.types.BMesh, mat, parent=None, col=None, subdiv: int = 2, loc=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    for poly in mesh.polygons:
        poly.use_smooth = True

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(loc)
    if mat is not None:
        obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    col.objects.link(obj)

    if subdiv > 0:
        mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
        mod.levels = subdiv
        mod.render_levels = subdiv
    return obj


def build_torso_head_bmesh() -> bmesh.types.BMesh:
    """Organic tapered rounded-pill body+head (height 1.66, bottom z=0, top z=1.66)."""
    bm = bmesh.new()
    rings = 14
    n_seg = 24
    h = 1.66
    ring_verts = []

    for r in range(rings + 1):
        v = r / rings  # 0 bottom .. 1 top
        z = v * h

        # End cap rounding curve at very bottom & top
        cap = 1.0
        if v < 0.11:
            u = v / 0.11
            cap = math.sqrt(max(0.04, 1.0 - (1.0 - u) ** 2)) * 0.92 + 0.08
        elif v > 0.90:
            u = (1.0 - v) / 0.10
            cap = math.sqrt(max(0.05, 1.0 - (1.0 - u) ** 2)) * 0.90 + 0.10

        # Gentle organic taper from full hips (0.52) to rounded head crown (0.46)
        taper_x = (0.52 - 0.055 * (v ** 1.15)) * cap
        taper_y = (0.43 - 0.040 * (v ** 1.15)) * cap

        verts_row = []
        for i in range(n_seg):
            ang = (i / n_seg) * 2.0 * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            # Soft superellipse (exponent 0.86) gives rounded square-pill shape like Bluey!
            sx = math.copysign(abs(ca) ** 0.86, ca)
            sy = math.copysign(abs(sa) ** 0.86, sa)
            verts_row.append(bm.verts.new((sx * taper_x, sy * taper_y, z)))
        ring_verts.append(verts_row)

    for r in range(rings):
        for i in range(n_seg):
            ni = (i + 1) % n_seg
            bm.faces.new((ring_verts[r][i], ring_verts[r][ni], ring_verts[r + 1][ni], ring_verts[r + 1][i]))

    # Smooth bottom & top caps
    bot_center = bm.verts.new((0.0, 0.0, 0.0))
    top_center = bm.verts.new((0.0, 0.0, h))
    for i in range(n_seg):
        ni = (i + 1) % n_seg
        bm.faces.new((bot_center, ring_verts[0][ni], ring_verts[0][i]))
        bm.faces.new((top_center, ring_verts[rings][i], ring_verts[rings][ni]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_pear_snout_bmesh() -> bmesh.types.BMesh:
    """Pear-shaped chubby-cheeked Bluey muzzle (narrow bridge top, plump wide cheeks bottom, forward -Y)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=2, use_grid_fill=True)

    for v in bm.verts:
        x, y, z = v.co.x, v.co.y, v.co.z  # cube in [-0.5, 0.5]^3
        nz = z + 0.5  # 0 bottom (chin), 1 top (nasal bridge)

        # Narrow bridge at top (total width ~0.24), plump chubby cheeks at lower third (total width ~0.56)
        cheek_bulge = math.exp(-((nz - 0.34) / 0.33) ** 2)
        width_profile = 0.25 + 0.31 * cheek_bulge - 0.05 * (nz ** 1.4)
        if nz < 0.2:
            width_profile *= 0.86 + 0.14 * (nz / 0.2)

        depth = 0.34 - 0.06 * (1.0 - nz) ** 2
        height = 0.33

        vx = x * width_profile
        # Back sits inside face at y = +0.06, front protrudes to -Y (~ -0.28 before subsurf)
        vy = (y - 0.5) * depth + 0.06
        if y < 0 and abs(x) < 0.32:
            vy -= 0.025 * cheek_bulge
        vz = z * height
        if nz > 0.72 and abs(x) < 0.26:
            vz += 0.030 * ((nz - 0.72) / 0.28)
        v.co = Vector((vx, vy, vz))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_nose_bmesh() -> bmesh.types.BMesh:
    """Wide rounded-triangle Bluey nose cushion."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=2, use_grid_fill=True)
    for v in bm.verts:
        x, y, z = v.co.x, v.co.y, v.co.z
        nz = z + 0.5
        # Wider across top nostrils, rounded taper toward bottom septum
        w = 0.105 + 0.045 * nz
        h = 0.075
        d = 0.075
        v.co = Vector((x * w * 2.0, y * d * 2.0, z * h * 2.0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_ear_bmesh(height=0.58, base_w=0.35, depth=0.22, inner=False) -> bmesh.types.BMesh:
    """Tall gently-curved pointed cartoon ear (outer navy or inner tan triangle)."""
    bm = bmesh.new()
    segs = 7
    rings = []
    for r in range(segs + 1):
        t = r / segs  # 0 base .. 1 tip
        z = t * height
        # Smooth pointed taper with slightly curved sides
        w = base_w * ((1.0 - t) ** 0.78) * (0.5 if not inner else 0.30)
        d = depth * ((1.0 - t) ** 0.80) * 0.5
        if t > 0.94:
            w = max(w, 0.020)
            d = max(d, 0.018)
        # Subtle outward curve
        x_bias = 0.02 * math.sin(t * math.pi)
        ring = []
        pts = [(-w + x_bias, -d), (w + x_bias, -d), (w + x_bias, d), (-w + x_bias, d)]
        for px, py in pts:
            ring.append(bm.verts.new((px, py, z)))
        rings.append(ring)

    for r in range(segs):
        for i in range(4):
            ni = (i + 1) % 4
            bm.faces.new((rings[r][i], rings[r][ni], rings[r + 1][ni], rings[r + 1][i]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_brow_bmesh() -> bmesh.types.BMesh:
    """Plump bean-shaped eyebrow."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
    for v in bm.verts:
        # Slight upward arch in center
        arch = 0.025 * (1.0 - min(1.0, v.co.x * v.co.x))
        v.co = Vector((v.co.x * 0.13, v.co.y * 0.055, v.co.z * 0.062 + arch))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_curved_eye_bmesh() -> bmesh.types.BMesh:
    """Subtly curved oval eye patch with clean 0..1 UVs (front faces -Y)."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    nx, nz = 10, 12
    grid = []
    ew, eh = 0.160, 0.215
    for iz in range(nz + 1):
        row = []
        vz = (iz / nz) * 2.0 - 1.0  # -1..1
        for ix in range(nx + 1):
            vx = (ix / nx) * 2.0 - 1.0
            # Map square grid cleanly onto unit disc (elliptical eye border)
            dx = vx * math.sqrt(max(0.0, 1.0 - 0.5 * vz * vz))
            dz = vz * math.sqrt(max(0.0, 1.0 - 0.5 * vx * vx))
            # Gentle convex curve around head (-Y forward)
            dy = -0.028 * (1.0 - min(1.0, dx * dx + dz * dz))
            v = bm.verts.new((dx * ew, dy, dz * eh))
            row.append((v, 0.5 + 0.5 * dx, 0.5 + 0.5 * dz))
        grid.append(row)

    for iz in range(nz):
        for ix in range(nx):
            a = grid[iz][ix]
            b = grid[iz][ix + 1]
            c = grid[iz + 1][ix + 1]
            d = grid[iz + 1][ix]
            # Face normal pointing -Y (front)
            f = bm.faces.new((a[0], b[0], c[0], d[0]))
            for loop, corner in zip(f.loops, (a, b, c, d)):
                loop[uv_layer].uv = (corner[1], corner[2])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_mouth_decal_bmesh() -> bmesh.types.BMesh:
    """Curved quad patch hugging the front-lower snout (-Y) with 0..1 UVs."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    nx, nz = 8, 6
    grid = []
    mw, mh = 0.145, 0.082
    for iz in range(nz + 1):
        row = []
        vz = iz / nz
        for ix in range(nx + 1):
            vx = ix / nx
            px = (vx - 0.5) * 2.0 * mw
            pz = (vz - 0.5) * 2.0 * mh
            # Wrap gently along curved muzzle
            py = +0.018 * (((vx - 0.5) * 2.0) ** 2)
            v = bm.verts.new((px, py, pz))
            row.append((v, vx, vz))
        grid.append(row)

    for iz in range(nz):
        for ix in range(nx):
            a = grid[iz][ix]
            b = grid[iz][ix + 1]
            c = grid[iz + 1][ix + 1]
            d = grid[iz + 1][ix]
            f = bm.faces.new((a[0], b[0], c[0], d[0]))
            for loop, corner in zip(f.loops, (a, b, c, d)):
                loop[uv_layer].uv = (corner[1], corner[2])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def add_capsule_part(bm: bmesh.types.BMesh, p0: Vector, p1: Vector, r0: float, r1: float, segs: int = 12):
    """Add a rounded capsule between p0 and p1 inside an existing bmesh."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-5:
        return
    z_dir = axis.normalized()
    ref = Vector((1, 0, 0)) if abs(z_dir.x) < 0.8 else Vector((0, 1, 0))
    x_dir = ref.cross(z_dir).normalized()
    y_dir = z_dir.cross(x_dir).normalized()

    rings_data = []
    steps = [
        (0.0, r0 * 0.65, -r0 * 0.72),
        (0.0, r0, 0.0),
        (0.5, 0.5 * (r0 + r1), 0.0),
        (1.0, r1, 0.0),
        (1.0, r1 * 0.65, r1 * 0.72),
    ]
    for t, rad, ext in steps:
        center = p0.lerp(p1, t) + z_dir * ext
        row = []
        for i in range(segs):
            ang = (i / segs) * 2.0 * math.pi
            pt = center + (x_dir * math.cos(ang) + y_dir * math.sin(ang)) * rad
            row.append(bm.verts.new(pt))
        rings_data.append(row)

    for r in range(len(rings_data) - 1):
        for i in range(segs):
            ni = (i + 1) % segs
            bm.faces.new((rings_data[r][i], rings_data[r][ni], rings_data[r + 1][ni], rings_data[r + 1][i]))

    c0 = bm.verts.new(p0 - z_dir * r0)
    c1 = bm.verts.new(p1 + z_dir * r1)
    for i in range(segs):
        ni = (i + 1) % segs
        bm.faces.new((c0, rings_data[0][ni], rings_data[0][i]))
        bm.faces.new((c1, rings_data[-1][i], rings_data[-1][ni]))


def build_arm_upper_bmesh() -> bmesh.types.BMesh:
    bm = bmesh.new()
    add_capsule_part(bm, Vector((0, 0, 0)), Vector((0, 0, -0.26)), 0.088, 0.082)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_arm_fore_bmesh() -> bmesh.types.BMesh:
    bm = bmesh.new()
    add_capsule_part(bm, Vector((0, 0, 0)), Vector((0, 0, -0.20)), 0.082, 0.076)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_hand_paw_bmesh(side: int) -> bmesh.types.BMesh:
    """Cute cartoon Bluey paw: rounded palm + 3 little fingers + side thumb (facing forward -Y)."""
    bm = bmesh.new()
    # Palm
    add_capsule_part(bm, Vector((0, 0, 0.02)), Vector((0, 0, -0.07)), 0.076, 0.082)
    # 3 distinct rounded fingers radiating downward
    for fx, fz in ((-0.045, -0.145), (0.0, -0.160), (+0.045, -0.145)):
        add_capsule_part(bm, Vector((fx * 0.55, 0, -0.05)), Vector((fx, 0, fz)), 0.032, 0.027, 10)
    # Cute thumb forward (-Y) & slightly inward
    add_capsule_part(bm, Vector((0, -0.03, -0.03)), Vector((0, -0.095, -0.075)), 0.032, 0.025, 10)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_leg_thigh_bmesh() -> bmesh.types.BMesh:
    bm = bmesh.new()
    add_capsule_part(bm, Vector((0, 0, 0.02)), Vector((0, 0, -0.21)), 0.116, 0.108)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_leg_shin_bmesh() -> bmesh.types.BMesh:
    bm = bmesh.new()
    add_capsule_part(bm, Vector((0, 0, 0.01)), Vector((0, 0, -0.20)), 0.106, 0.100)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_foot_paw_bmesh() -> bmesh.types.BMesh:
    """Forward-pointing (-Y) white dog paw with 3 distinct rounded toes."""
    bm = bmesh.new()
    # Heel / midfoot bridge
    add_capsule_part(bm, Vector((0, 0.04, 0.01)), Vector((0, -0.10, -0.005)), 0.092, 0.096)
    # 3 distinct cute toes pointing forward (-Y)
    for tx, ty in ((-0.055, -0.19), (0.0, -0.215), (+0.055, -0.19)):
        add_capsule_part(bm, Vector((tx * 0.65, -0.06, -0.01)), Vector((tx, ty, -0.015)), 0.042, 0.034, 10)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_tail_base_bmesh() -> bmesh.types.BMesh:
    bm = bmesh.new()
    add_capsule_part(bm, Vector((0, 0, 0)), Vector((0, 0.22, 0.03)), 0.075, 0.095)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_tail_tip_bmesh() -> bmesh.types.BMesh:
    """3-tuft fluffy dark-navy tip matching Bluey's rounded tail."""
    bm = bmesh.new()
    # Main body of fluffy tip (+Y is back in Blender)
    add_capsule_part(bm, Vector((0, 0.0, 0.0)), Vector((0, 0.18, 0.04)), 0.105, 0.110)
    # Scalloped 3-lobe tail tips
    for tx, ty, tz in ((-0.045, 0.24, 0.01), (0.0, 0.27, 0.05), (+0.045, 0.24, 0.08)):
        add_capsule_part(bm, Vector((tx * 0.4, 0.14, tz * 0.5)), Vector((tx, ty, tz)), 0.058, 0.046, 10)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    col = scene.collection

    mat_blue = make_flat_mat("Mat_Blue", "#8AC4EF")
    mat_navy = make_flat_mat("Mat_Navy", "#353B5E")
    mat_tan = make_flat_mat("Mat_Tan", "#F4D371")
    mat_cream = make_flat_mat("Mat_Cream", "#F5E29A")
    mat_nose = make_flat_mat("Mat_Nose", "#252A44")
    mat_nose_hi = make_flat_mat("Mat_NoseShine", "#6D7496")
    mat_white = make_flat_mat("Mat_White", "#FFFFFF")
    mat_eye_tmp = make_flat_mat("Mat_EyeTmp", "#FFFFFF")
    mat_mouth_tmp = make_flat_mat("Mat_MouthTmp", "#4B252E")

    # Articulated Hierarchy (Blender +Z up, -Y forward -> glTF +Y up, +Z forward)
    root = make_empty("BlueyRoot", (0, 0, 0), None, col)
    hip = make_empty("HipPivot", (0, 0, 0.44), root, col)
    spine = make_empty("SpinePivot", (0, 0, 0.30), hip, col)
    head = make_empty("HeadPivot", (0, 0, 0.54), spine, col)

    # 1. Sculpted Organic Torso+Head (origin at spine - 0.30 so bottom sits at z=0.44)
    make_mesh_obj("TorsoHead", build_torso_head_bmesh(), mat_blue, spine, col, subdiv=2, loc=(0, 0, -0.30))

    # 2. Ears Group (seated cleanly into top head corners)
    ears = make_empty("EarsGroup", (0, 0.02, 0.67), head, col)
    for side, tag in ((-1, "L"), (+1, "R")):
        ear = make_mesh_obj(
            f"Ear_{tag}",
            build_ear_bmesh(0.60, 0.37, 0.22, inner=False),
            mat_navy,
            ears,
            col,
            subdiv=2,
            loc=(side * 0.255, 0.0, 0.0),
        )
        ear.rotation_euler = (0.0, side * math.radians(4.5), 0.0)
        make_mesh_obj(
            f"EarInner_{tag}",
            build_ear_bmesh(0.38, 0.25, 0.14, inner=True),
            mat_tan,
            ear,
            col,
            subdiv=2,
            loc=(0.0, -0.068, 0.05),
        )

    # 3. Bean Eyebrows
    for side, tag in ((-1, "L"), (+1, "R")):
        brow = make_mesh_obj(
            f"Brow_{tag}",
            build_brow_bmesh(),
            mat_cream,
            head,
            col,
            subdiv=1,
            loc=(side * 0.195, -0.375, 0.655),
        )
        brow.rotation_euler = (0.0, side * math.radians(-10.0), 0.0)

    # 4. Huge Close-Set Curved Eyes (-Y forward)
    for side, tag in ((-1, "L"), (+1, "R")):
        eye = make_mesh_obj(
            f"Eye_{tag}",
            build_curved_eye_bmesh(),
            mat_eye_tmp,
            head,
            col,
            subdiv=0,
            loc=(side * 0.175, -0.405, 0.415),
        )
        eye.rotation_euler = (0.0, 0.0, side * math.radians(-7.5))

    # 5. Pear-Shaped Chubby Snout + Nose + Mouth Decal
    snout_pivot = make_empty("SnoutPivot", (0, -0.375, 0.175), head, col)
    make_mesh_obj("Snout", build_pear_snout_bmesh(), mat_tan, snout_pivot, col, subdiv=2)
    nose = make_mesh_obj("Nose", build_nose_bmesh(), mat_nose, snout_pivot, col, subdiv=2, loc=(0, -0.245, 0.135))
    make_mesh_obj("NoseShine", build_nose_bmesh(), mat_nose_hi, nose, col, subdiv=1, loc=(-0.02, -0.052, 0.032)).scale = (0.28, 0.28, 0.22)
    make_mesh_obj("MouthDecal", build_mouth_decal_bmesh(), mat_mouth_tmp, snout_pivot, col, subdiv=0, loc=(0, -0.278, -0.042))

    # 6. Articulated Arms (Shoulder -> Upper -> Elbow -> Fore + 3-Fingered Paw)
    for side, tag in ((-1, "L"), (+1, "R")):
        sh = make_empty(f"Arm{tag}_Shoulder", (side * 0.47, -0.01, 0.26), spine, col)
        make_mesh_obj(f"Arm{tag}_Upper", build_arm_upper_bmesh(), mat_blue, sh, col, subdiv=1)
        el = make_empty(f"Arm{tag}_Elbow", (0, 0, -0.25), sh, col)
        make_mesh_obj(f"Arm{tag}_Fore", build_arm_fore_bmesh(), mat_blue, el, col, subdiv=1)
        make_mesh_obj(f"Arm{tag}_Paw", build_hand_paw_bmesh(side), mat_white, el, col, subdiv=1, loc=(0, 0, -0.22))

    # 7. Articulated Legs (Hip -> Thigh -> Knee -> Shin -> Ankle -> 3-Toed Foot)
    for side, tag in ((-1, "L"), (+1, "R")):
        l_hip = make_empty(f"Leg{tag}_Hip", (side * 0.22, -0.01, 0.02), hip, col)
        make_mesh_obj(f"Leg{tag}_Thigh", build_leg_thigh_bmesh(), mat_blue, l_hip, col, subdiv=1)
        l_knee = make_empty(f"Leg{tag}_Knee", (0, 0, -0.20), l_hip, col)
        make_mesh_obj(f"Leg{tag}_Shin", build_leg_shin_bmesh(), mat_white, l_knee, col, subdiv=1)
        l_ank = make_empty(f"Leg{tag}_Ankle", (0, 0, -0.20), l_knee, col)
        make_mesh_obj(f"Leg{tag}_Foot", build_foot_paw_bmesh(), mat_white, l_ank, col, subdiv=1, loc=(0, 0, -0.02))

    # 8. Articulated 3-Tuft Tail (+Y is back in Blender)
    t1 = make_empty("Tail1Pivot", (0, +0.36, -0.06), spine, col)
    make_mesh_obj("TailBase", build_tail_base_bmesh(), mat_blue, t1, col, subdiv=1)
    t2 = make_empty("Tail2Pivot", (0, +0.20, 0.02), t1, col)
    make_mesh_obj("TailTip", build_tail_tip_bmesh(), mat_navy, t2, col, subdiv=1)

    return scene, root


def render_preview(scene):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.world = bpy.data.worlds.new("PrevWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.94, 0.91, 0.85, 1.0)

    cam_data = bpy.data.cameras.new("PrevCamData")
    cam_data.lens = 55.0
    cam = bpy.data.objects.new("PrevCam", cam_data)
    scene.collection.objects.link(cam)
    # 3/4 full-body view looking at character center
    cam.location = Vector((-3.2, -7.8, 1.95))
    direction = Vector((0.0, 0.0, 1.32)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(OUT_PREVIEW)
    bpy.ops.render.render(write_still=True)
    print(f"[glb] Rendered Blender preview -> {OUT_PREVIEW}")


def main():
    scene, _ = build_scene()
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT_GLB),
        export_format="GLB",
        export_apply=True,
        export_yup=True,
    )
    print(f"[glb] Exported {OUT_GLB} ({OUT_GLB.stat().st_size} bytes)")
    render_preview(scene)


if __name__ == "__main__":
    main()
