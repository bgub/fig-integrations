import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const schema = defineSchema({
  notes: defineTable({ userId: v.string(), text: v.string() }).index("by_user", ["userId"]),
});
export { schema as default };
