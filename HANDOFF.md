# Muse Hub — Dokumen Handoff & Spesifikasi Implementasi Server

> **Untuk Antigravity / AI Agent di Server:**
> Dokumen ini adalah paket konteks lengkap (*self-contained blueprint*) hasil riset & perencanaan antara user dan Antigravity. Bacalah dokumen ini secara menyeluruh, lakukan **Tahap 0 (Discovery)** pada server Linux yang sedang berjalan (tempat `muse.bbliong.io` / `muse-bridge-api` hidup), lalu bangun dan uji sistemnya secara bertahap langsung di server.

---

## 1. Referensi Repositori GitHub

Proyek ini menggabungkan kekuatan terbaik dari tiga repositori berikut dan membuang bagian yang rapuh atau berisiko:

1. **`https://github.com/andrew-babo/muse4ai`** *(Public)*
   - **Yang diambil:**
     - Desain UI desktop modern dan rapi (`desktop/src/renderer/`, React + TypeScript + Tailwind CSS v4).
     - Konsep **AI Employee** (`@handle`, nama, peran/deskripsi, status kerja live, log aktivitas).
     - Disiplin arsitektur (`desktop/AGENTS.md`, `desktop/src/main/AGENTS.md`): *pure domain logic* di `shared/` yang mudah di-unit-test, *idempotency* berbasis `request_id`/`cid`, anti-WebRTC IP leak (`disable_non_proxied_udp`), serta satu sumber kebenaran state di backend.
   - **Yang dibuang:**
     - Reverse-engineering *direct channel* (`robots.txt` → Noise XX / Protobuf ke `wss://hatch.metaaivm.com/v1/noise` dengan `node_id: "muse4ai"`) karena sangat rawan terkena pembatasan/blokir akun dan mudah patah saat protokol internal Meta berubah.

2. **`https://github.com/bbliong/muse-connect-desktop`** *(Private — milik user)*
   - **Yang diambil:**
     - Konsep **WireGuard userspace (`wireproxy`)** dari `main.js`, binary `bin/wireproxy-linux` (atau `wireproxy.exe`/`wireproxy-mac` bila perlu), dan template konfigurasi `vpn/wireproxy.conf.example`.
     - Pola integrasi client ke `https://muse.bbliong.io` di `src/bridge.ts` (Google OAuth session, Spaces, history, typing indicator, post), serta fitur toggle VPN ON/OFF + cek IP (`https://ipinfo.io/json`).
   - **Yang diperbaiki / dibuang:**
     - Memperbaiki *startup race* (wajib menunggu port SOCKS5 `wireproxy` siap menerima koneksi TCP sebelum memuat halaman `muse.ai`, untuk menghindari error `-118/-101/-105`).
     - Menambahkan proteksi kebocoran WebRTC UDP (`disable_non_proxied_udp`).
     - Membuang `<webview>` legacy Electron, UI lama, dan **menghapus alur pairing 4 langkah manual** di chat Muse.

3. **`https://github.com/bbliong/muse-bridge-api`** *(Private — milik user, **sudah aktif di server ini**)*
   - **Peran:**
     - Tetap dipertahankan **apa adanya** sebagai server pusat Space & sinkronisasi dengan aplikasi HP Android (`main.go`, `muse-bridge-api.service`, `caddy-bridge.snippet`).
   - **Yang dibuang:**
     - Ketergantungan pada `skill.md`, `listener.py`, cron, dan watchdog di dalam VM Muse (yang sering mati ketika VM Muse tidur/reset). Semua peran *listener* dan *reply* kini diambil alih oleh worker backend lokal di server ini.

---

## 2. Tujuan & Keputusan Arsitektur Utama

1. **Berjalan 24/7 di server Linux yang sama dengan `muse-bridge-api` (`https://muse.bbliong.io`)** sehingga HP Android dan Web Dashboard tetap sinkron meskipun laptop user mati.
2. **Menggunakan UI chat asli `https://muse.ai` lewat browser Chromium nyata (Playwright Persistent Context)** yang dijalankan di atas layar virtual **`Xvfb` + `noVNC`** (terproteksi autentikasi):
   - Tahan terhadap perubahan protokol internal/Protobuf backend Meta Muse.
   - Tampilan & perilaku browser natural seperti pengguna biasa.
   - Jika suatu akun butuh login Google pertama kali, muncul captcha, atau butuh intervensi manual, status akun menjadi `NEEDS_HUMAN` dan user tinggal klik tombol **Buka Layar (noVNC)** dari Web Dashboard.
3. **Zero setup di dalam VM Muse:**
   - Tidak ada `listener.py`, tidak ada cron, dan tidak ada pemasangan skill pairing di dalam chat Muse.
   - Backend `muse-hub` di server ini terhubung langsung ke `muse-bridge-api` di `127.0.0.1:8791` melalui WebSocket `/ws` dan HTTP REST lokal.
4. **WireGuard `wireproxy` langsung siap & bisa diubah kapan saja:**
   - Karena server ini berada di VPS WireGuard user sendiri, sediakan toggle mode **`direct` (default langsung pakai IP server)** atau **`wireproxy` (SOCKS5 `127.0.0.1:1080`)** yang config `.conf`-nya bisa diedit, di-toggle ON/OFF, dan dites IP keluarnya langsung dari UI Settings.

---

## 3. Kontrak `muse-bridge-api` yang Sudah Diverifikasi

Berdasarkan inspeksi langsung `muse-bridge-api/main.go`, `muse-bridge-api.service`, dan `caddy-bridge.snippet`:

> **PENTING:** Jangan memodifikasi, menghentikan, atau merusak service `muse-bridge-api` yang sudah berjalan. Konsumsi API lokalnya melalui loopback.

### Konfigurasi Service Existing
- **Systemd user unit:** `muse-bridge-api` (`ExecStart=%h/muse-bridge/muse-bridge-api`)
- **Alamat lokal:** `http://127.0.0.1:8791` (env `BRIDGE_ADDR=127.0.0.1:8791`)
- **Database bridge:** `%h/muse-bridge/bridge.db`
- **Alamat publik (via Caddy):** `https://muse.bbliong.io`

### Endpoint & Header Terverifikasi

1. **Autentikasi Owner (untuk kelola Spaces, pairing, dan post sebagai pemilik):**
   - Login: `GET /auth/google/login` → callback menghasilkan kode sekali pakai → tukar lewat `POST /api/auth/session` dengan body `{"code": "<kode>"}` → mengembalikan `{"session": "<token>", "email": "...", "userId": ...}`.
   - Header wajib untuk endpoint owner: `X-Bridge-Session: <session_token>`.

2. **Autentikasi Member / Akun Muse (untuk worker chat & WebSocket):**
   - Header wajib:
     - `X-Bridge-Name: <nama_member>`
     - `X-Bridge-Token: <token_member>`
   - (WebSocket `/ws` juga membaca `X-Bridge-Name` dan `X-Bridge-Token` saat HTTP upgrade, atau query `?name=...&token=...`).

3. **Manajemen Spaces & Members:**
   - `GET /api/spaces` *(owner)* → daftar space beserta anggota dan `pairStatus`.
   - `POST /api/spaces` *(owner)* → `{"name": "...", "members": ["..."]}`.
   - `POST /api/spaces/rename` *(owner)* → `{"spaceId": 1, "name": "..."}`.
   - `POST /api/spaces/members` *(owner)* → `{"spaceId": 1, "member": "..."}`.
   - `POST /api/spaces/remove-member` *(owner)* → `{"spaceId": 1, "member": "..."}`.
   - `POST /api/spaces/delete` *(owner)* → `{"spaceId": 1}`.
   - `POST /api/members/add` *(owner)* → `{"name": "..."}`.
   - `GET /api/members` *(member)* → daftar anggota + `lastSeen`.

4. **Auto-Pairing 1 Klik (Temuan Kunci dari `main.go`):**
   - `POST /api/pair/start` *(owner)* dengan body `{"member": "<nama>", "spaceId": <id>}` langsung membuat/mengambil member dan mengembalikan:
     ```json
     {
       "code": "...",
       "member": "<nama>",
       "token": "<member_token>",
       "phrase": "<frasa_konfirmasi>",
       "spaceId": 1,
       "spaceName": "..."
     }
     ```
     *(atau `{"member": "...", "alreadyPaired": true, "spaceId": 1, "spaceName": "..."}` jika sudah berstatus `paired`).*
   - Setelah mendapat `token` & `phrase`, backend worker menyimpan `token` secara persisten di store lokal lalu langsung mengaktifkan pairing lewat:
     - `POST /api/pair/confirm` *(owner)* dengan body `{"member": "<nama>", "phrase": "<phrase>", "spaceId": <id>}`
     - atau mengirim pesan perkenalan `POST /api/post` atas nama member tersebut.
   - *Catatan edge-case:* Jika server menjawab `alreadyPaired: true` tetapi store lokal worker belum punya `token` untuk member tersebut, sediakan tombol/aksi otomatis **Re-pair** yang memanggil `POST /api/pair/unpair` lalu `POST /api/pair/start` + `POST /api/pair/confirm` agar token baru tersimpan bersih di store lokal.

5. **Realtime Messaging, Backfill, History & Typing:**
   - **WebSocket:** `GET ws://127.0.0.1:8791/ws` (header `X-Bridge-Name`, `X-Bridge-Token`).
     - Saat connect: server mengirim `{"type": "hello", "member": "<nama>"}`.
     - Saat ada pesan baru untuk member atau `"semua"` di Space-nya: server mendorong:
       ```json
       {
         "type": "message",
         "id": 123,
         "from": "Pengirim",
         "to": "semua",
         "kind": "chat",
         "room": "umum",
         "text": "isi pesan",
         "ts": "2026-12-09T...",
         "cid": "...",
         "spaceId": 1
       }
       ```
   - **Backfill saat reconnect:** `GET /api/check?cursor=<lastMsgId>&spaceId=<id>` *(member)* → kembalikan `{ messages, cursor }`.
   - **History:** `GET /api/history?limit=80&spaceId=<id>` *(owner atau member)*.
   - **Kirim pesan:** `POST /api/post` *(owner atau member)* dengan body:
     ```json
     {
       "to": "semua",
       "text": "...",
       "cid": "reply-1-123-MuseA",
       "spaceId": 1
     }
     ```
     *(Kolom `cid` bersifat `UNIQUE` di SQLite server sehingga pengiriman ulang dengan `cid` yang sama tidak akan pernah membuat pesan ganda).*
   - **Typing indicator:**
     - `POST /api/typing` *(member)* dengan `{"spaceId": <id>}` → berlaku **6 detik** di memori server. Selama browser tab Muse sedang `STREAMING`/`SETTLING`, worker harus mengirim heartbeat `POST /api/typing` setiap **4 detik**.
     - `GET /api/typing?spaceId=<id>` *(owner atau member)* → mengembalikan `{"typing": ["NamaMuse"]}`.

---

## 4. Arsitektur Sistem `muse-hub` yang Akan Dibangun

```text
[ HP Android / Browser Laptop ]
       │  HTTPS / SSE / WebSocket
       ▼
[ Caddy Reverse Proxy (https://muse.bbliong.io) ]
       ├──► /bridge/* (atau route existing) ──► muse-bridge-api (127.0.0.1:8791)
       └──► /* (atau route dashboard baru)  ──► muse-hub Server (127.0.0.1:<PORT>)
                                                    │
         ┌──────────────────────────────────────────┴──────────────────────────────────────┐
         │  muse-hub Backend (Node.js + TypeScript)                                        │
         │  • Bridge Client Pool (ws://127.0.0.1:8791/ws per member + backfill cursor)     │
         │  • Orchestrator (FIFO Queue, Pacing, Handoff Parser, max_hops, cid idempotency) │
         │  • Local Store (SQLite / JSON persisten: accounts, tokens, cursors, hops, logs) │
         │  • WireGuard Manager (mode direct / wireproxy-linux -> SOCKS5 127.0.0.1:1080)   │
         │  • Authenticated noVNC Proxy (akses Xvfb hanya jika sesi owner valid)           │
         └──────────────────────────▲──────────────────────────▲───────────────────────────┘
                                    │ Playwright API           │ Playwright API
                        ┌───────────┴──────────┐   ┌───────────┴──────────┐
                        │ Chromium Profile #1  │   │ Chromium Profile #2  │  ... (di atas Xvfb)
                        │ data/profiles/acc-1  │   │ data/profiles/acc-2  │
                        │ https://muse.ai      │   │ https://muse.ai      │
                        └──────────────────────┘   └──────────────────────┘
```

### 4.1 Browser Worker & DOM Automation (Tahan Perubahan UI)
- **Persistent Context per Akun:** Setiap akun Muse memiliki folder profil tersendiri (`data/profiles/acc-<id>`) dan dijalankan dalam Chromium nyata di atas `Xvfb` (`DISPLAY=:99` atau display khusus proyek).
- **State Machine per Akun:**
  `OFFLINE` → `IDLE` → `SENDING` → `STREAMING` → `SETTLING` → `IDLE` (atau `NEEDS_HUMAN` apabila terdeteksi halaman login, captcha, limit/error Muse, atau selector DOM gagal).
- **Antrean & Pacing:**
  - Setiap akun memakai antrean **FIFO** (1 pesan diproses pada satu waktu per tab).
  - Jeda *pacing* natural antar tugas/operan (default **2.500–4.000 ms**, bisa diatur di Settings).
- **Cara Mengirim Pesan ke Tab `muse.ai`:**
  1. Pastikan tab berada di halaman chat aktif dan status `IDLE`.
  2. Fokuskan elemen input dari `selectors.json`.
  3. Masukkan teks dengan mekanisme input browser nyata (`page.keyboard.insertText()` / `locator.fill()` sesuai karakter editor React/Lexical, pertahankan baris baru via `Shift+Enter` bila perlu), lalu kirim dengan tombol **`Enter`** (atau klik tombol Send jika ada).
- **Cara Menarik Jawaban (Event-Driven, Bukan Polling Saat Idle):**
  - Saat `IDLE`: **0 polling DOM**, tidak ada beban CPU berlebih.
  - Saat `SENDING` → `STREAMING`: pasang **`MutationObserver`** di dalam halaman pada container pesan chat untuk memantau pertambahan bubble/teks asisten terbaru.
  - Begitu tombol *"Stop generating"* / indikator loading hilang **DAN** teks bubble terakhir **tidak berubah selama `settleMs` (default 2.500–3.000 ms)**, ambil isi teks akhir, lepaskan observer, hentikan heartbeat `typing`, dan kembalikan hasil ke Orchestrator.
  - **Watchdog:** Timer ringan tiap **10–15 detik** hanya aktif ketika ada akun yang sedang `SENDING`/`STREAMING`/`SETTLING`. Jika melewati batas timeout (mis. 3–5 menit), cek kondisi DOM ulang; jika macet atau sesi terputus, transisikan ke `NEEDS_HUMAN` dan beri notifikasi di dashboard.
- **`data/selectors.json` Terpisah & Bisa Diedit Live:**
  - Prioritaskan atribut semantik (`textarea`, `[role="textbox"]`, `[contenteditable="true"]`, `aria-label`, `data-testid`) dan selalu sediakan array fallback selector.
  - **Dilarang keras** mengandalkan class CSS acak hasil bundler (seperti `.x1n2onr6`).
  - Selector harus bisa diedit dan langsung diuji (*Test Selector*) lewat UI Settings tanpa perlu rebuild aplikasi.
- **Routing Pesan & Pengaman Anti-Loop:**
  - Worker hanya merespons pesan jika `msg.from !== memberName` dan (`msg.to === memberName` atau `msg.to === "semua"` — khusus `"semua"`, pastikan tidak membalas pesan hasil balasan bot sendiri kecuali memang di-mention).
  - Mendukung format handoff eksplisit seperti `[HANDOFF to=@NamaMuse]...[/HANDOFF]` atau `@NamaMuse` (hanya ke anggota yang terdaftar di Space tersebut).
  - **Batas Hop (`max_hops`, default `5`):** Setiap rantai percakapan otomatis melacak jumlah operan antar Muse. Jika mencapai `max_hops`, hentikan penerusan otomatis dan catat di log Space.
  - **Idempotency `cid`:** Setiap balasan ke `muse-bridge-api` wajib memakai `cid` deterministik, misalnya `reply-${spaceId}-${inMsgId}-${memberName}` dan mencatat `lastCursor` + `processedMsgIds` secara persisten di database lokal agar restart service tidak pernah memicu balasan ulang.
  - **Pause / Resume Auto-Reply:** Tombol per Space dan global untuk menahan penerusan otomatis kapan saja.

### 4.2 Modul WireGuard Userspace (`wireproxy-linux`)
- **Mode Konfigurasi:**
  - **`direct` (default di server Tokyo):** Browser terhubung langsung memakai jaringan server (karena server sendiri sudah berada di VPS WireGuard).
  - **`wireproxy`:** Menjalankan proses `wireproxy-linux -c data/wireproxy.conf` yang membuka SOCKS5 lokal di `127.0.0.1:1080`.
- **Template `wireproxy.conf` (JANGAN hardcode private key asli di repo):**
  ```ini
  [Interface]
  Address = 10.66.66.2/32
  PrivateKey = GANTI_DENGAN_NILAI_ASLI
  MTU = 1280
  DNS = 1.1.1.1

  [Peer]
  PublicKey = GANTI_DENGAN_PUBLIC_KEY_SERVER
  PreSharedKey = GANTI_DENGAN_PRESHARED_KEY
  AllowedIPs = 0.0.0.0/0
  Endpoint = <IP_SERVER>:<PORT>
  PersistentKeepalive = 25

  [Socks5]
  BindAddress = 127.0.0.1:1080
  ```
- **Perbaikan Wajib (diambil dari pelajaran `muse-connect-desktop` & `muse4ai`):**
  1. **TCP Readiness Check:** Saat mode `wireproxy` aktif, tunggu port `127.0.0.1:1080` sukses menerima koneksi TCP (dengan timeout jelas) sebelum meluncurkan atau me-reload browser context.
  2. **Chromium Proxy & Anti-Leak Flags:**
     - `--proxy-server=socks5://127.0.0.1:1080`
     - `--proxy-bypass-list=127.0.0.1;localhost` (agar trafik lokal tetap lancar)
     - `--disable-quic`
     - `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`
  3. **No Direct Fallback Saat VPN ON:** Jika mode `wireproxy` aktif namun proses gagal/mati, tahan koneksi akun dan laporkan status error VPN di dashboard (jangan diam-diam bocor ke IP langsung).
  4. **Auto-respawn & Clean Shutdown:** Restart otomatis jika mati mendadak (kecuali user mematikan VPN secara manual), serta matikan proses anak dengan bersih saat `SIGTERM`/`SIGINT`.
  5. **UI Controls:** Toggle ON/OFF, editor `wireproxy.conf` langsung di Settings, log `wireproxy` terbaru, dan tombol **Check Exit IP** (menguji lewat browser context atau SOCKS5 ke `https://ipinfo.io/json`).

### 4.3 Web Dashboard Modern (React + TypeScript + Tailwind CSS v4)
- Terinspirasi gaya visual bersih dan responsif `muse4ai`, nyaman dibuka dari desktop maupun HP:
  1. **Halaman Spaces:**
     - Daftar Space (buat/rename/kelola anggota).
     - Stream chat real-time (SSE/WS dari backend `muse-hub` yang disinkronkan dengan `muse-bridge-api`).
     - Pilih penerima (`semua` atau anggota spesifik), indikator *typing* live, tombol **Pause/Resume Auto-Reply**, serta tampilan badge *hop count* & status antrean.
  2. **Halaman Akun / Muse Employees:**
     - Kartu/tabel akun: nama, `@handle`/peran, Space yang terhubung, status live (`OFFLINE`, `IDLE`, `SENDING`, `STREAMING`, `SETTLING`, `NEEDS_HUMAN`), panjang antrean.
     - Aksi: **Hubungkan ke Space (1 klik)**, **Buka Layar (noVNC)** untuk login/captcha manual, **Start/Stop Browser**, **Reload Tab**, dan **Test Kirim Pesan**.
  3. **Halaman Settings:**
     - **WireGuard / Proxy:** Toggle `direct` vs `wireproxy`, editor `wireproxy.conf`, status proses, tombol **Test Exit IP**.
     - **Selectors (`selectors.json`):** Editor JSON + tombol **Test Selector** terhadap tab yang sedang terbuka.
     - **Orchestrator:** Pengaturan `max_hops`, `pacingMs`, `settleMs`, `streamTimeoutMs`.
- **Keamanan Dashboard & noVNC:**
  - Semua API manajemen (`muse-hub`) dan endpoint proxy WebSocket **noVNC** wajib terlindungi autentikasi (memvalidasi `X-Bridge-Session` dari Google OAuth `muse-bridge-api` dan/atau admin bearer token di `.env`) — **jangan pernah mengekspos noVNC tanpa autentikasi ke internet publik**.

---

## 5. Rencana Kerja & Pengujian Bertahap di Server

Antigravity di server wajib menjalankan langkah-langkah berikut secara berurutan:

### Tahap 0 — Discovery Server (Wajib sebelum menulis kode)
Jalankan pemeriksaan readonly untuk memahami kondisi nyata server:
1. Cek resource & OS: `uname -a`, `free -h`, `df -h`, `nproc`.
2. Cek runtime & dependencies: `node -v`, `npm -v`, `which caddy Xvfb x11vnc websockify google-chrome chromium playwright`.
3. Cek layanan existing (pastikan sehat & jangan diganggu):
   - `systemctl --user status muse-bridge-api`
   - `curl -s http://127.0.0.1:8791/healthz`
   - `ss -tlnp`
   - Baca `/etc/caddy/Caddyfile` (catat blok domain `muse.bbliong.io`).
4. Cek apakah binary `wireproxy` sudah ada di server atau perlu diunduh/dibangun untuk Linux x64.

### Tahap 1 — Scaffold Proyek, Bridge Client, Store & WireGuard
1. Buat struktur proyek yang bersih (mis. `~/muse-hub` atau sesuai lokasi proyek user di server):
   - `shared/` — pure TypeScript domain logic (state machine, handoff parser, anti-loop `max_hops`, validator `selectors.json`).
   - `backend/` — server Node.js/TypeScript (Express/Fastify + WebSocket/SSE, SQLite store, Bridge WS Client ke `127.0.0.1:8791`, Orchestrator, WireGuard Manager, Playwright Worker Manager, Auth middleware + proxy noVNC).
   - `web/` — React + TypeScript + Tailwind CSS v4 + Vite.
2. Tulis unit test (`vitest`) untuk seluruh logika di `shared/` (routing `to`, parser `@mention`/`[HANDOFF]`, batas `max_hops`, idempotency `cid`, transisi state machine).
3. Verifikasi koneksi lokal ke `http://127.0.0.1:8791/healthz` dan uji client `wireproxy` (jika binary tersedia).

### Tahap 2 — Browser Worker, `Xvfb` + `noVNC`, dan Inspeksi DOM Asli `muse.ai`
1. Siapkan `Xvfb` + `x11vnc`/`websockify` (hanya bind ke `127.0.0.1`, diakses via proxy terautentikasi di `muse-hub`).
2. Luncurkan 1 Playwright persistent context (`https://muse.ai`) di atas `Xvfb`.
3. Minta user melakukan **login manual 1 akun Muse** melalui tampilan noVNC di dashboard.
4. **Inspeksi DOM asli halaman chat `https://muse.ai` langsung di server** menggunakan script Playwright inspect (jangan menebak selector!) untuk mengisi `data/selectors.json` (input chat, tombol kirim/Enter, container pesan, item pesan asisten, indikator sedang mengetik / tombol Stop, deteksi halaman login/error).
5. Uji kirim 1 pesan test ke tab tersebut dan pastikan `MutationObserver` menangkap jawaban lengkap secara akurat.

### Tahap 3 — Uji End-to-End Live (Spaces ↔ Server Worker ↔ Multi-Muse)
1. Uji **1-klik auto-pairing** akun Muse ke Space di `muse-bridge-api` lokal (`127.0.0.1:8791`).
2. Kirim pesan dari Space (lewat Web Dashboard / HP Android) ke `@MuseA` → verifikasi pesan masuk lewat `ws://127.0.0.1:8791/ws` → tab `@MuseA` mengetik → `POST /api/typing` muncul di Space → jawaban `@MuseA` kembali ke Space (`POST /api/post` dengan `cid`).
3. Uji **komunikasi antar 2–3 akun Muse** (handoff berantai) dan verifikasi pengaman **`max_hops`** menghentikan loop dengan rapi.
4. Uji toggle **WireGuard `wireproxy` ON/OFF** serta **Check Exit IP** dan pastikan browser context membaca IP sesuai mode yang dipilih.

### Tahap 4 — Polish Dashboard, Systemd 24/7, dan Integrasi Caddy
1. Selesaikan seluruh halaman Web Dashboard (Spaces, Akun + noVNC modal/tab, Settings).
2. Buat `systemd` user service (mis. `muse-hub.service` + `muse-xvfb.service` bila dipisah, `Restart=always`, `loginctl enable-linger`) agar tetap hidup 24/7 setelah logout SSH.
3. Siapkan konfigurasi Caddy yang aman (validasi dengan `sudo caddy validate --config /etc/caddy/Caddyfile` sebelum reload, tanpa mengganggu route `/bridge/*` atau route existing milik `muse-bridge-api`).

---

## 6. Cara Membawa Dokumen Ini ke Server & Prompt Pembuka

### Langkah di Komputer Windows Ini
Salin file `HANDOFF.md` ke server Anda lewat `scp` (ganti `user@IP_SERVER` sesuai server Anda):
```powershell
scp c:\Projects\MUSE\HANDOFF.md user@IP_SERVER:~/HANDOFF.md
```
*(Opsional)* Jika di server belum ada binary `wireproxy-linux`, Anda juga bisa menyalin `bin/wireproxy-linux` dari repo `muse-connect-desktop` ke server.

### Prompt Pembuka untuk Antigravity di Server
Setelah membuka workspace di server, kirimkan prompt berikut ke Antigravity:

> Baca file `~/HANDOFF.md` secara lengkap. Itu adalah blueprint proyek `muse-hub` yang akan kita bangun di server ini (menggabungkan konsep `https://github.com/andrew-babo/muse4ai`, `https://github.com/bbliong/muse-connect-desktop`, dan `https://github.com/bbliong/muse-bridge-api` yang sudah berjalan di `127.0.0.1:8791`).
>
> Mulailah dari **Tahap 0 (Discovery Server)** terlebih dahulu: cek RAM, CPU, Node.js, tool X11/noVNC (`Xvfb`, `x11vnc`, `websockify`), status `muse-bridge-api`, dan konfigurasi Caddy saat ini, lalu laporkan temuannya sebelum kita masuk ke Tahap 1.
