// Separate from vite.config.ts on purpose: tests don't need the React Router
// or Shopify dev plugins, which expect a running Shopify CLI environment.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["app/**/*.test.ts", "extensions/**/src/**/*.test.{js,ts}", "tests/**/*.test.{js,ts}"],
    environment: "node",
  },
});
