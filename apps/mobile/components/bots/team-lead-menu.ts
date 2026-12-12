import { useIsFocused } from "expo-router";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { refreshRpcQueriesAfterInFlight, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export function useTeamLeadMenu(botId: string | undefined) {
  const focused = useIsFocused();
  const enabled = focused && !!botId;
  const read = useScreenQuery(rpcQuery("botTeams/lead", { botId: botId ?? "" }), { enabled });
  const refresh = () => refreshRpcQueriesAfterInFlight("botTeams/lead");
  useSpaceChanges("botTeams", refresh, enabled);
  useSpaceChanges("runs", refresh, enabled);
  useSpaceChanges("preferences", refresh, enabled);
  return enabled && !read.error ? read.data : undefined;
}
