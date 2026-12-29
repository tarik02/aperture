import * as Schema from "effect/Schema";
import type { EditRecording, RecordingOptions } from "@aperture-browser/session-client";
import { useStored } from "@aperture-browser/ui/hooks/use-stored";

const SETTINGS_KEY = "aperture.session.recording";

/** How an edit is made, as the workbench offers it. */
export interface EditSettings {
  readonly capture: "continuous" | "bursts";
  readonly idle: "keep" | "cut" | "speed";
  readonly ripple: boolean;
  readonly fps: 30 | 60;
}

/** What a recording is started and stopped with, as this browser remembers it. */
export interface RecordingSettings extends EditSettings {
  /** A new recording goes on with whichever tab automation acts on. */
  readonly follow: boolean;
}

const DEFAULT_SETTINGS: RecordingSettings = {
  follow: false,
  capture: "continuous",
  idle: "keep",
  ripple: false,
  fps: 60,
};

/** One of the choices a setting has, with what it means. */
interface Choice<Value> {
  readonly value: Value;
  /** What the setting is said to be at. */
  readonly label: string;
  /** What the choice is called, where that is more than the label. */
  readonly title?: string;
  readonly detail: string;
}

export const CAPTURES: readonly Choice<EditSettings["capture"]>[] = [
  {
    value: "continuous",
    label: "Continuous",
    detail: "Keep the tab from start to stop, with what is done by hand.",
  },
  {
    value: "bursts",
    label: "Bursts",
    title: "Automation bursts",
    detail:
      "Keep only the stretches around what automation did. Clicking or typing here starts none.",
  },
];

export const IDLES: readonly Choice<EditSettings["idle"]>[] = [
  { value: "keep", label: "Keep", detail: "Leave pauses as long as they were." },
  { value: "cut", label: "Cut", detail: "Leave out the stretches in which nothing happens." },
  { value: "speed", label: "Speed up", detail: "Play those stretches faster." },
];

export const EDIT_RATES: readonly EditSettings["fps"][] = [30, 60];

/** What a setting is at, by the choice it has. */
export const choiceLabel = <Value>(choices: readonly Choice<Value>[], value: Value) =>
  choices.find((one) => one.value === value)?.label ?? "";

const RecordingSettingsSchema = Schema.Struct({
  follow: Schema.Boolean,
  capture: Schema.Literals(["continuous", "bursts"]),
  idle: Schema.Literals(["keep", "cut", "speed"]),
  ripple: Schema.Boolean,
  fps: Schema.Literals([30, 60]),
});

const isSettings: (value: unknown) => value is RecordingSettings =
  Schema.is(RecordingSettingsSchema);

export function useRecordingSettings() {
  return useStored(SETTINGS_KEY, DEFAULT_SETTINGS, isSettings);
}

/** What the session is asked for an edit made as `settings` say. */
export function editOptions(settings: EditSettings): EditRecording {
  const bursts = settings.capture === "bursts";
  return {
    capture: settings.capture,
    // Bursts keep only what happens, so there are no quiet stretches to shorten.
    idle: bursts || settings.idle === "keep" ? null : settings.idle,
    ripple: settings.ripple,
    fps: settings.fps,
  };
}

/** What the workbench offers of the options an edit was made with. */
export function editSettings(options: RecordingOptions | undefined): EditSettings {
  if (options === undefined) {
    return DEFAULT_SETTINGS;
  }
  return {
    capture: options.capture,
    idle: options.idle ?? "keep",
    ripple: options.ripple,
    fps: options.fps > 30 ? 60 : 30,
  };
}
