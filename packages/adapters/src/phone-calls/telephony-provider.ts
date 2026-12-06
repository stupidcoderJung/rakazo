import type { TelephonyProvider } from "@rakazo/adapter-kit";
import { inboundOrigin } from "../ingress/ingress-factory.js";
import type { PhoneCallServiceDeps } from "./phone-call-service.js";
import { PhoneCallService } from "./phone-call-service.js";

/**
 * The deployment's phone call service, or undefined when telephony is not configured. The
 * provider reaches it at `publicOrigin` when given, else the public ingress origin or API_URL.
 */
export async function configuredPhoneCalls(
  deps: Omit<
    PhoneCallServiceDeps,
    "telephony" | "providerId" | "limits" | "spaceIds" | "publicOrigin"
  > & { publicOrigin?: string },
  source = process.env,
): Promise<PhoneCallService | undefined> {
  const telephony = await configuredTelephony(source);
  if (!telephony) return undefined;
  const publicOrigin = deps.publicOrigin ?? inboundOrigin(source) ?? source.API_URL?.trim();
  if (!publicOrigin) throw new Error("Phone calls need API_URL or a public ingress origin");
  return new PhoneCallService({
    ...deps,
    telephony,
    providerId: telephony.describe().id,
    publicOrigin,
    limits: telephonyLimits(source),
  });
}

/** Select the transport here; phone call services receive only the interface. */
async function configuredTelephony(source = process.env): Promise<TelephonyProvider | undefined> {
  const provider = source.TELEPHONY_PROVIDER?.trim();
  if (!provider) return undefined;
  if (provider !== "emulator") throw new Error("Unknown telephony provider");
  if (source.NODE_ENV === "production") {
    throw new Error("The telephony emulator is for local use");
  }
  const { TelephonyEmulator } = await import(
    "../providers/telephony/emulator/telephony-emulator.js"
  );
  return new TelephonyEmulator();
}

function telephonyLimits(source = process.env) {
  return {
    /** Numbers the deployment may own at once. */
    maxNumbers: positiveInteger(source.TELEPHONY_MAX_NUMBERS, 50),
    /** Calls each user may place in any 24 hours. */
    dailyCalls: positiveInteger(source.TELEPHONY_DAILY_CALLS, 10),
    maxCallMinutes: positiveInteger(source.TELEPHONY_MAX_CALL_MINUTES, 60),
  };
}

function positiveInteger(value: string | undefined, fallback: number) {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
