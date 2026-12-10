from collections import deque
from pathlib import Path
import bpy
import numpy as np

ASSETS = Path(__file__).resolve().parent / "assets"
RAW_PATH = ASSETS / "turnaround_raw.jpg"
REF_PATH = ASSETS / "torso_smile.png"
OUT_FRONT = ASSETS / "torso_front.png"
OUT_BACK = ASSETS / "torso_back.png"


def load_rgba(path: Path) -> np.ndarray:
    img = bpy.data.images.load(str(path), check_existing=False)
    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    bpy.data.images.remove(img)
    return arr.reshape((h, w, 4))  # Blender bottom-up (y=0 bottom)


def save_rgba(arr: np.ndarray, path: Path):
    h, w, _ = arr.shape
    img = bpy.data.images.new(path.stem, width=w, height=h, alpha=True, float_buffer=False)
    img.pixels.foreach_set(np.clip(arr, 0.0, 1.0).astype(np.float32).ravel())
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def resize_bilinear_rgba(src: np.ndarray, dst_h: int, dst_w: int) -> np.ndarray:
    sh, sw, _ = src.shape
    # Premultiply alpha before interpolation to avoid dark fringes
    pre = src.copy()
    pre[..., :3] *= pre[..., 3:4]

    ys = np.linspace(0.0, sh - 1.0, dst_h)
    xs = np.linspace(0.0, sw - 1.0, dst_w)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, sh - 1)
    x1 = np.minimum(x0 + 1, sw - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]

    top = pre[y0][:, x0] * (1.0 - wx) + pre[y0][:, x1] * wx
    bot = pre[y1][:, x0] * (1.0 - wx) + pre[y1][:, x1] * wx
    out_pre = top * (1.0 - wy) + bot * wy

    out = np.zeros_like(out_pre)
    alpha = out_pre[..., 3:4]
    valid = alpha > 1e-4
    out[..., :3] = np.where(valid, out_pre[..., :3] / np.maximum(alpha, 1e-4), 0.0)
    out[..., 3:4] = alpha
    return np.clip(out, 0.0, 1.0)


def extract_exterior_mask_cutout(half: np.ndarray) -> np.ndarray:
    h, w, _ = half.shape
    rgb = half[..., :3]
    lum = rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114
    chroma = np.max(rgb, axis=2) - np.min(rgb, axis=2)
    is_bg_cand = (lum > 0.87) & (chroma < 0.09)

    visited = np.zeros((h, w), dtype=bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if is_bg_cand[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if is_bg_cand[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and is_bg_cand[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))

    alpha = np.where(visited, 0.0, 1.0).astype(np.float32)

    # Smooth 1-pixel exterior boundary & suppress white JPEG halo on border outline pixels
    bg_neighbor = np.zeros_like(visited)
    bg_neighbor[1:, :] |= visited[:-1, :]
    bg_neighbor[:-1, :] |= visited[1:, :]
    bg_neighbor[:, 1:] |= visited[:, :-1]
    bg_neighbor[:, :-1] |= visited[:, 1:]

    border_fg = (~visited) & bg_neighbor
    # Dark outline pixels bordering background: soften very bright transition pixels
    edge_soft = np.clip((0.92 - lum) / 0.18, 0.0, 1.0)
    alpha = np.where(border_fg & (lum > 0.72), edge_soft, alpha)

    out = half.copy()
    out[..., 3] = alpha
    # Un-whiten semi-transparent border pixels toward the dark outline hue
    halo_mask = border_fg & (alpha > 0.01) & (lum > 0.55)
    out[halo_mask, :3] *= 0.35
    return out


def tight_bbox(arr: np.ndarray, thresh: float = 0.05):
    ys, xs = np.where(arr[..., 3] > thresh)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def fit_to_reference(cut: np.ndarray, ref_shape, ref_bbox):
    x0, y0, x1, y1 = tight_bbox(cut, 0.12)
    crop = cut[y0:y1, x0:x1]
    ch, cw, _ = crop.shape

    rx0, ry0, rx1, ry1 = ref_bbox
    ref_h = ry1 - ry0
    ref_w = rx1 - rx0
    ref_cx = 0.5 * (rx0 + rx1)

    # Match reference height, keeping aspect ratio (or slight width clamp to fit 370px)
    scale = ref_h / ch
    target_h = ref_h
    target_w = max(1, int(round(cw * scale)))
    if target_w > ref_shape[1] - 4:
        target_w = ref_shape[1] - 4
        target_h = max(1, int(round(ch * (target_w / cw))))

    resized = resize_bilinear_rgba(crop, target_h, target_w)
    canvas = np.zeros((ref_shape[0], ref_shape[1], 4), dtype=np.float32)

    dx0 = int(round(ref_cx - target_w * 0.5))
    dy0 = ry0
    dx0 = max(0, min(ref_shape[1] - target_w, dx0))
    dy0 = max(0, min(ref_shape[0] - target_h, dy0))
    canvas[dy0 : dy0 + target_h, dx0 : dx0 + target_w] = resized
    print(
        f"[cut] crop={cw}x{ch} -> target={target_w}x{target_h} placed at ({dx0},{dy0}) "
        f"[ref_bbox={ref_bbox}, ref_w={ref_w}, ref_h={ref_h}]"
    )
    return canvas


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ref = load_rgba(REF_PATH)
    ref_bbox = tight_bbox(ref, 0.05)

    raw = load_rgba(RAW_PATH)
    rh, rw, _ = raw.shape
    mid = rw // 2
    front_half = raw[:, :mid]
    back_half = raw[:, mid:]

    front_cut = extract_exterior_mask_cutout(front_half)
    back_cut = extract_exterior_mask_cutout(back_half)

    front_out = fit_to_reference(front_cut, ref.shape, ref_bbox)
    back_out = fit_to_reference(back_cut, ref.shape, ref_bbox)

    save_rgba(front_out, OUT_FRONT)
    save_rgba(back_out, OUT_BACK)
    print(f"[cut] Saved {OUT_FRONT} & {OUT_BACK}")


if __name__ == "__main__":
    main()
