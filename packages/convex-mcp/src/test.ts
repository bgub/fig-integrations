import type { TestConvex } from "convex-test";
import type { GenericSchema, SchemaDefinition } from "convex/server";

import schema from "./component/schema.ts";

// Explicit module map: works from node_modules without bundler globbing.
const modules: Record<string, () => Promise<unknown>> = {
  "./component/_generated/api.ts": () => import("./component/_generated/api.ts"),
  "./component/_generated/server.ts": () => import("./component/_generated/server.ts"),
  "./component/access.ts": () => import("./component/access.ts"),
  "./component/grants.ts": () => import("./component/grants.ts"),
  "./component/schema.ts": () => import("./component/schema.ts"),
  "./component/convex.config.ts": () => import("./component/convex.config.ts"),
};

// Register the MCP component in a convex-test instance.
export function register(t: TestConvex<SchemaDefinition<GenericSchema, boolean>>, name = "mcp") {
  t.registerComponent(name, schema, modules);
}
