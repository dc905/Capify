import { describe, expect, it } from "vitest";
import { shopNow } from "./shop-time";

describe("shopNow", () => {
  it("converts to the shop's timezone", () => {
    // 03:30 UTC on Dec 2 is still Dec 1, 22:30 in Montreal.
    const at = new Date("2026-12-02T03:30:00Z");
    expect(shopNow("America/Toronto", at)).toEqual({ date: "2026-12-01", minutes: 22 * 60 + 30 });
    expect(shopNow("UTC", at)).toEqual({ date: "2026-12-02", minutes: 3 * 60 + 30 });
  });

  it("falls back to UTC for unknown timezones", () => {
    const at = new Date("2026-12-02T03:30:00Z");
    expect(shopNow("Not/AZone", at).date).toBe("2026-12-02");
  });
});
