import { useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, redirect, useActionData, useLoaderData, useNavigation, useSubmit } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import {
  createRule,
  deleteRule,
  getRule,
  toFormValues,
  updateRule,
} from "../capacity/rules.server";
import {
  formatDateOverrides,
  parseRuleForm,
  WEEKDAYS,
  type RuleFormErrors,
  type RuleFormValues,
} from "../capacity/rule-form";
import { syncState } from "../capacity/sync.server";

const NEW_RULE: RuleFormValues = {
  name: "",
  products: [],
  defaultCapacity: 50,
  weekdayCapacity: {},
  dateOverrides: {},
  leadDays: 1,
  cutoffTime: "22:00",
  horizonDays: 60,
};

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  if (params.id === "new") return { id: null, values: NEW_RULE };

  const rule = await getRule(session.shop, params.id!);
  if (!rule) throw new Response("Rule not found", { status: 404 });
  return { id: rule.id, values: toFormValues(rule) };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "delete" && params.id !== "new") {
    await deleteRule(shop, params.id!);
  } else {
    const { values, errors } = parseRuleForm((key) => {
      const v = formData.get(key);
      return typeof v === "string" ? v : null;
    });
    if (Object.keys(errors).length > 0) return { errors };

    if (params.id === "new") await createRule(shop, values);
    else await updateRule(shop, params.id!, values);
  }

  // Publish the new rules to the storefront + checkout right away.
  try {
    await syncState(admin, shop);
  } catch (error) {
    console.error("[capify] sync after rule change failed", error);
    return redirect("/app/rules?sync=failed");
  }
  return redirect("/app/rules");
};

export default function RuleEditor() {
  const { id, values } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const errors: RuleFormErrors = (actionData && "errors" in actionData ? actionData.errors : {}) ?? {};
  const navigation = useNavigation();
  const submit = useSubmit();
  const shopify = useAppBridge();
  const saving = navigation.state === "submitting";

  // Products are chosen with Shopify's own product picker.
  const [products, setProducts] = useState(values.products);

  async function pickProducts() {
    const selected = await shopify.resourcePicker({
      type: "product",
      multiple: true,
      selectionIds: products.map((p) => ({ id: p.id })),
    });
    if (!selected) return; // picker closed without choosing
    setProducts(
      selected.map((p: { id: string; title: string }) => ({
        id: p.id,
        title: p.title,
        weight: products.find((old) => old.id === p.id)?.weight ?? 1,
      })),
    );
  }

  function confirmDelete() {
    if (window.confirm("Delete this rule? Its products will no longer be limited.")) {
      submit({ intent: "delete" }, { method: "POST" });
    }
  }

  return (
    <s-page heading={id ? values.name : "New capacity rule"}>
      <s-link slot="breadcrumb-actions" href="/app/rules">
        Capacity rules
      </s-link>

      <Form method="post" id="rule-form">
        <input type="hidden" name="products" value={JSON.stringify(products)} />

        <s-section heading="Rule">
          <s-stack direction="block" gap="base">
            <s-text-field
              label="Name"
              name="name"
              defaultValue={values.name}
              placeholder="Cakes"
              details="Customers see this name in checkout messages, e.g. “Cakes are sold out for Saturday”."
              error={errors.name}
            />
            <s-number-field
              label="Units per day"
              name="defaultCapacity"
              defaultValue={String(values.defaultCapacity)}
              min={0}
              details="How many units of these products you can make on a normal day."
              error={errors.defaultCapacity}
            />
          </s-stack>
        </s-section>

        <s-section heading="Products that share this capacity">
          <s-stack direction="block" gap="base">
            {errors.products && <s-banner tone="critical">{errors.products}</s-banner>}
            {products.length === 0 ? (
              <s-paragraph>No products selected yet.</s-paragraph>
            ) : (
              <s-table>
                <s-table-header-row>
                  <s-table-header>Product</s-table-header>
                  <s-table-header>Units per item</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {products.map((p) => (
                    <s-table-row key={p.id}>
                      <s-table-cell>{p.title}</s-table-cell>
                      <s-table-cell>
                        <s-number-field
                          key={p.id}
                          label={`Units for ${p.title}`}
                          labelAccessibilityVisibility="exclusive"
                          name={`weight_${p.id}`}
                          defaultValue={String(p.weight)}
                          min={1}
                        />
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            )}
            <s-paragraph>
              Tip: a big item can use more capacity. A wedding cake set to 5
              units counts like 5 regular cakes.
            </s-paragraph>
            <s-button onClick={pickProducts}>
              {products.length ? "Change products" : "Select products"}
            </s-button>
          </s-stack>
        </s-section>

        <s-section heading="Weekly schedule">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Leave a day blank to use “Units per day”. Enter 0 to close that day.
            </s-paragraph>
            {errors.weekdayCapacity && <s-banner tone="critical">{errors.weekdayCapacity}</s-banner>}
            <s-grid gridTemplateColumns="repeat(4, 1fr)" gap="base">
              {WEEKDAYS.map(({ day, label }) => (
                <s-number-field
                  key={day}
                  label={label}
                  name={`weekday_${day}`}
                  min={0}
                  defaultValue={
                    values.weekdayCapacity[day] === undefined ? "" : String(values.weekdayCapacity[day])
                  }
                />
              ))}
            </s-grid>
          </s-stack>
        </s-section>

        <s-section heading="Special dates">
          <s-text-area
            label="Holidays and busy days"
            name="dateOverrides"
            rows={4}
            defaultValue={formatDateOverrides(values.dateOverrides)}
            placeholder={"2026-12-24 = 120\n2026-12-25 = closed"}
            details="One date per line. A number sets that day's capacity; “closed” blocks it."
            error={errors.dateOverrides}
          />
        </s-section>

        <s-section heading="Ordering window">
          <s-stack direction="block" gap="base">
            <s-number-field
              label="Days of notice"
              name="leadDays"
              min={0}
              defaultValue={String(values.leadDays)}
              details="0 = same-day pickup allowed. 1 = order at least one day before."
              error={errors.leadDays}
            />
            <s-text-field
              label="Daily cutoff time (optional)"
              name="cutoffTime"
              defaultValue={values.cutoffTime ?? ""}
              placeholder="22:00"
              details="Orders placed after this time count as placed the next day. 24-hour format."
              error={errors.cutoffTime}
            />
            <s-number-field
              label="Book up to (days ahead)"
              name="horizonDays"
              min={1}
              defaultValue={String(values.horizonDays)}
              error={errors.horizonDays}
            />
          </s-stack>
        </s-section>

        <s-section>
          <s-stack direction="inline" gap="base">
            <s-button type="submit" variant="primary" {...(saving ? { loading: true } : {})}>
              Save rule
            </s-button>
            {id && (
              <s-button tone="critical" variant="secondary" onClick={confirmDelete}>
                Delete rule
              </s-button>
            )}
          </s-stack>
        </s-section>
      </Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
