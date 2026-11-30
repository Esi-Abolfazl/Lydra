import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["src/test/setup.ts"],
    // Only scan vitest specs
    include: ["src/**/*.test.{ts,tsx}"],
    // tokens.css as text: format.test.ts checks the Fable shade against usage-band.
    css: { include: [/tokens\.css/] },
  },
});
