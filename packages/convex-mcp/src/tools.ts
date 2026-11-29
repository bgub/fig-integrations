import type { z } from "zod";

// One tool description shared by the Convex backend and the web transport.
export type ToolDefinition = {
  description: string;
  input: z.ZodObject;
  // Every listed scope is required. Omit for apps without fine-grained scopes.
  scopes?: readonly string[];
  // Read-only tools run as Convex queries; the rest as mutations.
  readOnly: boolean;
  idempotent?: boolean;
  destructive?: boolean;
  // Reaches services outside this app, e.g. a third-party API.
  openWorld?: boolean;
};
export type ToolCatalog = Record<string, ToolDefinition>;

export function defineTools<const Catalog extends ToolCatalog>(catalog: Catalog): Catalog {
  return catalog;
}

export function missingScopes(tool: ToolDefinition, granted: readonly string[]) {
  return (tool.scopes ?? []).filter((scope) => !granted.includes(scope));
}

export function toolAnnotations(tool: ToolDefinition) {
  return {
    readOnlyHint: tool.readOnly,
    destructiveHint: tool.destructive ?? !tool.readOnly,
    idempotentHint: tool.idempotent ?? tool.readOnly,
    openWorldHint: tool.openWorld ?? false,
  };
}
