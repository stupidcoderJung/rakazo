import type { Message } from "@earendil-works/pi-ai";
import type { AgentSteeringMessage } from "@rakazo/adapter-kit";
import { getLogger } from "@rakazo/logging";
import {
  restoreTurnCheckpoint,
  withoutSavedToolEvidence,
} from "../../runs/turn/turn-checkpoint.js";
import { deferredToolsNameIndex } from "../../tools/builtin-tool-bridge.js";
import { deferredToolsSection, fallbackSystemPrompt } from "../runtime.prompt.js";
import { toHistory, withoutSteeringMessages } from "./pi-runtime-history.js";
import { thinkingLevelFor } from "./pi-runtime-models.js";
import type { PiSessionHandle, PiSessionRecorder } from "./pi-session.js";
import { turnSteering } from "./pi-steering.js";
import { checklistInstruction } from "./tools/checklist.tool-definition.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";
import { agentToolDefinitions, toAgentTools } from "./tools/pi-runtime-tools.js";
import { omitRunContent } from "./usage/pi-telemetry.js";

export async function preparePiTurn(
  host: ToolHost,
  sessionRecorder?: PiSessionRecorder,
  initialSteeringPromise?: Promise<AgentSteeringMessage[]>,
) {
  const { request, context } = host;
  const toolDefs = request.tools;
  const allTools = toAgentTools(toolDefs, host);
  const toolsByAgentName = agentToolDefinitions(toolDefs, request.botId);
  // Replayed calls to tools the model no longer has say so in their results.
  const offeredToolNames = new Set(allTools.map((tool) => tool.name));
  // Tools the run can call but does not list are reached through use_tool, and replay so.
  const deferredToolNames = new Set(
    [...toolsByAgentName.keys()].filter((name) => !offeredToolNames.has(name)),
  );

  const seenSteeringIds: string[] = [];
  const initialSteering = await (initialSteeringPromise ?? request.claimSteering?.([]) ?? []);
  const hasCurrentImages = Boolean(
    request.currentRunRequiresImageInput ||
      (request.currentTurnImages?.length && !request.currentTurnImageFileFallback) ||
      initialSteering.some((item) => item.images?.length && !item.imageFileFallback),
  );
  seenSteeringIds.push(...initialSteering.map((item) => item.id));
  // A computer-mode checkpoint was written by the computer model; keep its thinking.
  const restored = request.turnCheckpoint
    ? restoreTurnCheckpoint(request.turnCheckpoint, host.activeModel.model)
    : undefined;
  // The history messages this turn's transcript stands for: its prompt and its steering.
  // A steering continuation's source is also one of its steering messages.
  const turnMessageIds =
    request.sourceMessageId &&
    (!restored || restored.turnMessageIds?.[0] === request.sourceMessageId)
      ? new Set([
          request.sourceMessageId,
          ...(restored?.turnMessageIds ?? []),
          ...initialSteering.map((item) => item.messageId),
        ])
      : undefined;

  if (restored?.foundConnectorTools)
    host.foundConnectorTools = new Map(restored.foundConnectorTools);
  const history =
    restored?.messages ??
    toHistory(
      withoutSteeringMessages(request.history, initialSteering),
      request.prompt,
      request.sourceMessageId,
      offeredToolNames,
      deferredToolNames,
      request.visibleTurnCache,
      Boolean(request.onVisibleTurnCache || request.visibleTurnCache),
    );
  const representedHistoryIds = new Set(
    restored
      ? (restored.historyMessageIds ??
          history.flatMap((message) => {
            const id = (message as Message & { rakazoMessageId?: string }).rakazoMessageId;
            return id ? [id] : [];
          }))
      : [
          ...request.history.flatMap((message) => (message.id ? [message.id] : [])),
          ...(request.sourceMessageId ? [request.sourceMessageId] : []),
          ...initialSteering.map((item) => item.messageId),
        ],
  );
  const steering = turnSteering(request, initialSteering);
  const { prompt, initialPrompt, steeringText, midTurn } = steering;
  const deferredIndex =
    !restored && deferredToolNames.size > 0
      ? deferredToolsNameIndex(
          [...toolsByAgentName.values()].filter((tool) => deferredToolNames.has(tool.name)),
        )
      : "";
  const basePrompt =
    restored?.systemPrompt ??
    (request.instructions ||
      fallbackSystemPrompt(toolDefs.some((tool) => tool.name === "computer_observe")));
  const systemPrompt = restored
    ? basePrompt
    : [
        basePrompt,
        deferredToolsSection(deferredIndex),
        host.checklist ? checklistInstruction : undefined,
      ]
        .filter(Boolean)
        .join("\n\n");

  let piSession: PiSessionHandle | undefined;
  // Never write an unscoped transcript. Production requests carry userId;
  // callers without an authenticated context simply skip optional recording.
  if (sessionRecorder && context?.userId && !omitRunContent(request)) {
    try {
      piSession = await sessionRecorder.start({
        runId: request.runId,
        threadId: request.threadId,
        botId: request.botId,
        userId: context.userId,
        traceId: context?.traceId,
        // A resumed computer-mode turn starts on the computer model.
        provider: host.activeModel.model.provider,
        model: host.activeModel.model.id,
        thinkingLevel: thinkingLevelFor(
          host.activeModel.model,
          host.activeModel.config.thinkingLevel,
        ),
        systemPrompt,
        initialMessages: history.map(withoutSavedToolEvidence),
      });
    } catch (error) {
      getLogger().warn("Pi session recording could not start", {
        runId: request.runId,
        error,
      });
    }
  }

  return {
    allTools,
    toolsByAgentName,
    offeredToolNames,
    deferredToolNames,
    seenSteeringIds,
    initialSteering,
    restored,
    history,
    representedHistoryIds,
    prompt,
    initialPrompt,
    steeringText,
    midTurn,
    systemPrompt,
    piSession,
    hasCurrentImages,
    turnMessageIds,
  };
}
