import { Engine } from "@aperture-browser/control-api";

export const ENGINE_NAME: Record<Engine, string> = {
  chromium: "Chromium",
  firefox: "Firefox",
  webkit: "WebKitGTK",
};

export const ENGINES = Engine.literals.map((value) => ({ value, label: ENGINE_NAME[value] }));

export type SessionStart = {
  readonly engine: Engine;
  readonly snapshotId?: string;
};
