import sys
from pathlib import Path
import bpy

POC_DIR = Path(__file__).resolve().parent
OUT_DIR = POC_DIR / "out"
FRAMES_DIR = OUT_DIR / "frames"
BLENDER_V4_MP4 = Path(r"C:\Projects\MUSE\blender-studio\poc-bluey\out\bluey_poc_v4_smooth_arm.mp4")
HTML_MP4 = OUT_DIR / "bluey_html_poc.mp4"
COMPARE_MP4 = OUT_DIR / "compare_blender_vs_html.mp4"

FPS = 30
FRAME_COUNT = 300


def setup_video_render(scene, width: int, height: int, out_path: Path, frame_count: int = FRAME_COUNT):
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.frame_start = 1
    scene.frame_end = frame_count
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"

    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    scene.render.filepath = str(out_path)


def get_strips_collection(seq_ed):
    strips = getattr(seq_ed, "strips", None)
    if strips is not None:
        return strips
    return getattr(seq_ed, "sequences")


def encode_html_mp4(frames_dir: Path = FRAMES_DIR, count: int = FRAME_COUNT, out_mp4: Path = HTML_MP4):
    frame_files = sorted(frames_dir.glob("f*.png"))
    if len(frame_files) < count:
        raise RuntimeError(f"Expected {count} frames in {frames_dir}, found {len(frame_files)}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_video_render(scene, 1920, 1080, out_mp4, count)

    seq_ed = scene.sequence_editor_create()
    strips = get_strips_collection(seq_ed)

    strip = strips.new_image(
        name="HTMLFrames",
        filepath=str(frame_files[0]),
        channel=1,
        frame_start=1,
    )
    for f in frame_files[1:count]:
        strip.elements.append(f.name)
    strip.frame_final_duration = count

    bpy.ops.render.render(animation=True)
    print(f"[encode] Wrote {out_mp4}")


def add_label_strip(strips, name: str, text: str, channel: int, loc_x: float, loc_y: float):
    try:
        st = strips.new_effect(
            name=name,
            type="TEXT",
            channel=channel,
            frame_start=1,
            length=FRAME_COUNT,
        )
        st.text = text
        st.font_size = 26
        st.color = (1.0, 1.0, 1.0, 1.0)
        st.use_shadow = True
        st.use_box = True
        st.box_color = (0.07, 0.09, 0.12, 0.78)
        st.location = (loc_x, loc_y)
    except Exception as exc:
        print(f"[compare] Label '{text}' skipped: {exc}")


def encode_compare_mp4():
    if not BLENDER_V4_MP4.exists():
        raise FileNotFoundError(f"Missing Blender v4 MP4: {BLENDER_V4_MP4}")
    if not HTML_MP4.exists():
        raise FileNotFoundError(f"Missing HTML MP4: {HTML_MP4}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_video_render(scene, 1920, 540, COMPARE_MP4)

    seq_ed = scene.sequence_editor_create()
    strips = get_strips_collection(seq_ed)

    left = strips.new_movie(
        name="BlenderV4",
        filepath=str(BLENDER_V4_MP4),
        channel=1,
        frame_start=1,
    )
    # 1280x720 -> 960x540 (scale 0.75) on left half (-480 px)
    left.transform.scale_x = 0.75
    left.transform.scale_y = 0.75
    left.transform.offset_x = -480.0
    left.transform.offset_y = 0.0

    right = strips.new_movie(
        name="HtmlCanvas",
        filepath=str(HTML_MP4),
        channel=2,
        frame_start=1,
    )
    # 1920x1080 -> 960x540 (scale 0.5) on right half (+480 px)
    right.transform.scale_x = 0.5
    right.transform.scale_y = 0.5
    right.transform.offset_x = 480.0
    right.transform.offset_y = 0.0

    add_label_strip(strips, "LabelLeft", "BLENDER v4 (1280x720)", 3, 0.25, 0.08)
    add_label_strip(strips, "LabelRight", "HTML CANVAS 2D (1920x1080)", 4, 0.75, 0.08)

    bpy.ops.render.render(animation=True)
    print(f"[encode] Wrote {COMPARE_MP4}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []

    def get_opt(flag: str, default: str | None = None) -> str | None:
        if flag in argv:
            idx = argv.index(flag)
            if idx + 1 < len(argv):
                return argv[idx + 1]
        return default

    if "--compare" in argv:
        encode_compare_mp4()
    else:
        frames_dir = Path(get_opt("--frames-dir", str(FRAMES_DIR))).resolve()
        count = int(get_opt("--count", str(FRAME_COUNT)))
        out_mp4 = Path(get_opt("--out-mp4", str(HTML_MP4))).resolve()
        out_mp4.parent.mkdir(parents=True, exist_ok=True)
        encode_html_mp4(frames_dir=frames_dir, count=count, out_mp4=out_mp4)


if __name__ == "__main__":
    main()
