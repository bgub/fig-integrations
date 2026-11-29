import { defineConfig } from "vitest/config";

const config = defineConfig({ test: { include: ["test/**/*.test.ts"] } });
export { config as default };
