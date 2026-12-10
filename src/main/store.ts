import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DEFAULT_SELECTORS } from "../shared/selectors";
import { deriveTaskTitle, defaultEmployeeProfile } from "../shared/features";
import { parseWireproxySocksPort } from "../shared/routing";
import type {
  AccountKind,
  ActivityLogEntry,
  AgyPermissionMode,
  ApiCallLogEntry,
  ApiKeyRecord,
  AppSettings,
  BatchJob,
  BridgeSession,
  EmployeeProfileFiles,
  GpuJob,
  LibraryItem,
  MuseAccount,
  ProfileSnapshot,
  TaskComment,
  TaskTicket,
  VpnProfile,
} from "../shared/types";

const SYNTHETIC_MSG_ID_THRESHOLD = 1_000_000_000_000;

interface PersistedData {
  bridgeSession: BridgeSession | null;
  accounts: MuseAccount[];
  memberTokens: Record<string, string>;
  cursors: Record<string, number>;
  processedMsgIds: Record<string, number[]>;
  pausedSpaces: number[];
  settings: AppSettings;
  vpnProfiles: VpnProfile[];
  employeeProfiles: Record<string, EmployeeProfileFiles>;
  profileSnapshots: Record<string, ProfileSnapshot[]>;
  nextTaskSeq: number;
  tasks: TaskTicket[];
  batches: BatchJob[];
  library: LibraryItem[];
  apiKeys: ApiKeyRecord[];
  apiCallLog: ApiCallLogEntry[];
  gpuJobs: GpuJob[];
  activityLog: ActivityLogEntry[];
}

function makeDefaultSettings(workerToken?: string): AppSettings {
  return {
    bridgeUrl: "https://muse.bbliong.io",
    vpn: {
      enabled: true,
      bypassBridge: true,
    },
    orchestrator: {
      maxHops: 5,
      pacingMs: 2500,
      settleMs: 2800,
      streamTimeoutMs: 240_000,
      replyToAllFromBots: false,
      isolateSpaceThreads: true,
    },
    selectors: DEFAULT_SELECTORS,
    api: {
      enabled: true,
      host: "127.0.0.1",
      port: 47821,
    },
    gpu: {
      ollamaUrl: "http://127.0.0.1:11434",
      comfyUrl: "http://127.0.0.1:8188",
      workerToken: workerToken || crypto.randomBytes(16).toString("hex"),
      colabBridgeUrl: "",
      colabBridgeToken: "",
      colabBridgeUseVpn: true,
      colabBridgeVpnProfileId: "default",
      colabBridgeDefaultGpu: "T4",
      autoFeedbackToMuse: true,
    },
    sharedDrive: {
      enabled: true,
      label: "MUSE CONNECT",
      localPath: "G:\\My Drive\\MUSE CONNECT",
      colabPath: "/content/drive/MyDrive/MUSE CONNECT",
      shareUrl: "",
      subfolders: [
        { name: "01-Research", purpose: "Riset tren, referensi, research brief", ownerHandle: "Curry" },
        { name: "02-Scripts", purpose: "Character bible, naskah/VO, copywriting", ownerHandle: "Shoyu" },
        { name: "03-Illustrations", purpose: "Character sheet, turnaround, prop, background", ownerHandle: "Miso" },
        { name: "04-Blender", purpose: "File .blend, rig, tekstur, skrip bpy", ownerHandle: "AGY" },
        { name: "05-Renders", purpose: "Preview PNG QA & video MP4 final", ownerHandle: "AGY" },
      ],
    },
    minimizeToTray: true,
  };
}

function cloneDefaults(): PersistedData {
  return {
    bridgeSession: null,
    accounts: [],
    memberTokens: {},
    cursors: {},
    processedMsgIds: {},
    pausedSpaces: [],
    settings: makeDefaultSettings(),
    vpnProfiles: [],
    employeeProfiles: {},
    profileSnapshots: {},
    nextTaskSeq: 1,
    tasks: [],
    batches: [],
    library: [],
    apiKeys: [],
    apiCallLog: [],
    gpuJobs: [],
    activityLog: [],
  };
}

export class AppStore {
  private readonly userDataDir: string;
  private readonly storePath: string;
  private readonly wireproxyConfPath: string;
  private readonly vpnProfilesDir: string;
  private readonly libraryDir: string;
  private data: PersistedData;

  constructor(userDataDir: string, appRootDir: string) {
    this.userDataDir = userDataDir;
    fs.mkdirSync(userDataDir, { recursive: true });
    this.vpnProfilesDir = path.join(userDataDir, "vpn-profiles");
    this.libraryDir = path.join(userDataDir, "library");
    fs.mkdirSync(this.vpnProfilesDir, { recursive: true });
    fs.mkdirSync(this.libraryDir, { recursive: true });

    this.storePath = path.join(userDataDir, "muse-hub-store.json");
    this.wireproxyConfPath = path.join(userDataDir, "wireproxy.conf");
    this.seedWireproxyConfig(appRootDir);
    this.data = this.load();
  }

  private seedWireproxyConfig(appRootDir: string): void {
    if (fs.existsSync(this.wireproxyConfPath)) return;
    const realConf = path.join(appRootDir, "vpn", "wireproxy.conf");
    const exampleConf = path.join(appRootDir, "vpn", "wireproxy.conf.example");
    if (fs.existsSync(realConf)) {
      fs.copyFileSync(realConf, this.wireproxyConfPath);
    } else if (fs.existsSync(exampleConf)) {
      fs.copyFileSync(exampleConf, this.wireproxyConfPath);
    }
  }

  private load(): PersistedData {
    const def = cloneDefaults();
    let parsed: Partial<PersistedData> = {};
    if (fs.existsSync(this.storePath)) {
      try {
        parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as Partial<PersistedData>;
      } catch {
        parsed = {};
      }
    }

    const settings: AppSettings = {
      bridgeUrl: parsed.settings?.bridgeUrl || def.settings.bridgeUrl,
      vpn: { ...def.settings.vpn, ...(parsed.settings?.vpn ?? {}) },
      orchestrator: {
        ...def.settings.orchestrator,
        ...(parsed.settings?.orchestrator ?? {}),
        isolateSpaceThreads:
          typeof parsed.settings?.orchestrator?.isolateSpaceThreads === "boolean"
            ? parsed.settings.orchestrator.isolateSpaceThreads
            : def.settings.orchestrator.isolateSpaceThreads,
      },
      selectors: parsed.settings?.selectors ?? def.settings.selectors,
      api: { ...def.settings.api, ...(parsed.settings?.api ?? {}) },
      gpu: {
        ollamaUrl: parsed.settings?.gpu?.ollamaUrl || def.settings.gpu.ollamaUrl,
        comfyUrl: parsed.settings?.gpu?.comfyUrl || def.settings.gpu.comfyUrl,
        workerToken: parsed.settings?.gpu?.workerToken || def.settings.gpu.workerToken,
        colabBridgeUrl:
          typeof parsed.settings?.gpu?.colabBridgeUrl === "string"
            ? parsed.settings.gpu.colabBridgeUrl
            : def.settings.gpu.colabBridgeUrl,
        colabBridgeToken:
          typeof parsed.settings?.gpu?.colabBridgeToken === "string"
            ? parsed.settings.gpu.colabBridgeToken
            : def.settings.gpu.colabBridgeToken,
        colabBridgeUseVpn:
          typeof parsed.settings?.gpu?.colabBridgeUseVpn === "boolean"
            ? parsed.settings.gpu.colabBridgeUseVpn
            : def.settings.gpu.colabBridgeUseVpn,
        colabBridgeVpnProfileId:
          typeof parsed.settings?.gpu?.colabBridgeVpnProfileId === "string" &&
          parsed.settings.gpu.colabBridgeVpnProfileId
            ? parsed.settings.gpu.colabBridgeVpnProfileId
            : def.settings.gpu.colabBridgeVpnProfileId,
        colabBridgeDefaultGpu:
          parsed.settings?.gpu?.colabBridgeDefaultGpu || def.settings.gpu.colabBridgeDefaultGpu,
        autoFeedbackToMuse:
          typeof parsed.settings?.gpu?.autoFeedbackToMuse === "boolean"
            ? parsed.settings.gpu.autoFeedbackToMuse
            : def.settings.gpu.autoFeedbackToMuse,
      },
      sharedDrive: {
        enabled:
          typeof parsed.settings?.sharedDrive?.enabled === "boolean"
            ? parsed.settings.sharedDrive.enabled
            : def.settings.sharedDrive.enabled,
        label:
          typeof parsed.settings?.sharedDrive?.label === "string" &&
          parsed.settings.sharedDrive.label.trim()
            ? parsed.settings.sharedDrive.label
            : def.settings.sharedDrive.label,
        localPath:
          typeof parsed.settings?.sharedDrive?.localPath === "string"
            ? parsed.settings.sharedDrive.localPath
            : def.settings.sharedDrive.localPath,
        colabPath:
          typeof parsed.settings?.sharedDrive?.colabPath === "string"
            ? parsed.settings.sharedDrive.colabPath
            : def.settings.sharedDrive.colabPath,
        shareUrl:
          typeof parsed.settings?.sharedDrive?.shareUrl === "string"
            ? parsed.settings.sharedDrive.shareUrl
            : def.settings.sharedDrive.shareUrl,
        subfolders:
          Array.isArray(parsed.settings?.sharedDrive?.subfolders) &&
          parsed.settings.sharedDrive.subfolders.length > 0
            ? parsed.settings.sharedDrive.subfolders
            : def.settings.sharedDrive.subfolders,
      },
      minimizeToTray:
        typeof parsed.settings?.minimizeToTray === "boolean"
          ? parsed.settings.minimizeToTray
          : def.settings.minimizeToTray,
    };

    const existingDefaultConf = this.readWireproxyConf();
    let vpnProfiles: VpnProfile[] = Array.isArray(parsed.vpnProfiles) ? parsed.vpnProfiles : [];
    if (vpnProfiles.length === 0) {
      const addr = parseWireproxySocksPort(existingDefaultConf);
      vpnProfiles = [
        {
          id: "default",
          name: "Default WireGuard",
          enabled: settings.vpn.enabled,
          conf: existingDefaultConf,
          socksHost: addr.host,
          socksPort: addr.port,
        },
      ];
    } else {
      // Keep default profile synced with userData/wireproxy.conf on disk if present.
      const defIdx = vpnProfiles.findIndex((p) => p.id === "default");
      if (defIdx >= 0 && existingDefaultConf.trim() && !vpnProfiles[defIdx].conf.trim()) {
        const addr = parseWireproxySocksPort(existingDefaultConf);
        vpnProfiles[defIdx] = {
          ...vpnProfiles[defIdx],
          conf: existingDefaultConf,
          socksHost: addr.host,
          socksPort: addr.port,
        };
      }
    }

    // Ensure every profile has its .conf file materialized for wireproxy-linux/exe.
    for (const p of vpnProfiles) {
      this.writeProfileConfFile(p.id, p.conf);
    }

    const rawCursors: Record<string, number> =
      parsed.cursors && typeof parsed.cursors === "object" ? { ...parsed.cursors } : {};
    const rawProcessed: Record<string, number[]> =
      parsed.processedMsgIds && typeof parsed.processedMsgIds === "object"
        ? { ...parsed.processedMsgIds }
        : {};

    let sanitizedState = false;
    for (const [member, arr] of Object.entries(rawProcessed)) {
      if (!Array.isArray(arr)) {
        rawProcessed[member] = [];
        sanitizedState = true;
        continue;
      }
      const clean = arr.filter(
        (id) => typeof id === "number" && Number.isFinite(id) && id > 0 && id < SYNTHETIC_MSG_ID_THRESHOLD,
      );
      if (clean.length !== arr.length) {
        rawProcessed[member] = clean;
        sanitizedState = true;
      }
    }

    for (const [key, val] of Object.entries(rawCursors)) {
      if (typeof val !== "number" || !Number.isFinite(val) || val >= SYNTHETIC_MSG_ID_THRESHOLD) {
        const colonIdx = key.lastIndexOf(":");
        const member = colonIdx > 0 ? key.slice(0, colonIdx) : "";
        const spaceSuffix = colonIdx > 0 ? key.slice(colonIdx) : "";
        let maxOtherInSpace = 0;
        if (spaceSuffix) {
          for (const [okKey, okVal] of Object.entries(rawCursors)) {
            if (
              okKey !== key &&
              okKey.endsWith(spaceSuffix) &&
              typeof okVal === "number" &&
              Number.isFinite(okVal) &&
              okVal < SYNTHETIC_MSG_ID_THRESHOLD
            ) {
              maxOtherInSpace = Math.max(maxOtherInSpace, okVal);
            }
          }
        }
        const memberProcessedMax = (rawProcessed[member] ?? []).reduce((m, id) => Math.max(m, id), 0);
        rawCursors[key] = maxOtherInSpace > 0 ? maxOtherInSpace : memberProcessedMax;
        sanitizedState = true;
      }
    }

    const loaded: PersistedData = {
      bridgeSession: parsed.bridgeSession ?? null,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      memberTokens: parsed.memberTokens && typeof parsed.memberTokens === "object" ? parsed.memberTokens : {},
      cursors: rawCursors,
      processedMsgIds: rawProcessed,
      pausedSpaces: Array.isArray(parsed.pausedSpaces) ? parsed.pausedSpaces : [],
      settings,
      vpnProfiles,
      employeeProfiles:
        parsed.employeeProfiles && typeof parsed.employeeProfiles === "object"
          ? parsed.employeeProfiles
          : {},
      profileSnapshots:
        parsed.profileSnapshots && typeof parsed.profileSnapshots === "object"
          ? parsed.profileSnapshots
          : {},
      nextTaskSeq: typeof parsed.nextTaskSeq === "number" && parsed.nextTaskSeq >= 1 ? parsed.nextTaskSeq : 1,
      tasks: (Array.isArray(parsed.tasks) ? parsed.tasks.slice(-500) : []).map((t) => ({
        ...t,
        title: t.title?.trim() || deriveTaskTitle(t.prompt || ""),
        priority: t.priority || "medium",
        tags: Array.isArray(t.tags) ? t.tags : [],
        comments: Array.isArray(t.comments) ? t.comments : [],
      })),
      batches: Array.isArray(parsed.batches) ? parsed.batches.slice(-100) : [],
      library: Array.isArray(parsed.library) ? parsed.library.slice(-1000) : [],
      apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
      apiCallLog: Array.isArray(parsed.apiCallLog) ? parsed.apiCallLog.slice(-200) : [],
      gpuJobs: Array.isArray(parsed.gpuJobs) ? parsed.gpuJobs.slice(-200) : [],
      activityLog: Array.isArray(parsed.activityLog) ? parsed.activityLog.slice(-200) : [],
    };

    // Persist non-destructively if workerToken, vpnProfiles, or synthetic cursors were cleaned/seeded.
    if (!parsed.settings?.gpu?.workerToken || !Array.isArray(parsed.vpnProfiles) || sanitizedState) {
      this.data = loaded;
      this.save();
    }
    return loaded;
  }

  private save(): void {
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.storePath);
  }

  getUserDataDir(): string {
    return this.userDataDir;
  }

  getLibraryDir(): string {
    return this.libraryDir;
  }

  getVpnProfileConfPath(profileId: string): string {
    if (profileId === "default") return this.wireproxyConfPath;
    return path.join(this.vpnProfilesDir, `${profileId}.conf`);
  }

  private writeProfileConfFile(profileId: string, content: string): void {
    const filePath = this.getVpnProfileConfPath(profileId);
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, filePath);
  }

  getWireproxyConfPath(): string {
    return this.wireproxyConfPath;
  }

  readWireproxyConf(): string {
    try {
      return fs.readFileSync(this.wireproxyConfPath, "utf8");
    } catch {
      return "";
    }
  }

  writeWireproxyConf(content: string): void {
    this.writeProfileConfFile("default", content);
    const idx = this.data.vpnProfiles.findIndex((p) => p.id === "default");
    const addr = parseWireproxySocksPort(content);
    if (idx >= 0) {
      this.data.vpnProfiles[idx] = {
        ...this.data.vpnProfiles[idx],
        conf: content,
        socksHost: addr.host,
        socksPort: addr.port,
      };
      this.save();
    }
  }

  // ---- Multi-WireGuard Profiles ----
  getVpnProfiles(): VpnProfile[] {
    return this.data.vpnProfiles;
  }

  getVpnProfile(profileId: string): VpnProfile | undefined {
    return this.data.vpnProfiles.find((p) => p.id === profileId);
  }

  createVpnProfile(input: { name: string; conf?: string }): VpnProfile {
    const usedPorts = new Set(this.data.vpnProfiles.map((p) => p.socksPort));
    let nextPort = 1081;
    while (usedPorts.has(nextPort)) nextPort++;
    const id = `wg-${crypto.randomUUID().slice(0, 6)}`;
    const baseConf =
      input.conf?.trim() ||
      this.readWireproxyConf().replace(
        /BindAddress\s*=\s*[^\r\n]+/i,
        `BindAddress = 127.0.0.1:${nextPort}`,
      );
    const addr = parseWireproxySocksPort(baseConf);
    const profile: VpnProfile = {
      id,
      name: input.name.trim() || `WireGuard ${nextPort}`,
      enabled: false,
      conf: baseConf,
      socksHost: addr.host,
      socksPort: addr.port,
    };
    this.writeProfileConfFile(id, baseConf);
    this.data.vpnProfiles.push(profile);
    this.save();
    return profile;
  }

  updateVpnProfile(
    profileId: string,
    patch: Partial<Pick<VpnProfile, "name" | "enabled" | "conf">>,
  ): VpnProfile | null {
    const idx = this.data.vpnProfiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return null;
    const cur = this.data.vpnProfiles[idx];
    const nextConf = patch.conf !== undefined ? patch.conf : cur.conf;
    const addr = parseWireproxySocksPort(nextConf);
    const updated: VpnProfile = {
      ...cur,
      ...(patch.name !== undefined ? { name: patch.name.trim() || cur.name } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      conf: nextConf,
      socksHost: addr.host,
      socksPort: addr.port,
    };
    this.data.vpnProfiles[idx] = updated;
    if (patch.conf !== undefined) {
      this.writeProfileConfFile(profileId, nextConf);
    }
    if (profileId === "default" && patch.enabled !== undefined) {
      this.data.settings.vpn.enabled = patch.enabled;
    }
    this.save();
    return updated;
  }

  deleteVpnProfile(profileId: string): boolean {
    if (profileId === "default") return false;
    const prev = this.data.vpnProfiles.length;
    this.data.vpnProfiles = this.data.vpnProfiles.filter((p) => p.id !== profileId);
    if (this.data.vpnProfiles.length === prev) return false;
    for (const acc of this.data.accounts) {
      if (acc.vpnProfileId === profileId) {
        acc.vpnProfileId = "default";
      }
    }
    try {
      fs.unlinkSync(this.getVpnProfileConfPath(profileId));
    } catch {
      /* ignore */
    }
    this.save();
    return true;
  }

  // ---- Bridge Session & Accounts ----
  getBridgeSession(): BridgeSession | null {
    return this.data.bridgeSession;
  }

  setBridgeSession(session: BridgeSession | null): void {
    this.data.bridgeSession = session;
    this.save();
  }

  getAccounts(): MuseAccount[] {
    return this.data.accounts;
  }

  getAccount(accountId: string): MuseAccount | undefined {
    return this.data.accounts.find((a) => a.id === accountId);
  }

  addAccount(input: {
    label: string;
    role: string;
    memberName: string;
    loginEmail?: string;
    vpnProfileId?: string;
    kind?: AccountKind;
    onlyDirectMention?: boolean;
    agyCliPath?: string;
    agyWorkspaceDir?: string;
    agyPermissionMode?: AgyPermissionMode;
    agyModel?: string;
    agyTimeoutSec?: number;
    blenderExePath?: string;
  }): MuseAccount {
    const isAgy = input.kind === "agy_cli";
    const isBlender = input.kind === "blender_agent";
    const isWorker = isAgy || isBlender;
    const acc: MuseAccount = {
      id: crypto.randomUUID().slice(0, 8),
      label: input.label.trim(),
      role:
        input.role.trim() ||
        (isBlender
          ? "Blender 5.3.1 Render Agent (Tanpa LLM)"
          : isAgy
            ? "Technical Director (Blender & Code)"
            : "Muse Assistant"),
      memberName: input.memberName.trim() || input.label.trim(),
      ...(input.loginEmail?.trim() ? { loginEmail: input.loginEmail.trim() } : {}),
      kind: input.kind ?? "muse_tab",
      onlyDirectMention: input.onlyDirectMention ?? isWorker,
      ...(isAgy
        ? {
            agyCliPath: input.agyCliPath?.trim() || undefined,
            agyWorkspaceDir: input.agyWorkspaceDir?.trim() || "",
            agyPermissionMode: input.agyPermissionMode ?? "skip",
            agyModel: input.agyModel?.trim() || undefined,
            agyTimeoutSec: input.agyTimeoutSec ?? 300,
            agySpaceConvIds: {},
          }
        : {}),
      ...(isBlender
        ? {
            blenderExePath: input.blenderExePath?.trim() || undefined,
            agyWorkspaceDir: input.agyWorkspaceDir?.trim() || "",
            agyTimeoutSec: input.agyTimeoutSec ?? 300,
          }
        : {}),
      linkedSpaceIds: [],
      vpnProfileId: isWorker ? "direct" : input.vpnProfileId || "default",
      injectProfile: false,
      createdAt: new Date().toISOString(),
    };
    this.data.accounts.push(acc);
    this.data.employeeProfiles[acc.id] = defaultEmployeeProfile(acc.label, acc.role);
    this.save();
    return acc;
  }

  updateAccount(
    accountId: string,
    patch: Partial<Omit<MuseAccount, "id" | "createdAt">>,
  ): MuseAccount | null {
    const idx = this.data.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return null;
    this.data.accounts[idx] = { ...this.data.accounts[idx], ...patch };
    this.save();
    return this.data.accounts[idx];
  }

  removeAccount(accountId: string): boolean {
    const prevLen = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter((a) => a.id !== accountId);
    if (this.data.accounts.length !== prevLen) {
      delete this.data.employeeProfiles[accountId];
      delete this.data.profileSnapshots[accountId];
      this.save();
      return true;
    }
    return false;
  }

  linkAccountSpace(accountId: string, spaceId: number): void {
    const acc = this.getAccount(accountId);
    if (!acc) return;
    if (!acc.linkedSpaceIds.includes(spaceId)) {
      acc.linkedSpaceIds = [...acc.linkedSpaceIds, spaceId];
      this.save();
    }
  }

  unlinkAccountSpace(accountId: string, spaceId: number): void {
    const acc = this.getAccount(accountId);
    if (!acc) return;
    acc.linkedSpaceIds = acc.linkedSpaceIds.filter((id) => id !== spaceId);
    this.save();
  }

  getAccountSpaceThreadUrl(accountId: string, spaceId: number): string | null {
    const acc = this.getAccount(accountId);
    if (!acc?.spaceThreadUrls) return null;
    const raw = acc.spaceThreadUrls[String(spaceId)];
    return raw && raw.trim() ? raw.trim() : null;
  }

  setAccountSpaceThreadUrl(
    accountId: string,
    spaceId: number,
    url: string | null,
  ): MuseAccount | null {
    const idx = this.data.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return null;
    const cur = this.data.accounts[idx];
    const nextMap: Record<string, string> = { ...(cur.spaceThreadUrls ?? {}) };
    if (url && url.trim()) {
      nextMap[String(spaceId)] = url.trim();
    } else {
      delete nextMap[String(spaceId)];
    }
    this.data.accounts[idx] = { ...cur, spaceThreadUrls: nextMap };
    this.save();
    return this.data.accounts[idx];
  }

  getAgySpaceConvId(accountId: string, spaceId: number): string | null {
    const acc = this.getAccount(accountId);
    if (!acc?.agySpaceConvIds) return null;
    const raw = acc.agySpaceConvIds[String(spaceId)];
    return raw && raw.trim() ? raw.trim() : null;
  }

  setAgySpaceConvId(
    accountId: string,
    spaceId: number,
    convId: string | null,
  ): MuseAccount | null {
    const idx = this.data.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return null;
    const cur = this.data.accounts[idx];
    const nextMap: Record<string, string> = { ...(cur.agySpaceConvIds ?? {}) };
    if (convId && convId.trim()) {
      nextMap[String(spaceId)] = convId.trim();
    } else {
      delete nextMap[String(spaceId)];
    }
    this.data.accounts[idx] = { ...cur, agySpaceConvIds: nextMap };
    this.save();
    return this.data.accounts[idx];
  }

  getMemberToken(memberName: string): string | null {
    return this.data.memberTokens[memberName] ?? null;
  }

  setMemberToken(memberName: string, token: string): void {
    this.data.memberTokens[memberName] = token;
    this.save();
  }

  deleteMemberToken(memberName: string): void {
    delete this.data.memberTokens[memberName];
    this.save();
  }

  getMemberTokensPresent(): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(this.data.memberTokens)) {
      out[k] = Boolean(v);
    }
    return out;
  }

  getCursor(memberName: string, spaceId: number): number {
    return this.data.cursors[`${memberName}:${spaceId}`] ?? 0;
  }

  setCursor(memberName: string, spaceId: number, cursor: number): void {
    if (!Number.isFinite(cursor) || cursor <= 0 || cursor >= SYNTHETIC_MSG_ID_THRESHOLD) return;
    const key = `${memberName}:${spaceId}`;
    if (cursor > (this.data.cursors[key] ?? 0)) {
      this.data.cursors[key] = cursor;
      this.save();
    }
  }

  forceSetCursor(memberName: string, spaceId: number, cursor: number): void {
    if (!Number.isFinite(cursor) || cursor < 0 || cursor >= SYNTHETIC_MSG_ID_THRESHOLD) return;
    this.data.cursors[`${memberName}:${spaceId}`] = cursor;
    this.save();
  }

  getProcessedIds(memberName: string): number[] {
    return this.data.processedMsgIds[memberName] ?? [];
  }

  markProcessed(memberName: string, msgId: number): void {
    if (!Number.isFinite(msgId) || msgId <= 0 || msgId >= SYNTHETIC_MSG_ID_THRESHOLD) return;
    const arr = this.data.processedMsgIds[memberName] ?? [];
    if (!arr.includes(msgId)) {
      arr.push(msgId);
      if (arr.length > 500) {
        arr.splice(0, arr.length - 500);
      }
      this.data.processedMsgIds[memberName] = arr;
      this.save();
    }
  }

  getPausedSpaces(): number[] {
    return this.data.pausedSpaces;
  }

  isSpacePaused(spaceId: number): boolean {
    return this.data.pausedSpaces.includes(spaceId);
  }

  setSpacePaused(spaceId: number, paused: boolean): number[] {
    if (paused) {
      if (!this.data.pausedSpaces.includes(spaceId)) {
        this.data.pausedSpaces.push(spaceId);
      }
    } else {
      this.data.pausedSpaces = this.data.pausedSpaces.filter((id) => id !== spaceId);
    }
    this.save();
    return this.data.pausedSpaces;
  }

  // ---- Employee Profiles & Snapshots ----
  getAllEmployeeProfiles(): Record<string, EmployeeProfileFiles> {
    const out: Record<string, EmployeeProfileFiles> = {};
    for (const acc of this.data.accounts) {
      out[acc.id] = this.getEmployeeProfile(acc.id);
    }
    return out;
  }

  getEmployeeProfile(accountId: string): EmployeeProfileFiles {
    const existing = this.data.employeeProfiles[accountId];
    if (existing) return existing;
    const acc = this.getAccount(accountId);
    const created = defaultEmployeeProfile(acc?.label || "Muse", acc?.role || "Assistant");
    this.data.employeeProfiles[accountId] = created;
    this.save();
    return created;
  }

  setEmployeeProfile(accountId: string, files: EmployeeProfileFiles): void {
    this.data.employeeProfiles[accountId] = files;
    this.save();
  }

  getAllProfileSnapshots(): Record<string, ProfileSnapshot[]> {
    return this.data.profileSnapshots;
  }

  getProfileSnapshots(accountId: string): ProfileSnapshot[] {
    return this.data.profileSnapshots[accountId] ?? [];
  }

  addProfileSnapshot(accountId: string, label: string, files: EmployeeProfileFiles): ProfileSnapshot {
    const snap: ProfileSnapshot = {
      id: `snap-${crypto.randomUUID().slice(0, 8)}`,
      accountId,
      label,
      createdAt: new Date().toISOString(),
      files: { ...files },
    };
    const list = this.data.profileSnapshots[accountId] ?? [];
    list.unshift(snap);
    if (list.length > 30) list.splice(30);
    this.data.profileSnapshots[accountId] = list;
    this.save();
    return snap;
  }

  // ---- Tasks & Batches ----
  allocateTaskSeq(): number {
    const seq = this.data.nextTaskSeq++;
    this.save();
    return seq;
  }

  getTasks(): TaskTicket[] {
    return this.data.tasks;
  }

  getTask(code: string): TaskTicket | undefined {
    return this.data.tasks.find((t) => t.code.toUpperCase() === code.trim().toUpperCase());
  }

  findTaskByRequestId(requestId: string): TaskTicket | undefined {
    return this.data.tasks.find((t) => t.requestId && t.requestId === requestId);
  }

  addTask(task: TaskTicket): void {
    this.data.tasks.unshift(task);
    if (this.data.tasks.length > 500) {
      this.data.tasks.splice(500);
    }
    this.save();
  }

  updateTask(code: string, patch: Partial<TaskTicket>): TaskTicket | null {
    const idx = this.data.tasks.findIndex((t) => t.code.toUpperCase() === code.trim().toUpperCase());
    if (idx < 0) return null;
    this.data.tasks[idx] = {
      ...this.data.tasks[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.save();
    return this.data.tasks[idx];
  }

  addTaskComment(
    code: string,
    comment: Omit<TaskComment, "id" | "createdAt">,
  ): TaskTicket | null {
    const idx = this.data.tasks.findIndex((t) => t.code.toUpperCase() === code.trim().toUpperCase());
    if (idx < 0) return null;
    const entry: TaskComment = {
      id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
      author: comment.author,
      authorKind: comment.authorKind,
      text: comment.text,
      createdAt: new Date().toISOString(),
    };
    const nextComments = [...(this.data.tasks[idx].comments ?? []), entry];
    this.data.tasks[idx] = {
      ...this.data.tasks[idx],
      comments: nextComments,
      updatedAt: entry.createdAt,
    };
    this.save();
    return this.data.tasks[idx];
  }

  deleteTask(code: string): boolean {
    const prev = this.data.tasks.length;
    this.data.tasks = this.data.tasks.filter(
      (t) => t.code.toUpperCase() !== code.trim().toUpperCase(),
    );
    if (this.data.tasks.length !== prev) {
      this.save();
      return true;
    }
    return false;
  }

  getBatches(): BatchJob[] {
    return this.data.batches;
  }

  getBatch(batchId: string): BatchJob | undefined {
    return this.data.batches.find((b) => b.id === batchId);
  }

  addBatch(batch: BatchJob): void {
    this.data.batches.unshift(batch);
    if (this.data.batches.length > 100) {
      this.data.batches.splice(100);
    }
    this.save();
  }

  updateBatch(batchId: string, patch: Partial<BatchJob>): BatchJob | null {
    const idx = this.data.batches.findIndex((b) => b.id === batchId);
    if (idx < 0) return null;
    this.data.batches[idx] = { ...this.data.batches[idx], ...patch };
    this.save();
    return this.data.batches[idx];
  }

  // ---- Library ----
  getLibrary(): LibraryItem[] {
    return this.data.library;
  }

  getLibraryItem(itemId: string): LibraryItem | undefined {
    return this.data.library.find((i) => i.id === itemId);
  }

  findLibraryBySha256(sha256: string): LibraryItem | undefined {
    return this.data.library.find((i) => i.sha256 === sha256);
  }

  addLibraryItem(item: LibraryItem): void {
    this.data.library.unshift(item);
    if (this.data.library.length > 1000) {
      this.data.library.splice(1000);
    }
    this.save();
  }

  updateLibraryItem(itemId: string, patch: Partial<LibraryItem>): LibraryItem | null {
    const idx = this.data.library.findIndex((i) => i.id === itemId);
    if (idx < 0) return null;
    this.data.library[idx] = { ...this.data.library[idx], ...patch };
    this.save();
    return this.data.library[idx];
  }

  removeLibraryItem(itemId: string): boolean {
    const prev = this.data.library.length;
    this.data.library = this.data.library.filter((i) => i.id !== itemId);
    if (this.data.library.length !== prev) {
      this.save();
      return true;
    }
    return false;
  }

  // ---- API Keys & Call Logs ----
  getApiKeys(): ApiKeyRecord[] {
    return this.data.apiKeys;
  }

  addApiKey(rec: ApiKeyRecord): void {
    this.data.apiKeys.unshift(rec);
    this.save();
  }

  touchApiKey(id: string): void {
    const rec = this.data.apiKeys.find((k) => k.id === id);
    if (rec) {
      rec.lastUsedAt = new Date().toISOString();
      this.save();
    }
  }

  revokeApiKey(id: string): boolean {
    const rec = this.data.apiKeys.find((k) => k.id === id);
    if (!rec || rec.revokedAt) return false;
    rec.revokedAt = new Date().toISOString();
    this.save();
    return true;
  }

  getApiCallLog(): ApiCallLogEntry[] {
    return this.data.apiCallLog;
  }

  appendApiCallLog(entry: ApiCallLogEntry): void {
    this.data.apiCallLog.push(entry);
    if (this.data.apiCallLog.length > 200) {
      this.data.apiCallLog.splice(0, this.data.apiCallLog.length - 200);
    }
    this.save();
  }

  // ---- GPU Jobs ----
  getGpuJobs(): GpuJob[] {
    return this.data.gpuJobs;
  }

  getGpuJob(id: string): GpuJob | undefined {
    return this.data.gpuJobs.find((j) => j.id === id);
  }

  addGpuJob(job: GpuJob): void {
    this.data.gpuJobs.unshift(job);
    if (this.data.gpuJobs.length > 200) {
      this.data.gpuJobs.splice(200);
    }
    this.save();
  }

  updateGpuJob(id: string, patch: Partial<GpuJob>): GpuJob | null {
    const idx = this.data.gpuJobs.findIndex((j) => j.id === id);
    if (idx < 0) return null;
    this.data.gpuJobs[idx] = { ...this.data.gpuJobs[idx], ...patch };
    this.save();
    return this.data.gpuJobs[idx];
  }

  // ---- Settings & Activity Log ----
  getSettings(): AppSettings {
    return this.data.settings;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.data.settings = {
      bridgeUrl: patch.bridgeUrl ?? this.data.settings.bridgeUrl,
      vpn: { ...this.data.settings.vpn, ...(patch.vpn ?? {}) },
      orchestrator: { ...this.data.settings.orchestrator, ...(patch.orchestrator ?? {}) },
      selectors: patch.selectors ?? this.data.settings.selectors,
      api: { ...this.data.settings.api, ...(patch.api ?? {}) },
      gpu: { ...this.data.settings.gpu, ...(patch.gpu ?? {}) },
      sharedDrive: {
        ...this.data.settings.sharedDrive,
        ...(patch.sharedDrive ?? {}),
        subfolders:
          patch.sharedDrive?.subfolders ?? this.data.settings.sharedDrive.subfolders,
      },
      minimizeToTray:
        typeof patch.minimizeToTray === "boolean"
          ? patch.minimizeToTray
          : this.data.settings.minimizeToTray,
    };
    this.save();
    return this.data.settings;
  }

  getActivityLog(): ActivityLogEntry[] {
    return this.data.activityLog;
  }

  appendLog(level: ActivityLogEntry["level"], source: string, message: string): ActivityLogEntry {
    const entry: ActivityLogEntry = {
      id: crypto.randomUUID().slice(0, 8),
      ts: new Date().toISOString(),
      level,
      source,
      message,
    };
    this.data.activityLog.push(entry);
    if (this.data.activityLog.length > 200) {
      this.data.activityLog.splice(0, this.data.activityLog.length - 200);
    }
    this.save();
    return entry;
  }
}
