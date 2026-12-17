import { Button } from "@aperture-browser/ui/components/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@aperture-browser/ui/components/combobox";
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@aperture-browser/ui/components/dialog";
import { Field, FieldLabel } from "@aperture-browser/ui/components/field";
import {
  entriesToTags,
  TagEditor,
  type TagEntry,
} from "@aperture-browser/ui/components/tag-editor";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@aperture-browser/ui/components/tabs";
import { useForm, useStore } from "@tanstack/react-form";
import { useId, useState } from "react";
import { FreshDialog } from "#/components/fresh-dialog.tsx";
import { TextField } from "#/components/text-field.tsx";
import { emptyDraft, proxyOf, proxyRules } from "#/features/proxy/proxy-config.ts";
import { ProxyEditor } from "#/features/proxy/proxy-editor.tsx";
import { useOpenNewSession } from "#/features/session/session.mutations.ts";
import { useSnapshotsQuery } from "#/features/snapshot/snapshot.queries.ts";
import { useSelectedWorkspace } from "#/features/workspace/workspace.queries.ts";

/** Stands for no snapshot where one is chosen. */
const EMPTY = "empty";

type SessionCreateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What it starts from until another is chosen: a snapshot, or none for an empty profile. */
  from: string | undefined;
};

/** A session made as it is asked for: named, from a snapshot, routed, tagged. */
export function SessionCreateDialog({ open, onOpenChange, from }: SessionCreateDialogProps) {
  return (
    <FreshDialog
      open={open}
      onOpenChange={onOpenChange}
      side="right"
      className="aperture:sm:max-w-xl"
    >
      <CreateForm from={from} onDone={() => onOpenChange(false)} />
    </FreshDialog>
  );
}

function CreateForm({ from: initial, onDone }: { from: string | undefined; onDone: () => void }) {
  const snapshots = useSnapshotsQuery();
  const workspace = useSelectedWorkspace();
  const open = useOpenNewSession();
  const snapshotId = useId();
  const [tab, setTab] = useState("general");
  const form = useForm({
    defaultValues: {
      label: "",
      snapshotId: initial ?? EMPTY,
      proxy: emptyDraft,
      tags: [] as TagEntry[],
    },
    onSubmit: ({ value }) => {
      const routed = proxyOf(value.proxy);
      onDone();
      void open({
        ...(value.label.trim() === "" ? {} : { label: value.label.trim() }),
        ...(value.snapshotId === EMPTY ? {} : { snapshotId: value.snapshotId }),
        ...(routed === null ? {} : { proxy: routed }),
        ...(workspace === null ? {} : { workspaceId: workspace.id }),
        tags: entriesToTags(value.tags),
      });
    },
    validators: {
      // Asked of the form, since the routing's tab may not be the one shown.
      onSubmit: ({ value }) => {
        const wrong = proxyRules(value.proxy);
        return wrong === undefined ? undefined : { fields: { proxy: wrong } };
      },
    },
    onSubmitInvalid: () => setTab("proxy"),
  });
  const submitting = useStore(form.store, (state) => state.isSubmitting);
  const from = [
    { value: EMPTY, label: "An empty profile" },
    ...(snapshots.data ?? [])
      .filter((snapshot) => snapshot.workspaceId === (workspace?.id ?? null))
      .map((snapshot) => ({ value: snapshot.id, label: snapshot.name ?? snapshot.id })),
  ];

  return (
    <form
      data-console-session-create
      className="aperture:contents"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>New session</DialogTitle>
      </DialogHeader>
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(String(value))}
        className="aperture:min-h-0 aperture:flex-1 aperture:gap-4"
      >
        <TabsList className="aperture:shrink-0">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="proxy">Proxy</TabsTrigger>
          <TabsTrigger value="advanced">Advanced</TabsTrigger>
        </TabsList>
        {/* The tallest of its tabs: the one of tags, with three of them. */}
        <DialogBody height="calc(0.75rem + 6 * var(--control-height))">
          <TabsContent
            value="general"
            className="aperture:grid aperture:content-start aperture:gap-4"
          >
            <form.Field name="label">
              {(field) => (
                <TextField
                  field={field}
                  label="Label"
                  placeholder="Optional"
                  autoFocus
                  autoComplete="off"
                />
              )}
            </form.Field>
            <form.Field name="snapshotId">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor={snapshotId}>Start from</FieldLabel>
                  <StartFrom
                    id={snapshotId}
                    value={field.state.value}
                    options={from}
                    onChange={field.handleChange}
                  />
                </Field>
              )}
            </form.Field>
          </TabsContent>
          <TabsContent value="proxy">
            <form.Field name="proxy">
              {(field) => (
                <ProxyEditor
                  draft={field.state.value}
                  errors={
                    field.state.meta.errors.length > 0 ? proxyRules(field.state.value) : undefined
                  }
                  onChange={field.handleChange}
                />
              )}
            </form.Field>
          </TabsContent>
          <TabsContent value="advanced">
            <form.Field name="tags">
              {(field) => <TagEditor entries={field.state.value} onChange={field.handleChange} />}
            </form.Field>
          </TabsContent>
        </DialogBody>
      </Tabs>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" pending={submitting}>
          Create
        </Button>
      </DialogFooter>
    </form>
  );
}

type Start = { readonly value: string; readonly label: string };

/** What a session starts from, found among many snapshots by what they are named. */
function StartFrom({
  id,
  value,
  options,
  onChange,
}: {
  id: string;
  value: string;
  options: ReadonlyArray<Start>;
  onChange: (value: string) => void;
}) {
  return (
    <Combobox
      autoHighlight
      items={options}
      value={options.find((option) => option.value === value) ?? null}
      itemToStringLabel={(option: Start) => option.label}
      itemToStringValue={(option: Start) => option.value}
      isItemEqualToValue={(one: Start, other: Start) => one.value === other.value}
      onValueChange={(next: Start | null) => {
        if (next !== null) {
          onChange(next.value);
        }
      }}
    >
      <ComboboxTrigger
        id={id}
        data-console-start-from
        render={
          <Button
            variant="outline"
            className="aperture:w-full aperture:justify-between aperture:font-normal"
          />
        }
      >
        <span className="aperture:truncate">
          <ComboboxValue />
        </span>
      </ComboboxTrigger>
      {/* As wide as what opens it, which shows what is chosen. */}
      <ComboboxContent className="aperture:min-w-(--anchor-width)">
        <ComboboxInput showTrigger={false} placeholder="Search snapshots" autoComplete="off" />
        <ComboboxEmpty>No snapshot found</ComboboxEmpty>
        <ComboboxList>
          {(option: Start) => (
            <ComboboxItem key={option.value} value={option}>
              <span className="aperture:truncate">{option.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
