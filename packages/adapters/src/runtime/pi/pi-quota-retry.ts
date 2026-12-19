import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeRunError } from "@rakazo/core";
import { deliverFinishedShells } from "../../computers/sandbox/shell-command-stream.js";
import { CUT_REPLY_CONTINUATION_PROMPT } from "../../runs/assembly/continuation.prompt.js";
import type { TurnCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import { serializeTurnCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";

export async function quotaRetry(
  host: ToolHost,
  signal: AbortSignal,
  last: Message | undefined,
  providerFailures: WeakMap<AssistantMessage["content"], boolean>,
  lastAssistantText: string,
  saved: TurnCheckpoint | undefined,
  turnCheckpointAt: (id: string) => TurnCheckpoint,
) {
  if (
    host.request.allowQuotaWait &&
    !signal.aborted &&
    !host.pausePending &&
    last?.role === "assistant" &&
    last.stopReason === "error" &&
    providerFailures.has(last.content) &&
    last.errorMessage
  ) {
    const { kind, resetAt: retryAt, status } = normalizeRunError(last.errorMessage);
    if (
      kind === "spending" &&
      status === 429 &&
      retryAt &&
      // Longer delays overflow the run starter timer and fire immediately.
      retryAt - Date.now() <= 2_147_483_647
    ) {
      const checkpoint = turnCheckpointAt("");
      // Resolve the current bot selection on resume, even after a backup failed.
      delete checkpoint.backupModel;
      delete checkpoint.computerMode;
      // Never replay incomplete tool calls from the failed response.
      checkpoint.messages.pop();
      const partial = lastAssistantText.trim() ? { text: lastAssistantText } : undefined;
      // Replace the previous join only when the same reply was interrupted again.
      const note = checkpoint.messages.at(-1);
      if (
        partial &&
        saved?.quotaContinuation &&
        note?.role === "user" &&
        note.content === CUT_REPLY_CONTINUATION_PROMPT &&
        checkpoint.messages.at(-2)?.role === "assistant" &&
        partial.text.startsWith(saved.quotaContinuation.text)
      ) {
        checkpoint.messages.splice(-2);
      }
      await deliverFinishedShells(
        (content) => {
          checkpoint.messages.push({ role: "user", content, timestamp: Date.now() });
        },
        host.pendingShells,
        { toolResults: [] },
        signal,
      );
      if (partial) {
        checkpoint.quotaContinuation = partial;
        checkpoint.messages.push(
          {
            ...last,
            stopReason: "stop",
            errorMessage: undefined,
            content: [{ type: "text", text: partial.text }],
          },
          { role: "user", content: CUT_REPLY_CONTINUATION_PROMPT, timestamp: Date.now() },
        );
      }

      return { checkpoint: serializeTurnCheckpoint(checkpoint), retryAt };
    }
  }
  return undefined;
}
