import { useSurface } from "./surface.tsx";

export type Side = "bottom" | "left" | "right";

const WIDER_BY = 1.25;

/** Where a thumb reaches: the foot, or on a phone held on its side the edge away from the cutout. */
export function useThumbSide(): Side {
  const { room, edges } = useSurface();
  if (room.width < room.height * WIDER_BY) {
    return "bottom";
  }
  return edges.right > edges.left ? "left" : "right";
}
