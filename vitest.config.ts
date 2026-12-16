import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    // Testy si dělají vlastní dočasné adresáře – mohou běžet paralelně.
    // Celé díly mají ~8 minut (krok 6) – render a střih klipů v testech trvá déle než výchozích 5 s.
    testTimeout: 120_000,
  },
});
