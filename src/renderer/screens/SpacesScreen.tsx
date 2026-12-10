import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CornerDownRight,
  ExternalLink,
  FolderPlus,
  Kanban,
  Link2,
  LogOut,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { parseSpaceMessageDisplay, type SpaceMediaAttachment } from "../../shared/routing";
import type {
  AccountRuntime,
  BridgeMessage,
  BridgeSession,
  BridgeSpace,
  MuseAccount,
} from "../../shared/types";
import { MentionTextarea, type MentionCandidate } from "../components/MentionTextarea";
import { AccountStateBadge } from "../components/StatusBadge";

function renderFormattedParagraphs(text: string) {
  const renderInline = (line: string) => {
    const parts = line.split(/(\*\*[^*\r\n]+?\*\*)/g);
    return parts.map((part, idx) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      ) : (
        <span key={idx}>{part}</span>
      ),
    );
  };

  return (
    <div className="space-y-2">
      {text.split(/\n{2,}/).map((block, bIdx) => (
        <p key={bIdx} className="whitespace-pre-wrap break-words">
          {block.split("\n").map((line, lIdx, arr) => (
            <span key={lIdx}>
              {renderInline(line)}
              {lIdx < arr.length - 1 && <br />}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

interface SpacesScreenProps {
  bridgeUrl: string;
  session: BridgeSession | null;
  spaces: BridgeSpace[];
  selectedSpaceId: number | null;
  accounts: MuseAccount[];
  runtimes: Record<string, AccountRuntime>;
  pausedSpaces: number[];
  liveMessage: BridgeMessage | null;
  onRefreshSpaces: () => Promise<void>;
  onSelectSpace: (spaceId: number) => void;
  onOpenAccount: (accountId: string) => void;
  onOpenKanban?: (spaceId: number) => void;
  onLogout: () => Promise<void>;
}

export function SpacesScreen(props: SpacesScreenProps) {
  const {
    bridgeUrl,
    session,
    spaces,
    selectedSpaceId,
    accounts,
    runtimes,
    pausedSpaces,
    liveMessage,
    onRefreshSpaces,
    onSelectSpace,
    onOpenAccount,
    onOpenKanban,
    onLogout,
  } = props;

  const [loginCode, setLoginCode] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState("");

  const [messages, setMessages] = useState<BridgeMessage[]>([]);
  const [typingMembers, setTypingMembers] = useState<string[]>([]);
  const [recipient, setRecipient] = useState("semua");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [pairingBusyId, setPairingBusyId] = useState<string | null>(null);
  const [manualMember, setManualMember] = useState("");
  const [actionError, setActionError] = useState("");
  const [driveInitMsg, setDriveInitMsg] = useState("");
  const [driveInitBusy, setDriveInitBusy] = useState(false);
  const [previewMedia, setPreviewMedia] = useState<SpaceMediaAttachment | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const activeSpace = spaces.find((s) => s.id === selectedSpaceId) ?? spaces[0] ?? null;
  const isPaused = activeSpace ? pausedSpaces.includes(activeSpace.id) : false;

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const seen = new Set<string>();
    const list: MentionCandidate[] = [];
    for (const acc of accounts) {
      const key = acc.memberName.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push({ handle: acc.memberName, label: acc.label, detail: acc.role });
    }
    if (activeSpace) {
      for (const m of activeSpace.members) {
        const key = m.name.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        list.push({ handle: m.name, detail: m.pairStatus || "Space" });
      }
    }
    return list;
  }, [accounts, activeSpace]);

  const loadSpaceData = async (spaceId: number) => {
    try {
      const [hist, typ] = await Promise.all([
        window.museApi.bridgeFetchHistory(spaceId, 100),
        window.museApi.bridgeFetchTyping(spaceId),
      ]);
      setMessages(hist);
      setTypingMembers(typ);
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  useEffect(() => {
    if (!session || !activeSpace) {
      setMessages([]);
      setTypingMembers([]);
      return;
    }
    void loadSpaceData(activeSpace.id);
    const iv = setInterval(() => {
      void loadSpaceData(activeSpace.id);
    }, 3500);
    return () => clearInterval(iv);
  }, [session?.session, activeSpace?.id]);

  useEffect(() => {
    if (!liveMessage || !activeSpace || liveMessage.spaceId !== activeSpace.id) return;
    setMessages((prev) => {
      if (prev.some((m) => m.id === liveMessage.id)) return prev;
      return [...prev, liveMessage];
    });
  }, [liveMessage, activeSpace?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, typingMembers.length]);

  const handleExchangeCode = async () => {
    if (!loginCode.trim()) return;
    setLoginBusy(true);
    setLoginErr("");
    try {
      await window.museApi.bridgeExchangeCode(loginCode.trim());
      setLoginCode("");
    } catch (err) {
      setLoginErr((err as Error).message);
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSend = async () => {
    if (!activeSpace || !draft.trim() || sending) return;
    setSending(true);
    setActionError("");
    try {
      await window.museApi.bridgePostOwner(activeSpace.id, draft.trim(), recipient);
      setDraft("");
      await loadSpaceData(activeSpace.id);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const handleAutoPair = async (accountId: string, forceRepair = false) => {
    if (!activeSpace) return;
    setPairingBusyId(accountId);
    setActionError("");
    try {
      await window.museApi.bridgeAutoPair(accountId, activeSpace.id, forceRepair);
      await onRefreshSpaces();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setPairingBusyId(null);
    }
  };

  const handleAddManualMember = async () => {
    if (!activeSpace || !manualMember.trim()) return;
    setActionError("");
    try {
      await window.museApi.bridgeAddMember(activeSpace.id, manualMember.trim());
      setManualMember("");
      await onRefreshSpaces();
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const handleDeleteSpace = async () => {
    if (!activeSpace) return;
    if (!window.confirm(`Hapus Space "${activeSpace.name}"?`)) return;
    await window.museApi.bridgeDeleteSpace(activeSpace.id);
    const next = spaces.find((s) => s.id !== activeSpace.id);
    if (next) onSelectSpace(next.id);
  };

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-7 shadow-sm">
          <div className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 border border-amber-200">
            <Link2 className="h-3.5 w-3.5" />
            Bridge · {bridgeUrl}
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight text-stone-900">
            Hubungkan ke Muse Bridge API
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-stone-600">
            Masuk dengan akun Google pemilik Anda untuk menyinkronkan seluruh{" "}
            <strong>Spaces</strong> antara desktop ini, tab Muse, dan aplikasi HP Android.
          </p>

          <div className="mt-5 space-y-4">
            <button
              onClick={() => window.museApi.openExternal(`${bridgeUrl}/auth/google/login`)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-stone-800 transition"
            >
              <ExternalLink className="h-4 w-4" />
              1. Buka Login Google di Browser
            </button>

            <div className="rounded-xl bg-stone-50 p-4 border border-stone-200">
              <label className="block text-xs font-semibold text-stone-700">
                2. Tempel kode sekali pakai dari browser:
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  value={loginCode}
                  onChange={(e) => setLoginCode(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleExchangeCode()}
                  placeholder="Contoh: 7a9f2c1b"
                  className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
                <button
                  onClick={() => void handleExchangeCode()}
                  disabled={loginBusy || !loginCode.trim()}
                  className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {loginBusy ? "Memproses…" : "Masuk"}
                </button>
              </div>
              {loginErr && <p className="mt-2 text-xs text-rose-600">{loginErr}</p>}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!activeSpace) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <Users className="h-10 w-10 text-stone-400" />
        <h2 className="mt-3 text-lg font-bold text-stone-900">Belum ada Space</h2>
        <p className="mt-1 max-w-md text-sm text-stone-500">
          Klik ikon <strong>+</strong> di samping menu Spaces pada bilah kiri untuk membuat ruang
          kolaborasi pertama bagi akun Muse Anda.
        </p>
        <button
          onClick={() => void onLogout()}
          className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
        >
          <LogOut className="h-3.5 w-3.5" />
          Keluar ({session.email})
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[#F6F4EF]">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-base font-bold text-stone-900">{activeSpace.name}</h1>
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
              Space #{activeSpace.id}
            </span>
            {isPaused && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                Auto-Reply Dijeda
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {activeSpace.members.map((m) => (
              <span
                key={m.name}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                  m.pairStatus === "paired"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-stone-200 bg-stone-50 text-stone-600"
                }`}
              >
                {m.pairStatus === "paired" && <CheckCircle2 className="h-3 w-3" />}@{m.name}
              </span>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={driveInitBusy}
            onClick={() => {
              setActionError("");
              setDriveInitMsg("");
              setDriveInitBusy(true);
              void window.museApi
                .driveInitSpaceFolder(activeSpace.id, activeSpace.name)
                .then((res) => {
                  if (res.ok && res.projectDir) {
                    setDriveInitMsg(
                      `Folder Drive siap: ${res.projectDir} (${res.subfolders?.join(", ") || "5 subfolder"})`,
                    );
                  } else {
                    setActionError(res.error || "Gagal membuat folder Drive Space.");
                  }
                })
                .catch((err) => setActionError((err as Error).message))
                .finally(() => setDriveInitBusy(false));
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
            title="Buat folder Google Drive khusus Space ini (01-Research, 02-Scripts, 03-Illustrations, 04-Blender, 05-Renders)"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {driveInitBusy ? "Menyiapkan…" : "Init Folder Drive"}
          </button>
          {onOpenKanban && (
            <button
              onClick={() => onOpenKanban(activeSpace.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              title="Buka papan Kanban khusus Space ini"
            >
              <Kanban className="h-3.5 w-3.5" />
              Kanban
            </button>
          )}
          {!accounts.some((a) => a.kind === "blender_agent" && a.linkedSpaceIds.includes(activeSpace.id)) && (
            <button
              onClick={() => {
                setActionError("");
                void window.museApi
                  .blenderCreateAndPair(activeSpace.id)
                  .then(() => onRefreshSpaces())
                  .catch((err) => setActionError((err as Error).message));
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-800 hover:bg-orange-100"
              title="Pasang Blender Agent (@Blender) ke Space ini (eksekutor Blender 5.3.1 langsung tanpa LLM)"
            >
              + Pasang @Blender
            </button>
          )}
          {!accounts.some((a) => a.kind === "agy_cli" && a.linkedSpaceIds.includes(activeSpace.id)) && (
            <button
              onClick={() => {
                setActionError("");
                void window.museApi
                  .agyCreateAndPair(activeSpace.id)
                  .then(() => onRefreshSpaces())
                  .catch((err) => setActionError((err as Error).message));
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
              title="Pasang worker background Antigravity (@AGY) ke Space ini (otomatis membalas saat di-mention @AGY)"
            >
              + Pasang @AGY
            </button>
          )}
          <button
            onClick={() => setLinkModalOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Hubungkan Akun
          </button>
          <button
            onClick={() => void window.museApi.bridgeToggleSpacePause(activeSpace.id, !isPaused)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              isPaused
                ? "bg-emerald-600 text-white hover:bg-emerald-700"
                : "border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
            }`}
          >
            {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {isPaused ? "Lanjutkan Auto" : "Jeda Auto"}
          </button>
          <button
            onClick={() => void loadSpaceData(activeSpace.id)}
            className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
            title="Segarkan chat"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            onClick={() => void handleDeleteSpace()}
            className="rounded-lg border border-stone-200 p-1.5 text-stone-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
            title="Hapus Space"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Linked local account status strip */}
      {(() => {
        const linked = accounts.filter((a) => a.linkedSpaceIds.includes(activeSpace.id));
        if (linked.length === 0) return null;
        return (
          <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 bg-stone-50/90 px-5 py-2 text-xs">
            {linked.map((acc) => {
              const rt = runtimes[acc.id];
              const st = rt?.state ?? "OFFLINE";
              const qLen = rt?.queueLength ?? 0;
              const isAgy = acc.kind === "agy_cli";
              const threadUrl = acc.spaceThreadUrls?.[String(activeSpace.id)];
              const agyConvId = acc.agySpaceConvIds?.[String(activeSpace.id)];
              return (
                <div
                  key={acc.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1"
                >
                  <span className="font-semibold text-stone-800">
                    {acc.label} (@{acc.memberName})
                  </span>
                  {(acc.loginEmail || acc.detectedEmail) && (
                    <span className="text-[10px] text-stone-500 font-mono">
                      {acc.loginEmail || acc.detectedEmail}
                    </span>
                  )}
                  {isAgy && (
                    <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                      AGY CLI
                    </span>
                  )}
                  <AccountStateBadge state={st} />
                  {!isAgy && threadUrl && (
                    <span
                      className="rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700"
                      title={threadUrl}
                    >
                      Sidechat terikat
                    </span>
                  )}
                  {isAgy && agyConvId && (
                    <span
                      className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700"
                      title={`Conversation ID: ${agyConvId}`}
                    >
                      Sesi AGY aktif
                    </span>
                  )}
                  {qLen > 0 && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      {qLen} antrean
                    </span>
                  )}
                  {st === "NEEDS_HUMAN" && rt?.lastError && (
                    <span className="max-w-xs truncate text-[11px] font-medium text-rose-700" title={rt.lastError}>
                      {rt.lastError}
                    </span>
                  )}
                  <button
                    onClick={() => onOpenAccount(acc.id)}
                    className="rounded border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                  >
                    {isAgy ? "Atur AGY" : "Buka Tab"}
                  </button>
                  {isAgy && agyConvId && (
                    <button
                      onClick={() => void window.museApi.agyResetSpaceConv(acc.id, activeSpace.id)}
                      className="rounded border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-100"
                      title="Reset sesi percakapan AGY CLI untuk Space ini"
                    >
                      Reset Sesi
                    </button>
                  )}
                  {!isAgy &&
                    (threadUrl ? (
                      <button
                        onClick={() => void window.museApi.accountResetSpaceThread(acc.id, activeSpace.id)}
                        className="rounded border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-100"
                        title="Lepas sidechat terikat agar pesan Space berikutnya memulai chat baru"
                      >
                        Reset Sidechat
                      </button>
                    ) : (
                      rt?.pageLoaded && (
                        <button
                          onClick={() =>
                            void window.museApi
                              .accountPinSpaceThread(acc.id, activeSpace.id)
                              .catch((err) => setActionError((err as Error).message))
                          }
                          className="rounded border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-100"
                          title="Ikat sidechat yang sedang terbuka di tab akun untuk Space ini"
                        >
                          Ikat Tab Ini
                        </button>
                      )
                    ))}
                  {st === "NEEDS_HUMAN" && (
                    <button
                      onClick={() => void window.museApi.accountResume(acc.id)}
                      className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
                    >
                      Resume
                    </button>
                  )}
                  {(st === "NEEDS_HUMAN" || qLen > 0) && (
                    <button
                      onClick={() => void window.museApi.accountClearQueue(acc.id)}
                      className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      Kosongkan Antrean
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Optional 1-click link panel */}
      {linkModalOpen && (
        <div className="border-b border-stone-200 bg-amber-50/60 px-5 py-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-stone-800">
              1-Klik Hubungkan &amp; Auto-Pair Akun Muse Lokal ke Space ini
            </span>
            <button
              onClick={() => setLinkModalOpen(false)}
              className="text-xs font-medium text-stone-500 hover:text-stone-900"
            >
              Tutup
            </button>
          </div>
          {accounts.length === 0 ? (
            <p className="text-xs text-stone-600">
              Belum ada akun Muse lokal. Tambahkan dulu lewat tombol <strong>+</strong> di samping
              Akun Muse pada bilah kiri.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {accounts.map((acc) => {
                const linked = acc.linkedSpaceIds.includes(activeSpace.id);
                const busy = pairingBusyId === acc.id;
                return (
                  <div
                    key={acc.id}
                    className="flex items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-stone-800">
                      {acc.label} (@{acc.memberName})
                      {(acc.loginEmail || acc.detectedEmail) && (
                        <span className="ml-1.5 font-normal text-[11px] text-stone-500">
                          · {acc.loginEmail || acc.detectedEmail}
                        </span>
                      )}
                    </span>
                    {linked ? (
                      <>
                        <span className="text-emerald-600 font-medium">Terhubung</span>
                        <button
                          onClick={() => void handleAutoPair(acc.id, true)}
                          disabled={busy}
                          className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-200"
                        >
                          {busy ? "…" : "Re-pair"}
                        </button>
                        <button
                          onClick={() =>
                            void window.museApi.bridgeUnlinkSpace(acc.id, activeSpace.id)
                          }
                          className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                        >
                          Putus
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => void handleAutoPair(acc.id, false)}
                        disabled={busy}
                        className="rounded bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-700 disabled:opacity-50"
                      >
                        {busy ? "Menghubungkan…" : "Hubungkan & Pair"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <input
              value={manualMember}
              onChange={(e) => setManualMember(e.target.value)}
              placeholder="Atau tambah nama anggota manual…"
              className="w-60 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-stone-900"
            />
            <button
              onClick={() => void handleAddManualMember()}
              className="rounded-lg bg-stone-800 px-3 py-1 text-xs font-medium text-white hover:bg-stone-700"
            >
              Tambah Anggota
            </button>
          </div>
        </div>
      )}

      {driveInitMsg && (
        <div className="flex items-center justify-between bg-emerald-50 border-b border-emerald-200 px-5 py-2 text-xs text-emerald-800">
          <span className="font-mono">{driveInitMsg}</span>
          <button
            type="button"
            onClick={() => setDriveInitMsg("")}
            className="ml-3 text-emerald-700 hover:text-emerald-950 font-semibold"
          >
            Tutup
          </button>
        </div>
      )}

      {actionError && (
        <div className="bg-rose-50 border-b border-rose-200 px-5 py-2 text-xs text-rose-700">
          {actionError}
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-stone-400">
            Belum ada pesan di Space ini. Kirim pesan pertama untuk memulai kolaborasi.
          </div>
        ) : (
          messages.map((m) => {
            const ownerName = session.email.split("@")[0];
            const isOwner = m.from === ownerName || m.from.toLowerCase() === "pemilik";
            const parsed = parseSpaceMessageDisplay(m.text);
            return (
              <div
                key={m.id}
                className={`flex flex-col ${isOwner ? "items-end" : "items-start"}`}
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                  <span className="font-semibold text-stone-700">{m.from}</span>
                  {m.to.toLowerCase() !== "semua" ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      <CornerDownRight className="h-2.5 w-2.5" />
                      @{m.to}
                    </span>
                  ) : (
                    <span>→ {m.to}</span>
                  )}
                  {parsed.hop !== null && (
                    <span className="rounded-full bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                      Hop #{parsed.hop}
                    </span>
                  )}
                  <span>·</span>
                  <span>{m.ts?.slice(11, 19) || ""}</span>
                </div>
                <div
                  className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-2xs ${
                    isOwner
                      ? "bg-stone-900 text-stone-50"
                      : "border border-stone-200 bg-white text-stone-800"
                  }`}
                >
                  {parsed.mainText && renderFormattedParagraphs(parsed.mainText)}
                  {parsed.media.length > 0 && (
                    <div
                      className={`${parsed.mainText ? "mt-2.5" : ""} grid gap-2 ${
                        parsed.media.length > 1 ? "grid-cols-2" : "grid-cols-1"
                      }`}
                    >
                      {parsed.media.map((item) => (
                        <div
                          key={item.id}
                          className="overflow-hidden rounded-xl border border-stone-200 bg-stone-50 p-1.5"
                        >
                          {item.kind === "video" ? (
                            <video
                              src={`muse-media://${item.id}`}
                              controls
                              preload="metadata"
                              className="max-h-64 w-full rounded-lg bg-black"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPreviewMedia(item)}
                              className="block w-full overflow-hidden rounded-lg bg-stone-100"
                              title="Klik untuk perbesar gambar"
                            >
                              <img
                                src={`muse-media://${item.id}`}
                                alt={item.fileName}
                                className="max-h-72 w-full rounded-lg object-contain transition hover:opacity-95 cursor-zoom-in"
                              />
                            </button>
                          )}
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-1 px-1 text-[10px] text-stone-500">
                            <span className="truncate font-mono">{item.fileName}</span>
                            {item.drivePath && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-800">
                                Drive: {item.drivePath}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {parsed.handoff && (
                    <div
                      className={`${parsed.mainText ? "mt-2.5" : ""} rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-xs text-amber-950`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                        <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                        <span>Handoff ke @{parsed.handoff.target}</span>
                      </div>
                      <div className="mt-1 whitespace-pre-wrap text-amber-900/90">
                        {parsed.handoff.note || `Giliran diteruskan ke @${parsed.handoff.target}.`}
                      </div>
                    </div>
                  )}
                  {parsed.capNotice && (
                    <div className="mt-2 text-[11px] font-medium text-amber-700">
                      {parsed.capNotice}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {typingMembers.length > 0 && (
          <div className="flex items-center gap-2 text-xs text-stone-500 italic">
            <span className="inline-block h-2 w-2 rounded-full bg-blue-500 animate-pulse" />
            {typingMembers.join(", ")} sedang mengetik…
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="border-t border-stone-200 bg-white px-5 py-3">
        <div className="flex items-end gap-2.5">
          <select
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            className="h-10 rounded-xl border border-stone-300 bg-stone-50 px-3 text-xs font-semibold text-stone-800 outline-none focus:border-stone-900"
          >
            <option value="semua">Ke: semua</option>
            {activeSpace.members.map((m) => (
              <option key={m.name} value={m.name}>
                Ke: @{m.name}
              </option>
            ))}
          </select>
          <MentionTextarea
            wrapperClassName="flex-1"
            rows={2}
            value={draft}
            onChange={setDraft}
            candidates={mentionCandidates}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={`Kirim instruksi ke ${recipient === "semua" ? "semua anggota" : "@" + recipient} (ketik @ untuk sebut anggota, Enter untuk kirim)…`}
            className="w-full resize-none rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-2 text-sm outline-none focus:border-stone-900 focus:bg-white"
          />
          <button
            onClick={() => void handleSend()}
            disabled={sending || !draft.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-stone-900 px-4 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            Kirim
          </button>
        </div>
      </div>

      {/* Media Lightbox Modal */}
      {previewMedia && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setPreviewMedia(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-2xl bg-white p-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-4 border-b border-stone-200 pb-2 text-xs text-stone-700">
              <span className="truncate font-mono font-semibold">
                {previewMedia.fileName}
                {previewMedia.drivePath ? ` · Drive: ${previewMedia.drivePath}` : ""}
              </span>
              <button
                type="button"
                onClick={() => setPreviewMedia(null)}
                className="rounded-lg p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={`muse-media://${previewMedia.id}`}
              alt={previewMedia.fileName}
              className="max-h-[78vh] w-auto rounded-lg object-contain mx-auto"
            />
          </div>
        </div>
      )}
    </div>
  );
}
