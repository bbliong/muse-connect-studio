import {
  Bot,
  Cpu,
  FolderOpen,
  Globe,
  ListChecks,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type {
  AccountRuntime,
  BridgeSession,
  BridgeSpace,
  GpuLocalInfo,
  GpuWorker,
  MuseAccount,
  VpnPoolStatus,
  VpnProfile,
  VpnStatusInfo,
} from "../../shared/types";
import { AccountStateBadge, VpnStatusBadge } from "./StatusBadge";

export type NavTarget =
  | { kind: "spaces"; spaceId: number | null }
  | { kind: "account"; accountId: string }
  | { kind: "tasks"; spaceId?: number | "all" | "none" }
  | { kind: "library" }
  | { kind: "gpu" }
  | { kind: "settings" };

interface SidebarProps {
  nav: NavTarget;
  onSelectNav: (nav: NavTarget) => void;
  bridgeSession: BridgeSession | null;
  spaces: BridgeSpace[];
  accounts: MuseAccount[];
  runtimes: Record<string, AccountRuntime>;
  vpn: VpnStatusInfo;
  vpnProfiles: VpnProfile[];
  vpnPool: VpnPoolStatus;
  activeTasksCount: number;
  libraryCount: number;
  gpuLocal: GpuLocalInfo | null;
  gpuWorkers: GpuWorker[];
  onAddSpace: () => void;
  onAddAccount: () => void;
  onToggleVpn: () => void;
  onCheckIp: () => void;
  checkingIp: boolean;
}

export function Sidebar(props: SidebarProps) {
  const {
    nav,
    onSelectNav,
    bridgeSession,
    spaces,
    accounts,
    runtimes,
    vpn,
    vpnProfiles,
    vpnPool,
    activeTasksCount,
    libraryCount,
    gpuLocal,
    gpuWorkers,
    onAddSpace,
    onAddAccount,
    onToggleVpn,
    onCheckIp,
    checkingIp,
  } = props;

  const onlineColab = gpuWorkers.filter((w) => w.status !== "offline").length;
  const activeVpnCount = Object.values(vpnPool.profiles).filter((p) => p.status === "running").length;

  return (
    <aside className="flex h-full w-68 shrink-0 flex-col border-r border-stone-200/90 bg-[#FCFBF8]">
      {/* Brand header */}
      <div className="border-b border-stone-200/80 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-stone-900 text-amber-300 shadow-sm">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold tracking-tight text-stone-900">
              Muse Connect Studio
            </div>
            <div className="truncate text-[11px] text-stone-500">
              {bridgeSession ? bridgeSession.email : "Belum terhubung ke Bridge"}
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable navigation */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {/* Core workspace sections */}
        <div className="space-y-1">
          <button
            onClick={() => onSelectNav({ kind: "tasks" })}
            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
              nav.kind === "tasks"
                ? "bg-stone-900 text-white shadow-xs"
                : "text-stone-700 hover:bg-stone-100"
            }`}
          >
            <span className="flex items-center gap-2">
              <ListChecks className="h-4 w-4 shrink-0" />
              <span>Tugas &amp; Batch</span>
            </span>
            {activeTasksCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  nav.kind === "tasks" ? "bg-amber-400 text-stone-950" : "bg-amber-500 text-white"
                }`}
              >
                {activeTasksCount}
              </span>
            )}
          </button>

          <button
            onClick={() => onSelectNav({ kind: "library" })}
            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
              nav.kind === "library"
                ? "bg-stone-900 text-white shadow-xs"
                : "text-stone-700 hover:bg-stone-100"
            }`}
          >
            <span className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 shrink-0" />
              <span>Library Lokal</span>
            </span>
            {libraryCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  nav.kind === "library" ? "bg-white/20 text-white" : "bg-stone-200/70 text-stone-600"
                }`}
              >
                {libraryCount}
              </span>
            )}
          </button>

          <button
            onClick={() => onSelectNav({ kind: "gpu" })}
            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
              nav.kind === "gpu"
                ? "bg-stone-900 text-white shadow-xs"
                : "text-stone-700 hover:bg-stone-100"
            }`}
          >
            <span className="flex items-center gap-2">
              <Cpu className="h-4 w-4 shrink-0" />
              <span>GPU Laptop &amp; Colab</span>
            </span>
            {(gpuLocal?.detected || onlineColab > 0) && (
              <span
                className={`h-2 w-2 rounded-full ${
                  onlineColab > 0 ? "bg-emerald-500" : "bg-amber-500"
                }`}
                title="GPU / Worker tersedia"
              />
            )}
          </button>
        </div>

        {/* Spaces section */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">
              Spaces
            </span>
            {bridgeSession && (
              <button
                onClick={onAddSpace}
                className="rounded-md p-1 text-stone-500 hover:bg-stone-200/60 hover:text-stone-900"
                title="Buat Space baru"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {!bridgeSession ? (
            <button
              onClick={() => onSelectNav({ kind: "spaces", spaceId: null })}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                nav.kind === "spaces"
                  ? "bg-stone-900 text-white shadow-xs"
                  : "text-stone-600 hover:bg-stone-100"
              }`}
            >
              <MessageSquare className="h-4 w-4 shrink-0" />
              <span>Hubungkan muse.bbliong.io</span>
            </button>
          ) : spaces.length === 0 ? (
            <button
              onClick={onAddSpace}
              className="flex w-full items-center gap-2 rounded-lg border border-dashed border-stone-300 px-2.5 py-2 text-xs text-stone-500 hover:border-stone-400 hover:text-stone-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Buat Space pertama</span>
            </button>
          ) : (
            <div className="space-y-0.5">
              {spaces.map((sp) => {
                const active = nav.kind === "spaces" && nav.spaceId === sp.id;
                return (
                  <button
                    key={sp.id}
                    onClick={() => onSelectNav({ kind: "spaces", spaceId: sp.id })}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                      active
                        ? "bg-stone-900 text-white shadow-xs"
                        : "text-stone-700 hover:bg-stone-100"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{sp.name}</span>
                    </span>
                    <span
                      className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] ${
                        active ? "bg-white/20 text-white" : "bg-stone-200/70 text-stone-600"
                      }`}
                    >
                      {sp.members.length}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Muse Accounts section */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">
              Karyawan / Akun ({accounts.length})
            </span>
            <button
              onClick={onAddAccount}
              className="rounded-md p-1 text-stone-500 hover:bg-stone-200/60 hover:text-stone-900"
              title="Tambah Akun Muse"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {accounts.length === 0 ? (
            <button
              onClick={onAddAccount}
              className="flex w-full items-center gap-2 rounded-lg border border-dashed border-stone-300 px-2.5 py-2 text-xs text-stone-500 hover:border-stone-400 hover:text-stone-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Tambah akun Muse</span>
            </button>
          ) : (
            <div className="space-y-1">
              {accounts.map((acc) => {
                const rt = runtimes[acc.id];
                const state = rt?.state ?? "OFFLINE";
                const active = nav.kind === "account" && nav.accountId === acc.id;
                const isAgy = acc.kind === "agy_cli";
                const emailLabel = acc.loginEmail || acc.detectedEmail || "";
                const vpnProf = isAgy
                  ? "AGY CLI"
                  : acc.vpnProfileId === "direct"
                    ? "Direct"
                    : vpnProfiles.find((p) => p.id === (acc.vpnProfileId || "default"))?.name ||
                      "Default";
                return (
                  <button
                    key={acc.id}
                    onClick={() => onSelectNav({ kind: "account", accountId: acc.id })}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition ${
                      active
                        ? "bg-amber-100/90 text-stone-900 ring-1 ring-amber-300/80"
                        : "text-stone-700 hover:bg-stone-100"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <AccountStateBadge state={state} compact />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold">{acc.label}</span>
                          {isAgy && (
                            <span className="rounded bg-indigo-100 px-1 py-0.2 text-[9px] font-bold text-indigo-700">
                              AGY
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[10px] text-stone-500">
                          @{acc.memberName} · {vpnProf}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-stone-400">
                          <Mail className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">
                            {emailLabel || "Email login belum diisi"}
                          </span>
                        </div>
                      </div>
                    </div>
                    {rt && rt.queueLength > 0 && (
                      <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        {rt.queueLength}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom WireGuard VPN Widget & Settings */}
      <div className="border-t border-stone-200/80 p-3 space-y-2">
        <div className="rounded-xl border border-stone-200 bg-white p-2.5 shadow-2xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {vpn.status === "running" ? (
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              ) : vpn.status === "error" || vpn.status === "needs_config" ? (
                <ShieldAlert className="h-4 w-4 text-amber-600" />
              ) : (
                <Shield className="h-4 w-4 text-stone-400" />
              )}
              <VpnStatusBadge status={vpn.status} />
            </div>
            <button
              onClick={onToggleVpn}
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                vpn.enabled
                  ? "bg-stone-900 text-white hover:bg-stone-700"
                  : "bg-stone-100 text-stone-700 hover:bg-stone-200"
              }`}
            >
              {vpn.enabled ? "ON" : "OFF"}
            </button>
          </div>

          <div className="mt-1.5 flex items-center justify-between text-[11px] text-stone-500">
            <span className="truncate">
              {vpn.lastIp?.ok && vpn.lastIp.ip
                ? `${vpn.lastIp.ip} (${vpn.lastIp.country || "?"})`
                : `${activeVpnCount}/${vpnProfiles.length} tunnel aktif`}
            </span>
            <button
              onClick={onCheckIp}
              disabled={checkingIp}
              className="ml-1 inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-stone-700 hover:text-stone-950 disabled:opacity-50"
              title="Cek IP keluar"
            >
              {checkingIp ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : (
                <Globe className="h-3 w-3" />
              )}
              <span>IP</span>
            </button>
          </div>
        </div>

        <button
          onClick={() => onSelectNav({ kind: "settings" })}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
            nav.kind === "settings"
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:bg-stone-100 hover:text-stone-900"
          }`}
        >
          <Settings className="h-4 w-4" />
          <span>Pengaturan (VPN, API, Selector)</span>
        </button>
      </div>
    </aside>
  );
}
