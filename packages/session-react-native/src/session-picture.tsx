import {
  type FingerPhase,
  type Modifiers,
  pictureBox,
  type PointerButton,
  type Session,
  type Size,
} from "@aperture-browser/session-client";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  type GestureResponderEvent,
  PixelRatio,
  type PointerEvent,
  type StyleProp,
  StyleSheet,
  View,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { type IncomingFile, useFileDrop } from "./file-drop.ts";
import { useSnapshotOf, useVideoUrl } from "./hooks.ts";
import { useOver } from "./over.ts";
import { type NativePlatform, TOUCHED } from "./platform.ts";
import { SessionKeys, type SessionKeysHandle } from "./session-keys.tsx";
import { fade } from "./theme/color.ts";
import { useTheme } from "./theme/theme.tsx";
import { Text } from "./ui/text.tsx";
import type { WheelEvent } from "./wheel.ts";

export interface SessionPictureHandle {
  /**
   * Gives the keyboard to the session, which brings one up on a phone: also for a page that
   * takes keys without a field.
   */
  readonly focus: () => void;
}

export interface SessionPictureProps {
  readonly ref?: Ref<SessionPictureHandle> | undefined;
  readonly session: Session;
  readonly platform: NativePlatform;
  /**
   * Has the watched tab take the size there is for it once that is this member's to say.
   * It does by default.
   */
  readonly fits?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle>;
  /** What only shows, laid on the picture and beneath what takes its input. */
  readonly marks?: ReactNode;
  /** Hears of a file that was dropped on the picture and could not be read. */
  readonly onUnread?: ((name: string, cause: unknown) => void) | undefined;
  /** Laid over the picture, such as the connection's state. */
  readonly children?: ReactNode;
}

/** The buttons by `PointerEvent.button`. */
const BUTTONS: readonly PointerButton[] = ["left", "middle", "right", "back", "forward"];

const modifiersOf = ({ shiftKey, ctrlKey, altKey, metaKey }: Modifiers): Modifiers => ({
  shiftKey,
  ctrlKey: ctrlKey || metaKey,
  altKey,
  metaKey: false,
});

/** The modifiers a click is made with, Command as the Control it is to the session's browser. */
const held = (event: Modifiers) => {
  const { shiftKey, ctrlKey, altKey } = modifiersOf(event);
  return [
    ...(shiftKey ? [["ShiftLeft", "Shift"] as const] : []),
    ...(ctrlKey ? [["ControlLeft", "Control"] as const] : []),
    ...(altKey ? [["AltLeft", "Alt"] as const] : []),
  ];
};

const NOWHERE: Size = { width: 0, height: 0 };

/** A field that gets the focus that soon after a tap got it by that, and is typed into. */
const FIELD_AFTER_TAP_MS = 1500;
const FIELD_LEFT_MS = 300;

/** All of the room, where only a rounding leaves some of it: it shows as a line. */
const reaching = (taken: number, room: number) => (taken > 0 && room - taken < 2 ? room : taken);

/**
 * The watched tab's picture and its input: fingers and the keyboard of a phone, the
 * pointer, the wheel and the keys of a desktop. The picture is shown at the tab's own size,
 * and smaller where there is no room for that.
 */
export function SessionPicture({
  ref,
  session,
  platform: { VideoView, shortcuts },
  fits = true,
  style,
  marks,
  onUnread,
  children,
}: SessionPictureProps) {
  const snapshot = useSnapshotOf(session);
  const url = useVideoUrl(session);
  const [stage, setStage] = useState(NOWHERE);
  const keys = useRef<SessionKeysHandle>(null);
  useImperativeHandle(ref, () => ({ focus: () => focus() }));
  const { input, fileDrag } = session;

  const watched = snapshot.targets.find((target) => target.tab === snapshot.selected);
  const box = watched === undefined ? NOWHERE : pictureBox(stage, watched);
  const width = reaching(box.width, stage.width);
  const height = reaching(box.height, stage.height);
  const x = Math.floor((stage.width - width) / 2);
  const y = Math.floor((stage.height - height) / 2);

  useEffect(() => {
    if (stage.width > 0 && stage.height > 0) {
      session.setView({ stage, scale: PixelRatio.get(), picture: { x, y, width, height } });
    }
  }, [session, stage, x, y, width, height]);
  useEffect(() => () => session.setView(), [session]);

  const settled =
    fits &&
    snapshot.connection.state === "open" &&
    watched !== undefined &&
    snapshot.features.tabs.write &&
    stage.width > 0;
  useEffect(() => {
    if (settled) {
      // The tab may be someone's at work in it: its size waits for this member's turn.
      session.setViewport("fit", { whenFree: true });
    }
  }, [session, settled]);

  const gives = snapshot.features.input.write;
  const { typing } = snapshot;
  const tapped = useRef(0);
  const isForField = useRef(false);
  const fieldLeft = useRef<ReturnType<typeof setTimeout>>(undefined);
  const followField = useEffectEvent(() => {
    clearTimeout(fieldLeft.current);
    if (!TOUCHED || !gives) {
      return;
    }
    if (typing && Date.now() - tapped.current < FIELD_AFTER_TAP_MS) {
      isForField.current = true;
      keys.current?.focus();
    } else if (!typing && isForField.current) {
      // Between one field and the next there is none for a moment.
      fieldLeft.current = setTimeout(() => {
        isForField.current = false;
        keys.current?.blur();
      }, FIELD_LEFT_MS);
    }
  });
  useEffect(() => followField(), [typing]);
  useEffect(() => () => clearTimeout(fieldLeft.current), []);

  const focus = () => {
    isForField.current = typing;
    keys.current?.focus();
  };

  const finger = (phase: FingerPhase) => (event: GestureResponderEvent) => {
    if (phase === "up") {
      tapped.current = Date.now();
    }
    for (const touch of event.nativeEvent.changedTouches) {
      input.finger(phase, {
        id: Number(touch.identifier),
        x: touch.locationX,
        y: touch.locationY,
        time: touch.timestamp,
      });
    }
  };
  const button =
    (pressed: boolean) =>
    ({ nativeEvent }: PointerEvent) => {
      if (pressed) {
        keys.current?.focus();
        // A desktop tells of no modifier by itself, only of those held with something else.
        for (const [code, key] of held(nativeEvent)) {
          input.keyDown({ code, key, ...modifiersOf(nativeEvent) });
        }
      }
      const which = BUTTONS[nativeEvent.button];
      if (which !== undefined) {
        input.button({ x: nativeEvent.offsetX, y: nativeEvent.offsetY }, which, pressed);
      }
      if (!pressed) {
        input.releaseKeys();
      }
    };

  const over = useOver((isOver) => {
    if (!isOver) {
      input.leave();
    }
  });
  const moves = ({ nativeEvent }: PointerEvent) => {
    over.enter();
    input.move({ x: nativeEvent.offsetX, y: nativeEvent.offsetY });
  };
  const byFinger: ViewProps = {
    // A finger that drags moves the page, and nothing around the picture.
    onStartShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onTouchStart: finger("down"),
    onTouchMove: finger("move"),
    onTouchEnd: finger("up"),
    onTouchCancel: finger("cancel"),
  };
  const byPointer = {
    onPointerDown: button(true),
    onPointerUp: button(false),
    onPointerEnter: moves,
    onPointerMove: moves,
    onPointerLeave: over.leave,
    onWheel: ({ nativeEvent }: WheelEvent) => {
      if (!nativeEvent.isPinch) {
        input.wheel(
          { x: nativeEvent.offsetX, y: nativeEvent.offsetY },
          { x: nativeEvent.deltaX, y: nativeEvent.deltaY },
          nativeEvent.deltaMode === 0 ? "pixels" : "lines",
        );
      }
    },
  };

  const readAll = (files: readonly IncomingFile[]) =>
    Promise.all(
      files.map((file) =>
        file.read().catch((cause: unknown) => {
          onUnread?.(file.name, cause);
          return undefined;
        }),
      ),
    );
  const fileDrop = useFileDrop({
    isOn: gives && snapshot.features.uploads.write,
    onOver: fileDrag.over,
    onLeave: fileDrag.leave,
    onDrop: (at, files) => {
      void readAll(files).then((read) =>
        fileDrag.drop(
          at,
          read.filter((file) => file !== undefined),
        ),
      );
    },
  });

  return (
    <View
      {...fileDrop.handlers}
      style={[styles.stage, style]}
      onLayout={({ nativeEvent: { layout } }) =>
        setStage({ width: layout.width, height: layout.height })
      }
    >
      {url !== undefined && watched !== undefined ? (
        <View pointerEvents="none" style={[styles.picture, { left: x, top: y, width, height }]}>
          {/* The place has the tab's shape, which the video has but for a pixel or two. */}
          <VideoView streamURL={url} objectFit="cover" style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
      {marks}
      {fileDrop.isOver && snapshot.dragTargetAccepted === false ? <DropHint /> : null}
      <View
        accessibilityLabel={watched?.title}
        style={[StyleSheet.absoluteFill, TOUCHED ? undefined : cursorOf(snapshot.cursor)]}
        {...(TOUCHED ? byFinger : byPointer)}
      />
      {gives ? <SessionKeys ref={keys} session={session} shortcuts={shortcuts} /> : null}
      {children}
    </View>
  );
}

/** For a page that does nothing with files itself: they go to the session's uploads. */
function DropHint() {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.drop,
        {
          backgroundColor: fade(colors.primary, 0.05),
          borderColor: fade(colors.primary, 0.6),
        },
      ]}
    >
      <View
        style={[
          styles.dropSaid,
          { backgroundColor: fade(colors.popover, 0.95), borderColor: colors.border },
        ]}
      >
        <Text size="xs" tone="popoverForeground" weight="500">
          Drop to upload
        </Text>
      </View>
    </View>
  );
}

/** The cursors of a desktop have the names of CSS, of which React Native's types know two. */
export const cursorOf = (cursor: string) => ({ cursor }) as unknown as ViewStyle;

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  picture: { position: "absolute" },
  drop: {
    alignItems: "center",
    borderRadius: 8,
    borderStyle: "dashed",
    borderWidth: 2,
    bottom: 8,
    left: 8,
    paddingTop: 16,
    position: "absolute",
    right: 8,
    top: 8,
  },
  dropSaid: {
    borderRadius: 12,
    borderWidth: 1,
    boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1)",
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
});
