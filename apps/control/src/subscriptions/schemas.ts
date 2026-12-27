import * as Schema from "effect/Schema";
import { BrowserKind, TabNumber } from "../mcp/schemas.ts";

/** Why an endpoint did not take a message; never what it answered with. */
export const EndpointProblem = Schema.Literals([
  "connection_refused",
  "timeout",
  "http_4xx",
  "http_5xx",
  "challenge_failed",
]);
export type EndpointProblem = typeof EndpointProblem.Type;

/** Where the browser events of a session are sent to, for as long as somebody renews it. */
export const Subscription = Schema.Struct({
  id: Schema.String,
  credentialKind: Schema.Literals(["token", "grant"]),
  credentialId: Schema.String,
  sessionId: Schema.String,
  filter: Schema.Struct({
    tab: Schema.optional(TabNumber),
    kind: Schema.optional(BrowserKind),
  }),
  url: Schema.String,
  /** What messages are signed with, sealed. */
  secret: Schema.String,
  /** The secret before that one, which signs beside it for a while. */
  previousSecret: Schema.NullOr(Schema.String),
  previousUntil: Schema.NullOr(Schema.Date),
  /** Events from before this are passed over. */
  since: Schema.NullOr(Schema.Date),
  /** Everything up to here was taken by the endpoint. */
  cursor: Schema.NullOr(Schema.String),
  expiresAt: Schema.Date,
  /** The code of what ended it, once all that is left is to say so. */
  ended: Schema.NullOr(Schema.Int),
  /** The endpoint failed so often that nothing is sent until somebody renews it. */
  suspended: Schema.Boolean,
  /** What was last begun to be sent, and the id it has each time it is sent again. */
  messageAbout: Schema.NullOr(Schema.String),
  messageId: Schema.NullOr(Schema.String),
  lastDeliveryAt: Schema.NullOr(Schema.Date),
  lastError: Schema.NullOr(EndpointProblem),
});
export type Subscription = typeof Subscription.Type;
