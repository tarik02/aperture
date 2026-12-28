import {
  addressOf,
  type FileRequest,
  type Session,
  type Target,
} from "@aperture-browser/session-client";
import { useEffect, useEffectEvent, useState } from "react";
import {
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
  type ViewStyle,
} from "react-native";
import { giveFiles, type PickedFile } from "./files.ts";
import { type KeptSessionOptions, useKeptSession, useSessionSnapshot } from "./hooks.ts";
import type { NativePlatform } from "./platform.ts";
import { SessionPicture } from "./session-picture.tsx";

export interface SessionBrowserProps extends KeptSessionOptions {
  readonly style?: StyleProp<ViewStyle>;
}

const LIGHT = {
  back: "#ffffff",
  bar: "#f4f4f5",
  text: "#18181b",
  faint: "#71717a",
  line: "#e4e4e7",
};
const DARK = {
  back: "#09090b",
  bar: "#18181b",
  text: "#fafafa",
  faint: "#a1a1aa",
  line: "#27272a",
};

const useColors = () => (useColorScheme() === "dark" ? DARK : LIGHT);

/**
 * A session as a small browser: its tabs, the address, and the picture. It shows how the
 * parts of this package go together, for an app that draws its own around them.
 */
export function SessionBrowser({ style, ...options }: SessionBrowserProps) {
  const colors = useColors();
  const { session, state, reason, reconnect } = useKeptSession(options);

  return (
    <KeyboardAvoidingView
      // Android makes the window smaller by itself.
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[styles.browser, { backgroundColor: colors.back }, style]}
    >
      {session === undefined ? (
        <View style={styles.picture} />
      ) : (
        <Shown session={session} platform={options.platform} />
      )}
      {state === "open" ? null : (
        <Notice
          text={
            state === "connecting"
              ? "Connecting to the session"
              : `Not connected to the session${reason === undefined ? "" : `: ${reason}`}`
          }
          actions={state === "connecting" ? [] : [["Reconnect", reconnect]]}
        />
      )}
    </KeyboardAvoidingView>
  );
}

function Shown({
  session,
  platform,
}: {
  readonly session: Session;
  readonly platform: NativePlatform;
}) {
  const snapshot = useSessionSnapshot(session);
  const { targets, selected, features } = snapshot;
  const watched = targets.find((target) => target.tab === selected);

  return (
    <>
      <Tabs session={session} targets={targets} selected={selected} changes={features.tabs.write} />
      {watched === undefined ? null : (
        <Bar key={watched.tab} session={session} watched={watched} changes={features.tabs.write} />
      )}
      <SessionPicture session={session} platform={platform} style={styles.picture} />
      <Notices session={session} platform={platform} />
    </>
  );
}

function Tabs({
  session,
  targets,
  selected,
  changes,
}: {
  readonly session: Session;
  readonly targets: readonly Target[];
  readonly selected: number | undefined;
  readonly changes: boolean;
}) {
  const colors = useColors();
  return (
    <View style={[styles.row, { backgroundColor: colors.bar }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs}>
        {targets.map((target) => (
          <View
            key={target.tab}
            style={[
              styles.tab,
              target.tab === selected ? { backgroundColor: colors.back } : undefined,
            ]}
          >
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: target.tab === selected }}
              onPress={() => session.select(target.tab)}
            >
              <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
                {target.title === "" ? "New tab" : target.title}
              </Text>
            </Pressable>
            {changes ? (
              <Press name="Close tab" sign="×" onPress={() => session.closeTab(target.tab)} />
            ) : null}
          </View>
        ))}
      </ScrollView>
      {changes ? <Press name="New tab" sign="+" onPress={() => session.newTab()} /> : null}
    </View>
  );
}

function Bar({
  session,
  watched,
  changes,
}: {
  readonly session: Session;
  readonly watched: Target;
  readonly changes: boolean;
}) {
  const colors = useColors();
  const { features, muted } = useSessionSnapshot(session);
  /** What is typed and not sent yet. */
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const isMuted = muted.includes(watched.tab);
  const url = watched.url === "chrome://newtab/" ? "" : watched.url;

  return (
    <View style={[styles.row, { borderBottomColor: colors.line, borderBottomWidth: 1 }]}>
      <Press
        name="Back"
        sign="←"
        disabled={!changes || !watched.goesBack}
        onPress={() => session.go({ along: "back" })}
      />
      <Press
        name="Forward"
        sign="→"
        disabled={!changes || !watched.goesForward}
        onPress={() => session.go({ along: "forward" })}
      />
      <Press
        name="Reload"
        sign="↻"
        disabled={!changes}
        onPress={() => session.go({ along: "reload" })}
      />
      <TextInput
        accessibilityLabel="Address"
        autoCapitalize="none"
        autoCorrect={false}
        editable={changes}
        inputMode="url"
        placeholder="Search or enter an address"
        placeholderTextColor={colors.faint}
        selectTextOnFocus
        style={[styles.address, { backgroundColor: colors.bar, color: colors.text }]}
        value={draft ?? url}
        onBlur={() => setDraft(undefined)}
        onChangeText={setDraft}
        onSubmitEditing={() => {
          const typed = draft?.trim() ?? "";
          if (typed !== "") {
            session.go({ url: addressOf(typed) });
          }
          setDraft(undefined);
        }}
      />
      {features.sound.read && (watched.sounds || isMuted) ? (
        <Press
          name={isMuted ? "Unmute tab" : "Mute tab"}
          sign={isMuted ? "Unmute" : "Mute"}
          onPress={() => session.setMuted(watched.tab, !isMuted)}
        />
      ) : null}
    </View>
  );
}

/** What the session has to say or to ask, below its picture. */
function Notices({
  session,
  platform: { files },
}: {
  readonly session: Session;
  readonly platform: NativePlatform;
}) {
  const {
    connection,
    downloads,
    picture,
    presence,
    selected,
    menu,
    fileRequests,
    restoring,
    features,
  } = useSessionSnapshot(session);
  /** What was asked for last and not done. */
  const [refused, setRefused] = useState<string | undefined>(undefined);
  useEffect(() => session.onFailure(({ reason }) => setRefused(reason)), [session]);
  const failed = (cause: unknown) =>
    setRefused(cause instanceof Error ? cause.message : String(cause));
  /** What was picked for a page, until there is a connection to give it by. */
  const [picked, setPicked] = useState<
    { readonly request: FileRequest; readonly files: readonly PickedFile[] } | undefined
  >(undefined);
  /** The file that is on its way into the session. */
  const [sending, setSending] = useState<string | undefined>(undefined);
  const give = useEffectEvent(() => {
    if (picked === undefined) {
      return;
    }
    setPicked(undefined);
    giveFiles(session, picked.request, picked.files, (name, { loaded, total }) =>
      setSending(`${name}, ${Math.round((100 * loaded) / Math.max(total, 1))}%`),
    )
      .catch(failed)
      .finally(() => setSending(undefined));
  });
  const gives = picked !== undefined && connection.state === "open";
  useEffect(() => {
    if (gives) {
      give();
    }
  }, [gives]);
  /** The downloads that were seen, by which a new one is told. */
  const [seen, setSeen] = useState(() => downloads.map((download) => download.id));
  const downloaded = features.downloads.read
    ? downloads.find(({ id, state }) => state !== "running" && !seen.includes(id))
    : undefined;
  const held = presence?.held.find((one) => one.tab === selected);
  const nameOf = (id: number | undefined) =>
    presence?.members.find((member) => member.id === id)?.name ?? "Somebody";
  const asking = fileRequests.find((request) => request.tab === selected);
  const link = menu?.link;
  const image = menu?.image;

  return (
    <>
      {picture.failure === undefined ? null : (
        <Notice
          text={`No picture comes: ${picture.failure}. It needs UDP to the session's node, which this network may not let through.`}
          actions={[["Try again", () => session.setPicture({ way: "video" })]]}
        />
      )}
      {refused === undefined ? null : (
        <Notice
          text={`That was not done: ${refused}`}
          actions={[["Close", () => setRefused(undefined)]]}
        />
      )}
      {restoring === undefined ? null : (
        <Notice text={restoring.failure ?? "The session is being restored"} actions={[]} />
      )}
      {held === undefined || held.holder === presence?.you ? null : (
        <Notice
          text={`${nameOf(held.holder)} is using this tab`}
          actions={features.input.write ? [["Ask for it", () => session.lease("take")]] : []}
        />
      )}
      {held?.askedBy !== undefined && held.holder === presence?.you ? (
        <Notice
          text={`${nameOf(held.askedBy)} asks for this tab`}
          actions={[
            ["Give it", () => session.lease("allow")],
            ["Keep it", () => session.lease("keep")],
          ]}
        />
      ) : null}
      {asking === undefined ? null : sending !== undefined ? (
        <Notice text={`Sending ${sending}`} actions={[]} />
      ) : (
        <Notice
          text={
            files !== undefined && features.uploads.write
              ? "The page asks for a file"
              : "The page asks for a file, which cannot be given here"
          }
          actions={[
            ...(files !== undefined && features.uploads.write
              ? [
                  [
                    "Choose",
                    () => {
                      files
                        .pick({ multiple: asking.multiple })
                        .then((chosen) => {
                          if (chosen.length > 0) {
                            setPicked({ request: asking, files: chosen });
                          }
                        })
                        .catch(failed);
                    },
                  ] as const,
                ]
              : []),
            ["Dismiss", () => session.chooseFiles(asking.id, [])],
          ]}
        />
      )}
      {downloaded === undefined ? null : (
        <Notice
          text={
            downloaded.state === "done"
              ? `${downloaded.name} was downloaded`
              : `${downloaded.name} was not downloaded`
          }
          actions={[
            ...(downloaded.state === "done"
              ? [
                  [
                    "Open",
                    () => {
                      // The system's browser takes it from the session, and shows or keeps it.
                      void Linking.openURL(session.fileUrl(`downloads/${downloaded.name}`));
                      setSeen([...seen, downloaded.id]);
                    },
                  ] as const,
                ]
              : []),
            ["Close", () => setSeen([...seen, downloaded.id])],
          ]}
        />
      )}
      {menu === undefined ? null : (
        <Notice
          text={link ?? menu.text ?? "This page"}
          actions={[
            ...(link === undefined
              ? []
              : [["Open in new tab", () => session.go({ url: link }, { newTab: true })] as const]),
            ...(image === undefined
              ? []
              : [
                  ["Open image", () => session.go({ url: image }, { newTab: true })] as const,
                  ["Copy image", () => session.copyPicture(image)] as const,
                ]),
            ...(menu.text === undefined ? [] : [["Copy", () => session.copySelection()] as const]),
            ...(menu.editable ? [["Paste", () => void session.paste()] as const] : []),
            ["Close", () => session.dismissMenu()] as const,
          ].map(([name, act]) => [
            name,
            () => {
              act();
              session.dismissMenu();
            },
          ])}
        />
      )}
    </>
  );
}

function Notice({
  text,
  actions,
}: {
  readonly text: string;
  readonly actions: readonly (readonly [name: string, act: () => void])[];
}) {
  const colors = useColors();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.row, styles.notice, { backgroundColor: colors.bar }]}
    >
      <Text numberOfLines={3} style={[styles.said, { color: colors.text }]}>
        {text}
      </Text>
      {actions.map(([name, act]) => (
        <Press key={name} name={name} sign={name} onPress={act} />
      ))}
    </View>
  );
}

function Press({
  name,
  sign,
  disabled = false,
  onPress,
}: {
  readonly name: string;
  readonly sign: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityLabel={name}
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={6}
      style={styles.press}
      onPress={onPress}
    >
      <Text style={{ color: disabled ? colors.faint : colors.text }}>{sign}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  browser: { flex: 1 },
  picture: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, minHeight: 40 },
  tabs: { flexGrow: 0, flexShrink: 1 },
  tab: { flexDirection: "row", alignItems: "center", borderRadius: 8, paddingLeft: 10 },
  title: { maxWidth: 160, paddingVertical: 8 },
  address: { flex: 1, height: 32, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 0 },
  notice: { flexWrap: "wrap", paddingVertical: 6, paddingHorizontal: 12 },
  said: { flexGrow: 1, flexShrink: 1 },
  press: { paddingHorizontal: 8, paddingVertical: 8 },
});
