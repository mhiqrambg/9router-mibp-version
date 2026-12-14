// Console-only formatting. Never use this to classify errors or build API responses.
const MAX_MESSAGE = 300;
const WINDOW_MS = 30_000;
const MAX_ENTRIES = 256;

export function redactLogSecrets(value) {
  return String(value ?? "")
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/([?&](?:key|api_key|token|access_token)=)[^\s&#]+/gi, "$1[redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@");
}

export function compactLogText(value, limit = MAX_MESSAGE) {
  let text = String(value ?? "");
  const htmlStart = text.search(/<!doctype\s+html|<html\b|<head\b|<body\b/i);
  if (htmlStart !== -1) {
    const html = text.slice(htmlStart, htmlStart + 65_536);
    const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    const ray = html.match(/Cloudflare Ray ID:\s*(?:<[^>]+>\s*)*([a-f0-9]{8,40})/i)?.[1];
    text = `${text.slice(0, htmlStart)}${title || "Upstream HTML error"}${ray ? ` · ray=${ray}` : ""}`;
  } else if (/^\s*\{/.test(text)) {
    try {
      const data = JSON.parse(text);
      const message = data.error?.message || data.message || data.error;
      if (typeof message === "string") text = message;
    } catch { /* Non-JSON text remains a bounded diagnostic. */ }
  }
  text = redactLogSecrets(text.replace(/<[^>]*>/g, " "))
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[entity])
    .replace(/[\s\x00-\x1f\x7f]+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// One unref'd timer per bounded cache, not one timer per request. Expiry prints
// counts even if no further requests arrive. Eviction also preserves counts.
export function createLogDeduplicator({ windowMs = WINDOW_MS, maxEntries = MAX_ENTRIES } = {}) {
  const entries = new Map();
  let timer;
  function flush(key, entry) {
    entries.delete(key);
    if (entry.repeats) entry.emit(`REPEATED · ${entry.label} · ${entry.repeats} additional occurrences in ${Math.round(windowMs / 1000)}s`);
  }
  function expire() {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (entry.until <= now) flush(key, entry);
    }
    timer = undefined;
    schedule();
  }
  function schedule() {
    if (timer || !entries.size) return;
    const firstExpiry = entries.values().next().value.until;
    timer = setTimeout(expire, Math.max(1, firstExpiry - Date.now()));
    timer.unref?.();
  }
  return {
    emit(key, label, emit) {
      let entry = entries.get(key);
      if (entry && entry.until <= Date.now()) {
        flush(key, entry);
        entry = null;
      }
      if (entry) {
        entry.repeats++;
        return;
      }
      if (entries.size >= maxEntries) {
        const [oldKey, oldEntry] = entries.entries().next().value;
        flush(oldKey, oldEntry);
      }
      emit(label);
      entries.set(key, { label, emit, repeats: 0, until: Date.now() + windowMs });
      schedule();
    },
    dispose() {
      clearTimeout(timer);
      timer = undefined;
      for (const [key, entry] of entries) flush(key, entry);
    },
  };
}

// Correlation tags, elapsed time and Cloudflare Ray IDs differ per attempt;
// provider/model/status and the actual diagnostic remain part of the identity.
export function errorLogIdentity(text) {
  return text.replace(/\b\d+(?:\.\d+)?ms\b/g, "<duration>")
    .replace(/\s*·?\s*ray=[a-f0-9]+/gi, "");
}
