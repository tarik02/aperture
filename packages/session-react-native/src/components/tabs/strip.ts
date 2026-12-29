export const LEAD = 4;
const GAP = 2;
const WIDEST = 208;
const NARROWEST = 112;

export interface StripPlaces {
  readonly width: number;
  readonly step: number;
  readonly taken: number;
  readonly leftOf: (index: number) => number;
  readonly indexAt: (left: number) => number;
}

export const placesIn = (room: number, count: number): StripPlaces => {
  const widest = Math.min(WIDEST, room * 0.38);
  const shared = (room - 2 * LEAD + GAP) / Math.max(count, 1) - GAP;
  const width = Math.floor(Math.max(NARROWEST, Math.min(widest, shared)));
  const step = width + GAP;
  return {
    width,
    step,
    taken: 2 * LEAD + count * step - GAP,
    leftOf: (index) => LEAD + index * step,
    indexAt: (left) => Math.min(Math.max(Math.round((left - LEAD) / step), 0), count - 1),
  };
};

export const moved = <One>(all: readonly One[], one: One, to: number): readonly One[] => {
  const without = all.filter((other) => other !== one);
  return [...without.slice(0, to), one, ...without.slice(to)];
};
