import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema, WSHelloMessageSchema } from "./messages.js";

test("secure resume fields survive the wire while legacy peers remain parseable", () => {
  const hello = { type: "hello", clientId: "client", clientType: "browser", protocolVersion: 1 };
  const info = { status: "server_info", serverId: "host", hostname: null, version: null };
  expect(WSHelloMessageSchema.parse(hello)).toEqual(hello);
  expect(ServerInfoStatusPayloadSchema.parse(info)).toEqual(info);
  expect(WSHelloMessageSchema.parse({ ...hello, sessionResumeToken: "secret" })).toEqual({
    ...hello,
    sessionResumeToken: "secret",
  });
  expect(ServerInfoStatusPayloadSchema.parse({ ...info, sessionResumeToken: "secret" })).toEqual({
    ...info,
    sessionResumeToken: "secret",
  });
});
