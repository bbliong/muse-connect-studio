import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AgyLogEntry, MuseAccount } from "../shared/types";
import type { AppStore } from "./store";

const execFileAsync = promisify(execFile);

export interface ParsedBlenderTaskRequest {
  scriptPath: string;
  inlineCode: string | null;
  scriptArgs: string[];
  outDir: string;
  qaOnly: boolean;
}

export interface RenderedMediaFile {
  filePath: string;
  fileName: string;
  kind: "image" | "video";
  mime: string;
  bytes: number;
}

export interface BlenderRunResult {
  ok: boolean;
  exitCode: number | null;
  durationSec: number;
  scriptPath: string;
  outDir: string;
  qaOnly: boolean;
  stdoutTail: string;
  traceback: string | null;
  errorSummary: string | null;
  renderedFiles: RenderedMediaFile[];
}

function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

function unquote(val: string): string {
  const t = val.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function extractFlagValue(text: string, flag: string): string | null {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${escaped}\\s+(?:"([^"]+)"|'([^']+)'|([^\\s\\n\\r]+))`, "i");
  const m = text.match(re);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? "").trim() || null;
}

export function parseBlenderTaskRequest(
  prompt: string,
  defaultBlenderDir: string,
  defaultOutDir: string,
  taskCode?: string,
): ParsedBlenderTaskRequest {
  const text = prompt || "";

  // 1. Extract inline fenced Python code if present
  let inlineCode: string | null = null;
  const pyFenceRe = /```(?:python|py)\s*\r?\n([\s\S]*?)```/i;
  const pyMatch = text.match(pyFenceRe);
  if (pyMatch?.[1]?.trim()) {
    inlineCode = pyMatch[1].trim() + "\n";
  } else {
    const anyFenceRe = /```\s*\r?\n([\s\S]*?)```/g;
    let fm: RegExpExecArray | null;
    while ((fm = anyFenceRe.exec(text)) !== null) {
      if (/\bimport\s+bpy\b/.test(fm[1])) {
        inlineCode = fm[1].trim() + "\n";
        break;
      }
    }
  }

  // 2. Find target .py path
  let scriptPath = "";
  const pyFlagMatch = extractFlagValue(text, "--python");
  if (pyFlagMatch && pyFlagMatch.toLowerCase().endsWith(".py")) {
    scriptPath = pyFlagMatch;
  } else {
    const winPyMatch = text.match(/([A-Za-z]:[\\/][^\r\n"'`<>|]+\.py)\b/i);
    if (winPyMatch?.[1]) {
      scriptPath = winPyMatch[1].trim();
    } else {
      const barePyMatch = text.match(/\b([a-zA-Z0-9_-]+\.py)\b/);
      const fileName = barePyMatch?.[1] || `${(taskCode || "blender_task").toLowerCase()}_build.py`;
      scriptPath = path.join(defaultBlenderDir, fileName);
    }
  }

  // 3. Extract script CLI flags
  const qaOnly = /--qa-only\b/i.test(text);
  const outArg = extractFlagValue(text, "--out") || defaultOutDir;
  const spritesArg = extractFlagValue(text, "--sprites");
  const sheetArg = extractFlagValue(text, "--sheet");
  const bgArg = extractFlagValue(text, "--bg");
  const mp4Arg = extractFlagValue(text, "--mp4-name");
  const blendArg = extractFlagValue(text, "--blend");

  const scriptArgs: string[] = [];
  if (sheetArg) scriptArgs.push("--sheet", unquote(sheetArg));
  if (spritesArg) scriptArgs.push("--sprites", unquote(spritesArg));
  if (bgArg) scriptArgs.push("--bg", unquote(bgArg));
  if (extractFlagValue(text, "--out")) scriptArgs.push("--out", unquote(outArg));
  if (mp4Arg) scriptArgs.push("--mp4-name", unquote(mp4Arg));
  if (blendArg) scriptArgs.push("--blend", unquote(blendArg));
  if (qaOnly) scriptArgs.push("--qa-only");

  return {
    scriptPath,
    inlineCode,
    scriptArgs,
    outDir: unquote(outArg),
    qaOnly,
  };
}

export function detectPythonTraceback(stdout: string, stderr: string): string | null {
  const combined = `${stdout || ""}\n${stderr || ""}`;
  const tbIdx = combined.lastIndexOf("Traceback (most recent call last):");
  if (tbIdx >= 0) {
    return combined.slice(tbIdx).trim().slice(0, 3500);
  }
  const errLines = combined
    .split(/\r?\n/)
    .filter((l) =>
      /^(?:SyntaxError|IndentationError|NameError|TypeError|ValueError|FileNotFoundError|AssertionError|ImportError|ModuleNotFoundError|AttributeError|RuntimeError|Error:)/i.test(
        l.trim(),
      ),
    );
  if (errLines.length > 0) {
    return errLines.slice(-15).join("\n").trim();
  }
  return null;
}

function collectRecentMedia(dirs: string[], minMtimeMs: number): RenderedMediaFile[] {
  const seen = new Set<string>();
  const out: RenderedMediaFile[] = [];

  const scanDir = (dir: string, depth: number) => {
    if (depth > 2 || !dir || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        scanDir(full, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (ext !== ".png" && ext !== ".jpg" && ext !== ".jpeg" && ext !== ".mp4") continue;
      const resolved = path.resolve(full);
      if (seen.has(resolved)) continue;
      try {
        const st = fs.statSync(resolved);
        if (st.mtimeMs < minMtimeMs || st.size < 64) continue;
        seen.add(resolved);
        const kind: "image" | "video" = ext === ".mp4" ? "video" : "image";
        const mime =
          ext === ".mp4"
            ? "video/mp4"
            : ext === ".png"
              ? "image/png"
              : "image/jpeg";
        out.push({
          filePath: resolved,
          fileName: ent.name,
          kind,
          mime,
          bytes: st.size,
        });
      } catch {
        /* ignore stat errors */
      }
    }
  };

  for (const d of dirs) scanDir(d, 0);
  out.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return out;
}

export class BlenderRunner extends EventEmitter {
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

  cancel(accountId: string): boolean {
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
      text: "Proses Blender dibatalkan oleh pengguna.",
    });
    return true;
  }

  private pushLog(input: Omit<AgyLogEntry, "id" | "ts">): AgyLogEntry {
    const list = this.logs.get(input.accountId) ?? [];
    const entry: AgyLogEntry = {
      ...input,
      id: `bl-${crypto.randomUUID().slice(0, 8)}`,
      ts: new Date().toISOString(),
    };
    list.push(entry);
    if (list.length > 300) list.splice(0, list.length - 300);
    this.logs.set(input.accountId, list);
    this.emit("log", entry);
    return entry;
  }

  resolveBinary(customPath?: string): string {
    const candidates = [
      customPath?.trim(),
      "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe",
      "blender",
    ].filter((p): p is string => Boolean(p));

    for (const p of candidates) {
      if (p === "blender" || fs.existsSync(p)) return p;
    }
    return candidates[0];
  }

  async checkBinary(customPath?: string): Promise<{ ok: boolean; path: string; version?: string }> {
    const bin = this.resolveBinary(customPath);
    try {
      const { stdout } = await execFileAsync(bin, ["--version"], {
        timeout: 10_000,
        windowsHide: true,
      });
      const firstLine = (stdout || "").split(/\r?\n/)[0]?.trim() || "";
      return { ok: true, path: bin, version: firstLine };
    } catch {
      return { ok: false, path: bin };
    }
  }

  async runPrompt(
    account: MuseAccount,
    prompt: string,
    opts?: {
      defaultBlenderDir?: string;
      defaultOutDir?: string;
      taskCode?: string;
      onProgress?: (summary: string) => void;
    },
  ): Promise<BlenderRunResult> {
    const drive = this.store.getSettings().sharedDrive;
    const driveRoot = (drive?.localPath || "").trim();
    const defaultBlenderDir =
      opts?.defaultBlenderDir ||
      (drive?.enabled && driveRoot && fs.existsSync(driveRoot)
        ? path.join(driveRoot, "04-Blender")
        : account.agyWorkspaceDir?.trim() || process.cwd());
    const defaultOutDir =
      opts?.defaultOutDir ||
      (drive?.enabled && driveRoot && fs.existsSync(driveRoot)
        ? path.join(driveRoot, "05-Renders")
        : path.join(defaultBlenderDir, "out"));

    const parsed = parseBlenderTaskRequest(prompt, defaultBlenderDir, defaultOutDir, opts?.taskCode);
    fs.mkdirSync(path.dirname(parsed.scriptPath), { recursive: true });
    fs.mkdirSync(parsed.outDir, { recursive: true });

    if (parsed.inlineCode) {
      fs.writeFileSync(parsed.scriptPath, parsed.inlineCode, "utf8");
      this.pushLog({
        accountId: account.id,
        kind: "step",
        text: `Script disimpan ke ${parsed.scriptPath} (${parsed.inlineCode.length} karakter).`,
      });
    }

    if (!fs.existsSync(parsed.scriptPath)) {
      const msg =
        `File script tidak ditemukan: ${parsed.scriptPath} — dan tidak ada blok kode \`\`\`python ... \`\`\` di dalam instruksi. ` +
        `Minta @Curry menempelkan seluruh kode Python di dalam [TASK_CREATE] atau menyimpan file .py ke Drive 04-Blender/.`;
      this.pushLog({ accountId: account.id, kind: "error", text: msg });
      return {
        ok: false,
        exitCode: 2,
        durationSec: 0,
        scriptPath: parsed.scriptPath,
        outDir: parsed.outDir,
        qaOnly: parsed.qaOnly,
        stdoutTail: "",
        traceback: msg,
        errorSummary: msg,
        renderedFiles: [],
      };
    }

    const bin = this.resolveBinary(account.blenderExePath);
    const timeoutSec = Math.max(30, Math.min(900, Number(account.agyTimeoutSec || 300)));
    const args = ["--background", "--factory-startup", "--python", parsed.scriptPath];
    if (parsed.scriptArgs.length > 0) {
      args.push("--", ...parsed.scriptArgs);
    }

    this.pushLog({
      accountId: account.id,
      kind: "start",
      text: `Menjalankan Blender: "${bin}" ${args.join(" ")}`,
    });
    opts?.onProgress?.(`Render Blender: ${path.basename(parsed.scriptPath)}`);

    const startMs = Date.now();
    return new Promise<BlenderRunResult>((resolve) => {
      const child = spawn(bin, args, {
        cwd: path.dirname(parsed.scriptPath),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const tracker = { child, cancelled: false };
      this.activeChildren.set(account.id, tracker);

      let stdoutAll = "";
      let stderrAll = "";
      let stdoutBuf = "";
      let stderrBuf = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
          /* ignore kill errors */
        }
      }, timeoutSec * 1000);

      const flushLines = (buf: string, kind: "step" | "stderr"): string => {
        const lines = buf.split(/\r?\n/);
        const rem = lines.pop() ?? "";
        for (const l of lines) {
          const clean = stripAnsi(l).trim();
          if (clean) {
            this.pushLog({ accountId: account.id, kind, text: clean });
            if (clean.includes("Rendered") || clean.includes("Saved")) {
              opts?.onProgress?.(clean.slice(0, 120));
            }
          }
        }
        return rem;
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        const t = chunk.toString("utf8");
        stdoutAll += t;
        stdoutBuf = flushLines(stdoutBuf + t, "step");
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const t = chunk.toString("utf8");
        stderrAll += t;
        stderrBuf = flushLines(stderrBuf + t, "stderr");
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        if (this.activeChildren.get(account.id)?.child === child) {
          this.activeChildren.delete(account.id);
        }
        const msg = `Gagal menjalankan Blender (${bin}): ${err.message}`;
        this.pushLog({ accountId: account.id, kind: "error", text: msg });
        resolve({
          ok: false,
          exitCode: 1,
          durationSec: (Date.now() - startMs) / 1000,
          scriptPath: parsed.scriptPath,
          outDir: parsed.outDir,
          qaOnly: parsed.qaOnly,
          stdoutTail: stdoutAll.slice(-1500),
          traceback: msg,
          errorSummary: msg,
          renderedFiles: [],
        });
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (this.activeChildren.get(account.id)?.child === child) {
          this.activeChildren.delete(account.id);
        }
        if (stdoutBuf.trim()) {
          this.pushLog({ accountId: account.id, kind: "step", text: stripAnsi(stdoutBuf).trim() });
        }
        if (stderrBuf.trim()) {
          this.pushLog({ accountId: account.id, kind: "stderr", text: stripAnsi(stderrBuf).trim() });
        }

        const durationSec = (Date.now() - startMs) / 1000;
        const traceback = detectPythonTraceback(stdoutAll, stderrAll);

        if (tracker.cancelled) {
          resolve({
            ok: false,
            exitCode: code,
            durationSec,
            scriptPath: parsed.scriptPath,
            outDir: parsed.outDir,
            qaOnly: parsed.qaOnly,
            stdoutTail: stdoutAll.slice(-1500),
            traceback: "Proses Blender dibatalkan oleh pengguna.",
            errorSummary: "Proses Blender dibatalkan oleh pengguna.",
            renderedFiles: [],
          });
          return;
        }

        if (timedOut) {
          const msg = `Blender timeout setelah ${timeoutSec} detik.`;
          this.pushLog({ accountId: account.id, kind: "error", text: msg });
          resolve({
            ok: false,
            exitCode: code,
            durationSec,
            scriptPath: parsed.scriptPath,
            outDir: parsed.outDir,
            qaOnly: parsed.qaOnly,
            stdoutTail: stdoutAll.slice(-1500),
            traceback: msg,
            errorSummary: msg,
            renderedFiles: [],
          });
          return;
        }

        const renderedFiles = collectRecentMedia(
          [parsed.outDir, path.join(path.dirname(parsed.scriptPath), "out")],
          startMs - 2000,
        );

        const ok = code === 0 && !traceback;
        const stdoutTail = stripAnsi(stdoutAll).trim().split(/\r?\n/).slice(-20).join("\n");
        const errorSummary = ok
          ? null
          : traceback || stripAnsi(stderrAll).trim().slice(-1500) || `Blender keluar dengan kode ${String(code)}.`;

        this.pushLog({
          accountId: account.id,
          kind: ok ? "result" : "error",
          text: ok
            ? `Render Blender selesai (${durationSec.toFixed(1)}s, ${renderedFiles.length} file output).`
            : `Blender gagal (kode ${String(code)}, ${durationSec.toFixed(1)}s).`,
        });

        resolve({
          ok,
          exitCode: code,
          durationSec,
          scriptPath: parsed.scriptPath,
          outDir: parsed.outDir,
          qaOnly: parsed.qaOnly,
          stdoutTail,
          traceback,
          errorSummary,
          renderedFiles,
        });
      });
    });
  }
}
