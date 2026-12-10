import type { KanbanColumnId, TaskPriority, TaskStatus } from "./types";

export interface TaskUpdateDirective {
  status?: TaskStatus;
  assign?: string;
  priority?: TaskPriority;
  title?: string;
  tags?: string[];
  note?: string;
}

export interface TaskCreateDirective {
  title: string;
  prompt: string;
  assign?: string;
  status?: "backlog" | "queued";
  priority?: TaskPriority;
  tags?: string[];
}

export function deriveTaskTitle(prompt: string, explicitTitle?: string): string {
  const cleanExplicit = explicitTitle?.trim();
  if (cleanExplicit) return cleanExplicit.slice(0, 120);
  const firstLine =
    prompt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "Tugas Baru";
  return firstLine.length > 70 ? `${firstLine.slice(0, 67)}...` : firstLine;
}

export function kanbanColumnForStatus(status: TaskStatus): KanbanColumnId {
  switch (status) {
    case "backlog":
      return "backlog";
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "review":
    case "needs_human":
    case "failed":
      return "review";
    case "done":
    case "cancelled":
      return "done";
  }
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re =
    /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([\s\S]*?)(?=\s+[a-zA-Z_][a-zA-Z0-9_-]*\s*=|$))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    const k = m[1].toLowerCase();
    const v = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    attrs[k] = v;
  }
  return attrs;
}

function normaliseStatus(raw?: string): TaskStatus | undefined {
  if (!raw) return undefined;
  const s = raw.toLowerCase();
  if (
    s === "backlog" ||
    s === "queued" ||
    s === "running" ||
    s === "review" ||
    s === "done" ||
    s === "failed" ||
    s === "cancelled" ||
    s === "needs_human"
  ) {
    return s;
  }
  return undefined;
}

function normalisePriority(raw?: string): TaskPriority | undefined {
  if (!raw) return undefined;
  const p = raw.toLowerCase();
  if (p === "low" || p === "medium" || p === "high") return p;
  return undefined;
}

function splitTags(raw?: string): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Parses `[TASK_UPDATE status=... assign=@... priority=... title="..." tags="a,b" note="..."]` directives.
 */
export function parseTaskUpdates(text: string): TaskUpdateDirective[] {
  const out: TaskUpdateDirective[] = [];
  const re = /\[TASK_UPDATE\s+([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const attrs = parseAttributes(m[1]);
    const dir: TaskUpdateDirective = {};
    const st = normaliseStatus(attrs.status);
    if (st) dir.status = st;
    if (attrs.assign) dir.assign = attrs.assign.replace(/^@/, "").trim();
    const pr = normalisePriority(attrs.priority);
    if (pr) dir.priority = pr;
    if (attrs.title) dir.title = attrs.title;
    const tags = splitTags(attrs.tags);
    if (tags) dir.tags = tags;
    if (attrs.note) dir.note = attrs.note;
    if (Object.keys(dir).length > 0) out.push(dir);
  }
  return out;
}

/**
 * Parses `[TASK_CREATE title="..." assign=@... status=backlog|queued priority=... tags="..."]...[/TASK_CREATE]`.
 */
export function parseTaskCreates(text: string): TaskCreateDirective[] {
  const out: TaskCreateDirective[] = [];
  const re = /\[TASK_CREATE(?:\s+([^\]]*))?\]([\s\S]*?)\[\/TASK_CREATE\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const attrs = parseAttributes(m[1] || "");
    const prompt = (m[2] || "").trim();
    if (!prompt) continue;
    const st = attrs.status?.toLowerCase();
    out.push({
      title: deriveTaskTitle(prompt, attrs.title),
      prompt,
      assign: attrs.assign ? attrs.assign.replace(/^@/, "").trim() : undefined,
      status: st === "queued" ? "queued" : "backlog",
      priority: normalisePriority(attrs.priority) ?? "medium",
      tags: splitTags(attrs.tags) ?? [],
    });
  }
  return out;
}

export function buildKanbanDirectiveHint(
  taskCode: string,
  availableMembers: string[],
  driveHint?: string,
): string {
  const roster = availableMembers.length > 0 ? availableMembers.map((m) => `@${m}`).join(", ") : "@auto";
  const lines = [
    `[Info Tiket Kanban: ${taskCode} · Rekan tersedia: ${roster}]`,
  ];
  if (driveHint && driveHint.trim()) {
    lines.push(driveHint.trim());
  }
  lines.push(
    `Opsional: jika ingin memperbarui kartu tugas ini atau mengoper ke rekan, akhiri jawaban dengan tag:`,
    `[TASK_UPDATE status=review|done|queued assign=@NamaRekan note="ringkasan progres"]`,
    `atau buat sub-tugas baru dengan [TASK_CREATE title="Judul" assign=@NamaRekan status=backlog]Isi tugas[/TASK_CREATE].`,
  );
  return lines.join("\n");
}
