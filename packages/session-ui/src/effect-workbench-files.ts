import { Drawer } from "effect/ui/kit";
import { SessionError, type Session, type Snapshot } from "@aperture-browser/session-client";
import { buttonVariants, popoverContentClassName } from "@aperture-browser/ui/control-styles";
import { formatBytes } from "@aperture-browser/ui/format-bytes";
import { Cause, Effect, Layer, Option, Queue, Result, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { uiIcon } from "@aperture-browser/ui/icons";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

const Request = Schema.Struct({ id: Schema.Number, multiple: Schema.Boolean });
const Download = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  href: Schema.String,
  state: Schema.Literals(["running", "done", "failed"]),
  received: Schema.Number,
  total: Schema.NullOr(Schema.Number),
});
export const FilesProps = Schema.Struct({
  request: Schema.NullOr(Request),
  openedByHost: Schema.optional(Schema.Boolean),
  hideTrigger: Schema.optional(Schema.Boolean),
  wide: Schema.optional(Schema.Boolean),
  readsUploads: Schema.Boolean,
  writesUploads: Schema.Boolean,
  readsDownloads: Schema.Boolean,
  downloads: Schema.Array(Download),
});

export function filesProps(session: Session, snapshot: Snapshot): typeof FilesProps.Type {
  const request = snapshot.fileRequests.find((file) => file.tab === snapshot.selected);
  const open = snapshot.connection.state === "open" && snapshot.restoring === undefined;
  const { uploads, downloads } = snapshot.features;
  return {
    request: open && uploads.write && request !== undefined ? request : null,
    readsUploads: open && uploads.read,
    writesUploads: open && uploads.write,
    readsDownloads: open && downloads.read,
    downloads:
      open && downloads.read
        ? snapshot.downloads.toReversed().map((file) => ({
            id: file.id,
            name: file.name,
            href: session.fileUrl(`downloads/${file.name}`),
            state: file.state ?? "running",
            received: file.receivedBytes,
            total: file.totalBytes ?? null,
          }))
        : [],
  };
}

const FileName = Schema.String;
const Files = Schema.Array(Schema.instanceOf(File));
const UploadProgress = Schema.Struct({
  name: FileName,
  loaded: Schema.Number,
  total: Schema.Number,
});

const Message = UiSchema.TaggedEnum({
  ToggledPanel: {},
  ClosedPanel: {},
  SnappedPanel: { point: Schema.Literals([0.5, 1]) },
  OpenedPicker: {},
  DismissedPicker: {},
  ChoseLocalFiles: { files: Files, answers: Schema.Boolean },
  ToggledUpload: { name: FileName },
  GaveUploads: { names: Schema.Array(FileName) },
  CancelledRequest: {},
  CancelledUpload: {},
  AskedToRemove: { name: FileName },
  RemovedUpload: { name: FileName },
  KeptUpload: {},
  Progressed: { progress: UploadProgress },
  FinishedUpload: { note: Schema.String },
  Reported: { note: Schema.String },
});

class Uploads extends Query.Service<Uploads>()("workbench/Uploads", {
  success: Schema.Array(Schema.Struct({ name: FileName, size: Schema.Number })),
  error: SessionError,
  staleTime: 0,
}) {}

class UploadFiles extends Command.Service<UploadFiles>()("workbench/UploadFiles", {
  args: { files: Files, request: Schema.NullOr(Schema.Number) },
  success: Message,
  stream: true,
  mode: "switch",
  invalidates: () => [Uploads],
}) {}

class RemoveUpload extends Command.Service<RemoveUpload>()("workbench/RemoveUpload", {
  args: { name: FileName },
  success: Message,
  invalidates: () => [Uploads],
}) {}

class AnswerRequest extends Command.Service<AnswerRequest>()("workbench/AnswerRequest", {
  args: { id: Schema.Number, names: Schema.Array(FileName) },
  success: Message,
}) {}

export function filesLayer(session: Session) {
  function answer(id: number, names: readonly string[]) {
    return Effect.suspend(() => {
      const current = filesProps(session, session.getSnapshot()).request;
      if (current?.id !== id) {
        return Effect.succeed(Message.Reported({ note: "The file request is no longer active" }));
      }
      return session.effect
        .chooseFiles(id, current.multiple ? names : names.slice(0, 1))
        .pipe(Effect.as(Message.Reported({ note: "" })));
    });
  }

  return Layer.mergeAll(
    Uploads.toLayer(() =>
      session.effect.uploads.pipe(
        Effect.map((files) => files.toSorted((one, other) => one.name.localeCompare(other.name))),
      ),
    ),
    AnswerRequest.toLayer(({ id, names }) => answer(id, names)),
    RemoveUpload.toLayer(({ name }) =>
      session.effect.removeUpload(name).pipe(
        Effect.match({
          onSuccess: () => Message.Reported({ note: "" }),
          onFailure: (error) => Message.Reported({ note: error.message }),
        }),
      ),
    ),
    UploadFiles.toLayer(({ files, request }) =>
      Stream.callback<typeof Message.Type>((queue) =>
        Effect.gen(function* () {
          const results = yield* Effect.forEach(
            files,
            (file) =>
              session.effect
                .upload(file, ({ loaded, total }) => {
                  Queue.offerUnsafe(
                    queue,
                    Message.Progressed({ progress: { name: file.name, loaded, total } }),
                  );
                })
                .pipe(
                  Effect.result,
                  Effect.map((result) => ({ file: file.name, result })),
                ),
            { concurrency: 3 },
          );
          const names: string[] = [];
          const failures: string[] = [];
          for (const { file, result } of results) {
            if (Result.isSuccess(result)) {
              names.push(result.success.name);
            } else {
              failures.push(`${file}: ${result.failure.message}`);
            }
          }
          let note = failures.join(" · ");
          if (request !== null && names.length > 0) {
            const answered = yield* answer(request, names);
            if (answered.note !== "") note = [note, answered.note].filter(Boolean).join(" · ");
          }
          yield* Queue.offer(queue, Message.FinishedUpload({ note }));
          yield* Queue.end(queue);
        }),
      ),
    ),
  );
}

const Events = UiSchema.TaggedEnum({ Closed: {} });
const Picker = Html.ref("SessionFileInput", "input");
const Model = Schema.Struct({
  opened: Schema.Boolean,
  snap: Schema.Literals([0.5, 1]),
  dismissed: Schema.NullOr(Schema.Number),
  seenDownloads: Schema.Number,
  choice: Schema.NullOr(Schema.Struct({ request: Schema.Number, names: Schema.Array(FileName) })),
  picker: Schema.NullOr(Schema.Struct({ request: Schema.NullOr(Schema.Number) })),
  uploading: Schema.NullOr(
    Schema.Struct({
      request: Schema.NullOr(Schema.Number),
      progress: Schema.Array(UploadProgress),
    }),
  ),
  removing: Schema.NullOr(FileName),
  note: Schema.String,
});

type Props = typeof FilesProps.Type;
type State = typeof Model.Type;

const completed = (props: Props) => props.downloads.filter((file) => file.state === "done").length;

const open = (props: Props, model: State) =>
  props.openedByHost === true ||
  model.opened ||
  (props.request !== null && props.request.id !== model.dismissed) ||
  completed(props) > model.seenDownloads;

const closed = (props: Props) => ({
  opened: false,
  dismissed: props.request?.id ?? null,
  seenDownloads: completed(props),
});

export const EffectWorkbenchFiles = Html.component({
  name: "WorkbenchFiles",
  props: FilesProps,
  model: Model,
  message: Message,
  events: Events,
  queries: {
    uploads: {
      query: Uploads,
      args: ({ props, model }) => (props.readsUploads && open(props, model) ? {} : undefined),
    },
  },
}).make({
  init: () => ({
    opened: false,
    snap: 0.5,
    dismissed: null,
    seenDownloads: 0,
    choice: null,
    picker: null,
    uploading: null,
    removing: null,
    note: "",
  }),
  subscriptions: ({ props, model }) => [
    open(props, model) &&
      HtmlSubscription.onDocument(
        "keydown",
        ({ key }) => (key === "Escape" ? Message.ClosedPanel() : undefined),
        { preventDefault: true },
      ),
  ],
  update: {
    ToggledPanel: ($) =>
      open($.props, $.model) ? $.evolve(closed($.props)) : $.evolve({ opened: true }),
    ClosedPanel: ($) => $.evolve({ ...closed($.props), snap: 0.5 }).emit(Events.Closed()),
    SnappedPanel: ($, { point }) => $.evolve({ snap: point }),
    OpenedPicker: ($) =>
      $.evolve({ picker: { request: $.props.request?.id ?? null } }).run(
        HtmlCommand.showPicker(Picker, ({ opened }) =>
          opened ? Component.noop : Message.DismissedPicker(),
        ),
      ),
    DismissedPicker: ($) => $.evolve({ picker: null }),
    ChoseLocalFiles: ($, { files, answers }) => {
      if (!$.props.writesUploads || $.model.uploading !== null || files.length === 0) {
        return $.evolve({ picker: null });
      }
      const request = !answers
        ? null
        : $.model.picker === null
          ? ($.props.request?.id ?? null)
          : $.model.picker.request;
      const batch =
        $.props.request?.id === request && $.props.request.multiple === false
          ? files.slice(0, 1)
          : files;
      const unique = [...new Map(batch.map((file) => [file.name, file])).values()];
      return $.evolve({
        picker: null,
        uploading: {
          request,
          progress: unique.map(({ name, size }) => ({ name, loaded: 0, total: size })),
        },
        note: "",
      }).run(UploadFiles.make({ files: unique, request }));
    },
    ToggledUpload: ($, { name }) => {
      const { request } = $.props;
      if (request === null) return $.model;
      const choice = $.model.choice;
      const old = choice?.request === request.id ? choice.names : [];
      const names = old.includes(name)
        ? old.filter((one) => one !== name)
        : request.multiple
          ? [...old, name]
          : [name];
      return $.evolve({ choice: { request: request.id, names } });
    },
    GaveUploads: ($, { names }) =>
      $.props.request === null || names.length === 0
        ? $.model
        : $.evolve({ choice: null }).run(AnswerRequest.make({ id: $.props.request.id, names })),
    CancelledRequest: ($) => {
      const request = $.props.request;
      if (request === null) return $.model;
      return $.model.uploading?.request === request.id
        ? $.evolve({ choice: null, uploading: null })
            .run(Command.interrupt(UploadFiles))
            .run(AnswerRequest.make({ id: request.id, names: [] }))
        : $.evolve({ choice: null }).run(AnswerRequest.make({ id: request.id, names: [] }));
    },
    CancelledUpload: ($) =>
      $.evolve({ uploading: null, note: "Upload cancelled" }).run(Command.interrupt(UploadFiles)),
    AskedToRemove: ($, { name }) => $.evolve({ removing: name }),
    RemovedUpload: ($, { name }) => $.evolve({ removing: null }).run(RemoveUpload.make({ name })),
    KeptUpload: ($) => $.evolve({ removing: null }),
    Progressed: ($, { progress }) => {
      const active = $.model.uploading;
      return active === null
        ? $.model
        : $.evolve({
            uploading: {
              ...active,
              progress: active.progress.map((one) => (one.name === progress.name ? progress : one)),
            },
          });
    },
    FinishedUpload: ($, { note }) => $.evolve({ uploading: null, note }),
    Reported: ($, { note }) => $.evolve({ note }),
  },
  view: (h, model) => {
    const props = h.props;
    const { request } = props;
    if (!props.readsUploads && !props.writesUploads && !props.readsDownloads)
      return h.div.attr("hidden", "");
    const visible = open(props, model);
    const listed = h.queries.uploads;
    const uploads = AsyncResult.isSuccess(listed) ? listed.value : [];
    const choice = model.choice;
    const selected =
      choice !== null && choice.request === request?.id
        ? choice.names.filter((name) => uploads.some((file) => file.name === name))
        : [];
    const button = (label: string, message: typeof Message.Type, disabled = false, text = label) =>
      h.button
        .attr(
          "class",
          buttonVariants({
            variant: message._tag === "GaveUploads" ? "default" : "ghost",
            size: "sm",
          }),
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .disabled(disabled)
        .on("click", message)
        .children(text);
    const upload = button(
      "Upload",
      Message.OpenedPicker(),
      !props.writesUploads || model.uploading !== null,
    );
    const giveLabel =
      selected.length > 1
        ? `Give ${selected.length} files`
        : request?.multiple && selected.length === 0
          ? "Give the files"
          : "Give the file";
    const give = button(
      giveLabel,
      Message.GaveUploads({ names: selected }),
      selected.length === 0 || !props.writesUploads || model.uploading !== null,
    );
    const contents = h.section
      .attr(
        "class",
        props.hideTrigger
          ? "effect-files effect-phone-files"
          : `effect-menu effect-files ${popoverContentClassName}`,
      )
      .attr("data-session-files", props.hideTrigger ? undefined : "")
      .attr("aria-label", "Files")
      .dropTarget({
        accepts: props.writesUploads && model.uploading === null ? ["Files"] : [],
        dropEffect: "copy",
      })
      .on("drop", ({ files }) =>
        files.length > 0 ? Message.ChoseLocalFiles({ files, answers: false }) : undefined,
      )
      .children(
        request === null
          ? null
          : h.div
              .attr("data-session-file-request", "")
              .children(
                h.p(request.multiple ? "The page asks for files" : "The page asks for a file"),
                h.div
                  .attr("class", "effect-menu-row")
                  .children(
                    selected.length > 0 ? [give, upload] : [upload, give],
                    button("Cancel", Message.CancelledRequest(), !props.writesUploads),
                  ),
              ),
        props.readsUploads || props.writesUploads
          ? h.section(
              h.header(h.h3("Uploads"), request === null && props.writesUploads ? upload : null),
              model.uploading?.progress.map((file) =>
                h.div
                  .key(file.name)
                  .attr("data-session-upload-progress", "")
                  .attr("class", "effect-file-row")
                  .children(
                    h.span(file.name),
                    h.span(
                      file.total > 0
                        ? `${Math.round((100 * file.loaded) / file.total)}%`
                        : "Uploading",
                    ),
                  ),
              ),
              model.uploading === null ? null : button("Cancel upload", Message.CancelledUpload()),
              uploads.map((file) =>
                h.div
                  .key(file.name)
                  .attr("data-session-upload", file.name)
                  .attr("class", "effect-file-row")
                  .on("click", () =>
                    request === null || model.uploading !== null
                      ? undefined
                      : Message.ToggledUpload({ name: file.name }),
                  )
                  .children(
                    request === null
                      ? h.span(file.name)
                      : h.button
                          .attr("type", "button")
                          .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                          .attr("aria-pressed", selected.includes(file.name) ? "true" : "false")
                          .disabled(model.uploading !== null)
                          .on("click", Message.ToggledUpload({ name: file.name }))
                          .children(file.name),
                    h.span(formatBytes(file.size)),
                    model.removing === file.name
                      ? [
                          button(
                            `Confirm removing ${file.name}`,
                            Message.RemovedUpload({ name: file.name }),
                            !props.writesUploads,
                            "Remove",
                          ),
                          button(`Keep ${file.name}`, Message.KeptUpload(), false, "Keep"),
                        ]
                      : button(
                          `Remove ${file.name}`,
                          Message.AskedToRemove({ name: file.name }),
                          !props.writesUploads,
                          "×",
                        ),
                  ),
              ),
              listed._tag === "Failure"
                ? h.p(
                    Option.getOrUndefined(Cause.findErrorOption(listed.cause))?.message ??
                      "Could not list uploads",
                  )
                : null,
              listed._tag === "Success" && uploads.length === 0 ? h.p("No uploads") : null,
            )
          : null,
        props.readsDownloads
          ? h.section(
              h.header(h.h3("Downloads")),
              props.downloads.length === 0 ? h.p("No downloads") : null,
              props.downloads.map((file) =>
                h.div
                  .key(file.id)
                  .attr("data-session-download", file.name)
                  .attr("data-state", file.state)
                  .attr("class", "effect-file-row")
                  .children(
                    file.state === "done"
                      ? h.a.attr("href", file.href).attr("download", file.name).children(file.name)
                      : h.span(file.name),
                    h.span(
                      file.state === "failed"
                        ? "Failed"
                        : file.state === "running" && file.total
                          ? `${Math.round((100 * file.received) / file.total)}%`
                          : formatBytes(file.received),
                    ),
                  ),
              ),
            )
          : null,
        model.note === "" ? null : h.p.attr("role", "status").children(model.note),
      );
    return h.div.attr("class", "effect-options").children(
      props.hideTrigger
        ? null
        : h.button
            .attr("type", "button")
            .attr("class", buttonVariants({ variant: "ghost", size: "icon-sm" }))
            .attr("aria-label", "Files")
            .attr("title", "Files")
            .attr("data-session-files-button", "")
            .attr("aria-expanded", visible ? "true" : "false")
            .on("click", Message.ToggledPanel())
            .children(uiIcon("files")),
      h.input
        .ref(Picker)
        .attr("type", "file")
        .attr("data-session-file-input", "")
        .attr("hidden", "")
        .attr("multiple", request?.multiple === false ? undefined : "")
        .disabled(!props.writesUploads || model.uploading !== null)
        .value("")
        .on("change", ({ files }) =>
          files.length > 0
            ? Message.ChoseLocalFiles({ files, answers: true })
            : Message.DismissedPicker(),
        ),

      props.hideTrigger
        ? Drawer(h, {
            props: {
              open: visible,
              swipeDirection: props.wide ? "right" : "down",
              snapPoints: props.wide ? undefined : [0.5, 1],
              snapPoint: props.wide ? null : model.snap,
              initialFocus: false,
            },
            onEmit: {
              RequestedOpen: () => undefined,
              RequestedClose: () => Message.ClosedPanel(),
              Settled: () => undefined,
              Snapped: ({ snapPoint }) =>
                snapPoint === 0.5 || snapPoint === 1
                  ? Message.SnappedPanel({ point: snapPoint })
                  : undefined,
            },
            view: (drawer) =>
              h.div.children(
                drawer.portal(h.div)?.children(
                  drawer.backdrop(h.div.attr("class", "effect-phone-drawer-backdrop")),
                  drawer.viewport(h.div.attr("class", "effect-phone-drawer-viewport")).children(
                    drawer
                      .popup(
                        h.div
                          .attr("class", "effect-phone-drawer")
                          .attr("data-side", props.wide ? "right" : "bottom")
                          .attr("data-height", props.wide || model.snap === 1 ? "full" : "part")
                          .attr("data-session-files", ""),
                      )
                      .children(
                        drawer.title(h.h2.attr("class", "aperture:sr-only")).children("Files"),
                        props.wide
                          ? null
                          : h.div
                              .attr("class", "effect-phone-drawer-grip")
                              .children(
                                drawer
                                  .snapTrigger(h.button.attr("type", "button"))
                                  .attr("aria-label", "Resize files"),
                              ),
                        drawer
                          .content(h.div.attr("class", "effect-phone-drawer-content"))
                          .children(contents),
                      ),
                  ),
                ),
              ),
          })
        : visible
          ? contents
          : null,
    );
  },
});
