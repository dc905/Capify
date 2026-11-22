// @ts-check
/**
 * Capify checkout validation (Shopify Function).
 *
 * Shopify calls this function with the data asked for in
 * cart_validations_generate_run.graphql. We return a list of errors; any
 * error BLOCKS checkout and is shown to the customer.
 *
 * All the real logic lives in the shared capacity engine, so this file only
 * translates "Shopify input" -> "engine input" -> "Shopify output".
 *
 * Why the engine import path climbs out of the extension folder: the engine
 * is shared with the app server and the storefront date picker. Shopify's
 * build step bundles it into the WebAssembly module with esbuild.
 */
import {
  checkCart,
  formatIssue,
  parseState,
} from "../../../app/capacity/engine";

/**
 * @param {any} input The result of the input query (typed in generated/api.ts after `npm run typegen`).
 * @returns {{ operations: Array<{ validationAdd: { errors: Array<{ message: string, target: string }> } }> }}
 */
export function cartValidationsGenerateRun(input) {
  const errors = validate(input);
  return { operations: [{ validationAdd: { errors } }] };
}

/**
 * @param {any} input
 * @returns {Array<{ message: string, target: string }>}
 */
export function validate(input) {
  // 1. No state saved yet (app just installed, or metafield broken):
  //    FAIL OPEN. Never block a shop's checkout because of our own problem.
  const state = parseState(input?.validation?.state?.jsonValue);
  if (!state || state.rules.length === 0) return [];

  // 2. While the customer is just editing the cart, don't block cart updates.
  //    We enforce at checkout. (Blocking "add to cart" before a date is
  //    chosen would make it impossible to add the products at all.)
  if (input?.buyerJourney?.step === "CART_INTERACTION") return [];

  // 3. Convert Shopify cart lines into the engine's simple format.
  /** @type {Array<{ productId: string, quantity: number }>} */
  const lines = [];
  for (const line of input?.cart?.lines ?? []) {
    const productId = line?.merchandise?.product?.id;
    if (line?.merchandise?.__typename === "ProductVariant" && productId) {
      lines.push({ productId, quantity: line.quantity });
    }
  }

  // 4. The Function only knows today's DATE in the shop's timezone, not the
  //    exact time, so the daily cutoff is enforced by the date picker and
  //    lead days are enforced here at day level. See README "Known limits".
  const now = { date: input?.shop?.localTime?.date };
  if (!now.date) return [];

  const issues = checkCart(
    state,
    { pickupDate: input?.cart?.pickupDate?.value, lines },
    now,
  );

  const lang = String(input?.localization?.language?.isoCode ?? "EN");
  return issues.map((issue) => ({
    message: formatIssue(issue, lang),
    target: "$.cart",
  }));
}
