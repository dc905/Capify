import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { DEFAULT_ATTRIBUTE_KEY } from "../capacity/engine";
import {
  allocationRowsForOrder,
  type OrderWebhookPayload,
} from "../capacity/orders";
import {
  listRules,
  replaceOrderAllocations,
  toEngineRule,
} from "../capacity/rules.server";
import { syncState } from "../capacity/sync.server";

/**
 * orders/create, orders/updated, orders/cancelled
 *
 * 1. Work out how much capacity this order uses (or stops using).
 * 2. Save it in our database (replacing any previous version of the order).
 * 3. Republish the state so the storefront and checkout see the new numbers.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const order = payload as OrderWebhookPayload;

  const rules = (await listRules(shop)).map(toEngineRule);
  if (rules.length === 0) return new Response();

  const orderId =
    order.admin_graphql_api_id ?? `gid://shopify/Order/${order.id}`;
  const rows = allocationRowsForOrder(order, rules, DEFAULT_ATTRIBUTE_KEY);
  await replaceOrderAllocations(shop, orderId, rows);

  if (admin) {
    try {
      await syncState(admin, shop);
    } catch (error) {
      // Don't fail the webhook (Shopify would retry forever); log instead.
      console.error(`[capify] ${topic} sync failed for ${shop}`, error);
    }
  }
  return new Response();
};
