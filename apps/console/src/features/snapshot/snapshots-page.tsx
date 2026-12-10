import { Badge } from "@aperture-browser/ui/components/badge";
import { Button } from "@aperture-browser/ui/components/button";
import { Checkbox } from "@aperture-browser/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuEmpty,
  DropdownMenuFilter,
  DropdownMenuItem,
  DropdownMenuList,
  DropdownMenuSearch,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@aperture-browser/ui/components/dropdown-menu";
import { Input } from "@aperture-browser/ui/components/input";
import { ScrollArea } from "@aperture-browser/ui/components/scroll-area";
import { Separator } from "@aperture-browser/ui/components/separator";
import { useHotkey } from "@tanstack/react-hotkeys";
import { Link } from "@tanstack/react-router";
import { Camera, Copy, Ellipsis, Layers, Pencil, Play, Search, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "#/components/confirm-dialog.tsx";
import { DescribeDialog } from "#/components/describe-dialog.tsx";
import { filter, Filters } from "#/components/filter-menu.tsx";
import { ListEmpty, ListNoMatch } from "#/components/list-empty.tsx";
import { PageHeaderActions } from "#/components/page-header-actions.tsx";
import { Skeleton } from "@aperture-browser/ui/components/skeleton";
import { useAccess } from "#/features/auth/access.ts";
import { SessionPicture, useSessionPicture } from "#/features/session/session-picture.tsx";
import { SessionStatusBadge } from "#/features/session/session-status-badge.tsx";
import { useOpenNewSession } from "#/features/session/session.mutations.ts";
import { type Session, useSessionsQuery } from "#/features/session/session.queries.ts";
import { SaveSnapshotDialog } from "#/features/snapshot/save-snapshot-dialog.tsx";
import {
  useDeleteSnapshotMutation,
  useDeleteSnapshotsMutation,
  useDescribeSnapshotMutation,
} from "#/features/snapshot/snapshot.mutations.ts";
import { type Snapshot, useSnapshotsQuery } from "#/features/snapshot/snapshot.queries.ts";
import { OnlookedNote } from "#/features/workspace/onlooked-note.tsx";
import {
  useIsHere,
  useOnlooks,
  useSelectedWorkspace,
  WHOSE,
  type Whose,
} from "#/features/workspace/workspace.queries.ts";
import { told } from "#/lib/api.ts";
import { copyText } from "#/lib/copy.ts";
import { useListSearch, useSearchText } from "#/lib/list-search.ts";
import { useLast } from "#/lib/use-last.ts";
import { ago, when } from "#/lib/when.ts";

/** What the list is narrowed and ordered by, as the page's address keeps it. */
export const SNAPSHOTS_SEARCH = {
  q: "text",
  /** A tag the snapshots shown have, as `name=value`. */
  tag: "text",
  kept: ["all", "shared", "node"],
  sort: ["created", "oldest", "name"],
  whose: ["mine", "everyone"],
} as const;

const KEPT = [
  { value: "all", label: "Kept anywhere" },
  { value: "shared", label: "Shared" },
  { value: "node", label: "One node" },
] as const;
type Kept = (typeof KEPT)[number]["value"];

const ORDERS = [
  { value: "created", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "name", label: "Name" },
] as const;
type Order = (typeof ORDERS)[number]["value"];

const tagOf = (key: string, value: string) => `${key}=${value}`;

/** Whether a snapshot is one that is sought: by its name, description, id, tags or session. */
const matches = (snapshot: Snapshot, from: Session | undefined, sought: string) =>
  [
    snapshot.id,
    snapshot.name ?? "",
    snapshot.description ?? "",
    snapshot.sessionId ?? "",
    from?.label ?? "",
    ...Object.entries(snapshot.tags).flatMap(([key, value]) => [key, value, tagOf(key, value)]),
  ].some((text) => text.toLowerCase().includes(sought));

/** How many tags a row shows before it counts the rest. */
const TAGS_MOST = 6;

function TagChips({
  tags,
  chosen,
  onChoose,
}: {
  tags: Readonly<Record<string, string>>;
  chosen: string;
  onChoose: (tag: string) => void;
}) {
  const entries = Object.entries(tags);
  if (entries.length === 0) {
    return null;
  }
  const more = entries.slice(TAGS_MOST);
  return (
    <ul
      aria-label="Tags"
      className="aperture:flex aperture:min-w-0 aperture:flex-wrap aperture:gap-1"
    >
      {entries.slice(0, TAGS_MOST).map(([key, value]) => {
        const tag = tagOf(key, value);
        return (
          <li key={key} className="aperture:flex aperture:min-w-0">
            <button
              type="button"
              data-console-tag={tag}
              data-chosen={chosen === tag ? "" : undefined}
              title={
                chosen === tag
                  ? `${tag}\nShowing only these: press to show all`
                  : `${tag}\nShow only snapshots with it`
              }
              onClick={() => onChoose(chosen === tag ? "" : tag)}
              className="aperture:inline-flex aperture:h-5 aperture:max-w-64 aperture:min-w-0 aperture:items-center aperture:rounded-4xl aperture:bg-secondary aperture:px-2 aperture:text-xs aperture:text-secondary-foreground aperture:outline-none aperture:hover:bg-secondary/70 aperture:focus-visible:ring-3 aperture:focus-visible:ring-ring/50 aperture:data-chosen:ring-1 aperture:data-chosen:ring-primary"
            >
              <span className="aperture:max-w-24 aperture:shrink-0 aperture:truncate aperture:text-muted-foreground">
                {key}
                {value === "" ? "" : "="}
              </span>
              <span className="aperture:min-w-0 aperture:truncate aperture:font-mono">{value}</span>
            </button>
          </li>
        );
      })}
      {more.length === 0 ? null : (
        <li className="aperture:flex">
          <Badge variant="outline" title={more.map(([key, value]) => tagOf(key, value)).join("\n")}>
            +{more.length}
          </Badge>
        </li>
      )}
    </ul>
  );
}

/** A session that a snapshot can be brought up to date from, among others in a menu. */
function SessionPick({ session, onPick }: { session: Session; onPick: () => void }) {
  const picture = useSessionPicture(session, 160);
  const title = session.label ?? (picture.target?.title || session.id);
  return (
    <DropdownMenuItem
      label={`${title} ${session.id} ${picture.target?.url ?? ""}`}
      data-console-snapshot-update-from={session.id}
      onClick={onPick}
      className="aperture:gap-2.5"
    >
      <span className="aperture:aspect-video aperture:w-14 aperture:shrink-0 aperture:overflow-hidden aperture:rounded aperture:bg-muted aperture:ring-1 aperture:ring-foreground/10">
        <SessionPicture source={picture.source} markClassName="aperture:size-3.5" />
      </span>
      <span className="aperture:grid aperture:min-w-0 aperture:flex-1">
        <span className="aperture:truncate">{title}</span>
        <span className="aperture:truncate aperture:text-xs aperture:text-muted-foreground">
          {picture.target?.url ?? when.format(new Date(session.createdAt.epochMilliseconds))}
        </span>
      </span>
      <SessionStatusBadge session={session} />
    </DropdownMenuItem>
  );
}

type SnapshotRowProps = {
  snapshot: Snapshot;
  /** The session it was taken of, where that is still there. */
  from: Session | undefined;
  /** What it can be brought up to date from: the sessions of its workspace that run on a node. */
  sessions: ReadonlyArray<Session>;
  tag: string;
  onTag: (tag: string) => void;
  selected: boolean;
  onSelect: ((selected: boolean, range: boolean) => void) | undefined;
};

function SnapshotRow({
  snapshot,
  from,
  sessions,
  tag,
  onTag,
  selected,
  onSelect,
}: SnapshotRowProps) {
  const openNew = useOpenNewSession();
  const access = useAccess();
  const onlooks = useOnlooks()(snapshot.workspaceId);
  const remove = useDeleteSnapshotMutation();
  const describe = useDescribeSnapshotMutation();
  const [dialog, setDialog] = useState<"delete" | "edit" | null>(null);
  /** The session it is being brought up to date from. */
  const [updating, setUpdating] = useState<Session>();
  const updatingFrom = useLast(updating);
  const writes = access.may("snapshots:write") && !onlooks;
  const starts = access.makesSessionsIn(snapshot.workspaceId) && !onlooks;
  const name = snapshot.name ?? "Unnamed";
  const createdAt = new Date(snapshot.createdAt.epochMilliseconds);

  const start = () =>
    void openNew({
      snapshotId: snapshot.id,
      ...(snapshot.workspaceId === null ? {} : { workspaceId: snapshot.workspaceId }),
    });
  const copyId = async () => {
    if (await copyText(snapshot.id)) {
      toast.success("ID copied");
    }
  };

  return (
    <article
      data-console-snapshot={snapshot.id}
      data-selected={selected ? "" : undefined}
      className="aperture:group/row aperture:flex aperture:min-w-0 aperture:items-center aperture:gap-3 aperture:rounded-xl aperture:bg-card aperture:px-3 aperture:py-2.5 aperture:text-card-foreground aperture:ring-1 aperture:ring-foreground/10 aperture:data-selected:bg-muted/40 aperture:data-selected:ring-2 aperture:data-selected:ring-primary aperture:max-sm:flex-wrap"
    >
      {onSelect === undefined ? null : (
        <Checkbox
          aria-label={`Select ${name}`}
          checked={selected}
          // The click knows whether Shift was held, which a change does not tell.
          onClick={(event) => {
            event.preventDefault();
            onSelect(!selected, event.shiftKey);
          }}
          className="aperture:mt-1 aperture:self-start"
        />
      )}
      <div className="aperture:grid aperture:min-w-0 aperture:flex-1 aperture:gap-1">
        <div className="aperture:flex aperture:min-w-0 aperture:items-baseline aperture:gap-2">
          <span title={name} className="aperture:truncate aperture:font-medium">
            {name}
          </span>
          {snapshot.shared ? null : (
            <Badge
              variant="outline"
              title="Kept on the node it was taken on: sessions from it start there"
              className="aperture:shrink-0"
            >
              One node
            </Badge>
          )}
        </div>
        {snapshot.description === null ? null : (
          <p
            title={snapshot.description}
            className="aperture:truncate aperture:text-sm aperture:text-muted-foreground"
          >
            {snapshot.description}
          </p>
        )}
        <p className="aperture:min-w-0 aperture:truncate aperture:text-xs aperture:text-muted-foreground">
          <span title={when.format(createdAt)}>Saved {ago(createdAt.getTime())}</span>
          {snapshot.sessionId === null ? null : (
            <>
              {" · from "}
              {from === undefined ? (
                <span title="That session is gone">
                  session{" "}
                  <span className="aperture:font-mono">{snapshot.sessionId.slice(0, 8)}</span>
                </span>
              ) : (
                <Link
                  to="/-/sessions/$sessionId"
                  params={{ sessionId: from.id }}
                  className="aperture:hover:text-foreground aperture:hover:underline"
                >
                  {from.label ?? `session ${from.id.slice(0, 8)}`}
                </Link>
              )}
            </>
          )}
        </p>
        <TagChips tags={snapshot.tags} chosen={tag} onChoose={onTag} />
      </div>
      <div className="aperture:flex aperture:shrink-0 aperture:items-center aperture:gap-1 aperture:max-sm:ml-auto">
        {starts ? (
          <Button size="sm" variant="outline" data-console-row-action="start" onClick={start}>
            <Play />
            Start session
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="icon-sm" variant="ghost" aria-label="Snapshot actions" />}
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="aperture:w-auto aperture:min-w-52">
            {writes ? (
              <>
                <DropdownMenuItem onClick={() => setDialog("edit")}>
                  <Pencil />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuFilter autoHighlight>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger data-console-snapshot-update>
                      <Camera />
                      <span data-menu-title>Update from session</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="aperture:w-80 aperture:max-w-[calc(100vw-2rem)] aperture:p-0">
                      <DropdownMenuSearch
                        placeholder="Search sessions"
                        aria-label="Search sessions"
                      />
                      <DropdownMenuList>
                        {sessions.map((session) => (
                          <SessionPick
                            key={session.id}
                            session={session}
                            onPick={() => setUpdating(session)}
                          />
                        ))}
                      </DropdownMenuList>
                      <DropdownMenuEmpty>
                        {sessions.length === 0
                          ? "No session to update it from."
                          : "No session matches."}
                      </DropdownMenuEmpty>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuFilter>
              </>
            ) : null}
            <DropdownMenuItem onClick={() => void copyId()}>
              <Copy />
              Copy ID
            </DropdownMenuItem>
            {writes ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setDialog("delete")}>
                  <Trash2 />
                  Delete
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DescribeDialog
        title="Edit snapshot"
        nameLabel="Name"
        withDescription
        initial={snapshot}
        open={dialog === "edit"}
        onOpenChange={(open) => setDialog(open ? "edit" : null)}
        onSubmit={(said) => describe.mutateAsync({ id: snapshot.id, ...said })}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        title="Delete this snapshot?"
        description="Sessions created from it keep working."
        confirmLabel="Delete"
        variant="destructive"
        pending={remove.isPending}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        onConfirm={() => remove.mutate(snapshot.id, { onSettled: () => setDialog(null) })}
      />
      {updatingFrom === undefined ? null : (
        <SaveSnapshotDialog
          session={updatingFrom}
          replaces={snapshot.id}
          open={updating !== undefined}
          onOpenChange={(open) => (open ? undefined : setUpdating(undefined))}
        />
      )}
    </article>
  );
}

function RowsSkeleton() {
  return (
    <div className="aperture:grid aperture:gap-2">
      {Array.from({ length: 4 }, (_, at) => (
        <div
          key={at}
          className="aperture:flex aperture:items-center aperture:gap-3 aperture:rounded-xl aperture:bg-card aperture:px-3 aperture:py-3 aperture:ring-1 aperture:ring-foreground/10"
        >
          <div className="aperture:grid aperture:flex-1 aperture:gap-2">
            <Skeleton className="aperture:h-4 aperture:w-48" />
            <Skeleton className="aperture:h-3 aperture:w-72" />
            <Skeleton className="aperture:h-4 aperture:w-96 aperture:max-w-full" />
          </div>
          <Skeleton className="aperture:h-8 aperture:w-32" />
        </div>
      ))}
    </div>
  );
}

/** An account's snapshots: what its sessions are started from. */
export function SnapshotsPage() {
  const snapshots = useSnapshotsQuery();
  const sessionsQuery = useSessionsQuery();
  const workspace = useSelectedWorkspace();
  const access = useAccess();
  const onlooks = useOnlooks()(workspace?.id ?? null);
  const writes = access.may("snapshots:write") && !onlooks;
  const remove = useDeleteSnapshotsMutation();
  const [{ q, tag, kept, sort: order, whose }, setList] = useListSearch(SNAPSHOTS_SEARCH);
  const isHere = useIsHere(whose);
  /** Whether whose snapshots of no workspace are shown is chosen: an admin's to choose. */
  const choosesWhose = workspace === null && access.may("admin");
  const [search, setSearch] = useSearchText(q, (text) => setList({ q: text }));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** How many snapshots are asked to be deleted, while that is asked. */
  const [confirming, setConfirming] = useState<number>();
  const deleted = useLast(confirming);
  /** Whether the field to search by is open, where it is not always there. */
  const [searching, setSearching] = useState(q !== "");
  const searchInput = useRef<HTMLInputElement>(null);
  /** Where a range that Shift extends starts. */
  const anchor = useRef<string>(undefined);

  const sessions = (sessionsQuery.data ?? []).filter(isHere);
  const sessionsById = new Map(sessions.map((session) => [session.id, session]));
  // Running ones first, as those are most likely what a snapshot is brought up to date from.
  const updatable = sessions
    .filter((session) => session.nodeId !== null)
    .toSorted(
      (one, other) =>
        Number(other.observedState === "running") - Number(one.observedState === "running") ||
        other.createdAt.epochMilliseconds - one.createdAt.epochMilliseconds,
    );

  const sought = search.trim().toLowerCase();
  const owned = (snapshots.data ?? []).filter(isHere);
  /** Every tag the snapshots here have: each name with the values it is set to. */
  const tags = new Map<string, Set<string>>();
  for (const [key, value] of owned.flatMap((snapshot) => Object.entries(snapshot.tags))) {
    tags.set(key, (tags.get(key) ?? new Set()).add(value));
  }
  const shown = owned
    .filter(
      (snapshot) =>
        (kept === "all" || snapshot.shared === (kept === "shared")) &&
        (tag === "" ||
          Object.entries(snapshot.tags).some(([key, value]) => tagOf(key, value) === tag)) &&
        (sought === "" ||
          matches(
            snapshot,
            snapshot.sessionId === null ? undefined : sessionsById.get(snapshot.sessionId),
            sought,
          )),
    )
    .toSorted((one, other) =>
      order === "name"
        ? (one.name ?? one.id).localeCompare(other.name ?? other.id)
        : (other.createdAt.epochMilliseconds - one.createdAt.epochMilliseconds) *
          (order === "oldest" ? -1 : 1),
    );
  // What is selected and no longer shown is not acted on.
  const chosen = shown.filter((snapshot) => selected.has(snapshot.id)).map((one) => one.id);

  useHotkey("Mod+F", () => searchInput.current?.focus());
  useHotkey("Escape", () => setSelected(new Set()), {
    preventDefault: false,
    stopPropagation: false,
    conflictBehavior: "allow",
  });

  const select = (id: string, on: boolean, range: boolean) => {
    const next = new Set(selected);
    const from = shown.findIndex((snapshot) => snapshot.id === anchor.current);
    const to = shown.findIndex((snapshot) => snapshot.id === id);
    const ids =
      range && from !== -1
        ? shown.slice(Math.min(from, to), Math.max(from, to) + 1).map((snapshot) => snapshot.id)
        : [id];
    for (const one of ids) {
      if (on) {
        next.add(one);
      } else {
        next.delete(one);
      }
    }
    anchor.current = id;
    setSelected(next);
  };

  const narrowed = sought !== "" || tag !== "" || kept !== "all";
  const clearFilters = () => {
    setSearch("");
    setSearching(false);
    setList({ q: "", tag: "", kept: "all" });
  };
  const setTag = (next: string) => setList({ tag: next });

  // A tag that is chosen and that no snapshot has any more is still offered, to be unchosen.
  const tagGroups = [...tags]
    .toSorted(([one], [other]) => one.localeCompare(other))
    .map(([key, values]) => ({
      label: key,
      options: [...values]
        .toSorted((one, other) => one.localeCompare(other))
        .map((value) => ({ value: tagOf(key, value), label: tagOf(key, value) })),
    }));
  const tagged = tagGroups.some((group) => group.options.some((one) => one.value === tag));
  if (tag !== "" && !tagged) {
    tagGroups.push({ label: "Chosen", options: [{ value: tag, label: tag }] });
  }

  return (
    <div className="aperture:relative aperture:flex aperture:h-full aperture:flex-col">
      <PageHeaderActions>
        <Input
          ref={searchInput}
          type="search"
          aria-label="Search snapshots"
          placeholder="Search snapshots"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="aperture:h-8 aperture:max-w-56 aperture:max-sm:hidden"
        />
        <Button
          size="icon-sm"
          variant={searching || sought !== "" ? "secondary" : "ghost"}
          aria-label="Search snapshots"
          aria-expanded={searching}
          data-console-search-open
          className="aperture:sm:hidden"
          onClick={() => setSearching(!searching)}
        >
          <Search />
        </Button>
        <Filters
          filters={[
            filter({
              label: "Tag",
              value: tag,
              options: [{ value: "", label: "Any tag" }],
              groups: tagGroups,
              onChange: setTag,
            }),
            filter({
              label: "Kept",
              value: kept,
              options: KEPT,
              onChange: (next: Kept) => setList({ kept: next }),
            }),
            filter({
              label: "Sort",
              value: order,
              options: ORDERS,
              onChange: (next: Order) => setList({ sort: next }),
            }),
            ...(choosesWhose
              ? [
                  filter({
                    label: "Whose",
                    value: whose,
                    options: WHOSE,
                    onChange: (next: Whose) => setList({ whose: next }),
                  }),
                ]
              : []),
          ]}
        />
      </PageHeaderActions>
      {searching ? (
        <div className="aperture:flex aperture:shrink-0 aperture:gap-1 aperture:border-b aperture:p-2 aperture:sm:hidden">
          <Input
            type="search"
            aria-label="Search snapshots"
            placeholder="Search snapshots"
            autoFocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close the search"
            onClick={() => {
              setSearch("");
              setSearching(false);
            }}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <ScrollArea
        className="aperture:min-h-0 aperture:flex-1"
        viewportClassName="aperture:flex aperture:flex-col"
      >
        <div className="aperture:flex aperture:flex-1 aperture:flex-col aperture:gap-4 aperture:p-4 aperture:max-sm:p-3">
          <OnlookedNote />
          {snapshots.isError ? (
            <p role="alert" className="aperture:text-sm aperture:text-destructive">
              {told(snapshots.error)}
            </p>
          ) : null}
          {snapshots.isPending ? (
            <RowsSkeleton />
          ) : snapshots.data !== undefined && shown.length === 0 ? (
            owned.length > 0 && narrowed ? (
              <ListNoMatch title="No snapshot matches" onClear={clearFilters} />
            ) : (
              <ListEmpty icon={Layers} title="No snapshots yet">
                {access.may("sessions:read") ? (
                  <Button size="sm" variant="outline" render={<Link to="/-/sessions" />}>
                    Save one from a session
                  </Button>
                ) : null}
              </ListEmpty>
            )
          ) : (
            <div data-console-snapshots className="aperture:grid aperture:gap-2">
              {shown.map((snapshot) => (
                <SnapshotRow
                  key={snapshot.id}
                  snapshot={snapshot}
                  from={
                    snapshot.sessionId === null ? undefined : sessionsById.get(snapshot.sessionId)
                  }
                  sessions={updatable}
                  tag={tag}
                  onTag={setTag}
                  selected={selected.has(snapshot.id)}
                  onSelect={writes ? (on, range) => select(snapshot.id, on, range) : undefined}
                />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
      {chosen.length > 0 ? (
        <div className="aperture:pointer-events-none aperture:absolute aperture:inset-x-3 aperture:bottom-5 aperture:z-40 aperture:flex aperture:justify-center">
          <div
            data-console-bulk
            role="toolbar"
            aria-label="Selected snapshots"
            className="aperture:pointer-events-auto aperture:flex aperture:min-h-9 aperture:max-w-full aperture:animate-in aperture:items-center aperture:gap-2 aperture:rounded-lg aperture:bg-popover aperture:px-2 aperture:py-1 aperture:text-popover-foreground aperture:shadow-md aperture:ring-1 aperture:ring-foreground/10 aperture:duration-150 aperture:fade-in-0 aperture:slide-in-from-bottom-2"
          >
            <span className="aperture:pl-1 aperture:text-sm aperture:whitespace-nowrap aperture:text-muted-foreground">
              {chosen.length} selected
            </span>
            <Separator
              orientation="vertical"
              className="aperture:data-vertical:h-5 aperture:data-vertical:self-center"
            />
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => setConfirming(chosen.length)}
            >
              <Trash2 />
              <span className="aperture:max-sm:sr-only">Delete</span>
            </Button>
            <Separator
              orientation="vertical"
              className="aperture:data-vertical:h-5 aperture:data-vertical:self-center"
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label="Clear selection"
              onClick={() => setSelected(new Set())}
            >
              <X />
              <span className="aperture:max-sm:sr-only">Clear</span>
            </Button>
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming !== undefined}
        title={deleted === 1 ? "Delete this snapshot?" : `Delete ${deleted ?? 0} snapshots?`}
        description="Sessions created from them keep working."
        confirmLabel="Delete"
        variant="destructive"
        pending={remove.isPending}
        onOpenChange={(open) => (open ? undefined : setConfirming(undefined))}
        onConfirm={() =>
          chosen.length === 0 || remove.isPending
            ? undefined
            : remove.mutate(chosen, {
                onSettled: () => {
                  setConfirming(undefined);
                  setSelected(new Set());
                },
              })
        }
      />
    </div>
  );
}
