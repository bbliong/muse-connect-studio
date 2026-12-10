import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  Download,
  FlaskConical,
  ImagePlus,
  Mail,
  Pencil,
  Play,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Square,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  AccountRuntime,
  AgyLogEntry,
  AgyPermissionMode,
  AgyRemoteControlStatus,
  DomInspectResult,
  EmployeeProfileFiles,
  MuseAccount,
  ProfileSnapshot,
  VpnProfile,
} from "../../shared/types";
import { buildSyncProfilePrompt } from "../../shared/profileTemplates";
import { AccountStateBadge } from "../components/StatusBadge";

interface AccountScreenProps {
  account: MuseAccount;
  allAccounts: MuseAccount[];
  runtime: AccountRuntime | undefined;
  vpnProfiles: VpnProfile[];
  profileFiles: EmployeeProfileFiles;
  snapshots: ProfileSnapshot[];
  suspendView: boolean;
  onDeleted: () => void;
}

export function AccountScreen({
  account,
  allAccounts,
  runtime,
  vpnProfiles,
  profileFiles,
  snapshots,
  suspendView,
  onDeleted,
}: AccountScreenProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [subTab, setSubTab] = useState<"live" | "profile">("live");
  const [inspectOut, setInspectOut] = useState<DomInspectResult | null>(null);
  const [testPrompt, setTestPrompt] = useState("Halo, perkenalkan dirimu secara singkat.");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [busyByAccount, setBusyByAccount] = useState<Record<string, boolean>>({});
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const busy = Boolean(busyByAccount[account.id]);
  const setAccountBusy = (id: string, val: boolean) =>
    setBusyByAccount((prev) => ({ ...prev, [id]: val }));

  // Worker state (AGY CLI or Blender Agent)
  const isAgy = account.kind === "agy_cli";
  const isBlender = account.kind === "blender_agent";
  const isWorker = isAgy || isBlender;
  const [agyStatus, setAgyStatus] = useState<{ ok: boolean; path: string; version?: string } | null>(null);
  const [agyCliPath, setAgyCliPath] = useState(account.agyCliPath || "");
  const [blenderExePath, setBlenderExePath] = useState(account.blenderExePath || "");
  const [agyWorkspaceDir, setAgyWorkspaceDir] = useState(account.agyWorkspaceDir || "");
  const [agyPermMode, setAgyPermMode] = useState<AgyPermissionMode>(
    account.agyPermissionMode || "skip",
  );
  const [agyModel, setAgyModel] = useState(account.agyModel || "");
  const [agyTimeoutSec, setAgyTimeoutSec] = useState(account.agyTimeoutSec ?? 300);
  const [onlyDirectMention, setOnlyDirectMention] = useState(
    account.onlyDirectMention ?? isWorker,
  );
  const [agySaveMsg, setAgySaveMsg] = useState("");
  const [agyLogs, setAgyLogs] = useState<AgyLogEntry[]>([]);
  const [remoteStatus, setRemoteStatus] = useState<AgyRemoteControlStatus | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [terminalMsg, setTerminalMsg] = useState("");
  const agyLogBottomRef = useRef<HTMLDivElement | null>(null);
  const [editingEmail, setEditingEmail] = useState(false);
  const [emailDraft, setEmailDraft] = useState(account.loginEmail || account.detectedEmail || "");
  const [editingInfo, setEditingInfo] = useState(false);
  const [labelDraft, setLabelDraft] = useState(account.label);
  const [roleDraft, setRoleDraft] = useState(account.role);
  const [memberDraft, setMemberDraft] = useState(account.memberName);
  const [savingInfo, setSavingInfo] = useState(false);

  // Profile editor state
  const [activeFile, setActiveFile] = useState<keyof EmployeeProfileFiles>("identity");
  const [draftFiles, setDraftFiles] = useState<EmployeeProfileFiles>(profileFiles);
  const [profileMsgByAccount, setProfileMsgByAccount] = useState<Record<string, string>>({});
  const [syncingByAccount, setSyncingByAccount] = useState<Record<string, boolean>>({});
  const [syncReplyByAccount, setSyncReplyByAccount] = useState<Record<string, string | null>>({});
  const profileMsg = profileMsgByAccount[account.id] ?? "";
  const syncingProfile = Boolean(syncingByAccount[account.id]);
  const syncReply = syncReplyByAccount[account.id] ?? null;
  const setProfileMsg = (msg: string, id = account.id) =>
    setProfileMsgByAccount((prev) => ({ ...prev, [id]: msg }));
  const setSyncing = (val: boolean, id = account.id) =>
    setSyncingByAccount((prev) => ({ ...prev, [id]: val }));
  const setSyncReply = (reply: string | null, id = account.id) =>
    setSyncReplyByAccount((prev) => ({ ...prev, [id]: reply }));
  const [swapTarget, setSwapTarget] = useState("");
  const [swapMode, setSwapMode] = useState<"copy" | "move">("copy");

  useEffect(() => {
    setInspectOut(null);
    setTestResult(null);
    setScanMsg(null);
  }, [account.id]);

  useEffect(() => {
    setDraftFiles(profileFiles);
    setAgyCliPath(account.agyCliPath || "");
    setBlenderExePath(account.blenderExePath || "");
    setAgyWorkspaceDir(account.agyWorkspaceDir || "");
    setAgyPermMode(account.agyPermissionMode || "skip");
    setAgyModel(account.agyModel || "");
    setAgyTimeoutSec(account.agyTimeoutSec ?? 300);
    setOnlyDirectMention(
      account.onlyDirectMention ?? (account.kind === "agy_cli" || account.kind === "blender_agent"),
    );
    setAgySaveMsg("");
    setEditingEmail(false);
    setEmailDraft(account.loginEmail || account.detectedEmail || "");
    setEditingInfo(false);
    setLabelDraft(account.label);
    setRoleDraft(account.role);
    setMemberDraft(account.memberName);
    setTerminalMsg("");
    if (account.kind === "agy_cli") {
      void window.museApi.agyCheckCli(account.agyCliPath).then(setAgyStatus);
      void window.museApi.agyGetLogs(account.id).then(setAgyLogs);
      void window.museApi.agyRemoteControl("status", account.agyCliPath).then(setRemoteStatus);
    } else if (account.kind === "blender_agent") {
      void window.museApi.blenderCheckBin(account.blenderExePath).then(setAgyStatus);
      void window.museApi.agyGetLogs(account.id).then(setAgyLogs);
      setRemoteStatus(null);
    } else {
      setAgyLogs([]);
      setRemoteStatus(null);
    }
  }, [account.id, profileFiles]);

  useEffect(() => {
    if (!isWorker) return;
    const unsub = window.museApi.onEvent((ev) => {
      if (ev.type === "agy:log" && ev.accountId === account.id) {
        setAgyLogs((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.id === ev.entry.id) {
            return [...prev.slice(0, -1), ev.entry];
          }
          const next = [...prev, ev.entry];
          return next.length > 300 ? next.slice(-300) : next;
        });
      }
    });
    return () => unsub();
  }, [account.id, isWorker]);

  useEffect(() => {
    if (isWorker) {
      agyLogBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [agyLogs, isWorker]);

  const state = runtime?.state ?? "OFFLINE";

  // Keep native WebContentsView bounds synchronized only while on the Live sub-tab and not covered by modals.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || suspendView || subTab !== "live" || isWorker) {
      void window.museApi.setViewLayout(null, null);
      return;
    }

    const syncBounds = () => {
      if (!stageRef.current || suspendView || subTab !== "live") return;
      const r = stageRef.current.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return;
      void window.museApi.setViewLayout(account.id, {
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
      });
    };

    void window.museApi.accountStartTab(account.id).then(syncBounds);

    const ro = new ResizeObserver(syncBounds);
    ro.observe(el);
    window.addEventListener("resize", syncBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", syncBounds);
      void window.museApi.setViewLayout(null, null);
    };
  }, [account.id, suspendView, subTab]);

  useEffect(() => {
    if (suspendView || subTab !== "live" || isWorker) return;
    const raf = requestAnimationFrame(() => {
      const el = stageRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return;
      void window.museApi.setViewLayout(account.id, {
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [
    account.id,
    suspendView,
    subTab,
    isWorker,
    editingInfo,
    editingEmail,
    Boolean(inspectOut || testResult || scanMsg),
    state,
  ]);

  const handleInspect = async () => {
    const targetId = account.id;
    setAccountBusy(targetId, true);
    try {
      const res = await window.museApi.accountInspectDom(targetId);
      setInspectOut(res);
    } finally {
      setAccountBusy(targetId, false);
    }
  };

  const handleScanMedia = async () => {
    const targetId = account.id;
    setAccountBusy(targetId, true);
    setScanMsg(null);
    try {
      const count = await window.museApi.accountScanMedia(targetId);
      setScanMsg(`Pindai selesai: ${count} media baru disimpan ke Library.`);
    } catch (err) {
      setScanMsg(`Gagal pindai: ${(err as Error).message}`);
    } finally {
      setAccountBusy(targetId, false);
    }
  };

  const handleTestPrompt = async () => {
    if (!testPrompt.trim() || busy) return;
    const targetId = account.id;
    setAccountBusy(targetId, true);
    setTestResult(null);
    try {
      const res = await window.museApi.accountTestPrompt(targetId, testPrompt.trim());
      setTestResult(res.ok ? `Balasan:\n${res.reply}` : `Gagal: ${res.error}`);
    } finally {
      setAccountBusy(targetId, false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`Hapus akun "${account.label}" (@${account.memberName})?`)) return;
    await window.museApi.setViewLayout(null, null);
    await window.museApi.accountDelete(account.id);
    onDeleted();
  };

  const handleSaveProfile = async () => {
    setProfileMsg("");
    await window.museApi.profileSave(account.id, draftFiles, "Simpan dari editor");
    setProfileMsg("Profil disimpan & snapshot backup dibuat.");
  };

  const handleSyncProfileToMuse = async () => {
    const targetId = account.id;
    const filesSnapshot = draftFiles;
    if (syncingByAccount[targetId]) return;
    setSyncing(true, targetId);
    setProfileMsg("Menyimpan profil lalu menanam ke memori/VM Muse...", targetId);
    setSyncReply(null, targetId);
    try {
      await window.museApi.profileSave(targetId, filesSnapshot, "Sebelum tanam profil ke Muse");
      const prompt = buildSyncProfilePrompt(filesSnapshot);
      const res = await window.museApi.accountTestPrompt(targetId, prompt);
      if (res.ok) {
        setProfileMsg("Profil berhasil ditanam ke Muse (1x)!", targetId);
        if (res.reply) setSyncReply(res.reply, targetId);
      } else {
        setProfileMsg(`Gagal tanam profil: ${res.error || "Unknown error"}`, targetId);
      }
    } catch (err) {
      setProfileMsg(`Gagal tanam profil: ${(err as Error).message}`, targetId);
    } finally {
      setSyncing(false, targetId);
    }
  };

  const handleSwap = async () => {
    if (!swapTarget) return;
    setProfileMsg("");
    await window.museApi.profileSwap(account.id, swapTarget, swapMode);
    setProfileMsg(`Profil berhasil di-${swapMode === "move" ? "pindahkan" : "salin"}.`);
  };

  const otherAccounts = allAccounts.filter((a) => a.id !== account.id);

  return (
    <div className="flex h-full flex-col bg-[#F6F4EF]">
      {/* Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-bold text-stone-900">{account.label}</h1>
              <AccountStateBadge state={state} />
              <button
                onClick={() => {
                  setLabelDraft(account.label);
                  setRoleDraft(account.role);
                  setMemberDraft(account.memberName);
                  setEmailDraft(account.loginEmail || account.detectedEmail || "");
                  setEditingEmail(false);
                  setEditingInfo((prev) => !prev);
                }}
                className="inline-flex items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                title="Ubah nama tampilan, peran, @handle Space, atau email"
              >
                <Pencil className="h-2.5 w-2.5" />
                <span>{editingInfo ? "Tutup" : "Edit Info"}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-500">
              <span className="truncate">
                @{account.memberName} · {account.role}
                {runtime?.wsConnected ? " · Bridge WS Aktif" : ""}
              </span>
              {editingEmail ? (
                <span className="inline-flex items-center gap-1">
                  <input
                    autoFocus
                    type="email"
                    value={emailDraft}
                    onChange={(e) => setEmailDraft(e.target.value)}
                    placeholder="email@gmail.com"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void window.museApi
                          .accountUpdate(account.id, { loginEmail: emailDraft.trim() || undefined })
                          .then(() => setEditingEmail(false));
                      } else if (e.key === "Escape") {
                        setEditingEmail(false);
                      }
                    }}
                    className="h-5 w-44 rounded border border-stone-300 bg-white px-1.5 text-[11px] text-stone-800 outline-none focus:border-stone-900"
                  />
                  <button
                    onClick={() =>
                      void window.museApi
                        .accountUpdate(account.id, { loginEmail: emailDraft.trim() || undefined })
                        .then(() => setEditingEmail(false))
                    }
                    className="rounded bg-stone-900 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  >
                    Simpan
                  </button>
                  <button
                    onClick={() => setEditingEmail(false)}
                    className="text-[10px] text-stone-500 hover:text-stone-800"
                  >
                    Batal
                  </button>
                </span>
              ) : (
                <button
                  onClick={() => {
                    setEmailDraft(account.loginEmail || account.detectedEmail || "");
                    setEditingEmail(true);
                  }}
                  className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-700 hover:bg-stone-200"
                  title="Klik untuk isi atau ubah email login akun ini"
                >
                  <Mail className="h-2.5 w-2.5" />
                  <span>{account.loginEmail || account.detectedEmail || "Isi email login"}</span>
                  <Pencil className="h-2.5 w-2.5 opacity-60" />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Sub-tab switcher */}
          <div className="mr-1 flex rounded-lg bg-stone-100 p-0.5">
            <button
              onClick={() => setSubTab("live")}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                subTab === "live" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
              }`}
            >
              {isAgy ? "Worker AGY" : "Tab Live"}
            </button>
            <button
              onClick={() => setSubTab("profile")}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                subTab === "profile" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
              }`}
            >
              Profil &amp; Skills
            </button>
          </div>

          {!isAgy && (
            <select
              value={account.vpnProfileId || "default"}
              onChange={(e) => void window.museApi.accountSetVpnProfile(account.id, e.target.value)}
              className="h-7 rounded-lg border border-stone-200 bg-stone-50 px-2 text-xs font-medium text-stone-700"
              title="Pilih profil WireGuard untuk akun ini"
            >
              <option value="direct">VPN: Direct (Tanpa Proxy)</option>
              {vpnProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  VPN: {p.name} (:{p.socksPort})
                </option>
              ))}
            </select>
          )}

          {state === "NEEDS_HUMAN" && (
            <button
              onClick={() => void window.museApi.accountResume(account.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Play className="h-3.5 w-3.5" />
              Resume
            </button>
          )}
          {(state === "NEEDS_HUMAN" || (runtime?.queueLength ?? 0) > 0) && (
            <button
              onClick={() => void window.museApi.accountClearQueue(account.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              title="Kosongkan antrean tertunda dan reset status akun"
            >
              Kosongkan Antrean
            </button>
          )}
          {subTab === "live" && !isAgy && (
            <>
              <button
                onClick={() => void window.museApi.accountReloadTab(account.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload
              </button>
              <button
                onClick={() => void handleScanMedia()}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                title="Simpan gambar/video di tab ke Library"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Pindai Media
              </button>
              <button
                onClick={() => void handleInspect()}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Selector
              </button>
            </>
          )}
          {!isAgy && (
            <button
              onClick={() =>
                void (state === "OFFLINE"
                  ? window.museApi.accountStartTab(account.id)
                  : window.museApi.accountStopTab(account.id))
              }
              className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              title={state === "OFFLINE" ? "Nyalakan Tab" : "Matikan Tab"}
            >
              <Power className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            onClick={() => void handleDelete()}
            className="rounded-lg border border-stone-200 p-1.5 text-stone-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
            title="Hapus Akun"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Inline Edit Info Bar */}
      {editingInfo && (
        <div className="border-b border-stone-200 bg-stone-50 px-4 py-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (savingInfo) return;
              setSavingInfo(true);
              void window.museApi
                .accountUpdate(account.id, {
                  label: labelDraft.trim() || account.label,
                  role: roleDraft.trim() || account.role,
                  memberName: memberDraft.trim() || account.memberName,
                  loginEmail: emailDraft.trim() || undefined,
                })
                .then(() => setEditingInfo(false))
                .finally(() => setSavingInfo(false));
            }}
            className="grid gap-2 sm:grid-cols-4"
          >
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                Label Tampilan (Sidebar)
              </span>
              <input
                autoFocus
                type="text"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                placeholder="Nama di tab karyawan"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 outline-none focus:border-stone-900"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                Peran / Role
              </span>
              <input
                type="text"
                value={roleDraft}
                onChange={(e) => setRoleDraft(e.target.value)}
                placeholder="Contoh: Lead Coordinator"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 outline-none focus:border-stone-900"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                Nama Anggota Space (@handle)
              </span>
              <input
                type="text"
                value={memberDraft}
                onChange={(e) => setMemberDraft(e.target.value)}
                placeholder="Contoh: Tori Kara"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 outline-none focus:border-stone-900"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                Email Login
              </span>
              <input
                type="email"
                value={emailDraft}
                onChange={(e) => setEmailDraft(e.target.value)}
                placeholder="email@gmail.com"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 outline-none focus:border-stone-900"
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 sm:col-span-4">
              <p className="text-[11px] text-amber-700">
                Catatan: Ubah <strong>Label Tampilan</strong> untuk mengganti nama di tab karyawan. Jika <strong>@handle Space</strong> diubah, klik Re-pair di tab Hubungkan Akun.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingInfo(false)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingInfo}
                  className="rounded bg-stone-900 px-3 py-1 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  {savingInfo ? "Menyimpan..." : "Simpan"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Needs human alert */}
      {state === "NEEDS_HUMAN" && runtime?.lastError && (
        <div className="flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>
              <strong>Perlu Tindakan Manual:</strong> {runtime.lastError}
            </span>
          </div>
          <button
            onClick={() => void window.museApi.accountResume(account.id)}
            className="shrink-0 rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800"
          >
            Sudah Beres, Lanjutkan
          </button>
        </div>
      )}

      {subTab === "live" ? (
        isWorker ? (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="mx-auto max-w-4xl space-y-5">
              {/* Live Console Worker */}
              <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-bold text-stone-900">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          state === "STREAMING" || state === "SENDING"
                            ? "bg-blue-500 animate-pulse"
                            : agyStatus?.ok
                              ? "bg-emerald-500"
                              : "bg-stone-300"
                        }`}
                      />
                      {isBlender
                        ? "Live Console Blender Agent (Tanpa LLM)"
                        : "Live Console AGY CLI (`stream-json`)"}
                    </h2>
                    <p className="mt-0.5 text-xs text-stone-500">
                      {state === "STREAMING" || state === "SENDING"
                        ? runtime?.activePromptPreview || "Sedang bekerja…"
                        : isBlender
                          ? "Standby — mengeksekusi script Python Blender 5.3.1 langsung tanpa LLM & melaporkan hasil/error ke pengirim."
                          : "Standby — aktivitas tool, thinking/response delta, & error tampil real-time di sini."}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isAgy && (
                      <button
                        type="button"
                        onClick={() => {
                          setTerminalMsg("");
                          void window.museApi.agyOpenTerminal(account.id).then((res) => {
                            setTerminalMsg(
                              res.ok
                                ? `Terminal dibuka (${res.command || "agy"})`
                                : `Gagal buka terminal: ${res.error}`,
                            );
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                        title="Buka sesi CLI interaktif AGY di jendela Command Prompt baru"
                      >
                        <Terminal className="h-3.5 w-3.5" />
                        Buka Terminal
                      </button>
                    )}

                    {isAgy && (
                      <button
                        type="button"
                        disabled={remoteBusy}
                        onClick={() => {
                          setRemoteBusy(true);
                          const action = remoteStatus?.running ? "stop" : "start";
                          void window.museApi
                            .agyRemoteControl(action, account.agyCliPath)
                            .then(setRemoteStatus)
                            .finally(() => setRemoteBusy(false));
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                          remoteStatus?.running
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                            : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
                        }`}
                        title={remoteStatus?.raw || "Status agy remote-control"}
                      >
                        <Radio className="h-3.5 w-3.5" />
                        {remoteBusy
                          ? "Remote…"
                          : remoteStatus?.running
                            ? "Remote Control: ON (Stop)"
                            : "Remote Control: OFF (Start)"}
                      </button>
                    )}

                    {(state === "STREAMING" || state === "SENDING") && (
                      <button
                        type="button"
                        onClick={() => void window.museApi.agyCancel(account.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-700"
                        title="Hentikan paksa proses AGY CLI yang sedang berjalan"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Stop
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        void window.museApi.agyClearLogs(account.id).then(() => setAgyLogs([]))
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs text-stone-600 hover:bg-stone-100"
                    >
                      Bersihkan
                    </button>
                  </div>
                </div>

                {terminalMsg && (
                  <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 font-mono text-[11px] text-stone-700">
                    {terminalMsg}
                  </div>
                )}

                {remoteStatus?.raw && (
                  <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-[11px] text-stone-600">
                    <strong>Remote Control:</strong>{" "}
                    <span className="font-mono">{remoteStatus.raw}</span>
                  </div>
                )}

                <div className="h-72 overflow-y-auto rounded-xl bg-stone-950 p-3 font-mono text-[11px] leading-relaxed text-stone-100 space-y-1.5">
                  {agyLogs.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-stone-500">
                      Belum ada aktivitas AGY CLI. Kirim @AGY di Space atau jalankan Uji Kirim di bawah.
                    </div>
                  ) : (
                    agyLogs.map((entry) => {
                      const badgeClass =
                        entry.kind === "error" || entry.kind === "stderr"
                          ? "bg-rose-900/70 text-rose-200"
                          : entry.kind === "result"
                            ? "bg-emerald-900/70 text-emerald-200"
                            : entry.kind === "step" || entry.kind === "init"
                              ? "bg-blue-900/70 text-blue-200"
                              : entry.kind === "start"
                                ? "bg-amber-900/70 text-amber-200"
                                : "bg-stone-800 text-stone-300";
                      const tag =
                        entry.kind === "delta"
                          ? "STREAM"
                          : entry.kind === "result"
                            ? "DONE"
                            : entry.kind.toUpperCase();
                      return (
                        <div key={entry.id} className="flex items-start gap-2">
                          <span className="shrink-0 text-stone-500">
                            {entry.ts.slice(11, 19)}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}
                          >
                            {tag}
                          </span>
                          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-stone-100">
                            {entry.text}
                          </span>
                        </div>
                      );
                    })
                  )}
                  <div ref={agyLogBottomRef} />
                </div>

                {account.agySpaceConvIds && Object.keys(account.agySpaceConvIds).length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-stone-600">
                    <span className="font-semibold text-stone-700">Sesi Space tersimpan:</span>
                    {Object.entries(account.agySpaceConvIds).map(([sid, cid]) => (
                      <span
                        key={sid}
                        className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5"
                      >
                        <span>
                          Space #{sid}: <code className="font-mono">{cid.slice(0, 8)}</code>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void window.museApi.agyOpenTerminal(account.id, Number(sid))
                          }
                          className="text-blue-700 hover:underline font-medium"
                        >
                          Terminal
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void window.museApi.agyResetSpaceConv(account.id, Number(sid))
                          }
                          className="text-rose-600 hover:underline font-medium"
                        >
                          Reset
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-stone-900">
                      {isBlender
                        ? "Blender Agent (Eksekutor Blender 5.3.1 Tanpa LLM)"
                        : "Antigravity CLI Worker (Tanpa Browser)"}
                    </h2>
                    <p className="text-xs text-stone-500">
                      {isBlender
                        ? "Menjalankan blender.exe --background --factory-startup --python secara langsung dari script @Curry & mengembalikan file render atau traceback."
                        : "Menjalankan agy.exe --print di background saat ada pesan Space/Kanban (dengan akses ke Blender MCP, RTX 3050 Ti, & Colab)."}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                      agyStatus?.ok
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-rose-50 text-rose-700 border-rose-200"
                    }`}
                  >
                    {agyStatus
                      ? agyStatus.ok
                        ? isBlender
                          ? agyStatus.version || "Blender Siap"
                          : "agy.exe Siap"
                        : isBlender
                          ? "blender.exe Tidak Ditemukan"
                          : "agy.exe Tidak Ditemukan"
                      : "Memeriksa…"}
                  </span>
                </div>

                {isBlender ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <label>
                      <span className="font-semibold text-stone-700">Path blender.exe (opsional)</span>
                      <input
                        value={blenderExePath}
                        onChange={(e) => setBlenderExePath(e.target.value)}
                        placeholder={
                          agyStatus?.path ||
                          "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe"
                        }
                        className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs"
                      />
                    </label>
                    <label>
                      <span className="font-semibold text-stone-700">Timeout Render (detik)</span>
                      <input
                        type="number"
                        min={30}
                        max={900}
                        value={agyTimeoutSec}
                        onChange={(e) => setAgyTimeoutSec(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                      />
                    </label>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <label>
                    <span className="font-semibold text-stone-700">Workspace Folder AGY</span>
                    <input
                      value={agyWorkspaceDir}
                      onChange={(e) => setAgyWorkspaceDir(e.target.value)}
                      placeholder="c:\Projects\MUSE\blender-studio"
                      className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs"
                    />
                  </label>
                  <label>
                    <span className="font-semibold text-stone-700">Mode Izin CLI</span>
                    <select
                      value={agyPermMode}
                      onChange={(e) => setAgyPermMode(e.target.value as AgyPermissionMode)}
                      className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <option value="skip">Auto-Approve Tools &amp; Blender MCP</option>
                      <option value="auto">Standard Auto</option>
                      <option value="accept-edits">Accept Edits Only</option>
                    </select>
                  </label>
                  <label>
                    <span className="font-semibold text-stone-700">Custom Path agy.exe (opsional)</span>
                    <input
                      value={agyCliPath}
                      onChange={(e) => setAgyCliPath(e.target.value)}
                      placeholder={agyStatus?.path || "Otomatis (%LOCALAPPDATA%\\agy\\bin\\agy.exe)"}
                      className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-xs"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className="font-semibold text-stone-700">Timeout (detik)</span>
                      <input
                        type="number"
                        min={30}
                        max={900}
                        value={agyTimeoutSec}
                        onChange={(e) => setAgyTimeoutSec(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                      />
                    </label>
                    <label>
                      <span className="font-semibold text-stone-700">Model (opsional)</span>
                      <input
                        value={agyModel}
                        onChange={(e) => setAgyModel(e.target.value)}
                        placeholder="Default"
                        className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                      />
                    </label>
                  </div>
                </div>
                )}

                <label className="flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyDirectMention}
                    onChange={(e) => setOnlyDirectMention(e.target.checked)}
                    className="rounded border-stone-300"
                  />
                  Hanya membalas pesan Space jika di-mention <strong>@{account.memberName}</strong> atau ditujukan langsung ke <strong>{account.memberName}</strong>
                </label>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs text-emerald-700">{agySaveMsg}</span>
                  <button
                    onClick={() => {
                      setAgySaveMsg("");
                      void window.museApi
                        .accountUpdate(account.id, {
                          ...(isBlender
                            ? { blenderExePath: blenderExePath.trim() || undefined }
                            : {
                                agyCliPath: agyCliPath.trim() || undefined,
                                agyWorkspaceDir: agyWorkspaceDir.trim(),
                                agyPermissionMode: agyPermMode,
                                agyModel: agyModel.trim() || undefined,
                              }),
                          agyTimeoutSec: Math.max(30, Number(agyTimeoutSec) || 300),
                          onlyDirectMention,
                        })
                        .then(() =>
                          isBlender
                            ? window.museApi.blenderCheckBin(blenderExePath.trim() || undefined)
                            : window.museApi.agyCheckCli(agyCliPath.trim() || undefined),
                        )
                        .then((st) => {
                          setAgyStatus(st);
                          setAgySaveMsg(
                            isBlender
                              ? "Konfigurasi Blender Agent disimpan."
                              : "Konfigurasi AGY CLI disimpan.",
                          );
                        });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {isBlender ? "Simpan Konfigurasi Blender" : "Simpan Konfigurasi AGY"}
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
                <h3 className="text-sm font-bold text-stone-900">Uji Kirim Prompt ke AGY CLI</h3>
                <div className="flex gap-2">
                  <input
                    value={testPrompt}
                    onChange={(e) => setTestPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !busy && testPrompt.trim()) {
                        e.preventDefault();
                        void handleTestPrompt();
                      }
                    }}
                    placeholder="Contoh: Cek apakah Blender MCP tersedia..."
                    className="flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-900"
                  />
                  <button
                    onClick={() => void handleTestPrompt()}
                    disabled={busy || !testPrompt.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busy ? "Menjalankan…" : "Uji Kirim"}
                  </button>
                </div>
                {testResult && (
                  <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl border border-stone-200 bg-stone-50 p-3 font-sans text-xs text-stone-800">
                    {testResult}
                  </pre>
                )}
              </div>
            </div>
          </div>
        ) : (
        <>
          <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-4 py-2">
            <input
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !busy && testPrompt.trim()) {
                  e.preventDefault();
                  void handleTestPrompt();
                }
              }}
              placeholder="Prompt uji langsung ke tab ini…"
              className="flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-stone-900"
            />
            <button
              onClick={() => void handleTestPrompt()}
              disabled={busy || !testPrompt.trim()}
              className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Send className="h-3 w-3" />
              {busy ? "Mengirim…" : "Uji Kirim"}
            </button>
          </div>

          {(inspectOut || testResult || scanMsg) && (
            <div className="max-h-40 overflow-y-auto border-b border-stone-200 bg-amber-50/70 px-4 py-2 text-xs text-stone-800">
              <div className="flex items-center justify-between mb-1">
                <span className="font-bold">Hasil Diagnostik Tab</span>
                <button
                  onClick={() => {
                    setInspectOut(null);
                    setTestResult(null);
                    setScanMsg(null);
                  }}
                  className="text-stone-500 hover:text-stone-900"
                >
                  Tutup
                </button>
              </div>
              {scanMsg && <p className="mb-1 font-medium text-emerald-800">{scanMsg}</p>}
              {inspectOut && (
                <pre className="whitespace-pre-wrap font-mono text-[11px]">
                  {JSON.stringify(inspectOut, null, 2)}
                </pre>
              )}
              {testResult && <pre className="whitespace-pre-wrap font-sans text-xs">{testResult}</pre>}
            </div>
          )}

          <div ref={stageRef} className="relative flex-1 bg-stone-100">
            {state === "OFFLINE" && (
              <div className="flex h-full flex-col items-center justify-center text-sm text-stone-500">
                <p>Tab browser akun ini sedang mati.</p>
                <button
                  onClick={() => void window.museApi.accountStartTab(account.id)}
                  className="mt-3 rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  Buka https://muse.ai
                </button>
              </div>
            )}
          </div>
        </>
        )
      ) : (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-4xl grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Editor */}
            <div className="lg:col-span-2 rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1.5">
                  {(
                    [
                      ["identity", "IDENTITY.md"],
                      ["soul", "SOUL.md"],
                      ["memory", "MEMORY.md"],
                      ["skills", "SKILLS.md"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setActiveFile(key)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-mono font-semibold ${
                        activeFile === key
                          ? "bg-stone-900 text-white"
                          : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-1.5 text-xs font-medium text-stone-700">
                  <input
                    type="checkbox"
                    checked={Boolean(account.injectProfile)}
                    onChange={(e) =>
                      void window.museApi.accountUpdate(account.id, {
                        injectProfile: e.target.checked,
                      })
                    }
                  />
                  Suntikkan otomatis ke tugas/Space
                </label>
              </div>

              <textarea
                rows={15}
                value={draftFiles[activeFile]}
                onChange={(e) =>
                  setDraftFiles((prev) => ({ ...prev, [activeFile]: e.target.value }))
                }
                className="w-full rounded-xl border border-stone-300 bg-stone-50 p-3 font-mono text-xs text-stone-800 outline-none focus:border-stone-900 focus:bg-white"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-emerald-700">{profileMsg}</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => void window.museApi.profileExportZip(account.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Ekspor ZIP
                  </button>
                  <button
                    onClick={() => void window.museApi.profileImportZip(account.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Impor ZIP
                  </button>
                  <button
                    onClick={() => void handleSaveProfile()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Simpan Profil
                  </button>
                  <button
                    onClick={() => void handleSyncProfileToMuse()}
                    disabled={syncingProfile}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                    title="Simpan lalu kirim IDENTITY, SOUL, MEMORY, SKILLS 1x ke chat Muse agar ditanam ke memori/VM-nya"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {syncingProfile ? "Menanam..." : "Tanam Profil ke Muse (1x)"}
                  </button>
                </div>
              </div>
              {syncReply && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 whitespace-pre-wrap">
                  <div className="mb-1 font-semibold">Konfirmasi dari {account.label}:</div>
                  {syncReply}
                </div>
              )}
            </div>

            {/* Snapshots & Account Swap */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-900">
                    <Archive className="h-3.5 w-3.5" />
                    Snapshot Backup ({snapshots.length}/30)
                  </span>
                  <button
                    onClick={() =>
                      void window.museApi.profileCreateSnapshot(account.id, "Backup manual")
                    }
                    className="rounded-md bg-stone-100 px-2 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-200"
                  >
                    + Backup
                  </button>
                </div>
                <div className="max-h-52 overflow-y-auto space-y-1.5">
                  {snapshots.length === 0 ? (
                    <div className="text-xs text-stone-400">Belum ada snapshot.</div>
                  ) : (
                    snapshots.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between rounded-lg border border-stone-100 bg-stone-50 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-stone-800">{s.label}</div>
                          <div className="text-[10px] text-stone-400">
                            {s.createdAt.slice(0, 19).replace("T", " ")}
                          </div>
                        </div>
                        <button
                          onClick={() =>
                            void window.museApi.profileRestoreSnapshot(account.id, s.id)
                          }
                          className="ml-2 inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-stone-700 border border-stone-200 hover:bg-stone-100"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Pulihkan
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-2.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-900">
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  Pindah / Salin ke Akun Lain
                </div>
                {otherAccounts.length === 0 ? (
                  <p className="text-xs text-stone-400">
                    Tambahkan akun Muse kedua untuk memindahkan profil ini.
                  </p>
                ) : (
                  <>
                    <select
                      value={swapTarget}
                      onChange={(e) => setSwapTarget(e.target.value)}
                      className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Pilih akun tujuan…</option>
                      {otherAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label} (@{a.memberName})
                        </option>
                      ))}
                    </select>
                    <select
                      value={swapMode}
                      onChange={(e) => setSwapMode(e.target.value as "copy" | "move")}
                      className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                    >
                      <option value="copy">Salin (Akun ini tetap menyimpan profil)</option>
                      <option value="move">Pindahkan (Backup &amp; reset akun ini)</option>
                    </select>
                    <button
                      onClick={() => void handleSwap()}
                      disabled={!swapTarget}
                      className="w-full rounded-lg bg-stone-900 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                    >
                      Jalankan Swap
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
