export function connectionCardPrompt(
  committed: boolean,
  reconnect: boolean,
  needsOAuthClient: boolean,
  hasAlternative: boolean,
): string {
  const shown = committed ? "Connection card shown." : "Connection card already shown.";
  if (reconnect) {
    return `${shown} The saved connection gives this app no tools, so the user must reconnect it. Wait for them to do so.`;
  }
  if (needsOAuthClient) {
    return hasAlternative
      ? `${shown} Connecting directly requires an OAuth client ID and secret (clicking Connect on the card opens an inline setup form with the redirect URI and setup links). Alternatively, the user can connect Composio for 1-click sign-in without creating an OAuth app — mention both options and wait for them.`
      : `${shown} Connecting requires an OAuth client ID and secret (clicking Connect on the card opens an inline setup form with the redirect URI and setup links). Wait for the user to finish setup.`;
  }
  return `${shown} Wait for the user to connect the app.`;
}
