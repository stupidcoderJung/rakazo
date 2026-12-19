import { useLingui } from "@lingui/react/macro";
import { useStarterCreditRecovery } from "@rakazo/chat-ui/hooks";
import { useRouter } from "expo-router";
import { useState } from "react";
import { AccessibilityInfo } from "react-native";
import { analyticsClient, reportStarterCreditRecovery } from "../../lib/native/analytics-surface";
import { NativeActionButton } from "../native/native-action-button";

type FeedbackAnchor = "model" | "connection";

export function StarterCreditRecoveryButton() {
  const { t } = useLingui();
  const router = useRouter();
  const clicked = useStarterCreditRecovery(analyticsClient().surface, reportStarterCreditRecovery);
  return (
    <NativeActionButton
      label={t`Try with Rakazo credits`}
      prominence="plain"
      onPress={() => {
        clicked();
        router.dismissTo("/");
      }}
    />
  );
}

export function useModelConnectionFeedback() {
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [feedbackAnchor, setFeedbackAnchor] = useState<FeedbackAnchor>("connection");

  function publishFeedback(
    anchor: FeedbackAnchor,
    next: { error?: string | null; notice?: string | null },
  ) {
    const nextError = next.error ?? null;
    setFeedbackAnchor(anchor);
    setError(nextError);
    setSavedNotice(next.notice ?? null);
    const message = nextError ?? next.notice ?? null;
    // VoiceOver keeps focus on the tapped button, so speak the result from here.
    if (message) AccessibilityInfo.announceForAccessibility(message);
  }

  const clearFeedback = () => publishFeedback("connection", {});

  return { error, setError, savedNotice, feedbackAnchor, publishFeedback, clearFeedback };
}
