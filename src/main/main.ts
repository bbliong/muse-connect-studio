import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  session,
  shell,
  Tray,
} from "electron";
import { pathToFileURL } from "node:url";
import {
  deriveTaskTitle,
  generateApiKeyToken,
  upsertSharedDriveRuleInSkills,
  upsertSharedDriveSectionInMemory,
} from "../shared/features";
import { isSpecificMuseThreadUrl, sanitizeDriveFolderName } from "../shared/routing";
import { validateSelectors } from "../shared/selectors";
import type {
  AccountKind,
  AgyLogEntry,
  AgyPermissionMode,
  ApiKeyRecord,
  ApiScope,
  AppSettings,
  AppSnapshot,
  ColabGpuTier,
  EmployeeProfileFiles,
  GpuJobKind,
  MainEvent,
  SharedDriveSettings,
  SharedDriveStatus,
  TaskPriority,
  TaskStatus,
} from "../shared/types";
import { AccountViewManager } from "./accountViews";
import { AgyRunner } from "./agyRunner";
import { LocalApiServer } from "./apiServer";
import { BlenderRunner } from "./blenderRunner";
import { BridgeService } from "./bridgeClient";
import { GpuManager } from "./gpuManager";
import { LibraryManager } from "./libraryManager";
import { Orchestrator } from "./orchestrator";
import { ProfileManager } from "./profileManager";
import { AppStore } from "./store";
import { WireproxyManager } from "./wireproxy";

app.commandLine.appendSwitch("disable-quic");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "muse-media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const appRootDir = path.resolve(__dirname, "..", "..");
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let trayNotifiedOnce = false;
let store: AppStore;
let wireproxy: WireproxyManager;
let bridge: BridgeService;
let views: AccountViewManager;
let profiles: ProfileManager;
let library: LibraryManager;
let agyRunner: AgyRunner;
let blenderRunner: BlenderRunner;
let gpu: GpuManager;
let apiServer: LocalApiServer;
let orchestrator: Orchestrator;

function broadcast(ev: MainEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("app:event", ev);
  }
}

function logEvent(level: "info" | "warn" | "error", source: string, message: string): void {
  const entry = store.appendLog(level, source, message);
  broadcast({ type: "log", entry });
}

function buildSnapshot(): AppSnapshot {
  return {
    bridgeSession: store.getBridgeSession(),
    spaces: bridge.getSpacesCache(),
    accounts: store.getAccounts(),
    runtimes: orchestrator.getAllRuntimes(),
    memberTokensPresent: store.getMemberTokensPresent(),
    pausedSpaces: store.getPausedSpaces(),
    settings: store.getSettings(),
    vpn: wireproxy.getStatus(),
    vpnProfiles: store.getVpnProfiles(),
    vpnPool: wireproxy.getPoolStatus(),
    wireproxyConf: store.readWireproxyConf(),
    employeeProfiles: store.getAllEmployeeProfiles(),
    profileSnapshots: store.getAllProfileSnapshots(),
    tasks: store.getTasks(),
    batches: store.getBatches(),
    library: library.list(),
    apiKeys: store.getApiKeys(),
    apiCallLog: store.getApiCallLog(),
    apiServerRunning: apiServer.isRunning(),
    gpuLocal: gpu.getLocalInfo(),
    gpuWorkers: gpu.listWorkers(),
    gpuJobs: gpu.listJobs(),
    colabBridgeStatus: gpu.getColabBridgeStatus(),
    activityLog: store.getActivityLog(),
  };
}

function resolveIconPath(): string | undefined {
  const candidates = [
    path.join(appRootDir, "assets", "icon.png"),
    path.join(process.resourcesPath || "", "assets", "icon.png"),
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function showMainWindow(target?: Extract<MainEvent, { type: "navigate" }>["target"]): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (target) {
    broadcast({ type: "navigate", target });
  }
}

function refreshTrayMenu(): void {
  if (!tray) return;
  const vpn = wireproxy?.getStatus();
  const vpnRunning = vpn?.status === "running";
  const menu = Menu.buildFromTemplate([
    {
      label: "Buka Muse Connect Studio",
      click: () => showMainWindow(),
    },
    { type: "separator" },
    {
      label: vpnRunning ? "WireGuard VPN: Aktif (Klik Matikan)" : "WireGuard VPN: Mati (Klik Nyalakan)",
      click: () => {
        void (async () => {
          if (vpnRunning) {
            store.updateVpnProfile("default", { enabled: false });
            wireproxy.stopProfile("default");
          } else {
            store.updateVpnProfile("default", { enabled: true });
            await wireproxy.startProfile("default");
          }
          await views.refreshAllProxies();
          broadcast({ type: "snapshot", snapshot: buildSnapshot() });
          refreshTrayMenu();
        })();
      },
    },
    { type: "separator" },
    { label: "Spaces", click: () => showMainWindow({ kind: "spaces" }) },
    { label: "Papan Kanban", click: () => showMainWindow({ kind: "tasks" }) },
    { label: "GPU & Colab", click: () => showMainWindow({ kind: "gpu" }) },
    { type: "separator" },
    {
      label: "Keluar Sepenuhnya",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Muse Connect Studio · VPN ${vpnRunning ? "Aktif" : "Nonaktif"}`);
}

function setupTray(): void {
  if (process.env.SELFTEST === "1" || tray) return;
  const iconPath = resolveIconPath();
  if (!iconPath) return;
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.on("click", () => showMainWindow());
  tray.on("double-click", () => showMainWindow());
  refreshTrayMenu();
}

function createWindow(): BrowserWindow {
  const iconPath = resolveIconPath();
  const win = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    ...(iconPath ? { icon: iconPath } : {}),
    title: "Muse Connect Studio",
    backgroundColor: "#F6F4EF",
    webPreferences: {
      preload: path.join(appRootDir, "dist", "preload", "app-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.once("ready-to-show", () => {
    win.show();
    win.show();
    win.focus();
  });
  win.on("close", (e) => {
    if (
      !isQuitting &&
      process.env.SELFTEST !== "1" &&
      store?.getSettings().minimizeToTray
    ) {
      e.preventDefault();
      win.hide();
      if (!trayNotifiedOnce) {
        trayNotifiedOnce = true;
        logEvent(
          "info",
          "app",
          "Aplikasi diminimalkan ke System Tray (Space, API & GPU tetap berjalan).",
        );
        try {
          tray?.displayBalloon({
            title: "Muse Connect Studio tetap berjalan",
            content: "Klik ikon tray untuk membuka kembali, atau klik kanan → Keluar Sepenuhnya.",
          });
        } catch {
          /* ignore balloon failures */
        }
      }
    }
  });

  const rendererHtml = path.join(appRootDir, "dist", "renderer", "index.html");
  void win.loadFile(rendererHtml);

  if (process.env.SELFTEST === "1") {
    win.webContents.on("did-finish-load", () => {
      const vpn = wireproxy.getStatus();
      console.log(
        "APP_READY",
        JSON.stringify({
          vpnStatus: vpn.status,
          enabled: vpn.enabled,
          apiRunning: apiServer.isRunning(),
        }),
      );
      setTimeout(() => {
        app.quit();
      }, 1500);
    });
  }

  return win;
}

function registerIpc(): void {
  ipcMain.handle("app:snapshot", () => buildSnapshot());
  ipcMain.handle("app:open-external", (_e, url: string) => shell.openExternal(url));
  ipcMain.handle("view:layout", (_e, accountId: string | null, bounds: Electron.Rectangle | null) => {
    views.setLayout(accountId, bounds);
  });

  // VPN / Multi-WireGuard
  ipcMain.handle("vpn:start", async () => {
    store.updateVpnProfile("default", { enabled: true });
    const st = await wireproxy.startProfile("default");
    await views.refreshAllProxies();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return st;
  });
  ipcMain.handle("vpn:stop", async () => {
    store.updateVpnProfile("default", { enabled: false });
    const st = wireproxy.stopProfile("default");
    await views.refreshAllProxies();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return st;
  });
  ipcMain.handle("vpn:restart", async () => {
    const st = await wireproxy.restartProfile("default");
    await views.refreshAllProxies();
    return st;
  });
  ipcMain.handle("vpn:save-config", async (_e, confText: string) => {
    store.writeWireproxyConf(confText);
    logEvent("info", "vpn", "Konfigurasi wireproxy.conf disimpan.");
    const st = await wireproxy.restartProfile("default");
    await views.refreshAllProxies();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return st;
  });
  ipcMain.handle("vpn:check-ip", async (_e, accountId?: string) => {
    const profileId = accountId
      ? store.getAccount(accountId)?.vpnProfileId || "default"
      : "default";
    const sess = accountId ? views.getSessionForAccount(accountId) : session.defaultSession;
    await wireproxy.applyToSession(sess, profileId);
    return wireproxy.checkExitIp(sess, profileId);
  });

  ipcMain.handle("vpn:profile-create", (_e, name: string, conf?: string) => {
    const p = store.createVpnProfile({ name, conf });
    logEvent("info", "vpn", `Profil WireGuard baru: ${p.name} (SOCKS5 ${p.socksHost}:${p.socksPort})`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return p;
  });
  ipcMain.handle("vpn:profile-save", async (_e, profileId: string, patch: { name?: string; enabled?: boolean; conf?: string }) => {
    const updated = store.updateVpnProfile(profileId, patch);
    if (!updated) throw new Error("Profil VPN tidak ditemukan.");
    if (updated.enabled) {
      await wireproxy.restartProfile(profileId);
    } else {
      wireproxy.stopProfile(profileId);
    }
    await views.refreshAllProxies();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return wireproxy.getProfileStatus(profileId);
  });
  ipcMain.handle("vpn:profile-delete", async (_e, profileId: string) => {
    wireproxy.stopProfile(profileId);
    const ok = store.deleteVpnProfile(profileId);
    await views.refreshAllProxies();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return ok;
  });
  ipcMain.handle("vpn:profile-check-ip", async (_e, profileId: string) => {
    const probeSess = session.fromPartition(`temp:vpn-probe-${profileId}`);
    await wireproxy.applyToSession(probeSess, profileId);
    return wireproxy.checkExitIp(probeSess, profileId);
  });

  // Bridge (muse.bbliong.io)
  ipcMain.handle("bridge:exchange-code", async (_e, code: string) => {
    const s = await bridge.exchangeLoginCode(code);
    await bridge.fetchSpaces().catch(() => []);
    bridge.syncMemberConnections();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return s;
  });
  ipcMain.handle("bridge:logout", () => {
    bridge.logout();
    bridge.closeAll();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:fetch-spaces", () => bridge.fetchSpaces());
  ipcMain.handle("bridge:create-space", async (_e, name: string, members: string[]) => {
    const res = await bridge.createSpace(name, members);
    if (store.getSettings().sharedDrive.enabled) {
      initSpaceDriveFolder(res.id, res.name || name, { quiet: true });
    }
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return res;
  });
  ipcMain.handle("bridge:rename-space", async (_e, spaceId: number, name: string) => {
    await bridge.renameSpace(spaceId, name);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:add-member", async (_e, spaceId: number, member: string) => {
    await bridge.addSpaceMember(spaceId, member);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:remove-member", async (_e, spaceId: number, member: string) => {
    await bridge.removeSpaceMember(spaceId, member);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:delete-space", async (_e, spaceId: number) => {
    await bridge.deleteSpace(spaceId);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:fetch-history", (_e, spaceId: number, limit?: number) =>
    bridge.fetchHistory(spaceId, limit),
  );
  ipcMain.handle("bridge:fetch-typing", (_e, spaceId: number) => bridge.fetchTyping(spaceId));
  ipcMain.handle("bridge:post-owner", (_e, spaceId: number, text: string, to?: string) =>
    bridge.postAsOwner(spaceId, text, to),
  );
  ipcMain.handle("bridge:auto-pair", async (_e, accountId: string, spaceId: number, forceRepair?: boolean) => {
    await bridge.autoPairAccountToSpace(accountId, spaceId, Boolean(forceRepair));
    logEvent("info", "bridge", `Auto-pair akun ${accountId} ke Space #${spaceId} berhasil.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:unlink-space", (_e, accountId: string, spaceId: number) => {
    store.unlinkAccountSpace(accountId, spaceId);
    bridge.syncMemberConnections();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("bridge:toggle-space-pause", (_e, spaceId: number, paused: boolean) => {
    const next = store.setSpacePaused(spaceId, paused);
    logEvent("info", "orchestrator", `Auto-reply Space #${spaceId} ${paused ? "dijeda" : "diaktifkan"}.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return next;
  });

  // Accounts & Tabs
  ipcMain.handle(
    "account:create",
    (
      _e,
      input: {
        label: string;
        role: string;
        memberName: string;
        loginEmail?: string;
        vpnProfileId?: string;
        kind?: AccountKind;
        onlyDirectMention?: boolean;
        agyWorkspaceDir?: string;
        agyPermissionMode?: AgyPermissionMode;
        blenderExePath?: string;
      },
    ) => {
      const acc = store.addAccount(input);
      logEvent("info", "accounts", `Akun baru ditambahkan: ${acc.label} (@${acc.memberName})`);
      broadcast({ type: "snapshot", snapshot: buildSnapshot() });
      return acc;
    },
  );
  ipcMain.handle("account:update", (_e, accountId: string, patch) => {
    const updated = store.updateAccount(accountId, patch);
    bridge.syncMemberConnections();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return updated;
  });
  ipcMain.handle("account:set-vpn-profile", async (_e, accountId: string, profileId: string) => {
    const k = store.getAccount(accountId)?.kind;
    if (k === "agy_cli" || k === "blender_agent") return;
    await views.setAccountVpnProfile(accountId, profileId);
    logEvent("info", "vpn", `Akun ${accountId} dipindahkan ke profil VPN: ${profileId}`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("account:delete", async (_e, accountId: string) => {
    await views.destroyView(accountId);
    const ok = store.removeAccount(accountId);
    bridge.syncMemberConnections();
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return ok;
  });
  ipcMain.handle("account:start-tab", async (_e, accountId: string) => {
    const k = store.getAccount(accountId)?.kind;
    if (k === "agy_cli" || k === "blender_agent") {
      orchestrator.setAccountState(accountId, "IDLE", null);
      return;
    }
    await views.ensureView(accountId);
    orchestrator.setAccountState(accountId, "IDLE", null);
  });
  ipcMain.handle("account:stop-tab", async (_e, accountId: string) => {
    const k = store.getAccount(accountId)?.kind;
    if (k === "agy_cli" || k === "blender_agent") return;
    await views.destroyView(accountId);
    orchestrator.setAccountState(accountId, "OFFLINE", null);
  });
  ipcMain.handle("account:reload-tab", (_e, accountId: string) => {
    const k = store.getAccount(accountId)?.kind;
    if (k === "agy_cli" || k === "blender_agent") return Promise.resolve();
    return views.reloadView(accountId);
  });
  ipcMain.handle("account:navigate", (_e, accountId: string, url: string) => {
    const k = store.getAccount(accountId)?.kind;
    if (k === "agy_cli" || k === "blender_agent") return Promise.resolve();
    return views.navigateView(accountId, url);
  });
  ipcMain.handle("account:resume", (_e, accountId: string) => orchestrator.resumeAccount(accountId));
  ipcMain.handle("account:clear-queue", (_e, accountId: string) =>
    orchestrator.clearAccountQueue(accountId),
  );
  ipcMain.handle("account:pin-space-thread", (_e, accountId: string, spaceId: number) => {
    const curUrl = views.getCurrentUrl(accountId);
    if (!isSpecificMuseThreadUrl(curUrl)) {
      throw new Error(
        "Buka dulu percakapan/sidechat yang spesifik di tab akun Muse (bukan beranda / halaman login).",
      );
    }
    store.setAccountSpaceThreadUrl(accountId, spaceId, curUrl);
    logEvent("info", "bridge", `Sidechat Space #${spaceId} diikat manual ke ${curUrl}`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return curUrl!;
  });
  ipcMain.handle("account:reset-space-thread", (_e, accountId: string, spaceId: number) => {
    store.setAccountSpaceThreadUrl(accountId, spaceId, null);
    logEvent("info", "bridge", `Ikatan sidechat Space #${spaceId} direset (chat baru berikutnya).`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("account:inspect-dom", (_e, accountId: string) => views.inspectDom(accountId));
  ipcMain.handle("account:test-prompt", (_e, accountId: string, prompt: string) =>
    orchestrator.sendTestPrompt(accountId, prompt),
  );
  ipcMain.handle("account:scan-media", async (_e, accountId: string) => {
    const acc = store.getAccount(accountId);
    if (!acc) throw new Error("Akun tidak ditemukan.");
    const refs = await views.scanTabMedia(accountId);
    const items = await library.downloadMediaRefs({
      accountId: acc.id,
      accountLabel: acc.label,
      prompt: "Pindai manual tab",
      refs,
      sess: views.getSessionForAccount(accountId),
    });
    broadcast({ type: "library", library: library.list() });
    return items.length;
  });
  ipcMain.handle("agy:check-cli", (_e, customPath?: string) => agyRunner.checkAvailable(customPath));
  ipcMain.handle("agy:create-and-pair", async (_e, spaceId: number) => {
    let acc = store.getAccounts().find((a) => a.kind === "agy_cli");
    if (!acc) {
      acc = store.addAccount({
        label: "Antigravity (AGY)",
        role: "Technical Director (Blender & Code)",
        memberName: "AGY",
        kind: "agy_cli",
        onlyDirectMention: true,
        agyWorkspaceDir: path.join(appRootDir, "blender-studio"),
        agyPermissionMode: "skip",
      });
      logEvent("info", "accounts", "Akun worker otomatis Antigravity (@AGY) dibuat.");
    }
    await bridge.autoPairAccountToSpace(acc.id, spaceId, false);
    orchestrator.setAccountState(acc.id, "IDLE", null);
    logEvent("info", "bridge", `@AGY terhubung ke Space #${spaceId} (auto-reply saat di-mention).`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return acc;
  });
  ipcMain.handle("agy:reset-space-conv", (_e, accountId: string, spaceId: number) => {
    store.setAgySpaceConvId(accountId, spaceId, null);
    logEvent("info", "bridge", `Sesi percakapan AGY di Space #${spaceId} direset.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });
  ipcMain.handle("blender:check-bin", (_e, customPath?: string) => blenderRunner.checkBinary(customPath));
  ipcMain.handle("blender:create-and-pair", async (_e, spaceId: number) => {
    let acc = store.getAccounts().find((a) => a.kind === "blender_agent");
    if (!acc) {
      acc = store.addAccount({
        label: "Blender Agent",
        role: "Blender 5.3.1 Render Agent (Tanpa LLM)",
        memberName: "Blender",
        kind: "blender_agent",
        onlyDirectMention: true,
        agyWorkspaceDir: path.join(appRootDir, "blender-studio"),
      });
      logEvent("info", "accounts", "Akun worker otomatis Blender Agent (@Blender) dibuat.");
    }
    await bridge.autoPairAccountToSpace(acc.id, spaceId, false);
    orchestrator.setAccountState(acc.id, "IDLE", null);
    logEvent("info", "bridge", `@Blender terhubung ke Space #${spaceId} (eksekutor Blender langsung).`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return acc;
  });
  ipcMain.handle("agy:get-logs", (_e, accountId: string) => {
    if (store.getAccount(accountId)?.kind === "blender_agent") {
      return blenderRunner.getLogs(accountId);
    }
    return agyRunner.getLogs(accountId);
  });
  ipcMain.handle("agy:clear-logs", (_e, accountId: string) => {
    if (store.getAccount(accountId)?.kind === "blender_agent") {
      blenderRunner.clearLogs(accountId);
      return;
    }
    agyRunner.clearLogs(accountId);
  });
  ipcMain.handle("agy:cancel", (_e, accountId: string) => {
    if (store.getAccount(accountId)?.kind === "blender_agent") {
      const ok = blenderRunner.cancel(accountId);
      if (ok) logEvent("warn", "blender", `Proses aktif Blender (${accountId}) dibatalkan.`);
      return ok;
    }
    const ok = agyRunner.cancelActive(accountId);
    if (ok) logEvent("warn", "agy", `Proses aktif AGY (${accountId}) dibatalkan oleh pengguna.`);
    return ok;
  });
  ipcMain.handle("agy:open-terminal", (_e, accountId: string, spaceId?: number) => {
    const acc = store.getAccount(accountId);
    if (!acc) return { ok: false, error: "Akun AGY tidak ditemukan." };
    return agyRunner.openInteractiveTerminal(acc, {
      spaceId,
      defaultWorkspaceDir: path.join(appRootDir, "blender-studio"),
    });
  });
  ipcMain.handle(
    "agy:remote-control",
    (_e, action: "status" | "start" | "stop", customPath?: string) =>
      agyRunner.remoteControl(action, customPath),
  );

  // Employee Profiles, Snapshots, ZIP, Swap
  ipcMain.handle("profile:save", (_e, accountId: string, files: EmployeeProfileFiles, label?: string) => {
    const res = profiles.saveProfile(accountId, files, label);
    logEvent("info", "profile", `Profil ${accountId} disimpan (+ snapshot).`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return res;
  });
  ipcMain.handle("profile:snapshot-create", (_e, accountId: string, label?: string) => {
    const snap = profiles.createManualSnapshot(accountId, label);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return snap;
  });
  ipcMain.handle("profile:snapshot-restore", (_e, accountId: string, snapshotId: string) => {
    const files = profiles.restoreSnapshot(accountId, snapshotId);
    logEvent("info", "profile", `Profil ${accountId} dipulihkan dari snapshot.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return files;
  });
  ipcMain.handle("profile:export-zip", async (_e, accountId: string) => {
    const acc = store.getAccount(accountId);
    const zipBuf = profiles.exportProfileZip(accountId);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: "Ekspor Profil Karyawan Muse (.zip)",
      defaultPath: `${(acc?.memberName || "muse-employee").replace(/[^a-z0-9_-]+/gi, "-")}.zip`,
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, zipBuf);
    return filePath;
  });
  ipcMain.handle("profile:import-zip", async (_e, accountId: string) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: "Impor Profil Karyawan Muse (.zip)",
      properties: ["openFile"],
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (canceled || filePaths.length === 0) return null;
    const buf = fs.readFileSync(filePaths[0]);
    const next = profiles.importProfileZip(accountId, buf);
    logEvent("info", "profile", `Profil ${accountId} diimpor dari ZIP.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return next;
  });
  ipcMain.handle("profile:swap", (_e, fromId: string, toId: string, mode: "copy" | "move") => {
    const res = profiles.swapProfile(fromId, toId, mode);
    logEvent("info", "profile", `Profil ${fromId} → ${toId} (${mode}) berhasil.`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return res;
  });

  // Tasks & Batches
  ipcMain.handle(
    "task:create",
    async (
      _e,
      input: {
        employeeRef: string;
        prompt: string;
        title?: string;
        priority?: TaskPriority;
        tags?: string[];
        initialStatus?: "backlog" | "queued";
        injectProfile?: boolean;
        spaceMode?: "auto" | "none" | number;
      },
    ) => {
      let resolvedSpaceId: number | undefined;
      let resolvedSpaceName: string | undefined;
      if (typeof input.spaceMode === "number" && input.spaceMode > 0) {
        resolvedSpaceId = input.spaceMode;
      } else if (input.spaceMode === "auto") {
        try {
          const members = Array.from(
            new Set(
              store
                .getAccounts()
                .map((a) => a.memberName.trim())
                .filter(Boolean),
            ),
          );
          const spaceTitle = deriveTaskTitle(input.prompt, input.title);
          const createdSpace = await bridge.createSpace(spaceTitle, members);
          resolvedSpaceId = createdSpace.id;
          resolvedSpaceName = createdSpace.name || spaceTitle;
          broadcast({ type: "snapshot", snapshot: buildSnapshot() });
        } catch (err) {
          logEvent(
            "warn",
            "kanban",
            `Gagal membuat Space otomatis untuk kartu Kanban: ${(err as Error).message}`,
          );
        }
      }

      if (resolvedSpaceId && store.getSettings().sharedDrive.enabled) {
        initSpaceDriveFolder(resolvedSpaceId, resolvedSpaceName, { quiet: true });
      }

      return orchestrator.createTask({
        employeeRef: input.employeeRef,
        prompt: input.prompt,
        title: input.title,
        priority: input.priority,
        tags: input.tags,
        initialStatus: input.initialStatus,
        source: "ui",
        injectProfile: input.injectProfile,
        spaceId: resolvedSpaceId,
      });
    },
  );
  ipcMain.handle(
    "task:update",
    (
      _e,
      code: string,
      patch: {
        title?: string;
        prompt?: string;
        priority?: TaskPriority;
        tags?: string[];
        notes?: string;
        status?: TaskStatus;
        employeeRef?: string;
        injectProfile?: boolean;
        comment?: string;
      },
    ) => orchestrator.updateTaskTicket(code, patch),
  );
  ipcMain.handle(
    "task:comment",
    (_e, code: string, input: { text: string; triggerFollowUp?: boolean }) =>
      orchestrator.addTaskComment(code, {
        author: "Pemilik",
        authorKind: "user",
        text: input.text,
        triggerFollowUp: input.triggerFollowUp,
      }),
  );
  ipcMain.handle("task:delete", (_e, code: string) => orchestrator.deleteTask(code));
  ipcMain.handle("task:cancel", (_e, code: string) => orchestrator.cancelTask(code));
  ipcMain.handle("task:rerun", (_e, code: string) => orchestrator.rerunTask(code));
  ipcMain.handle(
    "batch:create",
    (_e, input: { name: string; rawPrompts: string; targetAccountId: string | "auto"; injectProfile: boolean }) =>
      orchestrator.createBatch(input),
  );
  ipcMain.handle("batch:cancel", (_e, batchId: string) => orchestrator.cancelBatch(batchId));

  // Library
  ipcMain.handle("library:favorite", (_e, itemId: string) => {
    const res = library.toggleFavorite(itemId);
    broadcast({ type: "library", library: library.list() });
    return res;
  });
  ipcMain.handle("library:trash", async (_e, itemId: string) => {
    const ok = await library.trashItem(itemId);
    broadcast({ type: "library", library: library.list() });
    return ok;
  });
  ipcMain.handle("library:open-folder", () => library.openFolder());

  // API Keys & Server
  ipcMain.handle("api:key-create", (_e, name: string, scope: ApiScope) => {
    const gen = generateApiKeyToken();
    const rec: ApiKeyRecord = {
      id: `key-${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim() || "Agent Key",
      scope,
      tokenSha256: gen.sha256,
      prefix: gen.prefix,
      createdAt: new Date().toISOString(),
    };
    store.addApiKey(rec);
    logEvent("info", "api", `API key baru dibuat: ${rec.name} (${rec.scope})`);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return { record: rec, plainToken: gen.token };
  });
  ipcMain.handle("api:key-revoke", (_e, keyId: string) => {
    const ok = store.revokeApiKey(keyId);
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return ok;
  });

  // GPU & Colab
  ipcMain.handle("gpu:detect", () => gpu.detectLocalGpu());
  ipcMain.handle("gpu:submit-job", (_e, input: { workerId?: string; kind: GpuJobKind; payload: Record<string, unknown> }) =>
    gpu.submitJob(input),
  );
  ipcMain.handle("gpu:colab-script", () => {
    const cfg = store.getSettings();
    const url = `http://${cfg.api.host}:${cfg.api.port}`;
    return gpu.getColabWorkerScript(url, cfg.gpu.workerToken);
  });
  ipcMain.handle("gpu:colab-bridge-health", () => gpu.checkColabBridge());
  ipcMain.handle(
    "gpu:colab-bridge-new",
    (_e, opts?: { gpu?: ColabGpuTier; highMem?: boolean }) => gpu.startColabSession(opts),
  );
  ipcMain.handle("gpu:colab-bridge-stop", () => gpu.stopColabSession());

  // Settings
  ipcMain.handle("settings:update", async (_e, patch: Partial<AppSettings>) => {
    const prev = store.getSettings();
    const next = store.updateSettings(patch);
    if (
      patch.vpn &&
      (patch.vpn.enabled !== prev.vpn.enabled || patch.vpn.bypassBridge !== prev.vpn.bypassBridge)
    ) {
      store.updateVpnProfile("default", { enabled: next.vpn.enabled });
      if (next.vpn.enabled) {
        await wireproxy.startProfile("default");
      } else {
        wireproxy.stopProfile("default");
      }
      await views.refreshAllProxies();
    }
    if (
      patch.api &&
      (patch.api.enabled !== prev.api.enabled ||
        patch.api.port !== prev.api.port ||
        patch.api.host !== prev.api.host)
    ) {
      if (next.api.enabled) {
        await apiServer.restart().catch((err) => {
          logEvent("error", "api", `Gagal menjalankan server API: ${(err as Error).message}`);
        });
      } else {
        await apiServer.stop();
      }
    }
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    return next;
  });
  ipcMain.handle("settings:validate-selectors", (_e, rawJson: string) => {
    try {
      const parsed = JSON.parse(rawJson);
      return validateSelectors(parsed);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // Shared Google Drive Studio
  const inspectSharedDrive = (drive: SharedDriveSettings): SharedDriveStatus => {
    const localPath = (drive.localPath || "").trim();
    if (!localPath) {
      return {
        exists: false,
        localPath: "",
        subfolders: (drive.subfolders || []).map((s) => ({ name: s.name, exists: false, fileCount: 0 })),
        error: "Path folder lokal belum diisi.",
      };
    }
    let rootExists = false;
    try {
      rootExists = fs.existsSync(localPath);
    } catch {
      rootExists = false;
    }
    const subfolders = (drive.subfolders || []).map((s) => {
      const name = s.name.trim();
      if (!name) return { name: "", exists: false, fileCount: 0 };
      const full = path.join(localPath, name);
      try {
        if (!fs.existsSync(full)) return { name, exists: false, fileCount: 0 };
        const entries = fs.readdirSync(full);
        return { name, exists: true, fileCount: entries.length };
      } catch {
        return { name, exists: false, fileCount: 0 };
      }
    });
    return { exists: rootExists, localPath, subfolders };
  };

  const initSpaceDriveFolder = (
    spaceId: number,
    spaceName?: string,
    opts?: { quiet?: boolean },
  ): { ok: true; projectDir: string; subfolders: string[] } | { ok: false; error: string } => {
    const drive = store.getSettings().sharedDrive;
    const driveRoot = (drive.localPath || "").trim();
    if (!driveRoot || !fs.existsSync(driveRoot)) {
      return {
        ok: false,
        error: `Folder Google Drive belum ditemukan: ${driveRoot || "(kosong)"}. Pastikan Google Drive for Desktop aktif.`,
      };
    }
    const cachedName = bridge.getSpacesCache().find((s) => s.id === spaceId)?.name;
    const rawName = (spaceName || cachedName || `Space-${spaceId}`).trim();
    const folderName = sanitizeDriveFolderName(rawName);
    const projectDir = path.join(driveRoot, folderName);
    const subNames =
      drive.subfolders.length > 0
        ? drive.subfolders.map((s) => s.name.trim()).filter(Boolean)
        : ["01-Research", "02-Scripts", "03-Illustrations", "04-Blender", "05-Renders"];
    try {
      const existed = fs.existsSync(projectDir);
      fs.mkdirSync(projectDir, { recursive: true });
      for (const sub of subNames) {
        fs.mkdirSync(path.join(projectDir, sub), { recursive: true });
      }
      if (!existed || !opts?.quiet) {
        logEvent("info", "drive", `Folder Google Drive Space #${spaceId} siap: ${projectDir}`);
      }
      return { ok: true, projectDir, subfolders: subNames };
    } catch (err) {
      const msg = (err as Error).message;
      if (!opts?.quiet) {
        logEvent("warn", "drive", `Gagal init folder Drive Space #${spaceId}: ${msg}`);
      }
      return { ok: false, error: msg };
    }
  };

  ipcMain.handle("drive:status", () => inspectSharedDrive(store.getSettings().sharedDrive));

  ipcMain.handle("drive:init-space-folder", (_e, spaceId: number, spaceName?: string) =>
    initSpaceDriveFolder(spaceId, spaceName),
  );

  ipcMain.handle("drive:pick-folder", async () => {
    const curPath = (store.getSettings().sharedDrive.localPath || "").trim();
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: "Pilih Folder Shared Google Drive",
      defaultPath: curPath && fs.existsSync(curPath) ? curPath : undefined,
      properties: ["openDirectory", "createDirectory"],
    });
    if (canceled || filePaths.length === 0) return null;
    return filePaths[0] ?? null;
  });

  ipcMain.handle("drive:open-folder", async () => {
    const curPath = (store.getSettings().sharedDrive.localPath || "").trim();
    if (!curPath || !fs.existsSync(curPath)) {
      return { ok: false, error: `Folder belum ditemukan: ${curPath || "(kosong)"}` };
    }
    const err = await shell.openPath(curPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcMain.handle("drive:ensure-subfolders", (_e, drivePatch?: Partial<SharedDriveSettings>) => {
    if (drivePatch) {
      const cur = store.getSettings().sharedDrive;
      store.updateSettings({
        sharedDrive: {
          ...cur,
          ...drivePatch,
          subfolders: drivePatch.subfolders ?? cur.subfolders,
        },
      });
    }
    const drive = store.getSettings().sharedDrive;
    const localPath = (drive.localPath || "").trim();
    if (!localPath) {
      return {
        exists: false,
        localPath: "",
        subfolders: [],
        error: "Path folder lokal belum diisi.",
      } satisfies SharedDriveStatus;
    }
    try {
      fs.mkdirSync(localPath, { recursive: true });
      for (const sub of drive.subfolders || []) {
        const clean = sub.name.trim();
        if (!clean) continue;
        fs.mkdirSync(path.join(localPath, clean), { recursive: true });
      }
      logEvent("info", "drive", `Struktur subfolder Shared Drive dipastikan di ${localPath}`);
      broadcast({ type: "snapshot", snapshot: buildSnapshot() });
      return inspectSharedDrive(drive);
    } catch (err) {
      return {
        ...inspectSharedDrive(drive),
        error: (err as Error).message,
      };
    }
  });

  ipcMain.handle(
    "drive:sync-profiles",
    (_e, opts?: { drive?: Partial<SharedDriveSettings>; queueMuseSync?: boolean }) => {
      if (opts?.drive) {
        const cur = store.getSettings().sharedDrive;
        store.updateSettings({
          sharedDrive: {
            ...cur,
            ...opts.drive,
            subfolders: opts.drive.subfolders ?? cur.subfolders,
          },
        });
      }
      const drive = store.getSettings().sharedDrive;
      const accounts = store.getAccounts();
      const queuedTaskCodes: string[] = [];
      let updatedCount = 0;

      for (const acc of accounts) {
        const cur = profiles.getProfile(acc.id);
        const nextMemory = upsertSharedDriveSectionInMemory(cur.memory, drive);
        const nextSkills =
          acc.kind === "agy_cli" || acc.kind === "blender_agent"
            ? cur.skills
            : upsertSharedDriveRuleInSkills(cur.skills, drive);
        profiles.saveProfile(
          acc.id,
          {
            ...cur,
            memory: nextMemory,
            skills: nextSkills,
          },
          `Sync Shared Google Drive (${drive.label})`,
        );
        updatedCount++;

        if (opts?.queueMuseSync && acc.kind !== "agy_cli" && acc.kind !== "blender_agent") {
          const { task } = orchestrator.createTask({
            employeeRef: acc.id,
            title: `Sync Memori Google Drive ${drive.label} (1x)`,
            prompt:
              `Perbarui memori/file profil permanen di workspace VM-mu dengan [MEMORY] dan [SKILLS] terbaru di atas (peta Shared Google Drive \`${drive.label}\` & konvensi file). Balas singkat 2 kalimat konfirmasi lalu tandai selesai dengan [TASK_UPDATE status=done note="Memori Google Drive diperbarui"].`,
            source: "ui",
            injectProfile: true,
            initialStatus: "queued",
            priority: "high",
            tags: ["profile-sync", "gdrive"],
          });
          queuedTaskCodes.push(task.code);
        }
      }

      logEvent(
        "info",
        "drive",
        `Profil ${updatedCount} karyawan disinkronkan ke Shared Drive "${drive.label}"${queuedTaskCodes.length ? ` (${queuedTaskCodes.length} tugas tanam 1x dibuat)` : ""}.`,
      );
      broadcast({ type: "snapshot", snapshot: buildSnapshot() });
      return { updatedCount, queuedTaskCodes };
    },
  );
}

app.whenReady().then(async () => {
  store = new AppStore(app.getPath("userData"), appRootDir);
  wireproxy = new WireproxyManager(
    appRootDir,
    store,
    (vpn) => {
      broadcast({ type: "vpn", vpn });
      refreshTrayMenu();
    },
    (vpnPool) => broadcast({ type: "vpnPool", vpnPool }),
  );
  bridge = new BridgeService(store);
  profiles = new ProfileManager(store);
  library = new LibraryManager(store);
  agyRunner = new AgyRunner(store);
  agyRunner.on("log", (entry: AgyLogEntry) => {
    broadcast({ type: "agy:log", accountId: entry.accountId, entry });
  });
  blenderRunner = new BlenderRunner(store);
  blenderRunner.on("log", (entry: AgyLogEntry) => {
    broadcast({ type: "agy:log", accountId: entry.accountId, entry });
  });

  protocol.handle("muse-media", (req) => {
    const u = new URL(req.url);
    const id = decodeURIComponent(u.hostname || u.pathname.replace(/^\/+/, ""));
    const safePath = library.resolveSafeFilePath(id);
    if (!safePath) return new Response("Not Found", { status: 404 });
    return net.fetch(pathToFileURL(safePath).toString());
  });

  views = new AccountViewManager(appRootDir, store, wireproxy, (accountId, meta) => {
    orchestrator.patchRuntime(accountId, {
      pageLoaded: meta.pageLoaded,
      pageUrl: meta.pageUrl,
    });
    if (meta.pageLoaded && orchestrator.getRuntime(accountId).state === "OFFLINE") {
      orchestrator.setAccountState(accountId, "IDLE", null);
    }
    if (meta.name || meta.email) {
      broadcast({ type: "snapshot", snapshot: buildSnapshot() });
    }
  });

  gpu = new GpuManager(
    store,
    library,
    () =>
      broadcast({
        type: "gpu",
        gpuLocal: gpu.getLocalInfo(),
        gpuWorkers: gpu.listWorkers(),
        gpuJobs: gpu.listJobs(),
        colabBridgeStatus: gpu.getColabBridgeStatus(),
      }),
    (level, source, message) => logEvent(level, source, message),
    () => broadcast({ type: "library", library: library.list() }),
    async (profileId, url, init) => {
      if (profileId === "direct") {
        return fetch(url, init);
      }
      const vpnSt = wireproxy.getProfileStatus(profileId);
      if (!vpnSt.enabled) {
        throw new Error(
          `Profil WireGuard "${vpnSt.profileName || profileId}" belum diaktifkan. Aktifkan di Pengaturan atau matikan "Lewat WireGuard" jika pakai HTTPS Caddy.`,
        );
      }
      if (vpnSt.status !== "running") {
        throw new Error(
          `Tunnel WireGuard "${vpnSt.profileName || profileId}" belum berjalan (${vpnSt.status}). Pastikan WireGuard aktif sebelum mengakses Colab Bridge.`,
        );
      }
      const colabSess = session.fromPartition(`temp:colab-bridge-${profileId}`);
      await wireproxy.applyToSession(colabSess, profileId);
      return colabSess.fetch(url, init as Parameters<Electron.Session["fetch"]>[1]);
    },
  );

  orchestrator = new Orchestrator(
    store,
    bridge,
    views,
    agyRunner,
    blenderRunner,
    path.join(appRootDir, "blender-studio"),
    profiles,
    library,
    gpu,
    (runtime) => broadcast({ type: "runtime", runtime }),
    () =>
      broadcast({
        type: "tasks",
        tasks: store.getTasks(),
        batches: store.getBatches(),
      }),
    () => broadcast({ type: "library", library: library.list() }),
    (target) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      broadcast({ type: "navigate", target });
    },
    (level, source, message) => logEvent(level, source, message),
  );

  apiServer = new LocalApiServer(
    store,
    bridge,
    orchestrator,
    profiles,
    library,
    gpu,
    (entry) => broadcast({ type: "apiLog", entry }),
  );

  bridge.on("bridge:message", (msg) => {
    broadcast({ type: "bridge:message", message: msg });
  });
  orchestrator.on("account:updated", () => {
    broadcast({ type: "snapshot", snapshot: buildSnapshot() });
  });

  if (process.env.SELFTEST !== "1") {
    await wireproxy.startAllEnabled();
    if (store.getSettings().api.enabled) {
      await apiServer.start().catch((err) => {
        logEvent("warn", "api", `API server gagal start: ${(err as Error).message}`);
      });
    }
    void gpu.detectLocalGpu();
    const gpuCfg = store.getSettings().gpu;
    if (gpuCfg.colabBridgeUrl.trim() && gpuCfg.colabBridgeToken.trim()) {
      void gpu.checkColabBridge();
    }
  }
  await wireproxy.applyToSession(session.defaultSession, "default");

  registerIpc();
  mainWindow = createWindow();
  setupTray();
  views.attachMainWindow(mainWindow);

  if (store.getBridgeSession() && process.env.SELFTEST !== "1") {
    void bridge
      .fetchSpaces()
      .then(() => {
        bridge.syncMemberConnections();
        broadcast({ type: "snapshot", snapshot: buildSnapshot() });
      })
      .catch(() => {});
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (tray) {
    try {
      tray.destroy();
    } catch {
      /* ignore */
    }
    tray = null;
  }
  void apiServer?.stop();
  bridge?.closeAll();
  wireproxy?.stopAll();
});

app.on("window-all-closed", () => {
  if (isQuitting || process.env.SELFTEST === "1" || !store?.getSettings().minimizeToTray) {
    app.quit();
  }
});
