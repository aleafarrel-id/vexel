import type { AppType } from "@vexel/api/src/app";
import { hc } from "hono/client";

export const apiClient = hc<AppType>("/", {
  init: {
    credentials: "include",
  },
});
