import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-ai";
import type { AgentUsage } from "@rakazo/adapter-kit";
import { getLogger } from "@rakazo/logging";
import type { TurnCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import { ContextBudgetError } from "../context/context-selection.js";
import { projectReplayedToolResults } from "../context/replayed-tool-results.js";
import { createRuntimeContextPolicy, withLeadingUser } from "../context/runtime-context.js";
import { turnHistorySignals } from "../context/turn-cache.js";
import { estimatePiImageTokens } from "./pi-image-context.js";
import type { RuntimeModelTarget } from "./pi-runtime-models.js";
import { captureTurnTranscript, captureVisibleHistoryPrefix } from "./pi-runtime-transcript.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";
import type { Upstream } from "./usage/pi-cache-observation.js";
import { cacheObservation } from "./usage/pi-cache-observation.js";

export function createTurnContext(
  host: ToolHost,
  current: () => RuntimeModelTarget,
  checkpointProof?: TurnCheckpoint["cacheProof"],
) {
  const { request, context, apiKey } = host;
  let contextPolicy = createRuntimeContextPolicy(request, context, {
    checkpointProof,
    credentialScope: apiKey,
    imageTokens: estimatePiImageTokens,
    toolResultRecoveryNotice: host.toolResultRecovery?.notice,
  });
  const contextPolicyFor = (target: RuntimeModelTarget) =>
    createRuntimeContextPolicy({ ...request, model: target.config }, context, {
      credentialScope: target.credentials?.accessToken ?? target.apiKey,
      imageTokens: estimatePiImageTokens,
      toolResultRecoveryNotice: host.toolResultRecovery?.notice,
    });
  const replayBudget = Number(process.env.RAKAZO_REPLAYED_TOOL_TEXT_BUDGET_BYTES ?? 0);
  const wireContext = (prepared: Context) =>
    withLeadingUser(
      host.toolResultRecovery && Number.isSafeInteger(replayBudget) && replayBudget > 0
        ? projectReplayedToolResults(
            prepared,
            host.toolResultRecovery,
            replayBudget,
            request.verbatimMcpServers,
          )
        : prepared,
    );
  let sentContext: { context: Context; sourceLength: number } | undefined;
  const prepareContext = (ctx: Context, target: RuntimeModelTarget, outputTokens?: number) => {
    try {
      const prepared = contextPolicy.prepareContext(ctx, target.model, outputTokens);
      // The checkpoint keeps what the policy chose; the opening turn is added to each call.
      sentContext = { context: prepared, sourceLength: ctx.messages.length };
      return wireContext(prepared);
    } catch (error) {
      if (error instanceof ContextBudgetError) {
        getLogger().warn("model.context_limit.exceeded", {
          runId: request.runId,
          provider: target.config.provider,
          model: target.config.id,
          ...error.budget,
        });
      }
      throw error;
    }
  };
  const usageHooks = {
    imageTokens: estimatePiImageTokens,
    recordUsage: request.onUsage,
    staticInstructionsLength: request.turnCheckpoint ? undefined : request.staticInstructionsLength,
    onUsage: (usage: AgentUsage, upstream?: Upstream) => {
      contextPolicy.onUsage(usage, upstream);
      const decision = contextPolicy.getDecision();
      if (decision?.turnReuse) {
        const { previousInputTokens, previousUpstream, ...diagnostic } = decision.turnReuse;
        getLogger().info("model.turn_cache", {
          ...diagnostic,
          userTriggered: request.userTriggered,
          operation: request.usageOperationKind ?? "answer",
          api: current().model.api,
          strategy: decision.strategy,
          ...turnHistorySignals(request.history),
          droppedMessages: decision.droppedMessages,
          truncatedToolResults: decision.truncatedToolResults,
          // Log numeric buckets together. Keys containing "token" are secret-redacted.
          ...cacheObservation(
            current().model,
            usage,
            previousInputTokens,
            previousUpstream,
            upstream,
          ),
        });
      }
      if (decision)
        host.onContextDecision?.({
          ...decision,
          runId: request.runId,
          usage,
        });
    },
  };

  return {
    capture(
      terminalMessage: Parameters<typeof captureTurnTranscript>[1],
      turnMessageIds?: Set<string>,
    ) {
      // A turn that ended in the model's own reply is kept as it was sent.
      // Only a turn with its person's message in history can stand in for it there.
      if (request.onTranscript && request.sourceMessageId && turnMessageIds && !host.pausePending) {
        const transcript = captureTurnTranscript(
          sentContext?.context.messages,
          terminalMessage,
          [...turnMessageIds],
          request.sourceMessageId,
          contextPolicy.turnCache(),
        );
        if (transcript) request.onTranscript(transcript);
      }
      if (request.onVisibleTurnCache && request.sourceMessageId && !host.pausePending) {
        const hint = captureVisibleHistoryPrefix(
          sentContext?.context.messages,
          request.sourceMessageId,
          contextPolicy.turnCache(),
        );
        if (hint) request.onVisibleTurnCache(hint);
      }
    },
    prepareContext,
    wireContext,
    usageHooks,
    reportResponse(event: AgentEvent) {
      if (event.type === "message_update") {
        const delta = event.assistantMessageEvent;
        if (
          (delta.type === "text_delta" ||
            delta.type === "thinking_delta" ||
            delta.type === "toolcall_delta") &&
          delta.delta
        ) {
          request.onResponseStage?.("first_delta");
          if (delta.type === "text_delta" && delta.delta.trim())
            request.onResponseStage?.("first_text");
        }
      }
    },
    contextPolicyFor,
    reset(target: RuntimeModelTarget) {
      contextPolicy = contextPolicyFor(target);
    },
    get policy() {
      return contextPolicy;
    },
    get sent() {
      return sentContext;
    },
  };
}
