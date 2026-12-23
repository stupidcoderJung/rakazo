import { ORPCError } from "@orpc/server";
import type { PiOAuthPersist } from "@rakazo/adapters";
import {
  listPiCatalog,
  ModelSignInError,
  oauthCredentialEmail,
  oauthSignInExpiresAt,
  serializeModelSecret,
  subscriptionSignInChoice,
} from "@rakazo/adapters";
import type { Actor, ModelCredential } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { accountPreferencesChangesScope } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { signInDurationMs, signInFlow, signInRecorder } from "../models/model-connect-analytics.js";
import {
  modelConnectionTarget,
  persistModelCredential,
  prepareModelReconnectSettings,
} from "../models/model-credentials.js";
import type { RouterContext } from "./context.js";
export function modelSignInPersistence({
  deps,
  codexCatalog,
}: Pick<RouterContext, "deps" | "codexCatalog">) {
  const signalConnectionChange = (userId: string) =>
    bestEffort(
      "signal a model connection change",
      Promise.resolve().then(() =>
        deps.events?.publishSpaceChange?.(accountPreferencesChangesScope(userId), "preferences"),
      ),
    );
  const saveSignIn =
    (actor: Actor): PiOAuthPersist<ModelCredential> =>
    async (login) => {
      try {
        const record = signInRecorder(deps.analytics, actor.userId, login.measure);
        const target = await modelConnectionTarget(deps, actor, login.provider, login.credentialId);
        const retained = await prepareModelReconnectSettings(deps, actor, target);
        const choice = target
          ? { modelId: login.modelId, thinkingLevel: login.thinkingLevel }
          : subscriptionSignInChoice(login.provider, login.modelId, login.thinkingLevel);
        const signInExpiresAt = oauthSignInExpiresAt(login.credential);
        const saved = await persistModelCredential(
          deps,
          actor,
          {
            provider: login.provider,
            credentialId: target?.id ?? null,
            plaintext: serializeModelSecret({
              kind: "oauth",
              credential: login.credential,
              ...(signInExpiresAt !== undefined ? { signInExpiresAt } : {}),
              ...retained.settings,
            }),
            expectedSecret: retained.expectedSecret,
            // A second account is told apart by the email it signed in with.
            label:
              oauthCredentialEmail(login.credential) ??
              login.label ??
              listPiCatalog().find((entry) => entry.provider === login.provider)?.providerName,
            modelId: choice.modelId,
            thinkingLevel: choice.thinkingLevel,
            makeDefault: login.makeDefault,
            scope: login.settingsScope,
            signal: login.signal,
          },
          codexCatalog,
        );
        record(login.provider, {
          name: "model_connected",
          ...(login.mode ? { flow: signInFlow(login.mode) } : {}),
          ...(login.startedAt ? { durationMs: signInDurationMs(login.startedAt) } : {}),
        });
        // The app that began the sign-in may have left; its screens read the connection again.
        await signalConnectionChange(actor.userId);
        return saved;
      } catch (error) {
        // The member is told why a save was refused; anything else is reported generically.
        if (error instanceof ORPCError || error instanceof ClientError)
          throw new ModelSignInError(error.message);
        throw error;
      }
    };
  return { signalConnectionChange, saveSignIn };
}
