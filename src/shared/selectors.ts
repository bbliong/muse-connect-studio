import type { SelectorConfig } from "./types";

export const DEFAULT_SELECTORS: SelectorConfig = {
  input: [
    "textarea[placeholder]",
    "textarea",
    "[role='textbox'][contenteditable='true']",
    "[contenteditable='true']",
    "[role='textbox']",
  ],
  sendButton: [
    "button[type='submit']",
    "button[aria-label*='Send' i]",
    "button[aria-label*='Kirim' i]",
    "button[aria-label*='Submit' i]",
    "button[data-testid*='send' i]",
  ],
  stopButton: [
    "button[aria-label*='Stop' i]",
    "button[aria-label*='Hentikan' i]",
    "[data-testid*='stop' i]",
  ],
  messageContainer: ["main", "[role='log']", "[role='main']"],
  assistantMessage: [
    "[data-message-author-role='assistant']",
    "[data-role='assistant']",
    "article",
    "[class*='assistant' i]",
    "[class*='markdown' i]",
  ],
  loginIndicators: [
    "input[type='password']",
    "a[href*='login' i]",
    "button[aria-label*='Log in' i]",
  ],
};

const REQUIRED_KEYS: readonly (keyof SelectorConfig)[] = [
  "input",
  "sendButton",
  "stopButton",
  "messageContainer",
  "assistantMessage",
  "loginIndicators",
];

/**
 * Validates user-supplied selector configuration without relying on Electron or DOM APIs.
 */
export function validateSelectors(
  raw: unknown,
): { ok: true; value: SelectorConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Konfigurasi selector harus berupa objek JSON." };
  }
  const rec = raw as Record<string, unknown>;
  const out: Partial<SelectorConfig> = {};

  for (const key of REQUIRED_KEYS) {
    const arr = rec[key];
    if (!Array.isArray(arr)) {
      return { ok: false, error: `Field "${key}" harus berupa array string.` };
    }
    const cleaned = arr
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.trim())
      .filter((x) => x.length > 0);
    if (cleaned.length === 0) {
      return { ok: false, error: `Field "${key}" minimal harus punya 1 selector.` };
    }
    out[key] = cleaned;
  }

  return { ok: true, value: out as SelectorConfig };
}
