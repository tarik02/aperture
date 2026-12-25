import {
  type Caller,
  type Credential,
  covers,
  type Scope,
  type TokenResources,
} from "@aperture-browser/control-api";
import * as UrlPath from "@aperture-browser/shared/url-path";
import type { Digest, SecureRandom } from "effect/crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  AccountInUse,
  AccountInvalid,
  AccountNotFound,
  ApiTokenNotFound,
  Forbidden,
  PersonNotFound,
  Unauthorized,
} from "../errors.ts";
import { Events } from "../events/service.ts";
import { GrantsStore } from "../grants/store.ts";
import { Identity } from "../identity/service.ts";
import { Nodes } from "../nodes/service.ts";
import { SessionsStore } from "../sessions/store.ts";
import { ownOf } from "../store/reach.ts";
import { SnapshotsStore } from "../snapshots/store.ts";
import * as Secrets from "../secrets.ts";
import { guestsOf, type Share } from "../shares/schemas.ts";
import { SharesStore } from "../shares/store.ts";
import { Settings } from "../settings/service.ts";
import { V1Credentials } from "../v1-credentials/service.ts";
import { Vault } from "../vault/service.ts";
import { after, ends, now } from "../time.ts";
import { accountOf, administers } from "./caller.ts";
import type { Account, AccountKind, ApiToken } from "./schemas.ts";
import { Accounts, type Brought } from "./service.ts";
import { AccountsStore } from "./store.ts";
import { WorkspacesStore } from "../workspaces/store.ts";

/** How long a node gets to put someone out of a session before it is left to their ticket running out. */
const DISMISSED_WITHIN = Duration.seconds(5);
/** How many sessions' nodes are asked at a time to put someone out. */
const DISMISSED_AT_ONCE = 16;

/** An account as an event is about it: it is its own, so that it reads what is done to it. */
const about = (account: Account) =>
  ({
    resource: { kind: "account", id: account.id, label: account.name },
    ownerId: account.id,
  }) as const;

/** Where the console asks whoever opens the link the control plane logs who the first admin is. */
const FIRST_ADMIN = "/setup";
/** The addresses a program listens on that are every address of its machine, and so none to open. */
const EVERYWHERE = new Set(["0.0.0.0", "::", "[::]"]);

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

export const makeAccounts = Effect.fn("Accounts.make")(function* () {
  const store = yield* AccountsStore;
  const sessions = yield* SessionsStore;
  const snapshots = yield* SnapshotsStore;
  const nodes = yield* Nodes;
  const client = yield* HttpClient.HttpClient;
  const grants = yield* GrantsStore;
  const shares = yield* SharesStore;
  const workspaces = yield* WorkspacesStore;
  const identity = yield* Identity;
  const settings = yield* Settings;
  const events = yield* Events;
  const vault = yield* Vault;
  const v1 = yield* V1Credentials;
  const crypto = yield* Effect.context<Digest.Digest | SecureRandom.SecureRandom>();
  const bootstrap = yield* Secrets.hash(Redacted.value(settings.bootstrapToken));

  const create = Effect.fn("Accounts.create")(function* (account: {
    readonly name: string;
    readonly admin: boolean;
    readonly kind: AccountKind;
    readonly email: string | undefined;
    readonly from?: Brought | undefined;
    /** The password a person named themselves; one who named none sets it with a setup token. */
    readonly password?: string | undefined;
    /** What else is written down of how the account came to be. */
    readonly noted?: Readonly<Record<string, boolean>> | undefined;
  }) {
    if ((account.kind === "person") !== (account.email !== undefined)) {
      return yield* new AccountInvalid({
        message: "a person's account has an email address, and a service's has none",
      });
    }
    const person =
      account.email === undefined
        ? null
        : yield* identity.create({
            email: account.email,
            name: account.name,
            password: account.password,
          });
    const made = yield* store.insert({
      id: account.from?.id ?? (yield* Secrets.id),
      name: account.name,
      admin: account.admin,
      kind: account.kind,
      person,
      createdAt: account.from?.createdAt ?? (yield* now),
    });
    yield* events.record({
      kind: "account.created",
      ...about(made),
      detail: { kind: made.kind, admin: made.admin, email: made.email, ...account.noted },
    });
    return made;
  }, Effect.provide(crypto));

  // Made of the master key and kept nowhere: the database alone tells nobody the link.
  const firstAdminToken = yield* vault.secret("first-admin");
  const firstAdminDigest = yield* Secrets.hash(firstAdminToken);
  const reachedAt = Option.getOrElse(
    settings.publicUrl,
    () =>
      `http://${EVERYWHERE.has(settings.listenHost) ? "localhost" : settings.listenHost}:${settings.listenPort}`,
  ).replace(/\/+$/u, "");

  const firstAdminLink = Effect.fn("Accounts.firstAdminLink")(function* () {
    if (yield* store.anyPerson()) {
      return Option.none<string>();
    }
    // After the `#`, so the token is sent nowhere when the link is opened.
    return Option.some(`${reachedAt}${FIRST_ADMIN}#token=${firstAdminToken}`);
  });

  const firstAdmin = Effect.fn("Accounts.firstAdmin")(function* (
    token: string,
    person: { readonly name: string; readonly email: string; readonly password: string },
  ) {
    const refused = new Forbidden({
      message:
        "this link is good no more: someone signs in here already, or it is not the link that was logged",
    });
    // Digests are compared, so how long it takes tells nothing of the token.
    if (!Secrets.same(yield* Secrets.hash(token), firstAdminDigest)) {
      return yield* refused;
    }
    const made = yield* store.forFirstPerson(
      create({ ...person, admin: true, kind: "person", noted: { first: true } }),
    );
    return yield* Option.match(made, {
      onNone: () => Effect.fail(refused),
      onSome: Effect.succeed,
    });
  }, Effect.provide(crypto));

  const setupToken = Effect.fn("Accounts.setupToken")(function* (accountId: string) {
    const account = yield* store.find(accountId);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id: accountId });
    }
    if (account.value.email === null) {
      return yield* new PersonNotFound({ email: "" });
    }
    const token = yield* identity.setupToken(account.value.email);
    yield* events.record({ kind: "account.setup_link_made", ...about(account.value) });
    return token;
  });

  const resetSecondFactor = Effect.fn("Accounts.resetSecondFactor")(function* (accountId: string) {
    const account = yield* store.find(accountId);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id: accountId });
    }
    if (account.value.email === null) {
      return yield* new PersonNotFound({ email: "" });
    }
    yield* identity.resetSecondFactor(account.value.email);
    yield* events.record({ kind: "account.second_factor_reset", ...about(account.value) });
  });

  const removePasskeys = Effect.fn("Accounts.removePasskeys")(function* (accountId: string) {
    const account = yield* store.find(accountId);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id: accountId });
    }
    if (account.value.email === null) {
      return yield* new PersonNotFound({ email: "" });
    }
    yield* identity.removePasskeys(account.value.email);
    yield* events.record({ kind: "account.passkeys_removed", ...about(account.value) });
  });

  /** The caller an account is, with the workspaces it is in. */
  const callerOf = Effect.fn(function* (
    account: Account,
    scopes: ReadonlyArray<Scope> | null = null,
    resources: TokenResources | null = null,
    expiresAt: DateTime.Utc | null = null,
  ) {
    const joined = yield* workspaces.of(account.id);
    return {
      account: Option.some(account),
      // An admin's token is an admin's only where it is not held to less.
      admin: account.admin && covers(scopes, "admin"),
      scopes,
      resources,
      expiresAt,
      workspaces: joined.map(({ workspace, role }) => ({ id: workspace.id, role })),
    } satisfies Caller;
  });

  /** The caller an account is, unless it is disabled: then it is nobody. */
  const inUse = Effect.fn(function* (
    account: Account,
    scopes: ReadonlyArray<Scope> | null = null,
    resources: TokenResources | null = null,
    expiresAt: DateTime.Utc | null = null,
  ) {
    if (account.disabledAt !== null) {
      return yield* new Unauthorized({ message: "this account is disabled" });
    }
    return yield* callerOf(account, scopes, resources, expiresAt);
  });

  const ofPerson = Effect.fn("Accounts.ofPerson")(function* (headers: Headers) {
    const person = yield* identity.personOf(headers);
    if (Option.isNone(person)) {
      return yield* new Unauthorized({ message: "nobody is signed in" });
    }
    const account = yield* store.findByPerson(person.value.id);
    if (Option.isSome(account)) {
      return yield* inUse(account.value);
    }
    // Someone no admin made a person is one a provider vouched for, and that provider
    // makes people, or what signs people in had not let them in: their account is made
    // when they first come.
    const made = yield* store.insertForPerson({
      id: yield* Secrets.id,
      name: person.value.name.trim() || person.value.email,
      admin: false,
      kind: "person",
      person: { id: person.value.id, email: person.value.email },
      createdAt: yield* now,
    });
    yield* events.record({
      kind: "account.created",
      ...about(made),
      detail: { kind: made.kind, admin: made.admin, email: made.email, provisioned: true },
    });
    return yield* callerOf(made);
  }, Effect.provide(crypto));

  const list = Effect.fn("Accounts.list")(function* () {
    const all = yield* store.list();
    const methods = yield* identity.methods();
    return all.map((account) => ({
      ...account,
      signIn: account.email === null ? null : (methods.get(account.email) ?? null),
    }));
  });

  const get = Effect.fn("Accounts.get")(function* (id: string) {
    const account = yield* store.find(id);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id });
    }
    const { email } = account.value;
    return {
      ...account.value,
      signIn: email === null ? null : ((yield* identity.methods()).get(email) ?? null),
    };
  });

  const change = Effect.fn("Accounts.change")(function* (
    caller: Caller,
    id: string,
    said: { readonly name?: string | undefined; readonly admin?: boolean | undefined },
  ) {
    const account = yield* store.find(id);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id });
    }
    const before = account.value;
    const admin = said.admin !== undefined && said.admin !== before.admin ? said.admin : undefined;
    const name = said.name !== undefined && said.name !== before.name ? said.name : undefined;
    if (admin !== undefined && Option.exists(caller.account, (own) => own.id === id)) {
      return yield* new Forbidden({
        message: "nobody says of their own account whether it is an admin's",
      });
    }
    if (admin === false && before.disabledAt === null) {
      const others = (yield* store.list()).filter(
        (other) => other.admin && other.disabledAt === null && other.id !== id,
      );
      if (others.length === 0) {
        return yield* new AccountInUse({ id, message: "this is the last admin there is" });
      }
    }
    const changed = Option.getOrElse(yield* store.change(id, { name, admin }), () => before);
    if (name !== undefined || admin !== undefined) {
      yield* events.record({
        kind: "account.changed",
        ...about(changed),
        detail: {
          ...(name === undefined ? {} : { from: before.name }),
          ...(admin === undefined ? {} : { admin }),
        },
      });
    }
    return changed;
  });

  const lookup = Effect.fn("Accounts.lookup")(function* (caller: Caller, email: string) {
    if (!caller.admin && !caller.workspaces.some((workspace) => workspace.role === "admin")) {
      return yield* new Forbidden({ message: "this is for an admin of a workspace to do" });
    }
    const sought = email.trim();
    const found = Option.filter(
      yield* store.findByEmail(sought),
      (account) => account.disabledAt === null,
    );
    if (Option.isNone(found) || found.value.email === null) {
      return yield* new PersonNotFound({ email: sought });
    }
    return { ...found.value, email: found.value.email };
  });

  /** The account that is to be disabled or removed, where the caller may and it may be. */
  const dispensable = Effect.fn(function* (caller: Caller, id: string) {
    const account = yield* store.find(id);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id });
    }
    if (Option.exists(caller.account, (own) => own.id === id)) {
      return yield* new Forbidden({ message: "nobody disables or removes their own account" });
    }
    const others = (yield* store.list()).filter(
      (other) => other.admin && other.disabledAt === null && other.id !== id,
    );
    if (account.value.admin && account.value.disabledAt === null && others.length === 0) {
      return yield* new AccountInUse({ id, message: "this is the last admin there is" });
    }
    return account.value;
  });

  /**
   * Has the nodes close the sockets someone has open into sessions as the account, and
   * those of the guests of the links it made: what was opened with a ticket stays open
   * after the ticket otherwise.
   */
  const dismiss = Effect.fn(function* (id: string, links: ReadonlyArray<Share>) {
    const running = (yield* sessions.list()).filter((session) => session.nodeId !== null);
    const out = [
      ...running.map((session) => ({ session, subject: id })),
      ...links.flatMap((link) =>
        running
          .filter((session) => session.id === link.sessionId)
          .map((session) => ({ session, subject: guestsOf(link.id) })),
      ),
    ];
    yield* Effect.forEach(
      out,
      Effect.fn(function* ({ session, subject }) {
        const node = session.nodeId === null ? Option.none() : yield* nodes.find(session.nodeId);
        if (Option.isNone(node)) {
          return;
        }
        const url = UrlPath.make`${UrlPath.raw(node.value.internalUrl)}/sessions/${session.id}/callers/${subject}`;
        yield* client
          .execute(
            HttpClientRequest.delete(url).pipe(
              HttpClientRequest.bearerToken(node.value.operatorToken),
            ),
          )
          .pipe(
            Effect.timeout(DISMISSED_WITHIN),
            // The account is nobody's way in either way: who is still in is out when
            // the socket next ends.
            Effect.catch((error) =>
              Effect.logWarning(
                `node ${node.value.name} did not put an account out of a session: ${error.message}`,
              ),
            ),
          );
      }),
      { concurrency: DISMISSED_AT_ONCE, discard: true },
    );
  });

  const disable = Effect.fn("Accounts.disable")(function* (caller: Caller, id: string) {
    const account = yield* dispensable(caller, id);
    const disabled = Option.getOrElse(yield* store.setDisabled(id, yield* now), () => account);
    if (account.email !== null) {
      // Someone a provider vouched for may not have come since their account was made.
      yield* identity.signOut(account.email).pipe(Effect.ignore);
    }
    yield* dismiss(id, yield* shares.listBy(id));
    yield* events.record({ kind: "account.disabled", ...about(disabled) });
    return disabled;
  });

  const enable = Effect.fn("Accounts.enable")(function* (id: string) {
    const enabled = yield* store.setDisabled(id, null);
    if (Option.isNone(enabled)) {
      return yield* new AccountNotFound({ id });
    }
    yield* events.record({ kind: "account.enabled", ...about(enabled.value) });
    return enabled.value;
  });

  const remove = Effect.fn("Accounts.remove")(function* <E>(
    caller: Caller,
    id: string,
    deleteOwn: Effect.Effect<void, E>,
  ) {
    const account = yield* dispensable(caller, id);
    yield* deleteOwn;
    // What is its own, as something may have been made since: what it made in a workspace
    // is the workspace's, and stays there.
    const itsSessions = (yield* sessions.reachedBy(ownOf(id))).length;
    const itsSnapshots = (yield* snapshots.reachedBy(ownOf(id))).length;
    if (itsSessions + itsSnapshots > 0) {
      return yield* new AccountInUse({
        id,
        message: `it still has ${counted(itsSessions, "session")} and ${counted(itsSnapshots, "snapshot")} of its own: try again, or disable the account`,
      });
    }
    if (account.email !== null) {
      // Gone already where removing was tried before and did not end.
      yield* identity.remove(account.email).pipe(Effect.ignore);
    }
    // Its links go with it, and nobody is told which they were afterwards.
    const links = yield* shares.listBy(id);
    yield* store.delete(id, yield* now);
    yield* dismiss(id, links);
    yield* events.record({
      kind: "account.removed",
      ...about(account),
      detail: { kind: account.kind, email: account.email },
    });
  });

  const createToken = Effect.fn("Accounts.createToken")(function* (
    accountId: string,
    name: string,
    lasts: Duration.Duration | undefined,
    scopes: ReadonlyArray<Scope>,
    resources?: TokenResources,
    from?: Brought,
    until?: DateTime.Utc | null,
  ) {
    const account = yield* store.find(accountId);
    if (Option.isNone(account)) {
      return yield* new AccountNotFound({ id: accountId });
    }
    const secret = yield* Secrets.make("apc");
    const token = yield* store.insertToken({
      id: from?.id ?? (yield* Secrets.id),
      accountId,
      name,
      tokenHash: yield* Secrets.hash(secret),
      createdAt: from?.createdAt ?? (yield* now),
      expiresAt: ends(lasts === undefined ? null : yield* after(lasts), until ?? null),
      scopes,
      resources: resources ?? null,
    });
    yield* events.record({
      kind: "token.created",
      resource: { kind: "token", id: token.id, label: token.name },
      ownerId: accountId,
      detail: {
        account: account.value.name,
        scopes: token.scopes,
        expiresAt: token.expiresAt === null ? null : DateTime.formatIso(token.expiresAt),
        heldToResources: token.resources !== null,
      },
    });
    return { token, secret };
  }, Effect.provide(crypto));

  const identify = Effect.fn("Accounts.identify")(function* (bearer: string) {
    yield* v1.convertToken(bearer);
    const hashed = yield* Secrets.hash(bearer);
    // Digests are compared, so how long it takes tells nothing of the token.
    if (hashed === bootstrap) {
      return {
        account: Option.none(),
        admin: true,
        scopes: null,
        resources: null,
        expiresAt: null,
        workspaces: [],
      } satisfies Caller;
    }
    const held = yield* store.findByTokenHash(hashed, yield* now);
    if (Option.isSome(held)) {
      const { account, tokenId, scopes, resources, expiresAt } = held.value;
      return {
        ...(yield* inUse(account, scopes, resources, expiresAt)),
        credential: { kind: "token", id: tokenId },
      } satisfies Caller;
    }
    // A token an app has of a grant is its account's as an API token is, held to what
    // the grant says.
    const granted = yield* grants.findByAccessToken(hashed, yield* now);
    const account = Option.isNone(granted)
      ? Option.none<Account>()
      : yield* store.find(granted.value.accountId);
    if (Option.isNone(granted) || Option.isNone(account)) {
      return yield* new Unauthorized({ message: "that is no token of an account" });
    }
    const { scopes, resources, expiresAt } = granted.value;
    return {
      ...(yield* inUse(account.value, scopes, resources, expiresAt)),
      credential: { kind: "grant", id: granted.value.id },
    } satisfies Caller;
  }, Effect.provide(crypto));

  // Only for identities obtained from identify. No bearer secret is retained or
  // replayed; the grant, not any one access token, owns the subscription.
  const revalidate = Effect.fn("Accounts.revalidate")(function* (credential: Credential) {
    const at = yield* now;
    const found =
      credential.kind === "grant"
        ? yield* grants.activeGrant(credential.id, at)
        : yield* store.findToken(credential.id);
    const invalid = () => new Unauthorized({ message: "The credential is no longer active" });
    if (found._tag === "None") return yield* invalid();
    const held = found.value;
    if ("revokedAt" in held && held.revokedAt !== null) return yield* invalid();
    if (held.expiresAt !== null && DateTime.toEpochMillis(held.expiresAt) <= at.getTime())
      return yield* invalid();
    const account = yield* store.find(held.accountId);
    if (Option.isNone(account)) return yield* invalid();
    const caller = yield* inUse(account.value, held.scopes, held.resources, held.expiresAt);
    return { ...caller, credential };
  });

  const tokens = Effect.fn("Accounts.tokens")(function* (caller: Caller) {
    const account = yield* accountOf(caller);
    return yield* store.listTokens(account.id);
  });

  /** Takes a token back where it is one of those that may be, and notes it. */
  const revoke = Effect.fn(function* (id: string, may: (token: ApiToken) => boolean) {
    const token = Option.filter(yield* store.findToken(id), may);
    if (Option.isNone(token)) {
      return yield* new ApiTokenNotFound({ id });
    }
    yield* store.revokeToken(id, yield* now);
    yield* events.record({
      kind: "token.revoked",
      resource: { kind: "token", id, label: token.value.name },
      ownerId: token.value.accountId,
    });
  });

  const revokeToken = Effect.fn("Accounts.revokeToken")(function* (caller: Caller, id: string) {
    if (caller.resources !== null) {
      return yield* new Forbidden({ message: "a token held to resources takes no tokens back" });
    }
    yield* revoke(id, (token) => administers(caller, token.accountId));
  });

  const tokensOf = Effect.fn("Accounts.tokensOf")(function* (accountId: string) {
    if (Option.isNone(yield* store.find(accountId))) {
      return yield* new AccountNotFound({ id: accountId });
    }
    return yield* store.listTokens(accountId);
  });

  const revokeTokenOf = Effect.fn("Accounts.revokeTokenOf")(function* (
    accountId: string,
    id: string,
  ) {
    if (Option.isNone(yield* store.find(accountId))) {
      return yield* new AccountNotFound({ id: accountId });
    }
    yield* revoke(id, (token) => token.accountId === accountId);
  });

  return Accounts.of({
    create,
    firstAdminLink,
    firstAdmin,
    setupToken,
    resetSecondFactor,
    removePasskeys,
    ofPerson,
    list,
    get,
    change,
    lookup,
    disable,
    enable,
    remove,
    createToken,
    tokens,
    revokeToken,
    tokensOf,
    revokeTokenOf,
    identify,
    revalidate,
  });
});

export const layer = Layer.effect(Accounts, makeAccounts());
