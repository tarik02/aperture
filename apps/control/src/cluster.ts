import * as MessageStorage from "effect/cluster/MessageStorage";
import * as RunnerAddress from "effect/cluster/RunnerAddress";
import * as RunnerHealth from "effect/cluster/RunnerHealth";
import * as Runners from "effect/cluster/Runners";
import * as Sharding from "effect/cluster/Sharding";
import * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Database from "./database.ts";
import * as Secrets from "./secrets.ts";

/**
 * How many shares the jobs are dealt out in: each job is of one share, and each control
 * plane has as many of them as the others. Every control plane on a database has to have the
 * same number, or two of them do one job.
 */
const SHARES = 64;
/** How long the shares of a control plane that says nothing any more stay its own. */
const HELD_FOR = Duration.seconds(9);
/** How often a control plane says that it is there, and still has its shares. */
const SAID_EVERY = Duration.seconds(3);
/** How often it is looked for which control planes there are, to take what one left. */
const LOOK_EVERY = Duration.seconds(1);

const config = Layer.unwrap(
  Effect.gen(function* () {
    // Nobody connects to it: it only tells one control plane from another. Where it listens
    // would not do, as several may listen at one address, each in a network of its own.
    const id = yield* Secrets.id;
    return ShardingConfig.layer({
      runnerAddress: Option.some(RunnerAddress.make(id, 0)),
      shardsPerGroup: SHARES,
      shardLockExpiration: HELD_FOR,
      shardLockRefreshInterval: SAID_EVERY,
      refreshAssignmentsInterval: LOOK_EVERY,
      // Rows of a table, and not locks of a database session: behind a pooler that gives a
      // connection for one transaction, no session is a program's own.
      shardLockDisableAdvisory: true,
    });
  }),
);

/**
 * Deals out what is to be done by one control plane at a time among those on the database,
 * as `Singleton`s. They know of each other by the database alone and say nothing to each
 * other: there is no address to give them, and nothing but such jobs goes through this.
 */
export const layer = Sharding.layer.pipe(
  Layer.provide(Runners.layerNoop),
  Layer.provide(MessageStorage.layerNoop),
  Layer.provide([Layer.orDie(SqlRunnerStorage.layer), RunnerHealth.layerNoop]),
  Layer.provide(config),
  Layer.provide(Database.layer),
);
