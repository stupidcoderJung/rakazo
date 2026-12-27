import type { BotSecretDestination, OneTimeCodeTarget } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "../database/client.js";
import type { AnswerRunInput } from "./ask-resume.js";

export interface RunSecretWriter {
  withPrepared?<T>(
    prisma: PrismaClient,
    input: AnswerRunInput,
    commit: (writer: RunSecretWriter) => Promise<T>,
  ): Promise<T>;
  store(input: {
    botId: string;
    credential?: BotSecretDestination;
    /** The site a code card was shown for. */
    oneTimeCode?: OneTimeCodeTarget;
    /** False for a login card answered with "Save to Vault" off. */
    remember: boolean;
    runId: string;
    userId: string;
    spaceId: string;
    plaintext: string;
    tx: Prisma.TransactionClient;
  }): Promise<void>;
}
