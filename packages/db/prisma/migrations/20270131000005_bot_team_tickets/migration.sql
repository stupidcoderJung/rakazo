ALTER TABLE "tickets" ADD COLUMN "teamExecutionId" TEXT;
CREATE UNIQUE INDEX "tickets_teamExecutionId_key" ON "tickets"("teamExecutionId");
ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_teamExecutionId_fkey" FOREIGN KEY ("teamExecutionId")
    REFERENCES "bot_team_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "tickets_single_owner" CHECK ("teamExecutionId" IS NULL OR "assigneeBotId" IS NULL);
