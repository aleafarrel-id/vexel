import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChangePasswordRequest,
  DeleteAccountRequest,
  LoginRequest,
  PublicUser,
  RegisterRequest,
  ResetPasswordRequest,
  SetupRequest,
  UpdateProfileRequest,
} from "@vexel/shared/core";
import { useAuthStore } from "../../stores/auth.store";
import { useDownloadStore } from "../../stores/download.store";
import { useUploadStore } from "../../stores/upload.store";
import { apiClient, parseApiError } from "../api-client";
import { systemKeys } from "./system.queries";

let sessionCleanupEpoch = 0;

export function cleanupSessionCaches(): void {
  const epoch = ++sessionCleanupEpoch;
  // Clear client transfer stores synchronously so a fast account switch never shows stale tasks
  useUploadStore.getState().clearAll();
  useDownloadStore.getState().clearAll();

  void import("../../features/drive/uploads/upload-engine")
    .then((mod) => {
      if (sessionCleanupEpoch === epoch) mod.resetAllUploadTasks();
    })
    .catch(() => undefined);
  void import("../../features/drive/downloads/download-engine")
    .then((mod) => {
      if (sessionCleanupEpoch === epoch) mod.resetAllDownloadTasks();
    })
    .catch(() => undefined);
  void import("../../features/preview/client-thumbnail")
    .then((mod) => {
      if (sessionCleanupEpoch === epoch) mod.clearClientThumbnailCache();
    })
    .catch(() => undefined);
}

export const authKeys = {
  all: ["auth"] as const,
  me: () => [...authKeys.all, "me"] as const,
};

interface AuthUserResponse {
  readonly user: PublicUser;
}

async function fetchMe(): Promise<PublicUser | null> {
  const res = await apiClient.api.auth.me.$get();
  // RPC types only the success status; a signed-out session is still 401 at runtime.
  const status: number = res.status;
  if (status === 401) {
    useAuthStore.getState().setUser(null);
    return null;
  }
  if (!res.ok) {
    throw await parseApiError(res, "Unable to verify your session.");
  }
  const data = (await res.json()) as AuthUserResponse;
  useAuthStore.getState().setUser(data.user);
  return data.user;
}

export const meQueryOptions = queryOptions({
  queryKey: authKeys.me(),
  queryFn: fetchMe,
  staleTime: 30_000,
  retry: false,
});

export function useMe() {
  return useQuery(meQueryOptions);
}

function clearPrivateQueries(queryClient: ReturnType<typeof useQueryClient>): void {
  queryClient.removeQueries({
    predicate: (query) => query.queryKey[0] !== "system" || query.queryKey[1] !== "status",
  });
}

export function useLogin() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (payload: LoginRequest): Promise<PublicUser> => {
      const res = await apiClient.api.auth.login.$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Invalid email or password.");
      }
      const data = (await res.json()) as AuthUserResponse;
      return data.user;
    },
    onSuccess: (user) => {
      cleanupSessionCaches();
      clearPrivateQueries(queryClient);
      setUser(user);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), user);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (): Promise<void> => {
      const res = await apiClient.api.auth.logout.$post();
      const status: number = res.status;
      if (!res.ok && status !== 401) {
        throw await parseApiError(res, "Could not sign out cleanly.");
      }
    },
    onSettled: () => {
      cleanupSessionCaches();
      setUser(null);
      void queryClient.cancelQueries();
      clearPrivateQueries(queryClient);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), null);
    },
  });
}

export function useRegister() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (payload: RegisterRequest): Promise<PublicUser> => {
      const res = await apiClient.api.auth.register.$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create your account.");
      }
      const data = (await res.json()) as AuthUserResponse;
      return data.user;
    },
    onSuccess: (user) => {
      cleanupSessionCaches();
      clearPrivateQueries(queryClient);
      setUser(user);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), user);
    },
  });
}

export function useSetup() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (payload: SetupRequest): Promise<PublicUser> => {
      const res = await apiClient.api.setup.$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to complete workspace setup.");
      }
      const data = (await res.json()) as AuthUserResponse;
      return data.user;
    },
    onSuccess: async (user) => {
      setUser(user);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), user);
      queryClient.setQueryData<{
        needsSetup: boolean;
        instanceName: string;
        registrationMode: "OPEN" | "INVITE_ONLY" | "CLOSED";
        maxUploadSizeBytes: number;
      }>(systemKeys.status(), (prev) => (prev ? { ...prev, needsSetup: false } : prev));
      await queryClient.invalidateQueries({ queryKey: systemKeys.status() });
    },
  });
}

export function useResetPassword() {
  return useMutation({
    mutationFn: async (payload: ResetPasswordRequest): Promise<void> => {
      const res = await apiClient.api.auth["reset-password"].$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "That reset link is invalid or has expired.");
      }
    },
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (payload: UpdateProfileRequest): Promise<PublicUser> => {
      const res = await apiClient.api.auth.profile.$patch({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to update your profile.");
      }
      const data = (await res.json()) as AuthUserResponse;
      return data.user;
    },
    onMutate: async (payload) => {
      await queryClient.cancelQueries({ queryKey: authKeys.me() });
      const prevQueryUser = queryClient.getQueryData<PublicUser | null>(authKeys.me());
      const prevStoreUser = useAuthStore.getState().user;
      const trimmedName = payload.name.trim();

      if (trimmedName) {
        if (prevQueryUser) {
          const nextQueryUser: PublicUser = {
            ...prevQueryUser,
            name: trimmedName,
          };
          queryClient.setQueryData<PublicUser | null>(authKeys.me(), nextQueryUser);
        }
        if (prevStoreUser) {
          setUser({ ...prevStoreUser, name: trimmedName });
        }
      }

      return { prevQueryUser, prevStoreUser };
    },
    onError: (_err, _payload, context) => {
      if (!context) return;
      if (context.prevQueryUser !== undefined) {
        queryClient.setQueryData<PublicUser | null>(authKeys.me(), context.prevQueryUser);
      }
      setUser(context.prevStoreUser);
    },
    onSuccess: (user) => {
      setUser(user);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), user);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: authKeys.me() });
    },
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: async (payload: ChangePasswordRequest): Promise<void> => {
      const res = await apiClient.api.auth["change-password"].$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to update your password.");
      }
    },
  });
}

export function useDeleteOwnAccount() {
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  return useMutation({
    mutationFn: async (payload: DeleteAccountRequest): Promise<void> => {
      const res = await apiClient.api.auth.me.$delete({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to delete your account.");
      }
    },
    onSuccess: () => {
      cleanupSessionCaches();
      setUser(null);
      void queryClient.cancelQueries();
      clearPrivateQueries(queryClient);
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), null);
    },
  });
}
