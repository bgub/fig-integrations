import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel.ts";
import { mutation, query, type QueryCtx } from "./_generated/server.ts";

const identity = {
  grantId: v.string(),
  userId: v.string(),
  clientId: v.string(),
  resource: v.string(),
};
type Identity = { grantId: string; userId: string; clientId: string; resource: string };

async function liveGrant(ctx: QueryCtx, identity: Identity): Promise<Doc<"grants"> | null> {
  const id = ctx.db.normalizeId("grants", identity.grantId);
  const grant = id ? await ctx.db.get(id) : null;
  return grant &&
    grant.revokedAt === undefined &&
    grant.activatedAt !== undefined &&
    grant.userId === identity.userId &&
    grant.clientId === identity.clientId &&
    grant.resource === identity.resource
    ? grant
    : null;
}

// Scopes the saved grant allows; null when revoked or mismatched.
export const check = query({
  args: identity,
  returns: v.union(v.null(), v.object({ scopes: v.array(v.string()) })),
  handler: async (ctx, args) => {
    const grant = await liveGrant(ctx, args);
    return grant && { scopes: grant.scopes };
  },
});

// Shared ingress admission, including requests without credentials.
export const admitRequest = mutation({
  args: { limit: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { limit }) => {
    const minute = Math.floor(Date.now() / 60_000);
    const rate = await ctx.db.query("ingress").first();
    if (rate?.minute === minute && rate.count >= limit) return false;
    if (rate)
      await ctx.db.patch(rate._id, {
        minute,
        count: rate.minute === minute ? rate.count + 1 : 1,
      });
    else await ctx.db.insert("ingress", { minute, count: 1 });
    return true;
  },
});

export const admitTool = mutation({
  args: { ...identity, limit: v.number() },
  returns: v.union(v.literal("ok"), v.literal("unauthorized"), v.literal("rate_limited")),
  handler: async (ctx, { limit, ...args }) => {
    const grant = await liveGrant(ctx, args);
    if (!grant) return "unauthorized";
    const minute = Math.floor(Date.now() / 60_000);
    if (grant.rateMinute === minute && grant.rateCount >= limit) return "rate_limited";
    await ctx.db.patch(grant._id, {
      rateMinute: minute,
      rateCount: grant.rateMinute === minute ? grant.rateCount + 1 : 1,
    });
    return "ok";
  },
});
