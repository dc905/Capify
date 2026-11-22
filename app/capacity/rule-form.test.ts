import { describe, expect, it } from "vitest";
import { formatDateOverrides, parseDateOverrides, parseRuleForm } from "./rule-form";

const form = (values: Record<string, string>) => (key: string) => values[key] ?? null;

const valid = {
  name: "Cakes",
  products: JSON.stringify([{ id: "gid://shopify/Product/1", title: "Matcha cake", weight: 1 }]),
  defaultCapacity: "50",
  weekday_1: "0",
  weekday_6: "80",
  dateOverrides: "2026-12-24 = 120\n2026-12-25 = closed",
  leadDays: "1",
  cutoffTime: "22:00",
  horizonDays: "60",
};

describe("rule form", () => {
  it("parses a valid form", () => {
    const { values, errors } = parseRuleForm(form(valid));
    expect(errors).toEqual({});
    expect(values).toMatchObject({
      name: "Cakes",
      defaultCapacity: 50,
      weekdayCapacity: { 1: 0, 6: 80 },
      dateOverrides: { "2026-12-24": 120, "2026-12-25": 0 },
      leadDays: 1,
      cutoffTime: "22:00",
      horizonDays: 60,
    });
    expect(values.products).toHaveLength(1);
  });

  it("reports helpful errors", () => {
    const { errors } = parseRuleForm(
      form({ ...valid, name: " ", products: "[]", defaultCapacity: "-1", cutoffTime: "10pm", dateOverrides: "Dec 24 = 5" }),
    );
    expect(Object.keys(errors).sort()).toEqual(["cutoffTime", "dateOverrides", "defaultCapacity", "name", "products"]);
  });

  it("round-trips date overrides, including French 'fermé'", () => {
    const { overrides } = parseDateOverrides("2026-12-25 = fermé\n2026-12-24: 120");
    expect(overrides).toEqual({ "2026-12-25": 0, "2026-12-24": 120 });
    expect(formatDateOverrides(overrides)).toBe("2026-12-24 = 120\n2026-12-25 = closed");
  });
});
