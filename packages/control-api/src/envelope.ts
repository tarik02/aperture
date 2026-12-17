import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import * as SchemaTransformation from "effect/SchemaTransformation";

/*
 * What every answer of the API is on the wire: `{ "data": … }` for what was asked for, with
 * `"meta"` beside it for a list, and `{ "error": { "code", "message", "details" } }` for what
 * went wrong. The schemas here put that around what an endpoint says it answers, so that a
 * handler gives, and a client is given, the thing itself.
 */

/** A thing as it is answered: in `data`. Handlers and clients have the thing alone. */
export const data = <S extends Schema.Top>(schema: S) =>
  Schema.Struct({ data: Schema.toEncoded(schema) }).pipe(
    Schema.decodeTo(
      schema,
      SchemaTransformation.transform({
        decode: (body) => (body as { readonly data: S["Encoded"] }).data,
        encode: (encoded) => ({ data: encoded }),
      }),
    ),
  );

/** What a list says beside what is in it. */
export const PageMeta = Schema.Struct({
  /** What the page after this one is asked for with, as `cursor`; none where this is the last. */
  next: Schema.NullOr(Schema.String),
});

/** A list, a page at a time: its things in `data`, and in `meta` how the next page is asked for. */
export const Page = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ data: Schema.Array(item), meta: PageMeta });

export interface Page<A> {
  readonly data: ReadonlyArray<A>;
  readonly meta: { readonly next: string | null };
}

/** A list that is told whole: one page, with none after it. */
export const whole = <A>(items: ReadonlyArray<A>): Page<A> => ({
  data: items,
  meta: { next: null },
});

/** `SessionNotFound` as words: `Session not found`. */
const words = (tag: string) => {
  const spaced = tag.replace(/(?<=[a-z0-9])(?=[A-Z])/gu, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

type ErrorClass = Schema.Top & {
  readonly fields: Schema.Struct.Fields & { readonly _tag: Schema.tag<string> };
};

/**
 * An error as it is answered: its tag as `code`, its `message` (or its tag in words, where it
 * has none), and whatever else it says in `details`. Its status is the error's own.
 */
export const failure = <E extends ErrorClass>(error: E) => {
  const { _tag: tagField, message: messageField, ...rest } = error.fields;
  const tag = String((tagField.ast as SchemaAST.Literal).literal);
  const details = Schema.toEncoded(Schema.Struct(rest));
  const body = Schema.Struct({
    error: Schema.Struct({
      code: Schema.Literal(tag),
      message: Schema.String,
      details,
    }),
  });
  return body.pipe(
    Schema.decodeTo(
      error,
      SchemaTransformation.transform({
        decode: ({ error: said }) =>
          ({
            _tag: tag,
            ...said.details,
            ...(messageField === undefined ? {} : { message: said.message }),
          }) as E["Encoded"],
        encode: (encoded) => {
          const { _tag, message, ...others } = encoded as {
            readonly _tag: string;
            readonly message?: string;
          } & Record<string, unknown>;
          return {
            error: {
              code: tag,
              message: typeof message === "string" ? message : words(_tag),
              details: others as (typeof details)["Type"],
            },
          };
        },
      }),
    ),
  );
};

/** An error's answer, `{ "error": … }` as `failure` has it, where one is answered by hand. */
export const failureBody = (error: { readonly _tag: string }) => {
  const {
    _tag,
    message: _,
    ...details
  } = { ...error } as {
    readonly _tag: string;
    readonly message?: unknown;
  } & Record<string, unknown>;
  // An error's message is not its own to spread: it is asked for.
  const message = (error as { readonly message?: unknown }).message;
  return {
    error: {
      code: _tag,
      message: typeof message === "string" && message !== "" ? message : words(_tag),
      details,
    },
  };
};
