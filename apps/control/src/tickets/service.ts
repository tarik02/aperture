import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Issued, TicketRequest } from "./schemas.ts";

export interface TicketsShape {
  /** Signs a ticket for one person into one session, good for as long as tickets are. */
  readonly issue: (ticket: TicketRequest) => Effect.Effect<Issued>;
  /**
   * Whom a ticket is for, the session it is into, the one route it is for where it names
   * one, and whether it ran out, where it was signed here; nothing for anything else. What
   * it gives there is for the session's node to say.
   */
  readonly read: (ticket: string) => Effect.Effect<
    Option.Option<{
      readonly subject: string;
      readonly sessionId: string;
      readonly path: string | undefined;
      readonly lapsed: boolean;
    }>
  >;
}

export class Tickets extends Context.Service<Tickets, TicketsShape>()(
  "@aperture-browser/control/Tickets",
) {}
