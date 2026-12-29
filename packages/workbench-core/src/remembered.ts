import { type ChoiceStorage, recallChoices } from "@aperture-browser/ui/hooks/use-stored";
import { FIT_KEY } from "./hooks/use-fit.ts";
import { POINTERS_KEY } from "./hooks/use-pointers.ts";
import { SETTINGS_KEY } from "./recording-settings.ts";

export type { ChoiceStorage };

export const rememberIn = (storage: ChoiceStorage): Promise<void> =>
  recallChoices(storage, [FIT_KEY, POINTERS_KEY, SETTINGS_KEY]);
