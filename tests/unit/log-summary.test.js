import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactLogText, redactLogSecrets, createLogDeduplicator } from "../../open-sse/utils/logSummary.js";

const html = (ray = "a69a7782af3b29f3") => `<!DOCTYPE html><html><head><title>bozrouter.com | 522: Connection timed out</title><style>secret css</style></head><body>Cloudflare Ray ID: <strong>${ray}</strong><script>bad()</script>${"noise".repeat(2000)}</body></html>`;
let cache;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cache?.dispose(); cache = null; vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("console error summaries", () => {
  it("extracts an HTML error title and Ray ID without dumping HTML", () => {
    const text = compactLogText(html());
    expect(text).toBe("bozrouter.com | 522: Connection timed out · ray=a69a7782af3b29f3");
    expect(text).not.toMatch(/<|script|noise|css/);
  });
  it("handles HTML without a title and plain JSON/text within 300 characters", () => {
    expect(compactLogText("<html><body>unavailable</body></html>")).toBe("Upstream HTML error");
    expect(compactLogText(JSON.stringify({ error: { message: "Quota\n exhausted" } }))).toBe("Quota exhausted");
    expect(compactLogText("x".repeat(400))).toBe(`${"x".repeat(299)}…`);
    expect(compactLogText("bad\r\nmessage\x1b")).toBe("bad message");
  });
  it("redacts account keys, bearer credentials and URL credentials", () => {
    const text = redactLogSecrets("ACC:sk-boz-1234567890123456 Bearer abc.def.123 https://user:pass@host/path?key=secret&access_token=another");
    expect(text).not.toMatch(/123456789|abc.def|user:pass|secret|another/);
    expect(text).toContain("ACC:[redacted]");
  });
  it("prints the first error and emits a repeat count at 30s without another request", () => {
    cache = createLogDeduplicator();
    const emit = vi.fn();
    cache.emit("p/m:522", "p/m:522 timeout", emit);
    cache.emit("p/m:522", "p/m:522 timeout", emit);
    cache.emit("p/m:522", "p/m:522 timeout", emit);
    expect(emit.mock.calls.map(([text]) => text)).toEqual(["p/m:522 timeout"]);
    vi.advanceTimersByTime(30_000);
    expect(emit.mock.calls[1][0]).toBe("REPEATED · p/m:522 timeout · 2 additional occurrences in 30s");
    cache.emit("p/m:522", "p/m:522 timeout", emit);
    expect(emit).toHaveBeenCalledTimes(3);
  });
  it("keeps distinct providers, models, statuses and reasons separate", () => {
    cache = createLogDeduplicator();
    const emit = vi.fn();
    for (const key of ["p/m:522 timeout", "q/m:522 timeout", "p/n:522 timeout", "p/m:401 invalid", "p/m:522 offline"]) cache.emit(key, key, emit);
    expect(emit).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(30_000);
    expect(emit).toHaveBeenCalledTimes(5);
  });
  it("bounds its cache and flushes repeats before eviction", () => {
    cache = createLogDeduplicator({ maxEntries: 2 });
    const emit = vi.fn();
    cache.emit("a", "first", emit);
    cache.emit("a", "first", emit);
    cache.emit("b", "second", emit);
    cache.emit("c", "third", emit);
    expect(emit.mock.calls[2][0]).toContain("REPEATED · first · 1 additional");
    cache.emit("a", "first", emit);
    expect(emit.mock.calls.at(-1)[0]).toBe("first");
  });
  it("compacts and aggregates actual logger output despite new durations and Ray IDs", async () => {
    vi.resetModules();
    const logger = await import("../../src/sse/utils/logger.js");
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    logger.line("tag", "POST", "ACC:sk-boz-1234567890123456");
    logger.errorLine("a", "X", `ERROR 522 · p/m · 20001ms ${html()}`);
    logger.errorLine("b", "X", `ERROR 522 · p/m · 21002ms ${html("bbbbbbbbbbbbbbbb")}`);
    expect(output).toHaveBeenCalledTimes(2);
    expect(output.mock.calls[0][0]).not.toContain("123456789");
    logger.warn("CHAT", `p/m ${html()}`);
    expect(warning.mock.calls[0][0]).not.toContain("<html");
    vi.advanceTimersByTime(30_000);
    expect(output.mock.calls.at(-1)[0]).toContain("1 additional occurrences");
    expect(output.mock.calls.map(([text]) => text).join("\n")).not.toContain("noise");
  });
});
