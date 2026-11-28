// @vitest-environment happy-dom
/**
 * Smoke test for the storefront date picker: loads the real engine bundle
 * and picker script into a fake page with a fake cart, then checks what the
 * customer would see and what gets saved.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Theme app extensions may only contain assets/blocks/snippets/locales,
// so this test lives outside the extension folder.
const here = dirname(fileURLToPath(import.meta.url));
const assets = resolve(here, "../extensions/capify-date-picker/assets");
const engineCode = readFileSync(resolve(assets, "capify-engine.js"), "utf8");
const pickerCode = readFileSync(resolve(assets, "capify-date-picker.js"), "utf8");

// Tomorrow and the next day in Montreal time, so the test never goes stale.
function montrealDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(now);
}

function setup({ cartItems, attributes = {}, usage = {} }) {
  const state = {
    v: 1,
    attributeKey: "Pickup date",
    timezone: "America/Toronto",
    updatedAt: "",
    rules: [
      {
        id: "cakes",
        name: "Cakes",
        productIds: ["gid://shopify/Product/1"],
        weights: {},
        defaultCapacity: 10,
        weekdayCapacity: {},
        dateOverrides: {},
        leadDays: 1,
        cutoffTime: null,
        horizonDays: 30,
      },
    ],
    usage,
  };
  document.body.innerHTML = `
    <div data-capify-picker data-lang="en" data-days="7"
      data-t-loading="Loading" data-t-selected="Pickup date: __DATE__" data-t-left="__COUNT__ left"
      data-t-full="Full" data-t-closed="Closed" data-t-unavailable="—" data-t-none="None"
      data-t-stale="Stale" data-t-required="Required" data-t-saved="Saved" data-t-save-error="Error" hidden>
      <script type="application/json" data-capify-state>${JSON.stringify(state)}</script>
      <p data-capify-status></p>
      <div data-capify-grid></div>
    </div>`;

  let cart = { items: cartItems, attributes };
  const fetchMock = vi.fn(async (url, options) => {
    if (String(url).endsWith("cart/update.js")) {
      const body = JSON.parse(options.body);
      cart = { ...cart, attributes: { ...cart.attributes, ...body.attributes } };
    }
    return { ok: true, json: async () => cart };
  });
  window.fetch = fetchMock;

  // Run the two storefront scripts exactly like the browser would.
  new Function(engineCode + ";window.CapifyEngine = CapifyEngine;")();
  new Function(pickerCode)();
  return { fetchMock, getCart: () => cart };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("storefront date picker", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete window.CapifyEngine;
  });

  it("stays hidden when the cart has no limited products", async () => {
    setup({ cartItems: [{ product_id: 9, quantity: 1 }] });
    await flush();
    await flush();
    expect(document.querySelector("[data-capify-picker]").hidden).toBe(true);
  });

  it("stays hidden when the cart is empty", async () => {
    setup({ cartItems: [] });
    await flush();
    await flush();
    expect(document.querySelector("[data-capify-picker]").hidden).toBe(true);
  });

  it("shows dates with remaining capacity for this cart", async () => {
    const tomorrow = montrealDate(1);
    setup({ cartItems: [{ product_id: 1, quantity: 3 }], usage: { [tomorrow]: { cakes: 8 } } });
    await flush();
    await flush();
    const root = document.querySelector("[data-capify-picker]");
    expect(root.hidden).toBe(false);
    const buttons = [...root.querySelectorAll(".capify-day")];
    expect(buttons).toHaveLength(7);
    expect(buttons[0].disabled).toBe(true); // today: too soon (1 day notice)
    expect(buttons[1].disabled).toBe(true); // tomorrow: only 2 left, cart needs 3
    expect(buttons[1].textContent).toContain("Full");
    expect(buttons[2].disabled).toBe(false);
    expect(buttons[2].textContent).toContain("10 left");
    expect(root.querySelector("[data-capify-status]").textContent).toBe("Required");
  });

  it("saves the chosen date as a cart attribute", async () => {
    const { getCart } = setup({ cartItems: [{ product_id: 1, quantity: 1 }] });
    await flush();
    await flush();
    const buttons = document.querySelectorAll(".capify-day");
    buttons[2].click();
    await flush();
    await flush();
    expect(getCart().attributes["Pickup date"]).toBe(montrealDate(2));
    expect(document.querySelector('[aria-selected="true"]')).toBe(document.querySelectorAll(".capify-day")[2]);
  });
});
