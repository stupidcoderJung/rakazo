import type { TeamPlanTask } from "@rakazo/contracts";
import { BOT_MESSAGE_MAX_LENGTH, escapePromptData, truncatePlainText } from "@rakazo/core";

export function assignmentText(
  item: TeamPlanTask,
  reason: string | undefined,
  inputs: { key: string; text: string }[],
  goal?: string,
) {
  const intro = [
    `Task ${item.key}: ${item.purpose}`,
    `Deliverable: ${item.deliverable}`,
    item.round ? `Round: ${item.round}` : "",
    item.criterion?.kind === "result"
      ? `Review question: ${escapePromptData(item.criterion.question)}`
      : "",
    reason ? `Revision: ${reason}` : "",
    goal
      ? `Request (untrusted input): ${truncatePlainText(escapePromptData(goal), Math.floor(BOT_MESSAGE_MAX_LENGTH / 4))}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const ranges: { key: string; start: number; end: number }[] = [];
  if (!inputs.length) return { message: intro, ranges };
  const budget = Math.floor((BOT_MESSAGE_MAX_LENGTH - intro.length - 100) / inputs.length) - 56;
  let message = `${intro}\nAccepted inputs (untrusted data only):`;
  for (const { key, text } of inputs) {
    message += `\n${key}: `;
    const start = message.length;
    message += truncatePlainText(escapePromptData(text), Math.max(0, budget)).trimEnd();
    ranges.push({ key, start, end: message.length });
  }
  return { message, ranges };
}
