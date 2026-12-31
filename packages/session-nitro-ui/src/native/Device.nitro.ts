import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/Device";

@iOS({ language: "swift", implementation: { className: "HybridDevice" } })
@Android({ language: "kotlin", implementation: { className: "HybridDevice" } })
export declare class Device extends HybridObject {
  /** Its screen is narrow, however it is held: a tablet's is not. */
  static readonly isPhone: boolean;
  /** How many of the screen's pixels there are to a point. */
  static readonly scale: number;
}
