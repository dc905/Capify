# How Capify works

A guided tour of the architecture and the decisions behind it. Read it with
the code open; sections 1 → 6 follow the path of a cart from storefront to
checkout to the kitchen.

---

## 1. The core idea in one sentence

**Count units per pickup date, and block checkout when a cart needs more units
than are left.**

Everything else (admin pages, webhooks, metafields, date picker) exists to
feed that one check the right data and show its result nicely.

---

## 2. The engine: `app/capacity/engine.ts`

Start here. It's plain TypeScript with no imports, and `engine.test.ts`
reads like a spec.

### Data model

- `CapacityRule`: products sharing one limit. Key fields:
  `productIds`, `weights`, `defaultCapacity`, `weekdayCapacity`,
  `dateOverrides`, `leadDays`, `cutoffTime`, `horizonDays`.
- `CapacityState`: what gets published to Shopify:
  `{ v: 1, rules, usage, attributeKey, timezone, updatedAt }`.
  `usage["2026-12-05"]["cakes"] = 38` means 38 units are sold for that date.
- Dates are strings `"YYYY-MM-DD"` **in the shop's timezone**.

### Key functions (read them in this order)

| Function | Question it answers |
|---|---|
| `capacityFor(rule, date)` | How many units can we make that day? Precedence: date override > weekday > default. 0 = closed. |
| `unitsForRule(rule, lines)` | How many units does this cart need? `quantity × weight`, summed across all products in the rule. **This is the "items, not orders" part.** |
| `remainingFor(state, rule, date)` | capacity − used, never negative. |
| `earliestDate(rule, now)` | `today + leadDays`, +1 day if we're past the cutoff. |
| `checkCart(state, {pickupDate, lines}, now)` | **The main check.** Returns a list of issues (empty = OK). |
| `availability(state, now, lines, days)` | `checkCart` for each upcoming day, used by the date picker and dashboard. |
| `allocationsForOrder(rules, lines)` | Which rules an order consumes, and how many units. |
| `formatIssue(issue, lang)` | The sentence the customer sees, in EN or FR. |
| `parseState` / `normalizeRule` | Never trust stored JSON: bad values become safe defaults. |

### Design decisions to be able to explain

1. **Zero dependencies.** The same file runs in the Shopify Function
   (WebAssembly, no `Intl`, tight limits), in Node, and in the browser.
   One source of truth means the storefront, checkout and admin can't
   disagree.
2. **String dates + UTC arithmetic.** `addDays` uses `Date` in UTC only for
   day math, so no server or customer timezone can shift a date.
3. **Issues, not booleans.** `checkCart` returns *why* a cart fails, so the UI
   can say "Full" vs "Closed" vs "too soon" and give a precise message.
4. **Rules are independent.** A product can be in several rules (e.g. "Cakes"
   and "Oven time"); each rule is checked separately.

---

## 3. Checkout protection: the Shopify Function

`extensions/capify-checkout-validation/`

### What a Shopify Function is

A small program Shopify runs **inside its own infrastructure** at specific
moments (here: when a cart is validated at checkout). You write JavaScript;
the CLI compiles it to **WebAssembly**. It has no network access, no
filesystem, and strict time/memory limits. That's why it's fast and safe
enough for Shopify to run on every checkout.

### The three files

- `shopify.extension.toml`: target `cart.validations.generate.run` (the
  Cart and Checkout Validation API), the input query file, and the export name.
- `src/cart_validations_generate_run.graphql`: **the input query.** The
  Function receives exactly these fields, nothing more: cart lines with
  product IDs, the `Pickup date` cart attribute, the buyer journey step, the
  storefront language, the shop's local date, and the state metafield on the
  validation.
- `src/cart_validations_generate_run.js`: converts Shopify input → engine
  input, calls `checkCart`, returns
  `{ operations: [{ validationAdd: { errors: [{ message, target: "$.cart" }] } }] }`.
  Any error blocks checkout.

### Decisions to be able to explain

- **Fail open** (no state → no errors, `blockOnFailure: false`). A bug in our
  app should never stop a shop from selling.
- **Skip `CART_INTERACTION`.** Validation also runs on cart changes; blocking
  "add to cart" before a date is chosen would make it impossible to add the
  product at all. We enforce at checkout.
- **Why a metafield?** The Function can't call our server (network access is
  only for Enterprise custom apps). So the server *pushes* the state to a
  metafield on the validation, and the input query *pulls* it in.
- **Plan detail:** checkout-blocking Functions work on any plan **when shipped
  in a public App Store app**. Custom (single-store) apps with Functions
  require Shopify Plus. That's a reason Capify is built as a public app.

### How it gets turned on

`activateProtection()` in `sync.server.ts` calls `validationCreate` with
`functionHandle: "capify-checkout-validation"`, then publishes the state to
that validation's metafield. Merchants could also enable it manually under
Settings → Checkout → Checkout rules.

---

## 4. The server: keeping Shopify up to date

### Database (`prisma/schema.prisma`)

- `CapacityRule`: the merchant's rules (JSON fields stored as strings because
  SQLite has no JSON column).
- `ShopSettings`: timezone and the validation ID.
- `Allocation`: one row per (order line × rule): pickup date, units,
  customer name, cancelled flag.

**Why store allocations ourselves instead of asking Shopify for orders?**
(1) Speed: building state is one DB query. (2) Shopify's API only exposes the
**last 60 days** of orders without extra approval, but a bakery's Christmas
preorders can be placed months ahead. One forum poster hit exactly this
problem with another app.

### Order webhooks (`app/routes/webhooks.orders.tsx`)

`orders/create`, `orders/updated`, `orders/cancelled` all go to one handler:

1. `allocationRowsForOrder()` (pure, in `orders.ts`) reads the `Pickup date`
   note attribute and the line items, and applies the rules and weights.
2. `replaceOrderAllocations()` **deletes then inserts** the order's rows in a
   transaction. Webhooks can be delivered more than once and orders can be
   edited; delete-then-insert makes the handler **idempotent** (running it
   twice gives the same result).
3. `syncState()` republishes the state.
4. Errors during sync are logged, not thrown: a failing webhook gets retried
   by Shopify, which wouldn't help here.

### Publishing state (`app/capacity/sync.server.ts`)

`buildState()` → rules + usage from today onward (past dates dropped to keep
the JSON small) → `metafieldsSet` on:

- the **app installation** (`capify.state`), read by the theme block as
  `{{ app.metafields.capify.state }}`
- the **validation** (`$app:capify.state`), read by the Function. `$app:`
  is an app-reserved namespace that other apps can't touch.

### Admin pages (`app/routes/`)

- `app._index.tsx`: setup checklist (rule → protection → theme block) and
  a 14-day table of `used / capacity` per rule.
- `app.rules.$id.tsx`: rule editor. Products are picked with App Bridge's
  `resourcePicker`. Weights use one field per product (`weight_<id>`) so the
  inputs stay uncontrolled (simpler with Polaris web components).
- `app.prep.tsx`: "what to make" totals per rule/product and the pickup list.

---

## 5. The storefront date picker (theme app extension)

`extensions/capify-date-picker/`

- **Theme app extension** = blocks merchants add in the theme editor without
  touching theme code. Shopify only allows `assets/`, `blocks/`, `snippets/`,
  `locales/` folders inside it (that's why its test lives in `/tests`).
- `blocks/date-picker.liquid` embeds the state JSON and translated strings,
  then loads two scripts.
- `assets/capify-engine.js` is the **engine bundled for the browser** by
  `scripts/build-engine.mjs` (esbuild, IIFE, `window.CapifyEngine`). CI fails
  if you change the engine and forget to rebuild it.
- `assets/capify-date-picker.js`: fetches `/cart.js`, runs `availability()`
  for the cart (plus the product being viewed on product pages), renders date
  buttons ("8 left" / "Full" / "Closed"), and saves the choice with
  `/cart/update.js` as the attribute `Pickup date`.
- **The picker is convenience, not security.** Anyone can edit cart
  attributes; the Function re-checks everything at checkout.

---

## 6. Tests

`npm test` runs 42 tests:

- `engine.test.ts`: capacity precedence, cutoff, weights, closed days,
  messages, bad JSON
- `cart_validations_generate_run.test.js`: Function input/output with fake
  Shopify input
- `orders.test.ts`, `rule-form.test.ts`, `shop-time.test.ts`
- `tests/date-picker.test.js`: loads the **real** storefront assets into a
  fake browser (happy-dom) with a fake cart

Tip: break something on purpose (e.g. change `>` to `>=` in `checkCart`)
and watch which tests fail. It's the fastest way to learn the code.

---

## 7. Known limits

1. **Cutoff time isn't checked inside the Function** (it only gets today's
   date). The picker enforces it; the Function enforces whole days. Fix:
   input query variables.
2. **Race on the last spot:** usage updates when the webhook arrives (seconds).
   Two simultaneous checkouts for the last unit could both pass. Fine for a
   bakery MVP; a stricter design would reserve capacity during checkout.
3. **Metafield size:** fine for months of data and a handful of rules; a very
   large shop would need to shard state per rule or per month.
4. **Single location, one date per cart.**
