import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Key,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Server,
  Shield,
  Trash2,
} from "lucide-react";
import { DEFAULT_SELECTORS } from "../../shared/selectors";
import type {
  ActivityLogEntry,
  ApiCallLogEntry,
  ApiKeyRecord,
  ApiScope,
  AppSettings,
  MuseAccount,
  SharedDriveStatus,
  SharedDriveSubfolder,
  VpnPoolStatus,
  VpnProfile,
  VpnStatusInfo,
} from "../../shared/types";
import { VpnStatusBadge } from "../components/StatusBadge";

interface SettingsScreenProps {
  settings: AppSettings;
  vpn: VpnStatusInfo;
  vpnProfiles: VpnProfile[];
  vpnPool: VpnPoolStatus;
  accounts: MuseAccount[];
  apiKeys: ApiKeyRecord[];
  apiCallLog: ApiCallLogEntry[];
  apiServerRunning: boolean;
  activityLog: ActivityLogEntry[];
}

export function SettingsScreen(props: SettingsScreenProps) {
  const {
    settings,
    vpnProfiles,
    vpnPool,
    accounts,
    apiKeys,
    apiCallLog,
    apiServerRunning,
    activityLog,
  } = props;

  const [tab, setTab] = useState<"vpn" | "drive" | "api" | "selectors" | "orchestrator">("vpn");

  // Multi-VPN state
  const [selectedVpnId, setSelectedVpnId] = useState("default");
  const activeProfile = vpnProfiles.find((p) => p.id === selectedVpnId) ?? vpnProfiles[0];
  const activeVpnStatus = activeProfile ? vpnPool.profiles[activeProfile.id] : undefined;
  const [vpnNameDraft, setVpnNameDraft] = useState(activeProfile?.name || "");
  const [confDraft, setConfDraft] = useState(activeProfile?.conf || "");
  const [bypassBridge, setBypassBridge] = useState(settings.vpn.bypassBridge);
  const [vpnMsg, setVpnMsg] = useState("");
  const [newProfileName, setNewProfileName] = useState("");
  const [checkingProfileIp, setCheckingProfileIp] = useState(false);

  // API & MCP state
  const [apiEnabled, setApiEnabled] = useState(settings.api.enabled);
  const [apiPort, setApiPort] = useState(settings.api.port);
  const [newKeyName, setNewKeyName] = useState("Claude / Cursor");
  const [newKeyScope, setNewKeyScope] = useState<ApiScope>("generate");
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [apiMsg, setApiMsg] = useState("");

  // Selectors & Orchestrator state
  const [selectorsDraft, setSelectorsDraft] = useState(
    JSON.stringify(settings.selectors, null, 2),
  );
  const [selectorsMsg, setSelectorsMsg] = useState("");
  const [maxHops, setMaxHops] = useState(settings.orchestrator.maxHops);
  const [pacingMs, setPacingMs] = useState(settings.orchestrator.pacingMs);
  const [settleMs, setSettleMs] = useState(settings.orchestrator.settleMs);
  const [streamTimeoutMs, setStreamTimeoutMs] = useState(settings.orchestrator.streamTimeoutMs);
  const [isolateSpaceThreads, setIsolateSpaceThreads] = useState(
    settings.orchestrator.isolateSpaceThreads ?? true,
  );
  const [minimizeToTray, setMinimizeToTray] = useState(settings.minimizeToTray ?? true);
  const [orchMsg, setOrchMsg] = useState("");

  // Shared Google Drive state
  const [driveEnabled, setDriveEnabled] = useState(settings.sharedDrive?.enabled ?? true);
  const [driveLabel, setDriveLabel] = useState(settings.sharedDrive?.label || "MUSE CONNECT");
  const [driveLocalPath, setDriveLocalPath] = useState(
    settings.sharedDrive?.localPath || "G:\\My Drive\\MUSE CONNECT",
  );
  const [driveColabPath, setDriveColabPath] = useState(
    settings.sharedDrive?.colabPath || "/content/drive/MyDrive/MUSE CONNECT",
  );
  const [driveShareUrl, setDriveShareUrl] = useState(settings.sharedDrive?.shareUrl || "");
  const [driveSubfolders, setDriveSubfolders] = useState<SharedDriveSubfolder[]>(
    settings.sharedDrive?.subfolders ?? [],
  );
  const [driveStatus, setDriveStatus] = useState<SharedDriveStatus | null>(null);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveMsg, setDriveMsg] = useState("");

  useEffect(() => {
    if (activeProfile) {
      setVpnNameDraft(activeProfile.name);
      setConfDraft(activeProfile.conf);
    }
  }, [activeProfile?.id, activeProfile?.conf]);

  useEffect(() => {
    setBypassBridge(settings.vpn.bypassBridge);
    setApiEnabled(settings.api.enabled);
    setApiPort(settings.api.port);
    setSelectorsDraft(JSON.stringify(settings.selectors, null, 2));
    setMaxHops(settings.orchestrator.maxHops);
    setPacingMs(settings.orchestrator.pacingMs);
    setSettleMs(settings.orchestrator.settleMs);
    setStreamTimeoutMs(settings.orchestrator.streamTimeoutMs);
    setIsolateSpaceThreads(settings.orchestrator.isolateSpaceThreads ?? true);
    setMinimizeToTray(settings.minimizeToTray ?? true);
    if (settings.sharedDrive) {
      setDriveEnabled(settings.sharedDrive.enabled);
      setDriveLabel(settings.sharedDrive.label);
      setDriveLocalPath(settings.sharedDrive.localPath);
      setDriveColabPath(settings.sharedDrive.colabPath);
      setDriveShareUrl(settings.sharedDrive.shareUrl || "");
      setDriveSubfolders(settings.sharedDrive.subfolders ?? []);
    }
  }, [settings]);

  useEffect(() => {
    if (tab === "drive") {
      void window.museApi.driveStatus().then(setDriveStatus);
    }
  }, [tab]);

  const handleSaveVpnProfile = async () => {
    if (!activeProfile) return;
    setVpnMsg("");
    await window.museApi.settingsUpdate({
      vpn: { ...settings.vpn, bypassBridge },
    });
    const st = await window.museApi.vpnProfileSave(activeProfile.id, {
      name: vpnNameDraft,
      conf: confDraft,
    });
    setVpnMsg(st.status === "running" ? "Tersimpan & WireGuard aktif." : st.error || "Tersimpan.");
  };

  const handleToggleProfile = async (profile: VpnProfile) => {
    setVpnMsg("");
    await window.museApi.vpnProfileSave(profile.id, { enabled: !profile.enabled });
  };

  const handleCreateVpnProfile = async () => {
    if (!newProfileName.trim()) return;
    const p = await window.museApi.vpnProfileCreate(newProfileName.trim());
    setNewProfileName("");
    setSelectedVpnId(p.id);
  };

  const handleCheckProfileIp = async () => {
    if (!activeProfile) return;
    setCheckingProfileIp(true);
    try {
      await window.museApi.vpnProfileCheckIp(activeProfile.id);
    } finally {
      setCheckingProfileIp(false);
    }
  };

  const handleSaveApiSettings = async () => {
    setApiMsg("");
    await window.museApi.settingsUpdate({
      api: {
        enabled: apiEnabled,
        host: "127.0.0.1",
        port: Math.max(1024, Math.min(65535, Number(apiPort) || 47821)),
      },
    });
    setApiMsg("Pengaturan API server diterapkan.");
  };

  const handleCreateKey = async () => {
    const res = await window.museApi.apiKeyCreate(newKeyName, newKeyScope);
    setRevealedToken(res.plainToken);
    setCopiedKey(false);
  };

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "muse-connect-studio": {
          url: `http://127.0.0.1:${settings.api.port}/mcp`,
          headers: {
            Authorization: `Bearer ${revealedToken || "mcs_YOUR_API_KEY"}`,
          },
        },
      },
    },
    null,
    2,
  );

  const handleSaveSelectors = async () => {
    setSelectorsMsg("");
    const check = await window.museApi.settingsValidateSelectors(selectorsDraft);
    if (!check.ok || !check.value) {
      setSelectorsMsg(`Error: ${check.error}`);
      return;
    }
    await window.museApi.settingsUpdate({ selectors: check.value });
    setSelectorsMsg("Selectors tersimpan dan langsung aktif.");
  };

  const handleResetSelectors = async () => {
    const json = JSON.stringify(DEFAULT_SELECTORS, null, 2);
    setSelectorsDraft(json);
    await window.museApi.settingsUpdate({ selectors: DEFAULT_SELECTORS });
    setSelectorsMsg("Dikembalikan ke selector default.");
  };

  const handleSaveOrchestrator = async () => {
    setOrchMsg("");
    await window.museApi.settingsUpdate({
      orchestrator: {
        maxHops: Math.max(1, Number(maxHops) || 5),
        pacingMs: Math.max(0, Number(pacingMs) || 2500),
        settleMs: Math.max(500, Number(settleMs) || 2800),
        streamTimeoutMs: Math.max(15_000, Number(streamTimeoutMs) || 240_000),
        replyToAllFromBots: settings.orchestrator.replyToAllFromBots,
        isolateSpaceThreads,
      },
      minimizeToTray,
    });
    setOrchMsg("Pengaturan orchestrator tersimpan.");
  };

  const buildDriveDraft = () => ({
    enabled: driveEnabled,
    label: driveLabel.trim() || "MUSE CONNECT",
    localPath: driveLocalPath.trim(),
    colabPath: driveColabPath.trim() || `/content/drive/MyDrive/${driveLabel.trim() || "MUSE CONNECT"}`,
    shareUrl: driveShareUrl.trim(),
    subfolders: driveSubfolders.filter((s) => s.name.trim()),
  });

  const handlePickDriveFolder = async () => {
    const picked = await window.museApi.drivePickFolder();
    if (picked) {
      setDriveLocalPath(picked);
      const base = picked.split(/[\\/]/).filter(Boolean).pop();
      if (base && (!driveLabel.trim() || driveLabel.trim() === "MUSE CONNECT")) {
        setDriveLabel(base);
      }
      setDriveMsg("Folder dipilih. Klik Simpan Konfigurasi atau Buat/Cek Subfolder.");
    }
  };

  const handleSaveDriveSettings = async () => {
    setDriveBusy(true);
    setDriveMsg("");
    try {
      await window.museApi.settingsUpdate({ sharedDrive: buildDriveDraft() });
      const st = await window.museApi.driveStatus();
      setDriveStatus(st);
      setDriveMsg("Konfigurasi Shared Google Drive tersimpan.");
    } finally {
      setDriveBusy(false);
    }
  };

  const handleEnsureDriveSubfolders = async () => {
    setDriveBusy(true);
    setDriveMsg("");
    try {
      const st = await window.museApi.driveEnsureSubfolders(buildDriveDraft());
      setDriveStatus(st);
      setDriveMsg(
        st.error
          ? `Gagal membuat subfolder: ${st.error}`
          : `Subfolder siap di ${st.localPath}.`,
      );
    } finally {
      setDriveBusy(false);
    }
  };

  const handleSyncDriveToProfiles = async (queueMuseSync: boolean) => {
    setDriveBusy(true);
    setDriveMsg("");
    try {
      const res = await window.museApi.driveSyncProfiles({
        drive: buildDriveDraft(),
        queueMuseSync,
      });
      const st = await window.museApi.driveStatus();
      setDriveStatus(st);
      setDriveMsg(
        queueMuseSync && res.queuedTaskCodes.length > 0
          ? `Profil ${res.updatedCount} karyawan diperbarui & ${res.queuedTaskCodes.length} tugas tanam 1x dibuat (${res.queuedTaskCodes.join(", ")}).`
          : `MEMORY & SKILLS ${res.updatedCount} karyawan berhasil disinkronkan ke Shared Drive.`,
      );
    } catch (err) {
      setDriveMsg(`Gagal sinkronisasi: ${(err as Error).message}`);
    } finally {
      setDriveBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#F6F4EF]">
      <header className="border-b border-stone-200 bg-white px-6 py-4">
        <h1 className="text-lg font-bold text-stone-900">Pengaturan Sistem</h1>
        <div className="mt-3 flex flex-wrap gap-2">
          {[
            { id: "vpn", label: `Multi-WireGuard VPN (${vpnProfiles.length})` },
            { id: "drive", label: "Shared Google Drive" },
            { id: "api", label: "Agent API & MCP" },
            { id: "selectors", label: "DOM Selectors (muse.ai)" },
            { id: "orchestrator", label: "Orchestrator & Log" },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id as typeof tab)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === item.id
                  ? "bg-stone-900 text-white"
                  : "bg-stone-100 text-stone-600 hover:bg-stone-200"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {tab === "vpn" && (
          <div className="mx-auto max-w-4xl grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Profile list */}
            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-3 h-fit">
              <div className="text-xs font-bold text-stone-900">Profil WireGuard</div>
              <div className="space-y-1.5">
                {vpnProfiles.map((p) => {
                  const st = vpnPool.profiles[p.id];
                  const usedBy = accounts
                    .filter((a) => (a.vpnProfileId || "default") === p.id)
                    .map((a) => a.label);
                  return (
                    <div
                      key={p.id}
                      onClick={() => setSelectedVpnId(p.id)}
                      className={`cursor-pointer rounded-xl border p-2.5 text-xs transition ${
                        activeProfile?.id === p.id
                          ? "border-stone-900 bg-amber-50/70"
                          : "border-stone-200 hover:bg-stone-50"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-stone-900">{p.name}</span>
                        <span className="font-mono text-[10px] text-stone-500">
                          :{p.socksPort}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between">
                        <VpnStatusBadge status={st?.status || "stopped"} />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleProfile(p);
                          }}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            p.enabled
                              ? "bg-stone-900 text-white"
                              : "bg-stone-100 text-stone-700"
                          }`}
                        >
                          {p.enabled ? "ON" : "OFF"}
                        </button>
                      </div>
                      {usedBy.length > 0 && (
                        <div className="mt-1 truncate text-[10px] text-stone-500">
                          Dipakai: {usedBy.join(", ")}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex gap-1.5 pt-2 border-t border-stone-100">
                <input
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="Nama profil baru…"
                  className="flex-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs outline-none focus:border-stone-900"
                />
                <button
                  onClick={() => void handleCreateVpnProfile()}
                  disabled={!newProfileName.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Active profile editor */}
            {activeProfile && (
              <div className="lg:col-span-2 space-y-4">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Shield className="h-5 w-5 text-stone-800" />
                      <input
                        value={vpnNameDraft}
                        onChange={(e) => setVpnNameDraft(e.target.value)}
                        className="rounded-lg border border-stone-200 px-2.5 py-1 text-sm font-bold text-stone-900"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => void handleCheckProfileIp()}
                        disabled={checkingProfileIp}
                        className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                      >
                        <Globe className="h-3.5 w-3.5" />
                        {checkingProfileIp ? "Mengecek…" : "Uji Exit IP"}
                      </button>
                      {activeProfile.id !== "default" && (
                        <button
                          onClick={() => {
                            void window.museApi.vpnProfileDelete(activeProfile.id);
                            setSelectedVpnId("default");
                          }}
                          className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50"
                          title="Hapus profil ini"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {activeVpnStatus?.hasPlaceholder && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                      Isi <strong>PrivateKey</strong> dan <strong>PreSharedKey</strong> lalu
                      simpan. Pastikan <code>BindAddress</code> memakai port unik (saat ini{" "}
                      <code>
                        {activeProfile.socksHost}:{activeProfile.socksPort}
                      </code>
                      ).
                    </div>
                  )}

                  {activeVpnStatus?.error && !activeVpnStatus.hasPlaceholder && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                      {activeVpnStatus.error}
                    </div>
                  )}

                  {activeVpnStatus?.lastIp && (
                    <div className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs text-stone-700">
                      {activeVpnStatus.lastIp.ok ? (
                        <>
                          <strong>Exit IP:</strong> {activeVpnStatus.lastIp.ip} ·{" "}
                          {activeVpnStatus.lastIp.city}, {activeVpnStatus.lastIp.country} (
                          {activeVpnStatus.lastIp.org})
                        </>
                      ) : (
                        <span className="text-rose-700">
                          Cek IP gagal: {activeVpnStatus.lastIp.error}
                        </span>
                      )}
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-xs font-medium text-stone-700">
                    <input
                      type="checkbox"
                      checked={bypassBridge}
                      onChange={(e) => setBypassBridge(e.target.checked)}
                    />
                    Bypass proxy untuk API ke <code>muse.bbliong.io</code>
                  </label>

                  <textarea
                    rows={13}
                    value={confDraft}
                    onChange={(e) => setConfDraft(e.target.value)}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 p-3 font-mono text-xs text-stone-800 outline-none focus:border-stone-900 focus:bg-white"
                  />

                  <div className="flex items-center justify-between">
                    <span className="text-xs text-stone-600">{vpnMsg}</span>
                    <button
                      onClick={() => void handleSaveVpnProfile()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Simpan &amp; Terapkan
                    </button>
                  </div>
                </div>

                {activeVpnStatus?.log && (
                  <div className="rounded-2xl border border-stone-200 bg-stone-900 p-4 text-stone-200">
                    <div className="mb-1 text-xs font-semibold text-stone-400">
                      Log wireproxy ({activeProfile.name})
                    </div>
                    <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap font-mono text-[11px]">
                      {activeVpnStatus.log}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === "drive" && (
          <div className="mx-auto max-w-4xl space-y-5">
            {/* Folder Pusat */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-bold text-stone-900">
                    <HardDrive className="h-4 w-4" />
                    Shared Google Drive Studio
                  </h2>
                  <p className="mt-0.5 text-xs text-stone-500">
                    Folder sinkron Google Drive for Desktop agar AGY, Blender, Colab, dan seluruh karyawan Muse merujuk jalur aset yang sama.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {driveStatus && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        driveStatus.exists
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-red-100 text-red-700"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          driveStatus.exists ? "bg-emerald-500" : "bg-red-500"
                        }`}
                      />
                      {driveStatus.exists ? "Folder Terhubung" : "Folder Belum Ditemukan"}
                    </span>
                  )}
                  <button
                    onClick={() => void window.museApi.driveStatus().then(setDriveStatus)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Cek Ulang
                  </button>
                  <button
                    onClick={() =>
                      void window.museApi.driveOpenFolder().then((r) => {
                        if (!r.ok && r.error) setDriveMsg(r.error);
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Buka di Explorer
                  </button>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-stone-800">
                <input
                  type="checkbox"
                  checked={driveEnabled}
                  onChange={(e) => setDriveEnabled(e.target.checked)}
                />
                Aktifkan integrasi Shared Google Drive Studio
              </label>

              <div className="grid gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-stone-700">Nama Folder Pusat</span>
                  <input
                    value={driveLabel}
                    onChange={(e) => setDriveLabel(e.target.value)}
                    placeholder="MUSE CONNECT"
                    className="w-full rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-900"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-stone-700">Path Google Colab</span>
                  <input
                    value={driveColabPath}
                    onChange={(e) => setDriveColabPath(e.target.value)}
                    placeholder="/content/drive/MyDrive/MUSE CONNECT"
                    className="w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs outline-none focus:border-stone-900"
                  />
                </label>
              </div>

              <div>
                <span className="mb-1 block text-xs font-semibold text-stone-700">
                  Path Lokal Windows (Google Drive for Desktop)
                </span>
                <div className="flex gap-2">
                  <input
                    value={driveLocalPath}
                    onChange={(e) => setDriveLocalPath(e.target.value)}
                    placeholder="G:\My Drive\MUSE CONNECT"
                    className="flex-1 rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs outline-none focus:border-stone-900"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickDriveFolder()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Pilih Folder...
                  </button>
                </div>
              </div>

              <div>
                <span className="mb-1 block text-xs font-semibold text-stone-700">
                  Link Folder Share Google Drive (Opsional)
                </span>
                <input
                  value={driveShareUrl}
                  onChange={(e) => setDriveShareUrl(e.target.value)}
                  placeholder="https://drive.google.com/drive/folders/..."
                  className="w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs outline-none focus:border-stone-900"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  disabled={driveBusy}
                  onClick={() => void handleSaveDriveSettings()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  Simpan Konfigurasi
                </button>
                <button
                  disabled={driveBusy}
                  onClick={() => void handleEnsureDriveSubfolders()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-50"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Buat / Cek Subfolder
                </button>
              </div>
            </div>

            {/* Struktur Subfolder per Peran */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-stone-900">Struktur Subfolder per Peran</h3>
                  <p className="text-[11px] text-stone-500">
                    Setiap subfolder dipetakan ke penanggung jawab agar file riset, naskah, ilustrasi, `.blend`, dan render MP4 terorganisir rapi.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDriveSubfolders((prev) => [
                      ...prev,
                      { name: "", purpose: "", ownerHandle: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Tambah Subfolder
                </button>
              </div>

              <div className="space-y-2">
                {driveSubfolders.map((sub, idx) => {
                  const st = driveStatus?.subfolders.find((s) => s.name === sub.name.trim());
                  return (
                    <div
                      key={idx}
                      className="grid grid-cols-1 items-center gap-2 rounded-xl border border-stone-200 bg-stone-50/70 p-2.5 md:grid-cols-12"
                    >
                      <input
                        value={sub.name}
                        onChange={(e) =>
                          setDriveSubfolders((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                          )
                        }
                        placeholder="01-Research"
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs md:col-span-3"
                      />
                      <input
                        value={sub.purpose}
                        onChange={(e) =>
                          setDriveSubfolders((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, purpose: e.target.value } : item)),
                          )
                        }
                        placeholder="Fungsi subfolder"
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs md:col-span-5"
                      />
                      <input
                        value={sub.ownerHandle}
                        onChange={(e) =>
                          setDriveSubfolders((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, ownerHandle: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder="PIC (mis. Curry)"
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs md:col-span-2"
                      />
                      <div className="flex items-center justify-end gap-2 md:col-span-2">
                        {st && (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              st.exists
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-stone-200 text-stone-600"
                            }`}
                          >
                            {st.exists ? `Ada (${st.fileCount})` : "Belum ada"}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setDriveSubfolders((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="rounded p-1 text-stone-400 hover:bg-red-50 hover:text-red-600"
                          title="Hapus baris"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Sinkronisasi ke Profil Karyawan */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
              <div>
                <h3 className="text-sm font-bold text-stone-900">
                  Sinkronkan ke Profil Semua Karyawan ({accounts.length} akun)
                </h3>
                <p className="mt-0.5 text-xs text-stone-500">
                  Otomatis memperbarui blok Shared Google Drive di <code className="font-mono">MEMORY.md</code> & aturan penamaan file di <code className="font-mono">SKILLS.md</code> seluruh karyawan tanpa menghapus <code className="font-mono">IDENTITY.md</code> maupun <code className="font-mono">SOUL.md</code>.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  disabled={driveBusy}
                  onClick={() => void handleSyncDriveToProfiles(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Update MEMORY & SKILLS Semua Karyawan
                </button>
                <button
                  disabled={driveBusy}
                  onClick={() => void handleSyncDriveToProfiles(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  Update Profil + Tanam 1x ke Semua Muse
                </button>
              </div>

              {driveMsg && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  {driveMsg}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "api" && (
          <div className="mx-auto max-w-4xl space-y-5">
            {/* Server status & port */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Server className="h-5 w-5 text-stone-800" />
                  <div>
                    <div className="text-sm font-bold text-stone-900">
                      Local MCP Server &amp; REST API
                    </div>
                    <div className="text-xs text-stone-500">
                      Status:{" "}
                      <strong className={apiServerRunning ? "text-emerald-700" : "text-stone-500"}>
                        {apiServerRunning
                          ? `Aktif di http://127.0.0.1:${settings.api.port}`
                          : "Mati"}
                      </strong>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <label className="flex items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={apiEnabled}
                      onChange={(e) => setApiEnabled(e.target.checked)}
                    />
                    Aktifkan Server
                  </label>
                  <input
                    type="number"
                    value={apiPort}
                    onChange={(e) => setApiPort(Number(e.target.value))}
                    className="w-24 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                  <button
                    onClick={() => void handleSaveApiSettings()}
                    className="rounded-lg bg-stone-900 px-3 py-1.5 font-semibold text-white hover:bg-stone-800"
                  >
                    Simpan
                  </button>
                </div>
              </div>
              {apiMsg && <div className="text-xs text-emerald-700">{apiMsg}</div>}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-stone-700">
                    Konfigurasi MCP (Claude / Cursor / Antigravity)
                  </span>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(mcpSnippet);
                      setCopiedMcp(true);
                      setTimeout(() => setCopiedMcp(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-stone-700 hover:text-stone-950"
                  >
                    {copiedMcp ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedMcp ? "Tersalin" : "Salin JSON"}
                  </button>
                </div>
                <pre className="rounded-xl border border-stone-200 bg-stone-50 p-3 font-mono text-[11px] text-stone-800 overflow-x-auto">
                  {mcpSnippet}
                </pre>
              </div>
            </div>

            {/* API Keys */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
              <div className="flex items-center gap-2 text-sm font-bold text-stone-900">
                <Key className="h-4 w-4 text-amber-600" />
                API Keys
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="Nama agen (mis. Cursor)"
                  className="flex-1 min-w-48 rounded-lg border border-stone-300 px-3 py-1.5 text-xs"
                />
                <select
                  value={newKeyScope}
                  onChange={(e) => setNewKeyScope(e.target.value as ApiScope)}
                  className="rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium"
                >
                  <option value="read">read (Hanya lihat status &amp; hasil)</option>
                  <option value="generate">generate (Beri tugas, batch, GPU)</option>
                  <option value="staff">staff (Kelola profil karyawan)</option>
                </select>
                <button
                  onClick={() => void handleCreateKey()}
                  className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Buat Key
                </button>
              </div>

              {revealedToken && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold">Salin API Key ini sekarang (tidak ditampilkan lagi):</div>
                    <code className="block truncate font-mono mt-0.5">{revealedToken}</code>
                  </div>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(revealedToken);
                      setCopiedKey(true);
                    }}
                    className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white"
                  >
                    {copiedKey ? "Tersalin ✓" : "Salin"}
                  </button>
                </div>
              )}

              <div className="divide-y divide-stone-100">
                {apiKeys.length === 0 ? (
                  <div className="py-3 text-xs text-stone-400">Belum ada API key.</div>
                ) : (
                  apiKeys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-bold text-stone-800">{k.name}</span>{" "}
                        <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px]">
                          {k.scope}
                        </span>{" "}
                        <span className="font-mono text-stone-400">{k.prefix}…</span>
                        {k.revokedAt && (
                          <span className="ml-2 text-rose-600 font-semibold">(Dicabut)</span>
                        )}
                      </div>
                      {!k.revokedAt && (
                        <button
                          onClick={() => void window.museApi.apiKeyRevoke(k.id)}
                          className="rounded border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                        >
                          Cabut
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* API Call Log */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
              <h3 className="text-sm font-bold text-stone-900 mb-2">Log Panggilan API / MCP</h3>
              <div className="max-h-52 overflow-y-auto space-y-1 font-mono text-[11px]">
                {apiCallLog.length === 0 ? (
                  <div className="text-stone-400">Belum ada panggilan API.</div>
                ) : (
                  [...apiCallLog].reverse().map((c) => (
                    <div key={c.id} className="flex gap-2 border-b border-stone-100 pb-1">
                      <span className="text-stone-400">{c.ts.slice(11, 19)}</span>
                      <span className="font-bold text-stone-700">[{c.keyName}]</span>
                      <span>
                        {c.method} {c.path}
                      </span>
                      <span className={c.status >= 400 ? "text-rose-600" : "text-emerald-700"}>
                        {c.status}
                      </span>
                      <span className="text-stone-400">{c.durationMs}ms</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {tab === "selectors" && (
          <div className="mx-auto max-w-3xl rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
            <div>
              <h2 className="text-sm font-bold text-stone-900">
                Selector DOM UI Chat (selectors.json)
              </h2>
              <p className="mt-1 text-xs text-stone-600">
                Jika tampilan web <code>muse.ai</code> berubah, perbarui daftar selector semantik
                di sini dan uji lewat tombol <strong>Selector</strong> di tab akun.
              </p>
            </div>
            <textarea
              rows={18}
              value={selectorsDraft}
              onChange={(e) => setSelectorsDraft(e.target.value)}
              className="w-full rounded-xl border border-stone-300 bg-stone-50 p-3 font-mono text-xs text-stone-800 outline-none focus:border-stone-900 focus:bg-white"
            />
            <div className="flex items-center justify-between">
              <span className="text-xs text-stone-600">{selectorsMsg}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleResetSelectors()}
                  className="inline-flex items-center gap-1 rounded-xl border border-stone-300 px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset Default
                </button>
                <button
                  onClick={() => void handleSaveSelectors()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  <Save className="h-3.5 w-3.5" />
                  Simpan Selectors
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === "orchestrator" && (
          <div className="mx-auto max-w-3xl space-y-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
              <h2 className="text-sm font-bold text-stone-900">
                Batas Antrean, Pacing &amp; Anti-Loop
              </h2>
              <div className="grid grid-cols-2 gap-4">
                <label className="block text-xs">
                  <span className="font-semibold text-stone-700">Maksimal Hop Antar Muse</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={maxHops}
                    onChange={(e) => setMaxHops(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-stone-700">Jeda Pacing (ms)</span>
                  <input
                    type="number"
                    min={0}
                    step={500}
                    value={pacingMs}
                    onChange={(e) => setPacingMs(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-stone-700">Waktu Settle Jawaban (ms)</span>
                  <input
                    type="number"
                    min={500}
                    step={200}
                    value={settleMs}
                    onChange={(e) => setSettleMs(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-stone-700">Timeout Jawaban (ms)</span>
                  <input
                    type="number"
                    min={15000}
                    step={5000}
                    value={streamTimeoutMs}
                    onChange={(e) => setStreamTimeoutMs(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isolateSpaceThreads}
                  onChange={(e) => setIsolateSpaceThreads(e.target.checked)}
                  className="rounded border-stone-300"
                />
                1 Space = 1 Sidechat terpisah (otomatis pindah/buat thread per Space)
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={minimizeToTray}
                  onChange={(e) => setMinimizeToTray(e.target.checked)}
                  className="rounded border-stone-300"
                />
                Minimalkan ke System Tray saat jendela ditutup (tetap aktif di background)
              </label>
              <div className="flex items-center justify-between">
                <span className="text-xs text-stone-600">{orchMsg}</span>
                <button
                  onClick={() => void handleSaveOrchestrator()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  <Save className="h-3.5 w-3.5" />
                  Simpan
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
              <h3 className="text-sm font-bold text-stone-900 mb-2">Log Aktivitas Terbaru</h3>
              <div className="max-h-64 overflow-y-auto space-y-1.5 font-mono text-[11px]">
                {activityLog.length === 0 ? (
                  <div className="text-stone-400">Belum ada aktivitas.</div>
                ) : (
                  [...activityLog].reverse().map((entry) => (
                    <div key={entry.id} className="flex gap-2 border-b border-stone-100 pb-1">
                      <span className="text-stone-400 shrink-0">{entry.ts.slice(11, 19)}</span>
                      <span
                        className={`shrink-0 font-bold ${
                          entry.level === "error"
                            ? "text-rose-600"
                            : entry.level === "warn"
                              ? "text-amber-600"
                              : "text-emerald-700"
                        }`}
                      >
                        [{entry.source}]
                      </span>
                      <span className="text-stone-700">{entry.message}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
