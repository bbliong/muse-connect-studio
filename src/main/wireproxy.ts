import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Session } from "electron";
import { hasPlaceholderKeys, parseWireproxySocksPort } from "../shared/routing";
import type {
  IpCheckResult,
  VpnPoolStatus,
  VpnRuntimeStatus,
  VpnStatusInfo,
} from "../shared/types";
import type { AppStore } from "./store";

interface ProfileRuntime {
  child: ChildProcess | null;
  status: VpnRuntimeStatus;
  errorMsg: string | null;
  logBuf: string;
  noRespawn: boolean;
  respawnTimer: ReturnType<typeof setTimeout> | null;
  lastIp: IpCheckResult | null;
  startPromise: Promise<VpnStatusInfo> | null;
}

export class WireproxyManager {
  private runtimes = new Map<string, ProfileRuntime>();

  constructor(
    private readonly appRootDir: string,
    private readonly store: AppStore,
    private readonly onStatusChange: (status: VpnStatusInfo) => void,
    private readonly onPoolChange?: (pool: VpnPoolStatus) => void,
  ) {}

  private binaryPath(): string {
    const name =
      process.platform === "win32"
        ? "wireproxy.exe"
        : process.platform === "darwin"
          ? "wireproxy-mac"
          : "wireproxy-linux";
    if (/app\.asar([/\\]|$)/i.test(this.appRootDir)) {
      const unpacked = path.join(
        this.appRootDir.replace(/app\.asar/i, "app.asar.unpacked"),
        "bin",
        name,
      );
      if (fs.existsSync(unpacked)) return unpacked;
    }
    return path.join(this.appRootDir, "bin", name);
  }

  private getRuntime(profileId: string): ProfileRuntime {
    let rt = this.runtimes.get(profileId);
    if (!rt) {
      rt = {
        child: null,
        status: "stopped",
        errorMsg: null,
        logBuf: "",
        noRespawn: false,
        respawnTimer: null,
        lastIp: null,
        startPromise: null,
      };
      this.runtimes.set(profileId, rt);
    }
    return rt;
  }

  private appendLog(rt: ProfileRuntime, text: string): void {
    rt.logBuf = (rt.logBuf + text).slice(-4000);
  }

  getProfileStatus(profileId = "default"): VpnStatusInfo {
    const profile = this.store.getVpnProfile(profileId);
    const rt = this.getRuntime(profileId);
    const conf = profile?.conf ?? (profileId === "default" ? this.store.readWireproxyConf() : "");
    const { host, port } = parseWireproxySocksPort(conf);
    const settings = this.store.getSettings();
    const enabled = profile ? profile.enabled : settings.vpn.enabled;

    return {
      profileId,
      profileName: profile?.name ?? "Default WireGuard",
      status: rt.status,
      enabled,
      bypassBridge: settings.vpn.bypassBridge,
      socksHost: host,
      socksPort: port,
      hasPlaceholder: hasPlaceholderKeys(conf),
      binaryPresent: fs.existsSync(this.binaryPath()),
      error: rt.errorMsg,
      log: rt.logBuf,
      lastIp: rt.lastIp,
    };
  }

  getStatus(): VpnStatusInfo {
    return this.getProfileStatus("default");
  }

  getPoolStatus(): VpnPoolStatus {
    const profiles: Record<string, VpnStatusInfo> = {};
    for (const p of this.store.getVpnProfiles()) {
      profiles[p.id] = this.getProfileStatus(p.id);
    }
    return {
      defaultProfileId: "default",
      profiles,
    };
  }

  private emit(profileId: string): void {
    if (profileId === "default") {
      this.onStatusChange(this.getProfileStatus("default"));
    }
    this.onPoolChange?.(this.getPoolStatus());
  }

  private waitForTcpReady(
    rt: ProfileRuntime,
    host: string,
    port: number,
    timeoutMs = 5500,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const probe = () => {
        if (!rt.child || rt.noRespawn) {
          resolve(false);
          return;
        }
        const sock = net.createConnection({ host, port });
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          sock.destroy();
          if (ok) {
            resolve(true);
          } else if (Date.now() >= deadline) {
            resolve(false);
          } else {
            setTimeout(probe, 150);
          }
        };
        sock.setTimeout(500);
        sock.once("connect", () => finish(true));
        sock.once("timeout", () => finish(false));
        sock.once("error", () => finish(false));
      };
      probe();
    });
  }

  async start(): Promise<VpnStatusInfo> {
    return this.startProfile("default");
  }

  async startAllEnabled(): Promise<void> {
    const enabled = this.store.getVpnProfiles().filter((p) => p.enabled);
    await Promise.all(enabled.map((p) => this.startProfile(p.id)));
  }

  async startProfile(profileId: string): Promise<VpnStatusInfo> {
    const rt = this.getRuntime(profileId);
    if (rt.startPromise) return rt.startPromise;
    rt.startPromise = this.startInternal(profileId, rt).finally(() => {
      rt.startPromise = null;
    });
    return rt.startPromise;
  }

  private async startInternal(profileId: string, rt: ProfileRuntime): Promise<VpnStatusInfo> {
    if (rt.respawnTimer) {
      clearTimeout(rt.respawnTimer);
      rt.respawnTimer = null;
    }

    const profile = this.store.getVpnProfile(profileId);
    const enabled = profile ? profile.enabled : this.store.getSettings().vpn.enabled;
    if (!enabled) {
      this.stopProcessOnly(rt);
      rt.status = "stopped";
      rt.errorMsg = null;
      this.emit(profileId);
      return this.getProfileStatus(profileId);
    }

    const bin = this.binaryPath();
    if (!fs.existsSync(bin)) {
      rt.status = "error";
      rt.errorMsg = `Binary wireproxy tidak ditemukan di ${bin}`;
      this.emit(profileId);
      return this.getProfileStatus(profileId);
    }

    const conf = profile?.conf ?? this.store.readWireproxyConf();
    if (!conf.trim()) {
      rt.status = "needs_config";
      rt.errorMsg = "Konfigurasi wireproxy.conf kosong.";
      this.emit(profileId);
      return this.getProfileStatus(profileId);
    }

    if (hasPlaceholderKeys(conf)) {
      this.stopProcessOnly(rt);
      rt.status = "needs_config";
      rt.errorMsg =
        "PrivateKey / PreSharedKey masih placeholder. Isi konfigurasi WireGuard di Pengaturan.";
      this.emit(profileId);
      return this.getProfileStatus(profileId);
    }

    this.stopProcessOnly(rt);
    rt.noRespawn = false;
    rt.status = "starting";
    rt.errorMsg = null;
    this.emit(profileId);

    const confPath = this.store.getVpnProfileConfPath(profileId);
    const { host, port } = parseWireproxySocksPort(conf);

    try {
      const child = spawn(bin, ["-c", confPath], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      rt.child = child;
      child.stdout?.on("data", (d: Buffer) => this.appendLog(rt, d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => this.appendLog(rt, d.toString("utf8")));

      child.on("exit", (code) => {
        const isCurrent = rt.child === child;
        if (isCurrent) {
          rt.child = null;
        }
        this.appendLog(rt, `\n[wireproxy:${profileId}] exited with code ${String(code)}\n`);
        // Ignore stale exit events from an older child process that was already replaced/stopped.
        if (!isCurrent) return;
        const curProfile = this.store.getVpnProfile(profileId);
        const stillEnabled = curProfile ? curProfile.enabled : this.store.getSettings().vpn.enabled;
        if (!rt.noRespawn && stillEnabled) {
          rt.status = "error";
          rt.errorMsg = `wireproxy berhenti (code ${String(code)}), mencoba ulang...`;
          this.emit(profileId);
          rt.respawnTimer = setTimeout(() => {
            void this.startProfile(profileId);
          }, 2500);
        } else {
          rt.status = "stopped";
          this.emit(profileId);
        }
      });

      child.on("error", (err) => {
        if (rt.child !== child) return;
        rt.status = "error";
        rt.errorMsg = err.message;
        this.appendLog(rt, `\n[wireproxy:${profileId}] spawn error: ${err.message}\n`);
        this.emit(profileId);
      });

      const ready = await this.waitForTcpReady(rt, host, port, 5500);
      if (ready && rt.child === child) {
        rt.status = "running";
        rt.errorMsg = null;
      } else if (rt.child === child) {
        rt.status = "error";
        rt.errorMsg = `Port SOCKS5 ${host}:${port} belum merespons dalam 5,5 detik.`;
      }
    } catch (err) {
      rt.status = "error";
      rt.errorMsg = (err as Error).message;
    }

    this.emit(profileId);
    return this.getProfileStatus(profileId);
  }

  private stopProcessOnly(rt: ProfileRuntime): void {
    rt.noRespawn = true;
    if (rt.respawnTimer) {
      clearTimeout(rt.respawnTimer);
      rt.respawnTimer = null;
    }
    const old = rt.child;
    rt.child = null;
    if (old) {
      try {
        old.kill();
      } catch {
        /* ignore */
      }
    }
  }

  stop(): VpnStatusInfo {
    return this.stopProfile("default");
  }

  stopProfile(profileId: string): VpnStatusInfo {
    const rt = this.getRuntime(profileId);
    this.stopProcessOnly(rt);
    rt.status = "stopped";
    rt.errorMsg = null;
    this.emit(profileId);
    return this.getProfileStatus(profileId);
  }

  stopAll(): void {
    for (const profileId of this.runtimes.keys()) {
      this.stopProfile(profileId);
    }
  }

  async restart(): Promise<VpnStatusInfo> {
    return this.restartProfile("default");
  }

  async restartProfile(profileId: string): Promise<VpnStatusInfo> {
    const rt = this.getRuntime(profileId);
    this.stopProcessOnly(rt);
    return this.startProfile(profileId);
  }

  proxyConfigForSession(): Electron.ProxyConfig {
    return this.proxyConfigForProfile("default");
  }

  /**
   * Builds Electron proxy configuration for a given profile id (`"direct"`, `"default"`, or custom).
   * When a WireGuard profile is enabled but not running, blocks direct leaks via a closed port.
   */
  proxyConfigForProfile(profileId: string | undefined): Electron.ProxyConfig {
    const pid = profileId || "default";
    if (pid === "direct") {
      return { mode: "direct" };
    }
    const settings = this.store.getSettings();
    const profile = this.store.getVpnProfile(pid) ?? this.store.getVpnProfile("default");
    const effectivePid = profile?.id ?? "default";
    const enabled = profile ? profile.enabled : settings.vpn.enabled;
    if (!enabled) {
      return { mode: "direct" };
    }

    const rt = this.getRuntime(effectivePid);
    const bypass = settings.vpn.bypassBridge
      ? "127.0.0.1;localhost;muse.bbliong.io"
      : "127.0.0.1;localhost";

    if (rt.status !== "running") {
      return {
        proxyRules: "socks5://127.0.0.1:1",
        proxyBypassRules: bypass,
      };
    }

    const conf = profile?.conf ?? this.store.readWireproxyConf();
    const { host, port } = parseWireproxySocksPort(conf);
    return {
      proxyRules: `socks5://${host}:${port}`,
      proxyBypassRules: bypass,
    };
  }

  async applyToSession(sess: Session, profileId = "default"): Promise<void> {
    try {
      await sess.setProxy(this.proxyConfigForProfile(profileId));
    } catch {
      /* session might be destroyed on shutdown */
    }
  }

  async checkExitIp(sess: Session, profileId = "default"): Promise<IpCheckResult> {
    const rt = this.getRuntime(profileId);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const res = await sess.fetch("https://ipinfo.io/json", { signal: ctrl.signal });
      if (!res.ok) {
        const fail: IpCheckResult = {
          ok: false,
          error: `HTTP ${res.status}`,
          checkedAt: new Date().toISOString(),
        };
        rt.lastIp = fail;
        this.emit(profileId);
        return fail;
      }
      const data = (await res.json()) as Record<string, unknown>;
      const result: IpCheckResult = {
        ok: true,
        ip: typeof data.ip === "string" ? data.ip : null,
        city: typeof data.city === "string" ? data.city : "",
        country: typeof data.country === "string" ? data.country : "",
        org: typeof data.org === "string" ? data.org : "",
        checkedAt: new Date().toISOString(),
      };
      rt.lastIp = result;
      this.emit(profileId);
      return result;
    } catch (err) {
      const fail: IpCheckResult = {
        ok: false,
        error: (err as Error).message,
        checkedAt: new Date().toISOString(),
      };
      rt.lastIp = fail;
      this.emit(profileId);
      return fail;
    } finally {
      clearTimeout(timer);
    }
  }
}
