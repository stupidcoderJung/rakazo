CREATE TABLE "bot_workspace_accounts" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "service" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "access" TEXT,
  "ciphertext" TEXT,
  "tokenHash" TEXT,
  "subjectHash" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "bot_workspace_accounts_spaceId_botId_service_key" ON "bot_workspace_accounts" ("spaceId","botId","service");
CREATE UNIQUE INDEX "bot_workspace_accounts_tokenHash_key" ON "bot_workspace_accounts" ("tokenHash");
CREATE UNIQUE INDEX "bot_workspace_accounts_subjectHash_key" ON "bot_workspace_accounts" ("subjectHash");
CREATE TABLE "bot_workspace_events" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "botId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "target" TEXT,
  "runId" TEXT,
  "executionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "bot_workspace_events_spaceId_botId_service_id_idx" ON "bot_workspace_events" ("spaceId","botId","service","id");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_workspace_accounts" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_workspace_accounts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_workspace_accounts_tenant" ON "bot_workspace_accounts"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "bot_workspace_accounts_system" ON "bot_workspace_accounts" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_workspace_events" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_workspace_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_workspace_events_tenant" ON "bot_workspace_events"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "bot_workspace_events_system" ON "bot_workspace_events" USING ((SELECT app_rls_bypass()));
