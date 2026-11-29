import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const grantFields = {
  userId: v.string(),
  clientId: v.string(),
  clientName: v.string(),
  // One authorization attempt: client, PKCE challenge, redirect, state and resource.
  flowKey: v.string(),
  resource: v.string(),
  scopes: v.array(v.string()),
  createdAt: v.number(),
  // Set when the first access token is issued. Unactivated grants expire.
  activatedAt: v.optional(v.number()),
  revokedAt: v.optional(v.number()),
  rateMinute: v.number(),
  rateCount: v.number(),
};

const schema = defineSchema({
  grants: defineTable(grantFields)
    .index("by_user_flow", ["userId", "flowKey"])
    .index("by_user", ["userId"]),
  ingress: defineTable({ minute: v.number(), count: v.number() }),
});
export { schema as default };
