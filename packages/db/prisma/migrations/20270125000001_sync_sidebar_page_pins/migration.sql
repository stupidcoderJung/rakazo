BEGIN;

-- The previous API can still write pages.pinnedAt while it drains. Take a write
-- lock so its writes either precede reconciliation or go through the mirror.
LOCK TABLE public."pages" IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION public.sync_sidebar_page_pin() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW."pinnedAt" IS NULL THEN
    IF TG_OP = 'UPDATE' THEN
      DELETE FROM public."sidebar_pins"
      WHERE "spaceId" = NEW."spaceId" AND "userId" = NEW."userId" AND "pageId" = NEW."id";
    END IF;
  ELSE
    INSERT INTO public."sidebar_pins" ("id", "spaceId", "userId", "pageId", "position", "createdAt")
    SELECT
      'sp_' || md5(NEW."id" || ':' || NEW."userId"),
      NEW."spaceId",
      NEW."userId",
      NEW."id",
      COALESCE(MAX("position"), 0) + 1024,
      NEW."pinnedAt"
    FROM public."sidebar_pins"
    WHERE "spaceId" = NEW."spaceId" AND "userId" = NEW."userId"
    ON CONFLICT ("userId", "pageId") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_sidebar_page_pin() FROM PUBLIC;

CREATE TRIGGER sync_sidebar_page_pin
AFTER INSERT OR UPDATE OF "pinnedAt" ON public."pages"
FOR EACH ROW EXECUTE FUNCTION public.sync_sidebar_page_pin();

DELETE FROM public."sidebar_pins" pin
USING public."pages" page
WHERE pin."pageId" = page."id"
  AND pin."userId" = page."userId"
  AND pin."spaceId" = page."spaceId"
  AND page."pinnedAt" IS NULL;

WITH missing AS (
  SELECT page."id", page."spaceId", page."userId", page."pinnedAt",
    ROW_NUMBER() OVER (
      PARTITION BY page."spaceId", page."userId"
      ORDER BY page."pinnedAt" DESC, page."id"
    ) AS pin_order
  FROM public."pages" page
  WHERE page."pinnedAt" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public."sidebar_pins" pin
    WHERE pin."userId" = page."userId" AND pin."pageId" = page."id"
  )
), last_positions AS (
  SELECT "spaceId", "userId", MAX("position") AS position
  FROM public."sidebar_pins"
  GROUP BY "spaceId", "userId"
)
INSERT INTO public."sidebar_pins" ("id", "spaceId", "userId", "pageId", "position", "createdAt")
SELECT 'sp_' || md5(missing."id" || ':' || missing."userId"),
  missing."spaceId", missing."userId", missing."id",
  COALESCE(last_positions.position, 0) + missing.pin_order * 1024.0,
  missing."pinnedAt"
FROM missing
LEFT JOIN last_positions USING ("spaceId", "userId")
ON CONFLICT ("userId", "pageId") DO NOTHING;

COMMIT;
