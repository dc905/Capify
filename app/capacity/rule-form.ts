/**
 * Parses and validates the "capacity rule" form from the admin.
 * Pure function: the route passes a getter over FormData.
 */
import { isValidISODate, parseTime, type Weekday } from "./engine";

export interface RuleFormValues {
  name: string;
  products: Array<{ id: string; title: string; weight: number }>;
  defaultCapacity: number;
  weekdayCapacity: Partial<Record<Weekday, number>>;
  dateOverrides: Record<string, number>;
  leadDays: number;
  cutoffTime: string | null;
  horizonDays: number;
}

export type RuleFormErrors = Partial<Record<keyof RuleFormValues | "form", string>>;

export const WEEKDAYS: Array<{ day: Weekday; label: string }> = [
  { day: 1, label: "Monday" },
  { day: 2, label: "Tuesday" },
  { day: 3, label: "Wednesday" },
  { day: 4, label: "Thursday" },
  { day: 5, label: "Friday" },
  { day: 6, label: "Saturday" },
  { day: 0, label: "Sunday" },
];

function intField(raw: string | null, field: keyof RuleFormValues, errors: RuleFormErrors, min: number, max: number) {
  const value = (raw ?? "").trim();
  const n = Number(value);
  if (value === "" || !Number.isInteger(n) || n < min || n > max) {
    errors[field] = `Enter a whole number between ${min} and ${max}.`;
    return min;
  }
  return n;
}

/**
 * Date overrides are typed one per line:
 *   2026-12-24 = 120
 *   2026-12-25 = closed
 */
export function parseDateOverrides(text: string): { overrides: Record<string, number>; error?: string } {
  const overrides: Record<string, number> = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = /^(\d{4}-\d{2}-\d{2})\s*[=:]\s*(closed|fermé|ferme|\d+)$/i.exec(line);
    if (!m || !isValidISODate(m[1])) {
      return { overrides, error: `Can't read "${line}". Use YYYY-MM-DD = number, or YYYY-MM-DD = closed.` };
    }
    overrides[m[1]] = /^\d+$/.test(m[2]) ? Number(m[2]) : 0;
  }
  return { overrides };
}

export function formatDateOverrides(overrides: Record<string, number>): string {
  return Object.keys(overrides)
    .sort()
    .map((date) => `${date} = ${overrides[date] === 0 ? "closed" : overrides[date]}`)
    .join("\n");
}

export function parseRuleForm(get: (key: string) => string | null): {
  values: RuleFormValues;
  errors: RuleFormErrors;
} {
  const errors: RuleFormErrors = {};

  const name = (get("name") ?? "").trim();
  if (!name) errors.name = "Give this rule a name, like “Cakes”.";

  let products: RuleFormValues["products"] = [];
  try {
    const parsed = JSON.parse(get("products") || "[]");
    if (Array.isArray(parsed)) {
      products = parsed
        .filter((p) => p && typeof p.id === "string" && p.id.startsWith("gid://shopify/Product/"))
        .map((p) => {
          // Each product's weight comes from its own "weight_<id>" field
          // (falls back to the weight inside the JSON, then to 1).
          const w = Number(get(`weight_${p.id}`) ?? p.weight);
          return { id: p.id, title: String(p.title ?? "Product"), weight: w > 0 ? w : 1 };
        });
    }
  } catch {
    errors.products = "Product selection is invalid. Please pick the products again.";
  }
  if (!errors.products && products.length === 0) {
    errors.products = "Pick at least one product that shares this capacity.";
  }

  const defaultCapacity = intField(get("defaultCapacity"), "defaultCapacity", errors, 0, 100000);

  const weekdayCapacity: RuleFormValues["weekdayCapacity"] = {};
  for (const { day, label } of WEEKDAYS) {
    const raw = (get(`weekday_${day}`) ?? "").trim();
    if (raw === "") continue; // blank = use the default
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      errors.weekdayCapacity = `${label}: enter a whole number, 0 for closed, or leave blank for the default.`;
      continue;
    }
    weekdayCapacity[day] = n;
  }

  const { overrides: dateOverrides, error: overridesError } = parseDateOverrides(get("dateOverrides") ?? "");
  if (overridesError) errors.dateOverrides = overridesError;

  const leadDays = intField(get("leadDays"), "leadDays", errors, 0, 60);
  const horizonDays = intField(get("horizonDays"), "horizonDays", errors, 1, 365);

  const cutoffRaw = (get("cutoffTime") ?? "").trim();
  let cutoffTime: string | null = null;
  if (cutoffRaw) {
    if (parseTime(cutoffRaw) === null) errors.cutoffTime = "Use 24-hour time, like 22:00.";
    else cutoffTime = cutoffRaw;
  }

  return {
    values: { name, products, defaultCapacity, weekdayCapacity, dateOverrides, leadDays, cutoffTime, horizonDays },
    errors,
  };
}
