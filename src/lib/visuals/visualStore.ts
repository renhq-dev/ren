import { registerVisualCache } from "./visualCache";
import { createVisualDocs, VISUAL_DOC_LIMIT, type VisualDocEntry } from "./visualDocs";
import { analyzeVisual, type VisualAnalysis } from "./visualShadow";

export type VisualDoc = VisualDocEntry<VisualAnalysis>;

export const visualDocs = createVisualDocs(VISUAL_DOC_LIMIT, undefined, analyzeVisual);
registerVisualCache(visualDocs);
