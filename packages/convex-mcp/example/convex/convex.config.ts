import { defineApp } from "convex/server";

import mcp from "../../src/component/convex.config.ts";

const app = defineApp();
app.use(mcp);
export { app as default };
