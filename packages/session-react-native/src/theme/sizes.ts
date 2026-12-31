import { TOUCHED } from "../platform.ts";

export const SIZES = TOUCHED
  ? { titlebar: 40, tab: 39, toolbar: 44, button: 40, small: 40, row: 40, field: 16 }
  : { titlebar: 32, tab: 28, toolbar: 36, button: 28, small: 24, row: 28, field: 12 };
