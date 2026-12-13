import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Testy si dělají vlastní dočasné adresáře – mohou běžet paralelně.
  },
});
