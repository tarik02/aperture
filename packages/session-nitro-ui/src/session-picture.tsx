import { pictureBox, type Session, type Size } from "@aperture-browser/session-client";
import { type SharedViewProps, useViewSize, View } from "nitro-ui-renderer";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
} from "react";
import { useFieldKeyboard, useSnapshotOf, useVideo } from "./hooks.ts";
import { Device } from "./native/Device.nitro.ts";
import type { InputView } from "./native/InputView.nitro.ts";
import { Input, Video } from "./native-views.ts";
import { wireInput } from "./wire-input.ts";

export interface SessionPictureHandle {
  /** Brings up the keyboard, also for a page that takes keys without a field. */
  readonly showKeyboard: () => void;
}

export interface SessionPictureProps {
  readonly ref?: Ref<SessionPictureHandle> | undefined;
  readonly session: Session;
  /**
   * Has the watched tab take the size there is for it once that is this member's to say.
   * It does by default.
   */
  readonly fits?: boolean | undefined;
  /** The room there is for it; all that its parent has when left out. */
  readonly layout?: SharedViewProps["layout"];
  /** What only shows, laid on the picture and beneath what takes its input. */
  readonly marks?: ReactNode;
  /** Laid over the picture, such as the connection's state. */
  readonly children?: ReactNode;
}

const NOWHERE: Size = { width: 0, height: 0 };

const OVER_ALL = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;

/** All of the room, where only a rounding leaves some of it: it shows as a line. */
const reaching = (taken: number, room: number) => (taken > 0 && room - taken < 2 ? room : taken);

/**
 * The watched tab's picture and its input, by fingers, a mouse and keyboards. The picture is
 * shown at the tab's own size, and smaller where there is no room for that.
 */
export function SessionPicture({
  ref,
  session,
  fits = true,
  layout = { flex: 1 },
  marks,
  children,
}: SessionPictureProps) {
  const { typing, targets, selected, connection, features } = useSnapshotOf(session);
  const track = useVideo(session);
  const measured = useViewSize();
  const stage = measured.size ?? NOWHERE;
  const keys = useRef<InputView>(null);
  useImperativeHandle(ref, () => ({ showKeyboard: () => keys.current?.showKeyboard() }), []);

  const watched = targets.find(({ tab }) => tab === selected);
  const box = watched === undefined ? NOWHERE : pictureBox(stage, watched);
  const width = reaching(box.width, stage.width);
  const height = reaching(box.height, stage.height);
  const x = Math.floor((stage.width - width) / 2);
  const y = Math.floor((stage.height - height) / 2);

  useEffect(() => {
    if (stage.width > 0 && stage.height > 0) {
      session.setView({ stage, scale: Device.scale, picture: { x, y, width, height } });
    }
  }, [session, stage, x, y, width, height]);
  useEffect(() => () => session.setView(), [session]);

  const settled =
    fits &&
    connection.state === "open" &&
    watched !== undefined &&
    features.tabs.write &&
    stage.width > 0;
  useEffect(() => {
    if (settled) {
      // The tab may be someone's at work in it: its size waits for this member's turn.
      session.setViewport("fit", { whenFree: true });
    }
  }, [session, settled]);

  const gives = features.input.write;
  const lifted = useFieldKeyboard(keys, typing && gives);
  const onLifted = useEffectEvent(lifted);
  useEffect(() => {
    const view = keys.current;
    return view === null || !gives ? undefined : wireInput(view, session, () => onLifted());
  }, [session, gives]);

  return (
    <View ref={measured.ref} layout={{ ...layout, overflow: "hidden" }}>
      {track !== undefined && watched !== undefined ? (
        <Video track={track} layout={{ position: "absolute", left: x, top: y, width, height }} />
      ) : null}
      {marks}
      <Input ref={keys} layout={OVER_ALL} />
      {children}
    </View>
  );
}
