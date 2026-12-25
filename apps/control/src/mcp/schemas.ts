import * as Schema from "effect/Schema";

export const BROWSER_EVENT = "aperture.browser";
export const BrowserKind = Schema.Literals([
  "tab.opened",
  "tab.closed",
  "tab.navigated",
  "tab.title_changed",
  "lease.acquired",
  "lease.released",
  "download.completed",
]);
export const TabNumber = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0xffff_ffff }));
export const BrowserFilter = Schema.Struct({
  session_id: Schema.NonEmptyString,
  tab: Schema.optional(TabNumber),
  kind: Schema.optional(BrowserKind),
});
export type BrowserFilter = typeof BrowserFilter.Type;

export const BrowserNotice = Schema.Struct({
  session_id: Schema.String,
  tab: Schema.NullOr(TabNumber),
  kind: BrowserKind,
});
export type BrowserNotice = typeof BrowserNotice.Type;
