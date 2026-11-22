import { describe, expect, it } from "vitest";
import { normalizeRule } from "./engine";
import { allocationRowsForOrder, pickupDateFromOrder, prepSheet, type OrderWebhookPayload } from "./orders";

const cakes = normalizeRule({
  id: "cakes",
  name: "Cakes",
  productIds: ["gid://shopify/Product/1", "gid://shopify/Product/3"],
  weights: { "gid://shopify/Product/3": 5 },
  defaultCapacity: 50,
});

const order: OrderWebhookPayload = {
  id: 1001,
  admin_graphql_api_id: "gid://shopify/Order/1001",
  name: "#1001",
  cancelled_at: null,
  note_attributes: [{ name: "Pickup date", value: "2026-12-05" }],
  customer: { first_name: "Julie", last_name: "Tremblay" },
  line_items: [
    { id: 1, product_id: 1, title: "Matcha cake", variant_title: "8 inch", quantity: 2 },
    { id: 2, product_id: 3, title: "Wedding cake", variant_title: null, quantity: 1 },
    { id: 3, product_id: 9, title: "Cookie box", variant_title: null, quantity: 4 },
    { id: 4, product_id: null, title: "Custom message", quantity: 1 },
  ],
};

describe("order webhooks -> allocations", () => {
  it("reads the pickup date attribute (case-insensitive)", () => {
    expect(pickupDateFromOrder(order, "pickup date")).toBe("2026-12-05");
    expect(pickupDateFromOrder({ ...order, note_attributes: [{ name: "Pickup date", value: "soon" }] }, "Pickup date")).toBeNull();
  });

  it("creates one row per limited line, with weights", () => {
    const rows = allocationRowsForOrder(order, [cakes], "Pickup date");
    expect(rows.map((r) => [r.productTitle, r.quantity, r.units])).toEqual([
      ["Matcha cake", 2, 2],
      ["Wedding cake", 1, 5],
    ]);
    expect(rows[0]).toMatchObject({
      orderId: "gid://shopify/Order/1001",
      orderName: "#1001",
      customerName: "Julie Tremblay",
      pickupDate: "2026-12-05",
      cancelled: false,
    });
  });

  it("uses current_quantity after order edits", () => {
    const edited = { ...order, line_items: [{ ...order.line_items![0], current_quantity: 0 }] };
    expect(allocationRowsForOrder(edited, [cakes], "Pickup date")).toEqual([]);
  });

  it("marks cancelled orders", () => {
    const rows = allocationRowsForOrder({ ...order, cancelled_at: "2026-12-02T10:00:00Z" }, [cakes], "Pickup date");
    expect(rows.every((r) => r.cancelled)).toBe(true);
  });

  it("ignores orders without a pickup date", () => {
    expect(allocationRowsForOrder({ ...order, note_attributes: [] }, [cakes], "Pickup date")).toEqual([]);
  });
});

describe("prep sheet", () => {
  it("totals what to make per rule, skipping cancelled orders", () => {
    const sheet = prepSheet(
      [
        { ruleId: "cakes", productTitle: "Matcha cake", variantTitle: "8 inch", quantity: 2, units: 2, cancelled: false },
        { ruleId: "cakes", productTitle: "Matcha cake", variantTitle: "8 inch", quantity: 3, units: 3, cancelled: false },
        { ruleId: "cakes", productTitle: "Tiramisu", variantTitle: "Default Title", quantity: 1, units: 1, cancelled: false },
        { ruleId: "cakes", productTitle: "Tiramisu", variantTitle: "Default Title", quantity: 9, units: 9, cancelled: true },
      ],
      { cakes: "Cakes" },
    );
    expect(sheet).toEqual([
      {
        ruleId: "cakes",
        ruleName: "Cakes",
        units: 6,
        items: [
          { label: "Matcha cake — 8 inch", quantity: 5 },
          { label: "Tiramisu", quantity: 1 },
        ],
      },
    ]);
  });
});
