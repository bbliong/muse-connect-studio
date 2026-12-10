import { describe, expect, it } from "vitest";
import {
  buildKanbanDirectiveHint,
  buildSyncProfilePrompt,
  composeProfilePrompt,
  defaultEmployeeProfile,
  deriveTaskTitle,
  formatGpuFeedbackSummary,
  formatTaskCode,
  generateApiKeyToken,
  hasScope,
  kanbanColumnForStatus,
  parseBatchPrompts,
  parseGpuDirective,
  parseTaskCreates,
  parseTaskUpdates,
  sha256Hex,
  upsertSharedDriveRuleInSkills,
  upsertSharedDriveSectionInMemory,
} from "../src/shared/features";
import { createZip, extractZip } from "../src/shared/zip";
import { parseAgyJsonOutput, parseAgyStreamLine } from "../src/main/agyRunner";
import { detectPythonTraceback, parseBlenderTaskRequest } from "../src/main/blenderRunner";

describe("API scope & key helpers", () => {
  it("enforces ordered scopes read < generate < staff", () => {
    expect(hasScope("read", "read")).toBe(true);
    expect(hasScope("read", "generate")).toBe(false);
    expect(hasScope("generate", "read")).toBe(true);
    expect(hasScope("generate", "staff")).toBe(false);
    expect(hasScope("staff", "read")).toBe(true);
    expect(hasScope("staff", "generate")).toBe(true);
    expect(hasScope("staff", "staff")).toBe(true);
  });

  it("generates mcs_ tokens matching sha256Hex", () => {
    const k = generateApiKeyToken();
    expect(k.token.startsWith("mcs_")).toBe(true);
    expect(k.prefix).toBe(k.token.slice(0, 12));
    expect(k.sha256).toBe(sha256Hex(k.token));
  });
});

describe("Tasks, batch prompts, profiles & GPU directives", () => {
  it("formats task codes cleanly", () => {
    expect(formatTaskCode(1)).toBe("T-0001");
    expect(formatTaskCode(42)).toBe("T-0042");
    expect(formatTaskCode(12345)).toBe("T-12345");
  });

  it("parses batch prompts by newline or --- separator", () => {
    expect(parseBatchPrompts("Satu\n\nDua\nTiga")).toEqual(["Satu", "Dua", "Tiga"]);
    expect(parseBatchPrompts("Baris 1\nBaris 2\n---\nPrompt kedua")).toEqual([
      "Baris 1\nBaris 2",
      "Prompt kedua",
    ]);
  });

  it("composes profile prompt with identity/soul/memory/skills", () => {
    const prof = defaultEmployeeProfile("Riset", "Peneliti");
    const out = composeProfilePrompt(prof, "Cari tren kopi");
    expect(out).toContain("[IDENTITY]");
    expect(out).toContain("[SOUL]");
    expect(out).toContain("[TUGAS]\nCari tren kopi");
  });

  it("builds a one-time sync profile prompt containing permanent save instruction", () => {
    const prof = defaultEmployeeProfile("Shoyu", "Creative");
    const out = buildSyncProfilePrompt(prof);
    expect(out).toContain("[IDENTITY]");
    expect(out).toContain("[SOUL]");
    expect(out).toContain("[SKILLS]");
    expect(out).toContain("workspace VM-mu");
    expect(out).toContain("Bridge Space");
  });

  it("upserts Shared Google Drive memory and skills rules idempotently", () => {
    const drive = {
      enabled: true,
      label: "MUSE CONNECT",
      localPath: "G:\\My Drive\\MUSE CONNECT",
      colabPath: "/content/drive/MyDrive/MUSE CONNECT",
      shareUrl: "",
      subfolders: [
        { name: "01-Research", purpose: "Riset", ownerHandle: "Curry" },
        { name: "05-Renders", purpose: "Render", ownerHandle: "AGY" },
      ],
    };

    const mem1 = upsertSharedDriveSectionInMemory("# MEMORY\n- Catatan lain", drive);
    expect(mem1).toContain("## Shared Google Drive Studio (`MUSE CONNECT`)");
    expect(mem1).toContain("G:\\My Drive\\MUSE CONNECT\\");

    const mem2 = upsertSharedDriveSectionInMemory(mem1, {
      ...drive,
      localPath: "H:\\My Drive\\STUDIO V2",
      label: "STUDIO V2",
    });
    expect(mem2.match(/## Shared Google Drive Studio/g)?.length).toBe(1);
    expect(mem2).toContain("H:\\My Drive\\STUDIO V2\\");
    expect(mem2).toContain("- Catatan lain");

    const sk1 = upsertSharedDriveRuleInSkills("# SKILLS\n- Peran utama", drive);
    expect(sk1).toContain("- **Aset Google Drive (`MUSE CONNECT`):**");
    const sk2 = upsertSharedDriveRuleInSkills(sk1, { ...drive, label: "STUDIO V2" });
    expect(sk2.match(/\*\*Aset Google Drive/g)?.length).toBe(1);
    expect(sk2).toContain("- **Aset Google Drive (`STUDIO V2`):**");
  });

  it("parses [GPU kind=...] directives case-insensitively", () => {
    expect(
      parseGpuDirective("Baik, saya kirim:\n[gpu kind=ollama]\nRingkas dokumen ini\n[/gpu]"),
    ).toEqual({
      kind: "ollama",
      body: "Ringkas dokumen ini",
    });
    expect(
      parseGpuDirective('[GPU kind=colab_cli gpu=T4 mode=run]\nprint("hi")\n[/GPU]'),
    ).toEqual({
      kind: "colab_cli",
      body: 'print("hi")',
      gpu: "T4",
      mode: "run",
    });
    expect(
      parseGpuDirective("[gpu mode=exec gpu=l4 kind=colab_cli]\nimport torch\n[/gpu]"),
    ).toEqual({
      kind: "colab_cli",
      body: "import torch",
      gpu: "L4",
      mode: "exec",
    });
    expect(parseGpuDirective("Tidak ada direktif di sini")).toBeNull();
    expect(
      parseGpuDirective(
        'Gunakan format `[GPU kind=colab_cli gpu=T4 mode=run]` ...kode Python... `[/GPU]` di pesan.',
      ),
    ).toBeNull();
    expect(
      parseGpuDirective('[GPU kind=colab_cli gpu=T4 mode=run]\n` ...kode Python... `\n[/GPU]'),
    ).toBeNull();
  });

  it("formats GPU/Colab auto-feedback summaries cleanly", () => {
    const okSummary = formatGpuFeedbackSummary(
      {
        id: "gpu-1234",
        kind: "colab_cli",
        status: "done",
        payload: { gpu: "T4" },
        resultText: "Tesla T4 Ready",
        libraryItemIds: ["lib-1", "lib-2"],
      },
      ["chart.png", "output.mp4"],
    );
    expect(okSummary).toContain("[HASIL GPU/COLAB · gpu-1234 · colab_cli (T4) · SELESAI]");
    expect(okSummary).toContain("Tesla T4 Ready");
    expect(okSummary).toContain("File Library (2): chart.png, output.mp4");

    const failSummary = formatGpuFeedbackSummary(
      {
        id: "gpu-5678",
        kind: "colab_cli",
        status: "failed",
        payload: { gpu: "L4" },
        resultText: "x".repeat(50),
        error: "ModuleNotFoundError: No module named torch",
        libraryItemIds: [],
      },
      [],
      20,
    );
    expect(failSummary).toContain("GAGAL");
    expect(failSummary).toContain("…(dipotong)");
    expect(failSummary).toContain("Error: ModuleNotFoundError");
  });

  it("parses AGY CLI JSON and plain text responses", () => {
    const rawJson = `Some startup log\n{"conversation_id":"conv-123","status":"SUCCESS","response":"Siap, render selesai!","num_turns":1}\n`;
    expect(parseAgyJsonOutput(rawJson)).toEqual({
      conversationId: "conv-123",
      status: "SUCCESS",
      response: "Siap, render selesai!",
    });
    expect(parseAgyJsonOutput("Fallback plain reply")).toEqual({
      conversationId: null,
      status: "TEXT",
      response: "Fallback plain reply",
    });
  });

  it("parses AGY CLI stream-json events (init, step_update, result)", () => {
    expect(
      parseAgyStreamLine(
        '{"event":"init","conversation_id":"conv-xyz","init":{"cwd":"C:\\\\Projects\\\\MUSE","permission_mode":"auto"}}',
      ),
    ).toEqual({
      kind: "init",
      conversationId: "conv-xyz",
      cwd: "C:\\Projects\\MUSE",
      permissionMode: "auto",
    });

    expect(
      parseAgyStreamLine(
        '{"event":"step_update","step_update":{"conversation_id":"conv-xyz","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"Halo","duration_seconds":1.5,"usage":{"total_tokens":420}}}',
      ),
    ).toEqual({
      kind: "step_update",
      conversationId: "conv-xyz",
      stepIndex: 1,
      stepType: "agent_response",
      state: "DONE",
      textDelta: "Halo",
      toolName: "",
      durationSeconds: 1.5,
      totalTokens: 420,
    });

    expect(
      parseAgyStreamLine(
        '{"event":"result","result":{"conversation_id":"conv-xyz","status":"SUCCESS","response":"Halo selesai","duration_seconds":2.1,"num_turns":1,"usage":{"total_tokens":500}}}',
      ),
    ).toEqual({
      kind: "result",
      conversationId: "conv-xyz",
      status: "SUCCESS",
      response: "Halo selesai",
      durationSeconds: 2.1,
      numTurns: 1,
      totalTokens: 500,
    });
  });
});

describe("ZIP create and extract", () => {
  it("roundtrips UTF-8 and emoji files cleanly", () => {
    const zip = createZip([
      { name: "IDENTITY.md", data: "Halo 🚀 Tori Kara" },
      { name: "notes/MEMORY.md", data: "Catatan penting: kopi & teh" },
    ]);
    const extracted = extractZip(zip);
    expect(extracted["IDENTITY.md"].toString("utf8")).toBe("Halo 🚀 Tori Kara");
    expect(extracted["notes/MEMORY.md"].toString("utf8")).toBe("Catatan penting: kopi & teh");
  });

  it("rejects path traversal entries", () => {
    expect(() => createZip([{ name: "../evil.txt", data: "x" }])).toThrow();
  });
});

describe("Kanban helpers and AI directives", () => {
  it("derives short titles and maps statuses to Kanban columns", () => {
    expect(deriveTaskTitle("Baris pertama panjang sekali untuk prompt\nBaris dua")).toBe(
      "Baris pertama panjang sekali untuk prompt",
    );
    expect(deriveTaskTitle("Prompt", "Judul Khusus")).toBe("Judul Khusus");
    expect(kanbanColumnForStatus("backlog")).toBe("backlog");
    expect(kanbanColumnForStatus("queued")).toBe("queued");
    expect(kanbanColumnForStatus("running")).toBe("running");
    expect(kanbanColumnForStatus("review")).toBe("review");
    expect(kanbanColumnForStatus("needs_human")).toBe("review");
    expect(kanbanColumnForStatus("failed")).toBe("review");
    expect(kanbanColumnForStatus("done")).toBe("done");
    expect(kanbanColumnForStatus("cancelled")).toBe("done");
  });

  it("parses [TASK_UPDATE ...] directives", () => {
    const updates = parseTaskUpdates(
      'Riset selesai.\n[TASK_UPDATE status=queued assign=@Penulis priority=high tags="riset,video" note="Lanjut ke naskah"]',
    );
    expect(updates).toEqual([
      {
        status: "queued",
        assign: "Penulis",
        priority: "high",
        tags: ["riset", "video"],
        note: "Lanjut ke naskah",
      },
    ]);
  });

  it("parses [TASK_CREATE ...] blocks", () => {
    const creates = parseTaskCreates(
      '[TASK_CREATE title="Buat thumbnail" assign=@Desainer status=backlog priority=high tags="desain"]\nBuatkan 3 konsep thumbnail\n[/TASK_CREATE]',
    );
    expect(creates).toEqual([
      {
        title: "Buat thumbnail",
        prompt: "Buatkan 3 konsep thumbnail",
        assign: "Desainer",
        status: "backlog",
        priority: "high",
        tags: ["desain"],
      },
    ]);
  });

  it("supports multi-word unquoted and quoted assign=@Tori Kara directives", () => {
    const creates = parseTaskCreates(
      '[TASK_CREATE title="QA Gate 1" assign=@Tori Kara status=queued priority=high]\nCek aset Miso\n[/TASK_CREATE]',
    );
    expect(creates).toEqual([
      {
        title: "QA Gate 1",
        prompt: "Cek aset Miso",
        assign: "Tori Kara",
        status: "queued",
        priority: "high",
        tags: [],
      },
    ]);

    const updatesUnquoted = parseTaskUpdates(
      '[TASK_UPDATE status=queued assign=@Tori Kara note="Siap QA"]',
    );
    expect(updatesUnquoted).toEqual([
      {
        status: "queued",
        assign: "Tori Kara",
        note: "Siap QA",
      },
    ]);

    const updatesQuoted = parseTaskUpdates(
      '[TASK_UPDATE status=queued assign="@Tori Kara" note="Cek pose"]',
    );
    expect(updatesQuoted).toEqual([
      {
        status: "queued",
        assign: "Tori Kara",
        note: "Cek pose",
      },
    ]);
  });

  it("parses Blender Agent inline python script, target path, and CLI flags", () => {
    const prompt = [
      'Simpan script ke G:\\My Drive\\MUSE CONNECT\\04-Blender\\poc_studio_01_build.py dan jalankan:',
      '```python',
      'import bpy',
      'print("HELLO_BLENDER")',
      '```',
      '--sprites "G:\\My Drive\\MUSE CONNECT\\03-Illustrations\\poc_studio_01_sheet_v2.png" --bg "G:\\My Drive\\MUSE CONNECT\\03-Illustrations\\poc_studio_01_bg_v2.png" --out "G:\\My Drive\\MUSE CONNECT\\05-Renders\\qa" --mp4-name "poc_01.mp4" --qa-only',
    ].join("\n");

    const parsed = parseBlenderTaskRequest(
      prompt,
      "G:\\My Drive\\MUSE CONNECT\\04-Blender",
      "G:\\My Drive\\MUSE CONNECT\\05-Renders",
      "T-0018",
    );
    expect(parsed.scriptPath).toBe("G:\\My Drive\\MUSE CONNECT\\04-Blender\\poc_studio_01_build.py");
    expect(parsed.inlineCode).toContain("import bpy");
    expect(parsed.qaOnly).toBe(true);
    expect(parsed.outDir).toBe("G:\\My Drive\\MUSE CONNECT\\05-Renders\\qa");
    expect(parsed.scriptArgs).toEqual([
      "--sprites",
      "G:\\My Drive\\MUSE CONNECT\\03-Illustrations\\poc_studio_01_sheet_v2.png",
      "--bg",
      "G:\\My Drive\\MUSE CONNECT\\03-Illustrations\\poc_studio_01_bg_v2.png",
      "--out",
      "G:\\My Drive\\MUSE CONNECT\\05-Renders\\qa",
      "--mp4-name",
      "poc_01.mp4",
      "--qa-only",
    ]);

    const tb = detectPythonTraceback(
      "Blender 5.3.1",
      'Traceback (most recent call last):\n  File "x.py", line 2, in <module>\nNameError: name "foo" is not defined',
    );
    expect(tb).toContain('NameError: name "foo" is not defined');
    expect(detectPythonTraceback("Blender quit", "")).toBeNull();
  });

  it("includes optional Space Drive folder hint in buildKanbanDirectiveHint", () => {
    const plain = buildKanbanDirectiveHint("T-0001", ["Tori Kara", "Miso"]);
    expect(plain).toContain("[Info Tiket Kanban: T-0001 · Rekan tersedia: @Tori Kara, @Miso]");
    expect(plain).not.toContain("[Folder Drive Proyek:");

    const withDrive = buildKanbanDirectiveHint(
      "T-0002",
      ["Curry"],
      "[Folder Drive Proyek: G:\\My Drive\\MUSE CONNECT\\Bluey Test · Subfolder: 01-Research, 05-Renders]",
    );
    expect(withDrive).toContain("[Info Tiket Kanban: T-0002 · Rekan tersedia: @Curry]");
    expect(withDrive).toContain("[Folder Drive Proyek: G:\\My Drive\\MUSE CONNECT\\Bluey Test · Subfolder: 01-Research, 05-Renders]");
  });
});
