import { createVisualDocs, type VisualDocEntry } from "./visualDocs";
import { VISUAL_DOC_LIMIT } from "./visualLimits";
import { analyzeVisual, type VisualAnalysis } from "./visualShadow";

export type VisualDoc = VisualDocEntry<VisualAnalysis>;

export const visualDocs = createVisualDocs(VISUAL_DOC_LIMIT, undefined, analyzeVisual);
