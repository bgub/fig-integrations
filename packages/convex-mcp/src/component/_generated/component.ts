/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    access: {
      admitRequest: FunctionReference<
        "mutation",
        "internal",
        { limit: number },
        boolean,
        Name
      >;
      admitTool: FunctionReference<
        "mutation",
        "internal",
        {
          clientId: string;
          grantId: string;
          limit: number;
          resource: string;
          userId: string;
        },
        "ok" | "unauthorized" | "rate_limited",
        Name
      >;
      check: FunctionReference<
        "query",
        "internal",
        { clientId: string; grantId: string; resource: string; userId: string },
        null | { scopes: Array<string> },
        Name
      >;
    };
    grants: {
      activate: FunctionReference<
        "mutation",
        "internal",
        { grantId: string; resource: string; userId: string },
        null | {
          _creationTime: number;
          _id: string;
          activatedAt?: number;
          clientId: string;
          clientName: string;
          createdAt: number;
          flowKey: string;
          rateCount: number;
          rateMinute: number;
          resource: string;
          revokedAt?: number;
          scopes: Array<string>;
          userId: string;
        },
        Name
      >;
      begin: FunctionReference<
        "mutation",
        "internal",
        {
          clientId: string;
          clientName: string;
          flowKey: string;
          resource: string;
          scopes: Array<string>;
          userId: string;
        },
        string,
        Name
      >;
      create: FunctionReference<
        "mutation",
        "internal",
        {
          clientId: string;
          clientName: string;
          flowKey: string;
          maxActive: number;
          resource: string;
          scopes: Array<string>;
          userId: string;
        },
        string,
        Name
      >;
      forFlow: FunctionReference<
        "query",
        "internal",
        { flowKey: string; userId: string },
        null | {
          _creationTime: number;
          _id: string;
          activatedAt?: number;
          clientId: string;
          clientName: string;
          createdAt: number;
          flowKey: string;
          rateCount: number;
          rateMinute: number;
          resource: string;
          revokedAt?: number;
          scopes: Array<string>;
          userId: string;
        },
        Name
      >;
      get: FunctionReference<
        "query",
        "internal",
        { grantId: string },
        null | {
          _creationTime: number;
          _id: string;
          activatedAt?: number;
          clientId: string;
          clientName: string;
          createdAt: number;
          flowKey: string;
          rateCount: number;
          rateMinute: number;
          resource: string;
          revokedAt?: number;
          scopes: Array<string>;
          userId: string;
        },
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        { userId: string },
        Array<{
          activatedAt: number;
          clientId: string;
          clientName: string;
          createdAt: number;
          id: string;
          resource: string;
          scopes: Array<string>;
        }>,
        Name
      >;
      revoke: FunctionReference<
        "mutation",
        "internal",
        { grantId: string; userId: string },
        boolean,
        Name
      >;
    };
  };
