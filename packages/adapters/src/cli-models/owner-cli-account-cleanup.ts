import { readdir, rm } from "node:fs/promises";
import type { SecretStore } from "@rakazo/adapter-kit";
import { ConnectionSetupError } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { parseModelSecret } from "../models/model-secret.js";
import { connectableAgentClis } from "./agent-clis.js";
import {
  checkOwnerProfileRoot,
  legacyProfileDirectory,
  ownerDirectory,
} from "./owner-cli-profile.js";

export async function removeLegacyCliAccounts(
  ownerId: string,
  prisma: PrismaClient,
  secrets?: Partial<Pick<SecretStore, "load">>,
) {
  const root = process.env.RAKAZO_CLI_PROFILE_ROOT;
  if (root && ownerId) {
    await checkOwnerProfileRoot(root);
    const entries = await readdir(root, { withFileTypes: true });
    if (entries.some((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))) {
      const providers = connectableAgentClis()
        .filter((cli) => cli.forOwnerHome)
        .map((cli) => cli.id);
      const credentials = await prisma.userModelCredential.findMany({
        where: { userId: ownerId, provider: { in: providers } },
        select: { provider: true, secretId: true },
      });
      for (const credential of credentials) {
        if (!secrets?.load)
          throw new ConnectionSetupError(
            "Open the configured secret store to retire old CLI profiles.",
          );
        const row = await prisma.secret.findFirstOrThrow({
          where: { id: credential.secretId, userId: ownerId, spaceId: null },
          select: { ciphertext: true },
        });
        const secret = parseModelSecret(await secrets.load(row.ciphertext, credential.secretId));
        if (secret.kind === "cli" && secret.profileId)
          await rm(legacyProfileDirectory(root, credential.provider, ownerId, secret.profileId), {
            recursive: true,
            force: true,
          });
      }
    }
  }
}

export async function removeOwnerCliAccounts(ownerId: string) {
  const root = process.env.RAKAZO_CLI_PROFILE_ROOT;
  if (!root || !ownerId)
    throw new ConnectionSetupError("Mount the personal CLI volume to retire these profiles.");
  await checkOwnerProfileRoot(root);
  await rm(ownerDirectory(root, ownerId), { recursive: true, force: true });
}
