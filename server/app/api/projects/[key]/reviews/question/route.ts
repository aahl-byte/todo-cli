import { reviewWrite, type ProjectRoute } from "@/lib/reviews/route-helpers";
import { ask } from "@/lib/reviews/store";

export const POST = (req: Request, ctx: ProjectRoute) => reviewWrite(req, ctx, ask);
