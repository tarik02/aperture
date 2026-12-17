import { RequestErrors, RequestInvalid } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as SchemaIssue from "effect/SchemaIssue";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * A request that is not what its endpoint takes is answered with each thing wrong with it.
 * An answer that could not be encoded stays the server's fault: an empty 500, reported.
 */
export const layer = HttpApiMiddleware.layerSchemaErrorTransform(RequestErrors, (error) =>
  error.kind === "Body" || error.kind === "ResponseHeaders"
    ? Effect.fail(error)
    : Effect.fail(
        new RequestInvalid({
          message: `The request's ${error.kind.toLowerCase()} is not what this endpoint takes`,
          issues: formatIssues(error.cause.issue).issues.map((issue) => ({
            path: [
              error.kind.toLowerCase(),
              ...(issue.path ?? []).map((segment) => {
                const key = typeof segment === "object" ? segment.key : segment;
                return typeof key === "number" ? key : String(key);
              }),
            ],
            message: issue.message,
          })),
        }),
      ),
);
