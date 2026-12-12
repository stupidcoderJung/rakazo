CREATE TABLE "bot_team_flows" (
  "id" TEXT PRIMARY KEY,
  "teamId" TEXT NOT NULL REFERENCES "bot_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL,
  "plan" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "bot_team_flows_teamId_version_key" ON "bot_team_flows" ("teamId", "version");
CREATE INDEX "bot_team_flows_spaceId_teamId_idx" ON "bot_team_flows" ("spaceId", "teamId");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_team_flows" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_team_flows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_team_flows_tenant" ON "bot_team_flows"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "bot_team_flows_system" ON "bot_team_flows" USING ((SELECT app_rls_bypass()));
