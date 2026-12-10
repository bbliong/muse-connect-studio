"""
2D Vector Puppet Geometry & Material Helpers for Bluey POC v3 (Blender 5.3.1).
Zero raster scaling distortion: pure vector polygons, constant-width ink
ribbons, convex Sutherland-Hodgman patch clipping, open-shoulder sleeves,
and swappable hand shapes (idle / open / fist).
"""

import math
import bmesh
import bpy
from mathutils import Vector


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(hex_str: str, alpha: float = 1.0):
    h = hex_str.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


def make_opaque_flat_mat(name: str, hex_str: str):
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


def quad_bezier(p0, p1, p2, n: int = 16):
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1.0 - t
        x = mt * mt * p0[0] + 2.0 * mt * t * p1[0] + t * t * p2[0]
        z = mt * mt * p0[1] + 2.0 * mt * t * p1[1] + t * t * p2[1]
        pts.append((x, z))
    return pts


def cubic_bezier(p0, p1, p2, p3, n: int = 20):
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1.0 - t
        x = (
            mt**3 * p0[0]
            + 3.0 * mt**2 * t * p1[0]
            + 3.0 * mt * t**2 * p2[0]
            + t**3 * p3[0]
        )
        z = (
            mt**3 * p0[1]
            + 3.0 * mt**2 * t * p1[1]
            + 3.0 * mt * t**2 * p2[1]
            + t**3 * p3[1]
        )
        pts.append((x, z))
    return pts


def ellipse_pts(cx: float, cz: float, rx: float, rz: float, n: int = 48, rot_deg: float = 0.0):
    rad = math.radians(rot_deg)
    ca, sa = math.cos(rad), math.sin(rad)
    pts = []
    for i in range(n):
        ang = (i / n) * 2.0 * math.pi
        lx = rx * math.cos(ang)
        lz = rz * math.sin(ang)
        pts.append((cx + lx * ca - lz * sa, cz + lx * sa + lz * ca))
    return pts


def arc_pts(cx: float, cz: float, rx: float, rz: float, deg0: float, deg1: float, n: int = 16):
    pts = []
    for i in range(n + 1):
        ang = math.radians(deg0 + (deg1 - deg0) * (i / n))
        pts.append((cx + rx * math.cos(ang), cz + rz * math.sin(ang)))
    return pts


def torso_pill_pts(x0: float, x1: float, z0: float, z1: float, r_bot: float = 0.36, r_top: float = 0.28):
    """CCW rounded Bluey pill with subtle organic taper (slightly slimmer brow, full belly)."""
    pts = []
    # Bottom-left corner (180 -> 270)
    pts.extend(arc_pts(x0 + r_bot, z0 + r_bot, r_bot, r_bot * 0.85, 180.0, 270.0, 12))
    # Bottom-right corner (270 -> 360)
    pts.extend(arc_pts(x1 - r_bot, z0 + r_bot, r_bot, r_bot * 0.85, 270.0, 360.0, 12))
    # Right side gently tapering slightly inward near top brow
    for i in range(1, 16):
        t = i / 16
        z = (z0 + r_bot) + t * ((z1 - r_top) - (z0 + r_bot))
        bulge = 0.03 * math.sin(t * math.pi) - 0.06 * (t**1.6)
        pts.append((x1 + bulge, z))
    # Top-right corner (0 -> 90)
    pts.extend(arc_pts(x1 - 0.06 - r_top, z1 - r_top, r_top, r_top * 0.85, 0.0, 90.0, 12))
    # Top-left corner (90 -> 180)
    pts.extend(arc_pts(x0 + 0.02 + r_top, z1 - r_top, r_top, r_top * 0.85, 90.0, 180.0, 12))
    # Left side downward
    for i in range(1, 16):
        t = i / 16
        z = (z1 - r_top) - t * ((z1 - r_top) - (z0 + r_bot))
        bulge = -0.025 * math.sin((1.0 - t) * math.pi) + 0.02 * ((1.0 - t) ** 1.5)
        pts.append((x0 + bulge, z))
    return dedup_pts(pts)


def dedup_pts(pts, eps: float = 1e-4):
    out = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > eps:
            out.append(p)
    if len(out) > 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= eps:
        out.pop()
    return out


def chaikin_smooth(pts, closed: bool = False, passes: int = 2, pin_ends: bool = True):
    cur = list(pts)
    for _ in range(passes):
        if len(cur) < 3:
            break
        nxt = []
        if closed:
            n = len(cur)
            for i in range(n):
                p0, p1 = cur[i], cur[(i + 1) % n]
                nxt.append((0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]))
                nxt.append((0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]))
        else:
            if pin_ends:
                nxt.append(cur[0])
            for i in range(len(cur) - 1):
                p0, p1 = cur[i], cur[i + 1]
                if not (pin_ends and i == 0):
                    nxt.append((0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]))
                if not (pin_ends and i == len(cur) - 2):
                    nxt.append((0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]))
            if pin_ends:
                nxt.append(cur[-1])
        cur = nxt
    return dedup_pts(cur)


def ensure_ccw(pts):
    area2 = 0.0
    n = len(pts)
    for i in range(n):
        x0, z0 = pts[i]
        x1, z1 = pts[(i + 1) % n]
        area2 += x0 * z1 - x1 * z0
    return pts if area2 >= 0.0 else list(reversed(pts))


def sutherland_hodgman_clip(subject_pts, clip_ccw_pts):
    """Clip arbitrary polygon against CCW convex boundary polygon."""
    output = list(subject_pts)
    n_clip = len(clip_ccw_pts)
    for i in range(n_clip):
        if not output:
            break
        a = clip_ccw_pts[i]
        b = clip_ccw_pts[(i + 1) % n_clip]
        ex, ez = b[0] - a[0], b[1] - a[1]

        def inside(p):
            return ex * (p[1] - a[1]) - ez * (p[0] - a[0]) >= -1e-6

        def intersect(p1, p2):
            dx, dz = p2[0] - p1[0], p2[1] - p1[1]
            denom = ex * dz - ez * dx
            if abs(denom) < 1e-10:
                return p2
            t = (ex * (a[1] - p1[1]) - ez * (a[0] - p1[0])) / (-denom)
            # Standard line intersection (a + u*e = p1 + t*d)
            # Recompute cleanly:
            det = dx * (-ez) - dz * (-ex)
            if abs(det) < 1e-10:
                return p2
            rx, rz = a[0] - p1[0], a[1] - p1[1]
            t = (rx * (-ez) - rz * (-ex)) / det
            t = max(0.0, min(1.0, t))
            return (p1[0] + t * dx, p1[1] + t * dz)

        inp = output
        output = []
        s = inp[-1]
        for e in inp:
            if inside(e):
                if not inside(s):
                    output.append(intersect(s, e))
                output.append(e)
            elif inside(s):
                output.append(intersect(s, e))
            s = e
    return dedup_pts(output)


def make_filled_mesh(name: str, pts, y: float, mat, collection, subdiv_z: int = 0):
    """
    Create flat 2D filled polygon mesh at world Y=y.
    If subdiv_z > 0, slices the polygon horizontally across Z bands so armature
    spine/neck deformation bends smoothly with zero faceting!
    """
    pts = ensure_ccw(dedup_pts(pts))
    assert len(pts) >= 3, f"{name}: polygon too small ({len(pts)})"

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    verts = [bm.verts.new(Vector((x, 0.0, z))) for x, z in pts]
    face = bm.faces.new(verts)
    bmesh.ops.triangulate(bm, faces=[face])

    if subdiv_z > 0:
        zs = [p[1] for p in pts]
        z_min, z_max = min(zs), max(zs)
        if z_max - z_min > 1e-4:
            for k in range(1, subdiv_z):
                zk = z_min + (k / subdiv_z) * (z_max - z_min)
                bmesh.ops.bisect_plane(
                    bm,
                    geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
                    plane_co=Vector((0.0, 0.0, zk)),
                    plane_no=Vector((0.0, 0.0, 1.0)),
                )

    bm.to_mesh(mesh)
    bm.free()
    obj.location.y = y
    obj.data.materials.append(mat)
    return obj


def make_stroke_ribbon(
    name: str,
    pts,
    width: float,
    y: float,
    mat,
    collection,
    closed: bool = False,
    cap_start: bool = True,
    cap_end: bool = True,
):
    """Build a crisp constant-width 2D vector outline ribbon mesh."""
    pts = dedup_pts(pts)
    n = len(pts)
    assert n >= 2, f"{name}: stroke needs >=2 points"

    half = 0.5 * width
    normals = []
    for i in range(n):
        if closed:
            p_prev = pts[(i - 1) % n]
            p_next = pts[(i + 1) % n]
        else:
            p_prev = pts[max(0, i - 1)]
            p_next = pts[min(n - 1, i + 1)]
        tx = p_next[0] - p_prev[0]
        tz = p_next[1] - p_prev[1]
        tlen = math.hypot(tx, tz) or 1.0
        normals.append((-tz / tlen, tx / tlen))

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    bm = bmesh.new()

    left_v = []
    right_v = []
    for i, (px, pz) in enumerate(pts):
        nx, nz = normals[i]
        left_v.append(bm.verts.new(Vector((px + nx * half, 0.0, pz + nz * half))))
        right_v.append(bm.verts.new(Vector((px - nx * half, 0.0, pz - nz * half))))

    seg_count = n if closed else n - 1
    for i in range(seg_count):
        ni = (i + 1) % n
        bm.faces.new((right_v[i], right_v[ni], left_v[ni], left_v[i]))

    if not closed:
        if cap_start:
            cx, cz = pts[0]
            tx = pts[1][0] - pts[0][0]
            tz = pts[1][1] - pts[0][1]
            base_ang = math.atan2(-tz, -tx)
            fan = [bm.verts.new(Vector((cx, 0.0, cz)))]
            prev = left_v[0]
            for s in range(1, 6):
                a = math.atan2(normals[0][1], normals[0][0]) + s * (math.pi / 6.0)
                v = bm.verts.new(Vector((cx + half * math.cos(a), 0.0, cz + half * math.sin(a))))
                bm.faces.new((fan[0], prev, v))
                prev = v
            bm.faces.new((fan[0], prev, right_v[0]))
        if cap_end:
            cx, cz = pts[-1]
            fan_c = bm.verts.new(Vector((cx, 0.0, cz)))
            prev = right_v[-1]
            a0 = math.atan2(-normals[-1][1], -normals[-1][0])
            for s in range(1, 6):
                a = a0 + s * (math.pi / 6.0)
                v = bm.verts.new(Vector((cx + half * math.cos(a), 0.0, cz + half * math.sin(a))))
                bm.faces.new((fan_c, prev, v))
                prev = v
            bm.faces.new((fan_c, prev, left_v[-1]))

    bm.to_mesh(mesh)
    bm.free()
    obj.location.y = y
    obj.data.materials.append(mat)
    return obj


def make_open_sleeve_mesh(
    name: str,
    sh_x: float,
    sh_z: float,
    length: float,
    radius: float,
    cuff_frac: float,
    y: float,
    mat_fur,
    mat_cuff,
    mat_ink,
    collection,
    direction: int = -1,
    ink_width: float = 0.032,
):
    """
    Create a subdivided 2D vector arm sleeve along +X (direction=+1) or -X (direction=-1).
    - NO closing outline cap at the shoulder end (t=0) so it blends invisibly into torso fur!
    - Slot 0: sky-blue fur (0..cuff_frac)
    - Slot 1: pale wrist cuff (cuff_frac..1.0)
    - Returns (sleeve_obj, top_ink_obj, bot_ink_obj) so ink sits cleanly on top of fill.
    """
    n_seg = 32
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    rows_top = []
    rows_mid = []
    rows_bot = []

    top_pts = []
    bot_pts = []
    for i in range(n_seg + 1):
        t = i / n_seg
        x = sh_x + direction * (t * length)
        # Slight slim organic taper from shoulder to wrist
        r = radius * (1.0 - 0.14 * t)
        vt = bm.verts.new(Vector((x, 0.0, sh_z + r)))
        vm = bm.verts.new(Vector((x, 0.0, sh_z)))
        vb = bm.verts.new(Vector((x, 0.0, sh_z - r)))
        rows_top.append(vt)
        rows_mid.append(vm)
        rows_bot.append(vb)
        if t >= 0.16:
            top_pts.append((x, sh_z + r))
            bot_pts.append((x, sh_z - r))

    for i in range(n_seg):
        t_mid = (i + 0.5) / n_seg
        mat_idx = 0 if t_mid < cuff_frac else 1
        f1 = bm.faces.new((rows_bot[i], rows_bot[i + 1], rows_mid[i + 1], rows_mid[i]))
        f2 = bm.faces.new((rows_mid[i], rows_mid[i + 1], rows_top[i + 1], rows_top[i]))
        f1.material_index = mat_idx
        f2.material_index = mat_idx

    bm.to_mesh(mesh)
    bm.free()
    obj.location.y = y
    obj.data.materials.append(mat_fur)
    obj.data.materials.append(mat_cuff)

    # Top and bottom open ink strokes (start past shoulder t>=0.06, end at wrist)
    top_ink = make_stroke_ribbon(
        f"{name}_InkTop", top_pts, ink_width, y - 0.004, mat_ink, collection, closed=False, cap_start=True, cap_end=True
    )
    bot_ink = make_stroke_ribbon(
        f"{name}_InkBot", bot_pts, ink_width, y - 0.004, mat_ink, collection, closed=False, cap_start=True, cap_end=True
    )
    return obj, top_ink, bot_ink


def build_hand_outline_pts(mode: str, wx: float, wz: float, r_wrist: float, direction: int = -1):
    """
    Generate crisp 2D vector hand silhouettes extending from wrist (wx, wz) along direction (-1 or +1).
    Top = thumb (+Z side); bottom = pinky (-Z side).
    Returns (outer_pts, crease_polylines).
    """
    d = float(direction)
    creases = []

    if mode == "idle":
        # Relaxed downward/outward paw with 3 soft rounded fingers + cute side thumb (frame_0001)
        raw = [
            (wx, wz + r_wrist * 0.88),
            (wx + d * 0.06, wz + r_wrist * 1.15),
            (wx + d * 0.15, wz + r_wrist * 1.48),
            (wx + d * 0.21, wz + r_wrist * 1.25),
            (wx + d * 0.16, wz + r_wrist * 0.72),
            (wx + d * 0.30, wz + r_wrist * 0.62),
            (wx + d * 0.36, wz + r_wrist * 0.34),
            (wx + d * 0.22, wz + r_wrist * 0.18),
            (wx + d * 0.37, wz + r_wrist * 0.02),
            (wx + d * 0.36, wz - r_wrist * 0.32),
            (wx + d * 0.20, wz - r_wrist * 0.38),
            (wx + d * 0.29, wz - r_wrist * 0.62),
            (wx + d * 0.23, wz - r_wrist * 0.90),
            (wx + d * 0.08, wz - r_wrist * 0.94),
            (wx, wz - r_wrist * 0.88),
        ]
        creases.append([(wx + d * 0.13, wz + r_wrist * 0.22), (wx + d * 0.22, wz + r_wrist * 0.18)])
        creases.append([(wx + d * 0.12, wz - r_wrist * 0.34), (wx + d * 0.20, wz - r_wrist * 0.38)])
        return chaikin_smooth(raw, closed=False, passes=2, pin_ends=True), creases

    if mode == "open":
        # Joyful splayed 4-finger waving / star-jump paw (frame_0003 & frame_0008!)
        raw = [
            (wx, wz + r_wrist * 0.92),
            (wx + d * 0.06, wz + r_wrist * 1.65),
            (wx + d * 0.18, wz + r_wrist * 2.25),
            (wx + d * 0.29, wz + r_wrist * 2.02),
            (wx + d * 0.19, wz + r_wrist * 1.15),
            (wx + d * 0.42, wz + r_wrist * 1.48),
            (wx + d * 0.54, wz + r_wrist * 1.22),
            (wx + d * 0.46, wz + r_wrist * 0.86),
            (wx + d * 0.28, wz + r_wrist * 0.62),
            (wx + d * 0.52, wz + r_wrist * 0.60),
            (wx + d * 0.56, wz + r_wrist * 0.24),
            (wx + d * 0.30, wz + r_wrist * 0.12),
            (wx + d * 0.50, wz - r_wrist * 0.10),
            (wx + d * 0.45, wz - r_wrist * 0.50),
            (wx + d * 0.25, wz - r_wrist * 0.52),
            (wx + d * 0.36, wz - r_wrist * 0.84),
            (wx + d * 0.26, wz - r_wrist * 1.14),
            (wx + d * 0.09, wz - r_wrist * 1.02),
            (wx, wz - r_wrist * 0.90),
        ]
        creases.append([(wx + d * 0.16, wz + r_wrist * 0.34), (wx + d * 0.16, wz - r_wrist * 0.22)])
        return chaikin_smooth(raw, closed=False, passes=2, pin_ends=True), creases

    if mode == "fist":
        # Chunky rounded clenched paw for anticipation pose (frame_0007!)
        raw = [
            (wx, wz + r_wrist * 0.92),
            (wx + d * 0.10, wz + r_wrist * 1.22),
            (wx + d * 0.24, wz + r_wrist * 1.16),
            (wx + d * 0.32, wz + r_wrist * 0.65),
            (wx + d * 0.33, wz + r_wrist * 0.02),
            (wx + d * 0.29, wz - r_wrist * 0.68),
            (wx + d * 0.18, wz - r_wrist * 1.06),
            (wx + d * 0.05, wz - r_wrist * 0.96),
            (wx, wz - r_wrist * 0.90),
        ]
        creases.append(chaikin_smooth([(wx + d * 0.13, wz + r_wrist * 0.48), (wx + d * 0.20, wz + r_wrist * 0.12), (wx + d * 0.14, wz - r_wrist * 0.25)], False, 2, True))
        return chaikin_smooth(raw, closed=False, passes=2, pin_ends=True), creases

    raise ValueError(mode)
