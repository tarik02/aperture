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
import { useSessionSnapshot, useVideoUrl } from "./hooks.ts";
import { type NativePlatform, TOUCHED } from "./platform.ts";
import { SessionKeys, type SessionKeysHandle } from "./session-keys.tsx";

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
  /** Laid over the picture, such as the connection's state. */
  readonly children?: ReactNode;
}

/** The buttons by `PointerEvent.button`. */
const BUTTONS: readonly PointerButton[] = ["left", "middle", "right", "back", "forward"];

/** The wheel, which React Native has no type for: only desktops tell of it. */
interface WheelEvent {
  readonly nativeEvent: {
    readonly offsetX: number;
    readonly offsetY: number;
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly isPinch: boolean;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
  };
}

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
  platform: { VideoView },
  fits = true,
  style,
  children,
}: SessionPictureProps) {
  const snapshot = useSessionSnapshot(session);
  const url = useVideoUrl(session);
  const [stage, setStage] = useState(NOWHERE);
  const keys = useRef<SessionKeysHandle>(null);
  useImperativeHandle(ref, () => ({ focus: () => keys.current?.focus() }), []);
  const { input } = session;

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

  // A field of the page that gets the focus is typed into, for which a phone has to bring
  // up its keyboard; it goes when the page has none any more.
  const gives = snapshot.features.input.write;
  const typing = useEffectEvent((isTyping: boolean) => {
    if (!TOUCHED || !gives) {
      return;
    }
    if (isTyping) {
      keys.current?.focus();
    } else {
      keys.current?.blur();
    }
  });
  useEffect(() => typing(snapshot.typing), [snapshot.typing]);

  const finger = (phase: FingerPhase) => (event: GestureResponderEvent) => {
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
    onPointerMove: ({ nativeEvent }: PointerEvent) =>
      input.move({ x: nativeEvent.offsetX, y: nativeEvent.offsetY }),
    onPointerLeave: input.leave,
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

  return (
    <View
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
      <View
        accessibilityLabel={watched?.title}
        style={[StyleSheet.absoluteFill, TOUCHED ? undefined : cursorOf(snapshot.cursor)]}
        {...(TOUCHED ? byFinger : byPointer)}
      />
      {gives ? <SessionKeys ref={keys} session={session} /> : null}
      {children}
    </View>
  );
}

/** The cursors of a desktop have the names of CSS, of which React Native's types know two. */
const cursorOf = (cursor: string) => ({ cursor }) as unknown as ViewStyle;

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  picture: { position: "absolute" },
});
