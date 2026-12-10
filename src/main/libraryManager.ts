import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { shell, type Session } from "electron";
import { sha256Hex } from "../shared/features";
import type { ExtractedMediaRef, LibraryItem } from "../shared/types";
import type { AppStore } from "./store";

const MAX_MEDIA_BYTES = 150 * 1024 * 1024;

function extFromMime(mime: string, fallbackUrl: string, kind: "image" | "video" | "file"): string {
  const m = mime.toLowerCase();
  if (m.includes("png")) return "png";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  if (m.includes("mp4")) return "mp4";
  if (m.includes("webm")) return "webm";
  const urlMatch = fallbackUrl.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  if (urlMatch) return urlMatch[1].toLowerCase();
  return kind === "video" ? "mp4" : kind === "image" ? "png" : "bin";
}

function kindFromMime(mime: string, hint: "image" | "video" | "file"): "image" | "video" | "file" {
  const m = mime.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  return hint;
}

export class LibraryManager {
  constructor(private readonly store: AppStore) {}

  list(): LibraryItem[] {
    return this.store.getLibrary();
  }

  getItem(id: string): LibraryItem | undefined {
    return this.store.getLibraryItem(id);
  }

  resolveSafeFilePath(itemId: string): string | null {
    const item = this.store.getLibraryItem(itemId);
    if (!item) return null;
    const libDir = path.resolve(this.store.getLibraryDir());
    const resolved = path.resolve(item.filePath);
    if (!resolved.startsWith(libDir + path.sep)) return null;
    if (!fs.existsSync(resolved)) return null;
    return resolved;
  }

  saveBufferAsItem(opts: {
    accountId?: string;
    accountLabel?: string;
    taskCode?: string;
    prompt: string;
    kind: "image" | "video" | "file";
    mime: string;
    ext: string;
    buffer: Buffer;
  }): LibraryItem {
    const hash = sha256Hex(opts.buffer);
    const existing = this.store.findLibraryBySha256(hash);
    if (existing && fs.existsSync(existing.filePath)) {
      return existing;
    }

    const id = `lib-${crypto.randomUUID().slice(0, 8)}`;
    const safeExt = opts.ext.replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
    const fileName = `${new Date().toISOString().replace(/[:.]/g, "-")}-${id}.${safeExt}`;
    const filePath = path.join(this.store.getLibraryDir(), fileName);
    fs.writeFileSync(filePath, opts.buffer);

    const item: LibraryItem = {
      id,
      taskCode: opts.taskCode,
      accountId: opts.accountId,
      accountLabel: opts.accountLabel,
      prompt: opts.prompt.slice(0, 500),
      kind: opts.kind,
      fileName,
      filePath,
      mime: opts.mime,
      bytes: opts.buffer.length,
      sha256: hash,
      favorite: false,
      createdAt: new Date().toISOString(),
    };
    this.store.addLibraryItem(item);
    return item;
  }

  async downloadMediaRefs(opts: {
    accountId: string;
    accountLabel: string;
    taskCode?: string;
    prompt: string;
    refs: ExtractedMediaRef[];
    sess: Session;
  }): Promise<LibraryItem[]> {
    const saved: LibraryItem[] = [];
    const seenUrls = new Set<string>();

    for (const ref of opts.refs) {
      if (!ref.url || seenUrls.has(ref.url)) continue;
      seenUrls.add(ref.url);

      try {
        let buffer: Buffer;
        let mime = ref.kind === "video" ? "video/mp4" : "image/png";

        if (ref.url.startsWith("data:")) {
          const match = ref.url.match(/^data:([^;]+);base64,(.+)$/);
          if (!match) continue;
          mime = match[1];
          buffer = Buffer.from(match[2], "base64");
        } else if (ref.url.startsWith("http://") || ref.url.startsWith("https://")) {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 30_000);
          try {
            const res = await opts.sess.fetch(ref.url, { signal: ctrl.signal });
            if (!res.ok) continue;
            mime = res.headers.get("content-type")?.split(";")[0]?.trim() || mime;
            const ab = await res.arrayBuffer();
            if (ab.byteLength > MAX_MEDIA_BYTES || ab.byteLength < 64) continue;
            buffer = Buffer.from(ab);
          } finally {
            clearTimeout(timer);
          }
        } else {
          continue;
        }

        const kind = kindFromMime(mime, ref.kind);
        const ext = extFromMime(mime, ref.url, kind);
        const item = this.saveBufferAsItem({
          accountId: opts.accountId,
          accountLabel: opts.accountLabel,
          taskCode: opts.taskCode,
          prompt: opts.prompt,
          kind,
          mime,
          ext,
          buffer,
        });
        saved.push(item);
      } catch {
        /* skip failed individual download */
      }
    }
    return saved;
  }

  toggleFavorite(itemId: string): LibraryItem | null {
    const cur = this.store.getLibraryItem(itemId);
    if (!cur) return null;
    return this.store.updateLibraryItem(itemId, { favorite: !cur.favorite });
  }

  async trashItem(itemId: string): Promise<boolean> {
    const item = this.store.getLibraryItem(itemId);
    if (!item) return false;
    if (fs.existsSync(item.filePath)) {
      await shell.trashItem(item.filePath);
    }
    return this.store.removeLibraryItem(itemId);
  }

  async openFolder(): Promise<string> {
    return shell.openPath(this.store.getLibraryDir());
  }
}
