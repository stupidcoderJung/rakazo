import { oc } from "@orpc/contract";
import * as z from "zod";
import { hasNoNulByte, Id, IsoDate } from "../ids.js";

const valid = (max: number) => z.string().trim().min(1).max(max).refine(hasNoNulByte);
const version = z.number().int().positive();
const title = valid(160);
const text = valid(24000);
const document = { pageId: Id, version };
const post = { clientNonce: valid(200), executionId: Id.optional() };
export const WikiSearch = z.strictObject({
  query: z.string().trim().max(200).refine(hasNoNulByte),
  cursor: Id.optional(),
});
export const WikiRead = z.strictObject({
  pageId: Id,
  version: version.optional(),
  cursor: Id.optional(),
});
export const WikiWrite = z.discriminatedUnion("action", [
  z.strictObject({ ...post, action: z.literal("create"), title, text }),
  z.strictObject({ ...post, action: z.literal("edit"), ...document, title, text }),
  z.strictObject({ ...post, action: z.literal("restore"), ...document, from: version }),
  z.strictObject({ ...post, action: z.literal("comment"), pageId: Id, text: valid(4000) }),
]);
export type WikiWrite = z.infer<typeof WikiWrite>;
export type WikiSearch = z.infer<typeof WikiSearch>;
export type WikiRead = z.infer<typeof WikiRead>;
export const WikiContent = z.object({ author: z.string(), title: title.optional(), text });
const attribution = { author: z.string(), bot: z.boolean(), at: IsoDate };
const card = z.object({ ...document, title, ...attribution });
export const WikiPage = card.extend({
  text,
  current: version,
  executionId: Id.optional(),
  entries: z.array(
    z.object({
      id: Id,
      ...attribution,
      executionId: Id.optional(),
      version: version.nullable(),
      restoredFrom: version.nullable(),
      comment: z.string().optional(),
    }),
  ),
  next: Id.optional(),
});
export type WikiPage = z.infer<typeof WikiPage>;
export const wikiRpc = {
  wikiSearch: oc.input(WikiSearch).output(z.object({ pages: z.array(card), next: Id.optional() })),
  wikiRead: oc.input(WikiRead).output(WikiPage),
  wikiWrite: oc.input(WikiWrite).output(z.object(document)),
  wikiRequests: oc.output(z.array(z.object({ id: Id, team: z.string(), at: IsoDate }))),
};
