import type { AccountKind, BridgeMessage, MuseAccount } from "./types";

export interface HandoffDirective {
  target: string;
  body: string;
}

export interface DetailedHandoff {
  target: string;
  targets?: string[];
  mainText: string;
  handoffNote: string;
  explicit: boolean;
}

export interface SpaceMediaAttachment {
  id: string;
  kind: "image" | "video" | "file";
  fileName: string;
  drivePath?: string;
}

export interface SpaceMessageDisplay {
  mainText: string;
  media: SpaceMediaAttachment[];
  handoff: { target: string; note: string } | null;
  hop: number | null;
  capNotice: string | null;
}

const MEDIA_MARKER_GLOBAL_RE = /\[MEDIA\s+([^\]]+)\]/gi;

const HANDOFF_BLOCK_RE =
  /\[\s*HANDOFF\s+to\s*=\s*@?([^\]\r\n]+?)\s*\]([\s\S]*?)\[\s*\/\s*HANDOFF\s*\]/i;
const HANDOFF_BLOCK_GLOBAL_RE =
  /\[\s*HANDOFF\s+to\s*=\s*@?[^\]\r\n]+?\s*\][\s\S]*?\[\s*\/\s*HANDOFF\s*\]/gi;
const STRAY_HANDOFF_OPEN_RE = /\[\s*HANDOFF\s+to\s*=\s*@?[^\]\r\n]*\]/gi;
const STRAY_HANDOFF_CLOSE_RE = /\[\s*\/\s*HANDOFF\s*\]/gi;
const FORMATTED_HANDOFF_SEP_RE =
  /(?:\r?\n)*---(?:\r?\n)+↪\s*Handoff ke @([^\r\n:]+?)(?::(?:\r?\n|\s)*([\s\S]*))?$/i;
const FORMATTED_HANDOFF_SOLO_RE =
  /^↪\s*Handoff ke @([^\r\n:]+?)(?::(?:\r?\n|\s)*([\s\S]*))?$/i;
const CAP_NOTICE_RE = /\n*\[Batas max_hops \(\d+\)[^\]]*\]\s*$/i;
const HOP_MARKER_RE = /\[HOP:(\d+)\]/i;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getCleanMembers(availableMembers: readonly string[], selfMemberName?: string): string[] {
  return [...new Set(availableMembers.map((m) => m.trim()).filter(Boolean))]
    .filter((m) => !selfMemberName || m.toLowerCase() !== selfMemberName.toLowerCase())
    .sort((a, b) => b.length - a.length);
}

export function stripRawHandoffTags(text: string): string {
  return text
    .replace(HANDOFF_BLOCK_GLOBAL_RE, "")
    .replace(STRAY_HANDOFF_OPEN_RE, "")
    .replace(STRAY_HANDOFF_CLOSE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractHandoffDetails(
  text: string,
  availableMembers: string[],
  selfMemberName?: string,
): DetailedHandoff | null {
  const cleanMembers = getCleanMembers(availableMembers, selfMemberName);
  if (cleanMembers.length === 0 || !text.trim()) return null;

  const block = text.match(HANDOFF_BLOCK_RE);
  if (block) {
    const rawTarget = block[1].trim().replace(/^@/, "");
    const matched = cleanMembers.find((m) => m.toLowerCase() === rawTarget.toLowerCase());
    if (matched) {
      const handoffNote = block[2].trim();
      const mainText = stripRawHandoffTags(text.replace(HANDOFF_BLOCK_RE, "")).trim();
      return {
        target: matched,
        mainText,
        handoffNote,
        explicit: true,
      };
    }
  }

  const matchedMentions: Array<{ member: string; index: number }> = [];
  for (const member of cleanMembers) {
    const re = new RegExp(`(^|[\\s(\\[\\"'*-])@${escapeRegExp(member)}(?=$|[\\s,:;.!?)])`, "i");
    const m = text.match(re);
    if (m && m.index !== undefined) {
      matchedMentions.push({ member, index: m.index });
    }
  }

  if (matchedMentions.length > 0) {
    matchedMentions.sort((a, b) => a.index - b.index);
    const ordered = matchedMentions.map((m) => m.member);
    // Route to a single primary addressee (the first mentioned member) instead of broadcasting
    // to "semua", preventing multi-bot dogpiles when a reply references multiple teammates.
    return {
      target: ordered[0],
      ...(ordered.length > 1 ? { targets: ordered } : {}),
      mainText: stripRawHandoffTags(text).trim(),
      handoffNote: "",
      explicit: false,
    };
  }

  return null;
}

export function formatHandoffPayload(detail: DetailedHandoff): string {
  const main = detail.mainText.trim();
  const note = detail.handoffNote.trim();
  if (!detail.explicit) {
    return main;
  }
  if (main && note) {
    return `${main}\n\n---\n↪ Handoff ke @${detail.target}:\n${note}`;
  }
  if (main) {
    return `${main}\n\n---\n↪ Handoff ke @${detail.target}`;
  }
  if (note) {
    return `↪ Handoff ke @${detail.target}:\n${note}`;
  }
  return `↪ Handoff ke @${detail.target}`;
}

export function formatMediaMarkers(items: SpaceMediaAttachment[]): string {
  return items
    .filter((item) => item.id.trim())
    .map((item) => {
      const safeFile = item.fileName.replace(/"/g, "'");
      const drivePart = item.drivePath ? ` drive="${item.drivePath.replace(/"/g, "'")}"` : "";
      return `[MEDIA id=${item.id} kind=${item.kind} file="${safeFile}"${drivePart}]`;
    })
    .join("\n");
}

export function parseSpaceMessageDisplay(text: string): SpaceMessageDisplay {
  let working = (text || "").trim();

  const media: SpaceMediaAttachment[] = [];
  for (const mm of working.matchAll(MEDIA_MARKER_GLOBAL_RE)) {
    const attrs: Record<string, string> = {};
    const attrRe = /([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))/gi;
    for (const am of mm[1].matchAll(attrRe)) {
      const k = am[1].toLowerCase();
      const v = (am[2] ?? am[3] ?? am[4] ?? "").trim();
      if (v) attrs[k] = v;
    }
    if (attrs.id) {
      const rawKind = (attrs.kind || "image").toLowerCase();
      const kind: SpaceMediaAttachment["kind"] =
        rawKind === "video" || rawKind === "file" ? rawKind : "image";
      media.push({
        id: attrs.id,
        kind,
        fileName: attrs.file || `${attrs.id}.${kind === "video" ? "mp4" : "png"}`,
        ...(attrs.drive ? { drivePath: attrs.drive } : {}),
      });
    }
  }
  if (media.length > 0) {
    working = working.replace(MEDIA_MARKER_GLOBAL_RE, "").trim();
    if (/^\[Media:\s*\d+\s*file\]$/i.test(working)) {
      working = "";
    }
  }

  let hop: number | null = null;
  const hopMatch = working.match(HOP_MARKER_RE);
  if (hopMatch) {
    const n = Number(hopMatch[1]);
    if (Number.isFinite(n) && n >= 0) hop = n;
    working = working.replace(/\s*\[HOP:\d+\]\s*/gi, "\n").trim();
  }

  let capNotice: string | null = null;
  const capMatch = working.match(CAP_NOTICE_RE);
  if (capMatch) {
    capNotice = capMatch[0].trim().replace(/^\[|\]$/g, "");
    working = working.replace(CAP_NOTICE_RE, "").trim();
  }

  let handoff: { target: string; note: string } | null = null;

  const sepMatch = working.match(FORMATTED_HANDOFF_SEP_RE);
  if (sepMatch) {
    handoff = {
      target: sepMatch[1].trim(),
      note: (sepMatch[2] || "").trim(),
    };
    working = working.replace(FORMATTED_HANDOFF_SEP_RE, "").trim();
  } else {
    const soloMatch = working.match(FORMATTED_HANDOFF_SOLO_RE);
    if (soloMatch) {
      handoff = {
        target: soloMatch[1].trim(),
        note: (soloMatch[2] || "").trim(),
      };
      working = "";
    } else {
      const rawMatch = working.match(HANDOFF_BLOCK_RE);
      if (rawMatch) {
        handoff = {
          target: rawMatch[1].trim().replace(/^@/, ""),
          note: rawMatch[2].trim(),
        };
        working = stripRawHandoffTags(working.replace(HANDOFF_BLOCK_RE, ""));
      }
    }
  }

  return {
    mainText: working.replace(/\n{3,}/g, "\n\n").trim(),
    media,
    handoff,
    hop,
    capNotice,
  };
}

/**
 * Extracts either an explicit `[HANDOFF to=@Member]...[/HANDOFF]` block or an `@Member` mention
 * matching one of `availableMembers` (longest name matched first).
 */
export function parseHandoff(
  text: string,
  availableMembers: string[],
  selfMemberName?: string,
): HandoffDirective | null {
  const detail = extractHandoffDetails(text, availableMembers, selfMemberName);
  if (!detail) return null;
  const body = detail.explicit
    ? detail.handoffNote || detail.mainText || text.trim()
    : detail.mainText || text.trim();
  return { target: detail.target, body };
}

export interface MessageProcessCheck {
  msg: BridgeMessage;
  account: Pick<MuseAccount, "memberName" | "linkedSpaceIds" | "onlyDirectMention">;
  cursor: number;
  processedIds: ReadonlySet<number> | readonly number[];
  spacePaused: boolean;
  knownBotMembers: readonly string[];
  replyToAllFromBots?: boolean;
}

export function cleanExtractedReplyText(rawText: string, sentPrompt = ""): string {
  let text = (rawText || "").trim();
  if (!text) return "";

  const hasTranscriptMarkers = /(?:^|\n)(?:You:|User message:|Assistant message:)(?:\s|$)/i.test(text);
  if (hasTranscriptMarkers) {
    const userParts = text.split(/(?:^|\n)(?:You:|User message:)(?:\s*\n|\s+)/i);
    if (userParts.length > 1) {
      text = (userParts[userParts.length - 1] || "").trim();
    }

    if (sentPrompt.trim()) {
      const promptLines = sentPrompt
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 12);
      const anchor = promptLines[promptLines.length - 1] || "";
      if (anchor) {
        const needle = anchor.slice(0, 64);
        const idx = text.lastIndexOf(needle);
        if (idx >= 0 && idx < Math.max(400, Math.floor(text.length * 0.75))) {
          let after = text.slice(idx + needle.length).trim();
          if (anchor.length > needle.length) {
            const rem = anchor.slice(needle.length);
            const remIdx = after.indexOf(rem);
            if (remIdx >= 0 && remIdx < 80) {
              after = after.slice(remIdx + rem.length).trim();
            }
          }
          if (after) text = after;
        }
      }
    }

    const assistantParts = text.split(/(?:^|\n)Assistant message:\s*/i);
    if (assistantParts.length > 1) {
      const tail = (assistantParts[assistantParts.length - 1] || "").trim();
      if (tail) text = tail;
    }
  }

  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function isOwnerStopCommand(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean || clean.length > 160) return false;
  if (/\b(jangan|tidak|bukan|gak|ga)\s+stop\b/i.test(clean)) return false;
  return /\b(stop|berhenti|pause|halt|cukup\s+dulu|sudah\s+dulu)\b/i.test(clean);
}

export function isOwnerResumeCommand(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean || clean.length > 120) return false;
  return /^\s*(?:semua(?:nya)?\s+)?(lanjut(?:kan)?|resume|mulai\s+lagi|jalan\s+lagi)\b/i.test(clean);
}

/**
 * Pure routing predicate deciding whether a Muse account worker should queue and answer `msg`.
 */
export function shouldAccountProcessMessage(opts: MessageProcessCheck): boolean {
  const { msg, account, cursor, processedIds, spacePaused, knownBotMembers, replyToAllFromBots } =
    opts;
  const self = account.memberName.trim().toLowerCase();
  if (!self) return false;
  if (spacePaused) return false;
  if (!account.linkedSpaceIds.includes(msg.spaceId)) return false;
  if (msg.id <= cursor) return false;

  const processedSet =
    processedIds instanceof Set ? processedIds : new Set<number>(processedIds);
  if (processedSet.has(msg.id)) return false;

  if (/\[Kanban Sync\b/i.test(msg.text)) {
    return false;
  }

  const from = (msg.from || "").trim().toLowerCase();
  if (from === self) return false;

  const isFromKnownBot = knownBotMembers.some((b) => b.trim().toLowerCase() === from);
  if (isFromKnownBot && /\[Batas max_hops\s*\(\d+\)/i.test(msg.text)) {
    return false;
  }

  const to = (msg.to || "").trim().toLowerCase();
  if (to === self) return true;
  if (to !== "semua") return false;

  // Accounts with `onlyDirectMention` (such as AGY CLI background worker) only wake up for
  // broadcast (`to === "semua"`) messages that explicitly mention them (`@AGY`).
  if (account.onlyDirectMention) {
    const handoff = parseHandoff(msg.text, [account.memberName]);
    return handoff !== null && handoff.target.toLowerCase() === self;
  }

  // For `to === "semua"` from a human/owner: if specific @members were tagged (and not @semua/@all),
  // wake up ONLY those tagged members instead of broadcasting to everyone.
  if (!isFromKnownBot) {
    if (/(^|[\s(\["'*-])@(semua|all)(?=$|[\s,:;.!?)])/i.test(msg.text)) {
      return true;
    }
    const cleanBots = getCleanMembers(knownBotMembers);
    const mentionedBots = cleanBots.filter((bot) => {
      const re = new RegExp(`(^|[\\s(\\[\\"'*-])@${escapeRegExp(bot)}(?=$|[\\s,:;.!?)])`, "i");
      return re.test(msg.text);
    });
    if (mentionedBots.length > 0) {
      return mentionedBots.some((b) => b.toLowerCase() === self);
    }
    return true;
  }

  if (replyToAllFromBots) return true;

  // For bot-to-bot messages that still arrive with `to === "semua"`, only wake up when
  // explicitly handed off to this bot (via [HANDOFF], formatted handoff, or leading @Member).
  const explicitBlock = msg.text.match(HANDOFF_BLOCK_RE);
  if (explicitBlock) {
    return explicitBlock[1].trim().replace(/^@/, "").toLowerCase() === self;
  }
  const formattedHandoff = msg.text.match(FORMATTED_HANDOFF_SEP_RE) || msg.text.match(FORMATTED_HANDOFF_SOLO_RE);
  if (formattedHandoff) {
    return formattedHandoff[1].trim().toLowerCase() === self;
  }
  const leadingMention = new RegExp(`^\\s*@${escapeRegExp(account.memberName.trim())}(?=$|[\\s,:;.!?)])`, "i");
  return leadingMention.test(msg.text);
}

export function slugifyMember(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "member";
}

export function buildReplyCid(spaceId: number, inMsgId: number, memberName: string): string {
  return `reply-${spaceId}-${inMsgId}-${slugifyMember(memberName)}`;
}

export function extractHopCount(text: string): number {
  const m = text.match(HOP_MARKER_RE);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function stripHopMarker(text: string): string {
  return text.replace(/\s*\[HOP:\d+\]\s*/gi, " ").trim();
}

export function attachHopMarker(text: string, hop: number): string {
  const clean = text.replace(/\s*\[HOP:\d+\]\s*$/i, "").trim();
  return `${clean}\n\n[HOP:${hop}]`;
}

export function canAdvanceHop(currentHop: number, maxHops: number): boolean {
  if (maxHops <= 0) return false;
  return currentHop < maxHops;
}

/**
 * Extracts host and port from `[Socks5] BindAddress = ...` inside a wireproxy config file.
 */
export function parseWireproxySocksPort(confText: string): { host: string; port: number } {
  const fallback = { host: "127.0.0.1", port: 1080 };
  let inSocksSection = false;
  for (const rawLine of confText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      inSocksSection = line.toLowerCase() === "[socks5]";
      continue;
    }
    if (!inSocksSection) continue;
    const m = line.match(/^BindAddress\s*=\s*(.+)$/i);
    if (!m) continue;
    const addr = m[1].trim();
    const lastColon = addr.lastIndexOf(":");
    if (lastColon <= 0) continue;
    const host = addr.slice(0, lastColon).trim() || "127.0.0.1";
    const port = Number(addr.slice(lastColon + 1).trim());
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      return { host, port };
    }
  }
  return fallback;
}

export function hasPlaceholderKeys(confText: string): boolean {
  return /GANTI_DENGAN_NILAI_ASLI|REPLACE_WITH_/i.test(confText);
}

export function normalizeThreadUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    u.hash = "";
    if (u.pathname.length > 1) {
      u.pathname = u.pathname.replace(/\/+$/, "");
    }
    return u.toString();
  } catch {
    return trimmed.replace(/#.*$/, "").replace(/\/+$/, "");
  }
}

export function isSpecificMuseThreadUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host !== "muse.ai" && !host.endsWith(".muse.ai")) return false;
    const lowPath = u.pathname.toLowerCase();
    if (lowPath.includes("/login") || lowPath.includes("/auth")) return false;
    const cleanPath = u.pathname.replace(/\/+$/, "");
    return (cleanPath.length > 1 && cleanPath !== "/new") || u.search.length > 1;
  } catch {
    return false;
  }
}

/**
 * Resolves the target Google Drive studio subfolder (`03-Illustrations`, `05-Renders`, etc.)
 * for downloaded media from Kanban tasks or Space replies.
 */
export function resolveDriveSubfolderForMedia(opts: {
  kind: "image" | "video" | "file";
  accountKind?: AccountKind;
  memberName: string;
  subfolders?: Array<{ name: string; ownerHandle: string }>;
}): string {
  if (opts.kind === "video") return "05-Renders";
  if (opts.kind === "image") {
    return opts.accountKind === "agy_cli" || opts.accountKind === "blender_agent"
      ? "05-Renders"
      : "03-Illustrations";
  }
  const normalizedMember = opts.memberName.trim().toLowerCase();
  const matched = opts.subfolders?.find(
    (s) => s.ownerHandle.trim().toLowerCase() === normalizedMember,
  )?.name?.trim();
  return matched || "04-Blender";
}

export function sanitizeDriveFolderName(name: string): string {
  const cleaned = (name || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return cleaned.slice(0, 80) || "Space";
}

export interface ActiveMentionMatch {
  start: number;
  end: number;
  query: string;
}

export function findActiveMention(text: string, cursorPos: number): ActiveMentionMatch | null {
  const safeEnd = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeEnd);
  const m = before.match(/(?:^|[\s(\["'=])@([^\n\r@]{0,28})$/);
  if (!m) return null;
  const query = m[1];
  const start = before.length - query.length - 1;
  return { start, end: safeEnd, query };
}

export function applyMentionSelection(
  text: string,
  mention: Pick<ActiveMentionMatch, "start" | "end">,
  handle: string,
): { nextText: string; nextCursor: number } {
  const head = text.slice(0, mention.start);
  const tail = text.slice(mention.end);
  const hasTrailingSpace = /^\s/.test(tail);
  const inserted = `@${handle}${hasTrailingSpace ? "" : " "}`;
  const nextText = `${head}${inserted}${tail}`;
  const nextCursor = head.length + 1 + handle.length + 1;
  return { nextText, nextCursor };
}
