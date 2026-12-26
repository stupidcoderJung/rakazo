import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { terminatingReplyText } from "../../approvals/approval-effect.js";
import { HISTORY_ASSISTANT, NO_USAGE } from "./pi-runtime-history.js";
import { savedScriptFailure } from "./tools/code-mode/code-mode.tool-definition.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";

export async function replayRoutineScript(
  host: ToolHost,
  prompt: string,
  tool: AgentTool,
  used: Set<string>,
  signal: AbortSignal,
) {
  const { request } = host;
  const script = request.routineScript;
  if (!script?.code) return;
  const args = { code: script.code, save: true };
  // Consume before dispatch. A model retry must never repeat a partially executed script.
  script.code = undefined;
  if (script.connectorTools) {
    host.foundConnectorTools ??= new Map();
    for (const [name, connectorId] of Object.entries(script.connectorTools)) {
      host.foundConnectorTools.set(name, connectorId);
    }
    script.connectorTools = undefined;
  }
  const id = `routine_${request.runId}`;
  used.add(id);
  // Keep connector data in a tool result, separate from the owner's instructions.
  const timestamp = Date.now();
  const messages: Message[] = [
    { role: "user", content: prompt, timestamp },
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: tool.name, arguments: { saved: true } }],
      ...HISTORY_ASSISTANT,
      usage: NO_USAGE,
      stopReason: "toolUse",
      timestamp,
    },
  ];
  host.scriptExecution = {
    id,
    start: messages,
    completed: [],
  };
  let result: AgentToolResult<unknown>;
  let failed = false;
  try {
    result = await tool.execute(id, args, signal);
  } catch {
    signal.throwIfAborted();
    failed = true;
    result = {
      content: [{ type: "text", text: savedScriptFailure }],
      details: undefined,
    };
  } finally {
    host.scriptExecution = undefined;
  }
  if (host.pausePending) return;
  signal.throwIfAborted();
  if (result.terminate) {
    return { terminated: true as const, reply: terminatingReplyText(result) };
  }
  messages.push({
    role: "toolResult",
    toolCallId: id,
    toolName: tool.name,
    content: result.content,
    isError: failed || result.isError === true,
    timestamp: Date.now(),
  });

  return { terminated: false as const, messages };
}
