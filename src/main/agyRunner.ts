import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AgyLogEntry, AgyRemoteControlStatus, MuseAccount } from "../shared/types";
import type { AppStore } from "./store";

const execFileAsync = promisify(execFile);

export interface AgyJsonResult {
  conversationId: string | null;
  status: string;
  response: string;
}

export type AgyStreamEvent =
  | {
      kind: "init";
      conversationId: string | null;
      cwd: string;
      permissionMode: string;
    }
  | {
      kind: "step_update";
      conversationId: string | null;
      stepIndex: number;
      stepType: string;
      state: string;
      textDelta: string;
      toolName: string;
      durationSeconds?: number;
      totalTokens?: number;
    }
  | {
      kind: "result";
      conversationId: string | null;
      status: string;
      response: string;
      durationSeconds?: number;
      numTurns?: number;
      totalTokens?: number;
    };

function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

export function parseAgyJsonOutput(stdout: string): AgyJsonResult {
  const trimmed = (stdout || "").trim();
  if (!trimmed) {
    return { conversationId: null, status: "UNKNOWN", response: "" };
  }

  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const clean = line.trim();
    if (!clean.startsWith("{") || !clean.endsWith("}")) continue;
    try {
      const obj = JSON.parse(clean) as Record<string, unknown>;
      if (typeof obj.response === "string" || typeof obj.conversation_id === "string") {
        return {
          conversationId:
            typeof obj.conversation_id === "string" && obj.conversation_id.trim()
              ? obj.conversation_id.trim()
              : null,
          status: typeof obj.status === "string" ? obj.status : "SUCCESS",
          response: typeof obj.response === "string" ? obj.response.trim() : "",
        };
      }
      if (obj.event === "result" && obj.result && typeof obj.result === "object") {
        const resObj = obj.result as Record<string, unknown>;
        return {
          conversationId:
            typeof resObj.conversation_id === "string" && resObj.conversation_id.trim()
              ? resObj.conversation_id.trim()
              : null,
          status: typeof resObj.status === "string" ? resObj.status : "SUCCESS",
          response: typeof resObj.response === "string" ? resObj.response.trim() : "",
        };
      }
    } catch {
      /* continue scanning */
    }
  }

  return {
    conversationId: null,
    status: "TEXT",
    response: trimmed,
  };
}

export function parseAgyStreamLine(line: string): AgyStreamEvent | null {
  const clean = (line || "").trim();
  if (!clean.startsWith("{") || !clean.endsWith("}")) return null;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(clean) as Record<string, unknown>;
  } catch {
    return null;
  }

  const event = typeof obj.event === "string" ? obj.event : "";
  if (event === "init") {
    const initObj =
      obj.init && typeof obj.init === "object" ? (obj.init as Record<string, unknown>) : {};
    return {
      kind: "init",
      conversationId:
        typeof obj.conversation_id === "string" && obj.conversation_id.trim()
          ? obj.conversation_id.trim()
          : null,
      cwd: typeof initObj.cwd === "string" ? initObj.cwd : "",
      permissionMode: typeof initObj.permission_mode === "string" ? initObj.permission_mode : "",
    };
  }

  if (event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
    const su = obj.step_update as Record<string, unknown>;
    const usage =
      su.usage && typeof su.usage === "object" ? (su.usage as Record<string, unknown>) : null;
    const toolName =
      typeof su.tool_name === "string"
        ? su.tool_name
        : typeof su.tool === "string"
          ? su.tool
          : typeof su.name === "string"
            ? su.name
            : "";
    return {
      kind: "step_update",
      conversationId:
        typeof su.conversation_id === "string" && su.conversation_id.trim()
          ? su.conversation_id.trim()
          : typeof obj.conversation_id === "string" && obj.conversation_id.trim()
            ? obj.conversation_id.trim()
            : null,
      stepIndex: typeof su.step_index === "number" ? su.step_index : 0,
      stepType: typeof su.step_type === "string" ? su.step_type : "unknown",
      state: typeof su.state === "string" ? su.state : "",
      textDelta: typeof su.text_delta === "string" ? su.text_delta : "",
      toolName,
      durationSeconds: typeof su.duration_seconds === "number" ? su.duration_seconds : undefined,
      totalTokens: usage && typeof usage.total_tokens === "number" ? usage.total_tokens : undefined,
    };
  }

  if (event === "result" && obj.result && typeof obj.result === "object") {
    const r = obj.result as Record<string, unknown>;
    const usage =
      r.usage && typeof r.usage === "object" ? (r.usage as Record<string, unknown>) : null;
    return {
      kind: "result",
      conversationId:
        typeof r.conversation_id === "string" && r.conversation_id.trim()
          ? r.conversation_id.trim()
          : typeof obj.conversation_id === "string" && obj.conversation_id.trim()
            ? obj.conversation_id.trim()
            : null,
      status: typeof r.status === "string" ? r.status : "SUCCESS",
      response: typeof r.response === "string" ? r.response.trim() : "",
      durationSeconds: typeof r.duration_seconds === "number" ? r.duration_seconds : undefined,
      numTurns: typeof r.num_turns === "number" ? r.num_turns : undefined,
      totalTokens: usage && typeof usage.total_tokens === "number" ? usage.total_tokens : undefined,
    };
  }

  if (typeof obj.response === "string" || typeof obj.conversation_id === "string") {
    return {
      kind: "result",
      conversationId:
        typeof obj.conversation_id === "string" && obj.conversation_id.trim()
          ? obj.conversation_id.trim()
          : null,
      status: typeof obj.status === "string" ? obj.status : "SUCCESS",
      response: typeof obj.response === "string" ? obj.response.trim() : "",
    };
  }

  return null;
}

export class AgyRunner extends EventEmitter {
  private logs = new Map<string, AgyLogEntry[]>();
  private activeChildren = new Map<string, { child: ChildProcess; cancelled: boolean }>();

  constructor(private readonly store: AppStore) {
    super();
  }

  getLogs(accountId: string): AgyLogEntry[] {
    return this.logs.get(accountId) ?? [];
  }

  clearLogs(accountId: string): void {
    this.logs.set(accountId, []);
  }

  cancelActive(accountId: string): boolean {
    const active = this.activeChildren.get(accountId);
    if (!active) return false;
    active.cancelled = true;
    try {
      active.child.kill();
    } catch {
      /* ignore kill errors */
    }
    this.pushLog({
      accountId,
      kind: "error",
      text: "Proses AGY dibatalkan oleh pengguna.",
    });
    return true;
  }

  private pushLog(input: Omit<AgyLogEntry, "id" | "ts">): AgyLogEntry {
    const list = this.logs.get(input.accountId) ?? [];
    const last = list[list.length - 1];
    const now = new Date().toISOString();

    if (
      input.kind === "delta" &&
      last &&
      last.kind === "delta" &&
      last.text.length < 1200
    ) {
      const updated: AgyLogEntry = {
        ...last,
        ts: now,
        text: last.text + input.text,
      };
      list[list.length - 1] = updated;
      this.logs.set(input.accountId, list);
      this.emit("log", updated);
      return updated;
    }

    const entry: AgyLogEntry = {
      ...input,
      id: `al-${crypto.randomUUID().slice(0, 8)}`,
      ts: now,
    };
    list.push(entry);
    if (list.length > 300) {
      list.splice(0, list.length - 300);
    }
    this.logs.set(input.accountId, list);
    this.emit("log", entry);
    return entry;
  }

  resolveBinary(customPath?: string): string {
    const c = customPath?.trim();
    if (c && fs.existsSync(c)) return c;

    if (process.platform === "win32") {
      const localExe = path.join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe");
      if (localExe && fs.existsSync(localExe)) return localExe;
    } else {
      const homeBin = path.join(process.env.HOME || "", ".local", "bin", "agy");
      if (homeBin && fs.existsSync(homeBin)) return homeBin;
    }

    return "agy";
  }

  async checkAvailable(customPath?: string): Promise<{ ok: boolean; path: string }> {
    const resolved = this.resolveBinary(customPath);
    if (path.isAbsolute(resolved)) {
      return { ok: fs.existsSync(resolved), path: resolved };
    }
    try {
      const probeCmd = process.platform === "win32" ? "where" : "which";
      const { stdout } = await execFileAsync(probeCmd, [resolved], {
        timeout: 3000,
        windowsHide: true,
      });
      const first = stdout.trim().split(/\r?\n/)[0]?.trim();
      return { ok: Boolean(first), path: first || resolved };
    } catch {
      return { ok: false, path: resolved };
    }
  }

  openInteractiveTerminal(
    account: MuseAccount,
    opts?: { spaceId?: number; defaultWorkspaceDir?: string },
  ): { ok: boolean; error?: string; command?: string } {
    const bin = this.resolveBinary(account.agyCliPath);
    const workspaceDir =
      account.agyWorkspaceDir?.trim() || opts?.defaultWorkspaceDir || process.cwd();
    fs.mkdirSync(workspaceDir, { recursive: true });

    const convId =
      opts?.spaceId !== undefined
        ? this.store.getAgySpaceConvId(account.id, opts.spaceId)
        : Object.values(account.agySpaceConvIds ?? {}).find((v) => Boolean(v)) || null;

    const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
    const parts = [quote(bin)];
    if (convId) {
      parts.push("--conversation", convId);
    }
    if (account.agyModel?.trim()) {
      parts.push("--model", account.agyModel.trim());
    }
    const cmdLine = parts.join(" ");

    try {
      if (process.platform === "win32") {
        const child = spawn("cmd.exe", ["/c", "start", "AGY CLI", "cmd", "/k", cmdLine], {
          cwd: workspaceDir,
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.unref();
      } else {
        const child = spawn(bin, convId ? ["--conversation", convId] : [], {
          cwd: workspaceDir,
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      }
      return { ok: true, command: cmdLine };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async remoteControl(
    action: "status" | "start" | "stop",
    customPath?: string,
  ): Promise<AgyRemoteControlStatus> {
    const bin = this.resolveBinary(customPath);
    try {
      const { stdout, stderr } = await execFileAsync(bin, ["remote-control", action], {
        timeout: 15_000,
        windowsHide: true,
      });
      const raw = stripAnsi(`${stdout || ""}\n${stderr || ""}`.trim());
      const running =
        /\b(running|connected|active|started|online)\b/i.test(raw) &&
        !/\b(not running|stopped|inactive|offline)\b/i.test(raw);
      return { ok: true, running, raw: raw || `remote-control ${action}: OK` };
    } catch (err) {
      const e = err as Error & { stdout?: string; stderr?: string };
      const raw = stripAnsi(`${e.stdout || ""}\n${e.stderr || ""}\n${e.message || ""}`.trim());
      return { ok: false, running: false, raw };
    }
  }

  async runPrompt(
    account: MuseAccount,
    prompt: string,
    opts?: {
      spaceId?: number;
      defaultWorkspaceDir?: string;
      onProgress?: (summary: string) => void;
    },
  ): Promise<{ text: string; conversationId: string | null }> {
    const bin = this.resolveBinary(account.agyCliPath);
    const workspaceDir =
      account.agyWorkspaceDir?.trim() || opts?.defaultWorkspaceDir || process.cwd();
    fs.mkdirSync(workspaceDir, { recursive: true });

    const timeoutSec = Math.max(30, Math.min(900, Number(account.agyTimeoutSec || 300)));
    const permMode = account.agyPermissionMode || "skip";
    const savedConvId =
      opts?.spaceId !== undefined
        ? this.store.getAgySpaceConvId(account.id, opts.spaceId)
        : null;

    const buildArgs = (convId: string | null): string[] => {
      const args: string[] = [
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--print-timeout",
        `${timeoutSec}s`,
      ];
      if (permMode === "skip") {
        args.push("--dangerously-skip-permissions");
      } else {
        args.push("--mode", permMode);
      }
      if (account.agyModel?.trim()) {
        args.push("--model", account.agyModel.trim());
      }
      if (convId) {
        args.push("--conversation", convId);
      }
      // CRITICAL: `--print` consumes the very next token as prompt, so it MUST come last.
      args.push("--print", prompt);
      return args;
    };

    const invokeStream = (convId: string | null): Promise<AgyJsonResult> =>
      new Promise((resolve, reject) => {
        const preview = prompt.replace(/\s+/g, " ").trim().slice(0, 120);
        this.pushLog({
          accountId: account.id,
          kind: "start",
          conversationId: convId || undefined,
          text: `${convId ? `Melanjutkan sesi ${convId.slice(0, 8)}` : "Sesi baru"} · "${preview}${prompt.length > 120 ? "…" : ""}"`,
        });

        const child = spawn(bin, buildArgs(convId), {
          cwd: workspaceDir,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        const tracker = { child, cancelled: false };
        this.activeChildren.set(account.id, tracker);

        let stdoutBuf = "";
        let stderrBuf = "";
        let rawStdout = "";
        let streamedResponse = "";
        let detectedConvId: string | null = convId;
        let finalResult: AgyJsonResult | null = null;
        let timedOut = false;

        const timer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }, (timeoutSec + 15) * 1000);

        const processLine = (rawLine: string) => {
          const clean = rawLine.trim();
          if (!clean) return;
          const ev = parseAgyStreamLine(clean);
          if (!ev) return;

          if (ev.kind === "init") {
            if (ev.conversationId) {
              detectedConvId = ev.conversationId;
              if (opts?.spaceId !== undefined) {
                this.store.setAgySpaceConvId(account.id, opts.spaceId, ev.conversationId);
              }
            }
            this.pushLog({
              accountId: account.id,
              kind: "init",
              conversationId: ev.conversationId || undefined,
              text: `Sesi aktif · conv=${(ev.conversationId || "-").slice(0, 8)} · cwd=${ev.cwd || workspaceDir}`,
            });
            opts?.onProgress?.("Inisialisasi sesi AGY…");
            return;
          }

          if (ev.kind === "step_update") {
            if (ev.conversationId) detectedConvId = ev.conversationId;
            if (ev.textDelta) {
              streamedResponse += ev.textDelta;
              this.pushLog({
                accountId: account.id,
                kind: "delta",
                stepType: ev.stepType,
                state: ev.state,
                conversationId: ev.conversationId || undefined,
                text: ev.textDelta,
              });
              opts?.onProgress?.("Menulis balasan…");
            }
            if (ev.stepType !== "user_input" && (!ev.textDelta || ev.state === "DONE")) {
              const dur =
                ev.durationSeconds !== undefined ? ` · ${ev.durationSeconds.toFixed(1)}s` : "";
              const tok = ev.totalTokens !== undefined ? ` · ${ev.totalTokens} tok` : "";
              const toolPart = ev.toolName ? ` (${ev.toolName})` : "";
              const summary = `[${ev.state || "STEP"}] ${ev.stepType}${toolPart}${dur}${tok}`;
              this.pushLog({
                accountId: account.id,
                kind: "step",
                stepType: ev.stepType,
                state: ev.state,
                conversationId: ev.conversationId || undefined,
                text: summary,
              });
              opts?.onProgress?.(summary);
            }
            return;
          }

          if (ev.kind === "result") {
            if (ev.conversationId) detectedConvId = ev.conversationId;
            finalResult = {
              conversationId: ev.conversationId ?? detectedConvId,
              status: ev.status,
              response: ev.response,
            };
            const dur =
              ev.durationSeconds !== undefined ? `${ev.durationSeconds.toFixed(1)}s` : "-";
            const tok = ev.totalTokens !== undefined ? ` · ${ev.totalTokens} tok` : "";
            this.pushLog({
              accountId: account.id,
              kind: "result",
              state: ev.status,
              conversationId: finalResult.conversationId || undefined,
              text: `Selesai (${ev.status}, ${dur}${tok})`,
            });
          }
        };

        child.stdout?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          rawStdout += text;
          stdoutBuf += text;
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() ?? "";
          for (const l of lines) processLine(l);
        });

        child.stderr?.on("data", (chunk: Buffer) => {
          const text = stripAnsi(chunk.toString("utf8"));
          stderrBuf += text;
          const lines = stderrBuf.split(/\r?\n/);
          stderrBuf = lines.pop() ?? "";
          for (const l of lines) {
            const trimmed = l.trim();
            if (trimmed) {
              this.pushLog({
                accountId: account.id,
                kind: "stderr",
                text: trimmed,
              });
            }
          }
        });

        child.on("error", (err) => {
          clearTimeout(timer);
          if (this.activeChildren.get(account.id)?.child === child) {
            this.activeChildren.delete(account.id);
          }
          this.pushLog({
            accountId: account.id,
            kind: "error",
            text: `Gagal menjalankan agy.exe: ${err.message}`,
          });
          reject(err);
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          if (this.activeChildren.get(account.id)?.child === child) {
            this.activeChildren.delete(account.id);
          }
          if (stdoutBuf.trim()) processLine(stdoutBuf);
          if (stderrBuf.trim()) {
            this.pushLog({
              accountId: account.id,
              kind: "stderr",
              text: stderrBuf.trim(),
            });
          }

          if (tracker.cancelled) {
            reject(new Error("Proses AGY CLI dibatalkan oleh pengguna."));
            return;
          }
          if (timedOut) {
            const msg = `AGY CLI timeout setelah ${timeoutSec} detik.`;
            this.pushLog({ accountId: account.id, kind: "error", text: msg });
            reject(new Error(msg));
            return;
          }

          if (finalResult) {
            const resolvedText = finalResult.response || streamedResponse.trim();
            if (code !== 0 && !resolvedText) {
              reject(new Error(`AGY CLI keluar dengan kode ${String(code)} (${finalResult.status})`));
              return;
            }
            resolve({
              conversationId: finalResult.conversationId ?? detectedConvId,
              status: finalResult.status,
              response: resolvedText,
            });
            return;
          }

          const fallback = parseAgyJsonOutput(rawStdout);
          const resolvedText = fallback.response || streamedResponse.trim();
          if (code !== 0 && !resolvedText) {
            const errMsg = `AGY CLI keluar dengan kode ${String(code)}.`;
            this.pushLog({ accountId: account.id, kind: "error", text: errMsg });
            reject(new Error(errMsg));
            return;
          }
          resolve({
            conversationId: fallback.conversationId ?? detectedConvId,
            status: fallback.status,
            response: resolvedText,
          });
        });
      });

    let parsed: AgyJsonResult;
    try {
      parsed = await invokeStream(savedConvId);
    } catch (err) {
      const msg = (err as Error).message || "";
      if (savedConvId && !msg.includes("dibatalkan")) {
        this.pushLog({
          accountId: account.id,
          kind: "error",
          text: `Sesi ${savedConvId.slice(0, 8)} gagal (${msg}), mencoba ulang dengan sesi baru…`,
        });
        parsed = await invokeStream(null);
      } else {
        throw err;
      }
    }

    if (!parsed.response) {
      throw new Error(`AGY CLI mengembalikan respons kosong (status: ${parsed.status}).`);
    }

    if (opts?.spaceId !== undefined && parsed.conversationId) {
      this.store.setAgySpaceConvId(account.id, opts.spaceId, parsed.conversationId);
    }

    return {
      text: parsed.response,
      conversationId: parsed.conversationId,
    };
  }
}
