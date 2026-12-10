import { useEffect, useRef, useState } from "react";
import { Sidebar, type NavTarget } from "./components/Sidebar";
import { AccountScreen } from "./screens/AccountScreen";
import { GpuScreen } from "./screens/GpuScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SpacesScreen } from "./screens/SpacesScreen";
import { TasksScreen } from "./screens/TasksScreen";
import { defaultEmployeeProfile } from "../shared/profileTemplates";
import type { AccountKind, AgyPermissionMode, AppSnapshot, BridgeMessage } from "../shared/types";

export function App() {
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [nav, setNav] = useState<NavTarget>({ kind: "spaces", spaceId: null });
  const [kanbanSpaceFilter, setKanbanSpaceFilter] = useState<string>("all");
  const [liveMsg, setLiveMsg] = useState<BridgeMessage | null>(null);
  const [checkingIp, setCheckingIp] = useState(false);

  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const newSpaceInputRef = useRef<HTMLInputElement | null>(null);
  const [newAccOpen, setNewAccOpen] = useState(false);
  const [newAccKind, setNewAccKind] = useState<AccountKind>("muse_tab");
  const [newAccLabel, setNewAccLabel] = useState("");
  const [newAccRole, setNewAccRole] = useState("Peneliti / Assistant");
  const [newAccMember, setNewAccMember] = useState("");
  const [newAccEmail, setNewAccEmail] = useState("");
  const [newAccVpn, setNewAccVpn] = useState("default");
  const [newAccWorkspace, setNewAccWorkspace] = useState("c:\\Projects\\MUSE\\blender-studio");
  const [newAccPerm, setNewAccPerm] = useState<AgyPermissionMode>("skip");

  const refreshSnapshot = async () => {
    const s = await window.museApi.getSnapshot();
    setSnap(s);
    if (nav.kind === "spaces" && nav.spaceId === null && s.spaces.length > 0) {
      setNav({ kind: "spaces", spaceId: s.spaces[0].id });
    }
  };

  useEffect(() => {
    void refreshSnapshot();
    return window.museApi.onEvent((ev) => {
      if (ev.type === "snapshot") {
        setSnap(ev.snapshot);
      } else if (ev.type === "runtime") {
        setSnap((prev) =>
          prev
            ? {
                ...prev,
                runtimes: { ...prev.runtimes, [ev.runtime.accountId]: ev.runtime },
              }
            : prev,
        );
      } else if (ev.type === "vpn") {
        setSnap((prev) => (prev ? { ...prev, vpn: ev.vpn } : prev));
      } else if (ev.type === "vpnPool") {
        setSnap((prev) => (prev ? { ...prev, vpnPool: ev.vpnPool } : prev));
      } else if (ev.type === "tasks") {
        setSnap((prev) =>
          prev ? { ...prev, tasks: ev.tasks, batches: ev.batches } : prev,
        );
      } else if (ev.type === "library") {
        setSnap((prev) => (prev ? { ...prev, library: ev.library } : prev));
      } else if (ev.type === "gpu") {
        setSnap((prev) =>
          prev
            ? {
                ...prev,
                gpuLocal: ev.gpuLocal,
                gpuWorkers: ev.gpuWorkers,
                gpuJobs: ev.gpuJobs,
                colabBridgeStatus: ev.colabBridgeStatus,
              }
            : prev,
        );
      } else if (ev.type === "apiLog") {
        setSnap((prev) =>
          prev
            ? { ...prev, apiCallLog: [...prev.apiCallLog, ev.entry].slice(-200) }
            : prev,
        );
      } else if (ev.type === "navigate") {
        if (ev.target.kind === "spaces") {
          setNav({ kind: "spaces", spaceId: ev.target.spaceId ?? null });
        } else {
          setNav(ev.target);
        }
      } else if (ev.type === "bridge:message") {
        setLiveMsg(ev.message);
      } else if (ev.type === "log") {
        setSnap((prev) =>
          prev
            ? { ...prev, activityLog: [...prev.activityLog, ev.entry].slice(-200) }
            : prev,
        );
      }
    });
  }, []);

  if (!snap) {
    return (
      <div className="flex h-full items-center justify-center bg-[#F6F4EF] text-sm text-stone-500">
        Menyiapkan Muse Connect Studio…
      </div>
    );
  }

  const modalOpen = newSpaceOpen || newAccOpen;
  const activeAccount =
    nav.kind === "account"
      ? snap.accounts.find((a) => a.id === nav.accountId) ?? null
      : null;

  const activeTasksCount = snap.tasks.filter(
    (t) => t.status === "queued" || t.status === "running",
  ).length;

  const handleToggleVpn = async () => {
    if (snap.vpn.enabled) {
      await window.museApi.vpnStop();
    } else {
      await window.museApi.vpnStart();
    }
  };

  const handleCheckIp = async () => {
    setCheckingIp(true);
    try {
      await window.museApi.vpnCheckIp(activeAccount?.id);
    } finally {
      setCheckingIp(false);
    }
  };

  const handleCreateSpace = async () => {
    if (!newSpaceName.trim()) return;
    const created = await window.museApi.bridgeCreateSpace(newSpaceName.trim(), []);
    setNewSpaceName("");
    setNewSpaceOpen(false);
    setNav({ kind: "spaces", spaceId: created.id });
    await refreshSnapshot();
  };

  const handleCreateAccount = async () => {
    if (!newAccLabel.trim()) return;
    const isAgy = newAccKind === "agy_cli";
    const isBlender = newAccKind === "blender_agent";
    const isWorker = isAgy || isBlender;
    const acc = await window.museApi.accountCreate({
      label: newAccLabel.trim(),
      role: newAccRole.trim(),
      memberName: newAccMember.trim() || newAccLabel.trim(),
      loginEmail: newAccEmail.trim() || undefined,
      vpnProfileId: isWorker ? "direct" : newAccVpn,
      kind: newAccKind,
      onlyDirectMention: isWorker,
      ...(isAgy
        ? {
            agyWorkspaceDir: newAccWorkspace.trim(),
            agyPermissionMode: newAccPerm,
          }
        : isBlender
          ? { agyWorkspaceDir: newAccWorkspace.trim() }
          : {}),
    });
    setNewAccLabel("");
    setNewAccMember("");
    setNewAccEmail("");
    setNewAccKind("muse_tab");
    setNewAccOpen(false);
    setNav({ kind: "account", accountId: acc.id });
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#F6F4EF]">
      <Sidebar
        nav={nav}
        onSelectNav={(next) => setNav(next)}
        bridgeSession={snap.bridgeSession}
        spaces={snap.spaces}
        accounts={snap.accounts}
        runtimes={snap.runtimes}
        vpn={snap.vpn}
        vpnProfiles={snap.vpnProfiles}
        vpnPool={snap.vpnPool}
        activeTasksCount={activeTasksCount}
        libraryCount={snap.library.length}
        gpuLocal={snap.gpuLocal}
        gpuWorkers={snap.gpuWorkers}
        onAddSpace={() => {
          void window.museApi.setViewLayout(null, null);
          setNewSpaceOpen(true);
          requestAnimationFrame(() => newSpaceInputRef.current?.focus());
        }}
        onAddAccount={() => {
          void window.museApi.setViewLayout(null, null);
          setNewAccOpen(true);
        }}
        onToggleVpn={() => void handleToggleVpn()}
        onCheckIp={() => void handleCheckIp()}
        checkingIp={checkingIp}
      />

      <main className="relative flex-1 min-w-0 h-full overflow-hidden">
        {nav.kind === "spaces" && (
          <SpacesScreen
            bridgeUrl={snap.settings.bridgeUrl}
            session={snap.bridgeSession}
            spaces={snap.spaces}
            selectedSpaceId={nav.spaceId}
            accounts={snap.accounts}
            runtimes={snap.runtimes}
            pausedSpaces={snap.pausedSpaces}
            liveMessage={liveMsg}
            onRefreshSpaces={async () => {
              await window.museApi.bridgeFetchSpaces();
              await refreshSnapshot();
            }}
            onSelectSpace={(spaceId) => setNav({ kind: "spaces", spaceId })}
            onOpenAccount={(accountId) => setNav({ kind: "account", accountId })}
            onOpenKanban={(spaceId) => {
              setKanbanSpaceFilter(String(spaceId));
              setNav({ kind: "tasks", spaceId });
            }}
            onLogout={async () => {
              await window.museApi.bridgeLogout();
              await refreshSnapshot();
            }}
          />
        )}

        {nav.kind === "tasks" && (
          <TasksScreen
            accounts={snap.accounts}
            tasks={snap.tasks}
            batches={snap.batches}
            spaces={snap.spaces}
            spaceFilter={kanbanSpaceFilter}
            onSpaceFilterChange={setKanbanSpaceFilter}
            onOpenSpace={(spaceId) => setNav({ kind: "spaces", spaceId })}
            onOpenLibrary={() => setNav({ kind: "library" })}
          />
        )}

        {nav.kind === "library" && <LibraryScreen items={snap.library} />}

        {nav.kind === "gpu" && (
          <GpuScreen
            gpuLocal={snap.gpuLocal}
            gpuWorkers={snap.gpuWorkers}
            gpuJobs={snap.gpuJobs}
            gpuSettings={snap.settings.gpu}
            colabBridgeStatus={snap.colabBridgeStatus}
            vpnProfiles={snap.vpnProfiles}
          />
        )}

        {nav.kind === "account" && activeAccount && (
          <AccountScreen
            account={activeAccount}
            allAccounts={snap.accounts}
            runtime={snap.runtimes[activeAccount.id]}
            vpnProfiles={snap.vpnProfiles}
            profileFiles={
              snap.employeeProfiles[activeAccount.id] ??
              defaultEmployeeProfile(activeAccount.label, activeAccount.role)
            }
            snapshots={snap.profileSnapshots[activeAccount.id] ?? []}
            suspendView={modalOpen}
            onDeleted={() => setNav({ kind: "spaces", spaceId: snap.spaces[0]?.id ?? null })}
          />
        )}

        {nav.kind === "settings" && (
          <SettingsScreen
            settings={snap.settings}
            vpn={snap.vpn}
            vpnProfiles={snap.vpnProfiles}
            vpnPool={snap.vpnPool}
            accounts={snap.accounts}
            apiKeys={snap.apiKeys}
            apiCallLog={snap.apiCallLog}
            apiServerRunning={snap.apiServerRunning}
            activityLog={snap.activityLog}
          />
        )}
      </main>

      {/* Modal: New Space */}
      {newSpaceOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl space-y-3">
            <h2 className="text-sm font-bold text-stone-900">Buat Space Baru</h2>
            <input
              ref={newSpaceInputRef}
              autoFocus
              value={newSpaceName}
              onChange={(e) => setNewSpaceName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleCreateSpace()}
              placeholder="Contoh: Tim Konten"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setNewSpaceOpen(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100"
              >
                Batal
              </button>
              <button
                onClick={() => void handleCreateSpace()}
                className="rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
              >
                Buat Space
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: New Account */}
      {newAccOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-3">
            <h2 className="text-sm font-bold text-stone-900">Tambah Akun / Worker</h2>
            <div className="space-y-2.5 text-xs">
              <label className="block">
                <span className="font-semibold text-stone-700">Tipe Akun</span>
                <select
                  value={newAccKind}
                  onChange={(e) => {
                    const k = e.target.value as AccountKind;
                    setNewAccKind(k);
                    if (k === "agy_cli") {
                      if (!newAccLabel) setNewAccLabel("Antigravity (AGY)");
                      if (!newAccMember) setNewAccMember("AGY");
                      setNewAccRole("Technical Director (Blender & Code)");
                    } else if (k === "blender_agent") {
                      if (!newAccLabel) setNewAccLabel("Blender Agent");
                      if (!newAccMember) setNewAccMember("Blender");
                      setNewAccRole("Blender 5.3.1 Render Agent (Tanpa LLM)");
                    }
                  }}
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                >
                  <option value="muse_tab">Tab Muse Web (https://muse.ai)</option>
                  <option value="blender_agent">Blender Agent (Eksekutor Blender 5.3.1 Tanpa LLM)</option>
                  <option value="agy_cli">AGY CLI Background Worker (Tanpa Browser)</option>
                </select>
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Label Tampilan</span>
                <input
                  autoFocus
                  value={newAccLabel}
                  onChange={(e) => setNewAccLabel(e.target.value)}
                  placeholder="Contoh: Muse Riset"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Nama Anggota di Space</span>
                <input
                  value={newAccMember}
                  onChange={(e) => setNewAccMember(e.target.value)}
                  placeholder="Samakan dengan nama di Space (mis. riset atau AGY)"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Email Login Akun (opsional)</span>
                <input
                  type="email"
                  value={newAccEmail}
                  onChange={(e) => setNewAccEmail(e.target.value)}
                  placeholder="Contoh: akun1@gmail.com (untuk identifikasi)"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Peran / Deskripsi</span>
                <input
                  value={newAccRole}
                  onChange={(e) => setNewAccRole(e.target.value)}
                  placeholder="Contoh: Riset & ringkas materi"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
              </label>
              {newAccKind === "agy_cli" ? (
                <>
                  <label className="block">
                    <span className="font-semibold text-stone-700">Folder Workspace AGY</span>
                    <input
                      value={newAccWorkspace}
                      onChange={(e) => setNewAccWorkspace(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 font-mono text-xs outline-none focus:border-stone-900"
                    />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-stone-700">Mode Izin CLI</span>
                    <select
                      value={newAccPerm}
                      onChange={(e) => setNewAccPerm(e.target.value as AgyPermissionMode)}
                      className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                    >
                      <option value="skip">Auto-Approve Tools &amp; Blender MCP (Recommended)</option>
                      <option value="auto">Standard Auto</option>
                      <option value="accept-edits">Accept Edits Only</option>
                    </select>
                  </label>
                </>
              ) : (
                <label className="block">
                  <span className="font-semibold text-stone-700">Profil WireGuard VPN</span>
                  <select
                    value={newAccVpn}
                    onChange={(e) => setNewAccVpn(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                  >
                    <option value="direct">Direct (Tanpa Proxy)</option>
                    {snap.vpnProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (:{p.socksPort})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setNewAccOpen(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100"
              >
                Batal
              </button>
              <button
                onClick={() => void handleCreateAccount()}
                className="rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
              >
                {newAccKind === "agy_cli" ? "Simpan Worker AGY" : "Simpan & Buka Tab"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
