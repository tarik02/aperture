import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type SettingKey, type SettingValue, SETTINGS } from "@aperture-browser/control-api";
import {
  MetricsListenUnusable,
  ProvidersUnusable,
  SecretFileUnusable,
  SettingDefaultUnusable,
  TrustedProxiesUnusable,
} from "../errors.ts";
import { network } from "../http/client-address.ts";
import { publicIpv4 } from "../http/destination.ts";
import { type Provider, Settings, type WebhookDestinations } from "./service.ts";

const listed = (list: string) =>
  list
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");

/**
 * The providers as they are given: a JSON array, each with its issuer or the address of
 * its discovery document, and its client secret as the file that holds it.
 */
const Providers = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      // It is part of an address, and `credential` is what a password is kept as.
      id: Schema.String.check(Schema.isPattern(/^(?!credential$)[a-z0-9][a-z0-9-]*$/u)),
      name: Schema.optional(Schema.NonEmptyString),
      issuer: Schema.optional(Schema.NonEmptyString),
      discoveryUrl: Schema.optional(Schema.NonEmptyString),
      clientId: Schema.NonEmptyString,
      clientSecretFile: Schema.NonEmptyString,
    }),
  ),
);

const WEBHOOKS = "APERTURE_CONTROL_MCP_WEBHOOKS";
const given = Config.all({
  mcpWebhooks: Config.String(WEBHOOKS).pipe(Config.withDefault(""), Config.map(listed)),
  databaseUrl: Config.Redacted("APERTURE_CONTROL_DATABASE_URL"),
  listenHost: Config.String("APERTURE_CONTROL_LISTEN_HOST").pipe(Config.withDefault("127.0.0.1")),
  listenPort: Config.Port("APERTURE_CONTROL_LISTEN_PORT").pipe(Config.withDefault(7800)),
  // Set empty where whatever starts the program names it whether or not it is wanted.
  metricsListen: Config.String("APERTURE_CONTROL_METRICS_LISTEN").pipe(
    Config.withDefault(""),
    Config.map((named) => Option.liftPredicate(named.trim(), (told) => told !== "")),
  ),
  internalUrl: Config.option(Config.NonEmptyString("APERTURE_CONTROL_INTERNAL_URL")),
  publicUrl: Config.option(Config.NonEmptyString("APERTURE_CONTROL_PUBLIC_URL")),
  // This machine's own by default: a proxy beside the program is the usual one.
  trustedProxies: Config.String("APERTURE_CONTROL_TRUSTED_PROXIES").pipe(
    Config.withDefault("127.0.0.0/8,::1"),
    Config.map(listed),
  ),
  providers: Config.String("APERTURE_CONTROL_SSO_PROVIDERS").pipe(Config.withDefault("[]")),
  provisionPeople: Config.Boolean("APERTURE_CONTROL_SSO_PROVISION").pipe(Config.withDefault(false)),
  provisionDomains: Config.String("APERTURE_CONTROL_SSO_DOMAINS").pipe(
    Config.withDefault(""),
    Config.map((list) => listed(list).map((domain) => domain.toLowerCase())),
  ),
  providersOnLoopback: Config.Boolean("APERTURE_CONTROL_SSO_LOOPBACK_HTTP").pipe(
    Config.withDefault(false),
  ),
  rateLimit: Config.Boolean("APERTURE_CONTROL_RATE_LIMIT").pipe(Config.withDefault(true)),
  consoleDir: Config.option(Config.NonEmptyString("APERTURE_CONTROL_CONSOLE_DIR")),
  // A secret is given as it is, or as a file that holds it: the second is how whatever
  // sets a machine up hands secrets over.
  bootstrapToken: Config.option(Config.Redacted("APERTURE_CONTROL_BOOTSTRAP_TOKEN")),
  bootstrapTokenFile: Config.option(Config.NonEmptyString("APERTURE_CONTROL_BOOTSTRAP_TOKEN_FILE")),
  proxyTokenFile: Config.option(Config.NonEmptyString("APERTURE_CONTROL_PROXY_TOKEN_FILE")),
  registrationTokenFile: Config.option(
    Config.NonEmptyString("APERTURE_CONTROL_REGISTRATION_TOKEN_FILE"),
  ),
  masterKeyFile: Config.NonEmptyString("APERTURE_CONTROL_MASTER_KEY"),
  ticketKeyFile: Config.NonEmptyString("APERTURE_CONTROL_TICKET_KEY"),
  ticketLifetime: Config.Duration("APERTURE_CONTROL_TICKET_LIFETIME").pipe(
    Config.withDefault(Duration.minutes(10)),
  ),
  nodeSilentAfter: Config.Duration("APERTURE_CONTROL_NODE_SILENT_AFTER").pipe(
    Config.withDefault(Duration.seconds(30)),
  ),
  eventsKeep: Config.Duration("APERTURE_CONTROL_EVENTS_KEEP").pipe(
    Config.withDefault(Duration.days(90)),
  ),
  // A package that does not know the commit sets it empty.
  commit: Config.String("APERTURE_COMMIT").pipe(
    Config.withDefault(""),
    Config.map((commit) => Option.liftPredicate(commit.trim(), (told) => told !== "")),
  ),
});

const HOST_AND_PORT = /^(?:\[(?<inBrackets>[^\]]+)\]|(?<host>[^:[\]]+)):(?<port>\d{1,5})$/u;
const PORTS = 65_535;

/** An address as `host:port`, or `[host]:port` for one of IPv6. */
const addressIn = (named: string) => {
  const found = HOST_AND_PORT.exec(named)?.groups;
  const host = found?.["inBrackets"] ?? found?.["host"];
  const port = Number(found?.["port"]);
  return host === undefined || port > PORTS
    ? Effect.fail(new MetricsListenUnusable({ named }))
    : Effect.succeed({ host, port });
};

/** Each entry binds a canonical HTTPS URL to one public address. Never fall back to DNS. */
const webhooksIn = Effect.fn("Settings.webhooksIn")(function* (entries: ReadonlyArray<string>) {
  const urls = new Set<string>();
  const pins = new Map<string, NetAddress.Ipv4Address>();
  for (const [index, entry] of entries.entries()) {
    const invalid = (reason: string) =>
      new SettingDefaultUnusable({
        variable: WEBHOOKS,
        reason: `entry ${index + 1} ${reason}`,
      });
    const [href, address, extra] = entry.split("=");
    const url = URL.parse(href);
    if (
      !url ||
      url.protocol !== "https:" ||
      // A literal IP bypasses the HTTP client's pinned hostname lookup.
      !/^[a-z0-9.-]+$/u.test(url.hostname) ||
      Result.isSuccess(NetAddress.ipv4FromString(url.hostname)) ||
      url.origin + url.pathname !== href ||
      address === undefined ||
      extra !== undefined
    ) {
      return yield* invalid(
        "must be https://host/path=IPv4, without credentials, query or fragment",
      );
    }
    const pin = NetAddress.ipv4FromString(address);
    if (Result.isFailure(pin) || !publicIpv4(pin.success)) {
      return yield* invalid("must name a public IPv4 address");
    }
    const previous = pins.get(url.hostname);
    if (previous && !Equal.equals(previous, pin.success)) {
      return yield* invalid("conflicts with another address for the same host");
    }
    urls.add(href);
    pins.set(url.hostname, pin.success);
  }
  return { urls, pins } satisfies WebhookDestinations;
});

/** The secret a file holds, less the space around it. */
const secretIn = Effect.fn("Settings.secretIn")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const read = yield* fs
    .readFileString(file)
    .pipe(Effect.mapError((error) => new SecretFileUnusable({ file, reason: error.message })));
  if (read.trim() === "") {
    return yield* new SecretFileUnusable({ file, reason: "it is empty" });
  }
  return Redacted.make(read.trim());
});

const optionalSecretIn = (file: Option.Option<string>) =>
  Option.match(file, {
    onNone: () => Effect.succeed(Option.none<Redacted.Redacted>()),
    onSome: (named) => Effect.map(secretIn(named), Option.some),
  });

/** The providers a setting names, each with the secret its file holds. */
const providersIn = Effect.fn("Settings.providersIn")(function* (given: string) {
  const named = yield* Schema.decodeUnknownEffect(Providers)(given).pipe(
    Effect.mapError((error) => new ProvidersUnusable({ reason: error.message })),
  );
  const ids = new Set(named.map((provider) => provider.id));
  if (ids.size !== named.length) {
    return yield* new ProvidersUnusable({ reason: "two of them have one id" });
  }
  return yield* Effect.forEach(
    named,
    Effect.fn(function* ({ id, name, issuer, discoveryUrl, clientId, clientSecretFile }) {
      const discovery =
        discoveryUrl ??
        (issuer === undefined
          ? undefined
          : `${issuer.replace(/\/+$/u, "")}/.well-known/openid-configuration`);
      if (discovery === undefined) {
        return yield* new ProvidersUnusable({
          reason: `${id} names neither its issuer nor its discovery document`,
        });
      }
      return {
        id,
        name: name ?? id,
        discoveryUrl: discovery,
        clientId,
        clientSecret: yield* secretIn(clientSecretFile),
      } satisfies Provider;
    }),
  );
});

/** What a variable says of a setting, as the setting takes it. */
const settingIn = (key: SettingKey, told: string): Result.Result<SettingValue, string> => {
  const { type, none } = SETTINGS[key];
  const text = told.trim();
  if (none && ["never", "none", "unlimited"].includes(text.toLowerCase())) {
    return Result.succeed(null);
  }
  switch (type.kind) {
    case "duration": {
      const stretch = Duration.fromInput(text as Duration.Input);
      const seconds = Option.map(stretch, (stretch) => Math.round(Duration.toSeconds(stretch)));
      return Option.isSome(seconds) && Number.isFinite(seconds.value) && seconds.value >= 1
        ? Result.succeed(seconds.value)
        : Result.fail(`${JSON.stringify(told)} is no time like 30 minutes or 7 days`);
    }
    case "count": {
      const count = Number(text);
      return text !== "" && Number.isInteger(count) && count >= 0
        ? Result.succeed(count)
        : Result.fail(`${JSON.stringify(told)} is no count`);
    }
    case "bytes": {
      // As a node takes its own: a unit is a power of 1024.
      const size = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/iu.exec(text);
      const power = "kmgt".indexOf((size?.[2] ?? "").toLowerCase()) + 1;
      const bytes = Math.round(Number(size?.[1]) * 1024 ** power);
      return size !== null && bytes >= 1
        ? Result.succeed(bytes)
        : Result.fail(`${JSON.stringify(told)} is no size like 512M or 4G`);
    }
    case "cpus": {
      const cpus = Number(text);
      return text !== "" && Number.isFinite(cpus) && cpus > 0
        ? Result.succeed(cpus)
        : Result.fail(`${JSON.stringify(told)} is no number of processors like 2 or 1.5`);
    }
    case "choice": {
      const choice = type.choices.find((one) => String(one) === text.toLowerCase());
      return choice === undefined
        ? Result.fail(`${JSON.stringify(told)} is none of ${type.choices.join(", ")}`)
        : Result.succeed(choice);
    }
  }
};

/** What the environment says of the settings for the whole deployment. */
const settingDefaults = Effect.fn("Settings.settingDefaults")(function* () {
  const said: Partial<Record<SettingKey, SettingValue>> = {};
  for (const key of Object.keys(SETTINGS) as ReadonlyArray<SettingKey>) {
    const { variable } = SETTINGS[key];
    const told = yield* Config.option(Config.String(variable));
    if (Option.isNone(told) || told.value.trim() === "") {
      continue;
    }
    const value = settingIn(key, told.value);
    if (Result.isFailure(value)) {
      return yield* new SettingDefaultUnusable({ variable, reason: value.failure });
    }
    said[key] = value.success;
  }
  return said;
});

/** The settings as the environment gives them. */
export const makeSettings = Effect.fn("Settings.make")(function* () {
  const {
    internalUrl,
    bootstrapToken,
    bootstrapTokenFile,
    proxyTokenFile,
    registrationTokenFile,
    providers,
    trustedProxies,
    mcpWebhooks,
    metricsListen,
    ...settings
  } = yield* given;
  const fromFile = yield* optionalSecretIn(bootstrapTokenFile);
  const bootstrap = Option.orElse(bootstrapToken, () => fromFile);
  if (Option.isNone(bootstrap)) {
    return yield* new SecretFileUnusable({
      file: "APERTURE_CONTROL_BOOTSTRAP_TOKEN_FILE",
      reason: "neither the bootstrap token nor a file that holds it is given",
    });
  }
  // One that is misspelt would be trusted for nothing, and nobody told.
  const trusted = yield* Effect.forEach(trustedProxies, (named) =>
    Result.match(network(named), {
      onSuccess: Effect.succeed,
      onFailure: (error) =>
        Effect.fail(new TrustedProxiesUnusable({ named, reason: error.message })),
    }),
  );
  return Settings.of({
    ...settings,
    settingDefaults: yield* settingDefaults(),
    trustedProxies: trusted,
    mcpWebhooks: yield* webhooksIn(mcpWebhooks),
    metricsListen: Option.isNone(metricsListen)
      ? Option.none()
      : Option.some(yield* addressIn(metricsListen.value)),
    bootstrapToken: bootstrap.value,
    providers: yield* providersIn(providers),
    proxyToken: yield* optionalSecretIn(proxyTokenFile),
    registrationToken: yield* optionalSecretIn(registrationTokenFile),
    internalUrl: Option.getOrElse(
      internalUrl,
      () => `http://${settings.listenHost}:${settings.listenPort}`,
    ).replace(/\/+$/u, ""),
  });
});

export const layer = Layer.effect(Settings, makeSettings());
