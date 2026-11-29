import { z } from "zod";

import { defineTools } from "../../src/tools.ts";

export const scopes = ["notes:read", "notes:write"] as const;
export const tools = defineTools({
  notes_list: {
    description: "List your notes.",
    input: z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict(),
    scopes: ["notes:read"],
    readOnly: true,
  },
  notes_add: {
    description: "Add a note.",
    input: z.object({ text: z.string().trim().min(1).max(2000) }).strict(),
    scopes: ["notes:write"],
    readOnly: false,
  },
});
