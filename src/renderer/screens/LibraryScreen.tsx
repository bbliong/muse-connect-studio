import { useState } from "react";
import { FolderOpen, Heart, Search, Trash2, X } from "lucide-react";
import type { LibraryItem } from "../../shared/types";

interface LibraryScreenProps {
  items: LibraryItem[];
}

export function LibraryScreen({ items }: LibraryScreenProps) {
  const [filter, setFilter] = useState<"all" | "image" | "video" | "favorite">("all");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<LibraryItem | null>(null);

  const visible = items.filter((it) => {
    if (filter === "image" && it.kind !== "image") return false;
    if (filter === "video" && it.kind !== "video") return false;
    if (filter === "favorite" && !it.favorite) return false;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      return (
        it.prompt.toLowerCase().includes(q) ||
        (it.accountLabel || "").toLowerCase().includes(q) ||
        it.fileName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="flex h-full flex-col bg-[#F6F4EF]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-6 py-3.5">
        <div>
          <h1 className="text-lg font-bold text-stone-900">Library Media Lokal</h1>
          <p className="text-xs text-stone-500">
            Gambar dan video dari tab Muse serta GPU/Colab Worker tersimpan otomatis di disk PC
            Anda.
          </p>
        </div>
        <button
          onClick={() => void window.museApi.libraryOpenFolder()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Buka Folder Library
        </button>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white/70 px-6 py-2.5">
        <div className="flex gap-1.5">
          {[
            { id: "all", label: `Semua (${items.length})` },
            { id: "image", label: "Gambar" },
            { id: "video", label: "Video" },
            { id: "favorite", label: "Favorit" },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id as typeof filter)}
              className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                filter === f.id
                  ? "bg-stone-900 text-white"
                  : "bg-stone-100 text-stone-600 hover:bg-stone-200"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-stone-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari prompt atau akun…"
            className="w-full rounded-lg border border-stone-300 bg-white pl-8 pr-3 py-1 text-xs outline-none focus:border-stone-900"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-stone-400">
            <p>Belum ada media tersimpan.</p>
            <p className="mt-1 text-xs">
              Media akan tersimpan otomatis saat tugas selesai atau lewat tombol Pindai Media di tab
              akun.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {visible.map((item) => (
              <div
                key={item.id}
                className="group overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xs flex flex-col"
              >
                <div
                  onClick={() => setPreview(item)}
                  className="relative h-44 w-full cursor-pointer bg-stone-100 overflow-hidden"
                >
                  {item.kind === "video" ? (
                    <video
                      src={`muse-media://${item.id}`}
                      className="h-full w-full object-cover"
                      muted
                      preload="metadata"
                    />
                  ) : (
                    <img
                      src={`muse-media://${item.id}`}
                      alt={item.prompt}
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                  )}
                  <span className="absolute left-2 top-2 rounded-md bg-black/65 px-2 py-0.5 text-[10px] font-semibold uppercase text-white">
                    {item.kind}
                  </span>
                </div>
                <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                  <div>
                    <p className="line-clamp-2 text-xs font-medium text-stone-800">
                      {item.prompt || item.fileName}
                    </p>
                    <p className="mt-1 text-[10px] text-stone-400">
                      {item.accountLabel || "Lokal"} · {formatSize(item.bytes)}
                    </p>
                  </div>
                  <div className="flex items-center justify-between pt-1 border-t border-stone-100">
                    <button
                      onClick={() => void window.museApi.libraryFavorite(item.id)}
                      className={`rounded-md p-1 transition ${
                        item.favorite ? "text-rose-500" : "text-stone-400 hover:text-stone-700"
                      }`}
                      title="Favorit"
                    >
                      <Heart className={`h-4 w-4 ${item.favorite ? "fill-rose-500" : ""}`} />
                    </button>
                    <button
                      onClick={() => void window.museApi.libraryTrash(item.id)}
                      className="rounded-md p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
                      title="Pindah ke Recycle Bin"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6">
          <div className="relative max-h-[90vh] max-w-4xl w-full overflow-hidden rounded-2xl bg-white shadow-2xl flex flex-col">
            <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
              <div className="truncate text-xs font-bold text-stone-800">{preview.fileName}</div>
              <button
                onClick={() => setPreview(null)}
                className="rounded-lg p-1 text-stone-500 hover:bg-stone-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-stone-950 flex items-center justify-center p-4">
              {preview.kind === "video" ? (
                <video
                  src={`muse-media://${preview.id}`}
                  controls
                  autoPlay
                  className="max-h-[70vh] rounded-lg"
                />
              ) : (
                <img
                  src={`muse-media://${preview.id}`}
                  alt={preview.prompt}
                  className="max-h-[70vh] rounded-lg object-contain"
                />
              )}
            </div>
            <div className="border-t border-stone-200 bg-white px-4 py-2.5 text-xs text-stone-600">
              {preview.prompt}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
