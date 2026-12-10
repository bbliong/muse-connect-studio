export type AccountState =
  | "OFFLINE"
  | "IDLE"
  | "SENDING"
  | "STREAMING"
  | "SETTLING"
  | "NEEDS_HUMAN";

export type AccountKind = "muse_tab" | "agy_cli" | "blender_agent";
export type AgyPermissionMode = "auto" | "accept-edits" | "skip";

export interface MuseAccount {
  id: string;
  label: string;
  role: string;
  memberName: string;
  loginEmail?: string;
  kind?: AccountKind;
  onlyDirectMention?: boolean;
  agyCliPath?: string;
  agyWorkspaceDir?: string;
  agyPermissionMode?: AgyPermissionMode;
  agyModel?: string;
  agyTimeoutSec?: number;
  blenderExePath?: string;
  agySpaceConvIds?: Record<string, string>;
  linkedSpaceIds: number[];
  spaceThreadUrls?: Record<string, string>;
  vpnProfileId?: string;
  injectProfile?: boolean;
  detectedName?: string | null;
  detectedEmail?: string | null;
  createdAt: string;
}

export interface AccountRuntime {
  accountId: string;
  state: AccountState;
  queueLength: number;
  activeSpaceId: number | null;
  activeTaskCode: string | null;
  activePromptPreview: string | null;
  lastError: string | null;
  pageLoaded: boolean;
  pageUrl: string | null;
  wsConnected: boolean;
}

export interface BridgeSession {
  session: string;
  email: string;
  userId: number;
}

export interface SpaceMemberInfo {
  name: string;
  pairStatus: string;
}

export interface BridgeSpace {
  id: number;
  name: string;
  members: SpaceMemberInfo[];
}

export interface BridgeMessage {
  id: number;
  from: string;
  to: string;
  kind?: string;
  room?: string;
  text: string;
  ts: string;
  cid?: string;
  spaceId: number;
}

export interface SelectorConfig {
  input: string[];
  sendButton: string[];
  stopButton: string[];
  messageContainer: string[];
  assistantMessage: string[];
  loginIndicators: string[];
}

export interface WireGuardSettings {
  enabled: boolean;
  bypassBridge: boolean;
}

export interface VpnProfile {
  id: string;
  name: string;
  enabled: boolean;
  conf: string;
  socksHost: string;
  socksPort: number;
}

export interface OrchestratorSettings {
  maxHops: number;
  pacingMs: number;
  settleMs: number;
  streamTimeoutMs: number;
  replyToAllFromBots: boolean;
  isolateSpaceThreads: boolean;
}

export interface ApiSettings {
  enabled: boolean;
  host: string;
  port: number;
}

export type ColabGpuTier = "CPU" | "T4" | "L4" | "A100" | "H100" | "G4";

export interface GpuSettings {
  ollamaUrl: string;
  comfyUrl: string;
  workerToken: string;
  colabBridgeUrl: string;
  colabBridgeToken: string;
  colabBridgeUseVpn: boolean;
  colabBridgeVpnProfileId: string;
  colabBridgeDefaultGpu: ColabGpuTier;
  autoFeedbackToMuse: boolean;
}

export interface ColabBridgeStatus {
  configured: boolean;
  ok: boolean;
  url: string;
  viaVpn: boolean;
  colabBin?: string;
  colabVersion?: string;
  sessionsRaw?: string;
  activeJobs?: number;
  error?: string;
  checkedAt: string;
}

export interface SharedDriveSubfolder {
  name: string;
  purpose: string;
  ownerHandle: string;
}

export interface SharedDriveSettings {
  enabled: boolean;
  label: string;
  localPath: string;
  colabPath: string;
  shareUrl: string;
  subfolders: SharedDriveSubfolder[];
}

export interface SharedDriveStatus {
  exists: boolean;
  localPath: string;
  subfolders: Array<{ name: string; exists: boolean; fileCount: number }>;
  error?: string;
}

export interface AppSettings {
  bridgeUrl: string;
  vpn: WireGuardSettings;
  orchestrator: OrchestratorSettings;
  selectors: SelectorConfig;
  api: ApiSettings;
  gpu: GpuSettings;
  sharedDrive: SharedDriveSettings;
  minimizeToTray: boolean;
}

export type VpnRuntimeStatus =
  | "stopped"
  | "starting"
  | "running"
  | "needs_config"
  | "error";

export interface VpnStatusInfo {
  profileId?: string;
  profileName?: string;
  status: VpnRuntimeStatus;
  enabled: boolean;
  bypassBridge: boolean;
  socksHost: string;
  socksPort: number;
  hasPlaceholder: boolean;
  binaryPresent: boolean;
  error: string | null;
  log: string;
  lastIp: IpCheckResult | null;
}

export interface VpnPoolStatus {
  defaultProfileId: string;
  profiles: Record<string, VpnStatusInfo>;
}

export interface IpCheckResult {
  ok: boolean;
  ip?: string | null;
  city?: string;
  country?: string;
  org?: string;
  error?: string;
  checkedAt?: string;
}

export interface EmployeeProfileFiles {
  identity: string;
  soul: string;
  memory: string;
  skills: string;
}

export interface ProfileSnapshot {
  id: string;
  accountId: string;
  label: string;
  createdAt: string;
  files: EmployeeProfileFiles;
}

export type TaskStatus =
  | "backlog"
  | "queued"
  | "running"
  | "review"
  | "done"
  | "failed"
  | "cancelled"
  | "needs_human";

export type TaskPriority = "low" | "medium" | "high";

export type KanbanColumnId = "backlog" | "queued" | "running" | "review" | "done";

export interface TaskComment {
  id: string;
  author: string;
  authorKind: "user" | "muse" | "agent" | "system";
  text: string;
  createdAt: string;
}

export interface TaskTicket {
  code: string;
  seq: number;
  title: string;
  priority: TaskPriority;
  tags: string[];
  notes?: string;
  comments: TaskComment[];
  parentCode?: string;
  spaceId?: number;
  injectProfile?: boolean;
  accountId: string;
  accountLabel: string;
  memberName: string;
  prompt: string;
  reply: string | null;
  status: TaskStatus;
  source: "ui" | "space" | "batch" | "api" | "mcp" | "muse";
  batchId?: string;
  requestId?: string;
  error?: string | null;
  libraryItemIds: string[];
  createdAt: string;
  updatedAt?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface BatchJob {
  id: string;
  name: string;
  targetAccountId: string | "auto";
  injectProfile: boolean;
  taskCodes: string[];
  status: "running" | "done" | "cancelled";
  createdAt: string;
}

export interface LibraryItem {
  id: string;
  taskCode?: string;
  accountId?: string;
  accountLabel?: string;
  prompt: string;
  kind: "image" | "video" | "file";
  fileName: string;
  filePath: string;
  mime: string;
  bytes: number;
  sha256: string;
  favorite: boolean;
  createdAt: string;
}

export type ApiScope = "read" | "generate" | "staff";

export interface ApiKeyRecord {
  id: string;
  name: string;
  scope: ApiScope;
  tokenSha256: string;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export interface ApiCallLogEntry {
  id: string;
  ts: string;
  keyName: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface GpuLocalInfo {
  detected: boolean;
  name: string;
  vramTotalMb?: number;
  vramUsedMb?: number;
  tempC?: number;
  driver?: string;
  ollamaOk: boolean;
  ollamaModels: string[];
  comfyOk: boolean;
  ffmpegOk: boolean;
  checkedAt: string;
}

export interface GpuWorker {
  id: string;
  name: string;
  kind: "colab" | "remote";
  gpuName: string;
  vramGb?: number;
  status: "online" | "busy" | "offline";
  lastHeartbeatAt: string;
  capabilities: string[];
}

export type GpuJobKind = "ollama" | "comfyui" | "ffmpeg" | "colab_cli" | "colab_python" | "custom";

export interface GpuJobOrigin {
  kind: "task" | "space" | "ui" | "api";
  accountId?: string;
  memberName?: string;
  taskCode?: string;
  spaceId?: number;
  replyTo?: string;
  hop?: number;
}

export interface GpuJob {
  id: string;
  workerId: string;
  kind: GpuJobKind;
  payload: Record<string, unknown>;
  status: "queued" | "running" | "done" | "failed";
  origin?: GpuJobOrigin;
  resultText?: string;
  libraryItemIds: string[];
  error?: string;
  createdAt: string;
  completedAt?: string;
}

export interface ActivityLogEntry {
  id: string;
  ts: string;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
}

export interface ExtractedMediaRef {
  url: string;
  kind: "image" | "video" | "file";
}

export interface DomInspectResult {
  url: string;
  loginDetected: boolean;
  counts: {
    input: number;
    sendButton: number;
    stopButton: number;
    messageContainer: number;
    assistantMessage: number;
    loginIndicators: number;
  };
  matchedSelectors: {
    input: string | null;
    sendButton: string | null;
    stopButton: string | null;
    messageContainer: string | null;
    assistantMessage: string | null;
  };
  lastAssistantPreview: string | null;
  mediaCount?: number;
}

export interface AppSnapshot {
  bridgeSession: BridgeSession | null;
  spaces: BridgeSpace[];
  accounts: MuseAccount[];
  runtimes: Record<string, AccountRuntime>;
  memberTokensPresent: Record<string, boolean>;
  pausedSpaces: number[];
  settings: AppSettings;
  vpn: VpnStatusInfo;
  vpnProfiles: VpnProfile[];
  vpnPool: VpnPoolStatus;
  wireproxyConf: string;
  employeeProfiles: Record<string, EmployeeProfileFiles>;
  profileSnapshots: Record<string, ProfileSnapshot[]>;
  tasks: TaskTicket[];
  batches: BatchJob[];
  library: LibraryItem[];
  apiKeys: ApiKeyRecord[];
  apiCallLog: ApiCallLogEntry[];
  apiServerRunning: boolean;
  gpuLocal: GpuLocalInfo | null;
  gpuWorkers: GpuWorker[];
  gpuJobs: GpuJob[];
  colabBridgeStatus: ColabBridgeStatus | null;
  activityLog: ActivityLogEntry[];
}

export interface AgyLogEntry {
  id: string;
  ts: string;
  accountId: string;
  kind: "start" | "init" | "step" | "delta" | "stderr" | "result" | "error";
  stepType?: string;
  state?: string;
  text: string;
  conversationId?: string;
}

export interface AgyRemoteControlStatus {
  ok: boolean;
  running: boolean;
  raw: string;
}

export type MainEvent =
  | { type: "snapshot"; snapshot: AppSnapshot }
  | { type: "runtime"; runtime: AccountRuntime }
  | { type: "vpn"; vpn: VpnStatusInfo }
  | { type: "vpnPool"; vpnPool: VpnPoolStatus }
  | { type: "tasks"; tasks: TaskTicket[]; batches: BatchJob[] }
  | { type: "library"; library: LibraryItem[] }
  | { type: "gpu"; gpuLocal: GpuLocalInfo | null; gpuWorkers: GpuWorker[]; gpuJobs: GpuJob[]; colabBridgeStatus: ColabBridgeStatus | null }
  | { type: "apiLog"; entry: ApiCallLogEntry }
  | { type: "agy:log"; accountId: string; entry: AgyLogEntry }
  | { type: "navigate"; target: { kind: "spaces"; spaceId?: number | null } | { kind: "account"; accountId: string } | { kind: "tasks" } | { kind: "library" } | { kind: "gpu" } | { kind: "settings" } }
  | { type: "bridge:message"; message: BridgeMessage }
  | { type: "bridge:typing"; spaceId: number; typing: string[] }
  | { type: "log"; entry: ActivityLogEntry };
