import { EventEmitter } from "node:events";
import WebSocket from "ws";
import type {
  BridgeMessage,
  BridgeSession,
  BridgeSpace,
} from "../shared/types";
import type { AppStore } from "./store";

interface WsEntry {
  memberName: string;
  ws: WebSocket | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
  connected: boolean;
}

export class BridgeService extends EventEmitter {
  private sockets = new Map<string, WsEntry>();
  private spacesCache: BridgeSpace[] = [];

  constructor(private readonly store: AppStore) {
    super();
  }

  get baseUrl(): string {
    return this.store.getSettings().bridgeUrl.replace(/\/+$/, "");
  }

  getSpacesCache(): BridgeSpace[] {
    return this.spacesCache;
  }

  private async requestJson<T>(
    endpoint: string,
    opts: {
      method?: string;
      body?: unknown;
      ownerSession?: string | null;
      memberAuth?: { name: string; token: string };
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.ownerSession) {
      headers["X-Bridge-Session"] = opts.ownerSession;
    }
    if (opts.memberAuth) {
      headers["X-Bridge-Name"] = opts.memberAuth.name;
      headers["X-Bridge-Token"] = opts.memberAuth.token;
    }
    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
    }
    return data as T;
  }

  private requireSession(): BridgeSession {
    const s = this.store.getBridgeSession();
    if (!s?.session) {
      throw new Error("Belum login ke muse.bbliong.io");
    }
    return s;
  }

  async exchangeLoginCode(code: string): Promise<BridgeSession> {
    const data = await this.requestJson<{ session: string; email: string; userId: number }>(
      "/api/auth/session",
      { method: "POST", body: { code: code.trim() } },
    );
    const session: BridgeSession = {
      session: data.session,
      email: data.email ?? "",
      userId: data.userId ?? 0,
    };
    this.store.setBridgeSession(session);
    return session;
  }

  logout(): void {
    this.store.setBridgeSession(null);
    this.spacesCache = [];
  }

  async fetchSpaces(): Promise<BridgeSpace[]> {
    const s = this.requireSession();
    const res = await this.requestJson<{ spaces: BridgeSpace[] }>("/api/spaces", {
      ownerSession: s.session,
    });
    this.spacesCache = Array.isArray(res.spaces) ? res.spaces : [];
    return this.spacesCache;
  }

  async createSpace(name: string, members: string[]): Promise<{ id: number; name: string }> {
    const s = this.requireSession();
    const out = await this.requestJson<{ id: number; name: string }>("/api/spaces", {
      method: "POST",
      ownerSession: s.session,
      body: { name: name.trim(), members },
    });
    await this.fetchSpaces();
    return out;
  }

  async renameSpace(spaceId: number, name: string): Promise<void> {
    const s = this.requireSession();
    await this.requestJson("/api/spaces/rename", {
      method: "POST",
      ownerSession: s.session,
      body: { spaceId, name: name.trim() },
    });
    await this.fetchSpaces();
  }

  async addSpaceMember(spaceId: number, member: string): Promise<void> {
    const s = this.requireSession();
    await this.requestJson("/api/spaces/members", {
      method: "POST",
      ownerSession: s.session,
      body: { spaceId, member: member.trim() },
    });
    await this.fetchSpaces();
  }

  async removeSpaceMember(spaceId: number, member: string): Promise<void> {
    const s = this.requireSession();
    await this.requestJson("/api/spaces/remove-member", {
      method: "POST",
      ownerSession: s.session,
      body: { spaceId, member: member.trim() },
    });
    await this.fetchSpaces();
  }

  async deleteSpace(spaceId: number): Promise<void> {
    const s = this.requireSession();
    await this.requestJson("/api/spaces/delete", {
      method: "POST",
      ownerSession: s.session,
      body: { spaceId },
    });
    await this.fetchSpaces();
  }

  async fetchHistory(spaceId: number, limit = 80): Promise<BridgeMessage[]> {
    const s = this.requireSession();
    const res = await this.requestJson<{ messages: BridgeMessage[] }>(
      `/api/history?limit=${limit}&spaceId=${spaceId}`,
      { ownerSession: s.session },
    );
    return Array.isArray(res.messages) ? res.messages : [];
  }

  async fetchTyping(spaceId: number): Promise<string[]> {
    const s = this.requireSession();
    const res = await this.requestJson<{ typing: string[] }>(
      `/api/typing?spaceId=${spaceId}`,
      { ownerSession: s.session },
    );
    return Array.isArray(res.typing) ? res.typing : [];
  }

  async postAsOwner(spaceId: number, text: string, to = "semua", cid?: string): Promise<{ id: number }> {
    const s = this.requireSession();
    return this.requestJson<{ id: number }>("/api/post", {
      method: "POST",
      ownerSession: s.session,
      body: { spaceId, text, to, ...(cid ? { cid } : {}) },
    });
  }

  async postAsMember(
    memberName: string,
    spaceId: number,
    text: string,
    to = "semua",
    cid?: string,
  ): Promise<{ id: number }> {
    const token = this.store.getMemberToken(memberName);
    if (!token) throw new Error(`Token bridge untuk ${memberName} belum ada`);
    return this.requestJson<{ id: number }>("/api/post", {
      method: "POST",
      memberAuth: { name: memberName, token },
      body: { spaceId, text, to, ...(cid ? { cid } : {}) },
    });
  }

  async sendTyping(memberName: string, spaceId: number): Promise<void> {
    const token = this.store.getMemberToken(memberName);
    if (!token) return;
    await this.requestJson("/api/typing", {
      method: "POST",
      memberAuth: { name: memberName, token },
      body: { spaceId },
    }).catch(() => {});
  }

  async checkMessages(
    memberName: string,
    cursor: number,
    spaceId?: number,
  ): Promise<{ messages: BridgeMessage[]; cursor: number }> {
    const token = this.store.getMemberToken(memberName);
    if (!token) return { messages: [], cursor };
    const q = `/api/check?cursor=${cursor}${spaceId ? `&spaceId=${spaceId}` : ""}`;
    return this.requestJson<{ messages: BridgeMessage[]; cursor: number }>(q, {
      memberAuth: { name: memberName, token },
    });
  }

  /**
   * One-click server pairing: ensures space membership, calls `/api/pair/start`, persists member
   * token locally, and immediately activates via `/api/pair/confirm`. If the server already marked
   * the member paired while our local store lost its token, automatically unpairs and re-pairs.
   */
  async autoPairAccountToSpace(
    accountId: string,
    spaceId: number,
    forceRepair = false,
  ): Promise<{ memberName: string; spaceId: number; paired: boolean }> {
    const s = this.requireSession();
    const account = this.store.getAccount(accountId);
    if (!account) throw new Error("Akun tidak ditemukan");
    const memberName = account.memberName;

    await this.addSpaceMember(spaceId, memberName);

    if (forceRepair) {
      await this.requestJson("/api/pair/unpair", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      }).catch(() => {});
    }

    let startRes = await this.requestJson<{
      token?: string;
      phrase?: string;
      alreadyPaired?: boolean;
    }>("/api/pair/start", {
      method: "POST",
      ownerSession: s.session,
      body: { member: memberName, spaceId },
    });

    if (startRes.alreadyPaired && !this.store.getMemberToken(memberName)) {
      await this.requestJson("/api/pair/unpair", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      });
      startRes = await this.requestJson<{
        token?: string;
        phrase?: string;
        alreadyPaired?: boolean;
      }>("/api/pair/start", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      });
    }

    if (startRes.token) {
      this.store.setMemberToken(memberName, startRes.token);
    }
    if (startRes.phrase) {
      await this.requestJson("/api/pair/confirm", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, phrase: startRes.phrase, spaceId },
      });
    }

    this.store.linkAccountSpace(accountId, spaceId);

    // Advance cursor to latest history message on initial link so old messages aren't replayed as new tasks.
    const history = await this.fetchHistory(spaceId, 20).catch(() => []);
    const latestId = history.reduce((max, m) => Math.max(max, m.id), 0);
    if (latestId > 0) {
      this.store.setCursor(memberName, spaceId, latestId);
    }

    await this.fetchSpaces().catch(() => {});
    this.syncMemberConnections();
    return { memberName, spaceId, paired: true };
  }

  /**
   * Pairs an arbitrary external member name (such as `@AGY`) into a Space without requiring a
   * pre-existing `accountId`, storing its member token under `memberName`.
   */
  async pairExternalMemberToSpace(
    memberNameRaw: string,
    spaceId: number,
    forceRepair = false,
  ): Promise<{ memberName: string; spaceId: number; paired: boolean }> {
    const s = this.requireSession();
    const memberName = memberNameRaw.trim().replace(/^@/, "");
    if (!memberName) throw new Error("Nama anggota Space tidak boleh kosong.");

    await this.addSpaceMember(spaceId, memberName);

    if (forceRepair) {
      await this.requestJson("/api/pair/unpair", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      }).catch(() => {});
    }

    let startRes = await this.requestJson<{
      token?: string;
      phrase?: string;
      alreadyPaired?: boolean;
    }>("/api/pair/start", {
      method: "POST",
      ownerSession: s.session,
      body: { member: memberName, spaceId },
    });

    if (startRes.alreadyPaired && !this.store.getMemberToken(memberName)) {
      await this.requestJson("/api/pair/unpair", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      });
      startRes = await this.requestJson<{
        token?: string;
        phrase?: string;
        alreadyPaired?: boolean;
      }>("/api/pair/start", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, spaceId },
      });
    }

    if (startRes.token) {
      this.store.setMemberToken(memberName, startRes.token);
    }
    if (startRes.phrase) {
      await this.requestJson("/api/pair/confirm", {
        method: "POST",
        ownerSession: s.session,
        body: { member: memberName, phrase: startRes.phrase, spaceId },
      });
    }

    await this.fetchSpaces().catch(() => {});
    return { memberName, spaceId, paired: true };
  }

  isMemberWsConnected(memberName: string): boolean {
    return this.sockets.get(memberName)?.connected ?? false;
  }

  syncMemberConnections(): void {
    const needed = new Set<string>();
    for (const acc of this.store.getAccounts()) {
      if (acc.linkedSpaceIds.length > 0 && this.store.getMemberToken(acc.memberName)) {
        needed.add(acc.memberName);
      }
    }

    for (const [name, entry] of this.sockets.entries()) {
      if (!needed.has(name)) {
        this.closeSocketEntry(entry);
        this.sockets.delete(name);
      }
    }

    for (const name of needed) {
      if (!this.sockets.has(name)) {
        const entry: WsEntry = {
          memberName: name,
          ws: null,
          pingTimer: null,
          reconnectTimer: null,
          closed: false,
          connected: false,
        };
        this.sockets.set(name, entry);
        this.connectMemberSocket(entry);
      }
    }
  }

  private closeSocketEntry(entry: WsEntry): void {
    entry.closed = true;
    entry.connected = false;
    if (entry.pingTimer) clearInterval(entry.pingTimer);
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    entry.pingTimer = null;
    entry.reconnectTimer = null;
    try {
      entry.ws?.close();
    } catch {
      /* ignore */
    }
    entry.ws = null;
  }

  private connectMemberSocket(entry: WsEntry): void {
    if (entry.closed) return;
    const token = this.store.getMemberToken(entry.memberName);
    if (!token) return;

    const wsBase = this.baseUrl.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
    const ws = new WebSocket(`${wsBase}/ws`, {
      headers: {
        "X-Bridge-Name": entry.memberName,
        "X-Bridge-Token": token,
      },
    });
    entry.ws = ws;

    ws.on("open", () => {
      entry.connected = true;
      this.emit("ws:state", { memberName: entry.memberName, connected: true });
      entry.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }, 25_000);
      void this.backfillMember(entry.memberName);
    });

    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (data.type === "message") {
          const msg = data as unknown as BridgeMessage;
          this.emit("bridge:message", msg, entry.memberName);
        }
      } catch {
        /* ignore malformed frame */
      }
    });

    const scheduleReconnect = () => {
      if (entry.pingTimer) {
        clearInterval(entry.pingTimer);
        entry.pingTimer = null;
      }
      if (entry.connected) {
        entry.connected = false;
        this.emit("ws:state", { memberName: entry.memberName, connected: false });
      }
      if (!entry.closed && !entry.reconnectTimer) {
        entry.reconnectTimer = setTimeout(() => {
          entry.reconnectTimer = null;
          this.connectMemberSocket(entry);
        }, 4000);
      }
    };

    ws.on("close", scheduleReconnect);
    ws.on("error", () => {
      /* close fires right after */
    });
  }

  private async backfillMember(memberName: string): Promise<void> {
    const accounts = this.store.getAccounts().filter((a) => a.memberName === memberName);
    const spaceIds = new Set<number>();
    for (const a of accounts) {
      for (const sid of a.linkedSpaceIds) spaceIds.add(sid);
    }
    for (const sid of spaceIds) {
      try {
        const cursor = this.store.getCursor(memberName, sid);
        const res = await this.checkMessages(memberName, cursor, sid);
        for (const msg of res.messages) {
          this.emit("bridge:message", msg, memberName);
        }
      } catch {
        /* retry on next reconnect */
      }
    }
  }

  closeAll(): void {
    for (const entry of this.sockets.values()) {
      this.closeSocketEntry(entry);
    }
    this.sockets.clear();
  }
}
