import { useLingui } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { TeamExecutionView } from "../../components/bots/team-requests";
import { SettingsRow } from "../../components/settings/settings-group";
import { SettingsScreen } from "../../components/settings/settings-screen";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { useSpaceChanges, useSpaceConnected } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { useNotificationSpace } from "../../lib/notifications/use-notification-space";
import { refreshRpcQueriesAfterInFlight, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export default function TeamRequestScreen() {
  const { t } = useLingui();
  const { request, switchFailed } = useNotificationSpace();
  if (switchFailed || request.action === "unavailable")
    return <LoadFailure message={t`Could not switch spaces`} onRetry={() => router.replace("/")} />;
  if (request.action !== "show") return <LoadingIndicator />;
  return <Request />;
}
function Request() {
  const { t } = useLingui();
  const { id, step } = useLocalSearchParams<{ id: string; step?: string }>();
  const connected = useSpaceConnected();
  const roster = useScreenQuery(rpcQuery("bots/list"));
  const read = useScreenQuery(rpcQuery("botTeams/execution", { id }));
  useSpaceChanges("runs", () => refreshRpcQueriesAfterInFlight("botTeams/execution"), true);
  if (read.error)
    return (
      <LoadFailure
        message={errorText(read.error, t`Could not load request`)}
        onRetry={() => void read.refetch()}
      />
    );
  if (!read.data) return <LoadingIndicator />;
  return (
    <SettingsScreen>
      {!connected ? <SettingsRow title={t`Reconnecting…`} /> : null}
      <TeamExecutionView
        key={JSON.stringify([id, step])}
        stepId={step}
        run={read.data}
        bots={roster.data ?? []}
        connected={connected && !read.isFetching}
        onClose={() => router.back()}
      />
    </SettingsScreen>
  );
}
