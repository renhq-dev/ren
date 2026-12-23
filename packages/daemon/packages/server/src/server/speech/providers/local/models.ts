import { getSherpaOnnxModelDir } from "./sherpa/model-downloader.js";
import {
  DEFAULT_LOCAL_STT_MODEL,
  LocalSpeechModelIdSchema,
  listSherpaOnnxModels,
  type LocalSpeechModelId,
} from "./sherpa/model-catalog.js";

export {
  DEFAULT_LOCAL_STT_MODEL,
  LocalSpeechModelIdSchema,
  type LocalSpeechModelId,
};

export type LocalSpeechModelSpec = ReturnType<typeof listSherpaOnnxModels>[number];

export function listLocalSpeechModels(): LocalSpeechModelSpec[] {
  return listSherpaOnnxModels();
}

export function getLocalSpeechModelDir(modelsDir: string, modelId: LocalSpeechModelId): string {
  return getSherpaOnnxModelDir(modelsDir, modelId);
}
