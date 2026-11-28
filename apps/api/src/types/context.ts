import type { SessionRow, UserRow } from "../db/schema/types";

export interface AppVariables {
  user: UserRow;
  session: SessionRow;
}

export interface HonoAppBindings {
  Variables: AppVariables;
}
