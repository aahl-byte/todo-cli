import { reviewWrite, type ProjectRoute } from "@/lib/reviews/route-helpers";
import { withdraw } from "@/lib/reviews/store";

export const POST = (req: Request, ctx: ProjectRoute) =>
  reviewWrite(req, ctx, (d, project, itemUid, by, body) => withdraw(d, project, itemUid, by, body.section));
