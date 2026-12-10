import type { AccountState, VpnRuntimeStatus } from "../../shared/types";

const ACCOUNT_STYLES: Record<AccountState, { dot: string; bg: string; label: string }> = {
  OFFLINE: {
    dot: "bg-stone-400",
    bg: "bg-stone-100 text-stone-600 border-stone-200",
    label: "Offline",
  },
  IDLE: {
    dot: "bg-emerald-500",
    bg: "bg-emerald-50 text-emerald-700 border-emerald-200",
    label: "Siap",
  },
  SENDING: {
    dot: "bg-amber-500 animate-pulse",
    bg: "bg-amber-50 text-amber-800 border-amber-200",
    label: "Mengirim",
  },
  STREAMING: {
    dot: "bg-blue-500 animate-pulse",
    bg: "bg-blue-50 text-blue-700 border-blue-200",
    label: "Menjawab",
  },
  SETTLING: {
    dot: "bg-indigo-500 animate-pulse",
    bg: "bg-indigo-50 text-indigo-700 border-indigo-200",
    label: "Finalisasi",
  },
  NEEDS_HUMAN: {
    dot: "bg-rose-500 animate-ping",
    bg: "bg-rose-50 text-rose-700 border-rose-200",
    label: "Perlu Cek",
  },
};

export function AccountStateBadge({ state, compact = false }: { state: AccountState; compact?: boolean }) {
  const cfg = ACCOUNT_STYLES[state] ?? ACCOUNT_STYLES.OFFLINE;
  if (compact) {
    return <span className={`inline-block h-2 w-2 rounded-full ${cfg.dot}`} title={cfg.label} />;
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.bg}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot.replace(" animate-ping", "")}`} />
      {cfg.label}
    </span>
  );
}

const VPN_STYLES: Record<VpnRuntimeStatus, { dot: string; text: string; label: string }> = {
  running: { dot: "bg-emerald-500", text: "text-emerald-700", label: "VPN Aktif" },
  starting: { dot: "bg-amber-500 animate-pulse", text: "text-amber-700", label: "Menghubungkan…" },
  needs_config: { dot: "bg-amber-500", text: "text-amber-700", label: "Butuh Config" },
  error: { dot: "bg-rose-500", text: "text-rose-700", label: "VPN Error" },
  stopped: { dot: "bg-stone-400", text: "text-stone-500", label: "VPN Mati" },
};

export function VpnStatusBadge({ status }: { status: VpnRuntimeStatus }) {
  const cfg = VPN_STYLES[status] ?? VPN_STYLES.stopped;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${cfg.text}`}>
      <span className={`h-2 w-2 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}
