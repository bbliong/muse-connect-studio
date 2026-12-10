import React, { useEffect, useMemo, useRef, useState } from "react";
import { applyMentionSelection, findActiveMention } from "../../shared/routing";

export interface MentionCandidate {
  handle: string;
  label?: string;
  detail?: string;
}

interface MentionTextareaProps {
  value: string;
  onChange: (value: string) => void;
  candidates: MentionCandidate[];
  rows?: number;
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  popupPosition?: "top" | "bottom";
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

export function MentionTextarea({
  value,
  onChange,
  candidates,
  rows = 2,
  placeholder,
  className = "",
  wrapperClassName = "",
  disabled,
  autoFocus,
  popupPosition = "top",
  onKeyDown,
}: MentionTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const mention = useMemo(() => findActiveMention(value, cursorPos), [value, cursorPos]);

  const filtered = useMemo(() => {
    if (!mention) return [];
    if (dismissedAt !== null && dismissedAt === mention.start) return [];
    const qRaw = mention.query.toLowerCase();
    const qTrim = qRaw.trim();
    if (
      qRaw.endsWith(" ") &&
      candidates.some((c) => c.handle.toLowerCase() === qTrim)
    ) {
      return [];
    }
    return candidates.filter((c) => {
      if (!qTrim) return true;
      return (
        c.handle.toLowerCase().includes(qTrim) ||
        (c.label && c.label.toLowerCase().includes(qTrim))
      );
    });
  }, [candidates, dismissedAt, mention]);

  useEffect(() => {
    setActiveIndex(0);
  }, [mention?.start, mention?.query]);

  const popupOpen = Boolean(mention && filtered.length > 0);
  const safeIndex = filtered.length > 0 ? activeIndex % filtered.length : 0;

  const selectCandidate = (cand: MentionCandidate) => {
    if (!mention) return;
    const { nextText, nextCursor } = applyMentionSelection(value, mention, cand.handle);
    setDismissedAt(null);
    onChange(nextText);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
      setCursorPos(nextCursor);
    });
  };

  const syncCursor = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart ?? el.value.length;
    setCursorPos(pos);
    if (dismissedAt !== null && (!mention || mention.start !== dismissedAt)) {
      setDismissedAt(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (popupOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filtered.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
        e.preventDefault();
        selectCandidate(filtered[safeIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (mention) setDismissedAt(mention.start);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const posClass = popupPosition === "bottom" ? "top-full mt-1.5" : "bottom-full mb-1.5";

  return (
    <div className={`relative ${wrapperClassName}`}>
      {popupOpen && (
        <div
          className={`absolute left-0 ${posClass} z-50 w-72 max-w-full overflow-hidden rounded-xl border border-stone-200 bg-white shadow-lg`}
        >
          <div className="border-b border-stone-100 bg-stone-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-stone-500">
            Sebut Anggota (@mention) · Tab/Enter pilih
          </div>
          <div className="max-h-52 overflow-y-auto py-1">
            {filtered.map((c, idx) => {
              const active = idx === safeIndex;
              return (
                <button
                  key={c.handle}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectCandidate(c);
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                    active
                      ? "bg-amber-50 text-stone-900"
                      : "text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-amber-800">@{c.handle}</span>
                    {c.label && c.label.toLowerCase() !== c.handle.toLowerCase() && (
                      <span className="ml-1.5 text-[11px] text-stone-500">({c.label})</span>
                    )}
                  </div>
                  {c.detail && (
                    <span className="shrink-0 truncate max-w-[110px] text-[10px] text-stone-400">
                      {c.detail}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <textarea
        ref={textareaRef}
        rows={rows}
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          setDismissedAt(null);
          setCursorPos(e.target.selectionStart ?? e.target.value.length);
          onChange(e.target.value);
        }}
        onClick={(e) => syncCursor(e.currentTarget)}
        onKeyUp={(e) => syncCursor(e.currentTarget)}
        onSelect={(e) => syncCursor(e.currentTarget)}
        onKeyDown={handleKeyDown}
        className={className}
      />
    </div>
  );
}
