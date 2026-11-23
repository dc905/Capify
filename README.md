# Capify: production capacity limits for made-to-order shops

**Capify stops Shopify stores from selling more than they can make.**

A bakery that can bake 50 cakes on Saturday sets “Cakes: 50 per day”. Customers
pick a pickup date in the cart, see how many spots are left, and the 51st cake
is blocked at checkout, no matter how the orders are split. The kitchen gets a
printable prep sheet for each day.

> Built for bakeries, cake makers, caterers, butchers, meal-prep companies,
> florists and chocolatiers: anyone with limited daily production.

## The problem

Merchants have been asking for this on the Shopify Community for years, and the
threads stay unresolved:

- [How can I set daily limits on specific product preorders?](https://community.shopify.com/t/how-can-i-set-daily-limits-on-specific-product-preorders/49949)
  (2021, still active in January 2026: “we basically gave up”)
- [Limit the total number of products sold per pickup date](https://community.shopify.com/t/limit-the-total-number-of-products-sold-per-pickup-date/260581)
  (2023: “many apps limit the NUMBER OF ORDERS per pickup date, but don’t limit the number of cakes”)
- [How can I limit daily orders of a specific product?](https://community.shopify.com/t/how-can-i-limit-daily-orders-of-a-specific-product-in-my-store/86681)
  (2021 → 2026: a solo baker who can make 10 cakes a day)
- [Pickup scheduling for bakery](https://community.shopify.com/t/pickup-scheduling-for-bakery/575247)
  (Nov 2025: a cottage bakery doing preorder pickups)

Shopify inventory is one number per product that never resets per day, and
pickup apps cap the number of **orders**, not the number of **items**. One
customer ordering 20 cakes blows through a 50-orders-per-day limit's purpose.

## What Capify does

| Feature | Where |
|---|---|
| **Capacity rules:** products share one daily limit (all cake flavours = 50/day) | Admin |
| **Weights:** big items use more capacity (a wedding cake = 5 cakes) | Admin |
| **Weekly schedule, closed days and special dates** (Christmas Eve = 120, Christmas = closed) | Admin |
| **Notice and cutoff:** “order by 22:00 the day before” | Admin |
| **Pickup date picker** showing what’s left for *this* cart, in English and French | Storefront |
| **Checkout protection:** a Shopify Function blocks any cart that doesn’t fit | Checkout |
| **Prep sheet and pickup list** per day, printable | Admin |

## How it works

```
                ┌────────────────────────────┐
                │  app/capacity/engine.ts    │  ← one shared “brain”
                │  (pure TypeScript, no deps)│
                └──────┬───────────┬─────────┘
          bundled into │           │ imported by
     ┌─────────────────▼──┐   ┌────▼──────────────────────┐   ┌────────────────────┐
     │ Storefront picker  │   │ Checkout Function (Wasm)  │   │ App server (Node)  │
     │ theme app extension│   │ cart.validations.generate │   │ admin + webhooks   │
     └─────────▲──────────┘   └────────────▲──────────────┘   └───┬────────────▲───┘
               │ reads                     │ reads                │ writes     │ orders/*
     app-installation metafield   validation metafield  ◄────────┘  (state)   │ webhooks
            capify.state            $app:capify.state                         │
                                                                   Shopify orders
```

1. The merchant sets rules in the admin (saved in the app database).
2. Every order webhook records how many units it uses for its pickup date.
3. After every change, the server publishes a small JSON **state** (rules +
   units sold per date) to two metafields.
4. The **date picker** reads the state in Liquid and shows what fits the cart.
5. The **checkout Function** reads the same state and blocks carts that
   don’t fit. Functions can’t call our server, which is why the state lives
   in a metafield.

All three use the **same engine code**, so the storefront, checkout and admin
always agree. The engine has no Shopify dependency, so other platforms
(WooCommerce, Wix) could reuse it with a new connector.

## Project structure

```
app/
  capacity/
    engine.ts          Capacity logic shared everywhere (+ engine.test.ts)
    orders.ts          Order webhook → capacity used, prep sheet grouping
    rule-form.ts       Admin form parsing/validation
    shop-time.ts       “Now” in the shop’s timezone
    rules.server.ts    Database access (Prisma)
    sync.server.ts     Publishes state to metafields, turns on checkout protection
    browser.ts         Entry for the storefront bundle
  routes/
    app._index.tsx     Dashboard: setup checklist + next 14 days
    app.rules.*.tsx    Capacity rules list and editor
    app.prep.tsx       Prep sheet and pickup list
    webhooks.orders.tsx        orders/create, updated, cancelled
    webhooks.compliance.tsx    Mandatory privacy webhooks
extensions/
  capify-checkout-validation/  Shopify Function (blocks checkout)
  capify-date-picker/          Theme app extension (pickup date block)
prisma/                        Database schema + migrations
scripts/build-engine.mjs       Bundles the engine for the storefront
tests/                         Storefront date picker test
docs/                          Setup guide and architecture walkthrough
```

## Getting started

See **[docs/SETUP.md](docs/SETUP.md)** for step-by-step instructions (Partner
account, development store, first run), and
**[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** for how everything fits together.

```shell
npm install
npm test              # 42 unit tests: engine, Function, orders, date picker
shopify app dev       # run the app on your development store
```

## Known limits (and what’s next)

- **Cutoff time at checkout:** the Function only knows today’s *date* in the
  shop’s timezone, not the exact time, so the daily cutoff is enforced by the
  date picker; the Function enforces notice in whole days. Next step: pass the
  cutoff to the Function through input query variables.
- **Simultaneous checkouts:** usage updates when the order webhook arrives
  (usually seconds). Two customers completing checkout for the very last spot
  at the same moment could both succeed. Acceptable for bakeries; a stricter
  version would reserve capacity at checkout.
- **One location / one pickup date per cart.** Multi-location capacity is a
  natural next feature.
- **Admin UI is English;** storefront and checkout messages are English + French.

## Tech

Shopify app template (React Router 7) · Polaris web components · App Bridge ·
Prisma (SQLite in development) · Shopify Functions (JavaScript → WebAssembly) ·
Theme app extensions · Vitest

---

Built by Diego Chidiac (Concordia Software Engineering), with Claude as a
coding partner.
