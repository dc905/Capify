/**
 * Turns a Shopify order webhook payload into Capify allocations
 * ("this order uses 6 units of 'Cakes' on 2026-12-05").
 *
 * Pure functions, no database: easy to test (see orders.test.ts).
 */
import {
  allocationsForOrder,
  isValidISODate,
  type CapacityRule,
} from "./engine";

/** Fields of the REST-style order webhook payload that Capify reads. */
export interface OrderWebhookPayload {
  id: number | string;
  admin_graphql_api_id?: string;
  name?: string;
  cancelled_at?: string | null;
  note_attributes?: Array<{ name: string; value: string }>;
  customer?: { first_name?: string | null; last_name?: string | null } | null;
  line_items?: Array<{
    id: number | string;
    product_id: number | string | null;
    title?: string;
    variant_title?: string | null;
    quantity: number;
    /** Quantity after edits/removals, when Shopify sends it. */
    current_quantity?: number;
  }>;
}

export interface AllocationRow {
  orderId: string;
  orderName: string;
  customerName: string | null;
  pickupDate: string;
  ruleId: string;
  lineItemId: string;
  productId: string;
  productTitle: string;
  variantTitle: string | null;
  quantity: number;
  units: number;
  cancelled: boolean;
}

export const productGid = (id: number | string) =>
  String(id).startsWith("gid://") ? String(id) : `gid://shopify/Product/${id}`;

/** Reads the pickup date the date picker saved as a cart attribute. */
export function pickupDateFromOrder(
  order: OrderWebhookPayload,
  attributeKey: string,
): string | null {
  const attr = order.note_attributes?.find(
    (a) => a.name.trim().toLowerCase() === attributeKey.trim().toLowerCase(),
  );
  const value = attr?.value?.trim();
  return value && isValidISODate(value) ? value : null;
}

/**
 * All allocation rows for one order. Returns [] when the order has no
 * pickup date or no limited products (nothing to count).
 */
export function allocationRowsForOrder(
  order: OrderWebhookPayload,
  rules: CapacityRule[],
  attributeKey: string,
): AllocationRow[] {
  const pickupDate = pickupDateFromOrder(order, attributeKey);
  if (!pickupDate) return [];

  const orderId = order.admin_graphql_api_id ?? `gid://shopify/Order/${order.id}`;
  const customerName =
    [order.customer?.first_name, order.customer?.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() || null;

  const rows: AllocationRow[] = [];
  for (const item of order.line_items ?? []) {
    if (!item.product_id) continue; // custom line items have no product
    const quantity = item.current_quantity ?? item.quantity;
    const productId = productGid(item.product_id);
    for (const a of allocationsForOrder(rules, [{ productId, quantity }])) {
      rows.push({
        orderId,
        orderName: order.name ?? `#${order.id}`,
        customerName,
        pickupDate,
        ruleId: a.ruleId,
        lineItemId: String(item.id),
        productId,
        productTitle: item.title ?? "Product",
        variantTitle: item.variant_title || null,
        quantity: a.quantity,
        units: a.units,
        cancelled: Boolean(order.cancelled_at),
      });
    }
  }
  return rows;
}

/** Groups allocations for the prep sheet: what to make, per rule and product. */
export function prepSheet(
  rows: Array<Pick<AllocationRow, "ruleId" | "productTitle" | "variantTitle" | "quantity" | "units" | "cancelled">>,
  ruleNames: Record<string, string>,
) {
  const byRule = new Map<
    string,
    { ruleId: string; ruleName: string; units: number; items: Map<string, number> }
  >();
  for (const row of rows) {
    if (row.cancelled) continue;
    let group = byRule.get(row.ruleId);
    if (!group) {
      group = {
        ruleId: row.ruleId,
        ruleName: ruleNames[row.ruleId] ?? "Deleted rule",
        units: 0,
        items: new Map(),
      };
      byRule.set(row.ruleId, group);
    }
    group.units += row.units;
    const label = row.variantTitle && row.variantTitle !== "Default Title"
      ? `${row.productTitle} — ${row.variantTitle}`
      : row.productTitle;
    group.items.set(label, (group.items.get(label) ?? 0) + row.quantity);
  }
  return Array.from(byRule.values()).map((g) => ({
    ruleId: g.ruleId,
    ruleName: g.ruleName,
    units: g.units,
    items: Array.from(g.items.entries())
      .map(([label, quantity]) => ({ label, quantity }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  }));
}
