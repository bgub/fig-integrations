import { httpRouter } from "convex/server";

import { rpc } from "./mcp";

const http = httpRouter();
http.route({ path: "/mcp/rpc", method: "POST", handler: rpc });
export { http as default };
