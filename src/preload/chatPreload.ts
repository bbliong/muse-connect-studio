import { ipcRenderer } from "electron";
import { cleanExtractedReplyText } from "../shared/routing";
import type { DomInspectResult, ExtractedMediaRef, SelectorConfig } from "../shared/types";

interface ChatCmd {
  reqId: string;
  action:
    | "prepare-send"
    | "prepare-and-send"
    | "click-send"
    | "observe-reply"
    | "new-chat"
    | "inspect"
    | "identity"
    | "scan-media";
  payload?: unknown;
}

function isVisible(el: Element): boolean {
  const html = el as HTMLElement;
  const style = window.getComputedStyle(html);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = html.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findFirst(selectors: string[]): { el: HTMLElement | null; selector: string | null } {
  for (const sel of selectors) {
    try {
      const list = Array.from(document.querySelectorAll(sel));
      const vis = list.find((item) => isVisible(item));
      if (vis) return { el: vis as HTMLElement, selector: sel };
      if (list[0]) return { el: list[0] as HTMLElement, selector: sel };
    } catch {
      /* ignore invalid selector */
    }
  }
  return { el: null, selector: null };
}

function findAll(selectors: string[]): { els: HTMLElement[]; selector: string | null } {
  for (const sel of selectors) {
    try {
      const list = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
      if (list.length > 0) return { els: list, selector: sel };
    } catch {
      /* ignore invalid selector */
    }
  }
  return { els: [], selector: null };
}

function isButtonEnabled(el: HTMLElement): boolean {
  const btn = el as HTMLButtonElement;
  if (btn.disabled || el.hasAttribute("disabled")) return false;
  if (el.getAttribute("aria-disabled") === "true") return false;
  return true;
}

function findBestSendButton(
  selectors: SelectorConfig,
  inputEl?: HTMLElement | null,
): { el: HTMLElement | null; selector: string | null } {
  for (const sel of selectors.sendButton) {
    try {
      const list = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
      const enabledVis = list.find((b) => isVisible(b) && isButtonEnabled(b));
      if (enabledVis) return { el: enabledVis, selector: sel };
    } catch {
      /* ignore invalid selector */
    }
  }

  if (inputEl) {
    const scopeRoot =
      (inputEl.closest("form") as HTMLElement | null) ||
      inputEl.parentElement?.parentElement?.parentElement ||
      inputEl.parentElement?.parentElement ||
      inputEl.parentElement;
    if (scopeRoot && scopeRoot !== document.body) {
      const candidates = Array.from(
        scopeRoot.querySelectorAll("button, [role='button']"),
      ) as HTMLElement[];
      const enabled = candidates.filter((b) => isVisible(b) && isButtonEnabled(b));
      if (enabled.length > 0) {
        const preferred =
          enabled.find((b) =>
            /send|kirim|submit|arrow|up/i.test(
              `${b.getAttribute("aria-label") || ""} ${b.getAttribute("title") || ""} ${b.getAttribute("data-testid") || ""}`,
            ),
          ) ||
          enabled.find((b) => (b as HTMLButtonElement).type === "submit") ||
          enabled[enabled.length - 1];
        if (preferred) {
          return { el: preferred, selector: "composer-nearby-button" };
        }
      }
    }
  }

  return findFirst(selectors.sendButton);
}

function extractMediaFromElement(root: Element): ExtractedMediaRef[] {
  const out: ExtractedMediaRef[] = [];
  const seen = new Set<string>();

  const pushUrl = (raw: string | null | undefined, kind: ExtractedMediaRef["kind"]) => {
    if (!raw) return;
    const url = raw.trim();
    if (!url || seen.has(url)) return;
    if (url.startsWith("data:image/svg")) return;
    if (
      !url.startsWith("http://") &&
      !url.startsWith("https://") &&
      !url.startsWith("data:") &&
      !url.startsWith("blob:")
    ) {
      return;
    }
    seen.add(url);
    out.push({ url, kind });
  };

  root.querySelectorAll("img").forEach((img) => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w > 0 && w < 48 && h > 0 && h < 48) return;
    pushUrl(img.currentSrc || img.src, "image");
  });

  root.querySelectorAll("video").forEach((vid) => {
    pushUrl(vid.currentSrc || vid.src, "video");
    vid.querySelectorAll("source").forEach((s) => pushUrl(s.src, "video"));
  });

  root.querySelectorAll("a[download], a[href]").forEach((a) => {
    const href = (a as HTMLAnchorElement).href;
    if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(href)) {
      pushUrl(href, "image");
    } else if (/\.(mp4|webm|mov)(\?|$)/i.test(href)) {
      pushUrl(href, "video");
    }
  });

  return out;
}

async function materializeBlobMediaRefs(refs: ExtractedMediaRef[]): Promise<ExtractedMediaRef[]> {
  const out: ExtractedMediaRef[] = [];
  for (const ref of refs) {
    if (!ref.url.startsWith("blob:")) {
      out.push(ref);
      continue;
    }
    try {
      const resp = await fetch(ref.url);
      if (!resp.ok) continue;
      const blob = await resp.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(reader.error || new Error("FileReader error"));
        reader.readAsDataURL(blob);
      });
      if (dataUrl.startsWith("data:")) {
        out.push({ ...ref, url: dataUrl });
      }
    } catch {
      /* ignore inaccessible blob urls */
    }
  }
  return out;
}

function extractLastAssistantMessage(selectors: SelectorConfig): {
  count: number;
  text: string;
  mediaUrls: ExtractedMediaRef[];
} {
  const { els } = findAll(selectors.assistantMessage);
  if (els.length === 0) return { count: 0, text: "", mediaUrls: [] };
  const last = els[els.length - 1];
  return {
    count: els.length,
    text: (last.innerText || last.textContent || "").trim(),
    mediaUrls: extractMediaFromElement(last),
  };
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "LI",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TR",
  "HR",
  "HEADER",
  "FOOTER",
  "MAIN",
  "ASIDE",
  "TABLE",
]);

const PARAGRAPH_BREAK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "UL", "OL"]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE"]);

function extractReadableText(root: Element, skipRoot: HTMLElement | null): string {
  const buf: string[] = [];

  const endsWithNewline = () => {
    for (let i = buf.length - 1; i >= 0; i--) {
      const s = buf[i];
      if (!s) continue;
      return s.endsWith("\n");
    }
    return true;
  };

  const pushNewline = (doubleBreak = false) => {
    const joined = buf.slice(-2).join("");
    if (doubleBreak) {
      if (!joined.endsWith("\n\n")) {
        buf.push(joined.endsWith("\n") ? "\n" : "\n\n");
      }
    } else if (!endsWithNewline()) {
      buf.push("\n");
    }
  };

  const walk = (node: Node, inPre: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent || "";
      if (!raw) return;
      if (inPre) {
        buf.push(raw);
      } else {
        const collapsed = raw.replace(/\s+/g, " ");
        if (!collapsed) return;
        if (collapsed === " " && endsWithNewline()) return;
        buf.push(collapsed);
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (skipRoot && skipRoot.contains(el)) return;

    if (el.tagName === "BR") {
      buf.push("\n");
      return;
    }

    const isBlock = BLOCK_TAGS.has(el.tagName);
    const nextInPre = inPre || el.tagName === "PRE";

    if (isBlock) {
      pushNewline(false);
    }

    const beforeLen = buf.length;
    if (el.tagName === "LI") {
      const rawLi = (el.textContent || "").trim();
      if (rawLi && !/^([-*•]|\d+[.)])\s/.test(rawLi)) {
        buf.push("- ");
      }
    }

    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child, nextInPre);
    }

    if (isBlock && buf.length > beforeLen) {
      pushNewline(PARAGRAPH_BREAK_TAGS.has(el.tagName));
    }
  };

  walk(root, false);

  return buf
    .join("")
    .split("\n")
    .map((line) => line.trim().replace(/ {2,}/g, " "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractContainerTextExcludingInput(
  selectors: SelectorConfig,
  inputEl?: HTMLElement | null,
): string {
  const container = findFirst(selectors.messageContainer).el ?? document.body;
  if (!container) return "";

  const formEl = inputEl?.closest("form") as HTMLElement | null;
  const skipRoot =
    formEl && formEl !== container && !formEl.contains(container) ? formEl : inputEl ?? null;

  return extractReadableText(container, skipRoot);
}

function isLoginPage(selectors: SelectorConfig): boolean {
  const href = location.href.toLowerCase();
  if (href.includes("accounts.google.com") || href.includes("/login")) {
    return true;
  }
  const { els } = findAll(selectors.loginIndicators);
  return els.some((e) => isVisible(e));
}

async function waitForComposerOrLogin(
  selectors: SelectorConfig,
  maxWaitMs = 15_000,
): Promise<{ loginDetected: boolean; input: { el: HTMLElement | null; selector: string | null } }> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (isLoginPage(selectors)) {
      return { loginDetected: true, input: { el: null, selector: null } };
    }
    const found = findFirst(selectors.input);
    if (found.el) {
      return { loginDetected: false, input: found };
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return {
    loginDetected: isLoginPage(selectors),
    input: findFirst(selectors.input),
  };
}

function readInputText(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return (el.value || "").trim();
  }
  return (el.innerText || el.textContent || "").trim();
}

function setInputTextDom(el: HTMLElement, prompt: string): void {
  el.focus();
  if (el instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(el, prompt);
    else el.value = prompt;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  if (el instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(el, prompt);
    else el.value = prompt;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  // ContentEditable composer (Lexical / ProseMirror / TipTap / plain)
  try {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.execCommand("insertText", false, prompt);
  } catch {
    /* fallback below */
  }
  if (readInputText(el).length === 0) {
    el.textContent = prompt;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
  }
}

function dispatchEnterKey(el: HTMLElement): void {
  const opts: KeyboardEventInit = {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true,
  };
  el.dispatchEvent(new KeyboardEvent("keydown", opts));
  el.dispatchEvent(new KeyboardEvent("keypress", opts));
  el.dispatchEvent(new KeyboardEvent("keyup", opts));
}

function extractFallbackReplyText(
  containerText: string,
  baselineContainerText: string,
  sentPrompt: string,
): { text: string; sawActivity: boolean } {
  const cur = containerText.trim();
  const base = baselineContainerText.trim();
  if (!cur || cur === base) return { text: "", sawActivity: false };

  let afterPrompt = "";
  const promptLines = sentPrompt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6);
  const anchor = promptLines[promptLines.length - 1] || sentPrompt.trim();
  if (anchor.length >= 6) {
    const needle = anchor.slice(0, 64);
    const idx = cur.lastIndexOf(needle);
    if (idx >= 0) {
      afterPrompt = cur.slice(idx + needle.length).trim();
      // If multi-line anchor matched prefix, skip remainder of that prompt line
      if (anchor.length > needle.length) {
        const rem = anchor.slice(needle.length);
        const remIdx = afterPrompt.indexOf(rem);
        if (remIdx >= 0 && remIdx < 80) {
          afterPrompt = afterPrompt.slice(remIdx + rem.length).trim();
        }
      }
    }
  }

  let candidate = afterPrompt;
  if (!candidate && base && cur.startsWith(base)) {
    candidate = cur.slice(base.length).trim();
  }
  if (!candidate && cur.length > base.length) {
    // Strip shared prefix lines
    const baseLines = base ? base.split("\n") : [];
    const curLines = cur.split("\n");
    let i = 0;
    while (i < baseLines.length && i < curLines.length && baseLines[i] === curLines[i]) i++;
    candidate = curLines.slice(i).join("\n").trim();
  }

  if (!candidate) return { text: "", sawActivity: true };
  candidate = cleanExtractedReplyText(candidate, sentPrompt);
  if (!candidate) return { text: "", sawActivity: true };
  if (/^(thinking|generating|loading|sedang mengetik|mengetik)\.{0,3}$/i.test(candidate)) {
    return { text: "", sawActivity: true };
  }
  return { text: candidate, sawActivity: true };
}

let activeObserver: MutationObserver | null = null;
let activeSettleTimer: ReturnType<typeof setTimeout> | null = null;
let activeDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
let activePollTimer: ReturnType<typeof setInterval> | null = null;

function stopObserving(): void {
  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
  if (activeSettleTimer) {
    clearTimeout(activeSettleTimer);
    activeSettleTimer = null;
  }
  if (activeDeadlineTimer) {
    clearTimeout(activeDeadlineTimer);
    activeDeadlineTimer = null;
  }
  if (activePollTimer) {
    clearInterval(activePollTimer);
    activePollTimer = null;
  }
}

async function handlePrepareSend(selectors: SelectorConfig) {
  const ready = await waitForComposerOrLogin(selectors, 15_000);
  if (ready.loginDetected) {
    return { needsHuman: true, reason: "Halaman login terdeteksi. Silakan login dulu di tab akun." };
  }
  if (!ready.input.el) {
    return {
      needsHuman: true,
      reason: "Kotak input chat tidak ditemukan. Cek tab atau perbarui selectors.json.",
    };
  }
  const el = ready.input.el;
  el.focus();
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    el.select();
  }
  const baseline = extractLastAssistantMessage(selectors);
  return {
    needsHuman: false,
    usedSelector: ready.input.selector,
    baselineCount: baseline.count,
    baselineText: baseline.text,
    baselineContainerText: extractContainerTextExcludingInput(selectors, el),
  };
}

async function handlePrepareAndSend(payload: { selectors: SelectorConfig; prompt: string }) {
  const { selectors, prompt } = payload;
  const ready = await waitForComposerOrLogin(selectors, 15_000);
  if (ready.loginDetected) {
    return { needsHuman: true, reason: "Halaman login terdeteksi. Silakan login dulu di tab akun." };
  }
  if (!ready.input.el) {
    return {
      needsHuman: true,
      reason: "Kotak input chat tidak ditemukan. Cek tab atau perbarui selectors.json.",
    };
  }

  const el = ready.input.el;
  const baseline = extractLastAssistantMessage(selectors);
  const baselineContainerText = extractContainerTextExcludingInput(selectors, el);
  const containerForMedia = findFirst(selectors.messageContainer).el ?? document.body;
  const baselineMediaUrls = extractMediaFromElement(containerForMedia).map((m) => m.url);

  setInputTextDom(el, prompt);
  await new Promise((r) => setTimeout(r, 220));

  let sendMethod = "none";
  const btn = findBestSendButton(selectors, el);
  if (btn.el && isButtonEnabled(btn.el)) {
    btn.el.click();
    sendMethod = `button:${btn.selector || "unknown"}`;
  } else {
    dispatchEnterKey(el);
    sendMethod = "enter-key";
  }

  await new Promise((r) => setTimeout(r, 260));
  const remaining = readInputText(el);
  if (remaining.length > 0 && remaining === prompt.trim()) {
    const retryBtn = findBestSendButton(selectors, el);
    if (retryBtn.el && isButtonEnabled(retryBtn.el)) {
      retryBtn.el.click();
      sendMethod = `retry-button:${retryBtn.selector || "unknown"}`;
      await new Promise((r) => setTimeout(r, 220));
    } else {
      dispatchEnterKey(el);
      await new Promise((r) => setTimeout(r, 220));
    }
  }

  const afterRemaining = readInputText(el);
  const inputStillHasText =
    afterRemaining.length > 0 && afterRemaining.includes(prompt.trim().slice(0, 24));

  return {
    needsHuman: false,
    usedSelector: ready.input.selector,
    sendMethod,
    inputStillHasText,
    baselineCount: baseline.count,
    baselineText: baseline.text,
    baselineContainerText,
    baselineMediaUrls,
  };
}

function handleClickSend(selectors: SelectorConfig) {
  const inputEl = findFirst(selectors.input).el;
  const btn = findBestSendButton(selectors, inputEl);
  if (btn.el && isButtonEnabled(btn.el)) {
    btn.el.click();
    return { clicked: true, selector: btn.selector };
  }
  return { clicked: false, selector: null };
}

async function handleNewChat() {
  const hrefBefore = location.href;
  const newChatSelectors = [
    "button[aria-label*='New chat' i]",
    "a[aria-label*='New chat' i]",
    "button[aria-label*='Chat baru' i]",
    "button[data-testid*='new-chat' i]",
    "a[data-testid*='new-chat' i]",
    "button[title*='New chat' i]",
    "a[href='/']",
    "a[href='/new']",
  ];
  let target = findFirst(newChatSelectors).el;
  if (target && (!isVisible(target) || !isButtonEnabled(target))) {
    target = null;
  }
  if (!target) {
    const all = Array.from(document.querySelectorAll("button, a, [role='button']")) as HTMLElement[];
    target =
      all.find((el) => {
        if (!isVisible(el) || !isButtonEnabled(el)) return false;
        const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
        return txt === "new chat" || txt === "chat baru" || txt === "new";
      }) ?? null;
  }
  if (!target) {
    return { clicked: false, hrefBefore, hrefAfter: location.href };
  }
  target.click();
  await new Promise((r) => setTimeout(r, 450));
  return { clicked: true, hrefBefore, hrefAfter: location.href };
}

function handleObserveReply(opts: {
  selectors: SelectorConfig;
  baselineCount: number;
  baselineText: string;
  baselineContainerText?: string;
  baselineMediaUrls?: string[];
  sentPrompt?: string;
  settleMs: number;
  timeoutMs: number;
}): Promise<{ text: string; mediaUrls: ExtractedMediaRef[]; stateReached: "streaming" | "settled" }> {
  stopObserving();
  const {
    selectors,
    baselineCount,
    baselineText,
    baselineContainerText = "",
    baselineMediaUrls = [],
    sentPrompt = "",
    settleMs,
    timeoutMs,
  } = opts;
  const baselineMediaSet = new Set(baselineMediaUrls);

  return new Promise((resolve, reject) => {
    let lastObservedSignature = baselineText;
    let sawNewActivity = false;
    let finished = false;

    const cleanup = () => {
      finished = true;
      stopObserving();
    };

    const finishWith = async (snap: { text: string; mediaUrls: ExtractedMediaRef[] }) => {
      const resolvedMedia = await materializeBlobMediaRefs(snap.mediaUrls);
      resolve({
        text: snap.text,
        mediaUrls: resolvedMedia,
        stateReached: "settled",
      });
    };

    const filterNewMedia = (refs: ExtractedMediaRef[]) =>
      refs.filter((r) => !baselineMediaSet.has(r.url));

    const readBestCandidate = (): { text: string; mediaUrls: ExtractedMediaRef[]; hasReply: boolean } => {
      const current = extractLastAssistantMessage(selectors);
      const currentNewMedia = filterNewMedia(current.mediaUrls);
      const cleanedCurrentText = cleanExtractedReplyText(current.text, sentPrompt);
      const selectorHasNew =
        current.count > baselineCount ||
        (current.text.length > 0 && current.text !== baselineText) ||
        currentNewMedia.length > 0;

      if (selectorHasNew && (cleanedCurrentText.length > 0 || currentNewMedia.length > 0)) {
        return { text: cleanedCurrentText, mediaUrls: currentNewMedia, hasReply: true };
      }

      const inputEl = findFirst(selectors.input).el;
      const containerText = extractContainerTextExcludingInput(selectors, inputEl);
      const fb = extractFallbackReplyText(containerText, baselineContainerText, sentPrompt);
      if (fb.sawActivity) {
        sawNewActivity = true;
      }
      const container = findFirst(selectors.messageContainer).el ?? document.body;
      const containerNewMedia = filterNewMedia(extractMediaFromElement(container));
      const media = currentNewMedia.length > 0 ? currentNewMedia : containerNewMedia;
      if (fb.text.length > 0 || media.length > 0) {
        return { text: fb.text, mediaUrls: media, hasReply: fb.text.length > 0 || media.length > 0 };
      }

      return { text: "", mediaUrls: currentNewMedia, hasReply: false };
    };

    const signatureOf = (cur: { text: string; mediaUrls: ExtractedMediaRef[] }) =>
      `${cur.text}|${cur.mediaUrls.map((m) => m.url).join(",")}`;

    const evaluate = () => {
      if (finished) return;
      if (isLoginPage(selectors)) {
        cleanup();
        reject(new Error("NEEDS_HUMAN: Sesi login berakhir saat menunggu balasan."));
        return;
      }

      const stopFound = findFirst(selectors.stopButton);
      const isGenerating = Boolean(stopFound.el && isVisible(stopFound.el));
      const candidate = readBestCandidate();

      if (candidate.hasReply || isGenerating) {
        sawNewActivity = true;
      }

      const sig = signatureOf(candidate);
      if (sig !== lastObservedSignature) {
        lastObservedSignature = sig;
        if (activeSettleTimer) {
          clearTimeout(activeSettleTimer);
          activeSettleTimer = null;
        }
      }

      if (sawNewActivity && !isGenerating && candidate.hasReply) {
        if (!activeSettleTimer) {
          activeSettleTimer = setTimeout(() => {
            if (finished) return;
            const againStop = findFirst(selectors.stopButton);
            if (againStop.el && isVisible(againStop.el)) {
              activeSettleTimer = null;
              return;
            }
            const finalSnap = readBestCandidate();
            if (signatureOf(finalSnap) !== lastObservedSignature) {
              lastObservedSignature = signatureOf(finalSnap);
              activeSettleTimer = null;
              evaluate();
              return;
            }
            cleanup();
            void finishWith(finalSnap);
          }, settleMs);
        }
      }
    };

    const container = findFirst(selectors.messageContainer).el ?? document.body;
    activeObserver = new MutationObserver(() => {
      evaluate();
    });
    activeObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    activePollTimer = setInterval(evaluate, 750);

    activeDeadlineTimer = setTimeout(() => {
      if (finished) return;
      const snap = readBestCandidate();
      cleanup();
      if (sawNewActivity && snap.hasReply) {
        void finishWith(snap);
      } else {
        reject(new Error("NEEDS_HUMAN: Timeout menunggu balasan dari halaman Muse."));
      }
    }, timeoutMs);

    evaluate();
  });
}

function handleInspect(selectors: SelectorConfig): DomInspectResult {
  const input = findAll(selectors.input);
  const sendButton = findAll(selectors.sendButton);
  const stopButton = findAll(selectors.stopButton);
  const messageContainer = findAll(selectors.messageContainer);
  const assistantMessage = findAll(selectors.assistantMessage);
  const loginIndicators = findAll(selectors.loginIndicators);
  const last = extractLastAssistantMessage(selectors);

  return {
    url: location.href,
    loginDetected: isLoginPage(selectors),
    counts: {
      input: input.els.length,
      sendButton: sendButton.els.length,
      stopButton: stopButton.els.length,
      messageContainer: messageContainer.els.length,
      assistantMessage: assistantMessage.els.length,
      loginIndicators: loginIndicators.els.length,
    },
    matchedSelectors: {
      input: input.selector,
      sendButton: sendButton.selector,
      stopButton: stopButton.selector,
      messageContainer: messageContainer.selector,
      assistantMessage: assistantMessage.selector,
    },
    lastAssistantPreview: last.text ? last.text.slice(0, 280) : null,
    mediaCount: extractMediaFromElement(document.body).length,
  };
}

async function handleIdentity() {
  const emailRe = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/;
  let name: string | null = null;
  let email: string | null = null;

  for (const endpoint of ["/api/session", "/api/auth/session", "/api/me", "/api/user"]) {
    try {
      const r = await fetch(endpoint, {
        headers: { accept: "application/json" },
        credentials: "include",
      });
      if (!r.ok) continue;
      const j = (await r.json()) as Record<string, unknown>;
      const acc = (j.account || j.user || j.data || j) as Record<string, unknown>;
      if (!name) {
        name =
          typeof acc.name === "string"
            ? acc.name
            : typeof acc.display_name === "string"
              ? acc.display_name
              : typeof acc.displayName === "string"
                ? acc.displayName
                : null;
      }
      if (!email && typeof acc.email === "string" && emailRe.test(acc.email)) {
        email = acc.email.trim();
      }
      if (email && name) break;
    } catch {
      /* try next endpoint */
    }
  }

  if (!email) {
    try {
      const candidates = document.querySelectorAll(
        "[data-email], [title*='@'], [aria-label*='@'], header, nav, aside, [class*='profile' i], [class*='account' i], [class*='user' i]",
      );
      for (const el of Array.from(candidates)) {
        const raw = `${el.getAttribute("data-email") || ""} ${el.getAttribute("title") || ""} ${el.getAttribute("aria-label") || ""} ${(el as HTMLElement).innerText || ""}`;
        const m = raw.match(emailRe);
        if (m) {
          email = m[0];
          break;
        }
      }
    } catch {
      /* ignore DOM scan failures */
    }
  }

  return name || email ? { name, email } : null;
}

ipcRenderer.on("chat:cmd", async (_event, cmd: ChatCmd) => {
  try {
    let data: unknown = null;
    switch (cmd.action) {
      case "prepare-send":
        data = await handlePrepareSend(cmd.payload as SelectorConfig);
        break;
      case "prepare-and-send":
        data = await handlePrepareAndSend(
          cmd.payload as { selectors: SelectorConfig; prompt: string },
        );
        break;
      case "click-send":
        data = handleClickSend(cmd.payload as SelectorConfig);
        break;
      case "new-chat":
        data = await handleNewChat();
        break;
      case "observe-reply":
        data = await handleObserveReply(
          cmd.payload as {
            selectors: SelectorConfig;
            baselineCount: number;
            baselineText: string;
            baselineContainerText?: string;
            baselineMediaUrls?: string[];
            sentPrompt?: string;
            settleMs: number;
            timeoutMs: number;
          },
        );
        break;
      case "inspect":
        data = handleInspect(cmd.payload as SelectorConfig);
        break;
      case "identity":
        data = await handleIdentity();
        break;
      case "scan-media":
        data = extractMediaFromElement(document.body);
        break;
    }
    ipcRenderer.send("chat:resp", { reqId: cmd.reqId, ok: true, data });
  } catch (err) {
    ipcRenderer.send("chat:resp", {
      reqId: cmd.reqId,
      ok: false,
      error: (err as Error).message,
    });
  }
});
