# Studio Blender 5.3.1 — Template Produksi Animasi 2D Gaya Bluey (Standar POC v4)

Template ini adalah standar baku studio setelah **POC v4 (`bluey_poc_v4_smooth_arm.mp4`)** lolos QA.
- **Pembuat Aset Sheet & BG (`@Miso`):** Menghasilkan gambar modular lewat **Google Gemini App** (`03-Illustrations/`).
- **Pembuat Rig & Kode Animasi (`@Curry`):** Menyalin & menyesuaikan template ini per karakter/shot (`04-Blender/`).
- **Render Runner (`@AGY`):** Hanya menjalankan perintah Blender 5.3.1 di Windows (RTX 3050 Ti) → mengirim hasil QA/MP4 ke `05-Renders/`.

---

## 1. Spesifikasi Wajib Character Sheet (Google Gemini App — `@Miso`)
1. Rasio 16:9, latar **putih murni polos `#FFFFFF`** (tanpa bayangan jatuh, tanpa tekstur kertas, tanpa garis grid, tanpa teks/label/panah).
2. Tepat **6 komponen terpisah** dengan jarak antar-komponen lega:
   - `torso`: badan + kepala utuh (3/4 view, senyum netral, mata terbuka penuh), **TANPA lengan, TANPA kaki, TANPA ekor**.
   - `arm_near` (atas, warna lebih cerah) & `arm_far` (bawah, sedikit lebih gelap): **2 lengan horizontal lurus**, bahu di kiri, tangan di kanan.
   - `leg_near` (kiri, lebih cerah) & `leg_far` (kanan, sedikit lebih gelap): **2 kaki vertikal lurus**, pinggul di atas, telapak di bawah.
   - `tail` (paling kanan): **1 ekor horizontal lurus**, pangkal di kiri, ujung di kanan.

---

## 2. Perintah Eksekusi Standar untuk `@AGY` (Windows Blender 5.3.1)

### Langkah A — Potong Sprite & Buat Contact Sheet
```powershell
"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python "C:\Projects\MUSE\blender-studio\templates\prepare_puppet_sprites.py" -- --sheet "<path_sheet_miso>" --out "<dir_sprites>"
```
Output: 13 PNG transparan (termasuk `arm_near_open.png` & 7 ekspresi wajah), `contact_sheet_sprites.png`, dan `sprites_meta.json`.

### Langkah B — Render Keyframe QA (`--qa-only`)
```powershell
"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python "<path_build_shot_XX.py>" -- --sprites "<dir_sprites>" --bg "<path_bg_16x9>" --out "<dir_renders>" --qa-only
```
Kirim `contact_sheet_sprites.png` + `qa_f*.png` ke `@Tori Kara` untuk QA visual.

### Langkah C — Render Final MP4 (HANYA setelah `@Tori Kara` menyatakan `SHIP`)
```powershell
"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python "<path_build_shot_XX.py>" -- --sprites "<dir_sprites>" --bg "<path_bg_16x9>" --out "<dir_renders>" --mp4-name "<proyek>_shot01_final.mp4"
```

---

## 3. Aturan Teknis Blender 5.3.1 (Wajib Dipatuhi `@Curry`)
- Python bawaan Blender 5.3.1 hanya punya `bpy`, `bmesh`, `mathutils`, `numpy`, stdlib (**TIDAK** ada `PIL`/`scipy`).
- Render engine: `BLENDER_EEVEE`, `view_transform = "Standard"`, `look = "None"`.
- Blender 5.3 API: gunakan `img.media_type = "IMAGE"` / `"VIDEO"`, dan iterasi fcurves lewat `act.layers -> strip.channelbag(slot).fcurves` (bukan `act.fcurves`).
- Transparansi layer 2D: `surface_render_method = "BLENDED"` + `use_transparency_overlap = True`, bedakan `obj.location.y` tiap part (`BG 3.0 → Shadow 0.6 → FX 0.42 → Tail 0.36 → LegFar 0.28 → ArmFar 0.20 → LegNear 0.12 → 7 Torso 0.00 → ArmNear -0.10`), biarkan vertex lokal `y = 0`.
- Rigging 2D: `b.align_roll(Vector((0, 1, 0)))`; translasi vertikal `+Z` via `pb.location = Vector((-world_dx, world_dz, 0.0))`; aktifkan `mod.use_deform_preserve_volume = True` (`blend_half = 0.28` pada lengan `40x10`).
- Gerak kartun natural: `C2` quintic (`smootherstep`) **Hold + Snappy Action**, badan *counter-balance* berlawanan arah lengan, *head tilt* terpisah per frasa, *forearm/wrist velocity drag*, kaki kokoh menapak, ekspresi `CONSTANT`.
