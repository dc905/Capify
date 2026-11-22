import { describe, expect, it } from "vitest";
import {
  addDays,
  allocationsForOrder,
  availability,
  buildUsage,
  capacityFor,
  checkCart,
  earliestDate,
  formatIssue,
  isValidISODate,
  normalizeRule,
  parseState,
  type CapacityRule,
  type CapacityState,
} from "./engine";

const CAKE_MATCHA = "gid://shopify/Product/1";
const CAKE_TIRAMISU = "gid://shopify/Product/2";
const WEDDING_CAKE = "gid://shopify/Product/3";
const COOKIES = "gid://shopify/Product/9"; // not limited

// Marie's bakery: 50 cakes a day, closed Mondays, 1 day notice, cutoff 22:00.
const cakes: CapacityRule = normalizeRule({
  id: "cakes",
  name: "Cakes",
  productIds: [CAKE_MATCHA, CAKE_TIRAMISU, WEDDING_CAKE],
  weights: { [WEDDING_CAKE]: 5 },
  defaultCapacity: 50,
  weekdayCapacity: { 1: 0, 6: 80 }, // Monday closed, Saturday 80
  dateOverrides: { "2026-12-24": 120, "2026-12-25": 0 },
  leadDays: 1,
  cutoffTime: "22:00",
  horizonDays: 60,
});

function stateWith(usage: CapacityState["usage"] = {}): CapacityState {
  return { v: 1, rules: [cakes], usage, attributeKey: "Pickup date", updatedAt: "" };
}

// 2026-12-01 is a Tuesday.
const NOW = { date: "2026-12-01", minutes: 10 * 60 };

describe("dates", () => {
  it("validates real calendar dates only", () => {
    expect(isValidISODate("2026-12-05")).toBe(true);
    expect(isValidISODate("2026-02-31")).toBe(false);
    expect(isValidISODate("12/05/2026")).toBe(false);
    expect(isValidISODate(undefined)).toBe(false);
  });

  it("adds days across month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("capacityFor", () => {
  it("uses date override > weekday override > default", () => {
    expect(capacityFor(cakes, "2026-12-02")).toBe(50); // Wednesday, default
    expect(capacityFor(cakes, "2026-12-05")).toBe(80); // Saturday override
    expect(capacityFor(cakes, "2026-12-07")).toBe(0); // Monday closed
    expect(capacityFor(cakes, "2026-12-24")).toBe(120); // Christmas Eve
    expect(capacityFor(cakes, "2026-12-25")).toBe(0); // Christmas closed
  });
});

describe("earliestDate", () => {
  it("applies lead days before the cutoff", () => {
    expect(earliestDate(cakes, { date: "2026-12-01", minutes: 21 * 60 })).toBe("2026-12-02");
  });
  it("adds a day after the cutoff", () => {
    expect(earliestDate(cakes, { date: "2026-12-01", minutes: 22 * 60 })).toBe("2026-12-03");
  });
  it("ignores the cutoff when the time is unknown (inside the Function)", () => {
    expect(earliestDate(cakes, { date: "2026-12-01" })).toBe("2026-12-02");
  });
});

describe("checkCart", () => {
  it("ignores carts without limited products", () => {
    expect(checkCart(stateWith(), { pickupDate: null, lines: [{ productId: COOKIES, quantity: 99 }] }, NOW)).toEqual([]);
  });

  it("requires a pickup date when limited products are in the cart", () => {
    const issues = checkCart(stateWith(), { pickupDate: "", lines: [{ productId: CAKE_MATCHA, quantity: 1 }] }, NOW);
    expect(issues).toEqual([{ code: "MISSING_DATE" }]);
  });

  it("rejects malformed dates", () => {
    const issues = checkCart(stateWith(), { pickupDate: "tomorrow", lines: [{ productId: CAKE_MATCHA, quantity: 1 }] }, NOW);
    expect(issues[0].code).toBe("INVALID_DATE");
  });

  it("accepts a cart that fits", () => {
    const issues = checkCart(stateWith(), { pickupDate: "2026-12-02", lines: [{ productId: CAKE_MATCHA, quantity: 10 }] }, NOW);
    expect(issues).toEqual([]);
  });

  it("THE bakery case: counts items across flavours, not orders", () => {
    // 45 cakes already sold for Wednesday; this ONE order has 6 cakes -> over 50.
    const state = stateWith({ "2026-12-02": { cakes: 45 } });
    const issues = checkCart(
      state,
      {
        pickupDate: "2026-12-02",
        lines: [
          { productId: CAKE_MATCHA, quantity: 3 },
          { productId: CAKE_TIRAMISU, quantity: 3 },
        ],
      },
      NOW,
    );
    expect(issues).toEqual([
      { code: "OVER_CAPACITY", ruleId: "cakes", ruleName: "Cakes", date: "2026-12-02", needed: 6, remaining: 5 },
    ]);
  });

  it("allows filling capacity exactly", () => {
    const state = stateWith({ "2026-12-02": { cakes: 45 } });
    const issues = checkCart(state, { pickupDate: "2026-12-02", lines: [{ productId: CAKE_MATCHA, quantity: 5 }] }, NOW);
    expect(issues).toEqual([]);
  });

  it("applies weights (a wedding cake counts as 5)", () => {
    const state = stateWith({ "2026-12-02": { cakes: 46 } });
    const issues = checkCart(state, { pickupDate: "2026-12-02", lines: [{ productId: WEDDING_CAKE, quantity: 1 }] }, NOW);
    expect(issues[0]).toMatchObject({ code: "OVER_CAPACITY", needed: 5, remaining: 4 });
  });

  it("blocks closed days", () => {
    const issues = checkCart(stateWith(), { pickupDate: "2026-12-07", lines: [{ productId: CAKE_MATCHA, quantity: 1 }] }, NOW);
    expect(issues[0].code).toBe("CLOSED");
  });

  it("blocks dates that are too soon", () => {
    const issues = checkCart(stateWith(), { pickupDate: "2026-12-01", lines: [{ productId: CAKE_MATCHA, quantity: 1 }] }, NOW);
    expect(issues[0]).toMatchObject({ code: "TOO_SOON", earliest: "2026-12-02" });
  });

  it("blocks dates beyond the booking horizon", () => {
    const issues = checkCart(stateWith(), { pickupDate: "2027-03-01", lines: [{ productId: CAKE_MATCHA, quantity: 1 }] }, NOW);
    expect(issues[0]).toMatchObject({ code: "TOO_FAR", latest: "2027-01-30" });
  });
});

describe("availability", () => {
  it("marks each day available or not for a given cart", () => {
    const state = stateWith({ "2026-12-02": { cakes: 50 } });
    const days = availability(state, NOW, [{ productId: CAKE_MATCHA, quantity: 2 }], 4);
    expect(days.map((d) => [d.date, d.available, d.reason])).toEqual([
      ["2026-12-01", false, "TOO_SOON"],
      ["2026-12-02", false, "OVER_CAPACITY"], // sold out
      ["2026-12-03", true, undefined],
      ["2026-12-04", true, undefined],
    ]);
    expect(days[2].rules[0]).toMatchObject({ capacity: 50, used: 0, remaining: 50, needed: 2 });
  });
});

describe("orders -> usage", () => {
  it("allocates order lines to rules with weights", () => {
    const allocations = allocationsForOrder([cakes], [
      { productId: WEDDING_CAKE, quantity: 2 },
      { productId: CAKE_MATCHA, quantity: 3 },
      { productId: COOKIES, quantity: 10 },
    ]);
    expect(allocations).toEqual([
      { ruleId: "cakes", productId: WEDDING_CAKE, quantity: 2, units: 10 },
      { ruleId: "cakes", productId: CAKE_MATCHA, quantity: 3, units: 3 },
    ]);
  });

  it("sums usage per date and drops past dates", () => {
    const usage = buildUsage(
      [
        { pickupDate: "2026-11-30", ruleId: "cakes", units: 7 },
        { pickupDate: "2026-12-02", ruleId: "cakes", units: 3 },
        { pickupDate: "2026-12-02", ruleId: "cakes", units: 10 },
      ],
      "2026-12-01",
    );
    expect(usage).toEqual({ "2026-12-02": { cakes: 13 } });
  });
});

describe("messages", () => {
  it("speaks English and Quebec French", () => {
    const issue = { code: "OVER_CAPACITY" as const, ruleName: "Cakes", date: "2026-12-05", needed: 6, remaining: 5 };
    expect(formatIssue(issue, "en")).toBe(
      "Only 5 spot(s) left for Cakes on Saturday, December 5, but your cart needs 6. Reduce the quantity or choose another date.",
    );
    expect(formatIssue(issue, "FR")).toContain("samedi 5 décembre");
    expect(formatIssue({ ...issue, remaining: 0 }, "en")).toBe(
      "Sorry, Cakes are sold out for Saturday, December 5. Please choose another date.",
    );
  });
});

describe("parsing stored state", () => {
  it("rejects garbage and repairs bad rule values", () => {
    expect(parseState("not json")).toBeNull();
    expect(parseState({ v: 2, rules: [] })).toBeNull();
    const state = parseState(
      JSON.stringify({ v: 1, rules: [{ id: "x", defaultCapacity: "abc", leadDays: -3, cutoffTime: "99:99" }] }),
    );
    expect(state?.rules[0]).toMatchObject({ defaultCapacity: 0, leadDays: 0, cutoffTime: null, horizonDays: 60 });
    expect(state?.attributeKey).toBe("Pickup date");
  });
});
