import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { hasScope, sha256Hex } from "../shared/features";
import type { ApiCallLogEntry, ApiKeyRecord, ApiScope, BridgeMessage, TaskPriority, TaskStatus } from "../shared/types";
import type { BridgeService } from "./bridgeClient";
import type { GpuManager } from "./gpuManager";
import type { LibraryManager } from "./libraryManager";
import type { Orchestrator } from "./orchestrator";
import type { ProfileManager } from "./profileManager";
import type { AppStore } from "./store";

interface McpToolDef {
  name: string;
  scope: ApiScope;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDef[] = [
  {
    name: "muse_status",
    scope: "read",
    description: "Status aplikasi, daftar akun Muse, antrean, dan GPU lokal/Colab.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "employee_list",
    scope: "read",
    description: "Daftar karyawan/akun Muse yang tersedia beserta status live.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "task_create",
    scope: "generate",
    description: "Buat kartu tugas baru di Kanban (status backlog atau queued) dan dapatkan kode T-0001.",
    inputSchema: {
      type: "object",
      required: ["employee", "prompt"],
      properties: {
        employee: { type: "string", description: "Nama anggota, label, id, atau 'auto'" },
        title: { type: "string" },
        prompt: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high"] },
        tags: { type: "array", items: { type: "string" } },
        status: { type: "string", enum: ["backlog", "queued"] },
        request_id: { type: "string" },
        inject_profile: { type: "boolean" },
        wait_seconds: { type: "number" },
      },
    },
  },
  {
    name: "task_update",
    scope: "generate",
    description: "Perbarui kartu tugas Kanban (pindah status, ganti assignee, ubah prioritas/judul/tag/catatan).",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string" },
        status: { type: "string", enum: ["backlog", "queued", "review", "done", "cancelled"] },
        employee: { type: "string" },
        title: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high"] },
        tags: { type: "array", items: { type: "string" } },
        notes: { type: "string" },
        comment: { type: "string" },
      },
    },
  },
  {
    name: "task_comment",
    scope: "generate",
    description: "Tambahkan komentar pada kartu tugas, atau kirim follow-up agar dikerjakan ulang oleh Muse.",
    inputSchema: {
      type: "object",
      required: ["task", "text"],
      properties: {
        task: { type: "string" },
        text: { type: "string" },
        follow_up: { type: "boolean" },
      },
    },
  },
  {
    name: "task_wait",
    scope: "read",
    description: "Tunggu hingga tugas selesai (T-0001).",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string" },
        timeout_seconds: { type: "number" },
      },
    },
  },
  {
    name: "task_get",
    scope: "read",
    description: "Baca detail tugas termasuk balasan dan item library.",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: { task: { type: "string" } },
    },
  },
  {
    name: "task_list",
    scope: "read",
    description: "Daftar tugas terbaru.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number" } },
    },
  },
  {
    name: "task_cancel",
    scope: "generate",
    description: "Batalkan tugas yang masih menunggu/berjalan.",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: { task: { type: "string" } },
    },
  },
  {
    name: "task_rerun",
    scope: "generate",
    description: "Jalankan ulang tugas berdasarkan kode tugas lama.",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: { task: { type: "string" } },
    },
  },
  {
    name: "library_list",
    scope: "read",
    description: "Daftar gambar/video hasil generate yang tersimpan di disk lokal.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number" } },
    },
  },
  {
    name: "library_trash",
    scope: "generate",
    description: "Pindahkan 1 item hasil generate ke Recycle Bin.",
    inputSchema: {
      type: "object",
      required: ["item_id"],
      properties: { item_id: { type: "string" } },
    },
  },
  {
    name: "employee_profile_get",
    scope: "staff",
    description: "Baca IDENTITY, SOUL, MEMORY, dan SKILLS milik karyawan Muse.",
    inputSchema: {
      type: "object",
      required: ["employee"],
      properties: { employee: { type: "string" } },
    },
  },
  {
    name: "employee_profile_update",
    scope: "staff",
    description: "Perbarui file profil karyawan Muse (otomatis membuat snapshot backup).",
    inputSchema: {
      type: "object",
      required: ["employee"],
      properties: {
        employee: { type: "string" },
        identity: { type: "string" },
        soul: { type: "string" },
        memory: { type: "string" },
        skills: { type: "string" },
      },
    },
  },
  {
    name: "gpu_submit_job",
    scope: "generate",
    description:
      "Kirim job ke GPU laptop (ollama/comfyui/ffmpeg), Colab CLI Server Bridge (colab_cli), atau Google Colab outbound worker.",
    inputSchema: {
      type: "object",
      required: ["kind", "payload"],
      properties: {
        kind: {
          type: "string",
          enum: ["ollama", "comfyui", "ffmpeg", "colab_cli", "colab_python", "custom"],
        },
        worker_id: { type: "string" },
        payload: { type: "object" },
      },
    },
  },
  {
    name: "space_list",
    scope: "read",
    description: "Daftar seluruh Spaces kolaborasi muse.bbliong.io dan daftar anggotanya.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "space_history",
    scope: "read",
    description: "Baca riwayat chat terbaru di dalam sebuah Space.",
    inputSchema: {
      type: "object",
      required: ["space_id"],
      properties: {
        space_id: { type: "number" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "space_join_agent",
    scope: "generate",
    description: "Daftarkan dan pasangkan identitas anggota (misal 'AGY') ke sebuah Space secara otomatis.",
    inputSchema: {
      type: "object",
      required: ["space_id"],
      properties: {
        space_id: { type: "number" },
        name: { type: "string", description: "Default: AGY" },
      },
    },
  },
  {
    name: "space_post",
    scope: "generate",
    description: "Kirim pesan ke Space atas nama pemilik atau identitas anggota (misal 'AGY').",
    inputSchema: {
      type: "object",
      required: ["space_id", "text"],
      properties: {
        space_id: { type: "number" },
        text: { type: "string" },
        to: { type: "string", description: "Target penerima, mis. 'Tori Kara' atau 'semua'" },
        as_member: { type: "string", description: "Opsional: kirim sebagai anggota paired (mis. 'AGY')" },
      },
    },
  },
  {
    name: "space_wait_reply",
    scope: "read",
    description: "Tunggu pesan balasan baru di sebuah Space setelah msg id tertentu.",
    inputSchema: {
      type: "object",
      required: ["space_id"],
      properties: {
        space_id: { type: "number" },
        after_msg_id: { type: "number" },
        from_member: { type: "string", description: "Filter opsional pengirim (mis. 'Tori Kara')" },
        timeout_seconds: { type: "number", description: "Default 60 detik (maks 180)" },
      },
    },
  },
];

export class LocalApiServer {
  private server: http.Server | null = null;
  private running = false;

  constructor(
    private readonly store: AppStore,
    private readonly bridge: BridgeService,
    private readonly orchestrator: Orchestrator,
    private readonly profiles: ProfileManager,
    private readonly library: LibraryManager,
    private readonly gpu: GpuManager,
    private readonly onCallLogged: (entry: ApiCallLogEntry) => void,
  ) {}

  isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    const cfg = this.store.getSettings().api;
    if (!cfg.enabled || this.server) return;

    await new Promise<void>((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.once("error", (err) => {
        this.running = false;
        this.server = null;
        reject(err);
      });
      srv.listen(cfg.port, cfg.host || "127.0.0.1", () => {
        this.server = srv;
        this.running = true;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) {
      this.running = false;
      return;
    }
    const srv = this.server;
    this.server = null;
    this.running = false;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key, X-Worker-Token",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    });
    res.end(JSON.stringify(data));
  }

  private readBodyJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (c: Buffer) => {
        total += c.length;
        if (total > 20 * 1024 * 1024) {
          reject(new Error("Payload melebihi batas 20 MB"));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (chunks.length === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        } catch {
          reject(new Error("JSON body tidak valid"));
        }
      });
      req.on("error", reject);
    });
  }

  private authenticateBearer(req: IncomingMessage): ApiKeyRecord | null {
    const auth = req.headers.authorization || "";
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m) return null;
    const hash = sha256Hex(m[1].trim());
    const found = this.store.getApiKeys().find((k) => !k.revokedAt && k.tokenSha256 === hash);
    if (found) {
      this.store.touchApiKey(found.id);
    }
    return found ?? null;
  }

  private authenticateWorker(req: IncomingMessage): boolean {
    const tok = String(req.headers["x-worker-token"] || "").trim();
    const expected = this.store.getSettings().gpu.workerToken;
    return Boolean(tok && expected && tok === expected);
  }

  private logCall(keyName: string, method: string, reqPath: string, status: number, startedAt: number): void {
    const entry: ApiCallLogEntry = {
      id: crypto.randomUUID().slice(0, 8),
      ts: new Date().toISOString(),
      keyName,
      method,
      path: reqPath,
      status,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
    this.store.appendApiCallLog(entry);
    this.onCallLogged(entry);
  }

  private openApiDoc() {
    return {
      openapi: "3.1.0",
      info: { title: "Muse Connect Studio Local API", version: "1.0.0" },
      paths: {
        "/v1/health": { get: { summary: "Health check" } },
        "/v1/status": { get: { summary: "System status & GPU/account summary" } },
        "/v1/employees": { get: { summary: "List Muse accounts/employees" } },
        "/v1/tasks": {
          get: { summary: "List tasks" },
          post: { summary: "Create Kanban task (supports backlog/queued & Idempotency-Key)" },
        },
        "/v1/tasks/{code}": {
          get: { summary: "Get task detail" },
          patch: { summary: "Update Kanban task (status, employee, priority, tags, title)" },
          delete: { summary: "Delete Kanban task" },
        },
        "/v1/tasks/{code}/comments": {
          post: { summary: "Add comment or trigger follow-up on task" },
        },
        "/v1/tasks/{code}/wait": { get: { summary: "Wait for task completion" } },
        "/v1/tasks/{code}/cancel": { post: { summary: "Cancel task" } },
        "/v1/tasks/{code}/rerun": { post: { summary: "Rerun task" } },
        "/v1/batches": { get: { summary: "List batches" }, post: { summary: "Create batch" } },
        "/v1/library": { get: { summary: "List library items" } },
        "/v1/library/{id}/content": { get: { summary: "Download media content" } },
        "/v1/library/{id}": { delete: { summary: "Move item to Recycle Bin" } },
        "/v1/gpu/workers": { get: { summary: "List GPU/Colab workers" } },
        "/v1/gpu/jobs": { get: { summary: "List or submit GPU jobs" } },
        "/mcp": { post: { summary: "MCP JSON-RPC 2.0 endpoint" } },
      },
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = req.method || "GET";

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key, X-Worker-Token",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      });
      res.end();
      return;
    }

    // Public local discovery endpoints
    if (method === "GET" && pathname === "/v1/health") {
      this.sendJson(res, 200, { ok: true, service: "muse-connect-studio" });
      return;
    }
    if (method === "GET" && pathname === "/v1/openapi.json") {
      this.sendJson(res, 200, this.openApiDoc());
      return;
    }

    // Colab / Remote Outbound GPU Worker endpoints (authenticated via X-Worker-Token)
    if (pathname.startsWith("/v1/gpu/workers/") || pathname === "/v1/gpu/workers/register" || /^\/v1\/gpu\/jobs\/[^/]+\/complete$/.test(pathname)) {
      if (!this.authenticateWorker(req)) {
        this.sendJson(res, 401, { error: "unauthorized_worker" });
        return;
      }
      try {
        if (method === "POST" && pathname === "/v1/gpu/workers/register") {
          const b = await this.readBodyJson(req);
          const worker = this.gpu.registerWorker({
            id: typeof b.id === "string" ? b.id : undefined,
            name: String(b.name || "Colab Worker"),
            kind: b.kind === "remote" ? "remote" : "colab",
            gpuName: String(b.gpuName || "GPU"),
            vramGb: typeof b.vramGb === "number" ? b.vramGb : undefined,
            capabilities: Array.isArray(b.capabilities) ? b.capabilities.map(String) : undefined,
          });
          this.sendJson(res, 200, { ok: true, worker });
          return;
        }
        const hbMatch = pathname.match(/^\/v1\/gpu\/workers\/([^/]+)\/heartbeat$/);
        if (method === "POST" && hbMatch) {
          const b = await this.readBodyJson(req);
          const worker = this.gpu.heartbeatWorker(
            decodeURIComponent(hbMatch[1]),
            b.status === "busy" ? "busy" : "online",
          );
          if (!worker) return this.sendJson(res, 404, { error: "worker_not_found" });
          this.sendJson(res, 200, { ok: true, worker });
          return;
        }
        const pollMatch = pathname.match(/^\/v1\/gpu\/workers\/([^/]+)\/poll$/);
        if (method === "GET" && pollMatch) {
          const timeout = Number(url.searchParams.get("timeout") || 20);
          const job = await this.gpu.pollNextJob(decodeURIComponent(pollMatch[1]), timeout);
          this.sendJson(res, 200, { job });
          return;
        }
        const compMatch = pathname.match(/^\/v1\/gpu\/jobs\/([^/]+)\/complete$/);
        if (method === "POST" && compMatch) {
          const b = await this.readBodyJson(req);
          const job = this.gpu.completeWorkerJob(decodeURIComponent(compMatch[1]), {
            ok: Boolean(b.ok),
            resultText: typeof b.resultText === "string" ? b.resultText : undefined,
            error: typeof b.error === "string" ? b.error : undefined,
            artifacts: Array.isArray(b.artifacts) ? (b.artifacts as never[]) : undefined,
          });
          if (!job) return this.sendJson(res, 404, { error: "job_not_found" });
          this.sendJson(res, 200, { ok: true, job });
          return;
        }
      } catch (err) {
        this.sendJson(res, 400, { error: (err as Error).message });
        return;
      }
    }

    // Bearer Auth for MCP & REST API
    const key = this.authenticateBearer(req);
    if (!key) {
      this.sendJson(res, 401, { error: "unauthorized", detail: "Bearer API key diperlukan" });
      return;
    }

    const respond = (status: number, body: unknown) => {
      this.logCall(key.name, method, pathname, status, startedAt);
      this.sendJson(res, status, body);
    };

    const requireScope = (needed: ApiScope): boolean => {
      if (hasScope(key.scope, needed)) return true;
      respond(403, { error: "insufficient_scope", required: needed, actual: key.scope });
      return false;
    };

    try {
      // MCP endpoint
      if (method === "POST" && pathname === "/mcp") {
        const rpc = await this.readBodyJson(req);
        const id = rpc.id ?? null;
        const rpcMethod = String(rpc.method || "");
        const params = (rpc.params && typeof rpc.params === "object"
          ? rpc.params
          : {}) as Record<string, unknown>;

        if (rpcMethod === "initialize") {
          return respond(200, {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2024-11-05",
              serverInfo: { name: "muse-connect-studio", version: "1.0.0" },
              capabilities: { tools: {}, resources: {} },
            },
          });
        }
        if (rpcMethod === "notifications/initialized") {
          return respond(200, { jsonrpc: "2.0", id, result: {} });
        }
        if (rpcMethod === "tools/list") {
          const allowed = MCP_TOOLS.filter((t) => hasScope(key.scope, t.scope)).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          }));
          return respond(200, { jsonrpc: "2.0", id, result: { tools: allowed } });
        }
        if (rpcMethod === "resources/list") {
          return respond(200, {
            jsonrpc: "2.0",
            id,
            result: {
              resources: [
                { uri: "muse://status", name: "System Status", mimeType: "application/json" },
                { uri: "muse://employees", name: "Muse Employees", mimeType: "application/json" },
              ],
            },
          });
        }
        if (rpcMethod === "resources/read") {
          const uri = String(params.uri || "");
          const payload =
            uri === "muse://employees"
              ? this.buildEmployeesList()
              : this.buildStatusPayload();
          return respond(200, {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) }],
            },
          });
        }
        if (rpcMethod === "tools/call") {
          const toolName = String(params.name || "");
          const args = (params.arguments && typeof params.arguments === "object"
            ? params.arguments
            : {}) as Record<string, unknown>;
          const def = MCP_TOOLS.find((t) => t.name === toolName);
          if (!def) {
            return respond(200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Tool tidak dikenal: ${toolName}` },
            });
          }
          if (!hasScope(key.scope, def.scope)) {
            return respond(200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32003, message: `insufficient_scope: butuh ${def.scope}` },
            });
          }
          const result = await this.executeMcpTool(toolName, args);
          return respond(200, {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] },
          });
        }
        return respond(200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method MCP tidak dikenal: ${rpcMethod}` },
        });
      }

      // REST Routes
      if (method === "GET" && pathname === "/v1/status") {
        if (!requireScope("read")) return;
        return respond(200, this.buildStatusPayload());
      }

      if (method === "GET" && pathname === "/v1/employees") {
        if (!requireScope("read")) return;
        return respond(200, { employees: this.buildEmployeesList() });
      }

      const profMatch = pathname.match(/^\/v1\/employees\/([^/]+)\/profile$/);
      if (profMatch) {
        if (!requireScope("staff")) return;
        const acc = this.orchestrator.resolveAccount(decodeURIComponent(profMatch[1]));
        if (method === "GET") {
          return respond(200, {
            employee: acc.label,
            files: this.profiles.getProfile(acc.id),
            snapshots: this.profiles.listSnapshots(acc.id),
          });
        }
        if (method === "PUT") {
          const b = await this.readBodyJson(req);
          const cur = this.profiles.getProfile(acc.id);
          const saved = this.profiles.saveProfile(
            acc.id,
            {
              identity: typeof b.identity === "string" ? b.identity : cur.identity,
              soul: typeof b.soul === "string" ? b.soul : cur.soul,
              memory: typeof b.memory === "string" ? b.memory : cur.memory,
              skills: typeof b.skills === "string" ? b.skills : cur.skills,
            },
            "Update via REST API",
          );
          return respond(200, { ok: true, ...saved });
        }
      }

      if (pathname === "/v1/tasks") {
        if (method === "GET") {
          if (!requireScope("read")) return;
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
          return respond(200, { tasks: this.store.getTasks().slice(0, limit) });
        }
        if (method === "POST") {
          if (!requireScope("generate")) return;
          const b = await this.readBodyJson(req);
          const reqId =
            (typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"]) ||
            (typeof b.request_id === "string" ? b.request_id : undefined);
          const { task, replayed } = this.orchestrator.createTask({
            employeeRef: String(b.employee || "auto"),
            prompt: String(b.prompt || ""),
            title: typeof b.title === "string" ? b.title : undefined,
            priority:
              b.priority === "low" || b.priority === "high" || b.priority === "medium"
                ? b.priority
                : undefined,
            tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
            initialStatus: b.status === "backlog" ? "backlog" : "queued",
            source: "api",
            requestId: reqId,
            injectProfile: typeof b.inject_profile === "boolean" ? b.inject_profile : undefined,
          });
          const waitSec = Number(b.wait_seconds || 0);
          if (waitSec > 0 && !replayed) {
            const waited = await this.orchestrator.waitTask(task.code, waitSec);
            return respond(201, { task: waited.task, timed_out: waited.timedOut, replayed });
          }
          return respond(replayed ? 200 : 201, { task, replayed });
        }
      }

      const taskWaitMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/wait$/);
      if (method === "GET" && taskWaitMatch) {
        if (!requireScope("read")) return;
        const timeout = Number(url.searchParams.get("timeout") || 50);
        const waited = await this.orchestrator.waitTask(decodeURIComponent(taskWaitMatch[1]), timeout);
        return respond(200, { task: waited.task, timed_out: waited.timedOut });
      }

      const taskCancelMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/cancel$/);
      if (method === "POST" && taskCancelMatch) {
        if (!requireScope("generate")) return;
        const task = this.orchestrator.cancelTask(decodeURIComponent(taskCancelMatch[1]));
        return respond(200, { task });
      }

      const taskRerunMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/rerun$/);
      if (method === "POST" && taskRerunMatch) {
        if (!requireScope("generate")) return;
        const task = this.orchestrator.rerunTask(decodeURIComponent(taskRerunMatch[1]));
        return respond(201, { task });
      }

      const taskCommentsMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/comments$/);
      if (method === "POST" && taskCommentsMatch) {
        if (!requireScope("generate")) return;
        const b = await this.readBodyJson(req);
        const task = this.orchestrator.addTaskComment(decodeURIComponent(taskCommentsMatch[1]), {
          author: key.name,
          authorKind: "agent",
          text: String(b.text || ""),
          triggerFollowUp: Boolean(b.follow_up),
        });
        return respond(200, { task });
      }

      const taskGetMatch = pathname.match(/^\/v1\/tasks\/([^/]+)$/);
      if (taskGetMatch) {
        const code = decodeURIComponent(taskGetMatch[1]);
        if (method === "GET") {
          if (!requireScope("read")) return;
          const task = this.store.getTask(code);
          if (!task) return respond(404, { error: "not_found" });
          return respond(200, { task });
        }
        if (method === "PATCH") {
          if (!requireScope("generate")) return;
          const b = await this.readBodyJson(req);
          const task = this.orchestrator.updateTaskTicket(
            code,
            {
              title: typeof b.title === "string" ? b.title : undefined,
              prompt: typeof b.prompt === "string" ? b.prompt : undefined,
              priority: typeof b.priority === "string" ? (b.priority as TaskPriority) : undefined,
              tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
              notes: typeof b.notes === "string" ? b.notes : undefined,
              status: typeof b.status === "string" ? (b.status as TaskStatus) : undefined,
              employeeRef: typeof b.employee === "string" ? b.employee : undefined,
              comment: typeof b.comment === "string" ? b.comment : undefined,
            },
            { author: key.name, authorKind: "agent" },
          );
          return respond(200, { task });
        }
        if (method === "DELETE") {
          if (!requireScope("generate")) return;
          const ok = this.orchestrator.deleteTask(code);
          if (!ok) return respond(404, { error: "not_found" });
          return respond(200, { ok: true });
        }
      }

      if (pathname === "/v1/batches") {
        if (method === "GET") {
          if (!requireScope("read")) return;
          return respond(200, { batches: this.store.getBatches() });
        }
        if (method === "POST") {
          if (!requireScope("generate")) return;
          const b = await this.readBodyJson(req);
          const batch = this.orchestrator.createBatch({
            name: String(b.name || "API Batch"),
            rawPrompts: Array.isArray(b.prompts) ? b.prompts.map(String).join("\n---\n") : String(b.prompts || ""),
            targetAccountId: String(b.employee || "auto"),
            injectProfile: Boolean(b.inject_profile),
          });
          return respond(201, { batch });
        }
      }

      if (method === "GET" && pathname === "/v1/library") {
        if (!requireScope("read")) return;
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
        return respond(200, { items: this.library.list().slice(0, limit) });
      }

      const libContentMatch = pathname.match(/^\/v1\/library\/([^/]+)\/content$/);
      if (method === "GET" && libContentMatch) {
        if (!requireScope("read")) return;
        const id = decodeURIComponent(libContentMatch[1]);
        const item = this.library.getItem(id);
        const safePath = this.library.resolveSafeFilePath(id);
        if (!item || !safePath) return respond(404, { error: "not_found" });
        this.logCall(key.name, method, pathname, 200, startedAt);
        res.writeHead(200, {
          "Content-Type": item.mime,
          "Content-Length": item.bytes,
        });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      const libDelMatch = pathname.match(/^\/v1\/library\/([^/]+)$/);
      if (method === "DELETE" && libDelMatch) {
        if (!requireScope("generate")) return;
        const ok = await this.library.trashItem(decodeURIComponent(libDelMatch[1]));
        if (!ok) return respond(404, { error: "not_found" });
        return respond(200, { ok: true });
      }

      if (method === "GET" && pathname === "/v1/gpu/workers") {
        if (!requireScope("read")) return;
        return respond(200, {
          local: this.gpu.getLocalInfo(),
          colabBridge: this.gpu.getColabBridgeStatus(),
          workers: this.gpu.listWorkers(),
        });
      }

      if (pathname === "/v1/gpu/jobs") {
        if (method === "GET") {
          if (!requireScope("read")) return;
          return respond(200, { jobs: this.gpu.listJobs() });
        }
        if (method === "POST") {
          if (!requireScope("generate")) return;
          const b = await this.readBodyJson(req);
          const job = await this.gpu.submitJob({
            workerId: typeof b.worker_id === "string" ? b.worker_id : undefined,
            kind: (String(b.kind || "ollama") as never),
            payload: (b.payload && typeof b.payload === "object" ? b.payload : {}) as Record<string, unknown>,
          });
          return respond(201, { job });
        }
      }

      const gpuJobMatch = pathname.match(/^\/v1\/gpu\/jobs\/([^/]+)$/);
      if (method === "GET" && gpuJobMatch) {
        if (!requireScope("read")) return;
        const job = this.store.getGpuJob(decodeURIComponent(gpuJobMatch[1]));
        if (!job) return respond(404, { error: "not_found" });
        return respond(200, { job });
      }

      if (method === "GET" && pathname === "/v1/spaces") {
        if (!requireScope("read")) return;
        return respond(200, { spaces: await this.bridge.fetchSpaces() });
      }

      const spaceMsgsMatch = pathname.match(/^\/v1\/spaces\/(\d+)\/messages$/);
      if (spaceMsgsMatch) {
        const spaceId = Number(spaceMsgsMatch[1]);
        if (method === "GET") {
          if (!requireScope("read")) return;
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
          return respond(200, {
            space_id: spaceId,
            messages: await this.bridge.fetchHistory(spaceId, limit),
          });
        }
        if (method === "POST") {
          if (!requireScope("generate")) return;
          const b = await this.readBodyJson(req);
          const text = String(b.text || "").trim();
          const to = String(b.to || "semua").trim() || "semua";
          const asMember = typeof b.as_member === "string" ? b.as_member.trim() : "";
          const out =
            asMember && this.store.getMemberToken(asMember)
              ? await this.bridge.postAsMember(asMember, spaceId, text, to)
              : await this.bridge.postAsOwner(spaceId, text, to);
          return respond(201, { ok: true, id: out.id, as: asMember || "owner" });
        }
      }

      return respond(404, { error: "not_found" });
    } catch (err) {
      return respond(400, { error: (err as Error).message });
    }
  }

  private buildStatusPayload() {
    return {
      app: "muse-connect-studio",
      accountsCount: this.store.getAccounts().length,
      tasksCount: this.store.getTasks().length,
      libraryCount: this.library.list().length,
      gpuLocal: this.gpu.getLocalInfo(),
      colabBridge: this.gpu.getColabBridgeStatus(),
      gpuWorkers: this.gpu.listWorkers(),
      employees: this.buildEmployeesList(),
    };
  }

  private buildEmployeesList() {
    const runtimes = this.orchestrator.getAllRuntimes();
    return this.store.getAccounts().map((a) => ({
      id: a.id,
      label: a.label,
      handle: a.memberName,
      email: a.loginEmail || a.detectedEmail || null,
      kind: a.kind ?? "muse_tab",
      role: a.role,
      state: runtimes[a.id]?.state ?? "OFFLINE",
      queueLength: runtimes[a.id]?.queueLength ?? 0,
      linkedSpaceIds: a.linkedSpaceIds,
    }));
  }

  private async executeMcpTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "muse_status":
        return this.buildStatusPayload();
      case "employee_list":
        return { employees: this.buildEmployeesList() };
      case "task_create": {
        const { task, replayed } = this.orchestrator.createTask({
          employeeRef: String(args.employee || "auto"),
          prompt: String(args.prompt || ""),
          title: typeof args.title === "string" ? args.title : undefined,
          priority: typeof args.priority === "string" ? (args.priority as TaskPriority) : undefined,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          initialStatus: args.status === "backlog" ? "backlog" : "queued",
          source: "mcp",
          requestId: typeof args.request_id === "string" ? args.request_id : undefined,
          injectProfile: typeof args.inject_profile === "boolean" ? args.inject_profile : undefined,
        });
        const waitSec = Number(args.wait_seconds || 0);
        if (waitSec > 0 && !replayed && task.status === "queued") {
          return this.orchestrator.waitTask(task.code, waitSec);
        }
        return { task, replayed };
      }
      case "task_update":
        return {
          task: this.orchestrator.updateTaskTicket(
            String(args.task || ""),
            {
              title: typeof args.title === "string" ? args.title : undefined,
              priority: typeof args.priority === "string" ? (args.priority as TaskPriority) : undefined,
              tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
              notes: typeof args.notes === "string" ? args.notes : undefined,
              status: typeof args.status === "string" ? (args.status as TaskStatus) : undefined,
              employeeRef: typeof args.employee === "string" ? args.employee : undefined,
              comment: typeof args.comment === "string" ? args.comment : undefined,
            },
            { author: "MCP Agent", authorKind: "agent" },
          ),
        };
      case "task_comment":
        return {
          task: this.orchestrator.addTaskComment(String(args.task || ""), {
            author: "MCP Agent",
            authorKind: "agent",
            text: String(args.text || ""),
            triggerFollowUp: Boolean(args.follow_up),
          }),
        };
      case "task_wait":
        return this.orchestrator.waitTask(
          String(args.task || ""),
          typeof args.timeout_seconds === "number" ? args.timeout_seconds : 50,
        );
      case "task_get": {
        const task = this.store.getTask(String(args.task || ""));
        if (!task) throw new Error("Tugas tidak ditemukan");
        return { task };
      }
      case "task_list": {
        const limit = Math.max(1, Math.min(100, Number(args.limit || 25)));
        return { tasks: this.store.getTasks().slice(0, limit) };
      }
      case "task_cancel":
        return { task: this.orchestrator.cancelTask(String(args.task || "")) };
      case "task_rerun":
        return { task: this.orchestrator.rerunTask(String(args.task || "")) };
      case "library_list": {
        const limit = Math.max(1, Math.min(100, Number(args.limit || 30)));
        return { items: this.library.list().slice(0, limit) };
      }
      case "library_trash":
        return { ok: await this.library.trashItem(String(args.item_id || "")) };
      case "employee_profile_get": {
        const acc = this.orchestrator.resolveAccount(String(args.employee || ""));
        return { employee: acc.label, files: this.profiles.getProfile(acc.id) };
      }
      case "employee_profile_update": {
        const acc = this.orchestrator.resolveAccount(String(args.employee || ""));
        const cur = this.profiles.getProfile(acc.id);
        return this.profiles.saveProfile(
          acc.id,
          {
            identity: typeof args.identity === "string" ? args.identity : cur.identity,
            soul: typeof args.soul === "string" ? args.soul : cur.soul,
            memory: typeof args.memory === "string" ? args.memory : cur.memory,
            skills: typeof args.skills === "string" ? args.skills : cur.skills,
          },
          "Update via MCP",
        );
      }
      case "gpu_submit_job":
        return this.gpu.submitJob({
          kind: String(args.kind || "ollama") as never,
          workerId: typeof args.worker_id === "string" ? args.worker_id : undefined,
          payload: (args.payload && typeof args.payload === "object" ? args.payload : {}) as Record<string, unknown>,
        });
      case "space_list":
        return { spaces: await this.bridge.fetchSpaces() };
      case "space_history": {
        const spaceId = Number(args.space_id);
        const limit = Math.max(1, Math.min(200, Number(args.limit || 50)));
        return {
          space_id: spaceId,
          messages: await this.bridge.fetchHistory(spaceId, limit),
        };
      }
      case "space_join_agent": {
        const spaceId = Number(args.space_id);
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "AGY";
        return this.bridge.pairExternalMemberToSpace(name, spaceId);
      }
      case "space_post": {
        const spaceId = Number(args.space_id);
        const text = String(args.text || "").trim();
        const to = typeof args.to === "string" && args.to.trim() ? args.to.trim() : "semua";
        const asMember = typeof args.as_member === "string" ? args.as_member.trim() : "";
        if (asMember && this.store.getMemberToken(asMember)) {
          const out = await this.bridge.postAsMember(asMember, spaceId, text, to);
          return { ok: true, id: out.id, as: asMember };
        }
        const out = await this.bridge.postAsOwner(spaceId, text, to);
        return { ok: true, id: out.id, as: "owner" };
      }
      case "space_wait_reply": {
        const spaceId = Number(args.space_id);
        const afterMsgId = Number(args.after_msg_id || 0);
        const fromFilter = typeof args.from_member === "string" ? args.from_member.trim().toLowerCase() : "";
        const timeoutSec = Math.max(5, Math.min(180, Number(args.timeout_seconds || 60)));
        return this.waitForSpaceReply(spaceId, afterMsgId, fromFilter, timeoutSec);
      }
      default:
        throw new Error(`Tool tidak dikenal: ${name}`);
    }
  }

  private async waitForSpaceReply(
    spaceId: number,
    afterMsgId: number,
    fromFilter: string,
    timeoutSec: number,
  ): Promise<{ message: BridgeMessage | null; timed_out: boolean }> {
    const matches = (m: BridgeMessage) =>
      m.spaceId === spaceId &&
      m.id > afterMsgId &&
      (!fromFilter || m.from.trim().toLowerCase() === fromFilter);

    const initial = await this.bridge.fetchHistory(spaceId, 30).catch(() => []);
    const existing = initial.find(matches);
    if (existing) {
      return { message: existing, timed_out: false };
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (message: BridgeMessage | null, timed_out: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        clearInterval(pollTimer);
        this.bridge.off("bridge:message", onMsg);
        resolve({ message, timed_out });
      };

      const onMsg = (msg: BridgeMessage) => {
        if (matches(msg)) done(msg, false);
      };
      this.bridge.on("bridge:message", onMsg);

      const pollTimer = setInterval(() => {
        void this.bridge
          .fetchHistory(spaceId, 20)
          .then((list) => {
            const hit = list.find(matches);
            if (hit) done(hit, false);
          })
          .catch(() => {});
      }, 2500);

      const deadlineTimer = setTimeout(() => done(null, true), timeoutSec * 1000);
    });
  }
}
