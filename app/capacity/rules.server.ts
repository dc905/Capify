/**
 * Database access for capacity rules, settings and allocations.
 * Keeps all Prisma code in one place so routes stay readable.
 */
import type { CapacityRule as DbRule } from "@prisma/client";
import db from "../db.server";
import { normalizeRule, type CapacityRule } from "./engine";
import type { AllocationRow } from "./orders";
import type { RuleFormValues } from "./rule-form";

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** DB row -> engine rule (what the engine, Function and date picker use). */
export function toEngineRule(row: DbRule): CapacityRule {
  return normalizeRule({
    id: row.id,
    name: row.name,
    productIds: parseJson<string[]>(row.productIds, []),
    weights: parseJson<Record<string, number>>(row.weights, {}),
    defaultCapacity: row.defaultCapacity,
    weekdayCapacity: parseJson(row.weekdayCapacity, {}),
    dateOverrides: parseJson(row.dateOverrides, {}),
    leadDays: row.leadDays,
    cutoffTime: row.cutoffTime,
    horizonDays: row.horizonDays,
  });
}

/** DB row -> form values (for the edit page). */
export function toFormValues(row: DbRule): RuleFormValues {
  const rule = toEngineRule(row);
  const titles = parseJson<Record<string, string>>(row.productTitles, {});
  return {
    name: rule.name,
    products: rule.productIds.map((id) => ({
      id,
      title: titles[id] ?? id,
      weight: rule.weights[id] ?? 1,
    })),
    defaultCapacity: rule.defaultCapacity,
    weekdayCapacity: rule.weekdayCapacity,
    dateOverrides: rule.dateOverrides,
    leadDays: rule.leadDays,
    cutoffTime: rule.cutoffTime,
    horizonDays: rule.horizonDays,
  };
}

function toDbData(values: RuleFormValues) {
  const weights: Record<string, number> = {};
  const titles: Record<string, string> = {};
  for (const p of values.products) {
    titles[p.id] = p.title;
    if (p.weight !== 1) weights[p.id] = p.weight;
  }
  return {
    name: values.name,
    productIds: JSON.stringify(values.products.map((p) => p.id)),
    productTitles: JSON.stringify(titles),
    weights: JSON.stringify(weights),
    defaultCapacity: values.defaultCapacity,
    weekdayCapacity: JSON.stringify(values.weekdayCapacity),
    dateOverrides: JSON.stringify(values.dateOverrides),
    leadDays: values.leadDays,
    cutoffTime: values.cutoffTime,
    horizonDays: values.horizonDays,
  };
}

export async function listRules(shop: string) {
  return db.capacityRule.findMany({ where: { shop }, orderBy: { createdAt: "asc" } });
}

export async function getRule(shop: string, id: string) {
  return db.capacityRule.findFirst({ where: { shop, id } });
}

export async function createRule(shop: string, values: RuleFormValues) {
  return db.capacityRule.create({ data: { shop, ...toDbData(values) } });
}

export async function updateRule(shop: string, id: string, values: RuleFormValues) {
  // updateMany + shop filter = a shop can never edit another shop's rule.
  await db.capacityRule.updateMany({ where: { shop, id }, data: toDbData(values) });
}

export async function deleteRule(shop: string, id: string) {
  await db.capacityRule.deleteMany({ where: { shop, id } });
}

export async function getSettings(shop: string) {
  return (
    (await db.shopSettings.findUnique({ where: { shop } })) ?? {
      shop,
      timezone: "UTC",
      validationId: null as string | null,
      updatedAt: new Date(),
    }
  );
}

export async function saveSettings(
  shop: string,
  data: { timezone?: string; validationId?: string | null },
) {
  return db.shopSettings.upsert({
    where: { shop },
    create: { shop, timezone: data.timezone ?? "UTC", validationId: data.validationId ?? null },
    update: data,
  });
}

/**
 * Replaces all allocations of one order. Webhooks can arrive more than once
 * and orders can be edited, so "delete then insert" keeps things correct
 * (idempotent) without tracking what changed.
 */
export async function replaceOrderAllocations(
  shop: string,
  orderId: string,
  rows: AllocationRow[],
) {
  await db.$transaction([
    db.allocation.deleteMany({ where: { shop, orderId } }),
    ...rows.map((row) => db.allocation.create({ data: { shop, ...row } })),
  ]);
}

export async function activeAllocationsFrom(shop: string, fromDate: string) {
  return db.allocation.findMany({
    where: { shop, cancelled: false, pickupDate: { gte: fromDate } },
  });
}

export async function allocationsOn(shop: string, pickupDate: string) {
  return db.allocation.findMany({
    where: { shop, pickupDate },
    orderBy: [{ orderName: "asc" }, { productTitle: "asc" }],
  });
}

/** Upcoming dates that have at least one active order (for the prep sheet). */
export async function upcomingPickupDates(shop: string, fromDate: string, take = 30) {
  const rows = await db.allocation.findMany({
    where: { shop, cancelled: false, pickupDate: { gte: fromDate } },
    distinct: ["pickupDate"],
    select: { pickupDate: true },
    orderBy: { pickupDate: "asc" },
    take,
  });
  return rows.map((r) => r.pickupDate);
}

// --- Privacy / compliance webhooks -----------------------------------------

export async function redactCustomerOrders(shop: string, orderIds: string[]) {
  if (orderIds.length === 0) return;
  await db.allocation.updateMany({
    where: { shop, orderId: { in: orderIds } },
    data: { customerName: null },
  });
}

export async function deleteShopData(shop: string) {
  await db.$transaction([
    db.allocation.deleteMany({ where: { shop } }),
    db.capacityRule.deleteMany({ where: { shop } }),
    db.shopSettings.deleteMany({ where: { shop } }),
  ]);
}
