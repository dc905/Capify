import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { deleteShopData, redactCustomerOrders } from "../capacity/rules.server";

/**
 * Mandatory privacy webhooks for public apps.
 * Capify only stores, per order: order number, customer name (for the
 * pickup list), products and quantities.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const body = payload as { orders_to_redact?: Array<number | string>; orders_requested?: Array<number | string> };

  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST":
      // Data we hold for the customer = their name on the listed orders.
      // The merchant can see it on the prep sheet; nothing else to send.
      console.log(`[capify] data request for ${shop}: orders ${JSON.stringify(body.orders_requested ?? [])}`);
      break;
    case "CUSTOMERS_REDACT":
      await redactCustomerOrders(
        shop,
        (body.orders_to_redact ?? []).map((id) => `gid://shopify/Order/${id}`),
      );
      break;
    case "SHOP_REDACT":
      await deleteShopData(shop);
      break;
  }
  return new Response();
};
