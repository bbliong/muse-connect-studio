"""
Prepare Bluey 2D puppet sprites from assets/sheet_body_limbs.jpg using
Blender's bundled Python + NumPy (no PIL/scipy required).

Outputs into sprites/:
- torso_smile.png, torso_blink.png, torso_talk.png, torso_laugh.png
- arm_near.png, arm_far.png, leg_near.png, leg_far.png, tail.png
- contact_sheet_sprites.png
- sprites_meta.json
"""

from collections import deque
import json
from pathlib import Path
import bpy
import numpy as np


ROOT = Path(__file__).resolve().parent
SHEET_PATH = ROOT / "assets" / "sheet_body_limbs.jpg"
SPRITES_DIR = ROOT / "sprites"
SPRITES_DIR.mkdir(parents=True, exist_ok=True)


def load_image_topdown(path: Path) -> np.ndarray:
    img = bpy.data.images.load(str(path), check_existing=False)
    w, h = img.size[0], img.size[1]
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    arr = buf.reshape(h, w, 4)[::-1].copy()
    return arr


def save_rgba_png(path: Path, rgba_topdown: np.ndarray) -> None:
    h, w, _ = rgba_topdown.shape
    img = bpy.data.images.new(
        name=f"_tmp_{path.stem}",
        width=w,
        height=h,
        alpha=True,
        float_buffer=False,
    )
    img.colorspace_settings.name = "sRGB"
    img.alpha_mode = "STRAIGHT"
    bottom_up = np.clip(rgba_topdown[::-1], 0.0, 1.0).astype(np.float32)
    img.pixels.foreach_set(bottom_up.ravel())
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def remove_outer_white_halo_free(rgba: np.ndarray) -> np.ndarray:
    """4-connected border flood-fill on exterior white + anti-fringe decontamination."""
    h, w, _ = rgba.shape
    rgb = rgba[:, :, :3].copy()

    # Estimate background RGB from corners
    corners = np.array([rgb[2, 2], rgb[2, w - 3], rgb[h - 3, 2], rgb[h - 3, w - 3]])
    bg_rgb = np.median(corners, axis=0)

    dist = np.linalg.norm(rgb - bg_rgb[None, None, :], axis=2)
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    is_bg_cand = (dist < 0.14) & (lum > 0.85)

    cand_flat = is_bg_cand.ravel()
    visited = bytearray(w * h)
    q = deque()

    def push(idx: int) -> None:
        if cand_flat[idx] and not visited[idx]:
            visited[idx] = 1
            q.append(idx)

    for x in range(w):
        push(x)
        push((h - 1) * w + x)
    for y in range(h):
        push(y * w)
        push(y * w + (w - 1))

    while q:
        idx = q.popleft()
        y, x = divmod(idx, w)
        if x > 0:
            push(idx - 1)
        if x + 1 < w:
            push(idx + 1)
        if y > 0:
            push(idx - w)
        if y + 1 < h:
            push(idx + w)

    ext_bg = np.frombuffer(visited, dtype=np.uint8).reshape(h, w).astype(bool)

    # Identify 1-2px transition ring touching exterior background
    ring1 = np.zeros((h, w), dtype=bool)
    ring1[1:, :] |= ext_bg[:-1, :]
    ring1[:-1, :] |= ext_bg[1:, :]
    ring1[:, 1:] |= ext_bg[:, :-1]
    ring1[:, :-1] |= ext_bg[:, 1:]
    ring1 &= ~ext_bg

    ring2 = np.zeros((h, w), dtype=bool)
    ring2[1:, :] |= ring1[:-1, :]
    ring2[:-1, :] |= ring1[1:, :]
    ring2[:, 1:] |= ring1[:, :-1]
    ring2[:, :-1] |= ring1[:, 1:]
    ring2 &= ~ext_bg & ~ring1

    alpha = np.where(ext_bg, 0.0, 1.0).astype(np.float32)

    # Smooth alpha ramp & color decontamination on ring1 / ring2 near white
    d1 = dist[ring1]
    a1 = np.clip((d1 - 0.03) / 0.24, 0.0, 1.0)
    alpha[ring1] = a1

    d2 = dist[ring2]
    a2 = np.where(d2 < 0.20, np.clip((d2 - 0.02) / 0.20, 0.25, 1.0), 1.0)
    alpha[ring2] = a2

    fringe = (ring1 | ring2) & (alpha > 0.01) & (alpha < 0.999)
    a_f = np.maximum(alpha[fringe], 0.12)[:, None]
    rgb[fringe] = np.clip((rgb[fringe] - (1.0 - alpha[fringe][:, None]) * bg_rgb[None, :]) / a_f, 0.0, 1.0)

    out = np.empty_like(rgba)
    out[:, :, :3] = rgb
    out[:, :, 3] = alpha
    return out


def connected_components_mask(mask: np.ndarray, min_area: int = 100):
    """Return list of dicts sorted by area descending: {area, bbox (y0,x0,y1,x1), mask}."""
    h, w = mask.shape
    m_flat = mask.ravel()
    vis = bytearray(w * h)
    comps = []

    ys, xs = np.nonzero(mask)
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        sidx = sy * w + sx
        if vis[sidx]:
            continue
        vis[sidx] = 1
        q = deque([sidx])
        pixels = []
        y0 = y1 = sy
        x0 = x1 = sx
        while q:
            idx = q.popleft()
            pixels.append(idx)
            y, x = divmod(idx, w)
            if y < y0:
                y0 = y
            if y > y1:
                y1 = y
            if x < x0:
                x0 = x
            if x > x1:
                x1 = x
            if x > 0 and m_flat[idx - 1] and not vis[idx - 1]:
                vis[idx - 1] = 1
                q.append(idx - 1)
            if x + 1 < w and m_flat[idx + 1] and not vis[idx + 1]:
                vis[idx + 1] = 1
                q.append(idx + 1)
            if y > 0 and m_flat[idx - w] and not vis[idx - w]:
                vis[idx - w] = 1
                q.append(idx - w)
            if y + 1 < h and m_flat[idx + w] and not vis[idx + w]:
                vis[idx + w] = 1
                q.append(idx + w)
        if len(pixels) >= min_area:
            cmask = np.zeros(w * h, dtype=bool)
            cmask[pixels] = True
            comps.append({
                "area": len(pixels),
                "bbox": (y0, x0, y1 + 1, x1 + 1),
                "mask": cmask.reshape(h, w),
            })

    comps.sort(key=lambda c: c["area"], reverse=True)
    return comps


def crop_component(rgba: np.ndarray, comp, pad: int = 8) -> np.ndarray:
    h, w, _ = rgba.shape
    y0, x0, y1, x1 = comp["bbox"]
    cy0 = max(0, y0 - pad)
    cx0 = max(0, x0 - pad)
    cy1 = min(h, y1 + pad)
    cx1 = min(w, x1 + pad)
    sub = rgba[cy0:cy1, cx0:cx1].copy()
    sub_mask = comp["mask"][cy0:cy1, cx0:cx1]
    # Keep 2px feather neighborhood around component mask so alpha anti-aliasing stays intact
    dil = sub_mask.copy()
    for _ in range(2):
        n = dil.copy()
        n[1:, :] |= dil[:-1, :]
        n[:-1, :] |= dil[1:, :]
        n[:, 1:] |= dil[:, :-1]
        n[:, :-1] |= dil[:, 1:]
        dil = n
    sub[~dil, 3] = 0.0
    return sub


def fill_holes(mask: np.ndarray) -> np.ndarray:
    """Fill interior holes of a binary mask using 4-connected flood-fill on a 1px-padded frame."""
    h, w = mask.shape
    padded = np.zeros((h + 2, w + 2), dtype=bool)
    padded[1:-1, 1:-1] = mask
    ph, pw = padded.shape
    p_flat = padded.ravel()
    vis = bytearray(ph * pw)
    vis[0] = 1
    q = deque([0])
    while q:
        idx = q.popleft()
        y, x = divmod(idx, pw)
        if x > 0 and not p_flat[idx - 1] and not vis[idx - 1]:
            vis[idx - 1] = 1
            q.append(idx - 1)
        if x + 1 < pw and not p_flat[idx + 1] and not vis[idx + 1]:
            vis[idx + 1] = 1
            q.append(idx + 1)
        if y > 0 and not p_flat[idx - pw] and not vis[idx - pw]:
            vis[idx - pw] = 1
            q.append(idx - pw)
        if y + 1 < pw * ph and y + 1 < ph and not p_flat[idx + pw] and not vis[idx + pw]:
            vis[idx + pw] = 1
            q.append(idx + pw)
    outside = np.frombuffer(vis, dtype=np.uint8).reshape(ph, pw).astype(bool)
    return (~outside[1:-1, 1:-1]).copy()


def erode_mask(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    cur = mask.copy()
    for _ in range(iterations):
        nxt = cur.copy()
        nxt[1:, :] &= cur[:-1, :]
        nxt[:-1, :] &= cur[1:, :]
        nxt[:, 1:] &= cur[:, :-1]
        nxt[:, :-1] &= cur[:, 1:]
        nxt[0, :] = False
        nxt[-1, :] = False
        nxt[:, 0] = False
        nxt[:, -1] = False
        cur = nxt
    return cur


def dilate_mask(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    cur = mask.copy()
    for _ in range(iterations):
        nxt = cur.copy()
        nxt[1:, :] |= cur[:-1, :]
        nxt[:-1, :] |= cur[1:, :]
        nxt[:, 1:] |= cur[:, :-1]
        nxt[:, :-1] |= cur[:, 1:]
        cur = nxt
    return cur


def quad_bezier_dist(px: np.ndarray, py: np.ndarray, p0, p1, p2, samples: int = 40) -> np.ndarray:
    """Compute exact Euclidean distance from grid (px, py) to quadratic Bezier p0-p1-p2."""
    ts = np.linspace(0.0, 1.0, samples, dtype=np.float32)
    bx = (1 - ts) ** 2 * p0[0] + 2 * (1 - ts) * ts * p1[0] + ts**2 * p2[0]
    by = (1 - ts) ** 2 * p0[1] + 2 * (1 - ts) * ts * p1[1] + ts**2 * p2[1]

    # Distance to segments (bx[i], by[i]) -> (bx[i+1], by[i+1])
    x0 = bx[:-1][None, None, :]
    y0 = by[:-1][None, None, :]
    x1 = bx[1:][None, None, :]
    y1 = by[1:][None, None, :]

    dx = x1 - x0
    dy = y1 - y0
    len2 = dx * dx + dy * dy + 1e-12
    t = np.clip(((px[:, :, None] - x0) * dx + (py[:, :, None] - y0) * dy) / len2, 0.0, 1.0)
    projx = x0 + t * dx
    projy = y0 + t * dy
    d2 = (px[:, :, None] - projx) ** 2 + (py[:, :, None] - projy) ** 2
    return np.sqrt(np.min(d2, axis=2))


def bezier_y_at_x(x_arr: np.ndarray, p0, p1, p2) -> np.ndarray:
    """Evaluate y(x) for a monotonic-in-x quadratic Bezier curve."""
    ax = p0[0] - 2 * p1[0] + p2[0]
    bx = 2 * (p1[0] - p0[0])
    if abs(ax) < 1e-4:
        t = (x_arr - p0[0]) / (bx if abs(bx) > 1e-4 else 1.0)
    else:
        cx = p0[0] - x_arr
        disc = np.maximum(0.0, bx * bx - 4 * ax * cx)
        t1 = (-bx + np.sqrt(disc)) / (2 * ax)
        t2 = (-bx - np.sqrt(disc)) / (2 * ax)
        t = np.where((t1 >= -0.05) & (t1 <= 1.05), t1, t2)
    t = np.clip(t, 0.0, 1.0)
    return (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t**2 * p2[1]


def blend_over(dst: np.ndarray, src_rgb: np.ndarray, alpha_mask: np.ndarray) -> None:
    a = np.clip(alpha_mask, 0.0, 1.0)[:, :, None]
    dst[:, :, :3] = dst[:, :, :3] * (1.0 - a) + src_rgb[None, None, :] * a


def generate_torso_expressions(torso: np.ndarray):
    h, w, _ = torso.shape
    rgb = torso[:, :, :3]
    alpha = torso[:, :, 3]

    # 1. Detect Left & Right white eye ovals in upper-middle head region
    white_eye_cand = (
        (alpha > 0.8)
        & (rgb[:, :, 0] > 0.86)
        & (rgb[:, :, 1] > 0.86)
        & (rgb[:, :, 2] > 0.86)
    )
    white_eye_cand[: int(0.18 * h), :] = False
    white_eye_cand[int(0.55 * h) :, :] = False
    eye_comps = connected_components_mask(white_eye_cand, min_area=180)
    assert len(eye_comps) >= 2, f"Expected >=2 eye white components, found {len(eye_comps)}"
    eyes = sorted(eye_comps[:2], key=lambda c: (c["bbox"][1] + c["bbox"][3]) * 0.5)

    eye_infos = []
    for ec in eyes:
        # Bracket each row & column between white eye pixels so pupils touching bottom rim are 100% filled!
        wmask = ec["mask"]
        is_eye_interior = wmask.copy()
        w_ys = np.nonzero(wmask.any(axis=1))[0]
        for yy in w_ys.tolist():
            xs_row = np.nonzero(wmask[yy])[0]
            if len(xs_row) >= 2:
                is_eye_interior[yy, int(xs_row.min()) : int(xs_row.max()) + 1] = True
        # Exclude any non-eye sky-blue pixels just in case
        is_sky_blue = (rgb[:, :, 2] > rgb[:, :, 0] + 0.16) & (rgb[:, :, 0] > 0.30)
        is_eye_interior &= ~is_sky_blue
        eys, exs = np.nonzero(is_eye_interior)
        ey0, ex0, ey1, ex1 = int(eys.min()), int(exs.min()), int(eys.max()) + 1, int(exs.max()) + 1
        eye_infos.append({
            "mask": is_eye_interior,
            "bbox": (ey0, ex0, ey1, ex1),
            "cx": 0.5 * (ex0 + ex1),
            "cy": 0.5 * (ey0 + ey1),
            "ew": float(ex1 - ex0),
            "eh": float(ey1 - ey0),
        })

    # Sample navy_rgb immediately around left eye outer dark ring
    l_ring = dilate_mask(eye_infos[0]["mask"], 14) & ~dilate_mask(eye_infos[0]["mask"], 5)
    l_ring &= alpha > 0.9
    l_ring_lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    navy_px = rgb[l_ring & (l_ring_lum < 0.45) & (rgb[:, :, 2] > rgb[:, :, 0])]
    navy_rgb = np.median(navy_px, axis=0) if len(navy_px) > 20 else np.array([0.21, 0.24, 0.36], dtype=np.float32)

    # Sample outline_eye_rgb from the dark rim of left eye
    rim_ring = dilate_mask(eye_infos[0]["mask"], 4) & ~eye_infos[0]["mask"]
    rim_lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    rim_px = rgb[rim_ring & (rim_lum < 0.25)]
    outline_eye_rgb = np.median(rim_px, axis=0) if len(rim_px) > 10 else np.array([0.11, 0.14, 0.20], dtype=np.float32)

    # Sample torso_blue_rgb from chest zone below muzzle & left of belly oval
    chest_slice = torso[int(0.62 * h) : int(0.84 * h), int(0.08 * w) : int(0.32 * w)]
    chest_blue_px = chest_slice[
        (chest_slice[:, :, 3] > 0.95)
        & (chest_slice[:, :, 2] > chest_slice[:, :, 0] + 0.12)
        & (chest_slice[:, :, 0] > 0.35)
    ]
    torso_blue_rgb = np.median(chest_blue_px, axis=0)[:3]

    # 2. Detect Cream Muzzle region below eyes
    eye_bottom_y = int(max(eye_infos[0]["bbox"][2], eye_infos[1]["bbox"][2]))
    muzzle_cand = (
        (alpha > 0.85)
        & (rgb[:, :, 0] > 0.72)
        & (rgb[:, :, 1] > 0.58)
        & (rgb[:, :, 2] < 0.56)
        & ((rgb[:, :, 0] - rgb[:, :, 2]) > 0.20)
    )
    muzzle_cand[: eye_bottom_y - 10, :] = False
    muzzle_cand[int(0.76 * h) :, :] = False
    muzzle_comps = connected_components_mask(muzzle_cand, min_area=500)
    assert len(muzzle_comps) >= 1, "Failed to find cream muzzle component"
    muzzle_comp = muzzle_comps[0]
    mclosed = erode_mask(dilate_mask(muzzle_comp["mask"], 10), 10)
    muzzle_filled = fill_holes(mclosed)
    my0, mx0, my1, mx1 = muzzle_comp["bbox"]
    muzzle_eroded = erode_mask(muzzle_filled, iterations=5)

    # Sample cream_rgb & detect existing smile stroke inside muzzle_eroded
    muzzle_lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    cream_pure = muzzle_eroded & (muzzle_lum > 0.72)
    cream_rgb = np.median(rgb[cream_pure], axis=0)

    # Smile stroke = darker pixels inside lower interior of muzzle_eroded
    smile_cand = muzzle_eroded & (muzzle_lum < 0.74)
    smile_cand[: my0 + int(0.28 * (my1 - my0)), :] = False
    smile_comps = connected_components_mask(smile_cand, min_area=12)
    smile_mask_all = np.zeros((h, w), dtype=bool)
    for sc in smile_comps:
        smile_mask_all |= sc["mask"]
    sys_s, sxs_s = np.nonzero(smile_mask_all)
    assert len(sys_s) > 10, "Could not detect existing smile curve in muzzle"
    sy0, sx0, sy1, sx1 = int(sys_s.min()), int(sxs_s.min()), int(sys_s.max()) + 1, int(sxs_s.max()) + 1
    outline_muzzle_rgb = np.percentile(rgb[smile_mask_all], 25, axis=0)

    print(
        f"[prepare] eyes L=({eye_infos[0]['cx']:.1f},{eye_infos[0]['cy']:.1f} {eye_infos[0]['ew']:.0f}x{eye_infos[0]['eh']:.0f}) "
        f"R=({eye_infos[1]['cx']:.1f},{eye_infos[1]['cy']:.1f} {eye_infos[1]['ew']:.0f}x{eye_infos[1]['eh']:.0f}) "
        f"muzzle=({mx0},{my0},{mx1},{my1}) smile=({sx0},{sy0},{sx1},{sy1})"
    )

    # Helper to draw smooth supersampled eyelids or squint arcs onto a copy of torso
    def make_eye_variant(mode: str) -> np.ndarray:
        out = torso.copy()
        for idx, ei in enumerate(eye_infos):
            ey0, ex0, ey1, ex1 = ei["bbox"]
            # Slightly inset mask by 1px to keep original crisp outer dark eye rim intact,
            # while filling 100% of interior white & pupil cleanly
            inner = erode_mask(ei["mask"], iterations=1)
            fill_mask = ei["mask"]
            pad = 6
            ry0, rx0 = max(0, ey0 - pad), max(0, ex0 - pad)
            ry1, rx1 = min(h, ey1 + pad), min(w, ex1 + pad)
            sub = out[ry0:ry1, rx0:rx1]
            sh, sw, _ = sub.shape
            ss = 4
            ys_ss = (np.arange(sh * ss, dtype=np.float32) + 0.5) / ss + ry0
            xs_ss = (np.arange(sw * ss, dtype=np.float32) + 0.5) / ss + rx0
            px, py = np.meshgrid(xs_ss, ys_ss)

            # Upsample fill mask cleanly with 1px feather
            f_sub = fill_mask[ry0:ry1, rx0:rx1].astype(np.float32)
            inner_sub = inner[ry0:ry1, rx0:rx1].astype(np.float32)
            fill_blend = 0.85 * f_sub + 0.15 * inner_sub

            cx, cy, ew, eh = ei["cx"], ei["cy"], ei["ew"], ei["eh"]
            if mode == "halfblink":
                # Smooth upper eyelid lowered ~50% across eye oval (leaves lower pupil/white visible)
                p0 = (cx - 0.54 * ew, cy - 0.04 * eh)
                p1 = (cx + 0.00 * ew, cy + 0.07 * eh)
                p2 = (cx + 0.54 * ew, cy - 0.04 * eh)
                lid_y = bezier_y_at_x(px, p0, p1, p2)
                upper_ss = np.clip(0.5 + (lid_y - py) / 0.6, 0.0, 1.0)
                upper_cov = upper_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3)) * fill_blend
                sub[:, :, :3] = (
                    sub[:, :, :3] * (1.0 - upper_cov[:, :, None])
                    + navy_rgb[None, None, :] * upper_cov[:, :, None]
                )
                stroke_r = max(2.1, 0.052 * ew)
            else:
                # Full-eye fill (blink / laugh)
                sub[:, :, :3] = (
                    sub[:, :, :3] * (1.0 - fill_blend[:, :, None])
                    + navy_rgb[None, None, :] * fill_blend[:, :, None]
                )
                if mode == "blink":
                    p0 = (cx - 0.36 * ew, cy + 0.02 * eh)
                    p1 = (cx + 0.02 * ew, cy + 0.28 * eh)
                    p2 = (cx + 0.36 * ew, cy + 0.02 * eh)
                    stroke_r = max(2.2, 0.055 * ew)
                elif mode == "laugh":
                    p0 = (cx - 0.37 * ew, cy + 0.12 * eh)
                    p1 = (cx + 0.00 * ew, cy - 0.28 * eh)
                    p2 = (cx + 0.37 * ew, cy + 0.11 * eh)
                    stroke_r = max(2.4, 0.062 * ew)
                else:
                    raise ValueError(mode)

            d = quad_bezier_dist(px, py, p0, p1, p2, samples=36)
            cov_ss = np.clip(0.5 + (stroke_r - d) / 0.55, 0.0, 1.0)
            cov = cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))
            # Constrain stroke inside original eye area + 1px
            cov *= dilate_mask(fill_mask, 1)[ry0:ry1, rx0:rx1].astype(np.float32)
            blend_over(sub, outline_eye_rgb, cov)
        return out

    # Helper to erase existing smile line cleanly and draw Bluey-authentic open D-mouth
    # anchored at upper snout lip & opening slightly into chin with cream lip rim (like veo_f1_80 / veo_f2_160)
    def make_mouth_variant(base_img: np.ndarray, open_scale: float) -> np.ndarray:
        out = base_img.copy()
        # Erase old closed-smile stroke & dimple cleanly inside muzzle_eroded
        erase_mask = dilate_mask(smile_mask_all, iterations=3) & muzzle_eroded
        e_soft = erase_mask.astype(np.float32)
        e_core = erode_mask(erase_mask, 1).astype(np.float32)
        erase_w = 0.65 * e_soft + 0.35 * e_core
        out[:, :, :3] = out[:, :, :3] * (1.0 - erase_w[:, :, None]) + cream_rgb[None, None, :] * erase_w[:, :, None]

        # Open mouth spans across center-lower snout (matches veo_f1_80 / veo_f2_160):
        # Upper lip follows gentle upward-tilted smile curve tucked under upper cream snout
        left_x = float(sx0 + 10.0)
        right_x = min(float(mx1 - 48.0), float(left_x + 122.0 + 14.0 * (open_scale - 0.8)))
        top_left_y = float(sy0 + 7.0)
        top_mid_y = float(sy0 + 21.0)
        top_right_y = float(sy0 + 15.0)

        top_p0 = (left_x, top_left_y)
        top_p1 = (0.48 * left_x + 0.52 * right_x, top_mid_y)
        top_p2 = (right_x, top_right_y)

        # Lower jaw curves down cleanly below upper lip (~38px talk, ~49px laugh)
        drop_h = 34.0 + 14.0 * open_scale
        bot_p0 = top_p0
        bot_p1 = (0.50 * left_x + 0.50 * right_x, top_mid_y + 1.82 * drop_h)
        bot_p2 = top_p2

        # Cover any dark closed-mouth bottom snout outline spanning across the mouth opening
        ry0 = max(0, int(top_left_y - 24))
        ry1 = min(h, int(top_mid_y + drop_h + 32))
        rx0 = max(0, int(left_x - 24))
        rx1 = min(w, int(right_x + 24))
        sub = out[ry0:ry1, rx0:rx1]
        sh, sw, _ = sub.shape
        ss = 4
        ys_ss = (np.arange(sh * ss, dtype=np.float32) + 0.5) / ss + ry0
        xs_ss = (np.arange(sw * ss, dtype=np.float32) + 0.5) / ss + rx0
        px, py = np.meshgrid(xs_ss, ys_ss)

        y_top = bezier_y_at_x(px, top_p0, top_p1, top_p2)
        y_bot = bezier_y_at_x(px, bot_p0, bot_p1, bot_p2)
        inside_x = (px >= left_x) & (px <= right_x)
        vert_sdf = np.minimum(py - y_top, y_bot - py)

        d_top = quad_bezier_dist(px, py, top_p0, top_p1, top_p2, samples=36)
        d_bot = quad_bezier_dist(px, py, bot_p0, bot_p1, bot_p2, samples=36)
        d_edge = np.minimum(d_top, d_bot)

        inside_mouth = inside_x & (py >= y_top) & (py <= y_bot)
        local_h = np.maximum(1.0, y_bot - y_top)
        y_teeth_bot = y_top + 0.27 * local_h

        # Rounded coral tongue curving inside lower mouth
        tx_c = left_x + 0.44 * (right_x - left_x)
        ty_c = top_mid_y + 0.96 * drop_h
        tr_x = 0.38 * (right_x - left_x)
        tr_y = 0.50 * drop_h
        tongue_sdf = 1.0 - (((px - tx_c) / tr_x) ** 2 + ((py - ty_c) / tr_y) ** 2)

        cavity_rgb = np.array([0.16, 0.11, 0.15], dtype=np.float32)
        teeth_rgb = np.array([0.97, 0.97, 0.98], dtype=np.float32)
        tongue_rgb = np.array([0.92, 0.45, 0.48], dtype=np.float32)

        # Cream lower-lip halo hugging the open lower jaw cleanly (7px around mouth edge)
        cream_rim_ss = np.where(
            inside_mouth,
            1.0,
            np.clip(0.5 + (6.5 - d_edge) / 0.8, 0.0, 1.0),
        )
        # Keep cream halo below upper lip & clipped safely inside torso silhouette
        cream_rim_ss *= (py >= y_top - 3.0).astype(np.float32)

        mouth_cov_ss = np.where(inside_mouth, np.clip(0.5 + vert_sdf / 0.6, 0.0, 1.0), 0.0)
        teeth_cov_ss = inside_mouth.astype(np.float32) * np.clip(0.5 + (y_teeth_bot - py) / 0.6, 0.0, 1.0)
        tongue_cov_ss = inside_mouth.astype(np.float32) * np.clip(0.5 + tongue_sdf * 12.0, 0.0, 1.0)

        stroke_r = 2.25
        outline_cov_ss = np.clip(0.5 + (stroke_r - d_edge) / 0.55, 0.0, 1.0)
        crease_p0 = (left_x - 5.0, top_left_y - 5.5)
        crease_p1 = (left_x - 2.5, top_left_y - 1.5)
        crease_p2 = (left_x + 2.0, top_left_y + 2.5)
        d_crease = quad_bezier_dist(px, py, crease_p0, crease_p1, crease_p2, samples=16)
        crease_cov_ss = np.clip(0.5 + (1.85 - d_crease) / 0.55, 0.0, 1.0)
        outline_cov_ss = np.maximum(outline_cov_ss, crease_cov_ss)

        c_cov = cream_rim_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))
        m_cov = mouth_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))
        t_cov = teeth_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))
        g_cov = tongue_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))
        o_cov = outline_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3))

        # Keep strictly inside torso silhouette
        torso_inside = (torso[ry0:ry1, rx0:rx1, 3] > 0.85).astype(np.float32)
        c_cov *= torso_inside
        m_cov *= torso_inside
        t_cov *= torso_inside
        g_cov *= torso_inside
        o_cov *= torso_inside

        blend_over(sub, cream_rgb, c_cov)
        blend_over(sub, cavity_rgb, m_cov)
        blend_over(sub, teeth_rgb, t_cov)
        blend_over(sub, tongue_rgb, g_cov)
        blend_over(sub, outline_muzzle_rgb, o_cov)
        return out

    def make_grin_ee_variant(base_img: np.ndarray) -> np.ndarray:
        """Wide happy closed-teeth grin ('Ee', matching veo_seq/frame_0004)."""
        out = base_img.copy()
        erase_mask = dilate_mask(smile_mask_all, iterations=3) & muzzle_eroded
        e_soft = erase_mask.astype(np.float32)
        e_core = erode_mask(erase_mask, 1).astype(np.float32)
        erase_w = 0.65 * e_soft + 0.35 * e_core
        out[:, :, :3] = out[:, :, :3] * (1.0 - erase_w[:, :, None]) + cream_rgb[None, None, :] * erase_w[:, :, None]

        left_x = float(sx0 + 10.0)
        right_x = min(float(mx1 - 46.0), float(left_x + 124.0))
        top_left_y = float(sy0 + 7.0)
        top_mid_y = float(sy0 + 17.0)
        top_right_y = float(sy0 + 12.0)

        top_p0 = (left_x, top_left_y)
        top_p1 = (0.48 * left_x + 0.52 * right_x, top_mid_y)
        top_p2 = (right_x, top_right_y)

        drop_h = 26.0
        bot_p0 = top_p0
        bot_p1 = (0.50 * left_x + 0.50 * right_x, top_mid_y + 1.72 * drop_h)
        bot_p2 = top_p2

        ry0 = max(0, int(top_left_y - 22))
        ry1 = min(h, int(top_mid_y + drop_h + 26))
        rx0 = max(0, int(left_x - 22))
        rx1 = min(w, int(right_x + 22))
        sub = out[ry0:ry1, rx0:rx1]
        sh, sw, _ = sub.shape
        ss = 4
        ys_ss = (np.arange(sh * ss, dtype=np.float32) + 0.5) / ss + ry0
        xs_ss = (np.arange(sw * ss, dtype=np.float32) + 0.5) / ss + rx0
        px, py = np.meshgrid(xs_ss, ys_ss)

        y_top = bezier_y_at_x(px, top_p0, top_p1, top_p2)
        y_bot = bezier_y_at_x(px, bot_p0, bot_p1, bot_p2)
        inside_x = (px >= left_x) & (px <= right_x)
        vert_sdf = np.minimum(py - y_top, y_bot - py)

        d_top = quad_bezier_dist(px, py, top_p0, top_p1, top_p2, samples=32)
        d_bot = quad_bezier_dist(px, py, bot_p0, bot_p1, bot_p2, samples=32)
        d_edge = np.minimum(d_top, d_bot)

        inside_mouth = inside_x & (py >= y_top) & (py <= y_bot)
        teeth_rgb = np.array([0.98, 0.98, 0.99], dtype=np.float32)

        cream_rim_ss = np.where(inside_mouth, 1.0, np.clip(0.5 + (5.5 - d_edge) / 0.8, 0.0, 1.0))
        cream_rim_ss *= (py >= y_top - 3.0).astype(np.float32)
        teeth_cov_ss = np.where(inside_mouth, np.clip(0.5 + vert_sdf / 0.6, 0.0, 1.0), 0.0)

        stroke_r = 2.15
        outline_cov_ss = np.clip(0.5 + (stroke_r - d_edge) / 0.55, 0.0, 1.0)
        crease_p0 = (left_x - 5.0, top_left_y - 5.5)
        crease_p1 = (left_x - 2.5, top_left_y - 1.5)
        crease_p2 = (left_x + 2.0, top_left_y + 2.5)
        d_crease = quad_bezier_dist(px, py, crease_p0, crease_p1, crease_p2, samples=16)
        outline_cov_ss = np.maximum(outline_cov_ss, np.clip(0.5 + (1.80 - d_crease) / 0.55, 0.0, 1.0))

        torso_inside = (torso[ry0:ry1, rx0:rx1, 3] > 0.85).astype(np.float32)
        c_cov = cream_rim_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3)) * torso_inside
        t_cov = teeth_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3)) * torso_inside
        o_cov = outline_cov_ss.reshape(sh, ss, sw, ss).mean(axis=(1, 3)) * torso_inside

        blend_over(sub, cream_rgb, c_cov)
        blend_over(sub, teeth_rgb, t_cov)
        blend_over(sub, outline_muzzle_rgb, o_cov)
        return out

    torso_smile = torso.copy()
    torso_halfblink = make_eye_variant("halfblink")
    torso_blink = make_eye_variant("blink")
    torso_talk_mid = make_mouth_variant(torso, open_scale=0.38)
    torso_talk = make_mouth_variant(torso, open_scale=0.78)
    torso_grin_ee = make_grin_ee_variant(torso)
    torso_laugh_eyes = make_eye_variant("laugh")
    torso_laugh = make_mouth_variant(torso_laugh_eyes, open_scale=1.08)

    return (
        {
            "torso_smile": torso_smile,
            "torso_halfblink": torso_halfblink,
            "torso_blink": torso_blink,
            "torso_talk_mid": torso_talk_mid,
            "torso_talk": torso_talk,
            "torso_grin_ee": torso_grin_ee,
            "torso_laugh": torso_laugh,
        },
        torso_blue_rgb,
        eye_infos,
        (mx0, my0, mx1, my1),
    )


def make_open_shoulder_arm(arm_rgba: np.ndarray) -> np.ndarray:
    """
    Create an open-shoulder copy of arm_near.png: strips ONLY the left closing
    cap outline so top/bottom arm ink lines flow cleanly into chest fur, with
    a soft 22px left feather at the root.
    """
    out = arm_rgba.copy()
    ah, aw, _ = out.shape
    # Sample interior sky-blue fur of the arm itself
    patch = out[int(0.32 * ah) : int(0.68 * ah), int(0.24 * aw) : int(0.45 * aw)]
    blue_px = patch[(patch[:, :, 3] > 0.9) & (patch[:, :, 2] > patch[:, :, 0] + 0.10)]
    arm_blue = np.median(blue_px[:, :3], axis=0) if len(blue_px) > 10 else np.array([0.54, 0.77, 0.94], dtype=np.float32)

    xs = np.arange(aw, dtype=np.float32)[None, :]
    ys = np.arange(ah, dtype=np.float32)[:, None]

    # Left cap region (x < 46) inside middle vertical band [20 .. ah-20]
    in_cap_zone = (xs < 48.0) & (ys >= 19.0) & (ys <= ah - 19.0) & (out[:, :, 3] > 0.05)
    out[:, :, :3] = np.where(in_cap_zone[:, :, None], arm_blue[None, None, :], out[:, :, :3])
    # Fill solid blue inside cap interior up to fade boundary, then soft fade x=10..34
    left_fade = np.clip((xs - 10.0) / 22.0, 0.0, 1.0)
    # Keep top/bottom arm borders crisp starting at x >= 22
    out[:, :, 3] = np.where(xs < 36.0, out[:, :, 3] * left_fade, out[:, :, 3])
    return out


def build_contact_sheet(sprites: dict) -> np.ndarray:
    """Render a crisp 2-row contact sheet over a warm mid-tan checkerboard."""
    cell_w, cell_h = 260, 360
    cols = 7
    rows = 2
    W = cols * cell_w
    H = rows * cell_h
    sheet = np.zeros((H, W, 4), dtype=np.float32)

    # Checkerboard background so white halos or transparency defects stand out immediately
    tile = 20
    yy, xx = np.meshgrid(np.arange(H) // tile, np.arange(W) // tile, indexing="ij")
    chk = ((yy + xx) % 2) == 0
    c1 = np.array([0.74, 0.65, 0.56, 1.0], dtype=np.float32)
    c2 = np.array([0.66, 0.57, 0.48, 1.0], dtype=np.float32)
    sheet[chk] = c1
    sheet[~chk] = c2

    order = [
        ("torso_smile", 0, 0),
        ("torso_halfblink", 0, 1),
        ("torso_blink", 0, 2),
        ("torso_talk_mid", 0, 3),
        ("torso_talk", 0, 4),
        ("torso_grin_ee", 0, 5),
        ("torso_laugh", 0, 6),
        ("arm_near", 1, 0),
        ("arm_near_open", 1, 1),
        ("arm_far", 1, 2),
        ("leg_near", 1, 3),
        ("leg_far", 1, 4),
        ("tail", 1, 5),
    ]

    for name, r, c in order:
        spr = sprites[name]
        sh, sw, _ = spr.shape
        margin = 18
        scale = min((cell_w - 2 * margin) / sw, (cell_h - 2 * margin) / sh)
        nw = max(1, int(round(sw * scale)))
        nh = max(1, int(round(sh * scale)))
        # Bilinear sample from spr onto (nh, nw)
        gy = (np.arange(nh, dtype=np.float32) + 0.5) / nh * sh - 0.5
        gx = (np.arange(nw, dtype=np.float32) + 0.5) / nw * sw - 0.5
        iy0 = np.clip(np.floor(gy).astype(np.int32), 0, sh - 1)
        ix0 = np.clip(np.floor(gx).astype(np.int32), 0, sw - 1)
        iy1 = np.clip(iy0 + 1, 0, sh - 1)
        ix1 = np.clip(ix0 + 1, 0, sw - 1)
        wy = (gy - iy0)[:, None, None]
        wx = (gx - ix0)[None, :, None]
        resized = (
            spr[iy0][:, ix0] * (1 - wy) * (1 - wx)
            + spr[iy0][:, ix1] * (1 - wy) * wx
            + spr[iy1][:, ix0] * wy * (1 - wx)
            + spr[iy1][:, ix1] * wy * wx
        )
        ox = c * cell_w + (cell_w - nw) // 2
        oy = r * cell_h + (cell_h - nh) // 2
        roi = sheet[oy : oy + nh, ox : ox + nw]
        a = resized[:, :, 3:4]
        roi[:, :, :3] = roi[:, :, :3] * (1.0 - a) + resized[:, :, :3] * a
        roi[:, :, 3] = 1.0
    return sheet


def main() -> None:
    print(f"[prepare] Loading {SHEET_PATH}")
    raw = load_image_topdown(SHEET_PATH)
    clean = remove_outer_white_halo_free(raw)

    fg = clean[:, :, 3] > 0.35
    comps = connected_components_mask(fg, min_area=800)
    print(f"[prepare] Found {len(comps)} main puppet components:")
    for idx, c in enumerate(comps):
        y0, x0, y1, x1 = c["bbox"]
        mean_rgb = clean[:, :, :3][c["mask"]].mean(axis=0)
        print(f"  #{idx}: area={c['area']} bbox=({x0},{y0})-({x1},{y1}) w={x1-x0} h={y1-y0} mean={mean_rgb.round(3)}")

    assert len(comps) == 6, f"Expected 6 puppet parts in sheet_body_limbs.jpg, found {len(comps)}"

    # Largest component is torso_full
    torso_comp = comps[0]
    limbs = comps[1:]

    # Classify 5 limb components cleanly:
    # Vertical limbs (h > w): leg_near (leftmost, brighter) & leg_far (rightmost, darker)
    legs = [c for c in limbs if (c["bbox"][2] - c["bbox"][0]) > (c["bbox"][3] - c["bbox"][1])]
    horiz = [c for c in limbs if (c["bbox"][2] - c["bbox"][0]) <= (c["bbox"][3] - c["bbox"][1])]
    assert len(legs) == 2 and len(horiz) == 3, f"Unexpected limb shapes: legs={len(legs)}, horiz={len(horiz)}"

    # Identify tail among horizontal parts: largest mean x_center (furthest right on sheet)
    horiz_by_x = sorted(horiz, key=lambda c: 0.5 * (c["bbox"][1] + c["bbox"][3]))
    tail_comp = horiz_by_x[-1]
    arms = sorted(horiz_by_x[:2], key=lambda c: 0.5 * (c["bbox"][0] + c["bbox"][2]))
    # Top arm = arm_near, second arm = arm_far (also verify brightness: arm_near brighter than arm_far)
    arm_near_comp, arm_far_comp = arms[0], arms[1]
    legs_by_x = sorted(legs, key=lambda c: 0.5 * (c["bbox"][1] + c["bbox"][3]))
    leg_near_comp, leg_far_comp = legs_by_x[0], legs_by_x[1]

    torso_rgba = crop_component(clean, torso_comp, pad=8)
    arm_near_rgba = crop_component(clean, arm_near_comp, pad=8)
    arm_far_rgba = crop_component(clean, arm_far_comp, pad=8)
    leg_near_rgba = crop_component(clean, leg_near_comp, pad=8)
    leg_far_rgba = crop_component(clean, leg_far_comp, pad=8)
    tail_rgba = crop_component(clean, tail_comp, pad=8)

    expressions, torso_blue_rgb, eye_infos, muzzle_bbox = generate_torso_expressions(torso_rgba)

    arm_near_open_rgba = make_open_shoulder_arm(arm_near_rgba)

    sprites = {
        **expressions,
        "arm_near": arm_near_rgba,
        "arm_near_open": arm_near_open_rgba,
        "arm_far": arm_far_rgba,
        "leg_near": leg_near_rgba,
        "leg_far": leg_far_rgba,
        "tail": tail_rgba,
    }

    meta = {
        "sheet_source": str(SHEET_PATH),
        "torso_blue_rgb": [float(x) for x in torso_blue_rgb],
        "muzzle_bbox": [int(v) for v in muzzle_bbox],
        "eyes": [
            {"cx": float(e["cx"]), "cy": float(e["cy"]), "ew": float(e["ew"]), "eh": float(e["eh"])}
            for e in eye_infos
        ],
        "sprites": {},
    }

    for name, arr in sprites.items():
        out_path = SPRITES_DIR / f"{name}.png"
        save_rgba_png(out_path, arr)
        th, tw, _ = arr.shape
        meta["sprites"][name] = {"file": str(out_path), "width": int(tw), "height": int(th)}
        print(f"[prepare] Saved {out_path.name} ({tw}x{th})")

    contact = build_contact_sheet(sprites)
    contact_path = SPRITES_DIR / "contact_sheet_sprites.png"
    save_rgba_png(contact_path, contact)
    print(f"[prepare] Saved contact sheet: {contact_path}")

    meta_path = SPRITES_DIR / "sprites_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[prepare] Saved metadata: {meta_path}")


if __name__ == "__main__":
    main()
