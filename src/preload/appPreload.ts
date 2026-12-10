import { contextBridge, ipcRenderer } from "electron";
import type {
  AccountKind,
  AgyLogEntry,
  AgyPermissionMode,
  AgyRemoteControlStatus,
  ApiKeyRecord,
  ApiScope,
  AppSettings,
  AppSnapshot,
  BatchJob,
  BridgeMessage,
  BridgeSession,
  BridgeSpace,
  ColabBridgeStatus,
  ColabGpuTier,
  DomInspectResult,
  EmployeeProfileFiles,
  GpuJob,
  GpuJobKind,
  GpuLocalInfo,
  IpCheckResult,
  LibraryItem,
  MainEvent,
  MuseAccount,
  ProfileSnapshot,
  SelectorConfig,
  SharedDriveSettings,
  SharedDriveStatus,
  TaskPriority,
  TaskStatus,
  TaskTicket,
  VpnProfile,
  VpnStatusInfo,
} from "../shared/types";

export interface MuseDesktopApi {
  getSnapshot(): Promise<AppSnapshot>;
  openExternal(url: string): Promise<void>;
  setViewLayout(
    accountId: string | null,
    bounds: { x: number; y: number; width: number; height: number } | null,
  ): Promise<void>;

  // VPN / Multi-WireGuard
  vpnStart(): Promise<VpnStatusInfo>;
  vpnStop(): Promise<VpnStatusInfo>;
  vpnRestart(): Promise<VpnStatusInfo>;
  vpnSaveConfig(confText: string): Promise<VpnStatusInfo>;
  vpnCheckIp(accountId?: string): Promise<IpCheckResult>;
  vpnProfileCreate(name: string, conf?: string): Promise<VpnProfile>;
  vpnProfileSave(
    profileId: string,
    patch: { name?: string; enabled?: boolean; conf?: string },
  ): Promise<VpnStatusInfo>;
  vpnProfileDelete(profileId: string): Promise<boolean>;
  vpnProfileCheckIp(profileId: string): Promise<IpCheckResult>;

  // Bridge (muse.bbliong.io)
  bridgeExchangeCode(code: string): Promise<BridgeSession>;
  bridgeLogout(): Promise<void>;
  bridgeFetchSpaces(): Promise<BridgeSpace[]>;
  bridgeCreateSpace(name: string, members: string[]): Promise<{ id: number; name: string }>;
  bridgeRenameSpace(spaceId: number, name: string): Promise<void>;
  bridgeAddMember(spaceId: number, member: string): Promise<void>;
  bridgeRemoveMember(spaceId: number, member: string): Promise<void>;
  bridgeDeleteSpace(spaceId: number): Promise<void>;
  bridgeFetchHistory(spaceId: number, limit?: number): Promise<BridgeMessage[]>;
  bridgeFetchTyping(spaceId: number): Promise<string[]>;
  bridgePostOwner(spaceId: number, text: string, to?: string): Promise<{ id: number }>;
  bridgeAutoPair(accountId: string, spaceId: number, forceRepair?: boolean): Promise<void>;
  bridgeUnlinkSpace(accountId: string, spaceId: number): Promise<void>;
  bridgeToggleSpacePause(spaceId: number, paused: boolean): Promise<number[]>;

  // Accounts & Browser Tabs
  accountCreate(input: {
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
  }): Promise<MuseAccount>;
  accountUpdate(
    accountId: string,
    patch: Partial<Omit<MuseAccount, "id" | "createdAt">>,
  ): Promise<MuseAccount | null>;
  accountSetVpnProfile(accountId: string, profileId: string): Promise<void>;
  accountDelete(accountId: string): Promise<boolean>;
  accountStartTab(accountId: string): Promise<void>;
  accountStopTab(accountId: string): Promise<void>;
  accountReloadTab(accountId: string): Promise<void>;
  accountNavigate(accountId: string, url: string): Promise<void>;
  accountResume(accountId: string): Promise<void>;
  accountClearQueue(accountId: string): Promise<number>;
  accountPinSpaceThread(accountId: string, spaceId: number): Promise<string>;
  accountResetSpaceThread(accountId: string, spaceId: number): Promise<void>;
  agyCheckCli(customPath?: string): Promise<{ ok: boolean; path: string }>;
  agyCreateAndPair(spaceId: number): Promise<MuseAccount>;
  blenderCheckBin(customPath?: string): Promise<{ ok: boolean; path: string; version?: string }>;
  blenderCreateAndPair(spaceId: number): Promise<MuseAccount>;
  agyResetSpaceConv(accountId: string, spaceId: number): Promise<void>;
  agyGetLogs(accountId: string): Promise<AgyLogEntry[]>;
  agyClearLogs(accountId: string): Promise<void>;
  agyCancel(accountId: string): Promise<boolean>;
  agyOpenTerminal(
    accountId: string,
    spaceId?: number,
  ): Promise<{ ok: boolean; error?: string; command?: string }>;
  agyRemoteControl(
    action: "status" | "start" | "stop",
    customPath?: string,
  ): Promise<AgyRemoteControlStatus>;
  accountInspectDom(accountId: string): Promise<DomInspectResult>;
  accountTestPrompt(
    accountId: string,
    prompt: string,
  ): Promise<{ ok: boolean; reply?: string; error?: string }>;
  accountScanMedia(accountId: string): Promise<number>;

  // Employee Profiles, Snapshots, ZIP, Swap
  profileSave(
    accountId: string,
    files: EmployeeProfileFiles,
    label?: string,
  ): Promise<{ files: EmployeeProfileFiles; snapshot: ProfileSnapshot }>;
  profileCreateSnapshot(accountId: string, label?: string): Promise<ProfileSnapshot>;
  profileRestoreSnapshot(accountId: string, snapshotId: string): Promise<EmployeeProfileFiles>;
  profileExportZip(accountId: string): Promise<string | null>;
  profileImportZip(accountId: string): Promise<EmployeeProfileFiles | null>;
  profileSwap(
    fromId: string,
    toId: string,
    mode: "copy" | "move",
  ): Promise<{ from: EmployeeProfileFiles; to: EmployeeProfileFiles }>;

  // Tasks & Batches
  taskCreate(input: {
    employeeRef: string;
    prompt: string;
    title?: string;
    priority?: TaskPriority;
    tags?: string[];
    initialStatus?: "backlog" | "queued";
    injectProfile?: boolean;
    spaceMode?: "auto" | "none" | number;
  }): Promise<{ task: TaskTicket; replayed: boolean }>;
  taskUpdate(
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
  ): Promise<TaskTicket>;
  taskComment(
    code: string,
    input: { text: string; triggerFollowUp?: boolean },
  ): Promise<TaskTicket>;
  taskDelete(code: string): Promise<boolean>;
  taskCancel(code: string): Promise<TaskTicket>;
  taskRerun(code: string): Promise<TaskTicket>;
  batchCreate(input: {
    name: string;
    rawPrompts: string;
    targetAccountId: string | "auto";
    injectProfile: boolean;
  }): Promise<BatchJob>;
  batchCancel(batchId: string): Promise<BatchJob>;

  // Library
  libraryFavorite(itemId: string): Promise<LibraryItem | null>;
  libraryTrash(itemId: string): Promise<boolean>;
  libraryOpenFolder(): Promise<string>;

  // API Keys
  apiKeyCreate(name: string, scope: ApiScope): Promise<{ record: ApiKeyRecord; plainToken: string }>;
  apiKeyRevoke(keyId: string): Promise<boolean>;

  // GPU & Colab
  gpuDetect(): Promise<GpuLocalInfo>;
  gpuSubmitJob(input: {
    workerId?: string;
    kind: GpuJobKind;
    payload: Record<string, unknown>;
  }): Promise<GpuJob>;
  gpuColabScript(): Promise<string>;
  gpuColabBridgeHealth(): Promise<ColabBridgeStatus>;
  gpuColabBridgeNew(opts?: {
    gpu?: ColabGpuTier;
    highMem?: boolean;
  }): Promise<{ ok: boolean; stdout?: string; stderr?: string; error?: string }>;
  gpuColabBridgeStop(): Promise<{
    ok: boolean;
    stdout?: string;
    stderr?: string;
    error?: string;
  }>;

  // Settings
  settingsUpdate(patch: Partial<AppSettings>): Promise<AppSettings>;
  settingsValidateSelectors(
    rawJson: string,
  ): Promise<{ ok: boolean; error?: string; value?: SelectorConfig }>;

  // Shared Google Drive Studio
  driveStatus(): Promise<SharedDriveStatus>;
  drivePickFolder(): Promise<string | null>;
  driveOpenFolder(): Promise<{ ok: boolean; error?: string }>;
  driveEnsureSubfolders(drivePatch?: Partial<SharedDriveSettings>): Promise<SharedDriveStatus>;
  driveInitSpaceFolder(
    spaceId: number,
    spaceName?: string,
  ): Promise<{ ok: boolean; projectDir?: string; subfolders?: string[]; error?: string }>;
  driveSyncProfiles(opts?: {
    drive?: Partial<SharedDriveSettings>;
    queueMuseSync?: boolean;
  }): Promise<{ updatedCount: number; queuedTaskCodes: string[] }>;

  onEvent(cb: (ev: MainEvent) => void): () => void;
}

const api: MuseDesktopApi = {
  getSnapshot: () => ipcRenderer.invoke("app:snapshot"),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  setViewLayout: (accountId, bounds) => ipcRenderer.invoke("view:layout", accountId, bounds),

  vpnStart: () => ipcRenderer.invoke("vpn:start"),
  vpnStop: () => ipcRenderer.invoke("vpn:stop"),
  vpnRestart: () => ipcRenderer.invoke("vpn:restart"),
  vpnSaveConfig: (confText) => ipcRenderer.invoke("vpn:save-config", confText),
  vpnCheckIp: (accountId) => ipcRenderer.invoke("vpn:check-ip", accountId),
  vpnProfileCreate: (name, conf) => ipcRenderer.invoke("vpn:profile-create", name, conf),
  vpnProfileSave: (profileId, patch) => ipcRenderer.invoke("vpn:profile-save", profileId, patch),
  vpnProfileDelete: (profileId) => ipcRenderer.invoke("vpn:profile-delete", profileId),
  vpnProfileCheckIp: (profileId) => ipcRenderer.invoke("vpn:profile-check-ip", profileId),

  bridgeExchangeCode: (code) => ipcRenderer.invoke("bridge:exchange-code", code),
  bridgeLogout: () => ipcRenderer.invoke("bridge:logout"),
  bridgeFetchSpaces: () => ipcRenderer.invoke("bridge:fetch-spaces"),
  bridgeCreateSpace: (name, members) => ipcRenderer.invoke("bridge:create-space", name, members),
  bridgeRenameSpace: (spaceId, name) => ipcRenderer.invoke("bridge:rename-space", spaceId, name),
  bridgeAddMember: (spaceId, member) => ipcRenderer.invoke("bridge:add-member", spaceId, member),
  bridgeRemoveMember: (spaceId, member) => ipcRenderer.invoke("bridge:remove-member", spaceId, member),
  bridgeDeleteSpace: (spaceId) => ipcRenderer.invoke("bridge:delete-space", spaceId),
  bridgeFetchHistory: (spaceId, limit) => ipcRenderer.invoke("bridge:fetch-history", spaceId, limit),
  bridgeFetchTyping: (spaceId) => ipcRenderer.invoke("bridge:fetch-typing", spaceId),
  bridgePostOwner: (spaceId, text, to) => ipcRenderer.invoke("bridge:post-owner", spaceId, text, to),
  bridgeAutoPair: (accountId, spaceId, forceRepair) =>
    ipcRenderer.invoke("bridge:auto-pair", accountId, spaceId, forceRepair),
  bridgeUnlinkSpace: (accountId, spaceId) => ipcRenderer.invoke("bridge:unlink-space", accountId, spaceId),
  bridgeToggleSpacePause: (spaceId, paused) =>
    ipcRenderer.invoke("bridge:toggle-space-pause", spaceId, paused),

  accountCreate: (input) => ipcRenderer.invoke("account:create", input),
  accountUpdate: (accountId, patch) => ipcRenderer.invoke("account:update", accountId, patch),
  accountSetVpnProfile: (accountId, profileId) =>
    ipcRenderer.invoke("account:set-vpn-profile", accountId, profileId),
  accountDelete: (accountId) => ipcRenderer.invoke("account:delete", accountId),
  accountStartTab: (accountId) => ipcRenderer.invoke("account:start-tab", accountId),
  accountStopTab: (accountId) => ipcRenderer.invoke("account:stop-tab", accountId),
  accountReloadTab: (accountId) => ipcRenderer.invoke("account:reload-tab", accountId),
  accountNavigate: (accountId, url) => ipcRenderer.invoke("account:navigate", accountId, url),
  accountResume: (accountId) => ipcRenderer.invoke("account:resume", accountId),
  accountClearQueue: (accountId) => ipcRenderer.invoke("account:clear-queue", accountId),
  accountPinSpaceThread: (accountId, spaceId) =>
    ipcRenderer.invoke("account:pin-space-thread", accountId, spaceId),
  accountResetSpaceThread: (accountId, spaceId) =>
    ipcRenderer.invoke("account:reset-space-thread", accountId, spaceId),
  agyCheckCli: (customPath) => ipcRenderer.invoke("agy:check-cli", customPath),
  agyCreateAndPair: (spaceId) => ipcRenderer.invoke("agy:create-and-pair", spaceId),
  blenderCheckBin: (customPath) => ipcRenderer.invoke("blender:check-bin", customPath),
  blenderCreateAndPair: (spaceId) => ipcRenderer.invoke("blender:create-and-pair", spaceId),
  agyResetSpaceConv: (accountId, spaceId) =>
    ipcRenderer.invoke("agy:reset-space-conv", accountId, spaceId),
  agyGetLogs: (accountId) => ipcRenderer.invoke("agy:get-logs", accountId),
  agyClearLogs: (accountId) => ipcRenderer.invoke("agy:clear-logs", accountId),
  agyCancel: (accountId) => ipcRenderer.invoke("agy:cancel", accountId),
  agyOpenTerminal: (accountId, spaceId) =>
    ipcRenderer.invoke("agy:open-terminal", accountId, spaceId),
  agyRemoteControl: (action, customPath) =>
    ipcRenderer.invoke("agy:remote-control", action, customPath),
  accountInspectDom: (accountId) => ipcRenderer.invoke("account:inspect-dom", accountId),
  accountTestPrompt: (accountId, prompt) => ipcRenderer.invoke("account:test-prompt", accountId, prompt),
  accountScanMedia: (accountId) => ipcRenderer.invoke("account:scan-media", accountId),

  profileSave: (accountId, files, label) => ipcRenderer.invoke("profile:save", accountId, files, label),
  profileCreateSnapshot: (accountId, label) =>
    ipcRenderer.invoke("profile:snapshot-create", accountId, label),
  profileRestoreSnapshot: (accountId, snapshotId) =>
    ipcRenderer.invoke("profile:snapshot-restore", accountId, snapshotId),
  profileExportZip: (accountId) => ipcRenderer.invoke("profile:export-zip", accountId),
  profileImportZip: (accountId) => ipcRenderer.invoke("profile:import-zip", accountId),
  profileSwap: (fromId, toId, mode) => ipcRenderer.invoke("profile:swap", fromId, toId, mode),

  taskCreate: (input) => ipcRenderer.invoke("task:create", input),
  taskUpdate: (code, patch) => ipcRenderer.invoke("task:update", code, patch),
  taskComment: (code, input) => ipcRenderer.invoke("task:comment", code, input),
  taskDelete: (code) => ipcRenderer.invoke("task:delete", code),
  taskCancel: (code) => ipcRenderer.invoke("task:cancel", code),
  taskRerun: (code) => ipcRenderer.invoke("task:rerun", code),
  batchCreate: (input) => ipcRenderer.invoke("batch:create", input),
  batchCancel: (batchId) => ipcRenderer.invoke("batch:cancel", batchId),

  libraryFavorite: (itemId) => ipcRenderer.invoke("library:favorite", itemId),
  libraryTrash: (itemId) => ipcRenderer.invoke("library:trash", itemId),
  libraryOpenFolder: () => ipcRenderer.invoke("library:open-folder"),

  apiKeyCreate: (name, scope) => ipcRenderer.invoke("api:key-create", name, scope),
  apiKeyRevoke: (keyId) => ipcRenderer.invoke("api:key-revoke", keyId),

  gpuDetect: () => ipcRenderer.invoke("gpu:detect"),
  gpuSubmitJob: (input) => ipcRenderer.invoke("gpu:submit-job", input),
  gpuColabScript: () => ipcRenderer.invoke("gpu:colab-script"),
  gpuColabBridgeHealth: () => ipcRenderer.invoke("gpu:colab-bridge-health"),
  gpuColabBridgeNew: (opts) => ipcRenderer.invoke("gpu:colab-bridge-new", opts),
  gpuColabBridgeStop: () => ipcRenderer.invoke("gpu:colab-bridge-stop"),

  settingsUpdate: (patch) => ipcRenderer.invoke("settings:update", patch),
  settingsValidateSelectors: (rawJson) => ipcRenderer.invoke("settings:validate-selectors", rawJson),

  driveStatus: () => ipcRenderer.invoke("drive:status"),
  drivePickFolder: () => ipcRenderer.invoke("drive:pick-folder"),
  driveOpenFolder: () => ipcRenderer.invoke("drive:open-folder"),
  driveEnsureSubfolders: (drivePatch) => ipcRenderer.invoke("drive:ensure-subfolders", drivePatch),
  driveInitSpaceFolder: (spaceId, spaceName) =>
    ipcRenderer.invoke("drive:init-space-folder", spaceId, spaceName),
  driveSyncProfiles: (opts) => ipcRenderer.invoke("drive:sync-profiles", opts),

  onEvent: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: MainEvent) => cb(ev);
    ipcRenderer.on("app:event", handler);
    return () => ipcRenderer.removeListener("app:event", handler);
  },
};

contextBridge.exposeInMainWorld("museApi", api);
