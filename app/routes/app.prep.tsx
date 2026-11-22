import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { formatDate, isValidISODate } from "../capacity/engine";
import { prepSheet } from "../capacity/orders";
import {
  allocationsOn,
  getSettings,
  listRules,
  upcomingPickupDates,
} from "../capacity/rules.server";
import { shopNow } from "../capacity/shop-time";

/**
 * The kitchen view: for one pickup date, what to make (totals per product)
 * and who is picking up what (per order). Built from Capify's own database,
 * so it works for pickups weeks away, not just the last 60 days of orders.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const settings = await getSettings(shop);
  const today = shopNow(settings.timezone).date;

  const upcoming = await upcomingPickupDates(shop, today);
  const requested = new URL(request.url).searchParams.get("date");
  const date = requested && isValidISODate(requested) ? requested : upcoming[0] ?? today;

  const [rows, rules] = await Promise.all([allocationsOn(shop, date), listRules(shop)]);
  const ruleNames = Object.fromEntries(rules.map((r) => [r.id, r.name]));

  // Pickup list: one entry per order.
  const orders = new Map<
    string,
    { orderName: string; customerName: string | null; cancelled: boolean; items: Map<string, number> }
  >();
  for (const row of rows) {
    let o = orders.get(row.orderId);
    if (!o) {
      o = { orderName: row.orderName, customerName: row.customerName, cancelled: row.cancelled, items: new Map() };
      orders.set(row.orderId, o);
    }
    const label =
      row.variantTitle && row.variantTitle !== "Default Title"
        ? `${row.productTitle} — ${row.variantTitle}`
        : row.productTitle;
    // A product in two rules appears twice in allocations; count it once here.
    o.items.set(label, Math.max(o.items.get(label) ?? 0, row.quantity));
  }

  return {
    date,
    label: formatDate(date, "en"),
    upcoming: upcoming.map((d) => ({ date: d, label: formatDate(d, "en") })),
    sheet: prepSheet(rows, ruleNames),
    orders: Array.from(orders.values()).map((o) => ({
      ...o,
      items: Array.from(o.items.entries()).map(([label, quantity]) => ({ label, quantity })),
    })),
  };
};

export default function PrepSheet() {
  const data = useLoaderData<typeof loader>();
  const activeOrders = data.orders.filter((o) => !o.cancelled);
  const cancelledOrders = data.orders.filter((o) => o.cancelled);

  return (
    <s-page heading={`Prep sheet — ${data.label}`}>
      <s-button slot="primary-action" icon="print" onClick={() => window.print()}>
        Print
      </s-button>

      <s-section heading="Choose a pickup date">
        <s-stack direction="block" gap="base">
          {data.upcoming.length > 0 && (
            <s-stack direction="inline" gap="small-200">
              {data.upcoming.map((d) => (
                <s-button
                  key={d.date}
                  href={`/app/prep?date=${d.date}`}
                  variant={d.date === data.date ? "primary" : "secondary"}
                >
                  {d.label}
                </s-button>
              ))}
            </s-stack>
          )}
          <Form method="get">
            <s-stack direction="inline" gap="base" alignItems="end">
              <label>
                Other date{" "}
                <input type="date" name="date" defaultValue={data.date} />
              </label>
              <s-button type="submit">Show</s-button>
            </s-stack>
          </Form>
        </s-stack>
      </s-section>

      <s-section heading="What to make">
        {data.sheet.length === 0 ? (
          <s-paragraph>No orders for this date yet.</s-paragraph>
        ) : (
          <s-stack direction="block" gap="base">
            {data.sheet.map((group) => (
              <s-box key={group.ruleId} padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-heading>
                    {group.ruleName} — {group.units} unit(s)
                  </s-heading>
                  <s-table>
                    <s-table-header-row>
                      <s-table-header>Product</s-table-header>
                      <s-table-header>Quantity</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {group.items.map((item) => (
                        <s-table-row key={item.label}>
                          <s-table-cell>{item.label}</s-table-cell>
                          <s-table-cell>{item.quantity}</s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>

      <s-section heading={`Pickup list (${activeOrders.length})`}>
        {activeOrders.length === 0 ? (
          <s-paragraph>Nobody is picking up on this date yet.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Order</s-table-header>
              <s-table-header>Customer</s-table-header>
              <s-table-header>Items</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {activeOrders.map((o) => (
                <s-table-row key={o.orderName}>
                  <s-table-cell>{o.orderName}</s-table-cell>
                  <s-table-cell>{o.customerName ?? "—"}</s-table-cell>
                  <s-table-cell>
                    {o.items.map((i) => `${i.quantity} × ${i.label}`).join(", ")}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {cancelledOrders.length > 0 && (
        <s-section heading="Cancelled (not counted)">
          <s-paragraph>{cancelledOrders.map((o) => o.orderName).join(", ")}</s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
