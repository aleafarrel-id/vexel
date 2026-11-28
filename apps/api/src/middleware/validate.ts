import type { Context } from "hono";
import type { z } from "zod";

export function zodHook(result: { success: boolean; error?: z.ZodError }, c: Context) {
  if (!result.success && result.error) {
    const firstIssue = result.error.issues[0];
    return c.json(
      {
        error: {
          code: "VALIDATION_ERROR" as const,
          message: firstIssue?.message ?? "Invalid request parameters.",
          details: {
            fieldErrors: result.error.flatten().fieldErrors,
          },
        },
      },
      400,
    );
  }
  return undefined;
}
