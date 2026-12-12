CREATE TABLE "wiki_entries" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "pageId" TEXT NOT NULL,
  "version" INTEGER CHECK ("version" > 0),
  "current" BOOLEAN NOT NULL DEFAULT false CHECK (NOT "current" OR "version" IS NOT NULL),
  "userId" TEXT NOT NULL,
  "botId" TEXT,
  "accountVersion" INTEGER,
  "executionId" TEXT,
  "restoredFrom" INTEGER,
  "nonce" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "wiki_entries_spaceId_nonce_key" ON "wiki_entries" ("spaceId","nonce");
CREATE UNIQUE INDEX "wiki_entries_spaceId_pageId_version_key" ON "wiki_entries" ("spaceId","pageId","version");
CREATE UNIQUE INDEX "wiki_entries_head" ON "wiki_entries" ("spaceId","pageId") WHERE "current";
CREATE INDEX "wiki_entries_spaceId_current_id_idx" ON "wiki_entries" ("spaceId","current","id");
CREATE INDEX "wiki_entries_spaceId_pageId_id_idx" ON "wiki_entries" ("spaceId","pageId","id");
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "wiki_entries" TO rakazo_app;
  END IF;
END $$;
ALTER TABLE "wiki_entries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wiki_entries_tenant" ON "wiki_entries"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "wiki_entries_system" ON "wiki_entries" USING ((SELECT app_rls_bypass()));
