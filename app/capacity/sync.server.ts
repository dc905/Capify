/**
 * Keeps Shopify in sync with Capify's database.
 *
 * The Shopify Function and the storefront date picker can't call our server
 * (Functions have no network access in normal plans), so after every change
 * we publish a small JSON "state" (rules + units sold per date) to two
 * metafields that Shopify hands to them:
 *
 *   - AppInstallation metafield  capify.state  -> read by the date picker
 *     in Liquid as {{ app.metafields.capify.state }}
 *   - Validation metafield  $app:capify.state  -> read by the checkout
 *     Function through its input query
 */
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import {
  buildUsage,
  DEFAULT_ATTRIBUTE_KEY,
  type CapacityState,
} from "./engine";
import {
  activeAllocationsFrom,
  getSettings,
  listRules,
  saveSettings,
  toEngineRule,
} from "./rules.server";
import { shopNow } from "./shop-time";

type Admin = AdminApiContext;

interface UserError {
  field?: string[] | null;
  message: string;
  code?: string | null;
}

async function gql<T>(admin: Admin, query: string, variables?: Record<string, unknown>): Promise<T> {
  const response = await admin.graphql(query, variables ? { variables } : undefined);
  const json = (await response.json()) as { data?: T; errors?: unknown[] };
  if (json.errors?.length) {
    throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors)}`);
  }
  return json.data as T;
}

/** Saves the shop's timezone (needed to know what "today" is for the shop). */
export async function refreshShopInfo(admin: Admin, shop: string) {
  const data = await gql<{ shop: { ianaTimezone: string } }>(
    admin,
    `#graphql
    query CapifyShopInfo { shop { ianaTimezone } }`,
  );
  return saveSettings(shop, { timezone: data.shop.ianaTimezone || "UTC" });
}

/** Builds the state from the database. Past dates are dropped to stay small. */
export async function buildState(shop: string): Promise<CapacityState> {
  const settings = await getSettings(shop);
  const today = shopNow(settings.timezone).date;
  const [rules, allocations] = await Promise.all([
    listRules(shop),
    activeAllocationsFrom(shop, today),
  ]);
  return {
    v: 1,
    rules: rules.map(toEngineRule),
    usage: buildUsage(allocations, today),
    attributeKey: DEFAULT_ATTRIBUTE_KEY,
    updatedAt: new Date().toISOString(),
  };
}

/** Rebuilds the state and publishes it to both metafields. */
export async function syncState(admin: Admin, shop: string) {
  const [state, settings, install] = await Promise.all([
    buildState(shop),
    getSettings(shop),
    gql<{ currentAppInstallation: { id: string } }>(
      admin,
      `#graphql
      query CapifyInstallation { currentAppInstallation { id } }`,
    ),
  ]);

  const value = JSON.stringify(state);
  const metafields: Array<Record<string, string>> = [
    {
      ownerId: install.currentAppInstallation.id,
      namespace: "capify",
      key: "state",
      type: "json",
      value,
    },
  ];
  if (settings.validationId) {
    metafields.push({
      ownerId: settings.validationId,
      namespace: "$app:capify",
      key: "state",
      type: "json",
      value,
    });
  }

  const data = await gql<{ metafieldsSet: { userErrors: UserError[] } | null }>(
    admin,
    `#graphql
    mutation CapifySaveState($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id }
        userErrors { field message code }
      }
    }`,
    { metafields },
  );
  const errors = data.metafieldsSet?.userErrors ?? [];
  if (errors.length) {
    // A deleted validation is the usual cause: forget it so the merchant can re-activate.
    if (settings.validationId && JSON.stringify(errors).toLowerCase().includes("owner")) {
      await saveSettings(shop, { validationId: null });
    }
    throw new Error(`Could not save capacity state: ${JSON.stringify(errors)}`);
  }
  return state;
}

export interface ProtectionStatus {
  active: boolean;
  validationId: string | null;
}

/** Is Capify's checkout validation installed and enabled on this shop? */
export async function protectionStatus(admin: Admin, shop: string): Promise<ProtectionStatus> {
  const settings = await getSettings(shop);
  if (!settings.validationId) return { active: false, validationId: null };
  const data = await gql<{ validation: { id: string; enabled: boolean } | null }>(
    admin,
    `#graphql
    query CapifyValidation($id: ID!) { validation(id: $id) { id enabled } }`,
    { id: settings.validationId },
  );
  if (!data.validation) {
    await saveSettings(shop, { validationId: null });
    return { active: false, validationId: null };
  }
  return { active: data.validation.enabled, validationId: data.validation.id };
}

/**
 * Turns on checkout protection: finds Capify's validation Function and
 * creates a validation for it (the equivalent of the merchant enabling it in
 * Settings > Checkout > Checkout rules), then publishes the state to it.
 */
export async function activateProtection(admin: Admin, shop: string) {
  const status = await protectionStatus(admin, shop);
  if (status.active) return status;

  if (status.validationId) {
    // It exists but was turned off: turn it back on.
    const data = await gql<{ validationUpdate: { userErrors: UserError[] } | null }>(
      admin,
      `#graphql
      mutation CapifyEnableValidation($id: ID!, $validation: ValidationUpdateInput!) {
        validationUpdate(id: $id, validation: $validation) {
          validation { id enabled }
          userErrors { field message }
        }
      }`,
      { id: status.validationId, validation: { enable: true } },
    );
    const errors = data.validationUpdate?.userErrors ?? [];
    if (errors.length) throw new Error(errors.map((e) => e.message).join(", "));
  } else {
    const fns = await gql<{ shopifyFunctions: { nodes: Array<{ id: string; title: string }> } }>(
      admin,
      `#graphql
      query CapifyFunctions {
        shopifyFunctions(first: 25, apiType: "cart_checkout_validation") {
          nodes { id title }
        }
      }`,
    );
    const fn =
      fns.shopifyFunctions.nodes.find((f) => /capify/i.test(f.title)) ??
      fns.shopifyFunctions.nodes[0];
    if (!fn) {
      throw new Error(
        "Capify's checkout Function isn't deployed yet. Run `shopify app deploy` (or `shopify app dev`) and try again.",
      );
    }
    const data = await gql<{
      validationCreate: { validation: { id: string } | null; userErrors: UserError[] } | null;
    }>(
      admin,
      `#graphql
      mutation CapifyCreateValidation($validation: ValidationCreateInput!) {
        validationCreate(validation: $validation) {
          validation { id enabled }
          userErrors { field message }
        }
      }`,
      { validation: { functionId: fn.id, enable: true, blockOnFailure: false } },
    );
    const errors = data.validationCreate?.userErrors ?? [];
    const validationId = data.validationCreate?.validation?.id;
    if (errors.length || !validationId) {
      throw new Error(errors.map((e) => e.message).join(", ") || "Could not create the validation.");
    }
    await saveSettings(shop, { validationId });
  }

  await syncState(admin, shop);
  return protectionStatus(admin, shop);
}
