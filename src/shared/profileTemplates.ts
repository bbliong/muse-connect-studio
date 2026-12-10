import type { EmployeeProfileFiles, SharedDriveSettings } from "./types";

export function defaultEmployeeProfile(label: string, role: string): EmployeeProfileFiles {
  return {
    identity: `# IDENTITY\nNama: ${label}\nPeran: ${role}\n`,
    soul: `# SOUL\n- Jawab ringkas, akurat, dan langsung ke inti.\n- Jangan mengarang fakta yang tidak diketahui.\n`,
    memory: `# MEMORY\n- Catatan penting tentang preferensi pengguna dan konteks proyek.\n`,
    skills: `# SKILLS\n- Gunakan keahlian peran "${role}" pada setiap tugas.\n- **Bridge Space:** Terhubung otomatis lewat Muse Connect Studio (tak perlu pasang bridge di VM). Balas pesan \`[Space #...]\` langsung seperti biasa; oper giliran via \`[HANDOFF to=@Nama]...[/HANDOFF]\`.\n`,
  };
}

export function composeProfilePrompt(files: EmployeeProfileFiles, userPrompt: string): string {
  const sections: string[] = [];
  if (files.identity.trim()) sections.push(`[IDENTITY]\n${files.identity.trim()}`);
  if (files.soul.trim()) sections.push(`[SOUL]\n${files.soul.trim()}`);
  if (files.memory.trim()) sections.push(`[MEMORY]\n${files.memory.trim()}`);
  if (files.skills.trim()) sections.push(`[SKILLS]\n${files.skills.trim()}`);
  if (sections.length === 0) return userPrompt;
  return `${sections.join("\n\n")}\n\n[TUGAS]\n${userPrompt}`;
}

export function buildSyncProfilePrompt(files: EmployeeProfileFiles): string {
  const instruction = [
    "Simpan seluruh isi [IDENTITY], [SOUL], [MEMORY], dan [SKILLS] di atas ke file profil / memori permanen di workspace VM-mu agar selalu kamu terapkan pada setiap percakapan, tugas Kanban, dan pesan [Space #...] ke depan tanpa perlu disuntikkan ulang di tiap pesan.",
    "Setelah selesai menyimpan ke memori/file workspace-mu, balas singkat dalam 2–3 kalimat konfirmasi: sebutkan nama, peranmu, dan bahwa profil + aturan Bridge Space sudah aktif.",
  ].join("\n");
  return composeProfilePrompt(files, instruction);
}

export function buildSharedDriveMemorySection(drive: SharedDriveSettings): string {
  const label = drive.label.trim() || "Shared Drive";
  const localPath = drive.localPath.trim() || "(belum diatur)";
  const colabPath = drive.colabPath.trim() || `/content/drive/MyDrive/${label}`;
  const shareUrl = drive.shareUrl.trim();
  const subfolders = (drive.subfolders || []).filter((s) => s.name.trim());
  const owners = [...new Set(subfolders.map((s) => s.ownerHandle.trim()).filter(Boolean))];

  const lines = [
    `## Shared Google Drive Studio (\`${label}\`)`,
    `- **Folder Pusat:** \`${label}\`${owners.length > 0 ? ` (dibagikan ke ${owners.map((o) => `\`@${o}\``).join(", ")})` : ""}.`,
    `- **Path Windows (AGY & Blender):** \`${localPath.endsWith("\\") ? localPath : `${localPath}\\`}\``,
    `- **Path Google Colab:** \`${colabPath.endsWith("/") ? colabPath : `${colabPath}/`}\` *(mount \`drive.mount('/content/drive')\` + Add shortcut to Drive)*.`,
  ];
  if (shareUrl) {
    lines.push(`- **Link Drive:** ${shareUrl}`);
  }
  if (subfolders.length > 0) {
    lines.push("- **Pembagian Subfolder:**");
    for (const sub of subfolders) {
      const pic = sub.ownerHandle.trim() ? ` (\`@${sub.ownerHandle.trim()}\`)` : "";
      const desc = sub.purpose.trim() || "Aset proyek";
      lines.push(`  - \`${sub.name.trim()}/\` — ${desc}${pic}`);
    }
  }
  lines.push(
    "- **Alur Penyimpanan:** `@AGY` (dan Colab) menulis/menyimpan file langsung ke folder Drive di atas (otomatis sinkron ke semua akun). Karyawan Muse cukup menyerahkan materi/prompt/aset via Space, Kanban, atau Library agar `@AGY` menyimpannya ke subfolder yang sesuai.",
  );
  return lines.join("\n");
}

export function upsertSharedDriveSectionInMemory(
  currentMemory: string,
  drive: SharedDriveSettings,
): string {
  const section = buildSharedDriveMemorySection(drive);
  const existingRe = /^## Shared Google Drive Studio[^\r\n]*[\s\S]*?(?=\r?\n## |\s*$)/im;
  const trimmed = (currentMemory || "").trim();
  if (!trimmed) {
    return `# MEMORY\n\n${section}`;
  }
  if (existingRe.test(trimmed)) {
    return trimmed.replace(existingRe, section).replace(/\n{3,}/g, "\n\n").trim();
  }
  return `${trimmed}\n\n${section}`;
}

export function upsertSharedDriveRuleInSkills(
  currentSkills: string,
  drive: SharedDriveSettings,
): string {
  const label = drive.label.trim() || "Shared Drive";
  const folderNames = (drive.subfolders || [])
    .map((s) => s.name.trim())
    .filter(Boolean);
  const subfolderHint =
    folderNames.length >= 2
      ? `\`${folderNames[0]}/\` s/d \`${folderNames[folderNames.length - 1]}/\``
      : folderNames.length === 1
        ? `\`${folderNames[0]}/\``
        : "`01-Research/` s/d `05-Renders/`";
  const ruleLine = `- **Aset Google Drive (\`${label}\`):** Gunakan konvensi nama \`<proyek>_<bagian>_v<versi>.<ext>\` (mis. \`kiko_ep01_script_v1.md\`, \`kiko_ep01_sheet_v1.png\`, \`kiko_ep01_final.mp4\`) dan selalu sebutkan subfolder tujuan (${subfolderHint}) + nama file bakunya saat \`[HANDOFF]\` atau \`[TASK_UPDATE]\`.`;

  const existingRuleRe = /^- \*\*Aset Google Drive[^\r\n]*$/im;
  const trimmed = (currentSkills || "").trim();
  if (!trimmed) {
    return `# SKILLS\n\n${ruleLine}`;
  }
  if (existingRuleRe.test(trimmed)) {
    return trimmed.replace(existingRuleRe, ruleLine).replace(/\n{3,}/g, "\n\n").trim();
  }
  return `${trimmed}\n${ruleLine}`;
}
