import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";
import type { RefAttributes } from "react";
import { InputView } from "./native/InputView.nitro.ts";
import type { Track } from "./native/Track.nitro.ts";
import { VideoView } from "./native/VideoView.nitro.ts";

type ViewProps = Omit<SharedViewProps, "children">;

export interface VideoProps extends ViewProps {
  readonly track: Track | undefined;
}

export interface InputProps extends ViewProps, RefAttributes<InputView> {}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    ApertureInput: { view: InputView; props: InputProps };
    ApertureVideo: { view: VideoView; props: VideoProps };
  }
}

export const Video = registerView("ApertureVideo", () => new VideoView(), {
  ...viewPropsSetters,
  track: (view, track) => view.setTrack(track),
});

export const Input = registerView("ApertureInput", () => new InputView(), viewPropsSetters);
