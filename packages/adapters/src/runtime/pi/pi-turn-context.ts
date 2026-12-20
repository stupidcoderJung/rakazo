import type { Context } from "@earendil-works/pi-ai";
import type { AgentUsage } from "@rakazo/adapter-kit";
import { getLogger } from "@rakazo/logging";
import { ContextBudgetError } from "../context/context-selection.js";
import { projectReplayedToolResults } from "../context/replayed-tool-results.js";
import { createRuntimeContextPolicy, withLeadingUser } from "../context/runtime-context.js";
import { turnHistorySignals } from "../context/turn-cache.js";
import { estimatePiImageTokens } from "./pi-image-context.js";
import type { RuntimeModelTarget } from "./pi-runtime-models.js";
import { captureTurnTranscript } from "./pi-runtime-transcript.js";
import type { ToolHost } from "./tools/pi-runtime-tools.js";

export function createTurnContext(host: ToolHost, current: () => RuntimeModelTarget) {
  const { request, context, apiKey } = host;
  let contextPolicy = createRuntimeContextPolicy(request, context, {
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
    onUsage: (usage: AgentUsage) => {
      contextPolicy.onUsage(usage);
      const decision = contextPolicy.getDecision();
      if (decision?.turnReuse) {
        const { previousInputTokens, ...diagnostic } = decision.turnReuse;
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
          promptUsage: {
            previousTotal: previousInputTokens,
            uncached: usage.inputTokens,
            read: usage.cacheReadTokens,
            write: usage.cacheWriteTokens,
          },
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
    },
    prepareContext,
    wireContext,
    usageHooks,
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
