# Colab CLI Micro-API Bridge Setup (Server Runbook untuk AGY)

> **Cara Pakai:** Kirimkan isi file ini (atau berikan path file ini) ke agen **Antigravity (AGY)** yang berjalan di server Linux VPS Anda, dengan perintah:
> `"Ikuti dan jalankan seluruh instruksi di COLAB_BRIDGE_SERVER_SETUP.md langkah demi langkah."`

---

## Instruksi Utama untuk AGY di Server

**Peran & Tujuan:**
Kamu adalah agen Antigravity (AGY) yang berjalan langsung di server Linux VPS milik user. Tugasmu adalah memasang `google-colab-cli` resmi dan menjalankan layanan micro-API HTTPS/HTTP bernama `colab-bridge` yang hanya mendengarkan koneksi lewat **interface internal WireGuard (`wg0`)**, tanpa membuka akses SSH ke klien desktop Windows (`Muse Connect Studio`).

**Referensi Resmi:**
- Skill/Tool doc: `https://muse.bbliong.io/skills/tool-google-colab-cli.md`
- Repo resmi: `https://github.com/googlecolab/google-colab-cli`

### Aturan Keamanan Wajib (TIDAK BOLEH DILANGGAR)
1. **JANGAN SENTUH layanan yang sudah berjalan:** Jangan menghentikan, me-restart, atau mengubah `muse-bridge-api` (`127.0.0.1:8791`), konfigurasi **Caddy** untuk `muse.bbliong.io`, maupun konfigurasi server **WireGuard (`wg0`)**.
2. **DILARANG expose ke internet publik (`0.0.0.0`):** Port `8795` hanya boleh di-bind ke IPv4 internal WireGuard (`wg0`, misalnya `10.x.x.1`), **bukan** `0.0.0.0` atau IP publik VPS.
3. **DILARANG eksekusi shell Linux bebas:** Layanan `colab_bridge.py` **wajib** memakai `shell=False` dengan array argumen tetap ke binary `colab` dan allowlist GPU yang ketat. Tidak boleh ada endpoint untuk menjalankan arbitrary bash/shell command.
4. **Jalankan sebagai user non-root:** Gunakan `systemd --user` (`colab-bridge.service`), pola yang konsisten dengan `muse-bridge-api`.
5. **Jangan lewati login OAuth secara paksa:** Jika `google-colab-cli` belum login ke akun Google user, **berhenti sejenak** pada langkah auth dan tampilkan perintah/URL login agar user bisa menyelesaikannya sendiri.

---

## Step 1 — Cek & Pasang `google-colab-cli`

1. Periksa apakah `uv` dan `colab` sudah terpasang:
   ```bash
   which uv colab || true
   ls -la ~/.local/bin/colab 2>/dev/null || true
   ```
2. Jika `colab` belum ada, pasang memakai `uv` (disarankan), atau fallback `pip`:
   ```bash
   if command -v uv >/dev/null 2>&1; then
     uv tool install google-colab-cli
   else
     python3 -m pip install --user google-colab-cli
   fi
   ```
   Pastikan `~/.local/bin` masuk ke `PATH`:
   ```bash
   export PATH="$HOME/.local/bin:$PATH"
   ```
3. Verifikasi flag versi terpasang:
   ```bash
   colab --help
   colab run --help
   ```
   Catat lokasi binary aktual dengan `command -v colab`.
4. Cek status login & sesi Colab saat ini:
   ```bash
   colab status || true
   colab sessions || true
   ```
   * **Jika belum login / butuh OAuth:** Hentikan setup sementara, beritahu user perintah/tautan login Google Colab CLI yang muncul, dan minta user konfirmasi setelah login selesai sebelum lanjut ke uji `colab run`. (Kamu tetap boleh menyiapkan file `colab_bridge.py` dan unit systemd terlebih dahulu sambil menunggu login jika perlu.)

---

## Step 2 — Deteksi IP Internal WireGuard & Atur Firewall

1. Deteksi interface dan IPv4 internal WireGuard (biasanya `wg0`):
   ```bash
   ip -4 addr show wg0 || ip -4 addr
   sudo wg show 2>/dev/null || true
   ```
   Ambil alamat IPv4 tanpa subnet mask (contoh: jika `inet 10.66.66.1/24`, maka `WG0_IP=10.66.66.1`).
   * **Jika interface WireGuard bernama lain atau tidak ditemukan:** Laporkan daftar interface dari `ip -4 addr` ke user dan minta konfirmasi sebelum bind ke IP lain.
2. Periksa firewall lokal (`ufw`, `nftables`, atau `iptables`):
   ```bash
   sudo ufw status 2>/dev/null || true
   ```
   * Jika **UFW aktif**, izinkan port `8795/tcp` **HANYA** dari interface `wg0`:
     ```bash
     sudo ufw allow in on wg0 to any port 8795 proto tcp comment "colab-bridge via WireGuard only"
     ```
   * **JANGAN** pernah menjalankan `ufw allow 8795` secara global tanpa `in on wg0`.
   * Pastikan port `8795` tidak bentrok dengan service lain:
     ```bash
     ss -tlnp | grep 8795 || echo "Port 8795 bebas"
     ```

---

## Step 3 — Buat Service `~/colab-bridge/colab_bridge.py`

Buat direktori dan file `~/colab-bridge/colab_bridge.py` memakai **Python 3 standard library saja** (tanpa dependensi eksternal) sesuai kontrak API berikut:

```bash
mkdir -p ~/colab-bridge
chmod 700 ~/colab-bridge
```

Tulis file `~/colab-bridge/colab_bridge.py` persis dengan isi di bawah ini:

```python
#!/usr/bin/env python3
"""
Muse Connect Studio — Colab CLI Micro-API Bridge (Opsi 1)
Berjalan hanya di IP internal WireGuard (atau 127.0.0.1 di balik Caddy) dengan Bearer Token.
Tidak menyediakan eksekusi shell Linux; hanya memanggil binary `colab` dengan argumen tervalidasi.
"""

from __future__ import annotations

import base64
import hmac
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

ALLOWED_GPUS = {"", "CPU", "T4", "L4", "A100", "H100", "G4"}
MAX_JOB_HISTORY = 50
MAX_ARTIFACT_BYTES = 20 * 1024 * 1024  # 20 MB per file
MAX_ARTIFACTS_PER_JOB = 5

BIND_HOST = os.environ.get("BIND_HOST", "").strip()
BIND_PORT = int(os.environ.get("BIND_PORT", "8795"))
BRIDGE_TOKEN = os.environ.get("BRIDGE_TOKEN", "").strip()
ALLOW_ALL_INTERFACES = os.environ.get("ALLOW_ALL_INTERFACES", "0") == "1"
MAX_CONCURRENT_JOBS = max(1, int(os.environ.get("MAX_CONCURRENT_JOBS", "2")))
MAX_CODE_BYTES = max(1024, int(os.environ.get("MAX_CODE_BYTES", "524288")))  # 512 KB
DEFAULT_TIMEOUT_SEC = max(10, int(os.environ.get("DEFAULT_TIMEOUT_SEC", "300")))
MAX_TIMEOUT_SEC = max(60, int(os.environ.get("MAX_TIMEOUT_SEC", "1800")))


def resolve_colab_bin() -> str:
    env_bin = os.environ.get("COLAB_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return env_bin
    found = shutil.which("colab")
    if found:
        return found
    local_bin = Path.home() / ".local" / "bin" / "colab"
    if local_bin.is_file():
        return str(local_bin)
    return "colab"


COLAB_BIN = resolve_colab_bin()

if not BIND_HOST:
    print("ERROR: BIND_HOST wajib diisi (gunakan IP internal wg0, misal 10.66.66.1).", file=sys.stderr)
    sys.exit(1)

if BIND_HOST in {"0.0.0.0", "::"} and not ALLOW_ALL_INTERFACES:
    print(
        "ERROR: BIND_HOST=0.0.0.0 ditolak demi keamanan. Bind ke IP wg0 atau 127.0.0.1.",
        file=sys.stderr,
    )
    sys.exit(1)

if len(BRIDGE_TOKEN) < 24:
    print("ERROR: BRIDGE_TOKEN wajib diisi minimal 24 karakter.", file=sys.stderr)
    sys.exit(1)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


JOBS_LOCK = threading.Lock()
JOBS: dict[str, dict[str, Any]] = {}
JOB_ORDER: list[str] = []
JOB_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_JOBS)


def _prune_jobs_locked() -> None:
    while len(JOB_ORDER) > MAX_JOB_HISTORY:
        oldest_id = JOB_ORDER.pop(0)
        old = JOBS.pop(oldest_id, None)
        if old and old.get("_tmpDir"):
            shutil.rmtree(old["_tmpDir"], ignore_errors=True)


def _public_job(job: dict[str, Any], include_artifacts: bool = True) -> dict[str, Any]:
    out = {k: v for k, v in job.items() if not k.startswith("_")}
    if not include_artifacts:
        out["artifactCount"] = len(out.get("artifacts") or [])
        out.pop("artifacts", None)
    return out


def _detect_artifact_kind(mime: str, file_name: str) -> str:
    ext = Path(file_name).suffix.lower()
    if mime.startswith("image/") or ext in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
        return "image"
    if mime.startswith("video/") or ext in {".mp4", ".webm", ".mov", ".mkv"}:
        return "video"
    return "file"


def _collect_artifacts(job_dir: Path) -> list[dict[str, str]]:
    artifacts: list[dict[str, str]] = []
    if not job_dir.is_dir():
        return artifacts
    for entry in sorted(job_dir.rglob("*")):
        if len(artifacts) >= MAX_ARTIFACTS_PER_JOB:
            break
        if not entry.is_file():
            continue
        rel_name = entry.relative_to(job_dir).as_posix()
        if rel_name == "script.py" or rel_name.startswith("__pycache__/"):
            continue
        try:
            size = entry.stat().st_size
            if size <= 0 or size > MAX_ARTIFACT_BYTES:
                continue
            raw = entry.read_bytes()
            mime = mimetypes.guess_type(entry.name)[0] or "application/octet-stream"
            artifacts.append(
                {
                    "fileName": entry.name,
                    "mime": mime,
                    "kind": _detect_artifact_kind(mime, entry.name),
                    "base64": base64.b64encode(raw).decode("ascii"),
                }
            )
        except Exception:
            continue
    return artifacts


def _run_colab_job(job_id: str, code: str, gpu: str, mode: str, timeout_sec: int) -> None:
    job_dir = Path(tempfile.mkdtemp(prefix=f"colab-{job_id}-"))
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            shutil.rmtree(job_dir, ignore_errors=True)
            return
        job["_tmpDir"] = str(job_dir)

    acquired = False
    try:
        JOB_SEMAPHORE.acquire()
        acquired = True
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["status"] = "running"
            job["startedAt"] = utc_now()

        if mode == "exec":
            cmd = [COLAB_BIN, "exec"]
            proc = subprocess.run(
                cmd,
                input=code,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
                cwd=str(job_dir),
                shell=False,
            )
        else:
            script_path = job_dir / "script.py"
            script_path.write_text(code, encoding="utf-8")
            cmd = [COLAB_BIN, "run"]
            if gpu and gpu != "CPU":
                cmd.extend(["--gpu", gpu])
            cmd.append(str(script_path))
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
                cwd=str(job_dir),
                shell=False,
            )

        artifacts = _collect_artifacts(job_dir)
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["exitCode"] = proc.returncode
            job["stdout"] = (proc.stdout or "")[-128_000:]
            job["stderr"] = (proc.stderr or "")[-64_000:]
            job["artifacts"] = artifacts
            job["status"] = "done" if proc.returncode == 0 else "failed"
            if proc.returncode != 0:
                job["error"] = f"colab {mode} keluar dengan kode {proc.returncode}"
            job["completedAt"] = utc_now()
    except subprocess.TimeoutExpired as exc:
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["status"] = "failed"
            job["exitCode"] = -1
            job["stdout"] = (exc.stdout or "")[-128_000:] if isinstance(exc.stdout, str) else ""
            job["stderr"] = (exc.stderr or "")[-64_000:] if isinstance(exc.stderr, str) else ""
            job["error"] = f"Timeout setelah {timeout_sec} detik"
            job["completedAt"] = utc_now()
    except Exception as exc:
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["status"] = "failed"
            job["exitCode"] = -1
            job["error"] = str(exc)
            job["completedAt"] = utc_now()
    finally:
        if acquired:
            JOB_SEMAPHORE.release()
        shutil.rmtree(job_dir, ignore_errors=True)
        with JOBS_LOCK:
            if job_id in JOBS:
                JOBS[job_id].pop("_tmpDir", None)


def _run_simple_colab(args: list[str], timeout: int = 45) -> tuple[int, str, str]:
    proc = subprocess.run(
        [COLAB_BIN, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        shell=False,
    )
    return proc.returncode, (proc.stdout or "").strip(), (proc.stderr or "").strip()


class ColabBridgeHandler(BaseHTTPRequestHandler):
    server_version = "ColabBridge/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        msg = format % args
        print(f"[{utc_now()}] {self.address_string()} {msg}", flush=True)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _is_authorized(self) -> bool:
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return False
        token = auth[7:].strip()
        if not token:
            return False
        return hmac.compare_digest(token.encode("utf-8"), BRIDGE_TOKEN.encode("utf-8"))

    def _read_json_body(self) -> dict[str, Any] | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid Content-Length"})
            return None
        if length <= 0 or length > MAX_CODE_BYTES + 65_536:
            self._send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {"ok": False, "error": "Ukuran payload melebihi batas atau kosong"},
            )
            return None
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Body bukan JSON valid"})
            return None
        if not isinstance(parsed, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "JSON harus berupa object"})
            return None
        return parsed

    def do_GET(self) -> None:
        if not self._is_authorized():
            self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Unauthorized"})
            return

        path = urlparse(self.path).path.rstrip("/") or "/"

        if path == "/health":
            colab_exists = bool(shutil.which(COLAB_BIN) or Path(COLAB_BIN).is_file())
            ver_out = ""
            sessions_out = ""
            if colab_exists:
                try:
                    _, v_out, v_err = _run_simple_colab(["--version"], timeout=10)
                    ver_out = v_out or v_err
                except Exception as exc:
                    ver_out = f"error: {exc}"
                try:
                    _, s_out, s_err = _run_simple_colab(["sessions"], timeout=15)
                    sessions_out = s_out or s_err
                except Exception as exc:
                    sessions_out = f"error: {exc}"
            with JOBS_LOCK:
                active = sum(1 for j in JOBS.values() if j["status"] in {"queued", "running"})
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": colab_exists,
                    "colabBin": COLAB_BIN,
                    "colabVersion": ver_out,
                    "sessionsRaw": sessions_out,
                    "activeJobs": active,
                    "bindHost": BIND_HOST,
                    "bindPort": BIND_PORT,
                },
            )
            return

        if path == "/jobs":
            with JOBS_LOCK:
                recent = [_public_job(JOBS[jid], include_artifacts=False) for jid in reversed(JOB_ORDER[-30:])]
            self._send_json(HTTPStatus.OK, {"ok": True, "jobs": recent})
            return

        if path.startswith("/jobs/"):
            job_id = path[len("/jobs/") :]
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                snapshot = _public_job(job, include_artifacts=True) if job else None
            if not snapshot:
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Job tidak ditemukan"})
                return
            self._send_json(HTTPStatus.OK, {"ok": True, "job": snapshot})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Endpoint tidak ditemukan"})

    def do_POST(self) -> None:
        if not self._is_authorized():
            self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Unauthorized"})
            return

        path = urlparse(self.path).path.rstrip("/") or "/"

        if path == "/run":
            body = self._read_json_body()
            if body is None:
                return
            code = body.get("code")
            if not isinstance(code, str) or not code.strip():
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Field 'code' wajib berupa string"})
                return
            if len(code.encode("utf-8")) > MAX_CODE_BYTES:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"ok": False, "error": "Script terlalu besar"})
                return

            gpu = str(body.get("gpu") or "").strip().upper()
            if gpu not in ALLOWED_GPUS:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": f"GPU tidak diizinkan. Pilihan: {sorted(ALLOWED_GPUS)}"},
                )
                return

            mode = str(body.get("mode") or "run").strip().lower()
            if mode not in {"run", "exec"}:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "mode harus 'run' atau 'exec'"})
                return

            try:
                req_timeout = int(body.get("timeoutSec") or DEFAULT_TIMEOUT_SEC)
            except (TypeError, ValueError):
                req_timeout = DEFAULT_TIMEOUT_SEC
            timeout_sec = max(10, min(MAX_TIMEOUT_SEC, req_timeout))

            job_id = f"cb-{uuid.uuid4().hex[:10]}"
            job_record: dict[str, Any] = {
                "id": job_id,
                "status": "queued",
                "gpu": gpu or "CPU",
                "mode": mode,
                "exitCode": None,
                "stdout": "",
                "stderr": "",
                "error": None,
                "artifacts": [],
                "createdAt": utc_now(),
                "startedAt": None,
                "completedAt": None,
            }
            with JOBS_LOCK:
                JOBS[job_id] = job_record
                JOB_ORDER.append(job_id)
                _prune_jobs_locked()

            t = threading.Thread(
                target=_run_colab_job,
                args=(job_id, code, gpu, mode, timeout_sec),
                daemon=True,
            )
            t.start()

            self._send_json(
                HTTPStatus.ACCEPTED,
                {
                    "ok": True,
                    "job": {
                        "id": job_id,
                        "status": "queued",
                        "gpu": gpu or "CPU",
                        "mode": mode,
                        "createdAt": job_record["createdAt"],
                    },
                },
            )
            return

        if path == "/new":
            body = self._read_json_body() if self.headers.get("Content-Length") else {}
            if body is None:
                return
            gpu = str(body.get("gpu") or "").strip().upper()
            if gpu not in ALLOWED_GPUS:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": f"GPU tidak diizinkan. Pilihan: {sorted(ALLOWED_GPUS)}"},
                )
                return
            args = ["new"]
            if gpu and gpu != "CPU":
                args.extend(["--gpu", gpu])
            if body.get("highMem") is True:
                args.append("--high-mem")
            try:
                rc, out, err = _run_simple_colab(args, timeout=90)
                self._send_json(
                    HTTPStatus.OK if rc == 0 else HTTPStatus.BAD_GATEWAY,
                    {"ok": rc == 0, "exitCode": rc, "stdout": out, "stderr": err},
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": str(exc)})
            return

        if path == "/stop":
            try:
                rc, out, err = _run_simple_colab(["stop"], timeout=45)
                self._send_json(
                    HTTPStatus.OK if rc == 0 else HTTPStatus.BAD_GATEWAY,
                    {"ok": rc == 0, "exitCode": rc, "stdout": out, "stderr": err},
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": str(exc)})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Endpoint tidak ditemukan"})


def main() -> None:
    server = ThreadingHTTPServer((BIND_HOST, BIND_PORT), ColabBridgeHandler)
    print(
        f"colab-bridge listening on http://{BIND_HOST}:{BIND_PORT} (colab={COLAB_BIN})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
```

Beri permission eksekusi dan uji sintaks Python-nya:
```bash
chmod 700 ~/colab-bridge/colab_bridge.py
python3 -m py_compile ~/colab-bridge/colab_bridge.py
```

---

## Step 4 — Konfigurasi Token & `systemd --user` Service

1. Buat direktori konfigurasi dan generate `BRIDGE_TOKEN` acak 32-byte (hex):
   ```bash
   mkdir -p ~/.config/colab-bridge ~/.config/systemd/user
   WG0_IP=$(ip -4 -o addr show wg0 | awk '{print $4}' | cut -d/ -f1 | head -n1)
   BRIDGE_TOKEN=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
   COLAB_BIN=$(command -v colab || echo "$HOME/.local/bin/colab")

   cat > ~/.config/colab-bridge/env <<EOF
   BIND_HOST=${WG0_IP}
   BIND_PORT=8795
   BRIDGE_TOKEN=${BRIDGE_TOKEN}
   COLAB_BIN=${COLAB_BIN}
   MAX_CONCURRENT_JOBS=2
   DEFAULT_TIMEOUT_SEC=300
   MAX_TIMEOUT_SEC=1800
   EOF
   chmod 600 ~/.config/colab-bridge/env
   ```
   *(Pastikan `WG0_IP` tidak kosong sebelum menulis file `env`.)*

2. Buat unit systemd user `~/.config/systemd/user/colab-bridge.service`:
   ```ini
   [Unit]
   Description=Colab CLI Micro-API Bridge (WireGuard internal only)
   After=network-online.target

   [Service]
   Type=simple
   EnvironmentFile=%h/.config/colab-bridge/env
   Environment="PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin"
   WorkingDirectory=%h/colab-bridge
   ExecStart=/usr/bin/python3 %h/colab-bridge/colab_bridge.py
   Restart=on-failure
   RestartSec=3
   NoNewPrivileges=true
   PrivateTmp=true

   [Install]
   WantedBy=default.target
   ```

3. Aktifkan dan jalankan service:
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now colab-bridge.service
   systemctl --user status colab-bridge.service --no-pager
   ```
   *(Pastikan `loginctl enable-linger $USER` juga aktif agar service user tetap hidup walau tidak ada sesi SSH; cek dengan `loginctl show-user "$USER" -p Linger`.)*

---

## Step 5 — Verifikasi Wajib

Jalankan seluruh pengecekan ini dan pastikan semuanya sesuai:

1. **Binding Address Check (HARUS hanya IP `wg0`, BUKAN `0.0.0.0`):**
   ```bash
   ss -tlnp | grep 8795
   ```
   Hasil wajib menunjukkan `<WG0_IP>:8795`.

2. **Auth Check (Request tanpa token HARUS ditolak dengan `401`):**
   ```bash
   source ~/.config/colab-bridge/env
   curl -s -o /dev/null -w "%{http_code}\n" "http://${BIND_HOST}:${BIND_PORT}/health"
   ```
   Output wajib `401`.

3. **Health Check dengan Bearer Token (HARUS `200` + `"ok": true`):**
   ```bash
   curl -s -w "\nHTTP_CODE:%{http_code}\n" \
     -H "Authorization: Bearer ${BRIDGE_TOKEN}" \
     "http://${BIND_HOST}:${BIND_PORT}/health"
   ```

4. **Pastikan Layanan Existing `muse-bridge-api` Tetap Aman:**
   ```bash
   systemctl --user is-active muse-bridge-api.service || true
   curl -s -o /dev/null -w "muse-bridge-api HTTP:%{http_code}\n" http://127.0.0.1:8791/api/health || true
   ```

5. **Smoke Test Eksekusi Colab (hanya jika `colab` sudah login Google OAuth):**
   ```bash
   JOB_JSON=$(curl -s -X POST "http://${BIND_HOST}:${BIND_PORT}/run" \
     -H "Authorization: Bearer ${BRIDGE_TOKEN}" \
     -H "Content-Type: application/json" \
     -d '{"code":"print(\"colab bridge ok\")","gpu":"CPU"}')
   echo "$JOB_JSON"
   # Ambil id job lalu polling GET /jobs/<id> sampai status done/failed
   ```

---

## Step 6 — Format Laporan ke User

Setelah semua langkah selesai, tampilkan ringkasan rapi kepada user dalam format berikut agar mudah disalin ke **Muse Connect Studio** di Windows:

```text
=== COLAB BRIDGE SIAP ===
COLAB_BRIDGE_URL   : http://<WG0_IP>:8795
COLAB_BRIDGE_TOKEN : <BRIDGE_TOKEN>  (RAHASIA - jangan dibagikan)
COLAB_LOGIN_STATUS : <Sudah login / Menunggu OAuth>
BIND_CHECK         : <output ss -tlnp | grep 8795>
HEALTH_CHECK       : <HTTP 200 ok=true / detail>
MUSE_BRIDGE_API    : <active / unaffected>
```

---

## Catatan Opsional — Jika Suatu Saat Ingin Pakai HTTPS Caddy (Tanpa WireGuard)

Jika suatu hari klien perlu mengakses bridge dari luar jaringan WireGuard:
1. Ubah `BIND_HOST=127.0.0.1` di `~/.config/colab-bridge/env`, lalu `systemctl --user restart colab-bridge.service`.
2. Tambahkan blok terpisah di Caddy (misal subdomain `colab.bbliong.io` → `reverse_proxy 127.0.0.1:8795`) **tanpa mengubah** blok virtual host `muse.bbliong.io`.
