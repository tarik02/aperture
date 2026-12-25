import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { all, done, first, one } from "../store/rows.ts";
import { Client, Grant } from "./schemas.ts";
import {
  GrantsStore,
  type NewClient,
  type NewCode,
  type NewGrant,
  type NewToken,
  type Rotation,
} from "./store.ts";

const Code = Schema.Struct({
  grantId: Schema.String,
  clientId: Schema.String,
  redirectUri: Schema.String,
  codeChallenge: Schema.String,
});

/** A grant and the limit on the authority it confers. */
const Held = Schema.Struct({ ...Grant.fields, expiresAt: Schema.DateTimeUtcFromDate });

const Refresh = Schema.Struct({ ...Grant.fields, spentAt: Schema.NullOr(Schema.Date) });

/** Grants in the SQL database. */
export const makeGrantsStore = Effect.fn("GrantsStore.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const grants = sql.literal(`
    SELECT oauth_grants.*, oauth_clients.name AS client_name
    FROM live_oauth_grants AS oauth_grants
    JOIN live_oauth_clients AS oauth_clients ON oauth_clients.id = oauth_grants.client_id
  `);

  const insertClient = Effect.fn("GrantsStore.insertClient")(function* (client: NewClient) {
    return yield* sql`
      INSERT INTO oauth_clients (id, name, redirect_uris, created_at)
      VALUES (
        ${client.id}, ${client.name}, ${JSON.stringify(client.redirectUris)}::jsonb,
        ${client.createdAt}
      )
      RETURNING *
    `.pipe(one(Client));
  });

  const findClient = Effect.fn("GrantsStore.findClient")(function* (id: string) {
    return yield* sql`SELECT * FROM live_oauth_clients AS oauth_clients WHERE id::text = ${id}`.pipe(
      first(Client),
    );
  });

  const deleteClientsNeverGranted = Effect.fn("GrantsStore.deleteClientsNeverGranted")(function* (
    before: Date,
  ) {
    yield* sql`
      DELETE FROM oauth_clients WHERE granted_at IS NULL AND created_at < ${before}
    `.pipe(done);
  });

  const deleteGrant = Effect.fn("GrantsStore.deleteGrant")(function* (id: string, at: Date) {
    yield* Effect.gen(function* () {
      yield* sql`UPDATE live_oauth_grants SET deleted_at = ${at} WHERE id = ${id}`.pipe(done);
      // What it was used by is nothing to keep: no code or token of it is good again.
      yield* sql`DELETE FROM oauth_codes WHERE grant_id = ${id}`.pipe(done);
      yield* sql`DELETE FROM oauth_tokens WHERE grant_id = ${id}`.pipe(done);
    }).pipe(sql.withTransaction, Effect.orDie);
  });

  const insertGrant = Effect.fn("GrantsStore.insertGrant")(function* (
    grant: NewGrant,
    code: NewCode,
  ) {
    yield* Effect.gen(function* () {
      // First, and whether or not it was granted before: this holds the app's row, so of
      // two grants given at once the second waits here and replaces the first, where it
      // would have found none to replace and been refused as a second of the pair.
      yield* sql`
        UPDATE live_oauth_clients SET granted_at = COALESCE(granted_at, ${grant.createdAt})
        WHERE id = ${grant.clientId}
      `.pipe(done);
      const replaced = yield* sql`
        SELECT id FROM live_oauth_grants
        WHERE account_id = ${grant.accountId} AND client_id = ${grant.clientId}
      `.pipe(all(Schema.Struct({ id: Schema.String })));
      yield* Effect.forEach(replaced, (one) => deleteGrant(one.id, grant.createdAt), {
        discard: true,
      });
      yield* sql`
        INSERT INTO oauth_grants (id, account_id, client_id, scopes, resources, created_at)
        VALUES (
          ${grant.id}, ${grant.accountId}, ${grant.clientId},
          ${JSON.stringify(grant.scopes)}::jsonb,
          ${grant.resources === null ? null : JSON.stringify(grant.resources)}::jsonb,
          ${grant.createdAt}
        )
      `.pipe(done);
      yield* sql`
        INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, expires_at)
        VALUES (
          ${code.codeHash}, ${code.grantId}, ${code.redirectUri}, ${code.codeChallenge},
          ${code.expiresAt}
        )
      `.pipe(done);
    }).pipe(sql.withTransaction, Effect.orDie);
  });

  const listGrants = Effect.fn("GrantsStore.listGrants")(function* (accountId: string) {
    return yield* sql`
      ${grants} WHERE oauth_grants.account_id = ${accountId}
      ORDER BY oauth_grants.created_at, oauth_grants.id
    `.pipe(all(Grant));
  });

  const findGrant = Effect.fn("GrantsStore.findGrant")(function* (id: string) {
    return yield* sql`${grants} WHERE oauth_grants.id::text = ${id}`.pipe(first(Grant));
  });

  const takeCode = Effect.fn("GrantsStore.takeCode")(function* (codeHash: string, now: Date) {
    return yield* sql`
      DELETE FROM oauth_codes
      USING live_oauth_grants AS oauth_grants
      WHERE oauth_codes.code_hash = ${codeHash}
        AND oauth_codes.expires_at > ${now}
        AND oauth_grants.id = oauth_codes.grant_id
      RETURNING
        oauth_codes.grant_id, oauth_grants.client_id, oauth_codes.redirect_uri,
        oauth_codes.code_challenge
    `.pipe(first(Code));
  });

  const insertToken = Effect.fn("GrantsStore.insertToken")(function* (token: NewToken) {
    yield* sql`
      INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at)
      VALUES (${token.tokenHash}, ${token.grantId}, ${token.kind}, ${token.expiresAt})
    `.pipe(done);
  });

  const rotate = <A, R>(
    tokenHash: string,
    clientId: string,
    now: Date,
    issue: (grant: Grant) => Effect.Effect<A, never, R>,
  ): Effect.Effect<Rotation<A>, never, R> =>
    Effect.gen(function* () {
      // Concurrent exchanges serialize on this token. An exchange by a different
      // client must neither spend it nor be treated as reuse.
      const token = yield* sql`
        SELECT oauth_grants.*, oauth_clients.name AS client_name, oauth_tokens.spent_at
        FROM oauth_tokens
        JOIN live_oauth_grants AS oauth_grants ON oauth_grants.id = oauth_tokens.grant_id
        JOIN live_oauth_clients AS oauth_clients ON oauth_clients.id = oauth_grants.client_id
        WHERE oauth_tokens.token_hash = ${tokenHash}
          AND oauth_tokens.kind = 'refresh'
          AND oauth_tokens.expires_at > ${now}
          AND oauth_grants.client_id::text = ${clientId}
        FOR UPDATE OF oauth_tokens
      `.pipe(first(Refresh));
      if (Option.isNone(token)) {
        return { _tag: "Invalid" } as const;
      }
      const { spentAt, ...grant } = token.value;
      if (spentAt !== null) {
        return { _tag: "Reused", grant, spentAt } as const;
      }
      yield* sql`
        UPDATE oauth_tokens SET spent_at = ${now} WHERE token_hash = ${tokenHash}
      `.pipe(done);
      return { _tag: "Issued", tokens: yield* issue(grant) } as const;
    }).pipe(sql.withTransaction, Effect.orDie, Effect.withSpan("GrantsStore.rotate"));

  const active = (now: Date) => sql`
    SELECT oauth_grants.*, oauth_clients.name AS client_name, oauth_tokens.expires_at
    FROM live_oauth_grants AS oauth_grants
    JOIN live_oauth_clients AS oauth_clients ON oauth_clients.id = oauth_grants.client_id
    JOIN oauth_tokens ON oauth_tokens.grant_id = oauth_grants.id
    WHERE oauth_tokens.spent_at IS NULL AND oauth_tokens.expires_at > ${now}
  `;

  const findByAccessToken = Effect.fn("GrantsStore.findByAccessToken")(function* (
    hash: string,
    now: Date,
  ) {
    return yield* sql`
      ${active(now)} AND oauth_tokens.token_hash = ${hash} AND oauth_tokens.kind = 'access'
    `.pipe(first(Held));
  });

  // A webhook belongs to the grant while the client can still renew its access.
  const activeGrant = Effect.fn("GrantsStore.activeGrant")(function* (id: string, now: Date) {
    return yield* sql`
      ${active(now)} AND oauth_tokens.grant_id = ${id}
      ORDER BY oauth_tokens.expires_at DESC LIMIT 1
    `.pipe(first(Held));
  });

  const findByToken = Effect.fn("GrantsStore.findByToken")(function* (
    tokenHash: string,
    now: Date,
  ) {
    return yield* sql`
      ${grants}
      JOIN oauth_tokens ON oauth_tokens.grant_id = oauth_grants.id
      WHERE oauth_tokens.token_hash = ${tokenHash}
        AND oauth_tokens.expires_at > ${now}
        AND oauth_tokens.spent_at IS NULL
    `.pipe(first(Grant));
  });

  const deleteExpired = Effect.fn("GrantsStore.deleteExpired")(function* (now: Date) {
    yield* sql`DELETE FROM oauth_codes WHERE expires_at <= ${now}`.pipe(done);
    yield* sql`DELETE FROM oauth_tokens WHERE expires_at <= ${now}`.pipe(done);
  });

  return GrantsStore.of({
    insertClient,
    findClient,
    deleteClientsNeverGranted,
    insertGrant,
    listGrants,
    findGrant,
    deleteGrant,
    takeCode,
    insertToken,
    rotate,
    findByAccessToken,
    activeGrant,
    findByToken,
    deleteExpired,
  });
});

export const layer = Layer.effect(GrantsStore, makeGrantsStore());
