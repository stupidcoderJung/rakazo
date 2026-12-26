import type { Message } from "@earendil-works/pi-ai";
import type { AgentRunRequest, AgentSteeringMessage } from "@rakazo/adapter-kit";
import { bestEffort } from "@rakazo/logging";
import {
  midTaskMessageFromPrompt,
  midTaskMessagePrompt,
} from "../../runs/assembly/run-replies.prompt.js";
import { neutralizeSpeakerLabels } from "../context/history-speakers.js";
import { speakerText, toPiImages } from "./pi-runtime-history.js";
export function turnSteering(
  request: AgentRunRequest,
  initialSteering: readonly AgentSteeringMessage[],
) {
  // In a group the person's mid-run messages carry the same label as their history and
  // prompt; the raw text stays what ids and content are matched on.
  const steeringText = (item: AgentSteeringMessage) =>
    !request.promptSpeaker
      ? item.text
      : item.origin === "user"
        ? speakerText(request.promptSpeaker, item.text)
        : neutralizeSpeakerLabels(item.text);
  const promptWithSteering = (
    text: (item: AgentSteeringMessage) => string,
    prompt = request.prompt,
  ) =>
    initialSteering.length
      ? `${prompt}\n\nAdditional user context:\n${initialSteering.map(text).join("\n")}`
      : prompt;
  const initialPrompt = promptWithSteering((item) => item.text);
  const prompt = promptWithSteering(
    (item) =>
      item.origin === "user"
        ? steeringText(item)
        : midTaskMessageFromPrompt(steeringText(item), item.origin),
    request.promptSpeaker ? speakerText(request.promptSpeaker, request.prompt) : request.prompt,
  );
  const midTurn = (item: AgentSteeringMessage, canMessage: boolean): Message => {
    const images = toPiImages(item.images);
    const text =
      item.origin === "user"
        ? midTaskMessagePrompt(steeringText(item), canMessage)
        : midTaskMessageFromPrompt(steeringText(item), item.origin);
    return {
      role: "user",
      content: images.length ? [{ type: "text", text }, ...images] : text,
      timestamp: Date.now(),
    };
  };
  return { prompt, initialPrompt, steeringText, midTurn };
}

export function claimInitialSteering(request: AgentRunRequest) {
  if (!request.claimSteering) return;
  request.onResponseStage?.("steering_start");
  const pending = request
    .claimSteering([])
    .finally(() => request.onResponseStage?.("steering_done"));
  // Observe failures even if setup throws before awaiting the claim.
  void bestEffort("claim initial steering", pending);
  return pending;
}
