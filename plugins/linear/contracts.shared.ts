import {
  defineAttachmentSource,
  defineRpc,
  PluginAttachmentItemSchema,
} from "@openkals/plugin/server";
import { z } from "zod";

export const LinearConnectionStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("not_configured") }),
  z.object({ status: z.literal("invalid_configuration") }),
  z.object({ status: z.literal("configured"), source: z.literal("environment") }),
]);
export type LinearConnectionStatus = z.infer<typeof LinearConnectionStatusSchema>;

export const LinearErrorCodeSchema = z.enum([
  "not_configured",
  "invalid_configuration",
  "unauthorized",
  "rate_limited",
  "timeout",
  "unavailable",
  "invalid_response",
  "response_too_large",
  "disposed",
  "invalid_query",
  "graphql_error",
]);
export type LinearErrorCode = z.infer<typeof LinearErrorCodeSchema>;
export const linearErrorMessages: Readonly<Record<LinearErrorCode, string>> = {
  not_configured: "Set LINEAR_API_KEY in the selected host's daemon environment.",
  invalid_configuration:
    "LINEAR_API_KEY has an invalid value. Update the selected host's launch environment.",
  unauthorized: "Linear rejected the key or its permissions. Check access on the selected host.",
  rate_limited: "Linear's rate limit was reached. Try again later.",
  timeout: "Linear did not finish within 15 seconds. Try again.",
  unavailable: "Linear could not be reached. Try again.",
  invalid_response: "Linear returned an unsupported response. Try again or narrow the search.",
  response_too_large: "Linear returned too much context. Search for a specific issue identifier.",
  disposed: "This Linear connection was closed. Reopen it on the selected host.",
  invalid_query:
    "Search by an issue identifier, Linear issue URL or title of at most 200 characters.",
  graphql_error: "Linear could not read these issues. Check key permissions or narrow the search.",
};

export const connectionStatusRpc = defineRpc({
  name: "linear.connection.status",
  input: z.object({}).strict(),
  output: LinearConnectionStatusSchema,
});
export const checkConnectionRpc = defineRpc({
  name: "linear.connection.check",
  input: z.object({}).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), error: LinearErrorCodeSchema }),
  ]),
});
export const searchIssuesRpc = defineRpc({
  name: "linear.issues.search",
  input: z.object({ query: z.string().max(200) }).strict(),
  output: z.object({
    items: z.array(PluginAttachmentItemSchema.extend({ text: z.string().max(65536) })).max(20),
  }),
});
export const issueAttachments = defineAttachmentSource({
  id: "issues",
  title: "Linear issue",
  icon: "CircleDot",
  pickerTitle: "Attach Linear issue",
  searchPlaceholder: "Search by identifier, issue URL or title",
  search: searchIssuesRpc,
});
