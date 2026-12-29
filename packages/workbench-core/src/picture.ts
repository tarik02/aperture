import type {
  Picture,
  PictureWay,
  Size,
  VideoFormat,
  VideoQuality,
} from "@aperture-browser/session-client";

export const PICTURE_WAYS: readonly {
  readonly way: PictureWay;
  readonly label: string;
  readonly detail: string;
}[] = [
  { way: "video", label: "WebRTC", detail: "Video on a connection of its own." },
  { way: "frames", label: "Frames", detail: "The same video on the session socket." },
  { way: "tiles", label: "Tiles", detail: "Lossless parts of the picture as they change." },
];

export const VIDEO_FORMATS: Readonly<Record<VideoFormat, string>> = {
  h264: "H.264",
  "full-chroma": "H.264 4:4:4",
  h265: "H.265",
  vp9: "VP9",
  "vp9-full-chroma": "VP9 4:4:4",
  av1: "AV1",
};

export const VIDEO_QUALITIES: Readonly<Record<VideoQuality, string>> = {
  low: "Low",
  medium: "Medium",
  full: "Full",
};

export const FRAME_RATES: readonly number[] = [15, 30, 60];

export interface ViewportPreset extends Size {
  readonly label: string;
  readonly detail?: string;
}

export const VIEWPORTS: readonly ViewportPreset[] = [
  { width: 1280, height: 720, label: "1280 × 720" },
  { width: 1920, height: 1080, label: "1920 × 1080" },
  { width: 1440, height: 900, label: "1440 × 900" },
  { width: 1024, height: 768, label: "1024 × 768" },
  { width: 768, height: 1024, label: "768 × 1024", detail: "Tablet" },
  { width: 390, height: 844, label: "390 × 844", detail: "Phone" },
];

export const SCALES: readonly number[] = [1, 1.25, 1.5, 2, 3];

const VIEWPORT_LIMITS = { min: 100, max: 8192 };

/** What the session says it sends, in a line. */
export function pictureStatus(picture: Picture): string {
  const way = PICTURE_WAYS.find((one) => one.way === picture.way)?.label ?? picture.way;
  if (picture.way === "tiles") {
    return way;
  }
  if (picture.way === "video" && picture.rtc !== undefined && picture.rtc !== "connected") {
    return `${way} · ${picture.rtc}`;
  }
  const { status } = picture;
  if (status === undefined) {
    return way;
  }
  const parts = [
    way,
    status.format === undefined ? undefined : VIDEO_FORMATS[status.format],
    status.quality === undefined ? undefined : VIDEO_QUALITIES[status.quality].toLowerCase(),
    `${status.fps} fps`,
  ];
  return parts.filter((part) => part !== undefined).join(" · ");
}

/** What each setting of the picture is at, as its menu says it. */
export interface PictureShown {
  readonly way: string;
  readonly format: string;
  readonly quality: string;
  readonly fps: string;
  /** The picture is video, which has a codec, a quality and a rate to choose. */
  readonly encoded: boolean;
}

// A choice left to the session shows what the session chose.
const chosen = (set: string | undefined, told: string | undefined) =>
  set ?? (told === undefined ? "Auto" : `Auto · ${told}`);

export function pictureShown({ way: at, settings, status }: Picture): PictureShown {
  const way = PICTURE_WAYS.find((one) => one.way === at)?.label ?? at;
  if (at === "tiles") {
    return { way, format: "None", quality: "Lossless", fps: "As it changes", encoded: false };
  }
  const format = (one: VideoFormat | undefined) => one && VIDEO_FORMATS[one];
  const quality = (one: VideoQuality | undefined) => one && VIDEO_QUALITIES[one];
  const rate = (one: number | undefined) => (one === undefined ? undefined : `${one} fps`);
  return {
    way,
    format: chosen(format(settings.format), format(status?.format)),
    quality: chosen(quality(settings.quality), quality(status?.quality)),
    fps: chosen(rate(settings.fps), rate(status?.fps)),
    encoded: true,
  };
}

/** The size that is typed, within what a target may have; none while one side is missing. */
export function parseSize(width: string, height: string): Size | undefined {
  if (width === "" || height === "") {
    return undefined;
  }
  const clamp = (side: number) =>
    Math.min(Math.max(Math.round(side), VIEWPORT_LIMITS.min), VIEWPORT_LIMITS.max);
  return { width: clamp(Number(width)), height: clamp(Number(height)) };
}

/** What a size is told by among others. */
export const sizeId = (size: Size) => `${size.width}x${size.height}`;

export const formatScale = (scale: number) => String(Math.round(scale * 100) / 100);
