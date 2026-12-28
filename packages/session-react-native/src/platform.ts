import type { ClipboardForm, Platform } from "@aperture-browser/session-client";
import type { ComponentType } from "react";
import { Dimensions, Platform as System, type StyleProp, type ViewStyle } from "react-native";

/** What shows a stream, as `RTCView` of `react-native-webrtc` does. */
export interface VideoViewProps {
  readonly streamURL?: string | undefined;
  readonly objectFit?: "contain" | "cover" | undefined;
  readonly style?: StyleProp<ViewStyle>;
}

/**
 * What the app has of native modules: this package brings none, as phones and desktops
 * have others.
 */
export interface NativeParts {
  /**
   * `react-native-webrtc` on phones, `@aperture-browser/gpui-webrtc` on desktops that
   * `react-native-gpui` draws.
   */
  readonly webrtc: {
    readonly RTCPeerConnection: new () => object;
    // oxlint-disable-next-line typescript/no-explicit-any -- Each library has tracks of its own type.
    readonly MediaStream: new (tracks: any[]) => { readonly toURL: () => string };
    readonly RTCView: ComponentType<VideoViewProps>;
  };
  /** As `@react-native-clipboard/clipboard` has it. Without one nothing is copied or pasted. */
  readonly clipboard?:
    | {
        readonly getString: () => Promise<string>;
        readonly setString: (text: string) => void;
      }
    | undefined;
  /** Whether this is a phone; by the system and the size of its screen when left out. */
  readonly phone?: boolean | undefined;
}

export interface NativePlatform extends Platform {
  readonly VideoView: ComponentType<VideoViewProps>;
}

/** A finger is what points here, and a keyboard comes up on the screen. */
export const TOUCHED = System.OS === "ios" || System.OS === "android";

/** The widest the shorter side of a phone's screen is. */
const PHONE_WITHIN = 600;

const onPhone = () => {
  const { width, height } = Dimensions.get("screen");
  return TOUCHED && Math.min(width, height) <= PHONE_WITHIN;
};

const TEXT = "text/plain";

/** Puts together what a session's client needs of the app. Made once, outside of components. */
export const nativePlatform = ({ webrtc, clipboard, phone }: NativeParts): NativePlatform => ({
  // The client uses of these what they have in common with a browser's.
  RTCPeerConnection: webrtc.RTCPeerConnection as unknown as Platform["RTCPeerConnection"],
  MediaStream: webrtc.MediaStream as unknown as Platform["MediaStream"],
  VideoView: webrtc.RTCView,
  phone: phone ?? onPhone(),
  clipboard: clipboard && {
    write: async (forms) => {
      const text = forms.find((form) => form.type === TEXT);
      if (text === undefined) {
        return false;
      }
      clipboard.setString(new TextDecoder().decode(text.data));
      return true;
    },
    read: async (): Promise<ClipboardForm[]> => {
      const text = await clipboard.getString();
      return text === "" ? [] : [{ type: TEXT, data: new TextEncoder().encode(text) }];
    },
  },
});

/** The address a stream is shown by, which only the library that brought it knows. */
export const urlOf = (stream: MediaStream | undefined) =>
  (stream as unknown as { readonly toURL: () => string } | undefined)?.toURL();
