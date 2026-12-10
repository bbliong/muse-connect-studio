import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import path from "node:path";
import { promisify } from "node:util";
import type {
  ColabBridgeStatus,
  ColabGpuTier,
  GpuJob,
  GpuJobKind,
  GpuJobOrigin,
  GpuLocalInfo,
  GpuWorker,
} from "../shared/types";
import type { LibraryManager } from "./libraryManager";
import type { AppStore } from "./store";

const execFileAsync = promisify(execFile);

export type VpnFetchFn = (
  profileId: string | "direct",
  url: string,
  init: RequestInit,
) => Promise<Response>;

interface PollWaiter {
  workerId: string;
  resolve: (job: GpuJob | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ColabBridgeArtifact {
  fileName?: string;
  mime?: string;
  kind?: "image" | "video" | "file";
  base64: string;
}

interface ColabBridgeRemoteJob {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  gpu?: string;
  mode?: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string | null;
  artifacts?: ColabBridgeArtifact[];
  createdAt?: string;
  startedAt?: string | null;
  completedAt?: string | null;
}

export class GpuManager extends EventEmitter {
  private localInfo: GpuLocalInfo | null = null;
  private colabBridgeStatus: ColabBridgeStatus | null = null;
  private workers = new Map<string, GpuWorker>();
  private pollWaiters: PollWaiter[] = [];

  constructor(
    private readonly store: AppStore,
    private readonly library: LibraryManager,
    private readonly onGpuChange: () => void,
    private readonly onLog: (level: "info" | "warn" | "error", source: string, message: string) => void,
    private readonly onLibraryChange?: () => void,
    private readonly fetchWithVpn: VpnFetchFn = (_profileId, url, init) => fetch(url, init),
  ) {
    super();
  }

  getLocalInfo(): GpuLocalInfo | null {
    return this.localInfo;
  }

  getColabBridgeStatus(): ColabBridgeStatus | null {
    return this.colabBridgeStatus;
  }

  listWorkers(): GpuWorker[] {
    const now = Date.now();
    const out: GpuWorker[] = [];
    for (const w of this.workers.values()) {
      const age = now - Date.parse(w.lastHeartbeatAt);
      const status = age > 45_000 ? "offline" : w.status;
      out.push({ ...w, status });
    }
    return out;
  }

  listJobs(): GpuJob[] {
    return this.store.getGpuJobs();
  }

  async detectLocalGpu(): Promise<GpuLocalInfo> {
    const settings = this.store.getSettings().gpu;
    let detected = false;
    let name = "Tidak terdeteksi";
    let vramTotalMb: number | undefined;
    let vramUsedMb: number | undefined;
    let tempC: number | undefined;
    let driver: string | undefined;

    try {
      const { stdout } = await execFileAsync(
        "nvidia-smi",
        [
          "--query-gpu=name,memory.total,memory.used,temperature.gpu,driver_version",
          "--format=csv,noheader,nounits",
        ],
        { timeout: 4000, windowsHide: true },
      );
      const firstLine = stdout.trim().split(/\r?\n/)[0];
      if (firstLine) {
        const parts = firstLine.split(",").map((s) => s.trim());
        detected = true;
        name = parts[0] || "NVIDIA GPU";
        vramTotalMb = Number(parts[1]) || undefined;
        vramUsedMb = Number(parts[2]) || undefined;
        tempC = Number(parts[3]) || undefined;
        driver = parts[4] || undefined;
      }
    } catch {
      if (process.platform === "win32") {
        try {
          const { stdout } = await execFileAsync(
            "powershell.exe",
            [
              "-NoProfile",
              "-Command",
              "Get-CimInstance Win32_VideoController | Select-Object -First 1 Name, AdapterRAM | ConvertTo-Json -Compress",
            ],
            { timeout: 4000, windowsHide: true },
          );
          const parsed = JSON.parse(stdout.trim()) as { Name?: string; AdapterRAM?: number };
          if (parsed?.Name) {
            detected = true;
            name = parsed.Name;
            if (parsed.AdapterRAM && parsed.AdapterRAM > 0) {
              vramTotalMb = Math.round(parsed.AdapterRAM / (1024 * 1024));
            }
          }
        } catch {
          /* ignore */
        }
      }
    }

    const [ollama, comfyOk, ffmpegOk] = await Promise.all([
      this.probeOllama(settings.ollamaUrl),
      this.probeComfy(settings.comfyUrl),
      this.probeFfmpeg(),
    ]);

    this.localInfo = {
      detected,
      name,
      vramTotalMb,
      vramUsedMb,
      tempC,
      driver,
      ollamaOk: ollama.ok,
      ollamaModels: ollama.models,
      comfyOk,
      ffmpegOk,
      checkedAt: new Date().toISOString(),
    };
    this.onGpuChange();
    return this.localInfo;
  }

  private async probeOllama(baseUrl: string): Promise<{ ok: boolean; models: string[] }> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      try {
        const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/tags`, { signal: ctrl.signal });
        if (!res.ok) return { ok: false, models: [] };
        const data = (await res.json()) as { models?: Array<{ name?: string }> };
        const models = (data.models ?? []).map((m) => m.name || "").filter(Boolean);
        return { ok: true, models };
      } finally {
        clearTimeout(t);
      }
    } catch {
      return { ok: false, models: [] };
    }
  }

  private async probeComfy(baseUrl: string): Promise<boolean> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      try {
        const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/system_stats`, { signal: ctrl.signal });
        return res.ok;
      } finally {
        clearTimeout(t);
      }
    } catch {
      return false;
    }
  }

  private async probeFfmpeg(): Promise<boolean> {
    try {
      await execFileAsync("ffmpeg", ["-version"], { timeout: 2500, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  // ---- Colab / Remote Worker Relay ----
  registerWorker(input: {
    id?: string;
    name: string;
    kind?: "colab" | "remote";
    gpuName: string;
    vramGb?: number;
    capabilities?: string[];
  }): GpuWorker {
    const id = input.id?.trim() || `wrk-${crypto.randomUUID().slice(0, 8)}`;
    const worker: GpuWorker = {
      id,
      name: input.name.trim() || "Colab Worker",
      kind: input.kind ?? "colab",
      gpuName: input.gpuName.trim() || "Unknown GPU",
      vramGb: input.vramGb,
      status: "online",
      lastHeartbeatAt: new Date().toISOString(),
      capabilities: input.capabilities ?? ["colab_python"],
    };
    this.workers.set(id, worker);
    this.onLog("info", "gpu", `Worker terdaftar: ${worker.name} (${worker.gpuName})`);
    this.onGpuChange();
    return worker;
  }

  heartbeatWorker(workerId: string, status?: "online" | "busy"): GpuWorker | null {
    const w = this.workers.get(workerId);
    if (!w) return null;
    w.lastHeartbeatAt = new Date().toISOString();
    if (status) w.status = status;
    else if (w.status === "offline") w.status = "online";
    this.onGpuChange();
    return w;
  }

  private dispatchJobToWaiters(job: GpuJob): boolean {
    const idx = this.pollWaiters.findIndex(
      (w) => job.workerId === "colab_any" || w.workerId === job.workerId,
    );
    if (idx < 0) return false;
    const waiter = this.pollWaiters.splice(idx, 1)[0];
    clearTimeout(waiter.timer);
    const updated = this.store.updateGpuJob(job.id, {
      status: "running",
      workerId: waiter.workerId,
    });
    const wrk = this.workers.get(waiter.workerId);
    if (wrk) {
      wrk.status = "busy";
      wrk.lastHeartbeatAt = new Date().toISOString();
    }
    this.onGpuChange();
    waiter.resolve(updated);
    return true;
  }

  pollNextJob(workerId: string, timeoutSec = 25): Promise<GpuJob | null> {
    this.heartbeatWorker(workerId, "online");
    const queued = this.store
      .getGpuJobs()
      .filter((j) => j.status === "queued" && (j.workerId === workerId || j.workerId === "colab_any"))
      .pop(); // oldest first

    if (queued) {
      const updated = this.store.updateGpuJob(queued.id, {
        status: "running",
        workerId,
      });
      const wrk = this.workers.get(workerId);
      if (wrk) wrk.status = "busy";
      this.onGpuChange();
      return Promise.resolve(updated);
    }

    const waitMs = Math.max(1000, Math.min(25_000, timeoutSec * 1000));
    return new Promise((resolve) => {
      const waiter: PollWaiter = {
        workerId,
        resolve,
        timer: setTimeout(() => {
          this.pollWaiters = this.pollWaiters.filter((w) => w !== waiter);
          resolve(null);
        }, waitMs),
      };
      this.pollWaiters.push(waiter);
    });
  }

  completeWorkerJob(
    jobId: string,
    body: {
      ok: boolean;
      resultText?: string;
      error?: string;
      artifacts?: Array<{ fileName?: string; mime: string; kind: "image" | "video" | "file"; base64: string }>;
    },
  ): GpuJob | null {
    const job = this.store.getGpuJob(jobId);
    if (!job) return null;

    const itemIds: string[] = [...job.libraryItemIds];
    for (const art of body.artifacts ?? []) {
      try {
        const buf = Buffer.from(art.base64, "base64");
        const ext = (art.fileName?.split(".").pop() || (art.kind === "video" ? "mp4" : "png")).toLowerCase();
        const saved = this.library.saveBufferAsItem({
          prompt: `[GPU:${job.kind}] ${JSON.stringify(job.payload).slice(0, 120)}`,
          kind: art.kind,
          mime: art.mime || "application/octet-stream",
          ext,
          buffer: buf,
        });
        itemIds.push(saved.id);
      } catch {
        /* skip bad artifact */
      }
    }

    const updated = this.store.updateGpuJob(jobId, {
      status: body.ok ? "done" : "failed",
      resultText: body.resultText,
      error: body.error,
      libraryItemIds: itemIds,
      completedAt: new Date().toISOString(),
    });
    const wrk = this.workers.get(job.workerId);
    if (wrk) {
      wrk.status = "online";
      wrk.lastHeartbeatAt = new Date().toISOString();
    }
    this.onLog(
      body.ok ? "info" : "error",
      "gpu",
      `GPU job ${jobId} (${job.kind}) ${body.ok ? "selesai" : "gagal"}`,
    );
    this.onGpuChange();
    if (updated) {
      this.emit("job:completed", updated);
    }
    return updated;
  }

  async submitJob(input: {
    workerId?: string;
    kind: GpuJobKind;
    payload: Record<string, unknown>;
    origin?: GpuJobOrigin;
  }): Promise<GpuJob> {
    const workerId =
      input.workerId ||
      (input.kind === "colab_cli"
        ? "colab_cli"
        : input.kind === "colab_python" || input.kind === "custom"
          ? "colab_any"
          : "local");
    const job: GpuJob = {
      id: `gpu-${crypto.randomUUID().slice(0, 8)}`,
      workerId,
      kind: input.kind,
      payload: input.payload,
      status: "queued",
      origin: input.origin,
      libraryItemIds: [],
      createdAt: new Date().toISOString(),
    };
    this.store.addGpuJob(job);
    this.onGpuChange();

    if (job.kind === "ollama" || job.kind === "comfyui" || job.kind === "ffmpeg") {
      void this.executeLocalJob(job);
    } else if (job.kind === "colab_cli") {
      void this.executeColabCliJob(job);
    } else {
      this.dispatchJobToWaiters(job);
    }

    return this.store.getGpuJob(job.id) ?? job;
  }

  private async executeLocalJob(job: GpuJob): Promise<void> {
    this.store.updateGpuJob(job.id, { status: "running" });
    this.onGpuChange();

    const settings = this.store.getSettings().gpu;
    try {
      if (job.kind === "ollama") {
        const model = String(job.payload.model || this.localInfo?.ollamaModels[0] || "llama3.2");
        const prompt = String(job.payload.prompt || "");
        const res = await fetch(`${settings.ollamaUrl.replace(/\/+$/, "")}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, prompt, stream: false }),
        });
        if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
        const data = (await res.json()) as { response?: string };
        this.store.updateGpuJob(job.id, {
          status: "done",
          resultText: data.response ?? "",
          completedAt: new Date().toISOString(),
        });
      } else if (job.kind === "comfyui") {
        const workflow = job.payload.workflow ?? job.payload;
        const base = settings.comfyUrl.replace(/\/+$/, "");
        const res = await fetch(`${base}/prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: workflow }),
        });
        if (!res.ok) throw new Error(`ComfyUI HTTP ${res.status}`);
        const { prompt_id } = (await res.json()) as { prompt_id?: string };
        if (!prompt_id) throw new Error("ComfyUI tidak mengembalikan prompt_id");

        const itemIds: string[] = [];
        const deadline = Date.now() + 180_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1500));
          const hRes = await fetch(`${base}/history/${encodeURIComponent(prompt_id)}`);
          if (!hRes.ok) continue;
          const hJson = (await hRes.json()) as Record<string, { outputs?: Record<string, { images?: Array<{ filename: string; subfolder: string; type: string }> }> }>;
          const entry = hJson[prompt_id];
          if (!entry?.outputs) continue;
          for (const nodeOut of Object.values(entry.outputs)) {
            for (const img of nodeOut.images ?? []) {
              const viewUrl = `${base}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder || "")}&type=${encodeURIComponent(img.type || "output")}`;
              const imgRes = await fetch(viewUrl);
              if (imgRes.ok) {
                const buf = Buffer.from(await imgRes.arrayBuffer());
                const saved = this.library.saveBufferAsItem({
                  prompt: `[ComfyUI] ${prompt_id}`,
                  kind: "image",
                  mime: "image/png",
                  ext: "png",
                  buffer: buf,
                });
                itemIds.push(saved.id);
              }
            }
          }
          break;
        }
        this.store.updateGpuJob(job.id, {
          status: "done",
          resultText: `ComfyUI selesai (${itemIds.length} gambar tersimpan ke Library).`,
          libraryItemIds: itemIds,
          completedAt: new Date().toISOString(),
        });
      } else if (job.kind === "ffmpeg") {
        const inputId = String(job.payload.libraryItemId || "");
        const safeIn = this.library.resolveSafeFilePath(inputId);
        if (!safeIn) throw new Error("Item input Library tidak ditemukan.");
        const mode = String(job.payload.mode || "extract_frame");
        const outName = `ffmpeg-${crypto.randomUUID().slice(0, 6)}.${mode === "extract_frame" ? "png" : "mp4"}`;
        const outPath = path.join(this.store.getLibraryDir(), outName);
        const args =
          mode === "extract_frame"
            ? ["-y", "-i", safeIn, "-frames:v", "1", outPath]
            : ["-y", "-i", safeIn, "-c:v", "libx264", "-preset", "fast", outPath];
        await execFileAsync("ffmpeg", args, { timeout: 120_000, windowsHide: true });
        const fs = await import("node:fs");
        const buf = fs.readFileSync(outPath);
        fs.unlinkSync(outPath);
        const saved = this.library.saveBufferAsItem({
          prompt: `[FFmpeg ${mode}] ${inputId}`,
          kind: mode === "extract_frame" ? "image" : "video",
          mime: mode === "extract_frame" ? "image/png" : "video/mp4",
          ext: mode === "extract_frame" ? "png" : "mp4",
          buffer: buf,
        });
        this.store.updateGpuJob(job.id, {
          status: "done",
          resultText: `FFmpeg selesai → ${saved.fileName}`,
          libraryItemIds: [saved.id],
          completedAt: new Date().toISOString(),
        });
      }
      this.onLog("info", "gpu", `GPU lokal job ${job.id} (${job.kind}) selesai.`);
    } catch (err) {
      this.store.updateGpuJob(job.id, {
        status: "failed",
        error: (err as Error).message,
        completedAt: new Date().toISOString(),
      });
      this.onLog("error", "gpu", `GPU lokal job ${job.id} gagal: ${(err as Error).message}`);
    }
    this.onGpuChange();
    const latest = this.store.getGpuJob(job.id);
    if (latest && (latest.status === "done" || latest.status === "failed")) {
      this.emit("job:completed", latest);
    }
  }

  // ---- Server Colab CLI Micro-API Bridge (Option 1: WireGuard / HTTPS) ----
  private async colabBridgeRequest<T>(
    apiPath: string,
    opts: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number },
  ): Promise<T> {
    const gpuCfg = this.store.getSettings().gpu;
    const baseUrl = gpuCfg.colabBridgeUrl.trim().replace(/\/+$/, "");
    const token = gpuCfg.colabBridgeToken.trim();
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      throw new Error("URL Colab Bridge harus diawali http:// atau https://");
    }
    if (!token) {
      throw new Error("Bearer Token Colab Bridge belum diisi.");
    }

    const profileId = gpuCfg.colabBridgeUseVpn
      ? gpuCfg.colabBridgeVpnProfileId || "default"
      : "direct";
    const fullUrl = `${baseUrl}${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyStr = JSON.stringify(opts.body);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await this.fetchWithVpn(profileId, fullUrl, {
        method: opts.method,
        headers,
        body: bodyStr,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      if (text.trim()) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { raw: text };
        }
      }
      if (!res.ok) {
        if (res.status === 401) {
          throw new Error("Token Colab Bridge ditolak (401 Unauthorized).");
        }
        const errField = typeof parsed.error === "string" ? parsed.error.trim() : "";
        const stderrField = typeof parsed.stderr === "string" ? parsed.stderr.trim() : "";
        const stdoutField = typeof parsed.stdout === "string" ? parsed.stdout.trim() : "";
        const detail = errField || stderrField || stdoutField || `HTTP ${res.status}`;
        throw new Error(detail);
      }
      return parsed as unknown as T;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw new Error("Request ke Colab Bridge timeout.");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async checkColabBridge(): Promise<ColabBridgeStatus> {
    const gpuCfg = this.store.getSettings().gpu;
    const url = gpuCfg.colabBridgeUrl.trim().replace(/\/+$/, "");
    const token = gpuCfg.colabBridgeToken.trim();
    const viaVpn = Boolean(gpuCfg.colabBridgeUseVpn);
    const checkedAt = new Date().toISOString();

    if (!url || !token) {
      this.colabBridgeStatus = {
        configured: false,
        ok: false,
        url,
        viaVpn,
        error: "URL atau Token Colab Bridge belum diisi.",
        checkedAt,
      };
      this.onGpuChange();
      return this.colabBridgeStatus;
    }

    try {
      const data = await this.colabBridgeRequest<{
        ok: boolean;
        colabBin?: string;
        colabVersion?: string;
        sessionsRaw?: string;
        activeJobs?: number;
      }>("/health", { method: "GET", timeoutMs: 15_000 });
      const rawVersion = (data.colabVersion || "").trim();
      const cleanVersion =
        rawVersion &&
        !/no such option|usage:|╭|│/i.test(rawVersion) &&
        !rawVersion.includes("\n")
          ? rawVersion
          : undefined;

      this.colabBridgeStatus = {
        configured: true,
        ok: Boolean(data.ok),
        url,
        viaVpn,
        colabBin: data.colabBin,
        colabVersion: cleanVersion,
        sessionsRaw: data.sessionsRaw,
        activeJobs: typeof data.activeJobs === "number" ? data.activeJobs : 0,
        error: data.ok ? undefined : "Binary `colab` belum ditemukan di server.",
        checkedAt: new Date().toISOString(),
      };
      this.onLog(
        data.ok ? "info" : "warn",
        "gpu",
        `Colab Bridge ${url}: ${data.ok ? `Online (${cleanVersion || "colab ready"})` : "Binary colab tidak siap"}`,
      );
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.colabBridgeStatus = {
        configured: true,
        ok: false,
        url,
        viaVpn,
        error: msg,
        checkedAt: new Date().toISOString(),
      };
      this.onLog("warn", "gpu", `Colab Bridge check gagal (${url}): ${msg}`);
    }

    this.onGpuChange();
    return this.colabBridgeStatus;
  }

  async startColabSession(opts?: {
    gpu?: ColabGpuTier;
    highMem?: boolean;
  }): Promise<{ ok: boolean; stdout?: string; stderr?: string; error?: string }> {
    const gpuTier = opts?.gpu || this.store.getSettings().gpu.colabBridgeDefaultGpu || "T4";
    try {
      const res = await this.colabBridgeRequest<{
        ok: boolean;
        stdout?: string;
        stderr?: string;
        error?: string;
      }>("/new", {
        method: "POST",
        body: { gpu: gpuTier, highMem: Boolean(opts?.highMem) },
        timeoutMs: 95_000,
      });
      this.onLog("info", "gpu", `Colab warm session (${gpuTier}) ${res.ok ? "berhasil" : "gagal"}.`);
      void this.checkColabBridge();
      return res;
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.onLog("error", "gpu", `Colab warm session gagal: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  async stopColabSession(): Promise<{ ok: boolean; stdout?: string; stderr?: string; error?: string }> {
    try {
      const res = await this.colabBridgeRequest<{
        ok: boolean;
        stdout?: string;
        stderr?: string;
        error?: string;
      }>("/stop", { method: "POST", body: {}, timeoutMs: 50_000 });
      const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
      if (/no active sessions/i.test(combined)) {
        void this.checkColabBridge();
        return { ok: true, stdout: "Tidak ada sesi Colab aktif (semua VM sudah berhenti)." };
      }
      this.onLog("info", "gpu", `Colab session dihentikan (${res.ok ? "ok" : "error"}).`);
      void this.checkColabBridge();
      return res;
    } catch (err) {
      const msg = (err as Error).message || String(err);
      if (/no active sessions/i.test(msg)) {
        this.onLog("info", "gpu", "Stop Colab session: tidak ada sesi aktif.");
        void this.checkColabBridge();
        return { ok: true, stdout: "Tidak ada sesi Colab aktif (semua VM sudah berhenti)." };
      }
      this.onLog("error", "gpu", `Gagal menghentikan Colab session: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  private async executeColabCliJob(job: GpuJob): Promise<void> {
    this.store.updateGpuJob(job.id, { status: "running" });
    this.onGpuChange();

    const settings = this.store.getSettings().gpu;
    try {
      const code = String(job.payload.code || job.payload.prompt || "").trim();
      if (!code) {
        throw new Error("Script Python / kode untuk Colab CLI kosong.");
      }
      const gpu = String(job.payload.gpu || settings.colabBridgeDefaultGpu || "T4").toUpperCase();
      const mode = String(job.payload.mode || "run").toLowerCase() === "exec" ? "exec" : "run";
      const rawTimeout = Number(job.payload.timeoutSec || 300);
      const timeoutSec = Number.isFinite(rawTimeout)
        ? Math.max(10, Math.min(1800, Math.floor(rawTimeout)))
        : 300;

      const startRes = await this.colabBridgeRequest<{
        ok: boolean;
        job: ColabBridgeRemoteJob;
      }>("/run", {
        method: "POST",
        body: { code, gpu, mode, timeoutSec },
        timeoutMs: 20_000,
      });

      const remoteId = startRes.job?.id;
      if (!remoteId) {
        throw new Error("Server Colab Bridge tidak mengembalikan ID job.");
      }

      this.onLog("info", "gpu", `Job ${job.id} → Colab Bridge ${remoteId} (${gpu}, mode=${mode})`);

      const deadline = Date.now() + (timeoutSec + 60) * 1000;
      let remote: ColabBridgeRemoteJob | null = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        const pollRes = await this.colabBridgeRequest<{
          ok: boolean;
          job: ColabBridgeRemoteJob;
        }>(`/jobs/${encodeURIComponent(remoteId)}`, {
          method: "GET",
          timeoutMs: 25_000,
        });
        remote = pollRes.job;
        if (remote && (remote.status === "done" || remote.status === "failed")) {
          break;
        }
      }

      if (!remote || (remote.status !== "done" && remote.status !== "failed")) {
        throw new Error(`Polling job Colab Bridge ${remoteId} melebihi batas waktu.`);
      }

      const itemIds: string[] = [];
      for (const art of remote.artifacts ?? []) {
        try {
          const buf = Buffer.from(art.base64, "base64");
          const kind =
            art.kind === "image" || art.kind === "video" || art.kind === "file"
              ? art.kind
              : "file";
          const ext = (
            art.fileName?.split(".").pop() ||
            (kind === "image" ? "png" : kind === "video" ? "mp4" : "bin")
          ).toLowerCase();
          const saved = this.library.saveBufferAsItem({
            prompt: `[Colab ${gpu}] ${code.slice(0, 120)}`,
            kind,
            mime: art.mime || "application/octet-stream",
            ext,
            buffer: buf,
          });
          itemIds.push(saved.id);
        } catch {
          /* skip invalid artifact */
        }
      }
      if (itemIds.length > 0) {
        this.onLibraryChange?.();
      }

      const stdout = (remote.stdout || "").trim();
      const stderr = (remote.stderr || "").trim();
      const combinedText = [stdout, stderr ? `[stderr]\n${stderr}` : ""]
        .filter(Boolean)
        .join("\n\n");

      const ok = remote.status === "done";
      this.store.updateGpuJob(job.id, {
        status: ok ? "done" : "failed",
        resultText: combinedText || (ok ? "(Selesai tanpa output teks)" : undefined),
        error: ok ? undefined : remote.error || `Exit code ${String(remote.exitCode ?? -1)}`,
        libraryItemIds: itemIds,
        completedAt: new Date().toISOString(),
      });
      this.onLog(
        ok ? "info" : "error",
        "gpu",
        `Colab CLI job ${job.id} (${remoteId}) ${ok ? "selesai" : "gagal"}${itemIds.length ? `, ${itemIds.length} artifact tersimpan` : ""}.`,
      );
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.store.updateGpuJob(job.id, {
        status: "failed",
        error: msg,
        completedAt: new Date().toISOString(),
      });
      this.onLog("error", "gpu", `Colab CLI job ${job.id} gagal: ${msg}`);
    }
    this.onGpuChange();
    const latest = this.store.getGpuJob(job.id);
    if (latest && (latest.status === "done" || latest.status === "failed")) {
      this.emit("job:completed", latest);
    }
  }

  getColabWorkerScript(apiBaseUrl: string, workerToken: string): string {
    return `#!/usr/bin/env python3
"""
Muse Connect Studio — Google Colab Outbound Worker
Jalankan di 1 cell Google Colab (ganti BASE_URL dengan URL Cloudflare Tunnel / publik Anda bila bukan lokal).
"""
import base64, json, subprocess, time, urllib.request

BASE_URL = ${JSON.stringify(apiBaseUrl.replace(/\/+$/, ""))}
WORKER_TOKEN = ${JSON.stringify(workerToken)}
WORKER_NAME = "Google Colab GPU"

def api(method, path, body=None, timeout=35):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "X-Worker-Token": WORKER_TOKEN},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))

def detect_gpu():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            text=True,
        ).strip().splitlines()[0]
        name, mb = [x.strip() for x in out.split(",")]
        return name, round(float(mb) / 1024, 1)
    except Exception:
        return "Colab Runtime", 0

gpu_name, vram_gb = detect_gpu()
reg = api("POST", "/v1/gpu/workers/register", {
    "name": WORKER_NAME,
    "kind": "colab",
    "gpuName": gpu_name,
    "vramGb": vram_gb,
    "capabilities": ["colab_python", "custom"],
})
worker_id = reg["worker"]["id"]
print(f"Terhubung sebagai {worker_id} ({gpu_name}, {vram_gb} GB)")

while True:
    try:
        poll = api("GET", f"/v1/gpu/workers/{worker_id}/poll?timeout=20", timeout=30)
        job = poll.get("job")
        if not job:
            continue
        print("Mengerjakan job:", job["id"], job["kind"])
        payload = job.get("payload", {})
        try:
            prompt = payload.get("prompt") or payload.get("code") or ""
            # Contoh eksekusi ringan: jika payload berisi 'shell', jalankan; selainnya kembalikan ringkasan runtime
            if payload.get("shell"):
                out = subprocess.check_output(payload["shell"], shell=True, text=True, stderr=subprocess.STDOUT)
                result_text = out
            else:
                result_text = f"Diterima di {gpu_name} ({vram_gb} GB): {prompt}"
            api("POST", f"/v1/gpu/jobs/{job['id']}/complete", {"ok": True, "resultText": result_text})
        except Exception as e:
            api("POST", f"/v1/gpu/jobs/{job['id']}/complete", {"ok": False, "error": str(e)})
    except Exception as e:
        print("Reconnect dalam 5 detik:", e)
        time.sleep(5)
`;
  }
}
