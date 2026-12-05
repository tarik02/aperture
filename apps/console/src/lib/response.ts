import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Data from "effect/Data";
import * as HttpClientError from "effect/http/HttpClientError";

import { sentence } from "#/lib/words.ts";

const SERVER_FAILED = 500;

/**
 * What was asked of Aperture by something other than the API's client, and was not
 * answered: it was not reached, or failed to answer.
 */
export class Unanswered extends Data.TaggedError("Unanswered")<{ readonly retryAfter: number }> {
  override readonly message = "Aperture is not answering. Try again in a moment.";

  constructor(retryAfter = 1000) {
    super({ retryAfter });
  }
}

export function unansweredBackoff() {
  let delay = 1000;
  return {
    reset: () => {
      delay = 1000;
    },
    next: () => {
      const failure = new Unanswered(delay);
      delay = Math.min(delay * 2, 30_000);
      return failure;
    },
  };
}

export function unansweredPause<E>(cause: Cause.Cause<E>) {
  const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
  return failure instanceof Unanswered ? failure.retryAfter : undefined;
}

/** Whether an answer's status is of a server that failed, and not a refusal of what was asked. */
export const failedToAnswer = (status: number) => status >= SERVER_FAILED;

/**
 * Whether a call failed because Aperture did not answer: it was not reached, or it, or
 * what stands before it, answered that it failed. A refusal is an answer, and so is a
 * failure the API has a name for: a node that is out of reach is not Aperture being so.
 */
export const notAnswering = (error: unknown) => {
  if (error instanceof Unanswered) {
    return true;
  }
  if (!HttpClientError.isHttpClientError(error)) {
    return false;
  }
  const { reason } = error;
  // A status the API names no failure for comes as an answer that was not understood.
  return (
    reason._tag === "TransportError" ||
    ("response" in reason && failedToAnswer(reason.response.status))
  );
};

/** What a call fails with, as the API tells it. */
export interface Failure {
  readonly _tag: string;
  readonly message?: string;
}

export const isFailure = (error: unknown): error is Failure =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string";

/** What each failure says where the API gave it no words of its own. */
const SAID: Readonly<Record<string, string>> = {
  Unauthorized: "You are not signed in.",
  Forbidden: "You are not allowed to do this.",
  AccountNotFound: "There is no such account.",
  SessionNotFound: "This session does not exist. It may have been deleted.",
  NoNode: "No node is there to run the session on.",
  SessionHasNoNode: "This session is on no node.",
  NodeUnreachable: "The session's node is out of reach.",
  NodeRefused: "The session's node refused.",
  SnapshotNotFound: "This snapshot does not exist. It may have been deleted.",
  SessionElsewhere: "This session is on another node now.",
  ApiTokenNotFound: "There is no such API token.",
  RegistrationTokenNotFound: "There is no such registration token.",
  WorkspaceNotFound: "There is no such workspace.",
  WorkspaceInUse: "The workspace still has sessions or snapshots.",
  EmailTaken: "Someone has this email address already.",
  PersonNotFound: "There is no such person.",
  AccountInvalid: "The account cannot be as asked.",
  AccountInUse: "The account still has sessions or snapshots of its own.",
  OAuthClientNotFound: "There is no such app.",
  RedirectRefused: "The app may not be sent back to that address.",
  GrantNotFound: "This app is not connected any more.",
  ShareNotFound: "There is no such share link.",
  ShareRefused: "This share link lets nobody in.",
  TooManyTries: "Too many tries. Try again later.",
  SettingInvalid: "The setting does not take that.",
  SettingOutOfBounds: "A level above does not let the setting be that.",
  QuotaExceeded: "There are as many as there may be already.",
  // What the client itself fails with, before or after the API answered.
  HttpClientError: "The control plane was not reached. Check the connection and try again.",
  RequestError: "The control plane was not reached. Check the connection and try again.",
  ResponseError: "The control plane gave an answer that was not understood.",
  HttpApiDecodeError: "What was sent is not what the control plane takes.",
  HttpApiSchemaError: "What was sent is not what the control plane takes.",
  ParseError: "The control plane gave an answer that was not understood.",
  SchemaError: "The control plane gave an answer that was not understood.",
};

/** Words of a program for a program: an address, a place in what was sent. */
const RAW = /^Transport error|^StatusCode|^Decode error|^Expected |\bat \[|^\{/u;

/** What a failed call says, in words for whoever reads the page: never nothing. */
export const told = (error: unknown, fallback = "The control plane was not reached") => {
  const said = isFailure(error) || error instanceof Error ? (error.message ?? "").trim() : "";
  if (said !== "" && !RAW.test(said)) {
    return sentence(said);
  }
  return sentence(isFailure(error) ? (SAID[error._tag] ?? fallback) : fallback);
};
