import { describe, expect, it } from "vitest";

import type { RecoverySnapshot } from "../../src/webchat/contract";
import { IdentityStore, scopeKey } from "../../src/webchat/identity";
import { EventBuffer } from "../../src/webchat/recovery";

describe("W2 identity and replay", () => {
  it("uses the stable business scope across key rotation and isolates older key-only settings", () => {
    expect(scopeKey("scope_a", "old")).toBe(scopeKey("scope_a", "new"));
    expect(scopeKey(undefined, "old")).not.toBe(scopeKey(undefined, "new"));
    expect(scopeKey("scope_a", "old")).not.toBe(scopeKey("scope_b", "old"));
  });
  it("persists one secret at first intentional send, reuses pending message IDs, and fences reset", async () => {
    const store = new IdentityStore(window, "test_scope");
    localStorage.clear();
    expect(localStorage.length).toBe(0);
    expect(store.read().active).toBeUndefined();
    const [a, b] = await Promise.all([store.queue("one", {}), store.queue("two", {})]);
    expect(a.secret).toBe(b.secret);
    expect(a.pending.id).not.toBe(b.pending.id);
    expect(store.read().active?.pending).toHaveLength(2);
    await store.acknowledge(a.secret, a.pending.id);
    expect(store.read().active?.pending.map((x) => x.id)).toEqual([b.pending.id]);
    await store.reset();
    const c = await store.queue("new", {});
    expect(c.secret).not.toBe(a.secret);
    await store.acknowledge(a.secret, b.pending.id);
    expect(store.read().active?.secret).toBe(c.secret);
  });
  it("holds out-of-order live frames, applies contiguous events once and advances the event cursor", () => {
    const seen: number[] = [];
    const buffer = new EventBuffer((event) => seen.push(event.sequence));
    buffer.reset({ cursor: "cur_147", sequence: 147 } as RecoverySnapshot);
    const frame = (n: number) => ({
      event: "message.created",
      event_id: "evt_" + n,
      sequence: n,
      cursor: "cur_" + n,
      occurred_at: "2026-12-29T10:30:00Z",
      data: {},
    });
    buffer.add(frame(149));
    expect(seen).toEqual([]);
    expect(buffer.cursor).toBe("cur_147");
    expect(buffer.hasGap).toBe(true);
    buffer.add(frame(148));
    buffer.add(frame(149));
    expect(seen).toEqual([148, 149]);
    expect(buffer.cursor).toBe("cur_149");
    expect(buffer.hasGap).toBe(false);
  });
});
