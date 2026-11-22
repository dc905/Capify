import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { availability, formatDate } from "../capacity/engine";
import { shopNow } from "../capacity/shop-time";
import {
  activateProtection,
  buildState,
  protectionStatus,
  refreshShopInfo,
  syncState,
} from "../capacity/sync.server";

const DAYS_SHOWN = 14;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const settings = await refreshShopInfo(admin, shop);
  const [state, protection] = await Promise.all([
    buildState(shop),
    protectionStatus(admin, shop).catch(() => ({ active: false, validationId: null })),
  ]);
  const now = shopNow(settings.timezone);

  return {
    shop,
    timezone: settings.timezone,
    apiKey: process.env.SHOPIFY_API_KEY || "",
    rules: state.rules.map((r) => ({ id: r.id, name: r.name })),
    protectionActive: protection.active,
    calendar: availability(state, now, [], DAYS_SHOWN).map((day) => ({
      date: day.date,
      label: formatDate(day.date, "en"),
      rules: day.rules.map((r) => ({ ruleId: r.ruleId, capacity: r.capacity, used: r.used })),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const intent = (await request.formData()).get("intent");
  try {
    if (intent === "activate") {
      await activateProtection(admin, session.shop);
      return { ok: true, message: "Checkout protection is on" };
    }
    if (intent === "sync") {
      await syncState(admin, session.shop);
      return { ok: true, message: "Capacity synced to your store" };
    }
    return { ok: false, message: "Unknown action" };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
};

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const busy = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.data) {
      shopify.toast.show(fetcher.data.message, { isError: !fetcher.data.ok });
    }
  }, [fetcher.data, shopify]);

  const storeHandle = data.shop.replace(".myshopify.com", "");
  // Opens the theme editor on the cart page with the Capify block ready to add.
  const themeEditorUrl = `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?template=cart&addAppBlockId=${data.apiKey}/date-picker&target=newAppsSection`;

  const hasRules = data.rules.length > 0;

  return (
    <s-page heading="Capify">
      <s-button
        slot="primary-action"
        onClick={() => fetcher.submit({ intent: "sync" }, { method: "POST" })}
        {...(busy ? { loading: true } : {})}
      >
        Sync now
      </s-button>

      <s-section heading="Set up in 3 steps">
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-badge tone={hasRules ? "success" : "warning"}>
              {hasRules ? "Done" : "To do"}
            </s-badge>
            <s-text>
              1. Create a capacity rule (for example “Cakes: 50 per day”).
            </s-text>
            <s-link href="/app/rules/new">Create a rule</s-link>
          </s-stack>

          <s-stack direction="inline" gap="base" alignItems="center">
            <s-badge tone={data.protectionActive ? "success" : "warning"}>
              {data.protectionActive ? "On" : "Off"}
            </s-badge>
            <s-text>
              2. Turn on checkout protection so over-capacity orders are blocked.
            </s-text>
            {!data.protectionActive && (
              <s-button
                variant="primary"
                disabled={!hasRules}
                onClick={() => fetcher.submit({ intent: "activate" }, { method: "POST" })}
                {...(busy ? { loading: true } : {})}
              >
                Turn on
              </s-button>
            )}
          </s-stack>

          <s-stack direction="inline" gap="base" alignItems="center">
            <s-badge tone="info">Theme</s-badge>
            <s-text>
              3. Add the “Pickup date” block to your cart page so customers can pick a date.
            </s-text>
            <s-link href={themeEditorUrl} target="_blank">
              Open theme editor
            </s-link>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading={`Next ${DAYS_SHOWN} days`}>
        {hasRules ? (
          <s-table>
            <s-table-header-row>
              <s-table-header>Pickup date</s-table-header>
              {data.rules.map((rule) => (
                <s-table-header key={rule.id}>{rule.name}</s-table-header>
              ))}
            </s-table-header-row>
            <s-table-body>
              {data.calendar.map((day) => (
                <s-table-row key={day.date}>
                  <s-table-cell>
                    <s-link href={`/app/prep?date=${day.date}`}>{day.label}</s-link>
                  </s-table-cell>
                  {day.rules.map((r) => (
                    <s-table-cell key={r.ruleId}>
                      <CapacityCell used={r.used} capacity={r.capacity} />
                    </s-table-cell>
                  ))}
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : (
          <s-paragraph>
            No capacity rules yet. Create one to see your upcoming capacity here.
          </s-paragraph>
        )}
      </s-section>

      <s-section slot="aside" heading="How Capify works">
        <s-paragraph>
          Capify counts <s-text type="strong">items</s-text>, not orders. If you can
          bake 50 cakes on Saturday, the 51st cake is blocked at checkout, no
          matter how the orders are split.
        </s-paragraph>
        <s-paragraph>Shop timezone: {data.timezone}</s-paragraph>
      </s-section>
    </s-page>
  );
}

function CapacityCell({ used, capacity }: { used: number; capacity: number }) {
  if (capacity === 0) return <s-badge>Closed</s-badge>;
  const ratio = used / capacity;
  const tone = ratio >= 1 ? "critical" : ratio >= 0.8 ? "warning" : "success";
  return (
    <s-badge tone={tone}>
      {used} / {capacity}
    </s-badge>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
