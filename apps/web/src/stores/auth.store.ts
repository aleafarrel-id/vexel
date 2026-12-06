import type { PublicUser } from "@vexel/shared/core";
import { create } from "zustand";

interface AuthState {
  readonly user: PublicUser | null;
  readonly setUser: (user: PublicUser | null) => void;
}

export const useAuthStore = create<AuthState>()((set) => ({
  user: null,
  setUser: (user) => set({ user }),
}));
