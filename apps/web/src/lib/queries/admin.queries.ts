import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminInviteDto,
  AdminOverviewDto,
  AdminSettingsDto,
  AdminUserDto,
  CreateInviteRequest,
  CreateInviteResponseDto,
  ResetLinkResponseDto,
  UpdateAdminSettingsRequest,
  UpdateAdminUserRequest,
} from "@vexel/shared";
import { apiClient, parseApiError } from "../api-client";
import { authKeys } from "./auth.queries";
import { systemKeys } from "./system.queries";

export const adminKeys = {
  all: ["admin"] as const,
  overview: () => [...adminKeys.all, "overview"] as const,
  settings: () => [...adminKeys.all, "settings"] as const,
  users: (params: { readonly q?: string; readonly limit?: number; readonly offset?: number }) =>
    [...adminKeys.all, "users", params] as const,
  invites: () => [...adminKeys.all, "invites"] as const,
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
    onSuccess: async (settings) => {
      queryClient.setQueryData(adminKeys.settings(), settings);
      await Promise.all([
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
    onSuccess: async () => {
      await Promise.all([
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
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: adminKeys.invites() });
    },
  });
}
