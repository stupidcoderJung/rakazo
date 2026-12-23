import type { LoginFieldInput } from "@rakazo/contracts";
import { isConversationalRun } from "@rakazo/core";

/**
 * A conversational run's request and earlier answers stay in thread history, so its resumed
 * attempt gets just the answer. A background run's prompt never reaches the thread, so it keeps
 * its instructions and every earlier answer; otherwise the resumed attempt forgets them.
 */
export function resumePrompt(
  run: { trigger: string; task?: { prompt: string } | null },
  question: string,
  answer: string,
): string {
  if (isConversationalRun(run.trigger)) return answer;
  return [run.task?.prompt.trim(), `${question.trim()}\nAnswer: ${answer}`]
    .filter(Boolean)
    .join("\n\n");
}

export interface AnswerRunInput {
  approvalEffectId?: string;
  /** A composer message already accepted in this transaction, never client-supplied. */
  answerMessageId?: string;
  spaceId: string;
  threadId: string;
  runId: string;
  messageId: string;
  answeredByUserId: string;
  answer: string;
  choiceIds?: string[];
  /** Identifies a spoken answer as part of a live voice call. */
  clientNonce?: string;
  fields?: LoginFieldInput[];
  /** A login card's answer from apps that predate `fields`; `answer` carries its password. */
  username?: string;
  /** Only for a login card: false uses the login for this run only instead of saving it. */
  remember?: false;
  /** Turns down a pending secret request; only the run's user can, and nothing is stored. */
  dismiss?: boolean;
  /** Ends an approval card nobody answered in time, as a deny the run is told expired. */
  expired?: boolean;
}
