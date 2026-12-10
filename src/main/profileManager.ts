import { defaultEmployeeProfile } from "../shared/features";
import { createZip, extractZip } from "../shared/zip";
import type { EmployeeProfileFiles, ProfileSnapshot } from "../shared/types";
import type { AppStore } from "./store";

export class ProfileManager {
  constructor(private readonly store: AppStore) {}

  getProfile(accountId: string): EmployeeProfileFiles {
    return this.store.getEmployeeProfile(accountId);
  }

  saveProfile(
    accountId: string,
    files: EmployeeProfileFiles,
    snapshotLabel = "Simpan perubahan",
  ): { files: EmployeeProfileFiles; snapshot: ProfileSnapshot } {
    const previous = this.store.getEmployeeProfile(accountId);
    const snapshot = this.store.addProfileSnapshot(accountId, snapshotLabel, previous);
    const normalized: EmployeeProfileFiles = {
      identity: String(files.identity ?? ""),
      soul: String(files.soul ?? ""),
      memory: String(files.memory ?? ""),
      skills: String(files.skills ?? ""),
    };
    this.store.setEmployeeProfile(accountId, normalized);
    return { files: normalized, snapshot };
  }

  listSnapshots(accountId: string): ProfileSnapshot[] {
    return this.store.getProfileSnapshots(accountId);
  }

  createManualSnapshot(accountId: string, label = "Backup manual"): ProfileSnapshot {
    const current = this.store.getEmployeeProfile(accountId);
    return this.store.addProfileSnapshot(accountId, label, current);
  }

  restoreSnapshot(accountId: string, snapshotId: string): EmployeeProfileFiles {
    const list = this.store.getProfileSnapshots(accountId);
    const snap = list.find((s) => s.id === snapshotId);
    if (!snap) throw new Error("Snapshot tidak ditemukan.");
    const current = this.store.getEmployeeProfile(accountId);
    this.store.addProfileSnapshot(accountId, `Sebelum restore (${snap.label})`, current);
    this.store.setEmployeeProfile(accountId, { ...snap.files });
    return snap.files;
  }

  exportProfileZip(accountId: string): Buffer {
    const acc = this.store.getAccount(accountId);
    if (!acc) throw new Error("Akun tidak ditemukan.");
    const files = this.store.getEmployeeProfile(accountId);
    const meta = JSON.stringify(
      {
        label: acc.label,
        role: acc.role,
        memberName: acc.memberName,
        exportedAt: new Date().toISOString(),
      },
      null,
      2,
    );
    return createZip([
      { name: "IDENTITY.md", data: files.identity },
      { name: "SOUL.md", data: files.soul },
      { name: "MEMORY.md", data: files.memory },
      { name: "SKILLS.md", data: files.skills },
      { name: "meta.json", data: meta },
    ]);
  }

  importProfileZip(accountId: string, zipBuf: Buffer): EmployeeProfileFiles {
    const acc = this.store.getAccount(accountId);
    if (!acc) throw new Error("Akun tidak ditemukan.");
    const entries = extractZip(zipBuf);
    const findEntry = (target: string): string | null => {
      const key = Object.keys(entries).find(
        (k) => k.toLowerCase() === target.toLowerCase() || k.toLowerCase().endsWith(`/${target.toLowerCase()}`),
      );
      return key ? entries[key].toString("utf8") : null;
    };

    const current = this.store.getEmployeeProfile(accountId);
    const next: EmployeeProfileFiles = {
      identity: findEntry("IDENTITY.md") ?? current.identity,
      soul: findEntry("SOUL.md") ?? current.soul,
      memory: findEntry("MEMORY.md") ?? current.memory,
      skills: findEntry("SKILLS.md") ?? current.skills,
    };
    this.store.addProfileSnapshot(accountId, "Sebelum import ZIP", current);
    this.store.setEmployeeProfile(accountId, next);
    return next;
  }

  swapProfile(
    fromAccountId: string,
    toAccountId: string,
    mode: "copy" | "move",
  ): { from: EmployeeProfileFiles; to: EmployeeProfileFiles } {
    if (fromAccountId === toAccountId) {
      throw new Error("Akun asal dan tujuan tidak boleh sama.");
    }
    const fromAcc = this.store.getAccount(fromAccountId);
    const toAcc = this.store.getAccount(toAccountId);
    if (!fromAcc || !toAcc) throw new Error("Akun asal atau tujuan tidak ditemukan.");

    const fromFiles = this.store.getEmployeeProfile(fromAccountId);
    const toCurrent = this.store.getEmployeeProfile(toAccountId);
    this.store.addProfileSnapshot(toAccountId, `Backup sebelum swap dari ${fromAcc.label}`, toCurrent);

    const copied: EmployeeProfileFiles = { ...fromFiles };
    this.store.setEmployeeProfile(toAccountId, copied);

    let afterFrom = fromFiles;
    if (mode === "move") {
      this.store.addProfileSnapshot(fromAccountId, `Backup sebelum pindah ke ${toAcc.label}`, fromFiles);
      afterFrom = defaultEmployeeProfile(fromAcc.label, fromAcc.role);
      this.store.setEmployeeProfile(fromAccountId, afterFrom);
    }

    return { from: afterFrom, to: copied };
  }
}
