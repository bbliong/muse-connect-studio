import { describe, expect, it } from "vitest";
import {
  applyMentionSelection,
  attachHopMarker,
  buildReplyCid,
  canAdvanceHop,
  cleanExtractedReplyText,
  extractHandoffDetails,
  extractHopCount,
  findActiveMention,
  formatHandoffPayload,
  formatMediaMarkers,
  hasPlaceholderKeys,
  isOwnerResumeCommand,
  isOwnerStopCommand,
  isSpecificMuseThreadUrl,
  normalizeThreadUrl,
  parseHandoff,
  parseSpaceMessageDisplay,
  parseWireproxySocksPort,
  resolveDriveSubfolderForMedia,
  sanitizeDriveFolderName,
  shouldAccountProcessMessage,
  stripRawHandoffTags,
} from "../src/shared/routing";
import { DEFAULT_SELECTORS, validateSelectors } from "../src/shared/selectors";

describe("parseHandoff", () => {
  const members = ["riset", "Script Writer", "reviewer"];

  it("extracts explicit [HANDOFF to=@...] block case-insensitively", () => {
    const res = parseHandoff(
      "Selesai riset.\n[handoff to=@script writer]\nTolong buat 3 hook pembuka.\n[/handoff]",
      members,
      "riset",
    );
    expect(res).toEqual({
      target: "Script Writer",
      body: "Tolong buat 3 hook pembuka.",
    });
  });

  it("falls back to @mention matching available members", () => {
    const res = parseHandoff("Halo @reviewer mohon cek draft ini.", members, "Script Writer");
    expect(res).toEqual({
      target: "reviewer",
      body: "Halo @reviewer mohon cek draft ini.",
    });
  });

  it("routes multi-mention bot messages to the single primary addressee instead of broadcasting to semua", () => {
    const roster = ["Tori Kara", "Curry", "Shoyu", "Miso", "AGY"];
    const multiText =
      "Link belajar:\n- @Curry (riset)\n- @Shoyu (naskah)\n- @Miso (ilustrasi)\n- @AGY (blender)";
    const detail = extractHandoffDetails(multiText, roster, "Tori Kara");
    expect(detail).toEqual({
      target: "Curry",
      targets: ["Curry", "Shoyu", "Miso", "AGY"],
      mainText: multiText,
      handoffNote: "",
      explicit: false,
    });
    for (const member of ["Curry", "Shoyu", "Miso", "AGY"]) {
      expect(
        shouldAccountProcessMessage({
          msg: {
            id: 101,
            from: "Tori Kara",
            to: detail!.target,
            text: multiText,
            ts: "2026-12-09T17:06:16Z",
            spaceId: 7,
          },
          account: { memberName: member, linkedSpaceIds: [7], onlyDirectMention: member === "AGY" },
          cursor: 100,
          processedIds: [],
          spacePaused: false,
          knownBotMembers: roster,
        }),
      ).toBe(member === "Curry");
    }
  });

  it("ignores self mentions and unknown handles", () => {
    expect(parseHandoff("Saya @riset siap", members, "riset")).toBeNull();
    expect(parseHandoff("Halo @unknown_bot", members, "riset")).toBeNull();
  });

  it("handles newline-split [HANDOFF] tags and formats mainText + handoffNote cleanly", () => {
    const raw =
      'Usulan utama "Kiko".\n[\nHANDOFF to=@Script Writer\n]\nBuat 3 hook 30-60 detik.\n[\n/HANDOFF\n]';
    const detail = extractHandoffDetails(raw, members, "riset");
    expect(detail).toEqual({
      target: "Script Writer",
      mainText: 'Usulan utama "Kiko".',
      handoffNote: "Buat 3 hook 30-60 detik.",
      explicit: true,
    });
    const formatted = formatHandoffPayload(detail!);
    expect(formatted).toBe('Usulan utama "Kiko".\n\n---\n↪ Handoff ke @Script Writer:\nBuat 3 hook 30-60 detik.');

    const emptyDetail = extractHandoffDetails(
      "Topik oke.\n[\nHANDOFF to=@Script Writer\n][/HANDOFF]",
      members,
      "riset",
    );
    expect(formatHandoffPayload(emptyDetail!)).toBe("Topik oke.\n\n---\n↪ Handoff ke @Script Writer");
    expect(stripRawHandoffTags("Halo\n[\nHANDOFF to=@Script Writer\n][/HANDOFF]")).toBe("Halo");
  });

  it("parses formatted handoff and legacy raw handoff for Space display", () => {
    const msg =
      'Ide selesai.\n\n---\n↪ Handoff ke @Curry:\nCari 3 referensi.\n\n[HOP:2]';
    expect(parseSpaceMessageDisplay(msg)).toEqual({
      mainText: "Ide selesai.",
      media: [],
      handoff: { target: "Curry", note: "Cari 3 referensi." },
      hop: 2,
      capNotice: null,
    });

    const legacy =
      'Ide lama.\n[\nHANDOFF to=@Shoyu\n][/HANDOFF]\n\n[Batas max_hops (5) tercapai — pengoperan otomatis dihentikan]';
    expect(parseSpaceMessageDisplay(legacy)).toEqual({
      mainText: "Ide lama.",
      media: [],
      handoff: { target: "Shoyu", note: "" },
      hop: null,
      capNotice: "Batas max_hops (5) tercapai — pengoperan otomatis dihentikan",
    });

    const withMedia = `${formatMediaMarkers([
      {
        id: "lib-123",
        kind: "image",
        fileName: "kiko.png",
        drivePath: "03-Illustrations/kiko.png",
      },
    ])}\n\n[Media: 1 file]`;
    expect(parseSpaceMessageDisplay(withMedia)).toEqual({
      mainText: "",
      media: [
        {
          id: "lib-123",
          kind: "image",
          fileName: "kiko.png",
          drivePath: "03-Illustrations/kiko.png",
        },
      ],
      handoff: null,
      hop: null,
      capNotice: null,
    });
  });
});

describe("shouldAccountProcessMessage", () => {
  const baseMsg = {
    id: 50,
    from: "pemilik",
    to: "semua",
    text: "Buatkan ide konten",
    ts: "2026-12-09T00:00:00Z",
    spaceId: 1,
  };
  const account = { memberName: "riset", linkedSpaceIds: [1] };

  it("processes message from owner to semua when cursor and space match", () => {
    expect(
      shouldAccountProcessMessage({
        msg: baseMsg,
        account,
        cursor: 49,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(true);
  });

  it("ignores own messages, paused spaces, old cursors, and already processed ids", () => {
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "riset" },
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset"],
      }),
    ).toBe(false);

    expect(
      shouldAccountProcessMessage({
        msg: baseMsg,
        account,
        cursor: 50,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset"],
      }),
    ).toBe(false);

    expect(
      shouldAccountProcessMessage({
        msg: baseMsg,
        account,
        cursor: 0,
        processedIds: [50],
        spacePaused: false,
        knownBotMembers: ["riset"],
      }),
    ).toBe(false);

    expect(
      shouldAccountProcessMessage({
        msg: baseMsg,
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: true,
        knownBotMembers: ["riset"],
      }),
    ).toBe(false);
  });

  it("targets only mentioned members on owner broadcast and prevents casual bot-to-bot loops", () => {
    // Owner tags @riset in a to="semua" message -> only riset wakes up, penulis stays quiet
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "pemilik", to: "semua", text: "@riset tolong cek ini" },
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(true);
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "pemilik", to: "semua", text: "@riset tolong cek ini" },
        account: { memberName: "penulis", linkedSpaceIds: [1] },
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(false);

    // Bot-to-bot broadcast without explicit handoff or leading @mention is ignored
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "penulis", to: "semua", text: "Ini hasil draft" },
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(false);
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "penulis", to: "semua", text: "Sepakat dengan @riset soal pacing." },
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(false);

    // Leading @mention or explicit [HANDOFF] from bot wakes up only the addressed bot
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "penulis", to: "semua", text: "@riset cek data ini" },
        account,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "penulis"],
      }),
    ).toBe(true);
  });

  it("restricts onlyDirectMention workers (e.g. AGY CLI) to explicit @mentions or direct recipient", () => {
    const agyAccount = { memberName: "AGY", linkedSpaceIds: [1], onlyDirectMention: true };
    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "pemilik", to: "semua", text: "Halo semuanya apa kabar?" },
        account: agyAccount,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "AGY"],
      }),
    ).toBe(false);

    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "pemilik", to: "semua", text: "@AGY tolong render scene Blender" },
        account: agyAccount,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "AGY"],
      }),
    ).toBe(true);

    expect(
      shouldAccountProcessMessage({
        msg: { ...baseMsg, from: "riset", to: "AGY", text: "Blueprint selesai, silakan kerjakan" },
        account: agyAccount,
        cursor: 0,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["riset", "AGY"],
      }),
    ).toBe(true);
  });
});

describe("idempotency, hop guard, wireproxy & selectors", () => {
  it("builds deterministic reply cid", () => {
    expect(buildReplyCid(3, 102, "Script Writer")).toBe("reply-3-102-script-writer");
  });

  it("tracks and caps hops", () => {
    const tagged = attachHopMarker("Hasil selesai", 2);
    expect(extractHopCount(tagged)).toBe(2);
    expect(canAdvanceHop(2, 5)).toBe(true);
    expect(canAdvanceHop(5, 5)).toBe(false);
  });

  it("parses wireproxy BindAddress and detects placeholders", () => {
    const conf = `
[Interface]
PrivateKey = GANTI_DENGAN_NILAI_ASLI

[Socks5]
BindAddress = 127.0.0.1:2080
`;
    expect(parseWireproxySocksPort(conf)).toEqual({ host: "127.0.0.1", port: 2080 });
    expect(hasPlaceholderKeys(conf)).toBe(true);
    expect(hasPlaceholderKeys("[Interface]\nPrivateKey = abc123==")).toBe(false);
  });

  it("validates selector configs", () => {
    expect(validateSelectors(DEFAULT_SELECTORS).ok).toBe(true);
    expect(validateSelectors({ input: [] }).ok).toBe(false);
  });

  it("normalizes and classifies per-Space Muse thread URLs", () => {
    expect(normalizeThreadUrl("https://muse.ai/c/abc123/#bottom")).toBe("https://muse.ai/c/abc123");
    expect(isSpecificMuseThreadUrl("https://muse.ai/")).toBe(false);
    expect(isSpecificMuseThreadUrl("https://muse.ai/new")).toBe(false);
    expect(isSpecificMuseThreadUrl("https://muse.ai/login")).toBe(false);
    expect(isSpecificMuseThreadUrl("https://accounts.google.com/signin")).toBe(false);
    expect(isSpecificMuseThreadUrl("https://muse.ai/c/abc123")).toBe(true);
    expect(isSpecificMuseThreadUrl("https://muse.ai/chat?thread=42")).toBe(true);
  });
  it("detects owner stop/resume commands and ignores bot max_hops stop notices", () => {
    expect(isOwnerStopCommand("semua nya stop dulu deh ini hasilnya jadi jelek")).toBe(true);
    expect(isOwnerStopCommand("stop")).toBe(true);
    expect(isOwnerStopCommand("jangan stop dulu")).toBe(false);
    expect(isOwnerResumeCommand("lanjut")).toBe(true);
    expect(isOwnerResumeCommand("semuanya lanjutkan")).toBe(true);

    expect(
      shouldAccountProcessMessage({
        msg: {
          id: 130,
          from: "Tori Kara",
          to: "Miso",
          text: "Selesai.\n\n[Batas max_hops (5) tercapai — pengoperan otomatis dihentikan]",
          ts: "2026-12-09T17:15:00Z",
          spaceId: 7,
        },
        account: { memberName: "Miso", linkedSpaceIds: [7] },
        cursor: 120,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["Tori Kara", "Miso"],
      }),
    ).toBe(false);
  });

  it("strips leaked multi-turn You:/Assistant message: history from DOM replies", () => {
    const prompt =
      "[Space #7] Pesan dari Miso (tujuan: Tori Kara):\nStatusku terkunci, menunggu akses.";
    const leaked = [
      "Assistant message: Balasan lama dari 2 jam lalu.",
      "User message: [Space #7] Pesan lama",
      "You:",
      prompt,
      "Siap Miso, ini balasan terbaruku saja.",
    ].join("\n");
    expect(cleanExtractedReplyText(leaked, prompt)).toBe(
      "Siap Miso, ini balasan terbaruku saja.",
    );
  });

  it("routes Kanban and Space media to the proper Shared Drive subfolder", () => {
    const subfolders = [
      { name: "01-Research", ownerHandle: "Curry" },
      { name: "02-Scripts", ownerHandle: "Shoyu" },
      { name: "03-Illustrations", ownerHandle: "Miso" },
      { name: "04-Blender", ownerHandle: "AGY" },
      { name: "05-Renders", ownerHandle: "AGY" },
    ];

    // Images from Muse tabs (Miso, Curry, etc.) -> 03-Illustrations
    expect(
      resolveDriveSubfolderForMedia({
        kind: "image",
        accountKind: "muse_tab",
        memberName: "Miso",
        subfolders,
      }),
    ).toBe("03-Illustrations");
    expect(
      resolveDriveSubfolderForMedia({
        kind: "image",
        accountKind: "muse_tab",
        memberName: "Curry",
        subfolders,
      }),
    ).toBe("03-Illustrations");

    // Any video -> 05-Renders
    expect(
      resolveDriveSubfolderForMedia({
        kind: "video",
        accountKind: "muse_tab",
        memberName: "Miso",
        subfolders,
      }),
    ).toBe("05-Renders");

    // QA PNG images rendered by AGY or Blender Agent -> 05-Renders
    expect(
      resolveDriveSubfolderForMedia({
        kind: "image",
        accountKind: "agy_cli",
        memberName: "AGY",
        subfolders,
      }),
    ).toBe("05-Renders");
    expect(
      resolveDriveSubfolderForMedia({
        kind: "image",
        accountKind: "blender_agent",
        memberName: "Blender",
        subfolders,
      }),
    ).toBe("05-Renders");

    // Generic files follow ownerHandle or fall back to 04-Blender
    expect(
      resolveDriveSubfolderForMedia({
        kind: "file",
        accountKind: "muse_tab",
        memberName: "shoyu",
        subfolders,
      }),
    ).toBe("02-Scripts");
    expect(
      resolveDriveSubfolderForMedia({
        kind: "file",
        accountKind: "muse_tab",
        memberName: "Tori Kara",
        subfolders,
      }),
    ).toBe("04-Blender");
  });

  it("detects active @mentions and inserts selected handles cleanly", () => {
    expect(findActiveMention("@to", 3)).toEqual({ start: 0, end: 3, query: "to" });
    expect(findActiveMention("Halo @tori k", 12)).toEqual({ start: 5, end: 12, query: "tori k" });
    expect(findActiveMention("assign=@sh", 10)).toEqual({ start: 7, end: 10, query: "sh" });
    expect(findActiveMention("test@gmail.com", 14)).toBeNull();

    const applied = applyMentionSelection("Tolong @to cek ini", { start: 7, end: 10 }, "Tori Kara");
    expect(applied).toEqual({
      nextText: "Tolong @Tori Kara cek ini",
      nextCursor: 18,
    });

    const appliedEnd = applyMentionSelection("assign=@to", { start: 7, end: 10 }, "Tori Kara");
    expect(appliedEnd).toEqual({
      nextText: "assign=@Tori Kara ",
      nextCursor: 18,
    });
  });

  it("ignores [Kanban Sync] mirror messages in Space so bots do not double-reply", () => {
    expect(
      shouldAccountProcessMessage({
        msg: {
          id: 201,
          from: "Tori Kara",
          to: "semua",
          text: "[Kanban Sync · T-0009 → done] Brief selesai, lanjut @Shoyu",
          ts: "2026-12-10T07:17:00Z",
          spaceId: 8,
        },
        account: { memberName: "Shoyu", linkedSpaceIds: [8] },
        cursor: 100,
        processedIds: [],
        spacePaused: false,
        knownBotMembers: ["Tori Kara", "Shoyu"],
      }),
    ).toBe(false);
  });

  it("sanitizes Space names for per-Space Google Drive project folders", () => {
    expect(sanitizeDriveFolderName("POC Studio 01: Kiko / Bluey*")).toBe("POC Studio 01 Kiko Bluey");
    expect(sanitizeDriveFolderName("   ")).toBe("Space");
  });
});
