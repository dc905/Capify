/**
 * Capify capacity engine
 * ======================
 *
 * This file is the "brain" of Capify. It answers questions like:
 *   - How many cakes can the bakery make on Saturday?
 *   - How many are already sold for Saturday?
 *   - Does this cart fit, or does it go over capacity?
 *   - Which pickup dates can a customer still choose?
 *
 * IMPORTANT DESIGN RULE: this file has ZERO dependencies on Shopify, React,
 * Prisma, or the browser. It is plain TypeScript working on plain data.
 * That is on purpose, because the exact same code runs in three places:
 *
 *   1. The Shopify Function (checkout validation), compiled to WebAssembly.
 *      That runtime has no network, no Intl, and strict time limits, so we
 *      keep everything simple: string dates, integer math, no libraries.
 *   2. The app server (admin pages, webhooks), running in Node.
 *   3. The storefront date picker, bundled for the browser
 *      (see scripts/build-engine.mjs).
 *
 * One engine = one source of truth. If capacity logic changes, it changes
 * everywhere at once. It also means another platform (WooCommerce, Wix...)
 * could reuse this file later, and only the "connector" code would be new.
 */

/** A calendar date in the shop's local timezone, formatted "YYYY-MM-DD". */
export type ISODate = string;

/** 0 = Sunday, 1 = Monday ... 6 = Saturday (same as JavaScript's Date.getUTCDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * A capacity rule = "a group of products that share one production limit".
 *
 * Example: "Cakes": matcha, tiramisu and earl grey cakes share 50 units per day.
 * A wedding cake can count as 5 units through `weights`.
 */
export interface CapacityRule {
  id: string;
  name: string;
  /** Shopify product IDs (GIDs like "gid://shopify/Product/123") covered by this rule. */
  productIds: string[];
  /** Units consumed by ONE item of a product. Missing = 1 unit. */
  weights: Record<string, number>;
  /** Units the shop can produce per day when nothing more specific applies. */
  defaultCapacity: number;
  /** Per-weekday override. 0 means closed that weekday. */
  weekdayCapacity: Partial<Record<Weekday, number>>;
  /** Per-date override, e.g. Christmas Eve = 120, Christmas Day = 0 (closed). */
  dateOverrides: Record<ISODate, number>;
  /** Minimum number of days between ordering and pickup. 0 = same day allowed. */
  leadDays: number;
  /**
   * Daily order cutoff in shop-local time ("HH:MM", 24h). Ordering after the
   * cutoff counts as ordering the next day, so it pushes the earliest pickup
   * date back by one day. null = no cutoff.
   */
  cutoffTime: string | null;
  /** How many days ahead customers may book (e.g. 60). */
  horizonDays: number;
}

/**
 * Everything the checkout function and the date picker need, in one small
 * JSON object. The app server rebuilds it and saves it to metafields every
 * time rules change or an order comes in.
 */
export interface CapacityState {
  v: 1;
  rules: CapacityRule[];
  /** usage[date][ruleId] = units already sold for that pickup date. */
  usage: Record<ISODate, Record<string, number>>;
  /** Name of the cart attribute holding the pickup date. */
  attributeKey: string;
  /** Shop's IANA timezone (e.g. "America/Toronto"), used by the date picker. */
  timezone?: string;
  /** When the server last rebuilt this state (ISO timestamp, informational). */
  updatedAt: string;
}

/** The shop's current local time. `minutes` = minutes since local midnight. */
export interface ShopNow {
  date: ISODate;
  /** Unknown inside the Shopify Function (see README); cutoff is then skipped. */
  minutes?: number;
}

/** One cart line, reduced to what the engine needs. */
export interface CartLineInput {
  productId: string;
  quantity: number;
  title?: string;
}

export type IssueCode =
  | "MISSING_DATE"
  | "INVALID_DATE"
  | "CLOSED"
  | "TOO_SOON"
  | "TOO_FAR"
  | "OVER_CAPACITY";

/** A problem with a cart. Turned into a customer-facing message by formatIssue(). */
export interface CapacityIssue {
  code: IssueCode;
  ruleId?: string;
  ruleName?: string;
  date?: ISODate;
  /** Units the cart needs for this rule. */
  needed?: number;
  /** Units still available for this rule on this date. */
  remaining?: number;
  /** Earliest date the customer can choose (for TOO_SOON). */
  earliest?: ISODate;
  /** Latest date the customer can choose (for TOO_FAR). */
  latest?: ISODate;
}

export const DEFAULT_ATTRIBUTE_KEY = "Pickup date";

// ---------------------------------------------------------------------------
// Date helpers. Dates are plain "YYYY-MM-DD" strings in the SHOP's timezone.
// We only use Date for day arithmetic, always in UTC, so the server's or
// customer's own timezone can never shift a date by accident.
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidISODate(value: unknown): value is ISODate {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  // Rejects things like 2026-02-31 (Date would roll it into March).
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(date: ISODate, days: number): ISODate {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: ISODate): Weekday {
  return new Date(date + "T00:00:00Z").getUTCDay() as Weekday;
}

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const a = Date.parse(from + "T00:00:00Z");
  const b = Date.parse(to + "T00:00:00Z");
  return Math.round((b - a) / 86_400_000);
}

/** "22:30" -> 1350. Returns null for anything malformed. */
export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// ---------------------------------------------------------------------------
// Core capacity logic
// ---------------------------------------------------------------------------

/** How many units the shop can make for this rule on this date (0 = closed). */
export function capacityFor(rule: CapacityRule, date: ISODate): number {
  // Most specific setting wins: date override > weekday override > default.
  if (rule.dateOverrides && date in rule.dateOverrides) {
    return Math.max(0, rule.dateOverrides[date]);
  }
  const weekday = weekdayOf(date);
  const weekdayValue = rule.weekdayCapacity?.[weekday];
  if (weekdayValue !== undefined && weekdayValue !== null) {
    return Math.max(0, weekdayValue);
  }
  return Math.max(0, rule.defaultCapacity);
}

/** Units already sold for this rule on this date. */
export function usedFor(
  state: CapacityState,
  ruleId: string,
  date: ISODate,
): number {
  return state.usage[date]?.[ruleId] ?? 0;
}

export function remainingFor(
  state: CapacityState,
  rule: CapacityRule,
  date: ISODate,
): number {
  return Math.max(0, capacityFor(rule, date) - usedFor(state, rule.id, date));
}

/** Units one item of this product consumes for this rule (default 1). */
export function weightOf(rule: CapacityRule, productId: string): number {
  const w = rule.weights?.[productId];
  return typeof w === "number" && w > 0 ? w : 1;
}

export function ruleCoversProduct(
  rule: CapacityRule,
  productId: string,
): boolean {
  return rule.productIds.includes(productId);
}

/** Total units a cart needs for one rule. */
export function unitsForRule(
  rule: CapacityRule,
  lines: CartLineInput[],
): number {
  let total = 0;
  for (const line of lines) {
    if (ruleCoversProduct(rule, line.productId)) {
      total += line.quantity * weightOf(rule, line.productId);
    }
  }
  return total;
}

/** Rules that at least one cart line belongs to. */
export function rulesForCart(
  state: CapacityState,
  lines: CartLineInput[],
): CapacityRule[] {
  return state.rules.filter((rule) =>
    lines.some((line) => ruleCoversProduct(rule, line.productId)),
  );
}

/**
 * Earliest pickup date a customer ordering "now" may choose for this rule.
 *
 * leadDays = 2 and it is Monday -> Wednesday.
 * With cutoff 22:00 and it is Monday 23:15 -> it counts as Tuesday -> Thursday.
 */
export function earliestDate(rule: CapacityRule, now: ShopNow): ISODate {
  let lead = Math.max(0, Math.floor(rule.leadDays || 0));
  const cutoff = parseTime(rule.cutoffTime);
  if (cutoff !== null && now.minutes !== undefined && now.minutes >= cutoff) {
    lead += 1;
  }
  return addDays(now.date, lead);
}

/** Latest pickup date customers may book for this rule. */
export function latestDate(rule: CapacityRule, now: ShopNow): ISODate {
  const horizon = Math.max(1, Math.floor(rule.horizonDays || 60));
  return addDays(now.date, horizon);
}

/**
 * THE main check. Used by the checkout function to block bad carts, and by
 * the date picker to grey out dates.
 *
 * Returns an empty array when the cart is fine.
 */
export function checkCart(
  state: CapacityState,
  input: { pickupDate: string | null | undefined; lines: CartLineInput[] },
  now: ShopNow,
): CapacityIssue[] {
  const rules = rulesForCart(state, input.lines);

  // Carts with no limited products are none of our business.
  if (rules.length === 0) return [];

  const date = input.pickupDate?.trim();
  if (!date) return [{ code: "MISSING_DATE" }];
  if (!isValidISODate(date)) return [{ code: "INVALID_DATE", date }];

  const issues: CapacityIssue[] = [];
  for (const rule of rules) {
    const base = { ruleId: rule.id, ruleName: rule.name, date };

    const earliest = earliestDate(rule, now);
    if (date < earliest) {
      issues.push({ ...base, code: "TOO_SOON", earliest });
      continue;
    }

    const latest = latestDate(rule, now);
    if (date > latest) {
      issues.push({ ...base, code: "TOO_FAR", latest });
      continue;
    }

    if (capacityFor(rule, date) === 0) {
      issues.push({ ...base, code: "CLOSED" });
      continue;
    }

    const needed = unitsForRule(rule, input.lines);
    const remaining = remainingFor(state, rule, date);
    if (needed > remaining) {
      issues.push({ ...base, code: "OVER_CAPACITY", needed, remaining });
    }
  }
  return issues;
}

export interface AvailabilityDay {
  date: ISODate;
  /** True when every rule touched by the cart can take this cart on this date. */
  available: boolean;
  rules: Array<{
    ruleId: string;
    name: string;
    capacity: number;
    used: number;
    remaining: number;
    needed: number;
  }>;
  /** Why the date is unavailable (first problem found), if it is. */
  reason?: IssueCode;
}

/**
 * Calendar of pickup dates for the date picker and the admin dashboard.
 * Pass the cart lines to know whether THIS cart fits each day; pass [] to
 * show raw capacity for every rule.
 */
export function availability(
  state: CapacityState,
  now: ShopNow,
  lines: CartLineInput[],
  days: number,
): AvailabilityDay[] {
  const rules = lines.length > 0 ? rulesForCart(state, lines) : state.rules;
  const result: AvailabilityDay[] = [];

  for (let i = 0; i < days; i++) {
    const date = addDays(now.date, i);
    const issues =
      lines.length > 0 ? checkCart(state, { pickupDate: date, lines }, now) : [];
    result.push({
      date,
      available: lines.length > 0 ? issues.length === 0 : true,
      reason: issues[0]?.code,
      rules: rules.map((rule) => {
        const capacity = capacityFor(rule, date);
        const used = usedFor(state, rule.id, date);
        return {
          ruleId: rule.id,
          name: rule.name,
          capacity,
          used,
          remaining: Math.max(0, capacity - used),
          needed: unitsForRule(rule, lines),
        };
      }),
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Orders -> usage
// ---------------------------------------------------------------------------

export interface Allocation {
  ruleId: string;
  productId: string;
  quantity: number;
  units: number;
}

/**
 * Which capacity an order consumes. Called by the orders/create webhook.
 * One line can count toward several rules if the product is in several rules.
 */
export function allocationsForOrder(
  rules: CapacityRule[],
  lines: CartLineInput[],
): Allocation[] {
  const out: Allocation[] = [];
  for (const rule of rules) {
    for (const line of lines) {
      if (line.quantity > 0 && ruleCoversProduct(rule, line.productId)) {
        out.push({
          ruleId: rule.id,
          productId: line.productId,
          quantity: line.quantity,
          units: line.quantity * weightOf(rule, line.productId),
        });
      }
    }
  }
  return out;
}

/** Sums allocations into the usage map stored in CapacityState. */
export function buildUsage(
  allocations: Array<{ pickupDate: ISODate; ruleId: string; units: number }>,
  fromDate?: ISODate,
): CapacityState["usage"] {
  const usage: CapacityState["usage"] = {};
  for (const a of allocations) {
    if (fromDate && a.pickupDate < fromDate) continue; // past days don't matter
    usage[a.pickupDate] ??= {};
    usage[a.pickupDate][a.ruleId] =
      (usage[a.pickupDate][a.ruleId] ?? 0) + a.units;
  }
  return usage;
}

// ---------------------------------------------------------------------------
// Customer-facing messages (English + Quebec French)
// ---------------------------------------------------------------------------

export function formatDate(date: ISODate, lang: "en" | "fr"): string {
  if (!isValidISODate(date)) return date;
  const monthsEn = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthsFr = [
    "janvier", "février", "mars", "avril", "mai", "juin",
    "juillet", "août", "septembre", "octobre", "novembre", "décembre",
  ];
  const daysEn = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const daysFr = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const [, m, d] = date.split("-").map(Number);
  const wd = weekdayOf(date);
  return lang === "fr"
    ? `${daysFr[wd]} ${d} ${monthsFr[m - 1]}`
    : `${daysEn[wd]}, ${monthsEn[m - 1]} ${d}`;
}

/** Turns an issue into the sentence the customer sees at checkout. */
export function formatIssue(issue: CapacityIssue, lang: string): string {
  const fr = lang.toLowerCase().startsWith("fr");
  const L: "en" | "fr" = fr ? "fr" : "en";
  const name = issue.ruleName ?? (fr ? "ces articles" : "these items");
  const date = issue.date ? formatDate(issue.date, L) : "";

  switch (issue.code) {
    case "MISSING_DATE":
      return fr
        ? "Veuillez choisir une date de cueillette dans votre panier avant de passer à la caisse."
        : "Please choose a pickup date in your cart before checking out.";
    case "INVALID_DATE":
      return fr
        ? "La date de cueillette choisie est invalide. Veuillez en choisir une autre dans votre panier."
        : "The selected pickup date is invalid. Please choose another one in your cart.";
    case "CLOSED":
      return fr
        ? `Nous ne prenons pas de commandes de ${name} pour le ${date}. Veuillez choisir une autre date.`
        : `We aren't taking ${name} orders for ${date}. Please choose another date.`;
    case "TOO_SOON":
      return fr
        ? `Il est trop tard pour commander ${name} pour le ${date}. La première date possible est le ${formatDate(issue.earliest!, L)}.`
        : `It's too late to order ${name} for ${date}. The earliest available date is ${formatDate(issue.earliest!, L)}.`;
    case "TOO_FAR":
      return fr
        ? `Les commandes de ${name} ne sont pas encore ouvertes pour le ${date}. Vous pouvez commander jusqu'au ${formatDate(issue.latest!, L)}.`
        : `${name} orders aren't open yet for ${date}. You can order up to ${formatDate(issue.latest!, L)}.`;
    case "OVER_CAPACITY":
      if (!issue.remaining) {
        return fr
          ? `Désolé, nous sommes complets pour ${name} le ${date}. Veuillez choisir une autre date.`
          : `Sorry, ${name} are sold out for ${date}. Please choose another date.`;
      }
      return fr
        ? `Il ne reste que ${issue.remaining} place(s) pour ${name} le ${date}, mais votre panier en demande ${issue.needed}. Réduisez la quantité ou choisissez une autre date.`
        : `Only ${issue.remaining} spot(s) left for ${name} on ${date}, but your cart needs ${issue.needed}. Reduce the quantity or choose another date.`;
  }
}

// ---------------------------------------------------------------------------
// Safety: never trust stored JSON blindly
// ---------------------------------------------------------------------------

function toNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Cleans a rule that came from a form or from JSON so the rest of the engine
 * can rely on its shape. Bad values become safe defaults instead of crashes.
 */
export function normalizeRule(raw: Partial<CapacityRule> & { id: string }): CapacityRule {
  const weekdayCapacity: CapacityRule["weekdayCapacity"] = {};
  for (const [k, v] of Object.entries(raw.weekdayCapacity ?? {})) {
    const day = Number(k);
    if (day >= 0 && day <= 6 && v !== null && v !== undefined && `${v}` !== "") {
      weekdayCapacity[day as Weekday] = Math.max(0, Math.floor(toNumber(v, 0)));
    }
  }
  const dateOverrides: CapacityRule["dateOverrides"] = {};
  for (const [date, v] of Object.entries(raw.dateOverrides ?? {})) {
    if (isValidISODate(date)) {
      dateOverrides[date] = Math.max(0, Math.floor(toNumber(v, 0)));
    }
  }
  const weights: CapacityRule["weights"] = {};
  for (const [productId, v] of Object.entries(raw.weights ?? {})) {
    const w = toNumber(v, 1);
    if (w > 0) weights[productId] = w;
  }
  return {
    id: raw.id,
    name: (raw.name ?? "").trim() || "Untitled rule",
    productIds: Array.from(new Set((raw.productIds ?? []).filter(Boolean))),
    weights,
    defaultCapacity: Math.max(0, Math.floor(toNumber(raw.defaultCapacity, 0))),
    weekdayCapacity,
    dateOverrides,
    leadDays: Math.max(0, Math.floor(toNumber(raw.leadDays, 0))),
    cutoffTime: parseTime(raw.cutoffTime ?? null) === null ? null : raw.cutoffTime!.trim(),
    horizonDays: Math.max(1, Math.floor(toNumber(raw.horizonDays, 60))),
  };
}

/** Parses state JSON from a metafield. Returns null if it is missing or broken. */
export function parseState(value: unknown): CapacityState | null {
  let obj: unknown = value;
  if (typeof value === "string") {
    try {
      obj = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const s = obj as Partial<CapacityState>;
  if (s.v !== 1 || !Array.isArray(s.rules)) return null;
  return {
    v: 1,
    rules: s.rules.filter((r) => r && typeof r.id === "string").map((r) => normalizeRule(r)),
    usage: s.usage && typeof s.usage === "object" ? s.usage : {},
    attributeKey: s.attributeKey || DEFAULT_ATTRIBUTE_KEY,
    timezone: typeof s.timezone === "string" ? s.timezone : undefined,
    updatedAt: s.updatedAt ?? "",
  };
}
