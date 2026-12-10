import crypto from "node:crypto";
import path from "node:path";
import { BrowserWindow, WebContentsView, ipcMain, session, type Rectangle, type Session } from "electron";
import { isSpecificMuseThreadUrl, normalizeThreadUrl } from "../shared/routing";
import type { DomInspectResult, ExtractedMediaRef, SelectorConfig } from "../shared/types";
import type { AppStore } from "./store";
import type { WireproxyManager } from "./wireproxy";

export class NeedsHumanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NeedsHumanError";
  }
}

interface PendingCmd {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ViewRecord {
  accountId: string;
  view: WebContentsView;
  sess: Session;
  pageLoaded: boolean;
  pageUrl: string | null;
}

export class AccountViewManager {
  private views = new Map<string, ViewRecord>();
  private pending = new Map<string, PendingCmd>();
  private mainWin: BrowserWindow | null = null;
  private activeAccountId: string | null = null;
  private activeBounds: Rectangle | null = null;
  private readonly chatPreloadPath: string;

  constructor(
    appRootDir: string,
    private readonly store: AppStore,
    private readonly wireproxy: WireproxyManager,
    private readonly onPageMeta: (
      accountId: string,
      meta: {
        pageLoaded: boolean;
        pageUrl: string | null;
        name?: string | null;
        email?: string | null;
      },
    ) => void,
  ) {
    this.chatPreloadPath = path.join(appRootDir, "dist", "preload", "chat-preload.cjs");
    ipcMain.on(
      "chat:resp",
      (_event, resp: { reqId: string; ok: boolean; data?: unknown; error?: string }) => {
        const p = this.pending.get(resp.reqId);
        if (!p) return;
        this.pending.delete(resp.reqId);
        clearTimeout(p.timer);
        if (resp.ok) {
          p.resolve(resp.data);
        } else {
          p.reject(new Error(resp.error || "Chat preload command failed"));
        }
      },
    );
  }

  attachMainWindow(win: BrowserWindow): void {
    this.mainWin = win;
  }

  hasView(accountId: string): boolean {
    return this.views.has(accountId);
  }

  getPageStatus(accountId: string): { pageLoaded: boolean; pageUrl: string | null } {
    const rec = this.views.get(accountId);
    return {
      pageLoaded: rec?.pageLoaded ?? false,
      pageUrl: rec?.pageUrl ?? null,
    };
  }

  getSessionForAccount(accountId: string): Session {
    return session.fromPartition(`persist:muse-${accountId}`);
  }

  private profileIdForAccount(accountId: string): string {
    return this.store.getAccount(accountId)?.vpnProfileId || "default";
  }

  async refreshAllProxies(): Promise<void> {
    await this.wireproxy.applyToSession(session.defaultSession, "default");
    for (const [accountId, rec] of this.views.entries()) {
      await this.wireproxy.applyToSession(rec.sess, this.profileIdForAccount(accountId));
    }
  }

  async setAccountVpnProfile(accountId: string, profileId: string): Promise<void> {
    this.store.updateAccount(accountId, { vpnProfileId: profileId });
    const sess = this.getSessionForAccount(accountId);
    await this.wireproxy.applyToSession(sess, profileId);
    const rec = this.views.get(accountId);
    if (rec && !rec.view.webContents.isDestroyed()) {
      rec.view.webContents.reload();
    }
  }

  async ensureView(accountId: string): Promise<ViewRecord> {
    const existing = this.views.get(accountId);
    if (existing && !existing.view.webContents.isDestroyed()) {
      return existing;
    }

    const sess = this.getSessionForAccount(accountId);
    await this.wireproxy.applyToSession(sess, this.profileIdForAccount(accountId));

    const view = new WebContentsView({
      webPreferences: {
        session: sess,
        preload: this.chatPreloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });

    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(() => ({
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 920,
        height: 720,
        autoHideMenuBar: true,
        webPreferences: {
          session: sess,
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
    }));

    const rec: ViewRecord = {
      accountId,
      view,
      sess,
      pageLoaded: false,
      pageUrl: null,
    };
    this.views.set(accountId, rec);

    wc.on("did-finish-load", () => {
      rec.pageLoaded = true;
      rec.pageUrl = wc.getURL();
      this.onPageMeta(accountId, { pageLoaded: true, pageUrl: rec.pageUrl });
      void this.probeIdentity(accountId);
    });

    wc.on("did-navigate", (_e, url) => {
      rec.pageUrl = url;
      this.onPageMeta(accountId, { pageLoaded: rec.pageLoaded, pageUrl: url });
    });

    wc.on("did-navigate-in-page", (_e, url) => {
      rec.pageUrl = url;
      this.onPageMeta(accountId, { pageLoaded: rec.pageLoaded, pageUrl: url });
    });

    wc.on("render-process-gone", () => {
      rec.pageLoaded = false;
      this.onPageMeta(accountId, { pageLoaded: false, pageUrl: rec.pageUrl });
    });

    this.syncWindowLayout();
    await Promise.race([
      wc.loadURL("https://muse.ai"),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("Timeout memuat https://muse.ai (25 detik)")), 25_000),
      ),
    ]);
    this.syncWindowLayout();
    return rec;
  }

  async destroyView(accountId: string): Promise<void> {
    const rec = this.views.get(accountId);
    if (!rec) return;
    if (this.mainWin && !this.mainWin.isDestroyed()) {
      try {
        this.mainWin.contentView.removeChildView(rec.view);
      } catch {
        /* ignore */
      }
    }
    if (!rec.view.webContents.isDestroyed()) {
      rec.view.webContents.close();
    }
    this.views.delete(accountId);
    this.onPageMeta(accountId, { pageLoaded: false, pageUrl: null });
  }

  async reloadView(accountId: string): Promise<void> {
    const rec = await this.ensureView(accountId);
    await this.wireproxy.applyToSession(rec.sess, this.profileIdForAccount(accountId));
    rec.view.webContents.reload();
  }

  async navigateView(accountId: string, url: string): Promise<void> {
    const rec = await this.ensureView(accountId);
    await this.wireproxy.applyToSession(rec.sess, this.profileIdForAccount(accountId));
    await rec.view.webContents.loadURL(url);
  }

  getCurrentUrl(accountId: string): string | null {
    const rec = this.views.get(accountId);
    if (!rec || rec.view.webContents.isDestroyed()) return null;
    return rec.view.webContents.getURL() || rec.pageUrl;
  }

  async ensureThreadForSpace(
    accountId: string,
    opts: { savedUrl: string | null; otherSavedUrls: string[] },
  ): Promise<void> {
    const rec = await this.ensureView(accountId);
    const wc = rec.view.webContents;
    const cur = wc.getURL() || rec.pageUrl || "";

    if (opts.savedUrl) {
      if (normalizeThreadUrl(cur) === normalizeThreadUrl(opts.savedUrl)) {
        return;
      }
      await this.wireproxy.applyToSession(rec.sess, this.profileIdForAccount(accountId));
      await Promise.race([
        wc.loadURL(opts.savedUrl),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error(`Timeout membuka sidechat Space (${opts.savedUrl})`)), 20_000),
        ),
      ]);
      await new Promise((r) => setTimeout(r, 500));
      return;
    }

    const belongsToOtherSpace = opts.otherSavedUrls.some(
      (u) => normalizeThreadUrl(u) === normalizeThreadUrl(cur),
    );
    if (belongsToOtherSpace || isSpecificMuseThreadUrl(cur)) {
      let switched = false;
      try {
        const res = await this.sendCmd<{ clicked: boolean; hrefBefore: string; hrefAfter: string }>(
          accountId,
          "new-chat",
          null,
          5000,
        );
        if (res.clicked && normalizeThreadUrl(res.hrefAfter) !== normalizeThreadUrl(cur)) {
          switched = true;
        }
      } catch {
        /* fallback to home URL below */
      }
      if (!switched) {
        await this.wireproxy.applyToSession(rec.sess, this.profileIdForAccount(accountId));
        await Promise.race([
          wc.loadURL("https://muse.ai"),
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error("Timeout membuka New Chat muse.ai (20 detik)")), 20_000),
          ),
        ]);
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  setLayout(accountId: string | null, bounds: Rectangle | null): void {
    this.activeAccountId = accountId;
    this.activeBounds = bounds;
    this.syncWindowLayout();
  }

  private syncWindowLayout(): void {
    if (!this.mainWin || this.mainWin.isDestroyed()) return;
    const cv = this.mainWin.contentView;

    // Keep every live WebContentsView mounted on contentView (offscreen when inactive) so Chromium
    // never pauses React rendering, getBoundingClientRect(), or MutationObserver in background tabs.
    for (const [id, rec] of this.views.entries()) {
      if (rec.view.webContents.isDestroyed()) continue;
      if (!cv.children.includes(rec.view)) {
        cv.addChildView(rec.view);
      }
      if (id === this.activeAccountId && this.activeBounds) {
        rec.view.setBounds({
          x: Math.round(this.activeBounds.x),
          y: Math.round(this.activeBounds.y),
          width: Math.max(100, Math.round(this.activeBounds.width)),
          height: Math.max(100, Math.round(this.activeBounds.height)),
        });
      } else {
        rec.view.setBounds({ x: -12000, y: 0, width: 1080, height: 760 });
      }
    }
    if ((!this.activeAccountId || !this.activeBounds) && this.mainWin.isFocused()) {
      this.mainWin.webContents.focus();
    }
  }

  private sendCmd<T>(
    accountId: string,
    action: string,
    payload: unknown,
    timeoutMs = 15_000,
  ): Promise<T> {
    const rec = this.views.get(accountId);
    if (!rec || rec.view.webContents.isDestroyed()) {
      return Promise.reject(new Error("Tab browser belum dibuka"));
    }
    const reqId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`Timeout preload command: ${action}`));
      }, timeoutMs);
      this.pending.set(reqId, {
        resolve: (d) => resolve(d as T),
        reject,
        timer,
      });
      rec.view.webContents.send("chat:cmd", { reqId, action, payload });
    });
  }

  private async probeIdentity(accountId: string): Promise<void> {
    try {
      const id = await this.sendCmd<{ name: string | null; email: string | null } | null>(
        accountId,
        "identity",
        null,
        8000,
      );
      if (id && (id.name || id.email)) {
        this.store.updateAccount(accountId, {
          detectedName: id.name,
          detectedEmail: id.email,
        });
        this.onPageMeta(accountId, {
          pageLoaded: true,
          pageUrl: this.views.get(accountId)?.pageUrl ?? null,
          name: id.name,
          email: id.email,
        });
      }
    } catch {
      /* optional probe */
    }
  }

  async inspectDom(accountId: string): Promise<DomInspectResult> {
    await this.ensureView(accountId);
    const selectors = this.store.getSettings().selectors;
    return this.sendCmd<DomInspectResult>(accountId, "inspect", selectors, 10_000);
  }

  async scanTabMedia(accountId: string): Promise<ExtractedMediaRef[]> {
    await this.ensureView(accountId);
    return this.sendCmd<ExtractedMediaRef[]>(accountId, "scan-media", null, 10_000);
  }

  async sendPromptAndWait(
    accountId: string,
    prompt: string,
    opts: {
      selectors: SelectorConfig;
      settleMs: number;
      streamTimeoutMs: number;
      onStreaming?: () => void;
    },
  ): Promise<{ text: string; mediaUrls: ExtractedMediaRef[]; sess: Session; finalUrl: string }> {
    const rec = await this.ensureView(accountId);
    const wc = rec.view.webContents;

    const prep = await this.sendCmd<{
      needsHuman: boolean;
      reason?: string;
      baselineCount: number;
      baselineText: string;
      baselineContainerText?: string;
      baselineMediaUrls?: string[];
      inputStillHasText?: boolean;
    }>(accountId, "prepare-and-send", { selectors: opts.selectors, prompt }, 22_000);

    if (prep.needsHuman) {
      throw new NeedsHumanError(prep.reason || "Membutuhkan intervensi manual di tab Muse.");
    }

    if (prep.inputStillHasText) {
      // Fallback only if DOM input/submit did not clear the composer.
      await Promise.race([
        (async () => {
          const lines = prompt.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].length > 0) {
              await wc.insertText(lines[i]);
            }
            if (i < lines.length - 1) {
              wc.sendInputEvent({ type: "keyDown", keyCode: "Return", modifiers: ["shift"] });
              wc.sendInputEvent({ type: "keyUp", keyCode: "Return", modifiers: ["shift"] });
            }
          }
          await new Promise((r) => setTimeout(r, 120));
          wc.sendInputEvent({ type: "keyDown", keyCode: "Return" });
          wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
        })(),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
      setTimeout(() => {
        void this.sendCmd(accountId, "click-send", opts.selectors, 3000).catch(() => {});
      }, 350);
    }

    opts.onStreaming?.();

    try {
      const result = await this.sendCmd<{ text: string; mediaUrls?: ExtractedMediaRef[] }>(
        accountId,
        "observe-reply",
        {
          selectors: opts.selectors,
          baselineCount: prep.baselineCount,
          baselineText: prep.baselineText,
          baselineContainerText: prep.baselineContainerText ?? "",
          baselineMediaUrls: prep.baselineMediaUrls ?? [],
          sentPrompt: prompt,
          settleMs: opts.settleMs,
          timeoutMs: opts.streamTimeoutMs,
        },
        opts.streamTimeoutMs + 5000,
      );
      const text = (result?.text ?? "").trim();
      const mediaUrls = Array.isArray(result?.mediaUrls) ? result.mediaUrls : [];
      if (!text && mediaUrls.length === 0) {
        throw new NeedsHumanError("Balasan dari tab Muse kosong.");
      }
      const finalUrl = !wc.isDestroyed() ? wc.getURL() || rec.pageUrl || "" : rec.pageUrl || "";
      return {
        text: text || `[Media: ${mediaUrls.length} file]`,
        mediaUrls,
        sess: rec.sess,
        finalUrl,
      };
    } catch (err) {
      const msg = (err as Error).message || String(err);
      if (msg.includes("NEEDS_HUMAN:")) {
        throw new NeedsHumanError(msg.replace("NEEDS_HUMAN:", "").trim());
      }
      throw err;
    }
  }
}
