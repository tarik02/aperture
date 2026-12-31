import type { ViewProps } from "react-native";
import { codegenNativeComponent } from "react-native";

export interface NativeProps extends ViewProps {
  /** The id of the video track that is shown. */
  track?: string;
  /** Fills the view and leaves out what does not fit, rather than showing all of it. */
  covers?: boolean;
}

export default codegenNativeComponent<NativeProps>("GpuiVideoView", { interfaceOnly: true });
