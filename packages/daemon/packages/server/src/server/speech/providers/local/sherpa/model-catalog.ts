import { z } from "zod";

// How sherpa-onnx loads a model, with file names relative to the extracted directory.
export type SttEngine =
  | { family: "transducer"; encoder: string; decoder: string; joiner: string; tokens: string }
  | { family: "whisper"; encoder: string; decoder: string; tokens: string }
  | { family: "sense_voice"; model: string; tokens: string }
  | { family: "dolphin"; model: string; tokens: string }
  | { family: "nemo_ctc"; model: string; tokens: string };

interface SherpaOnnxCatalogEntry {
  label: string;
  // One user-facing sentence shown before download.
  description: string;
  // BCP 47 language tags the model transcribes.
  languages: readonly string[];
  // Exact size of the release archive. The downloader rejects any other size.
  downloadSizeBytes: number;
  sha256: string;
  archiveUrl: string;
  extractedDir: string;
  isDefault?: boolean;
  engine: SttEngine;
}

// Every sherpa-onnx release archive extracts to a directory named after the archive.
function releaseArchive(name: string) {
  return {
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${name}.tar.bz2`,
    extractedDir: name,
  };
}

const PARAKEET_INT8_ENGINE = {
  family: "transducer",
  encoder: "encoder.int8.onnx",
  decoder: "decoder.int8.onnx",
  joiner: "joiner.int8.onnx",
  tokens: "tokens.txt",
} as const satisfies SttEngine;

function whisperEngine(size: string): SttEngine {
  return {
    family: "whisper",
    encoder: `${size}-encoder.int8.onnx`,
    decoder: `${size}-decoder.int8.onnx`,
    tokens: `${size}-tokens.txt`,
  };
}

// Parakeet TDT v3 transcribes these 25 European languages and detects which one is spoken.
const PARAKEET_V3_LANGUAGES = [
  "bg",
  "hr",
  "cs",
  "da",
  "nl",
  "en",
  "et",
  "fi",
  "fr",
  "de",
  "el",
  "hu",
  "it",
  "lv",
  "lt",
  "mt",
  "pl",
  "pt",
  "ro",
  "sk",
  "sl",
  "es",
  "sv",
  "ru",
  "uk",
] as const;

// The 99 languages multilingual Whisper models transcribe, detecting which one is spoken.
const WHISPER_LANGUAGES = [
  "en",
  "zh",
  "de",
  "es",
  "ru",
  "ko",
  "fr",
  "ja",
  "pt",
  "tr",
  "pl",
  "ca",
  "nl",
  "ar",
  "sv",
  "it",
  "id",
  "hi",
  "fi",
  "vi",
  "he",
  "uk",
  "el",
  "ms",
  "cs",
  "ro",
  "da",
  "hu",
  "ta",
  "no",
  "th",
  "ur",
  "hr",
  "bg",
  "lt",
  "la",
  "mi",
  "ml",
  "cy",
  "sk",
  "te",
  "fa",
  "lv",
  "bn",
  "sr",
  "az",
  "sl",
  "kn",
  "et",
  "mk",
  "br",
  "eu",
  "is",
  "hy",
  "ne",
  "mn",
  "bs",
  "kk",
  "sq",
  "sw",
  "gl",
  "mr",
  "pa",
  "si",
  "km",
  "sn",
  "yo",
  "so",
  "af",
  "oc",
  "ka",
  "be",
  "tg",
  "sd",
  "gu",
  "am",
  "yi",
  "lo",
  "uz",
  "fo",
  "ht",
  "ps",
  "tk",
  "nn",
  "mt",
  "sa",
  "lb",
  "my",
  "bo",
  "tl",
  "mg",
  "as",
  "tt",
  "haw",
  "ln",
  "ha",
  "ba",
  "jv",
  "su",
] as const;

// Dolphin's 40 Eastern languages. It also covers 22 Chinese dialects under "zh".
const DOLPHIN_LANGUAGES = [
  "zh",
  "ja",
  "th",
  "ru",
  "ko",
  "id",
  "vi",
  "yue",
  "hi",
  "ur",
  "ms",
  "uz",
  "ar",
  "fa",
  "bn",
  "ta",
  "te",
  "ug",
  "gu",
  "my",
  "tl",
  "kk",
  "or",
  "ne",
  "mn",
  "km",
  "jv",
  "lo",
  "si",
  "fil",
  "ps",
  "pa",
  "kab",
  "ba",
  "ks",
  "tg",
  "su",
  "mr",
  "ky",
  "az",
] as const;

export const SHERPA_ONNX_MODEL_CATALOG = {
  "parakeet-tdt-0.6b-v2-int8": {
    label: "Parakeet v2",
    description: "Accurate English transcription that runs well on a laptop CPU.",
    languages: ["en"],
    downloadSizeBytes: 482_440_461,
    sha256: "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714",
    ...releaseArchive("sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8"),
    engine: PARAKEET_INT8_ENGINE,
    isDefault: true,
  },
  "parakeet-tdt-110m-en-int8": {
    label: "Parakeet Small",
    description: "Small, fast English model with punctuation. A quick download for any laptop.",
    languages: ["en"],
    downloadSizeBytes: 108_035_095,
    sha256: "f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b",
    ...releaseArchive("sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8"),
    engine: PARAKEET_INT8_ENGINE,
  },
  "parakeet-tdt-0.6b-v3-int8": {
    label: "Parakeet v3",
    description: "Parakeet for 25 European languages, detecting which one you speak.",
    languages: PARAKEET_V3_LANGUAGES,
    downloadSizeBytes: 487_211_443,
    sha256: "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9",
    ...releaseArchive("sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"),
    engine: PARAKEET_INT8_ENGINE,
  },
  "whisper-tiny-en": {
    label: "Whisper Tiny (English)",
    description: "Small English Whisper model. Quick to download, less accurate than Parakeet.",
    languages: ["en"],
    downloadSizeBytes: 118_071_777,
    sha256: "2bd6cf965c8bb3e068ef9fa2191387ee63a9dfa2a4e37582a8109641c20005dd",
    ...releaseArchive("sherpa-onnx-whisper-tiny.en"),
    engine: whisperEngine("tiny.en"),
  },
  "whisper-base": {
    label: "Whisper Base",
    description: "Compact Whisper model for 99 languages, detecting which one you speak.",
    languages: WHISPER_LANGUAGES,
    downloadSizeBytes: 207_557_382,
    sha256: "911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de",
    ...releaseArchive("sherpa-onnx-whisper-base"),
    engine: whisperEngine("base"),
  },
  "whisper-turbo": {
    label: "Whisper Turbo",
    description: "Whisper's most accurate model for 99 languages and Cantonese. Slower on a CPU.",
    languages: [...WHISPER_LANGUAGES, "yue"],
    downloadSizeBytes: 563_790_207,
    sha256: "b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22",
    ...releaseArchive("sherpa-onnx-whisper-turbo"),
    engine: whisperEngine("turbo"),
  },
  "sense-voice-int8": {
    label: "SenseVoice",
    description: "Chinese, Cantonese, English, Japanese and Korean, detecting which one you speak.",
    languages: ["zh", "yue", "en", "ja", "ko"],
    downloadSizeBytes: 165_783_878,
    sha256: "7305f7905bfcf77fa0b39388a313f3da35c68d971661a65475b56fb2162c8e63",
    ...releaseArchive("sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09"),
    engine: { family: "sense_voice", model: "model.int8.onnx", tokens: "tokens.txt" },
  },
  "dolphin-base-int8": {
    label: "Dolphin",
    description: "Small model for 40 Asian and Middle Eastern languages and Chinese dialects.",
    languages: DOLPHIN_LANGUAGES,
    downloadSizeBytes: 80_671_385,
    sha256: "6f23da2303c3c2e5fa6445c450fa2a7133cd57e3da070ae5f97ab9e0dfbb4a54",
    ...releaseArchive("sherpa-onnx-dolphin-base-ctc-multi-lang-int8-2025-04-02"),
    engine: { family: "dolphin", model: "model.int8.onnx", tokens: "tokens.txt" },
  },
  "giga-am-v3-ru": {
    label: "GigaAM v3 (Russian)",
    description: "Russian transcription with punctuation.",
    languages: ["ru"],
    downloadSizeBytes: 170_197_019,
    sha256: "f9620a0099019c6afcee26525ef9ed3297fa50dd5691c1902af0c948fc1a470b",
    ...releaseArchive(
      "sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16",
    ),
    engine: {
      family: "transducer",
      encoder: "encoder.int8.onnx",
      decoder: "decoder.onnx",
      joiner: "joiner.onnx",
      tokens: "tokens.txt",
    },
  },
  "parakeet-tdt-ctc-0.6b-ja-int8": {
    label: "Parakeet (Japanese)",
    description: "Japanese transcription with punctuation.",
    languages: ["ja"],
    downloadSizeBytes: 489_389_564,
    sha256: "4b0a800ef29f4f4c8667339bf6f60d5bfdc2852ddc9dc5741aea65b6f8d1306b",
    ...releaseArchive("sherpa-onnx-nemo-parakeet-tdt_ctc-0.6b-ja-35000-int8"),
    engine: { family: "nemo_ctc", model: "model.int8.onnx", tokens: "tokens.txt" },
  },
} as const satisfies Record<string, SherpaOnnxCatalogEntry>;

export type SherpaOnnxModelId = keyof typeof SHERPA_ONNX_MODEL_CATALOG;
export type LocalSpeechModelId = SherpaOnnxModelId;

const ALL_MODEL_IDS: SherpaOnnxModelId[] = Object.keys(SHERPA_ONNX_MODEL_CATALOG).filter(
  (k): k is SherpaOnnxModelId => k in SHERPA_ONNX_MODEL_CATALOG,
);

function resolveDefaultModelId(): LocalSpeechModelId {
  const match = ALL_MODEL_IDS.find((id) => {
    const entry: SherpaOnnxCatalogEntry = SHERPA_ONNX_MODEL_CATALOG[id];
    return entry.isDefault;
  });
  if (!match) {
    throw new Error("No default speech model configured");
  }
  return match;
}

export const DEFAULT_LOCAL_STT_MODEL = resolveDefaultModelId();

function createModelIdSchema<T extends string>(modelIds: readonly T[]): z.ZodType<T, string> {
  const validIds = new Set<string>(modelIds);
  return z
    .string()
    .trim()
    .toLowerCase()
    .refine((value) => validIds.has(value), {
      message: "Invalid model id",
    })
    .transform((value) => value as T);
}

export const LocalSpeechModelIdSchema = createModelIdSchema(ALL_MODEL_IDS);

export type SherpaOnnxModelSpec = SherpaOnnxCatalogEntry & {
  id: SherpaOnnxModelId;
  // Every file and directory that must exist for the model to count as installed.
  requiredFiles: string[];
};

export function listSherpaOnnxModels(): SherpaOnnxModelSpec[] {
  return ALL_MODEL_IDS.map(getSherpaOnnxModelSpec);
}

export function getSherpaOnnxModelSpec(id: SherpaOnnxModelId): SherpaOnnxModelSpec {
  const spec: SherpaOnnxCatalogEntry | undefined = SHERPA_ONNX_MODEL_CATALOG[id];
  if (!spec) {
    throw new Error(`Unknown local speech model id: ${id}`);
  }
  return {
    id,
    ...spec,
    requiredFiles: engineFiles(spec.engine),
  };
}

// Every path an engine names, so the downloader can verify an install.
export function engineFiles(engine: SttEngine): string[] {
  const { family: _family, ...files } = engine;
  return Object.values(files);
}

export function getLocalSttEngine(id: LocalSpeechModelId): SttEngine {
  return SHERPA_ONNX_MODEL_CATALOG[id].engine;
}
