ALTER TABLE "bot_team_executions"
  ADD COLUMN "budgetCents" INTEGER,
  ADD COLUMN "limitReason" TEXT;

CREATE TABLE "bot_team_calls" (
  "id" TEXT PRIMARY KEY,
  "executionId" TEXT NOT NULL REFERENCES "bot_team_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "runId" TEXT NOT NULL,
  "heldMicros" BIGINT,
  "spentMicros" BIGINT,
  "estimated" BOOLEAN NOT NULL DEFAULT false,
  "tokens" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAt" TIMESTAMP(3)
);
CREATE INDEX "bot_team_calls_executionId_runId_idx" ON "bot_team_calls" ("executionId","runId");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bot_team_calls" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "bot_team_calls" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_team_calls_tenant" ON "bot_team_calls"
  USING (EXISTS (SELECT 1 FROM "bot_team_executions" e
    WHERE e.id = "bot_team_calls"."executionId"
    AND e."spaceId" = NULLIF(current_setting('app.space_id', true), '')));
CREATE POLICY "bot_team_calls_system" ON "bot_team_calls" USING ((SELECT app_rls_bypass()));
