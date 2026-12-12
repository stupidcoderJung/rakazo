ALTER TABLE "bot_team_executions"
    ADD COLUMN "pausedAt" TIMESTAMP(3),
    ADD COLUMN "needsDecision" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "bot_team_steps" ADD COLUMN "pausedAt" TIMESTAMP(3);
