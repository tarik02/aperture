import type { ViewProps } from "react-native";
import NativeVideoView from "./GpuiVideoViewNativeComponent.ts";

export {
  type ConnectionState,
  type DataChannelInit,
  MediaStream,
  MediaStreamTrack,
  RTCDataChannel,
  RTCPeerConnection,
  type SessionDescription,
  type TrackEvent,
} from "./connection.ts";

export interface RTCViewProps extends ViewProps {
  /** What `MediaStream.toURL` gives. */
  readonly streamURL?: string | undefined;
  readonly objectFit?: "contain" | "cover" | undefined;
}

/** Shows the video of a stream. */
export function RTCView({ streamURL = "", objectFit = "cover", ...props }: RTCViewProps) {
  return <NativeVideoView {...props} track={streamURL} covers={objectFit === "cover"} />;
}
