import { ConvexError, v } from "convex/values";

import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.ts";
import { grantFields } from "./schema.ts";

// Unactivated grants must be used within this window.
const pendingLifetime = 600_000;
const grant = v.object({ _id: v.string(), _creationTime: v.number(), ...grantFields });
const connection = v.object({
  id: v.string(),
  clientId: v.string(),
  clientName: v.string(),
  resource: v.string(),
  scopes: v.array(v.string()),
  createdAt: v.number(),
  activatedAt: v.number(),
});
const start = {
  userId: v.string(),
  clientId: v.string(),
  clientName: v.string(),
  flowKey: v.string(),
  resource: v.string(),
  scopes: v.array(v.string()),
};
type GrantInput = {
  userId: string;
  clientId: string;
  clientName: string;
  flowKey: string;
  resource: string;
  scopes: string[];
};

function forFlowQuery(ctx: QueryCtx, userId: string, flowKey: string) {
  return ctx.db
    .query("grants")
    .withIndex("by_user_flow", (q) => q.eq("userId", userId).eq("flowKey", flowKey))
    .unique();
}

async function insertGrant(ctx: MutationCtx, input: GrantInput, maxActive?: number) {
  if (maxActive !== undefined) {
    const active = (
      await ctx.db
        .query("grants")
        .withIndex("by_user", (q) => q.eq("userId", input.userId))
        .collect()
    ).filter((grant) => grant.revokedAt === undefined && grant.activatedAt !== undefined);
    if (active.length >= maxActive)
      throw new ConvexError("Disconnect an existing app before adding another");
  }
  return ctx.db.insert("grants", {
    ...input,
    scopes: [...new Set(input.scopes)],
    createdAt: Date.now(),
    rateMinute: 0,
    rateCount: 0,
  });
}

export const forFlow = query({
  args: { userId: v.string(), flowKey: v.string() },
  returns: v.union(v.null(), grant),
  handler: (ctx, { userId, flowKey }) => forFlowQuery(ctx, userId, flowKey),
});

// A user chose permissions for one authorization attempt before consent.
export const create = mutation({
  args: { ...start, maxActive: v.number() },
  returns: v.string(),
  handler: async (ctx, { maxActive, ...input }) => {
    if (!input.scopes.length) throw new ConvexError("Choose a requested permission");
    if (await forFlowQuery(ctx, input.userId, input.flowKey))
      throw new ConvexError("This authorization was already configured");
    return insertGrant(ctx, input, maxActive);
  },
});

// Consent without a permission picker: grant every requested scope.
export const begin = mutation({
  args: { ...start, maxActive: v.optional(v.number()) },
  returns: v.string(),
  handler: async (ctx, { maxActive, ...input }) => {
    const existing = await forFlowQuery(ctx, input.userId, input.flowKey);
    if (existing) {
      if (existing.revokedAt !== undefined) throw new ConvexError("Connection revoked");
      return existing._id;
    }
    return insertGrant(ctx, input, maxActive);
  },
});

// Issue tokens only for a live grant; the first issuance activates it.
export const activate = mutation({
  args: { grantId: v.string(), userId: v.string(), resource: v.string() },
  returns: v.union(v.null(), grant),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("grants", args.grantId);
    const grant = id ? await ctx.db.get(id) : null;
    if (
      !grant ||
      grant.userId !== args.userId ||
      grant.resource !== args.resource ||
      grant.revokedAt !== undefined ||
      (grant.activatedAt === undefined && Date.now() - grant.createdAt > pendingLifetime)
    )
      return null;
    if (grant.activatedAt !== undefined) return grant;
    const activatedAt = Date.now();
    await ctx.db.patch(grant._id, { activatedAt });
    return { ...grant, activatedAt };
  },
});

export const list = query({
  args: { userId: v.string() },
  returns: v.array(connection),
  handler: async (ctx, { userId }) =>
    (
      await ctx.db
        .query("grants")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect()
    ).flatMap((grant) =>
      grant.revokedAt === undefined && grant.activatedAt !== undefined
        ? [
            {
              id: grant._id,
              clientId: grant.clientId,
              clientName: grant.clientName,
              resource: grant.resource,
              scopes: grant.scopes,
              createdAt: grant.createdAt,
              activatedAt: grant.activatedAt,
            },
          ]
        : [],
    ),
});

export const revoke = mutation({
  args: { userId: v.string(), grantId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, grantId }) => {
    const id = ctx.db.normalizeId("grants", grantId);
    const grant = id ? await ctx.db.get(id) : null;
    if (!grant || grant.userId !== userId) return false;
    if (grant.revokedAt === undefined) await ctx.db.patch(grant._id, { revokedAt: Date.now() });
    return true;
  },
});

export const revokeAll = mutation({
  args: { userId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId }) => {
    const grants = await ctx.db
      .query("grants")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const now = Date.now();
    let revoked = 0;
    for (const grant of grants) {
      if (grant.revokedAt === undefined) {
        await ctx.db.patch(grant._id, { revokedAt: now });
        revoked++;
      }
    }
    return revoked;
  },
});
