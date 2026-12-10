import { useEffect, useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Play,
  Power,
  RefreshCw,
  Square,
  Terminal,
} from "lucide-react";
import type {
  ColabBridgeStatus,
  ColabGpuTier,
  GpuJob,
  GpuJobKind,
  GpuLocalInfo,
  GpuSettings,
  GpuWorker,
  VpnProfile,
} from "../../shared/types";

interface GpuScreenProps {
  gpuLocal: GpuLocalInfo | null;
  gpuWorkers: GpuWorker[];
  gpuJobs: GpuJob[];
  gpuSettings: GpuSettings;
  colabBridgeStatus: ColabBridgeStatus | null;
  vpnProfiles: VpnProfile[];
}

const GPU_TIERS: ColabGpuTier[] = ["T4", "L4", "A100", "H100", "G4", "CPU"];

const DEFAULT_COLAB_SNIPPET = `import platform, subprocess, sys
print("Python:", sys.version.split()[0], "| OS:", platform.platform())
try:
    out = subprocess.check_output(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"], text=True)
    print("GPU:", out.strip())
except Exception as e:
    print("CPU runtime (nvidia-smi unavailable):", e)`;

export function GpuScreen({
  gpuLocal,
  gpuWorkers,
  gpuJobs,
  gpuSettings,
  colabBridgeStatus,
  vpnProfiles,
}: GpuScreenProps) {
  const [detecting, setDetecting] = useState(false);
  const [colabScript, setColabScript] = useState("");
  const [copied, setCopied] = useState(false);

  const [ollamaUrl, setOllamaUrl] = useState(gpuSettings.ollamaUrl);
  const [comfyUrl, setComfyUrl] = useState(gpuSettings.comfyUrl);

  // Colab CLI Bridge settings
  const [bridgeUrl, setBridgeUrl] = useState(gpuSettings.colabBridgeUrl || "");
  const [bridgeToken, setBridgeToken] = useState(gpuSettings.colabBridgeToken || "");
  const [showToken, setShowToken] = useState(false);
  const [bridgeUseVpn, setBridgeUseVpn] = useState(gpuSettings.colabBridgeUseVpn ?? true);
  const [bridgeVpnProfileId, setBridgeVpnProfileId] = useState(
    gpuSettings.colabBridgeVpnProfileId || "default",
  );
  const [bridgeDefaultGpu, setBridgeDefaultGpu] = useState<ColabGpuTier>(
    gpuSettings.colabBridgeDefaultGpu || "T4",
  );
  const [autoFeedback, setAutoFeedback] = useState(gpuSettings.autoFeedbackToMuse ?? true);
  const [bridgeBusy, setBridgeBusy] = useState<"test" | "new" | "stop" | null>(null);
  const [bridgeFeedback, setBridgeFeedback] = useState<string | null>(null);

  // Test job form
  const [jobKind, setJobKind] = useState<GpuJobKind>(
    gpuSettings.colabBridgeUrl?.trim() ? "colab_cli" : "ollama",
  );
  const [jobPrompt, setJobPrompt] = useState("Ringkas kelebihan GPU lokal untuk rendering AI.");
  const [colabCode, setColabCode] = useState(DEFAULT_COLAB_SNIPPET);
  const [colabGpu, setColabGpu] = useState<ColabGpuTier>(
    gpuSettings.colabBridgeDefaultGpu || "T4",
  );
  const [colabMode, setColabMode] = useState<"run" | "exec">("run");
  const [selectedModel, setSelectedModel] = useState("");

  useEffect(() => {
    setOllamaUrl(gpuSettings.ollamaUrl);
    setComfyUrl(gpuSettings.comfyUrl);
    setBridgeUrl(gpuSettings.colabBridgeUrl || "");
    setBridgeToken(gpuSettings.colabBridgeToken || "");
    setBridgeUseVpn(gpuSettings.colabBridgeUseVpn ?? true);
    setBridgeVpnProfileId(gpuSettings.colabBridgeVpnProfileId || "default");
    setBridgeDefaultGpu(gpuSettings.colabBridgeDefaultGpu || "T4");
    setAutoFeedback(gpuSettings.autoFeedbackToMuse ?? true);
  }, [gpuSettings]);

  useEffect(() => {
    void window.museApi.gpuColabScript().then(setColabScript);
  }, [gpuSettings.workerToken]);

  const buildNextGpuSettings = (): GpuSettings => ({
    ...gpuSettings,
    ollamaUrl,
    comfyUrl,
    colabBridgeUrl: bridgeUrl.trim(),
    colabBridgeToken: bridgeToken.trim(),
    colabBridgeUseVpn: bridgeUseVpn,
    colabBridgeVpnProfileId: bridgeVpnProfileId || "default",
    colabBridgeDefaultGpu: bridgeDefaultGpu,
    autoFeedbackToMuse: autoFeedback,
  });

  const handleDetect = async () => {
    setDetecting(true);
    try {
      await window.museApi.settingsUpdate({ gpu: buildNextGpuSettings() });
      await window.museApi.gpuDetect();
    } finally {
      setDetecting(false);
    }
  };

  const handleTestColabBridge = async () => {
    setBridgeBusy("test");
    setBridgeFeedback(null);
    try {
      await window.museApi.settingsUpdate({ gpu: buildNextGpuSettings() });
      const st = await window.museApi.gpuColabBridgeHealth();
      if (st.ok) {
        setBridgeFeedback(
          `Terhubung (${st.colabVersion || "colab ready"}) · ${st.activeJobs ?? 0} job aktif`,
        );
      } else {
        setBridgeFeedback(st.error || "Gagal terhubung ke Colab Bridge.");
      }
    } finally {
      setBridgeBusy(null);
    }
  };

  const handleWarmSession = async () => {
    setBridgeBusy("new");
    setBridgeFeedback(null);
    try {
      await window.museApi.settingsUpdate({ gpu: buildNextGpuSettings() });
      const res = await window.museApi.gpuColabBridgeNew({ gpu: bridgeDefaultGpu });
      setBridgeFeedback(
        res.ok
          ? `Sesi ${bridgeDefaultGpu} siap: ${res.stdout || "OK"}`
          : `Gagal warm session: ${res.error || res.stderr || "unknown error"}`,
      );
    } finally {
      setBridgeBusy(null);
    }
  };

  const handleStopSession = async () => {
    setBridgeBusy("stop");
    setBridgeFeedback(null);
    try {
      await window.museApi.settingsUpdate({ gpu: buildNextGpuSettings() });
      const res = await window.museApi.gpuColabBridgeStop();
      setBridgeFeedback(
        res.ok
          ? `Sesi Colab dihentikan: ${res.stdout || "OK"}`
          : `Gagal stop session: ${res.error || res.stderr || "unknown error"}`,
      );
    } finally {
      setBridgeBusy(null);
    }
  };

  const handleCopyColab = async () => {
    await navigator.clipboard.writeText(colabScript);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSubmitJob = async () => {
    if (jobKind === "colab_cli") {
      if (!colabCode.trim()) return;
      await window.museApi.gpuSubmitJob({
        kind: "colab_cli",
        payload: {
          code: colabCode.trim(),
          gpu: colabGpu,
          mode: colabMode,
        },
      });
      return;
    }

    if (!jobPrompt.trim()) return;
    await window.museApi.gpuSubmitJob({
      kind: jobKind,
      payload: {
        prompt: jobPrompt.trim(),
        ...(jobKind === "ollama" && selectedModel ? { model: selectedModel } : {}),
      },
    });
  };

  const bridgeConfigured = Boolean(bridgeUrl.trim() && bridgeToken.trim());
  const bridgeOnline = Boolean(colabBridgeStatus?.configured && colabBridgeStatus?.ok);

  return (
    <div className="flex h-full flex-col bg-[#F6F4EF]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-6 py-3.5">
        <div>
          <h1 className="text-lg font-bold text-stone-900">GPU Laptop &amp; Google Colab</h1>
          <p className="text-xs text-stone-500">
            Hubungkan Colab CLI Bridge di server (lewat WireGuard), VGA lokal (Ollama/ComfyUI), atau
            outbound Colab worker.
          </p>
        </div>
        <button
          onClick={() => void handleDetect()}
          disabled={detecting}
          className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${detecting ? "animate-spin" : ""}`} />
          Deteksi GPU &amp; Layanan Lokal
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-4xl space-y-5">
          {/* Colab CLI Bridge (Option 1: Server WireGuard / HTTPS) */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-emerald-600" />
                <h2 className="text-sm font-bold text-stone-900">
                  Colab CLI Bridge (Server WireGuard / HTTPS)
                </h2>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                  bridgeOnline
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : colabBridgeStatus?.configured || bridgeConfigured
                      ? "bg-rose-50 text-rose-700 border-rose-200"
                      : "bg-stone-100 text-stone-600 border-stone-200"
                }`}
              >
                {bridgeOnline
                  ? `Online${colabBridgeStatus?.colabVersion ? ` · ${colabBridgeStatus.colabVersion}` : ""}`
                  : colabBridgeStatus?.configured || bridgeConfigured
                    ? "Offline / Perlu Cek"
                    : "Belum Dikonfigurasi"}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <label className="md:col-span-2">
                <span className="font-semibold text-stone-700">Bridge URL</span>
                <input
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  placeholder="http://10.66.66.1:8795"
                  className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs outline-none focus:border-stone-900"
                />
              </label>
              <label>
                <span className="font-semibold text-stone-700">Default GPU</span>
                <select
                  value={bridgeDefaultGpu}
                  onChange={(e) => setBridgeDefaultGpu(e.target.value as ColabGpuTier)}
                  className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-stone-900"
                >
                  {GPU_TIERS.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <label>
                <span className="font-semibold text-stone-700">Bearer Token</span>
                <div className="relative mt-1">
                  <input
                    type={showToken ? "text" : "password"}
                    value={bridgeToken}
                    onChange={(e) => setBridgeToken(e.target.value)}
                    placeholder="Tempel COLAB_BRIDGE_TOKEN dari server"
                    className="w-full rounded-lg border border-stone-300 px-3 py-1.5 pr-9 font-mono text-xs outline-none focus:border-stone-900"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
                    title={showToken ? "Sembunyikan" : "Tampilkan"}
                  >
                    {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </label>

              <div className="flex flex-col justify-end gap-1.5">
                <label className="inline-flex items-center gap-2 font-semibold text-stone-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bridgeUseVpn}
                    onChange={(e) => setBridgeUseVpn(e.target.checked)}
                    className="rounded border-stone-300"
                  />
                  Lewat Tunnel WireGuard (wireproxy)
                </label>
                {bridgeUseVpn && (
                  <select
                    value={bridgeVpnProfileId}
                    onChange={(e) => setBridgeVpnProfileId(e.target.value)}
                    className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs outline-none focus:border-stone-900"
                  >
                    {vpnProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.socksHost}:{p.socksPort})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => void handleTestColabBridge()}
                disabled={bridgeBusy !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${bridgeBusy === "test" ? "animate-spin" : ""}`} />
                Simpan &amp; Test Koneksi
              </button>
              <button
                onClick={() => void handleWarmSession()}
                disabled={bridgeBusy !== null || !bridgeConfigured}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
              >
                <Power className="h-3.5 w-3.5 text-emerald-600" />
                Warm Session ({bridgeDefaultGpu})
              </button>
              <button
                onClick={() => void handleStopSession()}
                disabled={bridgeBusy !== null || !bridgeConfigured}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5" />
                Stop Session
              </button>
              <label className="ml-auto inline-flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoFeedback}
                  onChange={(e) => {
                    const nextVal = e.target.checked;
                    setAutoFeedback(nextVal);
                    void window.museApi.settingsUpdate({
                      gpu: { ...buildNextGpuSettings(), autoFeedbackToMuse: nextVal },
                    });
                  }}
                  className="rounded border-stone-300"
                />
                Auto-feedback hasil ke Muse &amp; Kanban
              </label>
            </div>

            {(bridgeFeedback || colabBridgeStatus?.error || colabBridgeStatus?.sessionsRaw) && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs space-y-1">
                {bridgeFeedback && <div className="font-medium text-stone-800">{bridgeFeedback}</div>}
                {colabBridgeStatus?.error && (
                  <div className="text-rose-700 font-medium">Error: {colabBridgeStatus.error}</div>
                )}
                {colabBridgeStatus?.sessionsRaw && (
                  <pre className="whitespace-pre-wrap font-mono text-[11px] text-stone-600">
                    {colabBridgeStatus.sessionsRaw}
                  </pre>
                )}
              </div>
            )}
          </div>

          {/* Local GPU & Outbound Workers */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-stone-900">
                <Cpu className="h-4 w-4 text-amber-600" />
                VGA Laptop Lokal
              </div>
              {gpuLocal ? (
                <div className="space-y-1.5 text-xs text-stone-700">
                  <div>
                    <strong>GPU:</strong> {gpuLocal.name}
                  </div>
                  {gpuLocal.vramTotalMb && (
                    <div>
                      <strong>VRAM:</strong> {gpuLocal.vramUsedMb ?? 0} / {gpuLocal.vramTotalMb} MB
                      {gpuLocal.tempC ? ` · ${gpuLocal.tempC}°C` : ""}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        gpuLocal.ollamaOk
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-stone-100 text-stone-500"
                      }`}
                    >
                      Ollama {gpuLocal.ollamaOk ? `(${gpuLocal.ollamaModels.length} model)` : "Offline"}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        gpuLocal.comfyOk
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-stone-100 text-stone-500"
                      }`}
                    >
                      ComfyUI {gpuLocal.comfyOk ? "Online" : "Offline"}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        gpuLocal.ffmpegOk
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-stone-100 text-stone-500"
                      }`}
                    >
                      FFmpeg {gpuLocal.ffmpegOk ? "Siap" : "Tidak Ada"}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-stone-400">Klik Deteksi untuk memeriksa VGA lokal.</p>
              )}

              <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                <label>
                  <span className="font-semibold text-stone-600">Ollama URL</span>
                  <input
                    value={ollamaUrl}
                    onChange={(e) => setOllamaUrl(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1 text-xs"
                  />
                </label>
                <label>
                  <span className="font-semibold text-stone-600">ComfyUI URL</span>
                  <input
                    value={comfyUrl}
                    onChange={(e) => setComfyUrl(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1 text-xs"
                  />
                </label>
              </div>
            </div>

            {/* Outbound Google Colab Workers */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-stone-900">
                  <Terminal className="h-4 w-4 text-blue-600" />
                  Colab Outbound Workers ({gpuWorkers.length})
                </span>
                <button
                  onClick={() => void handleCopyColab()}
                  className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800"
                >
                  {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied ? "Tersalin" : "Salin Script Colab"}
                </button>
              </div>

              {gpuWorkers.length === 0 ? (
                <p className="text-xs text-stone-500">
                  Opsional: script notebook outbound jika memakai cell Colab interaktif. Untuk server
                  VPS, pakai kartu <strong>Colab CLI Bridge</strong> di atas.
                </p>
              ) : (
                <div className="space-y-2">
                  {gpuWorkers.map((w) => (
                    <div
                      key={w.id}
                      className="flex items-center justify-between rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-bold text-stone-800">{w.name}</div>
                        <div className="text-[11px] text-stone-500">
                          {w.gpuName} {w.vramGb ? `(${w.vramGb} GB)` : ""}
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          w.status === "online"
                            ? "bg-emerald-100 text-emerald-800"
                            : w.status === "busy"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-stone-200 text-stone-600"
                        }`}
                      >
                        {w.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-lg bg-stone-50 border border-stone-200 p-2 text-[11px] text-stone-600 font-mono truncate">
                Worker Token: {gpuSettings.workerToken}
              </div>
            </div>
          </div>

          {/* Submit test GPU job */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
            <h2 className="text-sm font-bold text-stone-900">Kirim Job Uji ke GPU / Colab</h2>
            <p className="text-xs text-stone-500">
              Chat Muse juga bisa memicu GPU secara otomatis dengan menulis blok{" "}
              <code>[GPU kind=colab_cli gpu=T4]...kode python...[/GPU]</code> atau{" "}
              <code>[GPU kind=ollama]...[/GPU]</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                value={jobKind}
                onChange={(e) => setJobKind(e.target.value as GpuJobKind)}
                className="h-9 rounded-lg border border-stone-300 px-2.5 text-xs font-semibold"
              >
                <option value="colab_cli">Server: Google Colab CLI (Bridge)</option>
                <option value="ollama">Lokal: Ollama LLM</option>
                <option value="comfyui">Lokal: ComfyUI</option>
                <option value="colab_python">Notebook: Colab Outbound Worker</option>
              </select>

              {jobKind === "colab_cli" && (
                <>
                  <select
                    value={colabGpu}
                    onChange={(e) => setColabGpu(e.target.value as ColabGpuTier)}
                    className="h-9 rounded-lg border border-stone-300 px-2.5 text-xs font-semibold"
                  >
                    {GPU_TIERS.map((g) => (
                      <option key={g} value={g}>
                        GPU: {g}
                      </option>
                    ))}
                  </select>
                  <select
                    value={colabMode}
                    onChange={(e) => setColabMode(e.target.value as "run" | "exec")}
                    className="h-9 rounded-lg border border-stone-300 px-2.5 text-xs"
                  >
                    <option value="run">Mode: run (VM baru → hapus)</option>
                    <option value="exec">Mode: exec (sesi aktif)</option>
                  </select>
                </>
              )}

              {jobKind === "ollama" && gpuLocal?.ollamaModels && gpuLocal.ollamaModels.length > 0 && (
                <select
                  value={selectedModel || gpuLocal.ollamaModels[0]}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="h-9 rounded-lg border border-stone-300 px-2.5 text-xs"
                >
                  {gpuLocal.ollamaModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}

              {jobKind !== "colab_cli" && (
                <input
                  value={jobPrompt}
                  onChange={(e) => setJobPrompt(e.target.value)}
                  className="h-9 flex-1 min-w-60 rounded-lg border border-stone-300 px-3 text-sm outline-none focus:border-stone-900"
                />
              )}

              <button
                onClick={() => void handleSubmitJob()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-stone-900 px-4 text-xs font-semibold text-white hover:bg-stone-800 ml-auto"
              >
                <Play className="h-3.5 w-3.5" />
                Jalankan Job
              </button>
              <label className="ml-auto inline-flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoFeedback}
                  onChange={(e) => {
                    const nextVal = e.target.checked;
                    setAutoFeedback(nextVal);
                    void window.museApi.settingsUpdate({
                      gpu: { ...buildNextGpuSettings(), autoFeedbackToMuse: nextVal },
                    });
                  }}
                  className="rounded border-stone-300"
                />
                Auto-feedback hasil ke Muse &amp; Kanban
              </label>
            </div>

            {jobKind === "colab_cli" && (
              <textarea
                rows={6}
                value={colabCode}
                onChange={(e) => setColabCode(e.target.value)}
                spellCheck={false}
                className="w-full rounded-xl border border-stone-300 bg-stone-50 p-3 font-mono text-xs text-stone-800 outline-none focus:border-stone-900"
                placeholder="Tulis script Python untuk dijalankan di Google Colab..."
              />
            )}
          </div>

          {/* Job history */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-2.5">
            <h3 className="text-sm font-bold text-stone-900">Riwayat GPU Jobs ({gpuJobs.length})</h3>
            {gpuJobs.length === 0 ? (
              <div className="text-xs text-stone-400">Belum ada GPU job.</div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {gpuJobs.map((j) => {
                  const gpuBadge =
                    typeof j.payload?.gpu === "string" && j.payload.gpu ? j.payload.gpu : null;
                  return (
                    <div
                      key={j.id}
                      className="rounded-xl border border-stone-100 bg-stone-50 p-3 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-stone-800">
                            {j.id} · {j.kind} ({j.workerId})
                          </span>
                          {gpuBadge && (
                            <span className="rounded bg-stone-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-700">
                              {gpuBadge}
                            </span>
                          )}
                          {j.origin?.taskCode && (
                            <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800">
                              ← {j.origin.taskCode}
                            </span>
                          )}
                          {j.origin?.spaceId && (
                            <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800">
                              ← Space #{j.origin.spaceId}
                            </span>
                          )}
                          {j.libraryItemIds.length > 0 && (
                            <span className="rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                              +{j.libraryItemIds.length} file di Library
                            </span>
                          )}
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            j.status === "done"
                              ? "bg-emerald-100 text-emerald-800"
                              : j.status === "failed"
                                ? "bg-rose-100 text-rose-800"
                                : j.status === "running"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-stone-200 text-stone-700"
                          }`}
                        >
                          {j.status}
                        </span>
                      </div>
                      {j.resultText && (
                        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-stone-700 bg-white rounded p-2 border border-stone-200">
                          {j.resultText}
                        </pre>
                      )}
                      {j.error && <div className="text-rose-700 font-medium">Error: {j.error}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
