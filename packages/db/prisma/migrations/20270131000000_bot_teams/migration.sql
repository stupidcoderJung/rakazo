CREATE TABLE "bot_teams" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "createdByUserId" TEXT REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "clientNonce" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "definition" JSONB NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "bot_teams_spaceId_createdByUserId_clientNonce_key"
    ON "bot_teams" ("spaceId", "createdByUserId", "clientNonce");
CREATE INDEX "bot_teams_spaceId_archivedAt_updatedAt_idx"
    ON "bot_teams" ("spaceId", "archivedAt", "updatedAt");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_teams" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_teams" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_teams_tenant" ON "bot_teams"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "bot_teams_system" ON "bot_teams" USING ((SELECT app_rls_bypass()));
