const LEAD = 4;
const GAP = 2;
const TRAIL = GAP + 4;
const WIDEST = 208;
const NARROWEST = 112;

export interface StripPlaces {
  readonly width: number;
  readonly taken: number;
  readonly leftOf: (index: number) => number;
  readonly indexAt: (left: number) => number;
}

/** All tabs are as wide as they would be on average, and as there is room for. */
export const placesIn = (
  room: number,
  windowWidth: number,
  natural: readonly number[],
): StripPlaces => {
  const count = natural.length;
  const widest = Math.min(WIDEST, windowWidth * 0.38);
  const bound = (width: number) => Math.max(Math.min(width, widest), NARROWEST);
  const asked = natural.reduce((sum, width) => sum + bound(width), 0) / Math.max(count, 1);
  const shared = (room - LEAD - TRAIL + GAP) / Math.max(count, 1) - GAP;
  const width = bound(Math.floor(Math.min(asked, shared)));
  const step = width + GAP;
  return {
    width,
    taken: LEAD + count * step - GAP + TRAIL,
    leftOf: (index) => LEAD + index * step,
    indexAt: (left) => Math.min(Math.max(Math.round((left - LEAD) / step), 0), count - 1),
  };
};

export const moved = <One>(all: readonly One[], one: One, to: number): readonly One[] => {
  const without = all.filter((other) => other !== one);
  return [...without.slice(0, to), one, ...without.slice(to)];
};
