import { afterAll } from "@effect/vitest";
import { close } from "./worker.ts";

afterAll(close, 30_000);
