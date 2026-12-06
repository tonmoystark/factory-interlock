import { inngest } from "./client";

type SendPayload = Parameters<typeof inngest.send>[0];

/**
 * Dispatches an event to Inngest without losing already-committed PostgreSQL
 * state if the local Inngest Dev Server has not been started yet.
 */
export async function safeInngestSend(
  payload: SendPayload
): Promise<{ dispatched: boolean; error?: string }> {
  try {
    await inngest.send(payload);
    return { dispatched: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[inngest] Failed to dispatch event: ${message}`);
    return { dispatched: false, error: message };
  }
}
