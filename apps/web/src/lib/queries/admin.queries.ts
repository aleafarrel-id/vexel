import { type QueryKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminBackupEntryDto,
  AdminBackupsListResponse,
  AdminInviteDto,
  AdminOverviewDto,
  AdminSettingsDto,
  AdminUserDto,
  CreateInviteRequest,
  CreateInviteResponseDto,
  DeleteAdminUserRequest,
  PublicUser,
  ResetLinkResponseDto,
  RestoreAdminBackupResponse,
  SystemStatus,
  SystemStorageStatus,
  UpdateAdminSettingsRequest,
  UpdateAdminUserRequest,
} from "@vexel/shared/core";
import { useAuthStore } from "../../stores/auth.store";
import { apiClient, parseApiError } from "../api-client";
import { authKeys } from "./auth.queries";
import { systemKeys } from "./system.queries";

export const adminKeys = {
  all: ["admin"] as const,
  overview: () => [...adminKeys.all, "overview"] as const,
  settings: () => [...adminKeys.all, "settings"] as const,
  usersRoot: () => [...adminKeys.all, "users"] as const,
  users: (params: { readonly q?: string; readonly limit?: number; readonly offset?: number }) =>
    [...adminKeys.all, "users", params] as const,
  invites: () => [...adminKeys.all, "invites"] as const,
  backups: () => [...adminKeys.all, "backups"] as const,
};

interface AdminUsersResponse {
  readonly users: AdminUserDto[];
  readonly total: number;
}

export function useAdminOverview(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.overview(),
    queryFn: async (): Promise<AdminOverviewDto> => {
      const res = await apiClient.api.admin.overview.$get();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load workspace overview.");
      }
      return (await res.json()) as AdminOverviewDto;
    },
    enabled,
    staleTime: 15_000,
  });
}

export function useAdminSettings(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.settings(),
    queryFn: async (): Promise<AdminSettingsDto> => {
      const res = await apiClient.api.admin.settings.$get();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load workspace settings.");
      }
      const data = (await res.json()) as { readonly settings: AdminSettingsDto };
      return data.settings;
    },
    enabled,
    staleTime: 15_000,
  });
}

export function useUpdateAdminSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateAdminSettingsRequest): Promise<AdminSettingsDto> => {
      const res = await apiClient.api.admin.settings.$patch({ json: input });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to save workspace settings.");
      }
      const data = (await res.json()) as { readonly settings: AdminSettingsDto };
      return data.settings;
    },
    onMutate: async (input) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: adminKeys.settings() }),
        queryClient.cancelQueries({ queryKey: adminKeys.overview() }),
        queryClient.cancelQueries({ queryKey: systemKeys.status() }),
        queryClient.cancelQueries({ queryKey: systemKeys.storage() }),
      ]);

      const prevSettings = queryClient.getQueryData<AdminSettingsDto>(adminKeys.settings());
      const prevOverview = queryClient.getQueryData<AdminOverviewDto>(adminKeys.overview());
      const prevStatus = queryClient.getQueryData<SystemStatus>(systemKeys.status());
      const prevStorage = queryClient.getQueryData<SystemStorageStatus>(systemKeys.storage());

      if (prevSettings) {
        queryClient.setQueryData<AdminSettingsDto>(adminKeys.settings(), {
          ...prevSettings,
          ...(input.instanceName !== undefined ? { instanceName: input.instanceName } : {}),
          ...(input.registrationMode !== undefined
            ? { registrationMode: input.registrationMode }
            : {}),
          ...(input.defaultQuotaBytes !== undefined
            ? { defaultQuotaBytes: input.defaultQuotaBytes }
            : {}),
          ...(input.maxFileSizeBytes !== undefined
            ? { maxFileSizeBytes: input.maxFileSizeBytes }
            : {}),
          ...(input.storagePlanBytes !== undefined
            ? { storagePlanBytes: input.storagePlanBytes }
            : {}),
          ...(input.archiveMaxExtractBytes !== undefined
            ? { archiveMaxExtractBytes: input.archiveMaxExtractBytes }
            : {}),
          ...(input.archiveRarEnabled !== undefined
            ? { archiveRarEnabled: input.archiveRarEnabled }
            : {}),
          ...(input.archiveRarMaxBytes !== undefined
            ? { archiveRarMaxBytes: input.archiveRarMaxBytes }
            : {}),
        });
      }

      if (prevStatus) {
        queryClient.setQueryData<SystemStatus>(systemKeys.status(), {
          ...prevStatus,
          ...(input.instanceName !== undefined ? { instanceName: input.instanceName } : {}),
          ...(input.registrationMode !== undefined
            ? { registrationMode: input.registrationMode }
            : {}),
          ...(input.maxFileSizeBytes !== undefined
            ? { maxUploadSizeBytes: input.maxFileSizeBytes }
            : {}),
        });
      }

      if (prevStorage && input.storagePlanBytes !== undefined) {
        queryClient.setQueryData<SystemStorageStatus>(systemKeys.storage(), {
          ...prevStorage,
          planCapacityBytes: input.storagePlanBytes > 0 ? input.storagePlanBytes : null,
        });
      }

      if (prevOverview && input.storagePlanBytes !== undefined) {
        queryClient.setQueryData<AdminOverviewDto>(adminKeys.overview(), {
          ...prevOverview,
          storagePlanBytes: input.storagePlanBytes,
        });
      }

      return { prevSettings, prevOverview, prevStatus, prevStorage };
    },
    onError: (_err, _input, context) => {
      if (!context) return;
      if (context.prevSettings !== undefined) {
        queryClient.setQueryData(adminKeys.settings(), context.prevSettings);
      }
      if (context.prevOverview !== undefined) {
        queryClient.setQueryData(adminKeys.overview(), context.prevOverview);
      }
      if (context.prevStatus !== undefined) {
        queryClient.setQueryData(systemKeys.status(), context.prevStatus);
      }
      if (context.prevStorage !== undefined) {
        queryClient.setQueryData(systemKeys.storage(), context.prevStorage);
      }
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(adminKeys.settings(), settings);
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.settings() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.overview() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.status() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

export function useAdminUsers(
  params: { readonly q?: string; readonly limit?: number; readonly offset?: number },
  enabled: boolean,
) {
  return useQuery({
    queryKey: adminKeys.users(params),
    queryFn: async (): Promise<AdminUsersResponse> => {
      const res = await apiClient.api.admin.users.$get({
        query: {
          ...(params.q ? { q: params.q } : {}),
          ...(params.limit !== undefined ? { limit: String(params.limit) } : {}),
          ...(params.offset !== undefined ? { offset: String(params.offset) } : {}),
        },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load users.");
      }
      return (await res.json()) as AdminUsersResponse;
    },
    enabled,
    staleTime: 10_000,
  });
}

export function useUpdateAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly userId: string;
      readonly input: UpdateAdminUserRequest;
    }): Promise<AdminUserDto> => {
      const res = await apiClient.api.admin.users[":id"].$patch({
        param: { id: params.userId },
        json: params.input,
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to update user.");
      }
      const data = (await res.json()) as { readonly user: AdminUserDto };
      return data.user;
    },
    onMutate: async ({ userId, input }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: adminKeys.usersRoot() }),
        queryClient.cancelQueries({ queryKey: authKeys.me() }),
      ]);

      const prevUserLists = queryClient.getQueriesData<AdminUsersResponse>({
        queryKey: adminKeys.usersRoot(),
      });
      const prevMe = queryClient.getQueryData<PublicUser | null>(authKeys.me());
      const prevStoreUser = useAuthStore.getState().user;

      for (const [key, data] of prevUserLists) {
        if (!data) continue;
        let changed = false;
        const nextUsers = data.users.map((user) => {
          if (user.id !== userId) return user;
          changed = true;
          return {
            ...user,
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.storageQuota !== undefined ? { storageQuota: input.storageQuota } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          };
        });
        if (changed) {
          queryClient.setQueryData<AdminUsersResponse>(key, { ...data, users: nextUsers });
        }
      }

      if (prevMe && prevMe.id === userId) {
        const nextMe: PublicUser = {
          ...prevMe,
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.storageQuota !== undefined ? { storageQuota: input.storageQuota } : {}),
        };
        queryClient.setQueryData<PublicUser | null>(authKeys.me(), nextMe);
        if (prevStoreUser && prevStoreUser.id === userId) {
          useAuthStore.getState().setUser(nextMe);
        }
      }

      return {
        prevUserLists: prevUserLists as readonly (readonly [
          QueryKey,
          AdminUsersResponse | undefined,
        ])[],
        prevMe,
        prevStoreUser,
      };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
      for (const [key, data] of context.prevUserLists) {
        queryClient.setQueryData(key, data);
      }
      if (context.prevMe !== undefined) {
        queryClient.setQueryData<PublicUser | null>(authKeys.me(), context.prevMe);
      }
      useAuthStore.getState().setUser(context.prevStoreUser);
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
      ]);
    },
  });
}

export function useCreatePasswordResetLink() {
  return useMutation({
    mutationFn: async (userId: string): Promise<ResetLinkResponseDto> => {
      const res = await apiClient.api.admin.users[":id"]["reset-link"].$post({
        param: { id: userId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create password reset link.");
      }
      return (await res.json()) as ResetLinkResponseDto;
    },
  });
}

export function useAdminInvites(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.invites(),
    queryFn: async (): Promise<AdminInviteDto[]> => {
      const res = await apiClient.api.admin.invites.$get();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load invites.");
      }
      const data = (await res.json()) as { readonly invites: AdminInviteDto[] };
      return data.invites;
    },
    enabled,
    staleTime: 10_000,
  });
}

export function useCreateAdminInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateInviteRequest): Promise<CreateInviteResponseDto> => {
      const res = await apiClient.api.admin.invites.$post({ json: input });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create invite link.");
      }
      return (await res.json()) as CreateInviteResponseDto;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: adminKeys.invites() });
    },
  });
}

export function useDeleteAdminInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (inviteId: string): Promise<void> => {
      const res = await apiClient.api.admin.invites[":id"].$delete({
        param: { id: inviteId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to revoke invite.");
      }
    },
    onMutate: async (inviteId) => {
      await queryClient.cancelQueries({ queryKey: adminKeys.invites() });
      const prevInvites = queryClient.getQueryData<AdminInviteDto[]>(adminKeys.invites());
      if (prevInvites) {
        queryClient.setQueryData<AdminInviteDto[]>(
          adminKeys.invites(),
          prevInvites.filter((invite) => invite.id !== inviteId),
        );
      }
      return { prevInvites };
    },
    onError: (_err, _inviteId, context) => {
      if (context?.prevInvites !== undefined) {
        queryClient.setQueryData(adminKeys.invites(), context.prevInvites);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.invites() });
    },
  });
}

export function useDeleteAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      userId,
      input,
    }: {
      readonly userId: string;
      readonly input: DeleteAdminUserRequest;
    }): Promise<void> => {
      const res = await apiClient.api.admin.users[":id"].$delete({
        param: { id: userId },
        json: input,
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to delete user account.");
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.usersRoot() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.overview() }),
      ]);
    },
  });
}

// ---------------------------------------------------------------------------
// Admin Backups & Staged SQLite Restore
// ---------------------------------------------------------------------------

export function getAdminBackupDownloadUrl(name: string): string {
  return `/api/admin/backups/${encodeURIComponent(name)}`;
}

export function useAdminBackups(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.backups(),
    queryFn: async (): Promise<AdminBackupsListResponse> => {
      const res = await apiClient.api.admin.backups.$get();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load database backups.");
      }
      return (await res.json()) as AdminBackupsListResponse;
    },
    enabled,
    staleTime: 10_000,
  });
}

export function useCreateAdminBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<AdminBackupEntryDto> => {
      const res = await apiClient.api.admin.backups.$post();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create a database backup.");
      }
      const data = (await res.json()) as { readonly snapshot: AdminBackupEntryDto };
      return data.snapshot;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.backups() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.overview() }),
      ]);
    },
  });
}

export function useUploadAdminBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File): Promise<AdminBackupEntryDto> => {
      const res = await fetch("/api/admin/backups/upload", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/octet-stream",
        },
        body: file,
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to validate and upload this backup file.");
      }
      const data = (await res.json()) as { readonly snapshot: AdminBackupEntryDto };
      return data.snapshot;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: adminKeys.backups() });
    },
  });
}

export function useDeleteAdminBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string): Promise<void> => {
      const res = await apiClient.api.admin.backups[":name"].$delete({
        param: { name },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to delete this backup snapshot.");
      }
    },
    onMutate: async (name) => {
      await queryClient.cancelQueries({ queryKey: adminKeys.backups() });
      const prev = queryClient.getQueryData<AdminBackupsListResponse>(adminKeys.backups());
      if (prev?.mode === "sqlite") {
        const next: AdminBackupsListResponse = {
          mode: "sqlite",
          status: prev.status,
          snapshots: prev.snapshots.filter((s) => s.name !== name),
        };
        queryClient.setQueryData<AdminBackupsListResponse>(adminKeys.backups(), next);
      }
      return { prev };
    },
    onError: (_err, _name, context) => {
      if (context?.prev !== undefined) {
        queryClient.setQueryData(adminKeys.backups(), context.prev);
      }
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.backups() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.overview() }),
      ]);
    },
  });
}

export function useRestoreAdminBackup() {
  return useMutation({
    mutationFn: async ({
      name,
      currentPassword,
    }: {
      readonly name: string;
      readonly currentPassword: string;
    }): Promise<RestoreAdminBackupResponse> => {
      const res = await apiClient.api.admin.backups[":name"].restore.$post({
        param: { name },
        json: { currentPassword },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to schedule database restore.");
      }
      return (await res.json()) as RestoreAdminBackupResponse;
    },
  });
}
