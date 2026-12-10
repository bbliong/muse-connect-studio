import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { Notification } from "electron";
import {
  buildKanbanDirectiveHint,
  composeProfilePrompt,
  deriveTaskTitle,
  formatGpuFeedbackSummary,
  formatTaskCode,
  parseBatchPrompts,
  parseGpuDirective,
  parseTaskCreates,
  parseTaskUpdates,
} from "../shared/features";
import {
  attachHopMarker,
  buildReplyCid,
  canAdvanceHop,
  extractHandoffDetails,
  extractHopCount,
  formatHandoffPayload,
  formatMediaMarkers,
  isOwnerResumeCommand,
  isOwnerStopCommand,
  isSpecificMuseThreadUrl,
  normalizeThreadUrl,
  parseHandoff,
  resolveDriveSubfolderForMedia,
  sanitizeDriveFolderName,
  shouldAccountProcessMessage,
  stripHopMarker,
  stripRawHandoffTags,
  type SpaceMediaAttachment,
} from "../shared/routing";
import type {
  AccountRuntime,
  AccountState,
  BatchJob,
  BridgeMessage,
  ExtractedMediaRef,
  GpuJob,
  GpuJobKind,
  GpuJobOrigin,
  LibraryItem,
  MuseAccount,
  SharedDriveSettings,
  TaskComment,
  TaskPriority,
  TaskStatus,
  TaskTicket,
} from "../shared/types";
import { NeedsHumanError, type AccountViewManager } from "./accountViews";
import type { AgyRunner } from "./agyRunner";
import type { BlenderRunResult, BlenderRunner, RenderedMediaFile } from "./blenderRunner";
import type { BridgeService } from "./bridgeClient";
import type { GpuManager } from "./gpuManager";
import type { LibraryManager } from "./libraryManager";
import type { ProfileManager } from "./profileManager";
import type { AppStore } from "./store";

type QueueJob =
  | { kind: "space"; msg: BridgeMessage; hop: number; synthetic?: boolean }
  | { kind: "task"; taskCode: string; injectProfile: boolean };

export class Orchestrator extends EventEmitter {
  private queues = new Map<string, QueueJob[]>();
  private runtimes = new Map<string, AccountRuntime>();
  private processing = new Set<string>();
  private cancelledTasks = new Set<string>();
  private rrIndex = 0;

  constructor(
    private readonly store: AppStore,
    private readonly bridge: BridgeService,
    private readonly views: AccountViewManager,
    private readonly agyRunner: AgyRunner,
    private readonly blenderRunner: BlenderRunner,
    private readonly defaultAgyWorkspaceDir: string,
    private readonly profiles: ProfileManager,
    private readonly library: LibraryManager,
    private readonly gpu: GpuManager,
    private readonly onRuntimeChange: (rt: AccountRuntime) => void,
    private readonly onTasksChange: () => void,
    private readonly onLibraryChange: () => void,
    private readonly onNotifyClick: (target: { kind: "account"; accountId: string } | { kind: "tasks" }) => void,
    private readonly onLog: (level: "info" | "warn" | "error", source: string, message: string) => void,
  ) {
    super();
    this.bridge.on("bridge:message", (msg: BridgeMessage, memberName: string) => {
      this.handleIncomingBridgeMessage(msg, memberName);
    });
    this.bridge.on("ws:state", (ev: { memberName: string; connected: boolean }) => {
      for (const acc of this.store.getAccounts()) {
        if (acc.memberName === ev.memberName) {
          this.patchRuntime(acc.id, { wsConnected: ev.connected });
        }
      }
    });
    this.gpu.on("job:completed", (job: GpuJob) => {
      void this.handleGpuJobCompleted(job);
    });
  }

  private notifyUser(
    title: string,
    body: string,
    target: { kind: "account"; accountId: string } | { kind: "tasks" },
  ): void {
    if (process.env.SELFTEST === "1") return;
    try {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body: body.slice(0, 180) });
      n.on("click", () => this.onNotifyClick(target));
      n.show();
    } catch {
      /* ignore notification failures */
    }
  }

  private isBackgroundWorker(acc?: MuseAccount): boolean {
    return acc?.kind === "agy_cli" || acc?.kind === "blender_agent";
  }

  getRuntime(accountId: string): AccountRuntime {
    const existing = this.runtimes.get(accountId);
    const page = this.views.getPageStatus(accountId);
    const acc = this.store.getAccount(accountId);
    const wsConnected = acc ? this.bridge.isMemberWsConnected(acc.memberName) : false;
    if (existing) {
      return {
        ...existing,
        pageLoaded: page.pageLoaded,
        pageUrl: page.pageUrl,
        wsConnected,
        queueLength: this.queues.get(accountId)?.length ?? 0,
      };
    }
    const base: AccountRuntime = {
      accountId,
      state: this.isBackgroundWorker(acc) || this.views.hasView(accountId) ? "IDLE" : "OFFLINE",
      queueLength: this.queues.get(accountId)?.length ?? 0,
      activeSpaceId: null,
      activeTaskCode: null,
      activePromptPreview: null,
      lastError: null,
      pageLoaded: page.pageLoaded,
      pageUrl: page.pageUrl,
      wsConnected,
    };
    this.runtimes.set(accountId, base);
    return base;
  }

  getAllRuntimes(): Record<string, AccountRuntime> {
    const out: Record<string, AccountRuntime> = {};
    for (const acc of this.store.getAccounts()) {
      out[acc.id] = this.getRuntime(acc.id);
    }
    return out;
  }

  patchRuntime(accountId: string, patch: Partial<AccountRuntime>): void {
    const cur = this.getRuntime(accountId);
    const next: AccountRuntime = {
      ...cur,
      ...patch,
      queueLength: this.queues.get(accountId)?.length ?? 0,
    };
    this.runtimes.set(accountId, next);
    this.onRuntimeChange(next);
  }

  setAccountState(accountId: string, state: AccountState, lastError: string | null = null): void {
    this.patchRuntime(accountId, { state, lastError });
  }

  resumeAccount(accountId: string): void {
    const acc = this.store.getAccount(accountId);
    const state: AccountState =
      this.isBackgroundWorker(acc) || this.views.hasView(accountId) ? "IDLE" : "OFFLINE";
    this.patchRuntime(accountId, { state, lastError: null });
    this.onLog("info", "orchestrator", `Akun ${accountId} dilanjutkan kembali.`);
    void this.drainQueue(accountId);
  }

  clearAccountQueue(accountId: string): number {
    const q = this.queues.get(accountId) ?? [];
    const removed = q.length;
    this.queues.set(accountId, []);

    const acc = this.store.getAccount(accountId);
    const curState = this.getRuntime(accountId).state;
    const nextState: AccountState =
      curState === "NEEDS_HUMAN"
        ? this.isBackgroundWorker(acc) || this.views.hasView(accountId)
          ? "IDLE"
          : "OFFLINE"
        : curState;
    this.patchRuntime(accountId, {
      state: nextState,
      lastError: null,
      activePromptPreview: null,
    });

    if (acc && acc.linkedSpaceIds.length > 0) {
      for (const sid of acc.linkedSpaceIds) {
        void this.bridge
          .fetchHistory(sid, 20)
          .then((hist) => {
            const latestId = hist.reduce((max, m) => Math.max(max, m.id), 0);
            if (latestId > 0) {
              this.store.forceSetCursor(acc.memberName, sid, latestId);
            }
          })
          .catch(() => {});
      }
    }

    this.onLog(
      "info",
      acc?.memberName || accountId,
      `Antrean dibersihkan (${removed} item dihapus) dan status direset.`,
    );
    return removed;
  }

  resolveAccount(ref: string): MuseAccount {
    const accounts = this.store.getAccounts();
    if (accounts.length === 0) {
      throw new Error("Belum ada akun Muse yang terdaftar.");
    }
    if (!ref || ref.toLowerCase() === "auto") {
      const candidates = accounts.filter((a) => this.getRuntime(a.id).state !== "NEEDS_HUMAN");
      const pool = candidates.length > 0 ? candidates : accounts;
      const sorted = [...pool].sort((a, b) => {
        const qa = this.queues.get(a.id)?.length ?? 0;
        const qb = this.queues.get(b.id)?.length ?? 0;
        if (qa !== qb) return qa - qb;
        return 0;
      });
      const chosen = sorted[this.rrIndex % sorted.length];
      this.rrIndex++;
      return chosen;
    }

    const q = ref.trim().replace(/^@/, "").toLowerCase();
    const exact = accounts.find(
      (a) =>
        a.id.toLowerCase() === q ||
        a.memberName.toLowerCase() === q ||
        a.label.toLowerCase() === q,
    );
    if (exact) return exact;

    if (q.length > 0) {
      const prefixMatches = accounts.filter(
        (a) =>
          a.memberName.toLowerCase().startsWith(q) ||
          a.label.toLowerCase().startsWith(q),
      );
      if (prefixMatches.length === 1) return prefixMatches[0];
    }

    throw new Error(`Akun/karyawan "${ref}" tidak ditemukan.`);
  }

  private removeTaskFromQueue(accountId: string, taskCode: string): void {
    const q = this.queues.get(accountId);
    if (!q) return;
    this.queues.set(
      accountId,
      q.filter((item) => !(item.kind === "task" && item.taskCode === taskCode)),
    );
  }

  private enqueueTask(accountId: string, taskCode: string, injectProfile: boolean): void {
    this.cancelledTasks.delete(taskCode);
    const q = this.queues.get(accountId) ?? [];
    if (!q.some((item) => item.kind === "task" && item.taskCode === taskCode)) {
      q.push({ kind: "task", taskCode, injectProfile });
      this.queues.set(accountId, q);
    }
    this.patchRuntime(accountId, {});
    void this.drainQueue(accountId);
  }

  createTask(input: {
    employeeRef: string;
    prompt: string;
    source: TaskTicket["source"];
    title?: string;
    priority?: TaskPriority;
    tags?: string[];
    notes?: string;
    parentCode?: string;
    spaceId?: number;
    initialStatus?: "backlog" | "queued";
    batchId?: string;
    requestId?: string;
    injectProfile?: boolean;
  }): { task: TaskTicket; replayed: boolean } {
    if (input.requestId) {
      const existing = this.store.findTaskByRequestId(input.requestId);
      if (existing) {
        return { task: existing, replayed: true };
      }
    }

    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("Prompt tugas tidak boleh kosong.");

    const account = this.resolveAccount(input.employeeRef);
    const seq = this.store.allocateTaskSeq();
    const code = formatTaskCode(seq);
    const status: TaskStatus = input.initialStatus === "backlog" ? "backlog" : "queued";
    const injectProfile = input.injectProfile ?? Boolean(account.injectProfile);
    const inheritedSpaceId =
      input.spaceId ??
      (input.parentCode ? this.store.getTask(input.parentCode)?.spaceId : undefined);

    const task: TaskTicket = {
      code,
      seq,
      title: deriveTaskTitle(prompt, input.title),
      priority: input.priority ?? "medium",
      tags: Array.isArray(input.tags) ? input.tags.filter(Boolean) : [],
      notes: input.notes,
      comments: [],
      parentCode: input.parentCode,
      spaceId: inheritedSpaceId,
      injectProfile,
      accountId: account.id,
      accountLabel: account.label,
      memberName: account.memberName,
      prompt,
      reply: null,
      status,
      source: input.source,
      batchId: input.batchId,
      requestId: input.requestId,
      libraryItemIds: [],
      createdAt: new Date().toISOString(),
    };

    this.store.addTask(task);
    this.onTasksChange();

    if (status === "queued") {
      this.enqueueTask(account.id, task.code, injectProfile);
      this.onLog("info", account.memberName, `Tugas ${task.code} (${task.source}) masuk antrean.`);
    } else {
      this.onLog("info", account.memberName, `Kartu ${task.code} disimpan ke Backlog.`);
    }

    if (!input.parentCode && task.spaceId) {
      void this.postKanbanMirrorToSpace(
        task.spaceId,
        null,
        `[Kanban Sync] 📋 Proyek baru ${task.code}: **${task.title}**\nDitugaskan ke: ${account.memberName} (${status})\n\n${prompt.slice(0, 600)}${prompt.length > 600 ? "…" : ""}`,
        `kanban-${task.code}-init`,
      );
    }

    return { task, replayed: false };
  }

  updateTaskTicket(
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
    actor: { author: string; authorKind: TaskComment["authorKind"] } = {
      author: "Pemilik",
      authorKind: "user",
    },
  ): TaskTicket {
    const cur = this.store.getTask(code);
    if (!cur) throw new Error(`Tugas ${code} tidak ditemukan.`);

    const nextPatch: Partial<TaskTicket> = {};
    if (patch.title !== undefined && patch.title.trim()) nextPatch.title = patch.title.trim();
    if (patch.prompt !== undefined && patch.prompt.trim()) nextPatch.prompt = patch.prompt.trim();
    if (patch.priority !== undefined) nextPatch.priority = patch.priority;
    if (patch.tags !== undefined) nextPatch.tags = patch.tags;
    if (patch.notes !== undefined) nextPatch.notes = patch.notes;
    if (patch.injectProfile !== undefined) nextPatch.injectProfile = patch.injectProfile;

    let targetAccountId = cur.accountId;
    if (patch.employeeRef && patch.employeeRef !== cur.accountId) {
      const nextAcc = this.resolveAccount(patch.employeeRef);
      if (nextAcc.id !== cur.accountId) {
        this.removeTaskFromQueue(cur.accountId, cur.code);
        this.patchRuntime(cur.accountId, {});
        nextPatch.accountId = nextAcc.id;
        nextPatch.accountLabel = nextAcc.label;
        nextPatch.memberName = nextAcc.memberName;
        targetAccountId = nextAcc.id;
      }
    }

    const nextStatus = patch.status ?? cur.status;
    if (patch.status !== undefined && patch.status !== cur.status) {
      nextPatch.status = patch.status;
      if (patch.status === "done" || patch.status === "cancelled") {
        nextPatch.completedAt = new Date().toISOString();
      }
      if (patch.status === "cancelled") {
        this.cancelledTasks.add(cur.code);
      }
    }

    let updated = this.store.updateTask(cur.code, nextPatch) ?? cur;

    if (patch.comment?.trim()) {
      updated =
        this.store.addTaskComment(cur.code, {
          author: actor.author,
          authorKind: actor.authorKind,
          text: patch.comment.trim(),
        }) ?? updated;
    } else if (patch.status && patch.status !== cur.status) {
      updated =
        this.store.addTaskComment(cur.code, {
          author: actor.author,
          authorKind: actor.authorKind,
          text: `Memindahkan kartu: ${cur.status} → ${patch.status}`,
        }) ?? updated;
    }

    if (nextStatus === "backlog" && cur.status === "queued") {
      this.removeTaskFromQueue(targetAccountId, cur.code);
      this.patchRuntime(targetAccountId, {});
    } else if (nextStatus === "queued") {
      const useProfile = updated.injectProfile ?? Boolean(this.store.getAccount(targetAccountId)?.injectProfile);
      this.enqueueTask(targetAccountId, cur.code, useProfile);
    }

    this.syncBatchState(updated.batchId);
    this.onTasksChange();
    if (
      updated.status === "done" ||
      updated.status === "failed" ||
      updated.status === "cancelled" ||
      updated.status === "review"
    ) {
      this.emit("task:done", updated);
    }
    return updated;
  }

  addTaskComment(
    code: string,
    input: {
      author: string;
      authorKind: TaskComment["authorKind"];
      text: string;
      triggerFollowUp?: boolean;
    },
  ): TaskTicket {
    const cur = this.store.getTask(code);
    if (!cur) throw new Error(`Tugas ${code} tidak ditemukan.`);
    const clean = input.text.trim();
    if (!clean) throw new Error("Komentar tidak boleh kosong.");

    let updated = this.store.addTaskComment(cur.code, {
      author: input.author,
      authorKind: input.authorKind,
      text: clean,
    })!;

    if (input.triggerFollowUp) {
      const followPrompt = cur.reply
        ? `${cur.prompt}\n\n[Jawaban Sebelumnya]\n${cur.reply.slice(0, 1200)}\n\n[Follow-Up dari ${input.author}]\n${clean}`
        : `${cur.prompt}\n\n[Follow-Up dari ${input.author}]\n${clean}`;
      updated = this.store.updateTask(cur.code, {
        prompt: followPrompt,
        status: "queued",
        error: null,
      })!;
      const useProfile = updated.injectProfile ?? Boolean(this.store.getAccount(updated.accountId)?.injectProfile);
      this.enqueueTask(updated.accountId, updated.code, useProfile);
      this.onLog("info", updated.memberName, `Follow-up dikirim ke kartu ${updated.code}.`);
    }

    this.onTasksChange();
    return updated;
  }

  deleteTask(code: string): boolean {
    const cur = this.store.getTask(code);
    if (!cur) return false;
    this.cancelledTasks.add(cur.code);
    this.removeTaskFromQueue(cur.accountId, cur.code);
    const ok = this.store.deleteTask(cur.code);
    this.patchRuntime(cur.accountId, {});
    this.onTasksChange();
    return ok;
  }

  waitTask(code: string, timeoutSeconds = 50): Promise<{ task: TaskTicket; timedOut: boolean }> {
    const existing = this.store.getTask(code);
    if (!existing) return Promise.reject(new Error(`Tugas ${code} tidak ditemukan.`));
    if (
      existing.status === "done" ||
      existing.status === "review" ||
      existing.status === "failed" ||
      existing.status === "cancelled" ||
      existing.status === "needs_human"
    ) {
      return Promise.resolve({ task: existing, timedOut: false });
    }

    const waitMs = Math.max(1000, Math.min(120_000, timeoutSeconds * 1000));
    return new Promise((resolve) => {
      const finish = (timedOut: boolean) => {
        clearTimeout(timer);
        this.off("task:done", onUpdate);
        const latest = this.store.getTask(code) ?? existing;
        resolve({ task: latest, timedOut });
      };
      const onUpdate = (updated: TaskTicket) => {
        if (updated.code === existing.code) {
          finish(false);
        }
      };
      const timer = setTimeout(() => finish(true), waitMs);
      this.on("task:done", onUpdate);
    });
  }

  cancelTask(code: string): TaskTicket {
    const task = this.store.getTask(code);
    if (!task) throw new Error(`Tugas ${code} tidak ditemukan.`);
    this.cancelledTasks.add(task.code);
    const q = this.queues.get(task.accountId);
    if (q) {
      this.queues.set(
        task.accountId,
        q.filter((item) => !(item.kind === "task" && item.taskCode === task.code)),
      );
    }
    const updated = this.store.updateTask(task.code, {
      status: "cancelled",
      completedAt: new Date().toISOString(),
    })!;
    this.syncBatchState(updated.batchId);
    this.patchRuntime(task.accountId, {});
    this.onTasksChange();
    this.emit("task:done", updated);
    return updated;
  }

  rerunTask(code: string): TaskTicket {
    const old = this.store.getTask(code);
    if (!old) throw new Error(`Tugas ${code} tidak ditemukan.`);
    const { task } = this.createTask({
      employeeRef: old.accountId,
      prompt: old.prompt,
      source: old.source,
      batchId: old.batchId,
    });
    return task;
  }

  createBatch(input: {
    name: string;
    rawPrompts: string;
    targetAccountId: string | "auto";
    injectProfile: boolean;
  }): BatchJob {
    const prompts = parseBatchPrompts(input.rawPrompts);
    if (prompts.length === 0) {
      throw new Error("Masukkan minimal 1 prompt untuk Batch.");
    }
    const batchId = `bat-${crypto.randomUUID().slice(0, 8)}`;
    const taskCodes: string[] = [];

    const batch: BatchJob = {
      id: batchId,
      name: input.name.trim() || `Batch ${new Date().toLocaleTimeString()}`,
      targetAccountId: input.targetAccountId || "auto",
      injectProfile: input.injectProfile,
      taskCodes: [],
      status: "running",
      createdAt: new Date().toISOString(),
    };
    this.store.addBatch(batch);

    for (const prompt of prompts) {
      const { task } = this.createTask({
        employeeRef: input.targetAccountId || "auto",
        prompt,
        source: "batch",
        batchId,
        injectProfile: input.injectProfile,
      });
      taskCodes.push(task.code);
    }

    const updated = this.store.updateBatch(batchId, { taskCodes })!;
    this.onTasksChange();
    return updated;
  }

  cancelBatch(batchId: string): BatchJob {
    const batch = this.store.getBatch(batchId);
    if (!batch) throw new Error("Batch tidak ditemukan.");
    for (const code of batch.taskCodes) {
      const t = this.store.getTask(code);
      if (t && (t.status === "queued" || t.status === "running")) {
        this.cancelTask(code);
      }
    }
    const updated = this.store.updateBatch(batchId, { status: "cancelled" })!;
    this.onTasksChange();
    return updated;
  }

  private syncBatchState(batchId?: string): void {
    if (!batchId) return;
    const batch = this.store.getBatch(batchId);
    if (!batch || batch.status === "cancelled") return;
    const tasks = batch.taskCodes
      .map((c) => this.store.getTask(c))
      .filter((t): t is TaskTicket => Boolean(t));
    const stillActive = tasks.some((t) => t.status === "queued" || t.status === "running");
    if (!stillActive && tasks.length > 0) {
      this.store.updateBatch(batchId, { status: "done" });
    }
  }

  private handleIncomingBridgeMessage(msg: BridgeMessage, targetMemberName: string): void {
    const allAccounts = this.store.getAccounts();
    const accounts = allAccounts.filter((a) => a.memberName === targetMemberName);
    if (accounts.length === 0) return;

    const settings = this.store.getSettings();
    const knownBots = allAccounts.map((a) => a.memberName);
    const fromLower = (msg.from || "").trim().toLowerCase();
    const isFromKnownBot = knownBots.some((b) => b.trim().toLowerCase() === fromLower);

    if (!isFromKnownBot && isOwnerStopCommand(msg.text)) {
      const wasPaused = this.store.isSpacePaused(msg.spaceId);
      if (!wasPaused) {
        this.store.setSpacePaused(msg.spaceId, true);
        for (const a of allAccounts) {
          const curQ = this.queues.get(a.id);
          if (curQ && curQ.length > 0) {
            this.queues.set(
              a.id,
              curQ.filter((item) => !(item.kind === "space" && item.msg.spaceId === msg.spaceId)),
            );
            this.patchRuntime(a.id, {});
          }
          if (a.kind === "agy_cli") {
            this.agyRunner.cancelActive(a.id);
          } else if (a.kind === "blender_agent") {
            this.blenderRunner.cancel(a.id);
          }
          if (a.linkedSpaceIds.includes(msg.spaceId)) {
            this.store.markProcessed(a.memberName, msg.id);
            this.store.setCursor(a.memberName, msg.spaceId, msg.id);
          }
        }
        this.emit("account:updated", "space-paused");
        this.onLog(
          "warn",
          "orchestrator",
          `Space #${msg.spaceId} dijeda otomatis oleh perintah STOP dari ${msg.from}.`,
        );
      }
      return;
    }

    if (!isFromKnownBot && this.store.isSpacePaused(msg.spaceId) && isOwnerResumeCommand(msg.text)) {
      this.store.setSpacePaused(msg.spaceId, false);
      this.emit("account:updated", "space-resumed");
      this.onLog(
        "info",
        "orchestrator",
        `Space #${msg.spaceId} diaktifkan kembali oleh ${msg.from}.`,
      );
    }

    for (const acc of accounts) {
      const cursor = this.store.getCursor(acc.memberName, msg.spaceId);
      const processed = this.store.getProcessedIds(acc.memberName);
      const should = shouldAccountProcessMessage({
        msg,
        account: acc,
        cursor,
        processedIds: processed,
        spacePaused: this.store.isSpacePaused(msg.spaceId),
        knownBotMembers: knownBots,
        replyToAllFromBots: settings.orchestrator.replyToAllFromBots,
      });

      if (!should) continue;

      const hop = extractHopCount(msg.text);
      const q = this.queues.get(acc.id) ?? [];
      if (q.some((item) => item.kind === "space" && item.msg.id === msg.id)) continue;

      q.push({ kind: "space", msg, hop });
      this.queues.set(acc.id, q);
      this.patchRuntime(acc.id, {});
      this.onLog(
        "info",
        acc.memberName,
        `Antrean Space dari ${msg.from} (#${msg.spaceId}, msg #${msg.id}, hop ${hop})`,
      );
      void this.drainQueue(acc.id);
    }
  }

  private async drainQueue(accountId: string): Promise<void> {
    if (this.processing.has(accountId)) return;
    const rt = this.getRuntime(accountId);
    if (rt.state === "NEEDS_HUMAN") return;

    const q = this.queues.get(accountId);
    if (!q || q.length === 0) return;

    this.processing.add(accountId);
    try {
      while (q.length > 0) {
        if (this.getRuntime(accountId).state === "NEEDS_HUMAN") break;
        const account = this.store.getAccount(accountId);
        if (!account) break;

        const job = q.shift()!;
        if (job.kind === "space") {
          await this.processSpaceJob(account, job.msg, job.hop, job.synthetic);
        } else {
          await this.processTicketJob(account, job.taskCode, job.injectProfile);
        }

        const pacing = Math.max(0, this.store.getSettings().orchestrator.pacingMs);
        if (q.length > 0 && pacing > 0) {
          await new Promise((r) => setTimeout(r, pacing));
        }
      }
    } finally {
      this.processing.delete(accountId);
      const latest = this.getRuntime(accountId);
      const latestAcc = this.store.getAccount(accountId);
      if (latest.state !== "NEEDS_HUMAN") {
        this.patchRuntime(accountId, {
          state:
            this.isBackgroundWorker(latestAcc) || this.views.hasView(accountId) ? "IDLE" : "OFFLINE",
          activeSpaceId: null,
          activeTaskCode: null,
          activePromptPreview: null,
        });
      }
    }
  }

  private maybeDispatchGpuDirective(replyText: string, origin: GpuJobOrigin): void {
    const dir = parseGpuDirective(replyText);
    if (!dir) return;
    const gpuCfg = this.store.getSettings().gpu;
    const hasColabBridge = Boolean(
      gpuCfg.colabBridgeUrl.trim() && gpuCfg.colabBridgeToken.trim(),
    );
    const hasOnlineOutboundColab = this.gpu
      .listWorkers()
      .some((w) => w.kind === "colab" && w.status !== "offline");

    let kind: GpuJobKind;
    if (dir.kind === "colab_cli") {
      kind = "colab_cli";
    } else if (dir.kind === "colab") {
      kind = hasColabBridge && !hasOnlineOutboundColab ? "colab_cli" : "colab_python";
    } else {
      const kindMap: Record<string, GpuJobKind> = {
        ollama: "ollama",
        comfyui: "comfyui",
        ffmpeg: "ffmpeg",
        colab_python: "colab_python",
      };
      kind = kindMap[dir.kind] ?? "custom";
    }

    const payload: Record<string, unknown> = {
      prompt: dir.body,
      code: dir.body,
    };
    if (dir.gpu) payload.gpu = dir.gpu;
    if (dir.mode) payload.mode = dir.mode;

    void this.gpu.submitJob({ kind, payload, origin });
    this.onLog(
      "info",
      "gpu",
      `Direktif [GPU kind=${dir.kind}${dir.gpu ? ` gpu=${dir.gpu}` : ""}] dikirim ke ${kind}.`,
    );
  }

  private async handleGpuJobCompleted(job: GpuJob): Promise<void> {
    const settings = this.store.getSettings();
    if (!settings.gpu.autoFeedbackToMuse) return;
    const origin = job.origin;
    if (!origin || (origin.kind !== "task" && origin.kind !== "space")) return;

    const artifactNames = job.libraryItemIds
      .map((id) => this.store.getLibraryItem(id)?.fileName || "")
      .filter(Boolean);
    const summary = formatGpuFeedbackSummary(job, artifactNames, 3000);

    if (origin.kind === "task" && origin.taskCode) {
      const task = this.store.getTask(origin.taskCode);
      if (!task || task.status === "cancelled") return;

      if (job.libraryItemIds.length > 0) {
        const merged = Array.from(new Set([...(task.libraryItemIds ?? []), ...job.libraryItemIds]));
        this.store.updateTask(task.code, { libraryItemIds: merged });
        this.onTasksChange();
      }

      const existingGpuFeedbackCount = (task.comments ?? []).filter(
        (c) => c.author === "GPU / Colab",
      ).length;
      const triggerFollowUp = existingGpuFeedbackCount < 3;

      try {
        this.addTaskComment(task.code, {
          author: "GPU / Colab",
          authorKind: "system",
          text: triggerFollowUp
            ? `${summary}\n\n(Tinjau output GPU/Colab di atas dan lanjutkan tugas atau perbaiki kode jika gagal.)`
            : `${summary}\n\n[Batas auto-feedback GPU (3x) per kartu tercapai — tidak memicu ulang otomatis]`,
          triggerFollowUp,
        });
        this.onLog("info", "gpu", `Auto-feedback hasil ${job.id} dikirim ke kartu ${task.code}.`);
      } catch (err) {
        this.onLog(
          "warn",
          "gpu",
          `Gagal kirim auto-feedback ke kartu ${task.code}: ${(err as Error).message}`,
        );
      }
      return;
    }

    if (origin.kind === "space" && origin.spaceId && origin.accountId && origin.memberName) {
      const target = origin.replyTo || "semua";
      try {
        await this.bridge.postAsMember(origin.memberName, origin.spaceId, summary, target);
      } catch (err) {
        this.onLog(
          "warn",
          "gpu",
          `Gagal kirim hasil GPU ${job.id} ke Space #${origin.spaceId}: ${(err as Error).message}`,
        );
      }

      const hop = origin.hop ?? 0;
      const nextHop = hop + 1;
      if (canAdvanceHop(hop, settings.orchestrator.maxHops)) {
        const acc = this.store.getAccount(origin.accountId);
        if (acc) {
          const synthId = Date.now();
          const q = this.queues.get(acc.id) ?? [];
          q.push({
            kind: "space",
            hop: nextHop,
            synthetic: true,
            msg: {
              id: synthId,
              from: "GPU/Colab",
              to: acc.memberName,
              text: `${summary}\n\n(Tinjau hasil GPU/Colab di atas lalu balas ringkas ke ${target} di Space ini. Jangan memicu [GPU] lagi kecuali benar-benar perlu.)`,
              ts: new Date().toISOString(),
              spaceId: origin.spaceId,
            },
          });
          this.queues.set(acc.id, q);
          this.patchRuntime(acc.id, {});
          void this.drainQueue(acc.id);
        }
      }
      this.onLog("info", "gpu", `Auto-feedback hasil ${job.id} dikirim ke Space #${origin.spaceId}.`);
    }
  }

  private async processTicketJob(
    account: MuseAccount,
    taskCode: string,
    injectProfile: boolean,
  ): Promise<void> {
    if (this.cancelledTasks.delete(taskCode)) return;
    const task = this.store.getTask(taskCode);
    if (!task || task.status === "cancelled") return;

    const settings = this.store.getSettings();
    const roster = this.store
      .getAccounts()
      .map((a) => a.memberName)
      .filter((m) => m !== account.memberName);
    const driveHint =
      account.kind === "blender_agent" ? "" : this.buildSpaceDrivePromptHint(task.spaceId);
    const withHint =
      task.source === "batch"
        ? task.prompt
        : `${task.prompt}\n\n${buildKanbanDirectiveHint(task.code, roster, driveHint)}`;
    const promptToSend = injectProfile
      ? composeProfilePrompt(this.profiles.getProfile(account.id), withHint)
      : withHint;

    this.store.updateTask(task.code, {
      status: "running",
      startedAt: new Date().toISOString(),
      error: null,
    });
    this.onTasksChange();

    this.patchRuntime(account.id, {
      state: "SENDING",
      activeTaskCode: task.code,
      activePromptPreview: task.prompt.slice(0, 90),
      lastError: null,
    });

    if (task.spaceId) {
      void this.postKanbanMirrorToSpace(
        task.spaceId,
        account.memberName,
        `[Kanban Sync] ▶ ${task.code} (**${task.title}**) mulai dikerjakan…`,
        `kanban-${task.code}-start-${Date.now()}`,
      );
    }

    try {
      let res: { text: string; mediaUrls: ExtractedMediaRef[]; sess?: Electron.Session };
      let preIngested:
        | { savedIds: string[]; savedMedia: SpaceMediaAttachment[]; savedDrivePaths: string[] }
        | null = null;
      if (account.kind === "blender_agent") {
        this.patchRuntime(account.id, { state: "STREAMING" });
        const spaceDirs = this.resolveBlenderSpaceDirs(task.spaceId);
        const blOut = await this.blenderRunner.runPrompt(account, task.prompt, {
          taskCode: task.code,
          ...spaceDirs,
          onProgress: (summary) =>
            this.patchRuntime(account.id, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        preIngested = await this.ingestBlenderMedia(
          blOut.renderedFiles,
          account,
          task.prompt,
          task.code,
          task.spaceId,
        );
        const parentMember = task.parentCode
          ? this.store.getTask(task.parentCode)?.memberName
          : undefined;
        res = {
          text: this.buildBlenderReply(blOut, {
            senderName: parentMember || "Curry",
            taskCode: task.code,
            drivePaths: preIngested.savedDrivePaths,
          }),
          mediaUrls: [],
        };
      } else if (account.kind === "agy_cli") {
        this.patchRuntime(account.id, { state: "STREAMING" });
        const agyOut = await this.agyRunner.runPrompt(account, promptToSend, {
          defaultWorkspaceDir: this.defaultAgyWorkspaceDir,
          onProgress: (summary) =>
            this.patchRuntime(account.id, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        res = { text: agyOut.text, mediaUrls: [] };
      } else {
        res = await this.views.sendPromptAndWait(account.id, promptToSend, {
          selectors: settings.selectors,
          settleMs: settings.orchestrator.settleMs,
          streamTimeoutMs: settings.orchestrator.streamTimeoutMs,
          onStreaming: () => this.patchRuntime(account.id, { state: "STREAMING" }),
        });
      }

      this.patchRuntime(account.id, { state: "SETTLING" });

      let savedIds: string[] = preIngested?.savedIds ?? [];
      let savedDrivePaths: string[] = preIngested?.savedDrivePaths ?? [];
      let savedMedia: SpaceMediaAttachment[] = preIngested?.savedMedia ?? [];
      if (res.mediaUrls.length > 0 && res.sess) {
        const items = await this.library.downloadMediaRefs({
          accountId: account.id,
          accountLabel: account.label,
          taskCode: task.code,
          prompt: task.prompt,
          refs: res.mediaUrls,
          sess: res.sess,
        });
        savedIds = items.map((i) => i.id);
        if (savedIds.length > 0) this.onLibraryChange();

        savedMedia = this.copyMediaToSharedDrive(items, account, settings.sharedDrive, task.spaceId);
        savedDrivePaths = savedMedia
          .map((m) => m.drivePath)
          .filter((p): p is string => Boolean(p));
      }

      const driveRoot = (settings.sharedDrive?.localPath || "").trim();
      const driveMediaBlock =
        savedDrivePaths.length > 0
          ? `\n\n[Media Google Drive]\n${savedDrivePaths
              .map((rel) => `- ${driveRoot ? path.join(driveRoot, rel) : rel} (${rel})`)
              .join("\n")}`
          : "";
      const replyText = `${res.text}${driveMediaBlock}`.trim();

      this.maybeDispatchGpuDirective(res.text, {
        kind: "task",
        accountId: account.id,
        memberName: account.memberName,
        taskCode: task.code,
      });

      let finalStatus: TaskStatus = this.cancelledTasks.delete(task.code) ? "cancelled" : "done";
      let updated = this.store.updateTask(task.code, {
        status: finalStatus,
        reply: replyText,
        libraryItemIds: savedIds,
        completedAt: new Date().toISOString(),
      })!;

      if (finalStatus !== "cancelled" && savedDrivePaths.length > 0) {
        updated =
          this.store.addTaskComment(task.code, {
            author: "Sistem",
            authorKind: "system",
            text: `Media tersimpan ke Google Drive:\n${savedDrivePaths
              .map((rel) => `- ${driveRoot ? path.join(driveRoot, rel) : rel}`)
              .join("\n")}`,
          }) ?? updated;
      }

      // Apply AI self-updates if Muse emitted [TASK_UPDATE ...] or [TASK_CREATE ...]
      if (finalStatus !== "cancelled") {
        const updates = parseTaskUpdates(res.text);
        const hopCount = updated.comments.filter(
          (c) => c.authorKind === "muse" && c.text.includes("Oper ke @"),
        ).length;

        for (const u of updates) {
          if (u.note) {
            updated =
              this.store.addTaskComment(task.code, {
                author: account.label,
                authorKind: "muse",
                text: u.note,
              }) ?? updated;
          }
          const patch: Partial<TaskTicket> = {};
          if (u.title) patch.title = u.title;
          if (u.priority) patch.priority = u.priority;
          if (u.tags) patch.tags = u.tags;

          let nextTargetAcc: MuseAccount | null = null;
          if (u.assign) {
            try {
              nextTargetAcc = this.resolveAccount(u.assign);
            } catch {
              nextTargetAcc = null;
            }
          }

          if (
            nextTargetAcc &&
            nextTargetAcc.id !== account.id &&
            canAdvanceHop(hopCount, settings.orchestrator.maxHops)
          ) {
            patch.accountId = nextTargetAcc.id;
            patch.accountLabel = nextTargetAcc.label;
            patch.memberName = nextTargetAcc.memberName;
            patch.status = u.status === "backlog" ? "backlog" : "queued";
            patch.prompt = `${updated.prompt}\n\n[Hasil dari @${account.memberName}]\n${replyText}`;
            updated = this.store.updateTask(task.code, patch) ?? updated;
            this.store.addTaskComment(task.code, {
              author: account.label,
              authorKind: "muse",
              text: `Oper ke @${nextTargetAcc.memberName}${u.note ? `: ${u.note}` : ""}`,
            });
            if (patch.status === "queued") {
              this.enqueueTask(
                nextTargetAcc.id,
                task.code,
                updated.injectProfile ?? Boolean(nextTargetAcc.injectProfile),
              );
            }
            finalStatus = patch.status;
          } else {
            if (u.status === "review" || u.status === "backlog" || u.status === "done") {
              patch.status = u.status;
              finalStatus = u.status;
            }
            if (Object.keys(patch).length > 0) {
              updated = this.store.updateTask(task.code, patch) ?? updated;
            }
          }
        }

        const subTasks = parseTaskCreates(res.text).slice(0, 5);
        const createdSubs: TaskTicket[] = [];
        for (const sub of subTasks) {
          try {
            const { task: createdSub } = this.createTask({
              employeeRef: sub.assign || account.id,
              title: sub.title,
              prompt: sub.prompt,
              priority: sub.priority,
              tags: sub.tags,
              parentCode: task.code,
              spaceId: updated.spaceId,
              initialStatus: sub.status ?? "backlog",
              source: "muse",
            });
            createdSubs.push(createdSub);
          } catch {
            /* ignore invalid target sub-task */
          }
        }

        if (updated.spaceId) {
          const cleanBody = res.text
            .replace(/\[TASK_CREATE(?:\s+[^\]]*)?\][\s\S]*?\[\/TASK_CREATE\]/gi, "")
            .replace(/\[TASK_UPDATE\s+[^\]]+\]/gi, "")
            .trim();
          const mediaBlock = formatMediaMarkers(savedMedia);
          const subLine =
            createdSubs.length > 0
              ? `Sub-kartu berikutnya: ${createdSubs.map((s) => `${s.code} (${s.memberName} · ${s.status})`).join(", ")}`
              : "";
          const mirrorParts = [
            `[Kanban Sync · ${task.code} → ${finalStatus}] **${task.title}**`,
            cleanBody,
            mediaBlock,
            subLine,
          ].filter(Boolean);
          void this.postKanbanMirrorToSpace(
            updated.spaceId,
            account.memberName,
            mirrorParts.join("\n\n"),
            `kanban-${task.code}-done-${Date.now()}`,
          );
        }
      }

      this.syncBatchState(updated.batchId);
      this.onTasksChange();
      if (finalStatus === "done" || finalStatus === "review" || finalStatus === "cancelled") {
        this.emit("task:done", updated);
      }
      this.onLog(
        "info",
        account.memberName,
        `Tugas ${task.code} → ${finalStatus} (${savedIds.length} media tersimpan, ${savedDrivePaths.length} ke Drive).`,
      );
      if (task.source !== "batch") {
        this.notifyUser(
          `Tugas ${task.code} Selesai (${account.label})`,
          res.text,
          { kind: "tasks" },
        );
      }
    } catch (err) {
      const errMsg = (err as Error).message || String(err);
      const isHuman = err instanceof NeedsHumanError;
      const updated = this.store.updateTask(task.code, {
        status: isHuman ? "needs_human" : "failed",
        error: errMsg,
        completedAt: new Date().toISOString(),
      })!;
      this.syncBatchState(updated.batchId);
      this.onTasksChange();
      this.emit("task:done", updated);

      if (isHuman) {
        this.patchRuntime(account.id, { state: "NEEDS_HUMAN", lastError: errMsg });
        this.notifyUser(
          `${account.label} Perlu Tindakan Manual`,
          errMsg,
          { kind: "account", accountId: account.id },
        );
      }
      this.onLog("error", account.memberName, `Tugas ${task.code} gagal: ${errMsg}`);
      if (updated.spaceId) {
        void this.postKanbanMirrorToSpace(
          updated.spaceId,
          account.memberName,
          `[Kanban Sync] ✖ ${task.code} (**${task.title}**) gagal: ${errMsg}`,
          `kanban-${task.code}-fail-${Date.now()}`,
        );
      }
    }
  }

  private async processSpaceJob(
    account: MuseAccount,
    msg: BridgeMessage,
    hop: number,
    synthetic = false,
  ): Promise<void> {
    const settings = this.store.getSettings();
    const cleanText = stripHopMarker(msg.text);
    const driveHint =
      account.kind === "blender_agent" ? "" : this.buildSpaceDrivePromptHint(msg.spaceId);
    const basePrompt = [
      `[Space #${msg.spaceId}] Pesan dari ${msg.from} (tujuan: ${msg.to}):`,
      cleanText,
      driveHint,
    ]
      .filter(Boolean)
      .join("\n");
    const promptForMuse = account.injectProfile
      ? composeProfilePrompt(this.profiles.getProfile(account.id), basePrompt)
      : basePrompt;

    this.patchRuntime(account.id, {
      state: "SENDING",
      activeSpaceId: msg.spaceId,
      activePromptPreview: cleanText.slice(0, 90),
      lastError: null,
    });

    const typingTimer = setInterval(() => {
      void this.bridge.sendTyping(account.memberName, msg.spaceId);
    }, 4000);
    void this.bridge.sendTyping(account.memberName, msg.spaceId);

    try {
      let res: { text: string; mediaUrls: ExtractedMediaRef[]; sess?: Electron.Session };
      let preSavedMedia: SpaceMediaAttachment[] = [];
      if (account.kind === "blender_agent") {
        this.onLog(
          "info",
          account.memberName,
          `Menjalankan Blender Agent untuk msg #${msg.id} (Space #${msg.spaceId})...`,
        );
        this.patchRuntime(account.id, { state: "STREAMING" });
        const spaceDirs = this.resolveBlenderSpaceDirs(msg.spaceId);
        const blOut = await this.blenderRunner.runPrompt(account, msg.text, {
          ...spaceDirs,
          onProgress: (summary) =>
            this.patchRuntime(account.id, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        const ingested = await this.ingestBlenderMedia(
          blOut.renderedFiles,
          account,
          msg.text,
          undefined,
          msg.spaceId,
        );
        preSavedMedia = ingested.savedMedia;
        res = {
          text: this.buildBlenderReply(blOut, {
            senderName: msg.from,
            isSpace: true,
            drivePaths: ingested.savedDrivePaths,
          }),
          mediaUrls: [],
        };
      } else if (account.kind === "agy_cli") {
        const spaces = this.bridge.getSpacesCache();
        const curSpace = spaces.find((s) => s.id === msg.spaceId);
        const others = (curSpace?.members ?? [])
          .map((m) => m.name)
          .filter((n) => n.toLowerCase() !== account.memberName.toLowerCase());
        const handoffHint =
          others.length > 0
            ? ` Jika ingin mengoper giliran ke anggota lain (${others.map((o) => `@${o}`).join(", ")}), sebutkan @NamaAnggota secara jelas.`
            : "";
        const prevConv = this.store.getAgySpaceConvId(account.id, msg.spaceId);
        const agyPrompt = `${promptForMuse}\n\n[Konteks Space #${msg.spaceId}: Kamu membalas langsung di chat Space atas nama @${account.memberName}. Jawab ringkas, jelas, dan langsung ke hasil.${handoffHint}]`;

        this.onLog(
          "info",
          account.memberName,
          `Menjalankan AGY CLI untuk msg #${msg.id} (Space #${msg.spaceId})...`,
        );
        this.patchRuntime(account.id, { state: "STREAMING" });
        const agyOut = await this.agyRunner.runPrompt(account, agyPrompt, {
          spaceId: msg.spaceId,
          defaultWorkspaceDir: this.defaultAgyWorkspaceDir,
          onProgress: (summary) =>
            this.patchRuntime(account.id, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        if (agyOut.conversationId && agyOut.conversationId !== prevConv) {
          this.emit("account:updated", account.id);
        }
        this.onLog(
          "info",
          account.memberName,
          `AGY CLI selesai membalas msg #${msg.id} (${agyOut.text.length} kar).`,
        );
        res = { text: agyOut.text, mediaUrls: [] };
      } else {
        const savedThreadUrl = settings.orchestrator.isolateSpaceThreads
          ? this.store.getAccountSpaceThreadUrl(account.id, msg.spaceId)
          : null;
        if (settings.orchestrator.isolateSpaceThreads) {
          const otherSavedUrls = Object.entries(account.spaceThreadUrls ?? {})
            .filter(([sid]) => sid !== String(msg.spaceId))
            .map(([, u]) => u);
          await this.views.ensureThreadForSpace(account.id, {
            savedUrl: savedThreadUrl,
            otherSavedUrls,
          });
        }

        this.onLog(
          "info",
          account.memberName,
          `Mengirim msg #${msg.id} ke tab @${account.memberName}...`,
        );
        const tabRes = await this.views.sendPromptAndWait(account.id, promptForMuse, {
          selectors: settings.selectors,
          settleMs: settings.orchestrator.settleMs,
          streamTimeoutMs: settings.orchestrator.streamTimeoutMs,
          onStreaming: () => {
            this.patchRuntime(account.id, { state: "STREAMING" });
          },
        });
        this.onLog(
          "info",
          account.memberName,
          `Menerima balasan dari tab @${account.memberName} (${tabRes.text.length} kar)...`,
        );

        if (
          settings.orchestrator.isolateSpaceThreads &&
          isSpecificMuseThreadUrl(tabRes.finalUrl) &&
          normalizeThreadUrl(tabRes.finalUrl) !== normalizeThreadUrl(savedThreadUrl || "")
        ) {
          this.store.setAccountSpaceThreadUrl(account.id, msg.spaceId, tabRes.finalUrl);
          this.emit("account:updated", account.id);
          this.onLog(
            "info",
            account.memberName,
            `Sidechat Space #${msg.spaceId} diikat ke ${tabRes.finalUrl}`,
          );
        }
        res = tabRes;
      }

      this.patchRuntime(account.id, { state: "SETTLING" });

      const savedMedia: SpaceMediaAttachment[] = [...preSavedMedia];
      if (res.mediaUrls.length > 0 && res.sess) {
        const items = await this.library.downloadMediaRefs({
          accountId: account.id,
          accountLabel: account.label,
          prompt: cleanText,
          refs: res.mediaUrls,
          sess: res.sess,
        });
        if (items.length > 0) this.onLibraryChange();
        savedMedia.push(...this.copyMediaToSharedDrive(items, account, settings.sharedDrive, msg.spaceId));
      }

      this.maybeDispatchGpuDirective(res.text, {
        kind: "space",
        accountId: account.id,
        memberName: account.memberName,
        spaceId: msg.spaceId,
        replyTo: msg.from,
        hop,
      });

      const spaces = this.bridge.getSpacesCache();
      const space = spaces.find((s) => s.id === msg.spaceId);
      const spaceMembers = space ? space.members.map((m) => m.name) : [];

      const handoff = extractHandoffDetails(res.text, spaceMembers, account.memberName);
      const cid = buildReplyCid(msg.spaceId, msg.id, account.memberName);
      const mediaBlock = formatMediaMarkers(savedMedia);
      const appendMedia = (base: string) => {
        const cleaned =
          savedMedia.length > 0 && /^\[Media:\s*\d+\s*file\]$/i.test(base.trim()) ? "" : base.trim();
        return [cleaned, mediaBlock].filter(Boolean).join("\n\n");
      };

      if (handoff) {
        const formatted = appendMedia(formatHandoffPayload(handoff));
        const nextHop = hop + 1;
        if (canAdvanceHop(hop, settings.orchestrator.maxHops)) {
          const payload = attachHopMarker(formatted, nextHop);
          await this.bridge.postAsMember(account.memberName, msg.spaceId, payload, handoff.target, cid);
          const logTarget = handoff.targets?.length
            ? handoff.targets.map((t) => `@${t}`).join(", ")
            : `@${handoff.target}`;
          this.onLog(
            "info",
            account.memberName,
            `Handoff → ${logTarget} (hop ${nextHop}/${settings.orchestrator.maxHops})`,
          );
        } else {
          const capped = `${formatted}\n\n[Batas max_hops (${settings.orchestrator.maxHops}) tercapai — pengoperan otomatis dihentikan]`;
          await this.bridge.postAsMember(account.memberName, msg.spaceId, capped, "semua", cid);
          this.onLog(
            "warn",
            account.memberName,
            `Batas max_hops (${settings.orchestrator.maxHops}) tercapai di Space #${msg.spaceId}`,
          );
        }
      } else {
        const rawBody = stripRawHandoffTags(res.text) || res.text.trim();
        const cleanBody = appendMedia(rawBody);
        const sender = (msg.from || "").trim();
        const knownBots = this.store.getAccounts().map((a) => a.memberName.trim().toLowerCase());
        const senderIsBot = sender ? knownBots.includes(sender.toLowerCase()) : false;
        const target =
          sender && (msg.to.toLowerCase() === account.memberName.toLowerCase() || !senderIsBot)
            ? sender
            : "semua";
        const targetIsBot = knownBots.includes(target.trim().toLowerCase());
        if (targetIsBot) {
          const nextHop = hop + 1;
          if (canAdvanceHop(hop, settings.orchestrator.maxHops)) {
            const payload = attachHopMarker(cleanBody, nextHop);
            await this.bridge.postAsMember(account.memberName, msg.spaceId, payload, target, cid);
            this.onLog(
              "info",
              account.memberName,
              `Balasan terkirim ke @${target} (hop ${nextHop}/${settings.orchestrator.maxHops}) di Space #${msg.spaceId}`,
            );
          } else {
            const capped = `${cleanBody}\n\n[Batas max_hops (${settings.orchestrator.maxHops}) tercapai — pengoperan otomatis dihentikan]`;
            await this.bridge.postAsMember(account.memberName, msg.spaceId, capped, "semua", cid);
            this.onLog(
              "warn",
              account.memberName,
              `Batas max_hops (${settings.orchestrator.maxHops}) tercapai di Space #${msg.spaceId}`,
            );
          }
        } else {
          await this.bridge.postAsMember(account.memberName, msg.spaceId, cleanBody, target, cid);
          this.onLog("info", account.memberName, `Balasan terkirim ke ${target} di Space #${msg.spaceId}`);
        }
      }

      if (!synthetic && msg.id > 0 && msg.id < 1_000_000_000_000) {
        this.store.markProcessed(account.memberName, msg.id);
        this.store.setCursor(account.memberName, msg.spaceId, msg.id);
      }
    } catch (err) {
      if (err instanceof NeedsHumanError) {
        this.patchRuntime(account.id, {
          state: "NEEDS_HUMAN",
          lastError: err.message,
        });
        this.notifyUser(
          `${account.label} Perlu Tindakan Manual`,
          err.message,
          { kind: "account", accountId: account.id },
        );
        this.onLog("warn", account.memberName, `Perlu cek manual: ${err.message}`);
        return;
      }
      const errText = (err as Error).message || String(err);
      this.patchRuntime(account.id, {
        state: "NEEDS_HUMAN",
        lastError: errText,
      });
      this.onLog("error", account.memberName, `Gagal memproses msg #${msg.id}: ${errText}`);
    } finally {
      clearInterval(typingTimer);
    }
  }

  async sendTestPrompt(
    accountId: string,
    prompt: string,
  ): Promise<{ ok: boolean; reply?: string; error?: string }> {
    const account = this.store.getAccount(accountId);
    if (!account) return { ok: false, error: "Akun tidak ditemukan" };
    const settings = this.store.getSettings();

    this.patchRuntime(accountId, {
      state: "SENDING",
      activePromptPreview: prompt.slice(0, 90),
      lastError: null,
    });

    try {
      if (account.kind === "blender_agent") {
        this.patchRuntime(accountId, { state: "STREAMING" });
        const blOut = await this.blenderRunner.runPrompt(account, prompt, {
          onProgress: (summary) =>
            this.patchRuntime(accountId, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        const ingested = await this.ingestBlenderMedia(blOut.renderedFiles, account, prompt);
        this.patchRuntime(accountId, {
          state: "IDLE",
          activePromptPreview: null,
          lastError: null,
        });
        const reply = this.buildBlenderReply(blOut, {
          drivePaths: ingested.savedDrivePaths,
        });
        return { ok: blOut.ok, reply, error: blOut.errorSummary || undefined };
      }

      if (account.kind === "agy_cli") {
        this.patchRuntime(accountId, { state: "STREAMING" });
        const agyOut = await this.agyRunner.runPrompt(account, prompt, {
          defaultWorkspaceDir: this.defaultAgyWorkspaceDir,
          onProgress: (summary) =>
            this.patchRuntime(accountId, {
              state: "STREAMING",
              activePromptPreview: summary.slice(0, 120),
            }),
        });
        this.patchRuntime(accountId, {
          state: "IDLE",
          activePromptPreview: null,
          lastError: null,
        });
        this.onLog("info", account.memberName, `Tes AGY CLI sukses (${agyOut.text.length} karakter).`);
        return { ok: true, reply: agyOut.text };
      }

      const res = await this.views.sendPromptAndWait(accountId, prompt, {
        selectors: settings.selectors,
        settleMs: settings.orchestrator.settleMs,
        streamTimeoutMs: settings.orchestrator.streamTimeoutMs,
        onStreaming: () => this.patchRuntime(accountId, { state: "STREAMING" }),
      });
      if (res.mediaUrls.length > 0) {
        const items = await this.library.downloadMediaRefs({
          accountId: account.id,
          accountLabel: account.label,
          prompt,
          refs: res.mediaUrls,
          sess: res.sess,
        });
        if (items.length > 0) this.onLibraryChange();
      }
      this.patchRuntime(accountId, {
        state: "IDLE",
        activePromptPreview: null,
        lastError: null,
      });
      this.onLog("info", account.memberName, `Tes kirim langsung sukses (${res.text.length} karakter).`);
      return { ok: true, reply: res.text };
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.patchRuntime(accountId, {
        state: err instanceof NeedsHumanError ? "NEEDS_HUMAN" : "IDLE",
        activePromptPreview: null,
        lastError: msg,
      });
      this.onLog("error", account.memberName, `Tes kirim gagal: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  private buildSpaceDrivePromptHint(spaceId?: number): string {
    const drive = this.store.getSettings().sharedDrive;
    const driveRoot = (drive?.localPath || "").trim();
    if (!drive?.enabled || !driveRoot) return "";
    const { baseDir } = this.resolveSpaceDriveBase(driveRoot, spaceId);
    const subList = (
      drive.subfolders?.length
        ? drive.subfolders.map((s) => s.name.trim()).filter(Boolean)
        : ["01-Research", "02-Scripts", "03-Illustrations", "04-Blender", "05-Renders"]
    ).join(", ");
    return `[Folder Drive Proyek: ${baseDir} · Subfolder: ${subList}]`;
  }

  private resolveSpaceDriveBase(driveRoot: string, spaceId?: number): {
    baseDir: string;
    prefixRel: string;
  } {
    if (spaceId) {
      const sp = this.bridge.getSpacesCache().find((s) => s.id === spaceId);
      if (sp?.name) {
        const folderName = sanitizeDriveFolderName(sp.name);
        const candidate = path.join(driveRoot, folderName);
        if (fs.existsSync(candidate)) {
          return { baseDir: candidate, prefixRel: `${folderName}/` };
        }
      }
    }
    return { baseDir: driveRoot, prefixRel: "" };
  }

  private resolveBlenderSpaceDirs(spaceId?: number): {
    defaultBlenderDir?: string;
    defaultOutDir?: string;
  } {
    const drive = this.store.getSettings().sharedDrive;
    const driveRoot = (drive?.localPath || "").trim();
    if (!drive?.enabled || !driveRoot || !fs.existsSync(driveRoot)) return {};
    const { baseDir } = this.resolveSpaceDriveBase(driveRoot, spaceId);
    return {
      defaultBlenderDir: path.join(baseDir, "04-Blender"),
      defaultOutDir: path.join(baseDir, "05-Renders"),
    };
  }

  private copyMediaToSharedDrive(
    items: LibraryItem[],
    account: MuseAccount,
    drive?: SharedDriveSettings,
    spaceId?: number,
  ): SpaceMediaAttachment[] {
    const driveRoot = (drive?.localPath || "").trim();
    const canCopyDrive = Boolean(drive?.enabled && driveRoot && fs.existsSync(driveRoot));
    const saved: SpaceMediaAttachment[] = [];

    for (const item of items) {
      let drivePath: string | undefined;
      if (canCopyDrive && fs.existsSync(item.filePath)) {
        try {
          const { baseDir, prefixRel } = this.resolveSpaceDriveBase(driveRoot, spaceId);
          const targetSub = resolveDriveSubfolderForMedia({
            kind: item.kind,
            accountKind: account.kind,
            memberName: account.memberName,
            subfolders: drive?.subfolders,
          });
          const targetDir = path.join(baseDir, targetSub);
          fs.mkdirSync(targetDir, { recursive: true });
          const destPath = path.join(targetDir, item.fileName);
          if (!fs.existsSync(destPath)) {
            fs.copyFileSync(item.filePath, destPath);
          }
          drivePath = `${prefixRel}${targetSub}/${item.fileName}`;
        } catch {
          /* ignore drive copy errors */
        }
      }
      saved.push({
        id: item.id,
        kind: item.kind,
        fileName: item.fileName,
        drivePath,
      });
    }
    return saved;
  }

  private async postKanbanMirrorToSpace(
    spaceId: number,
    memberName: string | null,
    text: string,
    cid: string,
  ): Promise<void> {
    try {
      if (memberName) {
        try {
          await this.bridge.postAsMember(memberName, spaceId, text, "semua", cid);
          return;
        } catch {
          /* fallback to owner session if member token is missing (e.g. AGY without token) */
        }
      }
      await this.bridge.postAsOwner(spaceId, text, "semua", cid);
    } catch {
      /* ignore mirror errors when bridge is offline or unauthenticated */
    }
  }

  private async ingestBlenderMedia(
    files: RenderedMediaFile[],
    account: MuseAccount,
    prompt: string,
    taskCode?: string,
    spaceId?: number,
  ): Promise<{ savedIds: string[]; savedMedia: SpaceMediaAttachment[]; savedDrivePaths: string[] }> {
    if (files.length === 0) {
      return { savedIds: [], savedMedia: [], savedDrivePaths: [] };
    }
    const items: LibraryItem[] = [];
    for (const f of files) {
      try {
        const buffer = fs.readFileSync(f.filePath);
        const ext = path.extname(f.fileName).replace(/^\./, "").toLowerCase() || "png";
        const item = this.library.saveBufferAsItem({
          accountId: account.id,
          accountLabel: account.label,
          taskCode,
          prompt,
          kind: f.kind,
          mime: f.mime,
          ext,
          buffer,
        });
        items.push(item);
      } catch {
        /* ignore unreadable rendered file */
      }
    }
    if (items.length > 0) this.onLibraryChange();
    const settings = this.store.getSettings();
    const savedMedia = this.copyMediaToSharedDrive(items, account, settings.sharedDrive, spaceId);
    const savedDrivePaths = savedMedia
      .map((m) => m.drivePath)
      .filter((p): p is string => Boolean(p));
    return {
      savedIds: items.map((i) => i.id),
      savedMedia,
      savedDrivePaths,
    };
  }

  private buildBlenderReply(
    res: BlenderRunResult,
    opts: { senderName?: string; taskCode?: string; isSpace?: boolean; drivePaths: string[] },
  ): string {
    const fileLines = res.renderedFiles.map(
      (f) => `- ${f.fileName} (${Math.round(f.bytes / 1024)} KB) — ${f.filePath}`,
    );
    const driveRoot = (this.store.getSettings().sharedDrive?.localPath || "").trim();
    const driveLines = opts.drivePaths.map(
      (rel) => `- ${driveRoot ? path.join(driveRoot, rel) : rel}`,
    );

    if (res.ok) {
      const header = `Render Blender 5.3.1 selesai (${res.durationSec.toFixed(1)}s, exit 0).`;
      const parts = [
        header,
        `Script: ${res.scriptPath}`,
        fileLines.length > 0
          ? `File Output (${fileLines.length}):\n${fileLines.join("\n")}`
          : "Tidak ada file PNG/MP4 baru terdeteksi di folder output.",
        driveLines.length > 0 ? `Tersimpan di Drive 05-Renders:\n${driveLines.join("\n")}` : "",
      ].filter(Boolean);

      if (opts.taskCode) {
        parts.push(
          `[TASK_UPDATE status=done note="Render Blender selesai (${res.renderedFiles.length} file, ${res.durationSec.toFixed(1)}s)"]`,
        );
        const nextTitle = res.qaOnly
          ? `QA Gate 2 — Visual Review (${opts.taskCode})`
          : `Penutupan — Final MP4 (${opts.taskCode})`;
        const nextInstr = res.qaOnly
          ? `Hasil render QA (--qa-only) dari @Blender sudah siap:\n${(driveLines.length > 0 ? driveLines : fileLines).join("\n")}\n\nLakukan QA Gate 2 (qa-review: SHIP / NO-SHIP). Jika revisi rig/gerak → buat kartu ke @Curry. Jika SHIP → buat kartu ke @Blender untuk render MP4 final (tanpa --qa-only).`
          : `Render MP4 final dari @Blender sudah selesai:\n${(driveLines.length > 0 ? driveLines : fileLines).join("\n")}\n\nVerifikasi selesai lalu tandai kartu done dan tutup proyek.`;
        parts.push(
          `[TASK_CREATE title="${nextTitle}" assign="@Tori Kara" status=queued priority=high]${nextInstr}[/TASK_CREATE]`,
        );
      } else if (opts.isSpace && opts.senderName) {
        parts.push(
          `[HANDOFF to=@${opts.senderName}]Render Blender selesai (${res.renderedFiles.length} file output). Silakan cek hasilnya.[/HANDOFF]`,
        );
      }
      return parts.join("\n\n");
    }

    const errBody = res.errorSummary || `Blender gagal dengan kode ${String(res.exitCode)}.`;
    const errParts = [
      `Render Blender GAGAL (kode ${String(res.exitCode)}, ${res.durationSec.toFixed(1)}s).`,
      `Script: ${res.scriptPath}`,
      `Error / Traceback:\n${errBody}`,
    ];
    const fixer = opts.senderName && opts.senderName.toLowerCase() !== "blender" ? opts.senderName : "Curry";
    if (opts.taskCode) {
      errParts.push(
        `[TASK_UPDATE status=failed note="Blender error (kode ${String(res.exitCode)}) — dikembalikan ke @${fixer}"]`,
      );
      errParts.push(
        `[TASK_CREATE title="Perbaiki Error Blender (${opts.taskCode})" assign="@${fixer}" status=queued priority=high]Script Blender (${res.scriptPath}) gagal dieksekusi oleh @Blender.\n\nError / Traceback:\n${errBody}\n\nPerbaiki script Python di atas lalu kirim ulang seluruh kode Python (dalam blok \`\`\`python ... \`\`\`) ke @Blender untuk dirender ulang.[/TASK_CREATE]`,
      );
    } else if (opts.isSpace && opts.senderName) {
      errParts.push(
        `[HANDOFF to=@${opts.senderName}]Render Blender gagal (${res.scriptPath}). Perbaiki error berikut:\n${errBody}[/HANDOFF]`,
      );
    }
    return errParts.join("\n\n");
  }
}
