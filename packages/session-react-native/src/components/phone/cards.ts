const GAP = 12;
const EDGE = 12;
const LEAST_WIDTH = 152;
const HEAD = 40;
const FOOT = 32;

export interface CardPlace {
  readonly x: number;
  readonly y: number;
}

export interface CardPlaces {
  readonly width: number;
  readonly pictureHeight: number;
  readonly height: number;
  /** Of all of them. */
  readonly taken: number;
  readonly placeOf: (index: number) => CardPlace;
  readonly indexAt: (place: CardPlace) => number;
  readonly isSeen: (index: number, scrolled: number, room: number) => boolean;
}

export const cardsIn = (room: number, count: number, isAside: boolean): CardPlaces => {
  const inner = room - 2 * EDGE;
  const columns = isAside ? 2 : Math.max(Math.floor((inner + GAP) / (LEAST_WIDTH + GAP)), 1);
  const width = Math.floor((inner - GAP * (columns - 1)) / columns);
  const pictureHeight = Math.round(isAside ? (width * 9) / 16 : (width * 3) / 4);
  const height = HEAD + pictureHeight + FOOT;
  const [across, down] = [width + GAP, height + GAP];
  const within = (at: number, last: number) => Math.min(Math.max(at, 0), last);
  const top = (index: number) => EDGE / 3 + Math.floor(index / columns) * down;
  return {
    width,
    pictureHeight,
    height,
    taken: top(Math.max(count - 1, 0)) + height,
    placeOf: (index) => ({ x: EDGE + (index % columns) * across, y: top(index) }),
    indexAt: ({ x, y }) =>
      within(
        Math.max(Math.round(y / down), 0) * columns +
          within(Math.round((x - EDGE) / across), columns - 1),
        count - 1,
      ),
    isSeen: (index, scrolled, seen) =>
      top(index) + height > scrolled && top(index) < scrolled + seen,
  };
};
