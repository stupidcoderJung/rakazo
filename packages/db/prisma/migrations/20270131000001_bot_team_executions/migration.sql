CREATE TABLE "bot_team_executions" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL REFERENCES "bot_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "definition" JSONB NOT NULL,
  "deliveries" INTEGER NOT NULL DEFAULT 0,
  "stoppedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "bot_team_executions_spaceId_userId_teamId_createdAt_idx" ON "bot_team_executions" ("spaceId", "userId", "teamId", "createdAt");
CREATE TABLE "bot_team_steps" (
  "id" TEXT PRIMARY KEY REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "executionId" TEXT NOT NULL REFERENCES "bot_team_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "parentRunId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "bot_team_steps_executionId_createdAt_idx" ON "bot_team_steps" ("executionId","createdAt");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_team_executions", "bot_team_steps" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_team_executions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_team_executions_tenant" ON "bot_team_executions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND EXISTS (SELECT 1 FROM "bot_teams" t WHERE t.id = "teamId" AND t."spaceId" = "bot_team_executions"."spaceId"));
CREATE POLICY "bot_team_executions_system" ON "bot_team_executions" USING ((SELECT app_rls_bypass()));
ALTER TABLE "bot_team_steps" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_team_steps_tenant" ON "bot_team_steps"
  USING (EXISTS (SELECT 1 FROM "bot_team_executions" e JOIN "runs" r
    ON r."spaceId" = e."spaceId" AND r."userId" = e."userId"
    WHERE e.id = "executionId" AND r.id = "bot_team_steps".id
    AND e."spaceId" = NULLIF(current_setting('app.space_id', true), '')));
CREATE POLICY "bot_team_steps_system" ON "bot_team_steps" USING ((SELECT app_rls_bypass()));
