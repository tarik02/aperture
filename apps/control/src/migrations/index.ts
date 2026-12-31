import * as Migrator from "effect/sql/Migrator";
import initial from "./0001_initial.ts";
import v1Credentials from "./0002_v1_credentials.ts";
import shareTabs from "./0003_share_tabs.ts";
import policy from "./0004_policy.ts";
import starred from "./0005_starred.ts";
import search from "./0006_search.ts";
import eventSubscriptions from "./0007_event_subscriptions.ts";
import sessionRestarts from "./0008_session_restarts.ts";
import atHand from "./0009_at_hand.ts";
import engines from "./0010_engines.ts";

/**
 * What was done to the database, in the order it was done, a file each. One that was
 * released is never changed: what comes after is another file, named by the next number,
 * and added here. They are named here and not read from the directory, as the program is
 * packed into one file.
 */
const migrations = {
  "0001_initial": initial,
  "0002_v1_credentials": v1Credentials,
  "0003_share_tabs": shareTabs,
  "0004_policy": policy,
  "0005_starred": starred,
  "0006_search": search,
  "0007_event_subscriptions": eventSubscriptions,
  "0008_session_restarts": sessionRestarts,
  "0009_at_hand": atHand,
  "0010_engines": engines,
};

/** Brings the database to what this program expects; what was applied before is left alone. */
export const migrate = Migrator.make({})({
  loader: Migrator.fromRecord(migrations),
  table: "control_migrations",
});
