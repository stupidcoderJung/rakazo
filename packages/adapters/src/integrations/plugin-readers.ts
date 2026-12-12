import { decodeWebText, fetchSafeWebBytes, fetchSafeWebText } from "../web/web-ssrf.js";

/** Provider seam for deterministic tests. The default always uses the DNS-pinned,
 * redirect-checked web fetch with per-response byte limits. */
export type PluginTextReader = (
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
) => Promise<string>;
/**
 * Anonymous calls to the GitHub API share a small hourly quota per address, so an operator can
 * set a token for them. It goes to that API only, and the fetch drops it on a redirect elsewhere.
 */
export function pluginSourceHeaders(
  url: string,
  token = process.env.PLUGIN_GITHUB_TOKEN?.trim(),
): Record<string, string> | undefined {
  return token && new URL(url).origin === "https://api.github.com"
    ? { authorization: `Bearer ${token}` }
    : undefined;
}

export const readPublicPluginText: PluginTextReader = async (url, maxBytes, signal) =>
  (await fetchSafeWebText(url, { maxBytes, signal, headers: pluginSourceHeaders(url) })).body;

export type PluginBlobReader = (
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
) => Promise<{ body: string; bytes: Uint8Array }>;

export function readPluginBlob(authenticated: boolean): PluginBlobReader {
  return async (url, maxBytes, signal) => {
    const response = await fetchSafeWebBytes(url, {
      maxBytes,
      signal,
      headers: authenticated ? pluginSourceHeaders(url) : undefined,
    });
    return { body: decodeWebText(response.body, response.contentType), bytes: response.body };
  };
}
