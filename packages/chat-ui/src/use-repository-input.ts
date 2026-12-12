import type { WorkspaceAccount, WorkspaceChange, WorkspaceService } from "@rakazo/contracts";
import { RepositoryConnection } from "@rakazo/contracts";
import { useState } from "react";

/** A token lives only in the current form, not the saved input or a query key. */
export function useRepositoryInput(service: WorkspaceService, account?: WorkspaceAccount) {
  const dest = account?.destination;
  const [server, setServer] = useState(dest?.server ?? "");
  const [project, setProject] = useState(dest ? `${dest.owner}/${dest.repository}` : "");
  const [token, setToken] = useState("");
  const [owner, repository, ...extra] = project.trim().split("/");
  const parsed = RepositoryConnection.safeParse({ server, owner, repository, token });
  const valid =
    service === "wiki" ||
    (!extra.length && parsed.success && parsed.data.server.startsWith("https://"));
  function withConnection(change: WorkspaceChange) {
    if (!change.access || service === "wiki") return change;
    setToken("");
    return { ...change, connection: parsed.data };
  }
  return { server, setServer, project, setProject, token, setToken, valid, withConnection };
}
