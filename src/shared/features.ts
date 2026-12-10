import crypto from "node:crypto";
import type { ApiScope, GpuJob } from "./types";

export {
  buildSharedDriveMemorySection,
  buildSyncProfilePrompt,
  composeProfilePrompt,
  defaultEmployeeProfile,
  upsertSharedDriveRuleInSkills,
  upsertSharedDriveSectionInMemory,
} from "./profileTemplates";
export {
  buildKanbanDirectiveHint,
  deriveTaskTitle,
  kanbanColumnForStatus,
  parseTaskCreates,
  parseTaskUpdates,
  type TaskCreateDirective,
  type TaskUpdateDirective,
} from "./kanban";

export const SCOPE_RANK: Record<ApiScope, number> = {
  read: 1,
  generate: 2,
  staff: 3,
};

export function hasScope(actual: ApiScope, required: ApiScope): boolean {
  return (SCOPE_RANK[actual] ?? 0) >= (SCOPE_RANK[required] ?? 99);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function generateApiKeyToken(): { token: string; prefix: string; sha256: string } {
  const raw = crypto.randomBytes(24).toString("hex");
  const token = `mcs_${raw}`;
  return {
    token,
    prefix: token.slice(0, 12),
    sha256: sha256Hex(token),
  };
}

export function formatTaskCode(seq: number): string {
  const n = Math.max(1, Math.floor(seq));
  return `T-${String(n).padStart(4, "0")}`;
}

/**
 * Splits a multi-prompt batch input either by `---` delimiter lines (if present) or line-by-line.
 */
export function parseBatchPrompts(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const hasFence = /^\s*---\s*$/m.test(trimmed);
  const parts = hasFence ? trimmed.split(/^\s*---\s*$/m) : trimmed.split(/\r?\n/);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

const GPU_BLOCK_RE = /\[GPU\s+([^\]]+)\]([\s\S]*?)\[\/GPU\]/gi;

export interface ParsedGpuDirective {
  kind: string;
  body: string;
  gpu?: string;
  mode?: "run" | "exec";
}

export function parseGpuDirective(text: string): ParsedGpuDirective | null {
  for (const m of text.matchAll(GPU_BLOCK_RE)) {
    const idx = m.index ?? -1;
    if (idx > 0 && text[idx - 1] === "`") continue;
    const endIdx = idx + m[0].length;
    if (idx >= 0 && endIdx < text.length && text[endIdx] === "`") continue;

    const rawAttrs = m[1];
    const body = m[2].trim();
    if (!body) continue;
    if (body.startsWith("`") && body.endsWith("`")) continue;
    if (/^`?\s*\.{2,3}\s*(kode|code|script|prompt)/i.test(body)) continue;

    const attrs: Record<string, string> = {};
    const attrRe = /([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))/gi;
    for (const am of rawAttrs.matchAll(attrRe)) {
      const key = am[1].toLowerCase();
      const val = (am[2] ?? am[3] ?? am[4] ?? "").trim();
      if (val) attrs[key] = val;
    }

    const kind = (attrs.kind || "").toLowerCase();
    if (!kind) continue;

    const out: ParsedGpuDirective = { kind, body };
    if (attrs.gpu) out.gpu = attrs.gpu.toUpperCase();
    if (attrs.mode) {
      const modeLow = attrs.mode.toLowerCase();
      if (modeLow === "run" || modeLow === "exec") out.mode = modeLow;
    }
    return out;
  }
  return null;
}

export function formatGpuFeedbackSummary(
  job: Pick<GpuJob, "id" | "kind" | "status" | "payload" | "resultText" | "error" | "libraryItemIds">,
  artifactNames: string[] = [],
  maxOutputChars = 3000,
): string {
  const gpuTag = typeof job.payload?.gpu === "string" && job.payload.gpu ? ` (${job.payload.gpu})` : "";
  const statusLabel = job.status === "done" ? "SELESAI" : "GAGAL";
  const header = `[HASIL GPU/COLAB · ${job.id} · ${job.kind}${gpuTag} · ${statusLabel}]`;
  const parts: string[] = [header];

  const text = (job.resultText || "").trim();
  if (text) {
    const clipped =
      text.length > maxOutputChars ? `${text.slice(0, maxOutputChars).trimEnd()}\n…(dipotong)` : text;
    parts.push(clipped);
  }
  if (job.error) {
    parts.push(`Error: ${job.error}`);
  }
  if (job.libraryItemIds.length > 0) {
    const label =
      artifactNames.length > 0
        ? artifactNames.join(", ")
        : `${job.libraryItemIds.length} file tersimpan di Library`;
    parts.push(`File Library (${job.libraryItemIds.length}): ${label}`);
  }
  return parts.join("\n\n");
}
