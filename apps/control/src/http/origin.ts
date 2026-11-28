import * as HttpMiddleware from "effect/http/HttpMiddleware";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import type { SettingsShape } from "../settings/service.ts";
import { trusts } from "./client-address.ts";

const PREFLIGHT_LASTS_SECONDS = 86_400;

/**
 * Lets a page of any origin call: an app that runs in a browser is one too. What is
 * called so takes no cookies and is answered without leave to send any, so a page gets
 * nothing by it that it would not get from anywhere else.
 */
export const anyOrigin = (exposedHeaders: ReadonlyArray<string> = []) =>
  HttpMiddleware.cors({
    allowedMethods: ["GET", "POST"],
    exposedHeaders,
    maxAge: PREFLIGHT_LASTS_SECONDS,
  });

const first = (header: string | undefined) => header?.split(",")[0]?.trim() || undefined;

/**
 * Where people and apps reach this program, for the addresses it tells them: what the
 * settings say, and without that what the request says it came to. A forwarded header is
 * taken from a trusted proxy alone.
 */
export const originOf = (settings: SettingsShape, request: HttpServerRequest.HttpServerRequest) =>
  Option.match(settings.publicUrl, {
    onSome: (url) => new URL(url).origin,
    onNone: () => {
      const trusted =
        Option.isSome(request.remoteAddress) &&
        trusts(settings.trustedProxies, request.remoteAddress.value);
      const scheme = (trusted ? first(request.headers["x-forwarded-proto"]) : undefined) ?? "http";
      const host =
        (trusted ? first(request.headers["x-forwarded-host"]) : undefined) ??
        request.headers["host"] ??
        "localhost";
      return `${scheme}://${host}`;
    },
  });

/**
 * Whether a cookie is kept for TLS alone: where people reach this program over TLS. What
 * the settings say goes before what the request does, as what speaks TLS for this program
 * stands before a proxy that hears plain HTTP and says so.
 */
export const overTls = (settings: SettingsShape, request: HttpServerRequest.HttpServerRequest) =>
  originOf(settings, request).startsWith("https://");
