import type { Platform } from "@aperture-browser/session-client";
import { type ChoiceStorage, rememberIn } from "@aperture-browser/workbench-core";
import type { ComponentType } from "react";
import { Dimensions, Platform as System, type StyleProp, type ViewStyle } from "react-native";
import { clipboardOf, type NativeClipboard } from "./clipboard.ts";
import type { NativeShortcuts } from "./edit-keys.ts";
import type { NativeFiles } from "./files.ts";
import type { NativePlayer } from "./player.ts";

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
  /** Without one nothing is copied or pasted. */
  readonly clipboard?: NativeClipboard | undefined;
  /** Without them files get in only where a desktop has them dropped, and none gets out. */
  readonly files?: NativeFiles | undefined;
  /** Without one recordings are listed and saved, and not played. */
  readonly player?: NativePlayer | undefined;
  /**
   * Keeps what is chosen in the menus, as `AsyncStorage` does. Without one it is kept for as
   * long as the app runs.
   */
  readonly storage?: ChoiceStorage | undefined;
  /**
   * For desktops: with them Command or Ctrl with A, C, X, V and Z are the page's while it has
   * the keyboard, and not the menu's of the app.
   */
  readonly shortcuts?: NativeShortcuts | undefined;
  /** Whether this is a phone; by the system and the size of its screen when left out. */
  readonly phone?: boolean | undefined;
}

export interface NativePlatform extends Platform {
  readonly VideoView: ComponentType<VideoViewProps>;
  readonly files: NativeFiles | undefined;
  readonly player: NativePlayer | undefined;
  readonly shortcuts: NativeShortcuts | undefined;
  /** Done once `storage` has told what it keeps; none without one. */
  readonly remembered: Promise<void> | undefined;
}

/** A finger is what points here, and a keyboard comes up on the screen. */
export const TOUCHED = System.OS === "ios" || System.OS === "android";

/** The widest the shorter side of a phone's screen is. */
const PHONE_WITHIN = 600;

const onPhone = () => {
  const { width, height } = Dimensions.get("screen");
  return TOUCHED && Math.min(width, height) <= PHONE_WITHIN;
};

/** Puts together what a session's client needs of the app. Made once, outside of components. */
export const nativePlatform = ({
  webrtc,
  clipboard,
  files,
  player,
  storage,
  shortcuts,
  phone,
}: NativeParts): NativePlatform => ({
  // The client uses of these what they have in common with a browser's.
  RTCPeerConnection: webrtc.RTCPeerConnection as unknown as Platform["RTCPeerConnection"],
  MediaStream: webrtc.MediaStream as unknown as Platform["MediaStream"],
  VideoView: webrtc.RTCView,
  phone: phone ?? onPhone(),
  clipboard: clipboard && clipboardOf(clipboard),
  files,
  player,
  shortcuts,
  remembered: storage && rememberIn(storage),
});

/** The address a stream is shown by, which only the library that brought it knows. */
export const urlOf = (stream: MediaStream | undefined) =>
  (stream as unknown as { readonly toURL: () => string } | undefined)?.toURL();
