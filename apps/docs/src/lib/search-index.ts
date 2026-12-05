import { Schema } from "effect";

export const SearchIndex = Schema.Array(
  Schema.Struct({ title: Schema.String, href: Schema.String, text: Schema.String }),
);
