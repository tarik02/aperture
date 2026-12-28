import type { CodegenTypes, TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export type StateChange = Readonly<{
  peer: CodegenTypes.Int32;
  state: string;
}>;

export type TrackArrival = Readonly<{
  peer: CodegenTypes.Int32;
  id: string;
  kind: string;
}>;

export type ChannelChange = Readonly<{
  peer: CodegenTypes.Int32;
  channel: CodegenTypes.Int32;
  state: string;
}>;

/** Connections and their channels go by numbers that JavaScript gives them. */
export interface Spec extends TurboModule {
  open(peer: CodegenTypes.Int32): boolean;
  receive(peer: CodegenTypes.Int32, kind: string): boolean;
  openChannel(
    peer: CodegenTypes.Int32,
    channel: CodegenTypes.Int32,
    label: string,
    ordered: boolean,
    maxRetransmits: CodegenTypes.Int32 | null,
  ): boolean;
  send(peer: CodegenTypes.Int32, channel: CodegenTypes.Int32, data: ArrayBuffer): void;
  offer(peer: CodegenTypes.Int32): Promise<string>;
  setLocal(peer: CodegenTypes.Int32, type: string, sdp: string): Promise<void>;
  setRemote(peer: CodegenTypes.Int32, type: string, sdp: string): Promise<void>;
  setEnabled(peer: CodegenTypes.Int32, track: string, enabled: boolean): void;
  close(peer: CodegenTypes.Int32): void;

  readonly onState: CodegenTypes.EventEmitter<StateChange>;
  readonly onTrack: CodegenTypes.EventEmitter<TrackArrival>;
  readonly onChannel: CodegenTypes.EventEmitter<ChannelChange>;
}

export default TurboModuleRegistry.getEnforcing<Spec>("GpuiWebrtc");
