import type { HomeCacheOptions, LocalAgentHomeStore } from "@rakazo/adapters";
import {
  HOME_CACHE_SWEEP_INTERVAL_MS,
  sweepHomeCache,
  unwrapObjectAgentHomeStore,
} from "@rakazo/adapters";
import { settleWithTimeout } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { emailErrorLogger } from "../email/email.js";
import { startPeriodicSweep } from "../http/periodic-sweep.js";
import type { HomeRetentionDeps } from "./home-retention.js";
import { homeRetentionSweep } from "./home-retention.js";

export function startHomeCleanup(
  home: LocalAgentHomeStore,
  options: HomeCacheOptions,
  retention?: Omit<HomeRetentionDeps, "onError">,
) {
  const stopSweep = startPeriodicSweep(
    (signal) => sweepHomeCache(home, Date.now(), { ...options, signal }),
    (error) => getLogger().error("home cache cleanup", error),
    HOME_CACHE_SWEEP_INTERVAL_MS,
  );

  // A recursive removal already in progress cannot be cancelled.
  const stopHomeCache = () => settleWithTimeout(stopSweep(), 5000);

  // Hosts without billing still clear local caches but keep every saved home.
  if (!retention || !unwrapObjectAgentHomeStore(home)) return stopHomeCache;

  const onError = emailErrorLogger("saved home retention failed");
  const stopRetention = startPeriodicSweep(homeRetentionSweep({ ...retention, onError }), onError);
  return async () => {
    const [result] = await Promise.all([stopHomeCache(), stopRetention()]);
    return result;
  };
}
