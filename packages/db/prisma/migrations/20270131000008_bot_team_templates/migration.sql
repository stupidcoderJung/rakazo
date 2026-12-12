CREATE TABLE "bot_team_templates" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "clientNonce" TEXT NOT NULL,
  "plan" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "bot_team_templates_spaceId_userId_clientNonce_key" ON "bot_team_templates" ("spaceId", "userId", "clientNonce");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_team_templates" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_team_templates" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_team_templates_tenant" ON "bot_team_templates"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "bot_team_templates_system" ON "bot_team_templates" USING ((SELECT app_rls_bypass()));
