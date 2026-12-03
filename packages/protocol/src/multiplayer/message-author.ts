import { z } from "zod";

/** Attribution is recorded evidence, never permission to act on an agent. */
export const AgentMessageAuthorSchema = z.object({
  // Open on the wire so future author kinds remain readable by older clients.
  kind: z.string(),
  label: z.string(),
  uid: z.string().optional(),
  email: z.string().optional(),
  emailVerified: z.boolean().optional(),
  isOwner: z.boolean().optional(),
  agentId: z.string().optional(),
  clientId: z.string().optional(),
});

export type AgentMessageAuthor = z.infer<typeof AgentMessageAuthorSchema>;
