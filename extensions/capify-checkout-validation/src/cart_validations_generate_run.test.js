import { describe, expect, it } from "vitest";
import { cartValidationsGenerateRun } from "./cart_validations_generate_run";

const CAKE = "gid://shopify/Product/1";
const COOKIE = "gid://shopify/Product/9";

const state = {
  v: 1,
  attributeKey: "Pickup date",
  updatedAt: "2026-12-01T00:00:00Z",
  rules: [
    {
      id: "cakes",
      name: "Cakes",
      productIds: [CAKE],
      weights: {},
      defaultCapacity: 50,
      weekdayCapacity: {},
      dateOverrides: {},
      leadDays: 1,
      cutoffTime: "22:00",
      horizonDays: 60,
    },
  ],
  usage: { "2026-12-05": { cakes: 48 } },
};

/** Builds a fake Function input shaped like the input query result. */
function input({ step = "CHECKOUT_COMPLETION", date = "2026-12-05", qty = 1, product = CAKE, lang = "EN", withState = true } = {}) {
  return {
    buyerJourney: { step },
    cart: {
      pickupDate: date === null ? null : { value: date },
      lines: [
        {
          quantity: qty,
          merchandise: {
            __typename: "ProductVariant",
            id: "gid://shopify/ProductVariant/11",
            product: { id: product },
          },
        },
      ],
    },
    localization: { language: { isoCode: lang } },
    shop: { localTime: { date: "2026-12-01" } },
    validation: { state: withState ? { jsonValue: state } : null },
  };
}

const errorsOf = (result) => result.operations[0].validationAdd.errors;

describe("checkout validation function", () => {
  it("lets a cart that fits through", () => {
    expect(errorsOf(cartValidationsGenerateRun(input({ qty: 2 })))).toEqual([]);
  });

  it("blocks a cart that goes over capacity", () => {
    const errors = errorsOf(cartValidationsGenerateRun(input({ qty: 3 })));
    expect(errors).toEqual([
      {
        message:
          "Only 2 spot(s) left for Cakes on Saturday, December 5, but your cart needs 3. Reduce the quantity or choose another date.",
        target: "$.cart",
      },
    ]);
  });

  it("answers in French for French storefronts", () => {
    const errors = errorsOf(cartValidationsGenerateRun(input({ qty: 3, lang: "FR" })));
    expect(errors[0].message).toContain("Il ne reste que 2 place(s)");
  });

  it("requires a pickup date at checkout", () => {
    const errors = errorsOf(cartValidationsGenerateRun(input({ date: null })));
    expect(errors[0].message).toBe("Please choose a pickup date in your cart before checking out.");
  });

  it("does not block while the customer is still editing the cart", () => {
    expect(errorsOf(cartValidationsGenerateRun(input({ step: "CART_INTERACTION", qty: 99 })))).toEqual([]);
  });

  it("ignores carts without limited products", () => {
    expect(errorsOf(cartValidationsGenerateRun(input({ product: COOKIE, date: null, qty: 99 })))).toEqual([]);
  });

  it("fails open when no state is saved yet", () => {
    expect(errorsOf(cartValidationsGenerateRun(input({ withState: false, qty: 99 })))).toEqual([]);
  });
});
