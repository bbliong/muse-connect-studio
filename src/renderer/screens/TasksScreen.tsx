import { useEffect, useMemo, useState } from "react";
import { MentionTextarea, type MentionCandidate } from "../components/MentionTextarea";
import {
  Kanban,
  Layers,
  List,
  MessageCircle,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { kanbanColumnForStatus } from "../../shared/kanban";
import type {
  BatchJob,
  BridgeSpace,
  KanbanColumnId,
  MuseAccount,
  TaskPriority,
  TaskStatus,
  TaskTicket,
} from "../../shared/types";

interface TasksScreenProps {
  accounts: MuseAccount[];
  tasks: TaskTicket[];
  batches: BatchJob[];
  spaces: BridgeSpace[];
  spaceFilter: string;
  onSpaceFilterChange: (next: string) => void;
  onOpenSpace: (spaceId: number) => void;
  onOpenLibrary: () => void;
}

const COLUMNS: Array<{
  id: KanbanColumnId;
  title: string;
  accent: string;
  targetStatus: TaskStatus;
  hint: string;
}> = [
  {
    id: "backlog",
    title: "Backlog",
    accent: "border-t-stone-400",
    targetStatus: "backlog",
    hint: "Draft & rencana tugas",
  },
  {
    id: "queued",
    title: "Antrean",
    accent: "border-t-amber-500",
    targetStatus: "queued",
    hint: "Siap dikerjakan Muse",
  },
  {
    id: "running",
    title: "Dikerjakan",
    accent: "border-t-blue-500",
    targetStatus: "queued",
    hint: "Sedang diproses tab",
  },
  {
    id: "review",
    title: "Review / Cek",
    accent: "border-t-purple-500",
    targetStatus: "review",
    hint: "Butuh cek / gagal",
  },
  {
    id: "done",
    title: "Selesai",
    accent: "border-t-emerald-500",
    targetStatus: "done",
    hint: "Tugas tuntas",
  },
];

const PRIORITY_STYLE: Record<TaskPriority, { cls: string; label: string }> = {
  high: { cls: "bg-rose-50 text-rose-700 border-rose-200", label: "High" },
  medium: { cls: "bg-amber-50 text-amber-800 border-amber-200", label: "Med" },
  low: { cls: "bg-stone-100 text-stone-600 border-stone-200", label: "Low" },
};

const STATUS_BADGE: Record<TaskStatus, string> = {
  backlog: "bg-stone-100 text-stone-700 border-stone-200",
  queued: "bg-amber-50 text-amber-800 border-amber-200",
  running: "bg-blue-50 text-blue-700 border-blue-200",
  review: "bg-purple-50 text-purple-700 border-purple-200",
  done: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  cancelled: "bg-stone-100 text-stone-500 border-stone-200",
  needs_human: "bg-rose-100 text-rose-800 border-rose-300",
};

export function TasksScreen({
  accounts,
  tasks,
  batches,
  spaces,
  spaceFilter,
  onSpaceFilterChange,
  onOpenSpace,
  onOpenLibrary,
}: TasksScreenProps) {
  const [viewMode, setViewMode] = useState<"kanban" | "list" | "batch">("kanban");
  const [search, setSearch] = useState("");
  const filterSpace = spaceFilter;
  const setFilterSpace = onSpaceFilterChange;
  const [filterAssignee, setFilterAssignee] = useState("all");
  const [filterPriority, setFilterPriority] = useState("all");
  const [errMsg, setErrMsg] = useState("");

  // Drag & drop state
  const [dragCode, setDragCode] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<KanbanColumnId | null>(null);

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const seen = new Set<string>();
    const list: MentionCandidate[] = [];
    for (const a of accounts) {
      const key = a.memberName.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push({ handle: a.memberName, label: a.label, detail: a.role });
    }
    return list;
  }, [accounts]);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [newAssignee, setNewAssignee] = useState("auto");
  const [newPriority, setNewPriority] = useState<TaskPriority>("medium");
  const [newTags, setNewTags] = useState("");
  const [newInject, setNewInject] = useState(true);
  const [newSpaceMode, setNewSpaceMode] = useState<string>("auto");

  // Detail Drawer
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const selectedTask = tasks.find((t) => t.code === selectedCode) ?? null;

  const [editTitle, setEditTitle] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [editTags, setEditTags] = useState("");
  const [commentText, setCommentText] = useState("");
  const [drawerBusy, setDrawerBusy] = useState(false);

  // Batch runner
  const [batchName, setBatchName] = useState("Batch Konten");
  const [batchPrompts, setBatchPrompts] = useState("");
  const [batchTarget, setBatchTarget] = useState<string>("auto");
  const [batchInject, setBatchInject] = useState(true);

  useEffect(() => {
    if (!selectedTask) return;
    setEditTitle(selectedTask.title);
    setEditPrompt(selectedTask.prompt);
    setEditTags(selectedTask.tags.join(", "));
  }, [selectedTask?.code, selectedTask?.updatedAt]);

  const filteredTasks = tasks.filter((t) => {
    if (filterSpace === "none" && t.spaceId) return false;
    if (filterSpace !== "all" && filterSpace !== "none" && String(t.spaceId ?? "") !== filterSpace) {
      return false;
    }
    if (filterAssignee !== "all" && t.accountId !== filterAssignee) return false;
    if (filterPriority !== "all" && t.priority !== filterPriority) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        t.code.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.prompt.toLowerCase().includes(q) ||
        t.tags.some((tg) => tg.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const handleCreateTask = async (initialStatus: "backlog" | "queued") => {
    if (!newPrompt.trim()) return;
    setErrMsg("");
    try {
      const res = await window.museApi.taskCreate({
        employeeRef: newAssignee,
        title: newTitle.trim() || undefined,
        prompt: newPrompt.trim(),
        priority: newPriority,
        tags: newTags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        initialStatus,
        injectProfile: newInject,
        spaceMode:
          newSpaceMode === "auto"
            ? "auto"
            : newSpaceMode === "none"
              ? "none"
              : Number(newSpaceMode),
      });
      setNewTitle("");
      setNewPrompt("");
      setNewTags("");
      setCreateOpen(false);
      if (res.task.spaceId) {
        setFilterSpace(String(res.task.spaceId));
      }
      setSelectedCode(res.task.code);
    } catch (err) {
      setErrMsg((err as Error).message);
    }
  };

  const openQuickCreate = (status: "backlog" | "queued") => {
    void status;
    setCreateOpen(true);
  };

  const handleDropOnColumn = async (col: (typeof COLUMNS)[number]) => {
    setDragOverCol(null);
    if (!dragCode) return;
    const code = dragCode;
    setDragCode(null);
    const task = tasks.find((t) => t.code === code);
    if (!task) return;
    if (kanbanColumnForStatus(task.status) === col.id) return;
    setErrMsg("");
    try {
      await window.museApi.taskUpdate(code, { status: col.targetStatus });
    } catch (err) {
      setErrMsg((err as Error).message);
    }
  };

  const handleSaveDrawerMeta = async () => {
    if (!selectedTask) return;
    setDrawerBusy(true);
    try {
      await window.museApi.taskUpdate(selectedTask.code, {
        title: editTitle.trim(),
        prompt: editPrompt.trim(),
        tags: editTags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleAddComment = async (triggerFollowUp: boolean) => {
    if (!selectedTask || !commentText.trim()) return;
    setDrawerBusy(true);
    setErrMsg("");
    try {
      await window.museApi.taskComment(selectedTask.code, {
        text: commentText.trim(),
        triggerFollowUp,
      });
      setCommentText("");
    } catch (err) {
      setErrMsg((err as Error).message);
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleDeleteCard = async () => {
    if (!selectedTask) return;
    if (!window.confirm(`Hapus kartu tugas ${selectedTask.code}?`)) return;
    await window.museApi.taskDelete(selectedTask.code);
    setSelectedCode(null);
  };

  const handleCreateBatch = async () => {
    if (!batchPrompts.trim()) return;
    setErrMsg("");
    try {
      await window.museApi.batchCreate({
        name: batchName.trim() || "Batch Prompt",
        rawPrompts: batchPrompts,
        targetAccountId: batchTarget,
        injectProfile: batchInject,
      });
      setBatchPrompts("");
      setViewMode("kanban");
    } catch (err) {
      setErrMsg((err as Error).message);
    }
  };

  return (
    <div className="relative flex h-full flex-col bg-[#F6F4EF]">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-5 py-3">
        <div>
          <h1 className="text-base font-bold text-stone-900">
            Papan Tugas Kanban &amp; Batch Runner
          </h1>
          <p className="text-[11px] text-stone-500">
            Seret kartu dari <strong>Backlog → Antrean</strong> untuk langsung menugaskan ke Muse,
            atau biarkan AI memperbarui status kartunya sendiri.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg bg-stone-100 p-0.5">
            <button
              onClick={() => setViewMode("kanban")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === "kanban" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
              }`}
            >
              <Kanban className="h-3.5 w-3.5" />
              Kanban
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === "list" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Daftar ({tasks.length})
            </button>
            <button
              onClick={() => setViewMode("batch")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === "batch" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Batch ({batches.length})
            </button>
          </div>

          <button
            onClick={() => {
              setNewSpaceMode(filterSpace !== "all" ? filterSpace : "auto");
              setCreateOpen(true);
            }}
            disabled={accounts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Buat Tugas
          </button>
        </div>
      </header>

      {/* Filter toolbar */}
      {viewMode !== "batch" && (
        <div className="flex flex-wrap items-center gap-2.5 border-b border-stone-200 bg-white/80 px-5 py-2">
          <select
            value={filterSpace}
            onChange={(e) => setFilterSpace(e.target.value)}
            className="rounded-lg border border-amber-300 bg-amber-50/70 px-2.5 py-1 text-xs font-semibold text-amber-950 outline-none focus:border-stone-900"
            title="Pilih papan Kanban per Space / Proyek"
          >
            <option value="all">Semua Space ({tasks.length})</option>
            {spaces.map((sp) => {
              const cnt = tasks.filter((t) => t.spaceId === sp.id).length;
              return (
                <option key={sp.id} value={String(sp.id)}>
                  Space #{sp.id}: {sp.name} ({cnt})
                </option>
              );
            })}
            <option value="none">
              Umum / Tanpa Space ({tasks.filter((t) => !t.spaceId).length})
            </option>
          </select>

          {filterSpace !== "all" && filterSpace !== "none" && (
            <button
              type="button"
              onClick={() => onOpenSpace(Number(filterSpace))}
              className="rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-50"
            >
              Buka Chat Space #{filterSpace} →
            </button>
          )}

          <div className="relative w-52">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-stone-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari kode, judul, atau tag…"
              className="w-full rounded-lg border border-stone-300 bg-white pl-8 pr-3 py-1 text-xs outline-none focus:border-stone-900"
            />
          </div>

          <select
            value={filterAssignee}
            onChange={(e) => setFilterAssignee(e.target.value)}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium"
          >
            <option value="all">Semua Karyawan</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} (@{a.memberName})
              </option>
            ))}
          </select>

          <select
            value={filterPriority}
            onChange={(e) => setFilterPriority(e.target.value)}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium"
          >
            <option value="all">Semua Prioritas</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <span className="ml-auto text-[11px] text-stone-500">
            Menampilkan {filteredTasks.length} dari {tasks.length} kartu
          </span>
        </div>
      )}

      {errMsg && (
        <div className="border-b border-rose-200 bg-rose-50 px-5 py-2 text-xs text-rose-700">
          {errMsg}
        </div>
      )}

      {/* KANBAN BOARD */}
      {viewMode === "kanban" && (
        <div className="flex-1 overflow-x-auto overflow-y-hidden p-4">
          <div className="flex h-full min-w-[1120px] gap-3.5">
            {COLUMNS.map((col) => {
              const colCards = filteredTasks.filter(
                (t) => kanbanColumnForStatus(t.status) === col.id,
              );
              const isOver = dragOverCol === col.id;
              return (
                <div
                  key={col.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverCol !== col.id) setDragOverCol(col.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverCol === col.id) setDragOverCol(null);
                  }}
                  onDrop={() => void handleDropOnColumn(col)}
                  className={`flex h-full w-64 flex-1 flex-col rounded-2xl border border-t-4 ${col.accent} transition ${
                    isOver
                      ? "border-stone-900 bg-amber-50/70 ring-2 ring-amber-300"
                      : "border-stone-200/90 bg-stone-100/70"
                  }`}
                >
                  <div className="flex items-center justify-between px-3 py-2.5 border-b border-stone-200/70">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-stone-900">{col.title}</span>
                        <span className="rounded-full bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-700">
                          {colCards.length}
                        </span>
                      </div>
                      <div className="text-[10px] text-stone-500">{col.hint}</div>
                    </div>
                    {(col.id === "backlog" || col.id === "queued") && accounts.length > 0 && (
                      <button
                        onClick={() => openQuickCreate(col.id === "queued" ? "queued" : "backlog")}
                        className="rounded-md p-1 text-stone-500 hover:bg-white hover:text-stone-900"
                        title="Tambah kartu baru"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
                    {colCards.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-stone-300/80 p-4 text-center text-[11px] text-stone-400">
                        Lepas kartu di sini
                      </div>
                    ) : (
                      colCards.map((card) => {
                        const pri = PRIORITY_STYLE[card.priority || "medium"];
                        const isSelected = selectedTask?.code === card.code;
                        return (
                          <div
                            key={card.code}
                            draggable
                            onDragStart={() => setDragCode(card.code)}
                            onDragEnd={() => {
                              setDragCode(null);
                              setDragOverCol(null);
                            }}
                            onClick={() => setSelectedCode(card.code)}
                            className={`cursor-pointer rounded-xl border bg-white p-3 shadow-2xs transition hover:border-stone-400 ${
                              isSelected ? "border-stone-900 ring-1 ring-stone-900" : "border-stone-200"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-mono text-[11px] font-bold text-stone-500">
                                {card.code}
                              </span>
                              <div className="flex items-center gap-1">
                                {(card.status === "failed" ||
                                  card.status === "needs_human" ||
                                  card.status === "cancelled") && (
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                                      STATUS_BADGE[card.status]
                                    }`}
                                  >
                                    {card.status}
                                  </span>
                                )}
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${pri.cls}`}
                                >
                                  {pri.label}
                                </span>
                              </div>
                            </div>

                            <div className="mt-1.5 text-xs font-bold leading-snug text-stone-900 line-clamp-2">
                              {card.title}
                            </div>
                            <div className="mt-1 text-[11px] text-stone-500 line-clamp-2">
                              {card.prompt}
                            </div>

                            {card.tags.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {card.tags.slice(0, 3).map((tg) => (
                                  <span
                                    key={tg}
                                    className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="mt-2.5 flex items-center justify-between pt-2 border-t border-stone-100 text-[10px] text-stone-500">
                              <span className="truncate font-semibold text-stone-700">
                                @{card.memberName}
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                {card.spaceId && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenSpace(card.spaceId!);
                                    }}
                                    className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"
                                    title="Buka mirror chat di Space"
                                  >
                                    Space #{card.spaceId}
                                  </button>
                                )}
                                {card.comments.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5">
                                    <MessageCircle className="h-3 w-3" />
                                    {card.comments.length}
                                  </span>
                                )}
                                {card.libraryItemIds.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5">
                                    <Paperclip className="h-3 w-3" />
                                    {card.libraryItemIds.length}
                                  </span>
                                )}
                                {card.status === "backlog" && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void window.museApi.taskUpdate(card.code, {
                                        status: "queued",
                                      });
                                    }}
                                    className="inline-flex items-center gap-0.5 rounded bg-stone-900 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-stone-700"
                                    title="Masukkan antrean sekarang"
                                  >
                                    <Play className="h-2.5 w-2.5" />
                                    Jalan
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* LIST VIEW */}
      {viewMode === "list" && (
        <div className="flex-1 overflow-y-auto p-5">
          <div className="mx-auto max-w-5xl rounded-2xl border border-stone-200 bg-white overflow-hidden">
            {filteredTasks.length === 0 ? (
              <div className="p-8 text-center text-xs text-stone-400">
                Belum ada tugas pada filter ini.
              </div>
            ) : (
              <div className="divide-y divide-stone-100">
                {filteredTasks.map((t) => (
                  <div
                    key={t.code}
                    onClick={() => setSelectedCode(t.code)}
                    className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 hover:bg-amber-50/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-stone-900">{t.code}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            STATUS_BADGE[t.status]
                          }`}
                        >
                          {t.status}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            PRIORITY_STYLE[t.priority || "medium"].cls
                          }`}
                        >
                          {PRIORITY_STYLE[t.priority || "medium"].label}
                        </span>
                        <span className="truncate text-xs font-bold text-stone-800">{t.title}</span>
                      </div>
                      <div className="mt-0.5 truncate text-xs text-stone-500">{t.prompt}</div>
                    </div>
                    <div className="text-right text-[11px] text-stone-500 shrink-0">
                      <div className="font-semibold text-stone-700">@{t.memberName}</div>
                      <div>{t.createdAt.slice(11, 19)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* BATCH VIEW */}
      {viewMode === "batch" && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-3xl space-y-5">
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3">
              <h2 className="text-sm font-bold text-stone-900">Buat Batch Prompt Baru</h2>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs">
                  <span className="font-semibold text-stone-700">Nama Batch</span>
                  <input
                    value={batchName}
                    onChange={(e) => setBatchName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="text-xs">
                  <span className="font-semibold text-stone-700">Distribusi Akun</span>
                  <select
                    value={batchTarget}
                    onChange={(e) => setBatchTarget(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  >
                    <option value="auto">Otomatis (Bagi Rata ke Semua Akun)</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        Hanya {a.label} (@{a.memberName})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Daftar Prompt (1 baris = 1 prompt, atau pisahkan blok panjang dengan baris{" "}
                  <code>---</code>)
                </label>
                <textarea
                  rows={8}
                  value={batchPrompts}
                  onChange={(e) => setBatchPrompts(e.target.value)}
                  placeholder={
                    "Buat ide thumbnail produk kopi\nBuat 5 caption Instagram kopi pagi\nBuat script Reels 15 detik"
                  }
                  className="w-full rounded-xl border border-stone-300 bg-stone-50 p-3 text-sm outline-none focus:border-stone-900 focus:bg-white"
                />
              </div>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs text-stone-700">
                  <input
                    type="checkbox"
                    checked={batchInject}
                    onChange={(e) => setBatchInject(e.target.checked)}
                  />
                  Suntikkan IDENTITY / SOUL / SKILLS pada setiap prompt
                </label>
                <button
                  onClick={() => void handleCreateBatch()}
                  disabled={!batchPrompts.trim() || accounts.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  Jalankan Batch
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              {batches.map((b) => {
                const bTasks = b.taskCodes
                  .map((c) => tasks.find((t) => t.code === c))
                  .filter((t): t is TaskTicket => Boolean(t));
                const doneCount = bTasks.filter((t) => t.status === "done").length;
                return (
                  <div
                    key={b.id}
                    className="rounded-2xl border border-stone-200 bg-white p-4 flex items-center justify-between"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-stone-900">{b.name}</span>
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                          {doneCount}/{b.taskCodes.length} selesai
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-stone-500">
                        Status: {b.status} · Kode: {b.taskCodes.join(", ")}
                      </div>
                    </div>
                    {b.status === "running" && (
                      <button
                        onClick={() => void window.museApi.batchCancel(b.id)}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                      >
                        Batalkan Batch
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* SLIDE-OVER CARD DETAIL DRAWER */}
      {selectedTask && (
        <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-xl flex-col border-l border-stone-200 bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold text-stone-900">
                {selectedTask.code}
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  STATUS_BADGE[selectedTask.status]
                }`}
              >
                {selectedTask.status}
              </span>
              {selectedTask.parentCode && (
                <button
                  onClick={() => setSelectedCode(selectedTask.parentCode!)}
                  className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-200"
                >
                  Sub dari {selectedTask.parentCode}
                </button>
              )}
              {selectedTask.spaceId && (
                <button
                  onClick={() => {
                    setSelectedCode(null);
                    onOpenSpace(selectedTask.spaceId!);
                  }}
                  className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-200"
                >
                  Buka Space #{selectedTask.spaceId} →
                </button>
              )}
            </div>
            <button
              onClick={() => setSelectedCode(null)}
              className="rounded-lg p-1 text-stone-500 hover:bg-stone-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Controls row: Status, Assignee, Priority */}
            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <label>
                <span className="font-semibold text-stone-600">Kolom / Status</span>
                <select
                  value={selectedTask.status}
                  onChange={(e) =>
                    void window.museApi.taskUpdate(selectedTask.code, {
                      status: e.target.value as TaskStatus,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-medium"
                >
                  <option value="backlog">Backlog</option>
                  <option value="queued">Antrean (Queued)</option>
                  <option value="review">Review / Cek</option>
                  <option value="done">Selesai (Done)</option>
                  <option value="cancelled">Dibatalkan</option>
                </select>
              </label>

              <label>
                <span className="font-semibold text-stone-600">Assignee</span>
                <select
                  value={selectedTask.accountId}
                  onChange={(e) =>
                    void window.museApi.taskUpdate(selectedTask.code, {
                      employeeRef: e.target.value,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-medium"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} (@{a.memberName})
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span className="font-semibold text-stone-600">Prioritas</span>
                <select
                  value={selectedTask.priority}
                  onChange={(e) =>
                    void window.museApi.taskUpdate(selectedTask.code, {
                      priority: e.target.value as TaskPriority,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-medium"
                >
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </label>
            </div>

            {/* Editable Title, Tags & Prompt */}
            <div className="space-y-2.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 text-xs">
              <label className="block">
                <span className="font-semibold text-stone-700">Judul Kartu</span>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold"
                />
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Mirror Progress ke Space</span>
                <select
                  value={newSpaceMode}
                  onChange={(e) => setNewSpaceMode(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 px-2.5 py-2 text-xs font-medium"
                >
                  <option value="auto">Otomatis Buat Space Baru (Kanban + Chat Style)</option>
                  {spaces.map((sp) => (
                    <option key={sp.id} value={String(sp.id)}>
                      Gabung Space #{sp.id}: {sp.name}
                    </option>
                  ))}
                  <option value="none">Kanban Saja (Tanpa Space)</option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold text-stone-700">Tag (pisahkan koma)</span>
                <input
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder="konten, riset, urgent"
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs"
                />
              </label>
              <label className="block">
                <span className="font-semibold text-stone-700">Prompt / Brief</span>
                <textarea
                  rows={4}
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white p-2.5 text-xs leading-relaxed"
                />
              </label>
              <div className="flex items-center justify-between pt-1">
                <div className="flex gap-1.5">
                  {(selectedTask.status === "queued" || selectedTask.status === "running") && (
                    <button
                      onClick={() => void window.museApi.taskCancel(selectedTask.code)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Batalkan
                    </button>
                  )}
                  <button
                    onClick={() => void window.museApi.taskRerun(selectedTask.code)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Jalankan Ulang
                  </button>
                </div>
                <button
                  onClick={() => void handleSaveDrawerMeta()}
                  disabled={drawerBusy}
                  className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  <Save className="h-3.5 w-3.5" />
                  Simpan Perubahan
                </button>
              </div>
            </div>

            {selectedTask.error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <strong>Error:</strong> {selectedTask.error}
              </div>
            )}

            {selectedTask.reply && (
              <div className="rounded-xl border border-stone-200 bg-white p-3.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-stone-400 mb-1.5">
                  Jawaban Muse
                </div>
                <div className="whitespace-pre-wrap text-xs leading-relaxed text-stone-800">
                  {selectedTask.reply}
                </div>
              </div>
            )}

            {selectedTask.libraryItemIds.length > 0 && (
              <div className="rounded-xl border border-stone-200 bg-white p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-stone-800">
                    Media Tersimpan ({selectedTask.libraryItemIds.length})
                  </span>
                  <button
                    onClick={onOpenLibrary}
                    className="text-xs font-semibold text-amber-700 hover:underline"
                  >
                    Buka di Library →
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {selectedTask.libraryItemIds.map((id) => (
                    <img
                      key={id}
                      src={`muse-media://${id}`}
                      alt={id}
                      className="h-24 w-full rounded-lg object-cover border border-stone-200"
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Comments & Follow-up Timeline */}
            <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-3">
              <div className="text-xs font-bold text-stone-800">
                Aktivitas &amp; Komentar ({selectedTask.comments.length})
              </div>
              <div className="max-h-48 overflow-y-auto space-y-2">
                {selectedTask.comments.length === 0 ? (
                  <div className="text-xs text-stone-400">Belum ada komentar atau catatan update.</div>
                ) : (
                  selectedTask.comments.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-lg border border-stone-100 bg-stone-50 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between text-[10px] text-stone-500">
                        <span className="font-bold text-stone-800">
                          {c.author} ({c.authorKind})
                        </span>
                        <span>{c.createdAt.slice(11, 19)}</span>
                      </div>
                      <div className="mt-1 whitespace-pre-wrap text-stone-700">{c.text}</div>
                    </div>
                  ))
                )}
              </div>

              <MentionTextarea
                rows={2}
                value={commentText}
                onChange={setCommentText}
                candidates={mentionCandidates}
                placeholder="Tulis catatan progres atau instruksi revisi lanjutan (ketik @ untuk sebut anggota)…"
                className="w-full rounded-lg border border-stone-300 bg-stone-50 p-2 text-xs outline-none focus:border-stone-900 focus:bg-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => void handleAddComment(false)}
                  disabled={drawerBusy || !commentText.trim()}
                  className="rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                >
                  Simpan Catatan
                </button>
                <button
                  onClick={() => void handleAddComment(true)}
                  disabled={drawerBusy || !commentText.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <Send className="h-3 w-3" />
                  Kirim Follow-up ke Muse
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 bg-stone-50">
            <button
              onClick={() => void handleDeleteCard()}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Hapus Kartu
            </button>
            <button
              onClick={() => setSelectedCode(null)}
              className="rounded-lg border border-stone-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* CREATE TASK MODAL */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-stone-900">Buat Kartu Tugas Kanban</h2>
              <button
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-stone-500 hover:bg-stone-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block">
                <span className="font-semibold text-stone-700">Judul Singkat (opsional)</span>
                <input
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Contoh: Riset 3 hook video kopi pagi"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-semibold text-stone-700">Assignee (Karyawan Muse)</span>
                  <select
                    value={newAssignee}
                    onChange={(e) => setNewAssignee(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-stone-300 px-2.5 py-2 text-xs font-medium"
                  >
                    <option value="auto">Otomatis (Antrean Terpendek)</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label} (@{a.memberName})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="font-semibold text-stone-700">Prioritas</span>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
                    className="mt-1 w-full rounded-xl border border-stone-300 px-2.5 py-2 text-xs font-medium"
                  >
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="font-semibold text-stone-700">Mirror Progress ke Space</span>
                <select
                  value={newSpaceMode}
                  onChange={(e) => setNewSpaceMode(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 px-2.5 py-2 text-xs font-medium"
                >
                  <option value="auto">Otomatis Buat Space Baru (Kanban + Chat Style)</option>
                  {spaces.map((sp) => (
                    <option key={sp.id} value={String(sp.id)}>
                      Gabung Space #{sp.id}: {sp.name}
                    </option>
                  ))}
                  <option value="none">Kanban Saja (Tanpa Space)</option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold text-stone-700">Tag (pisahkan koma)</span>
                <input
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="konten, video, riset"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2 text-xs outline-none focus:border-stone-900"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-stone-700">Prompt / Instruksi Tugas</span>
                <MentionTextarea
                  wrapperClassName="mt-1"
                  rows={4}
                  value={newPrompt}
                  onChange={setNewPrompt}
                  candidates={mentionCandidates}
                  placeholder="Tulis instruksi lengkap untuk karyawan Muse (ketik @ untuk sebut anggota)…"
                  className="w-full rounded-xl border border-stone-300 p-3 text-sm outline-none focus:border-stone-900"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-stone-700">
                <input
                  type="checkbox"
                  checked={newInject}
                  onChange={(e) => setNewInject(e.target.checked)}
                />
                Suntikkan profil (IDENTITY / SOUL / MEMORY / SKILLS)
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-stone-100">
              <button
                onClick={() => void handleCreateTask("backlog")}
                disabled={!newPrompt.trim()}
                className="rounded-xl border border-stone-300 px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-50"
              >
                Simpan ke Backlog
              </button>
              <button
                onClick={() => void handleCreateTask("queued")}
                disabled={!newPrompt.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                Buat &amp; Jalankan
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
