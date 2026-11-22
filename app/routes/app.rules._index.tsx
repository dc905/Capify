import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { listRules, toEngineRule } from "../capacity/rules.server";
import { WEEKDAYS } from "../capacity/rule-form";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const rules = (await listRules(session.shop)).map(toEngineRule);
  const syncFailed = new URL(request.url).searchParams.get("sync") === "failed";
  return {
    syncFailed,
    rules: rules.map((r) => ({
      id: r.id,
      name: r.name,
      products: r.productIds.length,
      defaultCapacity: r.defaultCapacity,
      closedDays: WEEKDAYS.filter((w) => r.weekdayCapacity[w.day] === 0).map((w) => w.label.slice(0, 3)),
      leadDays: r.leadDays,
      cutoffTime: r.cutoffTime,
    })),
  };
};

export default function RulesIndex() {
  const { rules, syncFailed } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Capacity rules">
      <s-button slot="primary-action" variant="primary" href="/app/rules/new">
        Create rule
      </s-button>

      {syncFailed && (
        <s-banner tone="warning" heading="Saved, but not synced to your store yet">
          Your rule was saved, but Capify could not update your storefront and
          checkout. Use “Sync now” on the dashboard to try again.
        </s-banner>
      )}

      <s-section>
        {rules.length === 0 ? (
          <s-stack direction="block" gap="base">
            <s-paragraph>
              A capacity rule groups products that share one production limit.
              Example: matcha, tiramisu and earl grey cakes share “50 cakes per day”.
            </s-paragraph>
            <s-button href="/app/rules/new">Create your first rule</s-button>
          </s-stack>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Rule</s-table-header>
              <s-table-header>Products</s-table-header>
              <s-table-header>Per day</s-table-header>
              <s-table-header>Closed</s-table-header>
              <s-table-header>Notice</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rules.map((rule) => (
                <s-table-row key={rule.id}>
                  <s-table-cell>
                    <s-link href={`/app/rules/${rule.id}`}>{rule.name}</s-link>
                  </s-table-cell>
                  <s-table-cell>{rule.products}</s-table-cell>
                  <s-table-cell>{rule.defaultCapacity}</s-table-cell>
                  <s-table-cell>{rule.closedDays.join(", ") || "—"}</s-table-cell>
                  <s-table-cell>
                    {rule.leadDays === 0 ? "Same day" : `${rule.leadDays} day(s)`}
                    {rule.cutoffTime ? `, order by ${rule.cutoffTime}` : ""}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
