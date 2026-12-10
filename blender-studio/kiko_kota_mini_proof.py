"""
Kiko Nyasar di Kota Mini — Shot 1 & Shot 2 Proof-of-Concept (2D Flat Rigged)
Format: 16:9 (1280x720), 30fps, BLENDER_EEVEE, Standard view transform.
- Shot 1 (f1..90): MS Tracking — Red ball enters from left, Kiko chases, eye gaze leads head.
- Shot 2 (f91..240): WS Locked — Kiko 4f crouch anticipation + hard brake, ball stops at giant
  monster truck tire, 1-second (30f) held shock pose.
"""

import math
from pathlib import Path
import bmesh
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "out"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def build_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in list(bpy.data.meshes):
        bpy.data.meshes.remove(mesh)
    for arm in list(bpy.data.armatures):
        bpy.data.armatures.remove(arm)
    for mat in list(bpy.data.materials):
        bpy.data.materials.remove(mat)
    for cam in list(bpy.data.cameras):
        bpy.data.cameras.remove(cam)
    for light in list(bpy.data.lights):
        bpy.data.lights.remove(light)
    for col in list(bpy.data.collections):
        if col != bpy.context.scene.collection:
            bpy.data.collections.remove(col)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.fps = 30
    scene.frame_start = 1
    scene.frame_end = 240

    if not scene.world:
        scene.world = bpy.data.worlds.new("CartoonWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.72, 0.89, 0.99, 1.0)
        bg.inputs["Strength"].default_value = 1.0

    def get_col(name):
        col = bpy.data.collections.get(name)
        if not col:
            col = bpy.data.collections.new(name)
            scene.collection.children.link(col)
        return col

    col_bg = get_col("01_Background")
    col_set = get_col("02_CardboardCity")
    col_props = get_col("03_Props")
    col_kiko = get_col("04_KikoRig")
    col_cams = get_col("05_Cameras")

    def hex_to_linear(hex_str):
        h = hex_str.lstrip("#")
        r = int(h[0:2], 16) / 255.0
        g = int(h[2:4], 16) / 255.0
        b = int(h[4:6], 16) / 255.0

        def s2l(c):
            return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

        return (s2l(r), s2l(g), s2l(b), 1.0)

    mat_cache = {}

    def flat_mat(name, hex_color, alpha=1.0):
        key = (name, hex_color, alpha)
        if key in mat_cache:
            return mat_cache[key]
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = hex_to_linear(hex_color)
        em.inputs["Strength"].default_value = 1.0
        if alpha < 0.999:
            tr = nt.nodes.new("ShaderNodeBsdfTransparent")
            mix = nt.nodes.new("ShaderNodeMixShader")
            mix.inputs["Fac"].default_value = alpha
            nt.links.new(tr.outputs[0], mix.inputs[1])
            nt.links.new(em.outputs[0], mix.inputs[2])
            nt.links.new(mix.outputs[0], out.inputs[0])
            if hasattr(mat, "blend_method"):
                mat.blend_method = "BLEND"
        else:
            nt.links.new(em.outputs[0], out.inputs[0])
        mat_cache[key] = mat
        return mat

    # Palette (Keluarga Kiko / Bluey pastel storybook palette)
    M_OUTLINE = flat_mat("Outline", "#3B2820")
    M_KIKO_ORG = flat_mat("KikoOrange", "#F29B4B")
    M_KIKO_ORG_BACK = flat_mat("KikoOrangeBack", "#DE8438")
    M_KIKO_DARK = flat_mat("KikoBurntOrange", "#C9662C")
    M_KIKO_CREAM = flat_mat("KikoCream", "#FFF3D6")
    M_KIKO_CREAM_BACK = flat_mat("KikoCreamBack", "#EEDDBB")
    M_KIKO_EAR_IN = flat_mat("KikoEarInner", "#FAD5A5")
    M_KIKO_NOSE = flat_mat("KikoNose", "#4A2C22")
    M_KIKO_WHITE = flat_mat("EyeWhite", "#FFFFFF")
    M_KIKO_PUPIL = flat_mat("EyePupil", "#231915")
    M_KIKO_MOUTH = flat_mat("MouthInside", "#8C3333")
    M_KIKO_TONGUE = flat_mat("TonguePink", "#F28A8A")
    M_RED_BALL = flat_mat("BallRed", "#E83845")
    M_RED_BALL_HI = flat_mat("BallRedHi", "#FF858E")
    M_RED_BALL_STAR = flat_mat("BallStarCream", "#FFF4C2")
    M_WHITE = flat_mat("PureWhite", "#FFFDF8")
    M_ROAD_SHADOW = flat_mat("RoadShadow", "#8E6B47", alpha=0.50)

    def link_obj(obj, col):
        col.objects.link(obj)
        return obj

    def create_poly_card(name, pts_xz, y, mat, col, outline=0.0, outline_mat=M_OUTLINE):
        mesh = bpy.data.meshes.new(name + "_Mesh")
        obj = bpy.data.objects.new(name, mesh)
        bm = bmesh.new()
        verts = [bm.verts.new(Vector((x, 0.0, z))) for (x, z) in pts_xz]
        bm.faces.new(verts)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        obj.data.materials.append(mat)
        obj.location = Vector((0.0, y, 0.0))
        link_obj(obj, col)

        if outline > 0.0:
            cx = sum(p[0] for p in pts_xz) / len(pts_xz)
            cz = sum(p[1] for p in pts_xz) / len(pts_xz)
            out_pts = []
            n = len(pts_xz)
            for i in range(n):
                p_prev = Vector((pts_xz[(i - 1) % n][0], pts_xz[(i - 1) % n][1]))
                p_curr = Vector((pts_xz[i][0], pts_xz[i][1]))
                p_next = Vector((pts_xz[(i + 1) % n][0], pts_xz[(i + 1) % n][1]))
                e1 = p_curr - p_prev
                e2 = p_next - p_curr
                if e1.length > 1e-6:
                    e1.normalize()
                if e2.length > 1e-6:
                    e2.normalize()
                n1 = Vector((e1.y, -e1.x))
                n2 = Vector((e2.y, -e2.x))
                bis = n1 + n2
                if bis.length < 1e-5:
                    bis = p_curr - Vector((cx, cz))
                if bis.length > 1e-6:
                    bis.normalize()
                if bis.dot(p_curr - Vector((cx, cz))) < 0:
                    bis = -bis
                np = p_curr + bis * outline
                out_pts.append((np.x, np.y))
            omesh = bpy.data.meshes.new(name + "_OutlineMesh")
            oobj = bpy.data.objects.new(name + "_Outline", omesh)
            bm2 = bmesh.new()
            overts = [bm2.verts.new(Vector((x, 0.0, z))) for (x, z) in out_pts]
            bm2.faces.new(overts)
            bmesh.ops.recalc_face_normals(bm2, faces=bm2.faces)
            bm2.to_mesh(omesh)
            bm2.free()
            oobj.data.materials.append(outline_mat)
            oobj.parent = obj
            oobj.location = Vector((0.0, 0.008, 0.0))
            link_obj(oobj, col)
        return obj

    def rounded_rect_pts(cx, cz, w, h, r, seg=6):
        r = min(r, w * 0.49, h * 0.49)
        hw, hh = w * 0.5, h * 0.5
        corners = [
            (cx + hw - r, cz + hh - r, 0.0, math.pi * 0.5),
            (cx - hw + r, cz + hh - r, math.pi * 0.5, math.pi),
            (cx - hw + r, cz - hh + r, math.pi, math.pi * 1.5),
            (cx + hw - r, cz - hh + r, math.pi * 1.5, math.pi * 2.0),
        ]
        pts = []
        for (kx, kz, a0, a1) in corners:
            for i in range(seg + 1):
                a = a0 + (a1 - a0) * (i / seg)
                pts.append((kx + r * math.cos(a), kz + r * math.sin(a)))
        return pts

    def ellipse_pts(cx, cz, rx, rz, seg=28):
        return [
            (cx + rx * math.cos(2 * math.pi * i / seg), cz + rz * math.sin(2 * math.pi * i / seg))
            for i in range(seg)
        ]

    def star_pts(cx, cz, r_outer, r_inner, points=5):
        pts = []
        for i in range(points * 2):
            ang = math.pi * 0.5 + i * math.pi / points
            r = r_outer if i % 2 == 0 else r_inner
            pts.append((cx + r * math.cos(ang), cz + r * math.sin(ang)))
        return pts

    # 1. SKY & CLOUDS
    for idx, (z0, z1, hx) in enumerate([
        (-2.0, 1.8, "#E3F4FF"),
        (1.8, 3.4, "#CCE9FF"),
        (3.4, 5.2, "#B2DCFF"),
        (5.2, 10.5, "#94CCFA"),
    ]):
        create_poly_card(
            f"SkyBand_{idx}",
            [(-14, z0), (28, z0), (28, z1), (-14, z1)],
            8.0,
            flat_mat(f"Sky_{idx}", hx),
            col_bg,
        )

    def make_cloud(name, cx, cz, scale, y=7.2):
        m_cl = flat_mat("CloudWhite", "#FFFFFF")
        m_cl_sh = flat_mat("CloudShade", "#D9EEFF")
        root = bpy.data.objects.new(name, None)
        root.location = Vector((cx, y, cz))
        link_obj(root, col_bg)
        for i, (px, pz, rx, rz) in enumerate([
            (0.0, 0.0, 1.15, 0.34),
            (-0.52, 0.14, 0.52, 0.40),
            (0.05, 0.28, 0.62, 0.48),
            (0.60, 0.12, 0.48, 0.34),
        ]):
            c = create_poly_card(f"{name}_p{i}", ellipse_pts(px * scale, pz * scale, rx * scale, rz * scale, 20), 0.0, m_cl, col_bg)
            c.parent = root
        sh = create_poly_card(f"{name}_sh", rounded_rect_pts(0.0, -0.14 * scale, 2.05 * scale, 0.24 * scale, 0.12 * scale), -0.02, m_cl_sh, col_bg)
        sh.parent = root

    for idx, (cx, cz, sc) in enumerate([
        (-5.5, 4.0, 1.05), (-0.8, 4.6, 0.85), (4.2, 4.2, 1.15),
        (9.5, 4.8, 1.25), (15.2, 4.1, 0.95), (20.5, 4.6, 1.1),
    ]):
        make_cloud(f"Cloud_{idx}", cx, cz, sc)

    m_hill_far = flat_mat("HillFar", "#B7D99C")
    m_hill_mid = flat_mat("HillMid", "#A5CE82")
    for i, (hx, hz, rx, rz, m, y) in enumerate([
        (-4.0, 1.1, 6.5, 1.7, m_hill_far, 6.2),
        (5.5, 1.2, 7.2, 1.9, m_hill_far, 6.2),
        (15.5, 1.1, 7.5, 1.8, m_hill_far, 6.2),
        (0.5, 0.9, 5.8, 1.4, m_hill_mid, 5.6),
        (11.0, 0.95, 6.4, 1.5, m_hill_mid, 5.6),
    ]):
        create_poly_card(f"Hill_{i}", ellipse_pts(hx, hz, rx, rz, 28), y, m, col_bg)

    # 2. CARDBOARD MINI-CITY SET
    m_grass_hi = flat_mat("GrassBright", "#C7E07B")
    m_grass_lo = flat_mat("GrassMid", "#B5D266")
    m_road = flat_mat("CardboardRoad", "#D2A373")
    m_road_edge = flat_mat("CardboardRoadEdge", "#B5814E")
    m_road_line = flat_mat("RoadDash", "#FFF9EC")
    m_tape = flat_mat("MaskingTape", "#F2E4C4")
    m_road_tape = flat_mat("RoadTapeSubtle", "#E4CAA0")

    create_poly_card("GrassBackdrop", [(-14, -2.5), (28, -2.5), (28, 1.85), (-14, 1.85)], 4.8, m_grass_hi, col_set)
    create_poly_card("GrassMidStrip", [(-14, -2.5), (28, -2.5), (28, 0.95), (-14, 0.95)], 2.8, m_grass_lo, col_set)
    create_poly_card("CardboardRoadTopEdge", [(-14, 0.68), (28, 0.68), (28, 0.78), (-14, 0.78)], 1.92, m_road_edge, col_set)
    create_poly_card("CardboardRoadMain", [(-14, -0.45), (28, -0.45), (28, 0.70), (-14, 0.70)], 1.90, m_road, col_set, outline=0.025)
    create_poly_card("CardboardRoadCurb", [(-14, -0.60), (28, -0.60), (28, -0.43), (-14, -0.43)], 1.88, m_road_edge, col_set)

    for i in range(-10, 26, 2):
        create_poly_card(f"RoadDash_{i}", rounded_rect_pts(i + 0.4, 0.14, 0.95, 0.10, 0.04, 4), 1.82, m_road_line, col_set)
    for sx in [-4.5, 2.2, 8.8, 15.4]:
        create_poly_card(f"RoadSeamTape_{sx}", rounded_rect_pts(sx, 0.14, 0.18, 0.96, 0.02, 3), 1.86, m_road_tape, col_set, outline=0.010)

    m_cb1 = flat_mat("CardboardWarm", "#DFAF7E")
    m_cb2 = flat_mat("CardboardMid", "#CFA070")
    m_cb3 = flat_mat("CardboardLight", "#E8C39A")
    m_roof_red = flat_mat("RoofCoral", "#D96B52")
    m_roof_teal = flat_mat("RoofTeal", "#5BA8A0")
    m_roof_yel = flat_mat("RoofMustard", "#E5B44C")
    m_roof_cb = flat_mat("RoofCardboard", "#B67D4B")
    m_win_dark = flat_mat("WindowCutout", "#5A4436")
    m_win_glow = flat_mat("WindowWarm", "#FCE59B")

    def make_cardboard_house(name, x, w, h, roof_h, body_mat, roof_mat, y=3.5, win_cols=2, door=True):
        root = bpy.data.objects.new(name, None)
        root.location = Vector((x, y, 0.72))
        link_obj(root, col_set)
        body = create_poly_card(f"{name}_Body", rounded_rect_pts(0, h * 0.5, w, h, 0.05, 4), 0.0, body_mat, col_set, outline=0.035)
        body.parent = root
        flap = create_poly_card(f"{name}_Side", rounded_rect_pts(w * 0.5 + 0.12, h * 0.5, 0.26, h * 0.97, 0.03, 3), 0.02, m_roof_cb, col_set, outline=0.03)
        flap.parent = root
        roof = create_poly_card(f"{name}_Roof", [(-w * 0.58, h - 0.04), (w * 0.58, h - 0.04), (0.0, h + roof_h)], -0.04, roof_mat, col_set, outline=0.035)
        roof.parent = root
        tape = create_poly_card(f"{name}_Tape", rounded_rect_pts(-w * 0.32, h - 0.05, 0.34, 0.14, 0.02, 3), -0.07, m_tape, col_set, outline=0.015)
        tape.rotation_euler = (0.0, math.radians(22), 0.0)
        tape.parent = root
        win_w = min(0.38, w / (win_cols + 1.4))
        for wi in range(win_cols):
            wx = -w * 0.24 + (wi * w * 0.48) if win_cols > 1 else 0.0
            wz = h * 0.64
            wcard = create_poly_card(f"{name}_Win_{wi}", rounded_rect_pts(wx, wz, win_w, win_w * 1.05, 0.04, 4), -0.05, m_win_glow, col_set, outline=0.025)
            wcard.parent = root
            m1 = create_poly_card(f"{name}_Wm1_{wi}", rounded_rect_pts(wx, wz, win_w * 0.95, 0.04, 0.01, 2), -0.06, M_OUTLINE, col_set)
            m2 = create_poly_card(f"{name}_Wm2_{wi}", rounded_rect_pts(wx, wz, 0.04, win_w * 1.0, 0.01, 2), -0.06, M_OUTLINE, col_set)
            m1.parent = root
            m2.parent = root
        if door:
            dw = min(0.42, w * 0.28)
            dh = min(0.68, h * 0.40)
            dcard = create_poly_card(f"{name}_Door", rounded_rect_pts(0.0, dh * 0.5, dw, dh, 0.06, 4), -0.05, m_win_dark, col_set, outline=0.025)
            dcard.parent = root

    for i, sp in enumerate([
        (-5.2, 1.8, 1.9, 0.75, m_cb1, m_roof_red, 3.6, 2, True),
        (-2.6, 1.5, 2.4, 0.60, m_cb3, m_roof_teal, 3.8, 2, True),
        (-0.2, 1.9, 1.75, 0.80, m_cb2, m_roof_yel, 3.5, 2, True),
        (2.5, 1.6, 2.25, 0.65, m_cb1, m_roof_red, 3.7, 2, True),
        (5.1, 1.8, 1.85, 0.72, m_cb3, m_roof_cb, 3.5, 2, True),
        (7.6, 1.5, 2.30, 0.68, m_cb2, m_roof_teal, 3.8, 2, True),
        (10.2, 1.9, 1.70, 0.75, m_cb1, m_roof_yel, 3.9, 2, False),
        (13.8, 1.8, 2.20, 0.70, m_cb3, m_roof_red, 3.9, 2, False),
    ]):
        make_cardboard_house(f"CardboardHouse_{i}", *sp)

    m_bush = flat_mat("BushGreen", "#7AC267")
    m_bush_hi = flat_mat("BushHi", "#9AD87E")
    m_bush_out = flat_mat("BushOutline", "#3A5A32")
    m_flw_p = flat_mat("FlowerPink", "#F48BA9")
    m_flw_y = flat_mat("FlowerYellow", "#FCE074")

    def make_bush(name, x, z, scale=1.0, y=2.3, flowers=True):
        root = bpy.data.objects.new(name, None)
        root.location = Vector((x, y, z))
        link_obj(root, col_set)
        for i, (bx, bz, rx, rz) in enumerate([(-0.55, 0.12, 0.50, 0.42), (0.0, 0.28, 0.62, 0.52), (0.58, 0.10, 0.48, 0.40)]):
            b = create_poly_card(f"{name}_b{i}", ellipse_pts(bx * scale, bz * scale, rx * scale, rz * scale, 20), 0.0, m_bush, col_set, outline=0.032, outline_mat=m_bush_out)
            b.parent = root
        hi = create_poly_card(f"{name}_hi", ellipse_pts(-0.1 * scale, 0.40 * scale, 0.42 * scale, 0.24 * scale, 16), -0.02, m_bush_hi, col_set)
        hi.parent = root
        if flowers:
            for fi, (fx, fz, fm) in enumerate([(-0.35, 0.24, m_flw_p), (0.28, 0.34, m_flw_y), (0.50, 0.14, m_flw_p)]):
                fl = create_poly_card(f"{name}_fl{fi}", ellipse_pts(fx * scale, fz * scale, 0.08 * scale, 0.08 * scale, 10), -0.04, fm, col_set)
                fl.parent = root

    for i, (bx, bz, bs, by) in enumerate([
        (-3.8, 0.72, 0.85, 2.3), (1.1, 0.72, 0.90, 2.3), (6.3, 0.72, 0.82, 2.3),
        (9.0, 0.72, 1.05, 2.2), (12.6, 0.72, 1.25, 2.1),
    ]):
        make_bush(f"Bush_{i}", bx, bz, bs, by)

    for i, lx in enumerate([-1.3, 3.8, 8.2]):
        root = bpy.data.objects.new(f"MiniLamp_{i}", None)
        root.location = Vector((lx, 2.15, 0.72))
        link_obj(root, col_set)
        create_poly_card(f"MiniLamp_{i}_pole", rounded_rect_pts(0, 1.05, 0.10, 2.1, 0.03, 3), 0.0, m_roof_cb, col_set, outline=0.022).parent = root
        create_poly_card(f"MiniLamp_{i}_arm", rounded_rect_pts(0.22, 2.05, 0.50, 0.10, 0.03, 3), -0.01, m_roof_cb, col_set, outline=0.02).parent = root
        create_poly_card(f"MiniLamp_{i}_bulb", ellipse_pts(0.42, 1.92, 0.14, 0.14, 14), -0.02, m_win_glow, col_set, outline=0.02).parent = root

    # 3. GIANT TOY MONSTER TRUCK (Shot 2 hero obstacle)
    truck_root = bpy.data.objects.new("MonsterTruck", None)
    truck_root.location = Vector((11.8, 0.45, 0.0))
    link_obj(truck_root, col_props)

    m_tire = flat_mat("TireRubber", "#2E333C")
    m_tire_rim = flat_mat("TireRim", "#484F5C")
    m_hub = flat_mat("TruckHubYellow", "#F7C844")
    m_truck_blue = flat_mat("TruckBodyBlue", "#348FD4")
    m_truck_dark = flat_mat("TruckBodyDark", "#236CA8")
    m_truck_stripe = flat_mat("TruckStripeOrange", "#F79834")
    m_truck_win = flat_mat("TruckWindshield", "#CBEBFF")
    m_truck_chrome = flat_mat("TruckChrome", "#DCE4EC")
    m_spring = flat_mat("SpringRed", "#E04A3F")

    create_poly_card("TruckShadow", ellipse_pts(0.8, 0.05, 3.3, 0.24, 24), 1.32, M_ROAD_SHADOW, col_props).parent = truck_root

    def make_monster_tire(name, cx, cz, r, y_off):
        troot = bpy.data.objects.new(name, None)
        troot.location = Vector((cx, y_off, cz))
        troot.parent = truck_root
        link_obj(troot, col_props)
        lug_pts = []
        n_lugs = 16
        for i in range(n_lugs * 4):
            ang = (i / (n_lugs * 4)) * 2.0 * math.pi
            rad = r + (0.12 if (i % 4) in (1, 2) else -0.02)
            lug_pts.append((rad * math.cos(ang), rad * math.sin(ang)))
        create_poly_card(f"{name}_Rubber", lug_pts, 0.0, m_tire, col_props, outline=0.05).parent = troot
        create_poly_card(f"{name}_Rim", ellipse_pts(0, 0, r * 0.62, r * 0.62, 28), -0.03, m_tire_rim, col_props, outline=0.035).parent = troot
        create_poly_card(f"{name}_Hub", ellipse_pts(0, 0, r * 0.44, r * 0.44, 24), -0.06, m_hub, col_props, outline=0.035).parent = troot
        create_poly_card(f"{name}_Nut", ellipse_pts(0, 0, r * 0.14, r * 0.14, 14), -0.09, m_tire_rim, col_props, outline=0.02).parent = troot
        for b in range(5):
            ba = b * 2 * math.pi / 5
            create_poly_card(f"{name}_Bolt{b}", ellipse_pts(r * 0.28 * math.cos(ba), r * 0.28 * math.sin(ba), 0.055, 0.055, 10), -0.09, m_tire, col_props).parent = troot

    create_poly_card("TruckChassis", rounded_rect_pts(1.0, 1.55, 4.4, 0.42, 0.12, 4), 0.18, m_tire, col_props, outline=0.04).parent = truck_root
    for sx in [-0.65, 2.55]:
        for sy_idx in range(4):
            create_poly_card(f"Spring_{sx}_{sy_idx}", rounded_rect_pts(sx, 1.75 + sy_idx * 0.16, 0.34, 0.10, 0.04, 3), 0.14, m_spring, col_props, outline=0.022).parent = truck_root

    body_pts = [(-1.95, 2.10), (3.65, 2.10), (3.75, 2.85), (2.25, 2.95), (1.90, 3.85), (0.05, 3.85), (-0.45, 3.05), (-1.95, 2.95)]
    create_poly_card("TruckBody", body_pts, 0.10, m_truck_blue, col_props, outline=0.05).parent = truck_root
    create_poly_card("TruckLower", rounded_rect_pts(0.88, 2.28, 5.45, 0.30, 0.08, 4), 0.07, m_truck_dark, col_props).parent = truck_root
    stripe_pts = [(-1.75, 2.58), (0.15, 2.75), (-0.05, 2.58), (1.85, 2.74), (3.45, 2.52), (1.75, 2.46), (0.10, 2.42), (-1.75, 2.46)]
    create_poly_card("TruckStripe", stripe_pts, 0.05, m_truck_stripe, col_props, outline=0.025).parent = truck_root
    create_poly_card("TruckWindow", [(-0.22, 3.05), (1.68, 3.05), (1.48, 3.68), (0.12, 3.68)], 0.05, m_truck_win, col_props, outline=0.035).parent = truck_root
    create_poly_card("TruckBumper", rounded_rect_pts(-2.05, 2.32, 0.38, 0.42, 0.10, 4), 0.03, m_truck_chrome, col_props, outline=0.035).parent = truck_root
    create_poly_card("TruckHeadlight", rounded_rect_pts(-1.92, 2.72, 0.24, 0.28, 0.08, 4), 0.03, m_hub, col_props, outline=0.03).parent = truck_root
    make_monster_tire("Tire_Front", -0.65, 1.26, 1.28, -0.05)
    make_monster_tire("Tire_Rear", 2.55, 1.26, 1.28, -0.05)

    # 4. RED BALL (Playful red rubber toy ball with spinning star + upright specular gloss!)
    ball_root = bpy.data.objects.new("RedBall", None)
    ball_root.location = Vector((-2.6, -0.18, 0.34))
    link_obj(ball_root, col_props)

    ball_spin = bpy.data.objects.new("RedBall_Spin", None)
    ball_spin.parent = ball_root
    link_obj(ball_spin, col_props)

    ball_r = 0.28
    create_poly_card("RedBall_Body", ellipse_pts(0, 0, ball_r, ball_r, 28), 0.0, M_RED_BALL, col_props, outline=0.032).parent = ball_spin
    create_poly_card("RedBall_Star", star_pts(0, 0, 0.14, 0.065, 5), -0.02, M_RED_BALL_STAR, col_props).parent = ball_spin
    # Upright gloss highlight (does not spin with the star!)
    b_hi = create_poly_card("RedBall_Highlight", ellipse_pts(-0.10, 0.11, 0.072, 0.044, 14), -0.04, M_RED_BALL_HI, col_props)
    b_hi.rotation_euler = (0.0, math.radians(-28), 0.0)
    b_hi.parent = ball_root

    ball_shadow = create_poly_card("RedBall_Shadow", ellipse_pts(0, 0.05, 0.28, 0.075, 18), 1.70, M_ROAD_SHADOW, col_props)

    # 5. KIKO RIG (2D flat rigged orange cat)
    arm_data = bpy.data.armatures.new("KikoRigData")
    rig = bpy.data.objects.new("KikoRig", arm_data)
    link_obj(rig, col_kiko)

    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    def add_bone(name, head, tail, parent=None, connect=False):
        b = arm_data.edit_bones.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent:
            b.parent = parent
            b.use_connect = connect
        return b

    b_root = add_bone("Root", (0.0, 0.0, 0.0), (0.0, 0.0, 0.30))
    b_torso = add_bone("Torso", (0.0, 0.0, 0.40), (0.0, 0.0, 0.96), b_root)
    b_head = add_bone("Head", (0.0, 0.0, 0.96), (0.0, 0.0, 1.48), b_torso)
    add_bone("Ear_L", (-0.15, 0.0, 1.44), (-0.21, 0.0, 1.72), b_head)
    add_bone("Ear_R", (0.14, 0.0, 1.44), (0.20, 0.0, 1.72), b_head)
    add_bone("EyePupils", (0.14, 0.0, 1.24), (0.14, 0.0, 1.36), b_head)
    add_bone("Brows", (0.12, 0.0, 1.38), (0.12, 0.0, 1.48), b_head)

    b_arm_f_u = add_bone("Arm_F_Upper", (-0.08, 0.0, 0.86), (-0.08, 0.0, 0.62), b_torso)
    add_bone("Arm_F_Lower", (-0.08, 0.0, 0.62), (-0.08, 0.0, 0.38), b_arm_f_u, True)
    b_arm_b_u = add_bone("Arm_B_Upper", (0.16, 0.0, 0.86), (0.16, 0.0, 0.62), b_torso)
    add_bone("Arm_B_Lower", (0.16, 0.0, 0.62), (0.16, 0.0, 0.38), b_arm_b_u, True)

    b_leg_f_u = add_bone("Leg_F_Upper", (-0.10, 0.0, 0.44), (-0.10, 0.0, 0.22), b_torso)
    add_bone("Leg_F_Lower", (-0.10, 0.0, 0.22), (-0.10, 0.0, 0.02), b_leg_f_u, True)
    b_leg_b_u = add_bone("Leg_B_Upper", (0.12, 0.0, 0.44), (0.12, 0.0, 0.22), b_torso)
    add_bone("Leg_B_Lower", (0.12, 0.0, 0.22), (0.12, 0.0, 0.02), b_leg_b_u, True)

    b_tail_1 = add_bone("Tail_Base", (-0.24, 0.0, 0.50), (-0.50, 0.0, 0.58), b_torso)
    add_bone("Tail_Tip", (-0.50, 0.0, 0.58), (-0.76, 0.0, 0.72), b_tail_1, True)

    bpy.ops.object.mode_set(mode="OBJECT")

    def attach_to_bone(obj, bone_name):
        obj.parent = rig
        obj.parent_type = "BONE"
        obj.parent_bone = bone_name
        bone = rig.data.bones[bone_name]
        tail_mat = bone.matrix_local.copy()
        tail_mat.translation = bone.tail_local
        obj.matrix_parent_inverse = (rig.matrix_world @ tail_mat).inverted()

    def build_rigged_limb(name, x0, z_top, z_mid, z_bot, w_top, w_bot, y_pos, mat_main, mat_paw, bone_u, bone_l, outline=0.028):
        def smoothstep(e0, e1, v):
            t = max(0.0, min(1.0, (v - e0) / (e1 - e0)))
            return t * t * (3.0 - 2.0 * t)

        def make_strip(mname, width_pad, y_off, is_outline=False):
            mesh = bpy.data.meshes.new(mname + "_Mesh")
            obj = bpy.data.objects.new(mname, mesh)
            bm = bmesh.new()
            steps = 20
            left_v, right_v = [], []
            for i in range(steps + 1):
                t = i / steps
                z = z_top - t * (z_top - z_bot)
                w = (w_top * (1.0 - t) + w_bot * t) * 0.5 + width_pad
                if i == 0 or i == steps:
                    w *= 0.55
                elif i == 1 or i == steps - 1:
                    w *= 0.88
                left_v.append(bm.verts.new(Vector((x0 - w, y_off, z))))
                right_v.append(bm.verts.new(Vector((x0 + w, y_off, z))))
            for i in range(steps):
                bm.faces.new((left_v[i], right_v[i], right_v[i + 1], left_v[i + 1]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()

            if is_outline:
                obj.data.materials.append(M_OUTLINE)
            else:
                obj.data.materials.append(mat_main)
                obj.data.materials.append(mat_paw)
                paw_cut = z_bot + (z_top - z_bot) * 0.28
                for poly in obj.data.polygons:
                    poly.material_index = 1 if poly.center.z <= paw_cut else 0

            vg_u = obj.vertex_groups.new(name=bone_u)
            vg_l = obj.vertex_groups.new(name=bone_l)
            blend = 0.08
            for v in obj.data.vertices:
                wl = smoothstep(z_mid + blend, z_mid - blend, v.co.z)
                wu = 1.0 - wl
                if wu > 0.001:
                    vg_u.add([v.index], wu, "REPLACE")
                if wl > 0.001:
                    vg_l.add([v.index], wl, "REPLACE")
            obj.parent = rig
            mod = obj.modifiers.new("Armature", "ARMATURE")
            mod.object = rig
            link_obj(obj, col_kiko)

        make_strip(name, 0.0, y_pos, False)
        make_strip(name + "_Outline", outline, y_pos + 0.008, True)

    build_rigged_limb("Kiko_Arm_Front", -0.08, 0.90, 0.62, 0.36, 0.14, 0.13, -0.08, M_KIKO_ORG, M_KIKO_CREAM, "Arm_F_Upper", "Arm_F_Lower")
    build_rigged_limb("Kiko_Arm_Back", 0.16, 0.90, 0.62, 0.36, 0.14, 0.13, 0.08, M_KIKO_ORG_BACK, M_KIKO_CREAM_BACK, "Arm_B_Upper", "Arm_B_Lower")
    build_rigged_limb("Kiko_Leg_Front", -0.10, 0.46, 0.22, 0.02, 0.16, 0.16, -0.05, M_KIKO_ORG, M_KIKO_CREAM, "Leg_F_Upper", "Leg_F_Lower")
    build_rigged_limb("Kiko_Leg_Back", 0.12, 0.46, 0.22, 0.02, 0.16, 0.16, 0.07, M_KIKO_ORG_BACK, M_KIKO_CREAM_BACK, "Leg_B_Upper", "Leg_B_Lower")

    def build_rigged_tail():
        def make_t(mname, pad, y_off, is_outline=False):
            mesh = bpy.data.meshes.new(mname + "_Mesh")
            obj = bpy.data.objects.new(mname, mesh)
            bm = bmesh.new()
            steps = 16
            up_v, dn_v = [], []
            for i in range(steps + 1):
                t = i / steps
                x = -0.22 - t * 0.56
                z = 0.50 + t * 0.22 + 0.05 * math.sin(t * math.pi)
                r = (0.07 + 0.055 * math.sin(t * math.pi * 0.85)) + pad
                if i == steps:
                    r *= 0.45
                up_v.append(bm.verts.new(Vector((x, y_off, z + r))))
                dn_v.append(bm.verts.new(Vector((x, y_off, z - r))))
            for i in range(steps):
                bm.faces.new((dn_v[i], dn_v[i + 1], up_v[i + 1], up_v[i]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            if is_outline:
                obj.data.materials.append(M_OUTLINE)
            else:
                obj.data.materials.append(M_KIKO_ORG)
                obj.data.materials.append(M_KIKO_DARK)
                obj.data.materials.append(M_KIKO_CREAM)
                for poly in obj.data.polygons:
                    cx = poly.center.x
                    if cx < -0.64:
                        poly.material_index = 2
                    elif (-0.56 < cx < -0.49) or (-0.42 < cx < -0.35):
                        poly.material_index = 1
                    else:
                        poly.material_index = 0
            vg1 = obj.vertex_groups.new(name="Tail_Base")
            vg2 = obj.vertex_groups.new(name="Tail_Tip")
            for v in obj.data.vertices:
                t = max(0.0, min(1.0, (-0.36 - v.co.x) / 0.26))
                w2 = t * t * (3.0 - 2.0 * t)
                w1 = 1.0 - w2
                if w1 > 0.001:
                    vg1.add([v.index], w1, "REPLACE")
                if w2 > 0.001:
                    vg2.add([v.index], w2, "REPLACE")
            obj.parent = rig
            mod = obj.modifiers.new("Armature", "ARMATURE")
            mod.object = rig
            link_obj(obj, col_kiko)

        make_t("Kiko_Tail", 0.0, 0.05, False)
        make_t("Kiko_Tail_Outline", 0.028, 0.058, True)

    build_rigged_tail()

    attach_to_bone(create_poly_card("Kiko_Torso", rounded_rect_pts(0.0, 0.72, 0.56, 0.66, 0.16, 6), 0.0, M_KIKO_ORG, col_kiko, outline=0.03), "Torso")
    attach_to_bone(create_poly_card("Kiko_Belly", ellipse_pts(0.12, 0.66, 0.17, 0.24, 20), -0.015, M_KIKO_CREAM, col_kiko), "Torso")
    for si, sz in enumerate([0.82, 0.68, 0.54]):
        attach_to_bone(create_poly_card(f"Kiko_BackStripe_{si}", ellipse_pts(-0.21, sz, 0.075, 0.038, 12), -0.015, M_KIKO_DARK, col_kiko), "Torso")

    attach_to_bone(create_poly_card("Kiko_Head", rounded_rect_pts(0.02, 1.22, 0.56, 0.56, 0.15, 6), -0.02, M_KIKO_ORG, col_kiko, outline=0.03), "Head")
    attach_to_bone(create_poly_card("Kiko_MaskL", rounded_rect_pts(-0.11, 1.32, 0.24, 0.28, 0.07, 4), -0.03, M_KIKO_DARK, col_kiko), "Head")
    attach_to_bone(create_poly_card("Kiko_MaskR", rounded_rect_pts(0.18, 1.32, 0.18, 0.26, 0.06, 4), -0.03, M_KIKO_DARK, col_kiko), "Head")
    for ti, tx in enumerate([-0.01, 0.05]):
        attach_to_bone(create_poly_card(f"Kiko_HeadStripe_{ti}", rounded_rect_pts(tx, 1.44, 0.032, 0.10, 0.014, 3), -0.035, M_KIKO_DARK, col_kiko), "Head")

    attach_to_bone(create_poly_card("Kiko_EarL", [(-0.24, 1.44), (-0.06, 1.47), (-0.21, 1.74)], 0.01, M_KIKO_DARK, col_kiko, outline=0.03), "Ear_L")
    attach_to_bone(create_poly_card("Kiko_EarL_In", [(-0.20, 1.48), (-0.11, 1.49), (-0.19, 1.65)], 0.005, M_KIKO_EAR_IN, col_kiko), "Ear_L")
    attach_to_bone(create_poly_card("Kiko_EarR", [(0.05, 1.47), (0.24, 1.44), (0.21, 1.74)], -0.025, M_KIKO_DARK, col_kiko, outline=0.03), "Ear_R")
    attach_to_bone(create_poly_card("Kiko_EarR_In", [(0.10, 1.49), (0.19, 1.48), (0.19, 1.65)], -0.03, M_KIKO_EAR_IN, col_kiko), "Ear_R")

    attach_to_bone(create_poly_card("Kiko_Muzzle", rounded_rect_pts(0.24, 1.12, 0.28, 0.20, 0.08, 5), -0.045, M_KIKO_CREAM, col_kiko, outline=0.024), "Head")
    attach_to_bone(create_poly_card("Kiko_Nose", [(0.30, 1.19), (0.40, 1.19), (0.35, 1.13)], -0.065, M_KIKO_NOSE, col_kiko, outline=0.012), "Head")

    # Neatly tucked cat whiskers on cheeks/muzzle
    for wi, (wz, wang) in enumerate([(1.14, 5), (1.09, -6)]):
        w1 = create_poly_card(f"Kiko_WhiskerR_{wi}", rounded_rect_pts(0.36, wz, 0.13, 0.014, 0.005, 2), -0.06, M_OUTLINE, col_kiko)
        w1.rotation_euler = (0.0, math.radians(wang), 0.0)
        attach_to_bone(w1, "Head")
        w2 = create_poly_card(f"Kiko_WhiskerL_{wi}", rounded_rect_pts(-0.04, wz, 0.12, 0.014, 0.005, 2), -0.06, M_OUTLINE, col_kiko)
        w2.rotation_euler = (0.0, math.radians(-wang), 0.0)
        attach_to_bone(w2, "Head")

    attach_to_bone(create_poly_card("Kiko_EyeL", ellipse_pts(0.06, 1.27, 0.105, 0.13, 20), -0.045, M_KIKO_WHITE, col_kiko, outline=0.022), "Head")
    attach_to_bone(create_poly_card("Kiko_EyeR", ellipse_pts(0.23, 1.27, 0.095, 0.125, 20), -0.045, M_KIKO_WHITE, col_kiko, outline=0.022), "Head")

    for o in [
        create_poly_card("Kiko_PupilL", ellipse_pts(0.09, 1.27, 0.046, 0.068, 16), -0.055, M_KIKO_PUPIL, col_kiko),
        create_poly_card("Kiko_PupilR", ellipse_pts(0.25, 1.27, 0.044, 0.065, 16), -0.055, M_KIKO_PUPIL, col_kiko),
        create_poly_card("Kiko_GlintL", ellipse_pts(0.105, 1.295, 0.016, 0.016, 10), -0.06, M_KIKO_WHITE, col_kiko),
        create_poly_card("Kiko_GlintR", ellipse_pts(0.265, 1.295, 0.015, 0.015, 10), -0.06, M_KIKO_WHITE, col_kiko),
    ]:
        attach_to_bone(o, "EyePupils")

    attach_to_bone(create_poly_card("Kiko_BrowL", rounded_rect_pts(0.04, 1.43, 0.14, 0.065, 0.03, 4), -0.055, M_KIKO_CREAM, col_kiko, outline=0.016), "Brows")
    attach_to_bone(create_poly_card("Kiko_BrowR", rounded_rect_pts(0.22, 1.43, 0.13, 0.062, 0.03, 4), -0.055, M_KIKO_CREAM, col_kiko, outline=0.016), "Brows")

    mouth_happy = create_poly_card("Kiko_MouthHappy", ellipse_pts(0.24, 1.07, 0.075, 0.048, 16), -0.058, M_KIKO_MOUTH, col_kiko, outline=0.015)
    create_poly_card("Kiko_Tongue", ellipse_pts(0.25, 1.05, 0.042, 0.022, 12), -0.062, M_KIKO_TONGUE, col_kiko).parent = mouth_happy
    attach_to_bone(mouth_happy, "Head")

    mouth_shock = create_poly_card("Kiko_MouthShock", ellipse_pts(0.25, 1.06, 0.048, 0.062, 16), -0.058, M_KIKO_MOUTH, col_kiko, outline=0.016)
    attach_to_bone(mouth_shock, "Head")

    kiko_shadow = create_poly_card("Kiko_Shadow", ellipse_pts(0.0, 0.05, 0.38, 0.09, 20), 1.72, M_ROAD_SHADOW, col_kiko)

    # Braking dust puffs positioned cleanly BEHIND Kiko's heels (Y = +0.14)
    m_dust = flat_mat("DustPuff", "#F5ECDC", alpha=0.88)
    dust_root = bpy.data.objects.new("BrakeDust", None)
    dust_root.location = Vector((6.45, 0.14, 0.16))
    link_obj(dust_root, col_props)
    for di, (dx, dz, dr) in enumerate([(-0.32, 0.06, 0.13), (-0.06, 0.14, 0.17), (0.18, 0.05, 0.11), (-0.54, 0.02, 0.08)]):
        create_poly_card(f"Dust_{di}", ellipse_pts(dx, dz, dr, dr * 0.85, 16), 0.0, m_dust, col_props, outline=0.016).parent = dust_root

    speed_root = bpy.data.objects.new("SpeedLines", None)
    speed_root.location = Vector((0.0, -0.20, 0.34))
    link_obj(speed_root, col_props)
    for sli, (sx, sz, sl) in enumerate([(-0.55, 0.14, 0.42), (-0.70, 0.0, 0.55), (-0.52, -0.12, 0.36)]):
        create_poly_card(f"SpeedLine_{sli}", rounded_rect_pts(sx, sz, sl, 0.032, 0.015, 3), 0.0, M_WHITE, col_props).parent = speed_root

    # 6. CAMERAS
    cam1_data = bpy.data.cameras.new("Cam_Shot1_Track")
    cam1_data.type = "ORTHO"
    cam1_data.ortho_scale = 5.4
    cam1 = bpy.data.objects.new("Cam_Shot1_Track", cam1_data)
    cam1.location = Vector((-1.8, -12.0, 1.35))
    cam1.rotation_euler = (math.radians(90), 0.0, 0.0)
    link_obj(cam1, col_cams)

    cam2_data = bpy.data.cameras.new("Cam_Shot2_WS")
    cam2_data.type = "ORTHO"
    cam2_data.ortho_scale = 9.8
    cam2 = bpy.data.objects.new("Cam_Shot2_WS", cam2_data)
    cam2.location = Vector((9.25, -12.0, 2.15))
    cam2.rotation_euler = (math.radians(90), 0.0, 0.0)
    link_obj(cam2, col_cams)

    scene.camera = cam1

    # 7. ANIMATION BLOCKING (Shot 1 & Shot 2)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"

    signs = {}
    for pb in rig.pose.bones:
        z_w = rig.data.bones[pb.name].matrix_local.to_3x3() @ Vector((0, 0, 1))
        signs[pb.name] = 1.0 if z_w.y < 0 else -1.0

    def set_rot(pb_name, ccw_deg, frame):
        pb = rig.pose.bones[pb_name]
        pb.rotation_euler = (0.0, 0.0, math.radians(ccw_deg) * signs[pb_name])
        pb.keyframe_insert(data_path="rotation_euler", frame=frame)

    def set_loc(pb_name, dx_world, dz_world, frame):
        pb = rig.pose.bones[pb_name]
        inv = rig.data.bones[pb_name].matrix_local.to_3x3().inverted()
        pb.location = inv @ Vector((dx_world, 0.0, dz_world))
        pb.keyframe_insert(data_path="location", frame=frame)

    def set_scale(pb_name, sx, sz, frame):
        pb = rig.pose.bones[pb_name]
        pb.scale = (sx, sz, 1.0)
        pb.keyframe_insert(data_path="scale", frame=frame)

    def key_vis(obj, visible, frame):
        s = 1.0 if visible else 0.0001
        obj.scale = (s, s, s)
        obj.keyframe_insert(data_path="scale", frame=frame)

    # Shot 1 (f1..90): MS Tracking — wide energetic stride peaking cleanly at f45!
    for f in range(1, 91, 3):
        t = (f - 1) / 89.0
        bx = -2.4 + t * 7.2
        bounce = abs(math.sin(t * math.pi * 6.0)) * 0.22
        bz = 0.28 + bounce
        ball_root.location = Vector((bx, -0.18, bz))
        ball_root.keyframe_insert("location", frame=f)
        ball_spin.rotation_euler = (0.0, (bx / 0.28), 0.0)
        ball_spin.keyframe_insert("rotation_euler", frame=f)

        ball_shadow.location = Vector((bx, 1.70, 0.04))
        sh_sc = max(0.55, 1.0 - bounce * 1.4)
        ball_shadow.scale = (sh_sc, 1.0, sh_sc)
        ball_shadow.keyframe_insert("location", frame=f)
        ball_shadow.keyframe_insert("scale", frame=f)

        speed_root.location = Vector((bx - 0.15, -0.20, bz))
        speed_root.keyframe_insert("location", frame=f)
        key_vis(speed_root, True, f)

        kx = -4.05 + t * 7.15
        # Offset phase so frame 45 hits peak wide stride (sin(phase) ~ +1.0)!
        phase = t * math.pi * 9.0 + math.pi * 0.06
        bob = abs(math.sin(phase)) * 0.15
        set_loc("Root", kx, bob, f)
        kiko_shadow.location = Vector((kx, 1.72, 0.04))
        ksh = max(0.75, 1.0 - bob * 1.2)
        kiko_shadow.scale = (ksh, 1.0, ksh)
        kiko_shadow.keyframe_insert("location", frame=f)
        kiko_shadow.keyframe_insert("scale", frame=f)

        set_rot("Torso", -14.0 + math.sin(phase * 2) * 3.0, f)
        set_scale("Torso", 1.0, 1.0, f)
        set_rot("Head", 4.0 + math.sin(phase) * 2.5, f)
        set_loc("EyePupils", 0.045, -0.015, f)  # Lirikan ke bola mendahului kepala!
        set_loc("Brows", 0.01, 0.015, f)
        set_rot("Brows", -6.0, f)
        set_rot("Ear_L", 14.0 + math.sin(phase) * 6.0, f)
        set_rot("Ear_R", 11.0 + math.sin(phase) * 6.0, f)

        s = math.sin(phase)
        set_rot("Leg_F_Upper", 42.0 * s, f)
        set_rot("Leg_F_Lower", -30.0 * max(0.0, s) - 10.0, f)
        set_rot("Leg_B_Upper", -42.0 * s, f)
        set_rot("Leg_B_Lower", -30.0 * max(0.0, -s) - 10.0, f)

        set_rot("Arm_F_Upper", -38.0 * s + 16.0, f)
        set_rot("Arm_F_Lower", 38.0 + 14.0 * max(0.0, -s), f)
        set_rot("Arm_B_Upper", 38.0 * s + 16.0, f)
        set_rot("Arm_B_Lower", 38.0 + 14.0 * max(0.0, s), f)

        set_rot("Tail_Base", -12.0 + 10.0 * math.sin(phase), f)
        set_rot("Tail_Tip", -10.0 + 14.0 * math.cos(phase), f)

        cam1.location = Vector((kx + 0.95, -12.0, 1.32))
        cam1.keyframe_insert("location", frame=f)

    key_vis(mouth_happy, True, 1)
    key_vis(mouth_shock, False, 1)
    key_vis(mouth_happy, True, 90)
    key_vis(mouth_shock, False, 90)
    key_vis(dust_root, False, 1)
    key_vis(dust_root, False, 98)

    # Shot 2 (f91..240): WS Locked — 4f crouch anticipation, ball stops right at Monster Truck tire, 1s held pose
    key_vis(speed_root, False, 102)
    for bf, bx, bz in [
        (91, 6.80, 0.30), (98, 8.40, 0.28), (104, 9.35, 0.28),
        (107, 9.64, 0.29), (111, 9.52, 0.28), (115, 9.56, 0.28), (240, 9.56, 0.28),
    ]:
        ball_root.location = Vector((bx, -0.18, bz))
        ball_root.keyframe_insert("location", frame=bf)
        ball_spin.rotation_euler = (0.0, (bx / 0.28), 0.0)
        ball_spin.keyframe_insert("rotation_euler", frame=bf)
        ball_shadow.location = Vector((bx, 1.70, 0.04))
        ball_shadow.scale = (1.0, 1.0, 1.0)
        ball_shadow.keyframe_insert("location", frame=bf)
        ball_shadow.keyframe_insert("scale", frame=bf)

    def key_kiko_pose(f, kx, kz, torso_deg, torso_sx, torso_sz, head_deg, pup_x, pup_z, brow_z, brow_deg,
                      ear_l, ear_r, lf_u, lf_l, lb_u, lb_l, af_u, af_l, ab_u, ab_l, t1, t2):
        set_loc("Root", kx, kz, f)
        kiko_shadow.location = Vector((kx, 1.72, 0.04))
        kiko_shadow.scale = (torso_sx * 1.05, 1.0, 1.0)
        kiko_shadow.keyframe_insert("location", frame=f)
        kiko_shadow.keyframe_insert("scale", frame=f)
        set_rot("Torso", torso_deg, f)
        set_scale("Torso", torso_sx, torso_sz, f)
        set_rot("Head", head_deg, f)
        set_loc("EyePupils", pup_x, pup_z, f)
        set_loc("Brows", 0.0, brow_z, f)
        set_rot("Brows", brow_deg, f)
        set_rot("Ear_L", ear_l, f)
        set_rot("Ear_R", ear_r, f)
        set_rot("Leg_F_Upper", lf_u, f)
        set_rot("Leg_F_Lower", lf_l, f)
        set_rot("Leg_B_Upper", lb_u, f)
        set_rot("Leg_B_Lower", lb_l, f)
        set_rot("Arm_F_Upper", af_u, f)
        set_rot("Arm_F_Lower", af_l, f)
        set_rot("Arm_B_Upper", ab_u, f)
        set_rot("Arm_B_Lower", ab_l, f)
        set_rot("Tail_Base", t1, f)
        set_rot("Tail_Tip", t2, f)

    # f91..98 running in
    key_kiko_pose(91, 5.10, 0.08, -14, 1.0, 1.0, 4, 0.04, -0.01, 0.01, -5, 10, 8, 32, -18, -32, -12, -26, 36, 30, 32, -10, -8)
    key_kiko_pose(98, 6.25, 0.04, -8, 1.0, 1.0, 8, 0.035, 0.025, 0.03, 6, 4, 2, 24, -14, -18, -12, -10, 26, 20, 22, -4, 4)
    # f99..102: 4-frame crouch anticipation
    key_kiko_pose(101, 6.70, -0.18, -2, 1.12, 0.84, 14, 0.038, 0.038, 0.045, 10, 18, -14, 40, -52, 26, -42, -32, 28, 38, 22, 16, 20)
    key_kiko_pose(102, 6.82, -0.20, 4, 1.14, 0.82, 16, 0.040, 0.042, 0.050, 12, 22, -16, 44, -56, 30, -44, -38, 30, 44, 20, 20, 24)
    # f106: Hard braking slide stop
    key_kiko_pose(106, 7.15, -0.06, 16, 0.96, 1.04, 18, 0.036, 0.044, 0.055, 14, 26, -20, 36, -12, 20, -10, -34, 58, 56, 22, 28, 18)
    # f109..139: 1-second (30f) held shocked braking pose — startled raised front paw, braced feet, eyes up at tire!
    for hf in (109, 120, 139):
        key_kiko_pose(hf, 7.18, -0.04, 13, 0.98, 1.02, 16, 0.036, 0.044, 0.052, 14, 28, -22, 32, -10, 16, -8, -28, 62, 54, 24, 24, 16)
    # f165..240: subtle tension settle into Shot 3
    key_kiko_pose(165, 7.14, -0.05, 11, 0.99, 1.00, 17, 0.036, 0.044, 0.052, 15, 30, -24, 26, -10, 14, -8, -24, 58, 46, 28, 20, 14)
    key_kiko_pose(240, 7.12, -0.05, 12, 0.99, 1.00, 17, 0.036, 0.044, 0.052, 15, 30, -24, 26, -10, 14, -8, -24, 58, 46, 28, 20, 14)

    key_vis(mouth_happy, True, 97)
    key_vis(mouth_shock, False, 97)
    key_vis(mouth_happy, False, 100)
    key_vis(mouth_shock, True, 100)
    key_vis(mouth_shock, True, 240)

    dust_root.location = Vector((6.45, 0.14, 0.16))
    dust_root.keyframe_insert("location", frame=102)
    key_vis(dust_root, True, 103)
    dust_root.scale = (1.1, 1.1, 1.1)
    dust_root.keyframe_insert("scale", frame=108)
    dust_root.scale = (0.95, 0.95, 0.95)
    dust_root.keyframe_insert("scale", frame=120)
    key_vis(dust_root, False, 150)

    bpy.ops.object.mode_set(mode="OBJECT")

    scene.timeline_markers.clear()
    m1 = scene.timeline_markers.new("Shot1_Track", frame=1)
    m1.camera = cam1
    m2 = scene.timeline_markers.new("Shot2_WS", frame=91)
    m2.camera = cam2

    return {"objects": len(bpy.data.objects), "bones": len(rig.data.bones)}


def main():
    build_scene()
    scene = bpy.context.scene
    bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "kiko_kota_mini_proof.blend"))

    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"

    scene.camera = bpy.data.objects["Cam_Shot1_Track"]
    scene.frame_set(45)
    scene.render.filepath = str(OUT_DIR / "kiko_shot1_preview.png")
    bpy.ops.render.render(write_still=True)

    scene.camera = bpy.data.objects["Cam_Shot2_WS"]
    scene.frame_set(120)
    scene.render.filepath = str(OUT_DIR / "kiko_shot2_preview.png")
    bpy.ops.render.render(write_still=True)
    print("KIKO_PROOF_DONE")


if __name__ == "__main__":
    main()
