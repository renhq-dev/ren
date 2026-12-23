import type { Logger } from "pino";

import type { RenSpeechConfig } from "../../../bootstrap.js";
import type { SpeechToTextProvider } from "../../speech-provider.js";
import type { LocalSpeechModelId } from "./models.js";
import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
} from "./worker-client.js";

export interface InitializedLocalSpeech {
  dictationSttService: SpeechToTextProvider | null;
  requiredModelIds: LocalSpeechModelId[];
  cleanup: () => void;
}

export function initializeLocalSpeechServices(params: {
  speechConfig: RenSpeechConfig | null;
  logger: Logger;
}): InitializedLocalSpeech {
  const { speechConfig, logger } = params;
  if (!speechConfig?.dictationEnabled) {
    return { dictationSttService: null, requiredModelIds: [], cleanup: () => {} };
  }

  const workerClient = new LocalSpeechWorkerClient({ logger, config: speechConfig.local });
  return {
    dictationSttService: new WorkerBackedSpeechToTextProvider(workerClient),
    requiredModelIds: [speechConfig.local.dictationSttModel],
    cleanup: () => workerClient.shutdown(),
  };
}
