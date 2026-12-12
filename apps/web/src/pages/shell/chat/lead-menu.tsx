import { useLingui } from "@lingui/react/macro";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Activity, Network } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useSpaceQueries } from "../../../lib/query/query";

export function LeadMenu({ botId }: { botId: string }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const { data, error } = useQuery(queries.botTeams.lead.queryOptions({ input: { botId } }));
  if (error || !data || (!data.teams.length && !data.requests.length)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`Team requests`}
        render={<Button variant="floating" size="icon-lg" className="app-no-drag" />}
      >
        <Network strokeWidth={1.75} className="size-4.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 w-72 overflow-y-auto">
        {data.requests.map((request) => (
          <DropdownMenuItem
            key={request.id}
            onClick={() => navigate(`/app/bot-teams/request/${encodeURIComponent(request.id)}`)}
          >
            <Activity />
            <span className="truncate">{request.goal || t`Request`}</span>
          </DropdownMenuItem>
        ))}
        {data.teams.map((team) => (
          <DropdownMenuItem
            key={team.id}
            onClick={() => navigate(`/app/bot-teams?team=${encodeURIComponent(team.id)}`)}
          >
            <Network />
            <span className="truncate">{t`Ask ${team.name}`}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
