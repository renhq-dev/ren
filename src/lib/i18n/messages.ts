import {
  createFormatters,
  getNumberFormat,
  getPluralRules,
  type LocaleFormatters,
} from "./format.ts";
import { PSEUDO_LOCALE, type RuntimeLocale } from "./locales.ts";
import type { PlainMessageArgs, PlainMessageKey, RichMessageKey } from "./generated/types.ts";

export type PluralCategory = Intl.LDMLPluralRule;

export const PLURAL_CATEGORIES: readonly PluralCategory[] = [
  "zero",
  "one",
  "two",
  "few",
  "many",
  "other",
];

type PluralMessage = Readonly<Partial<Record<PluralCategory, string>> & { readonly other: string }>;

export type CompiledMessage = string | PluralMessage;

export type CompiledCatalog = Readonly<Record<string, CompiledMessage>>;

type MessageParamValue = string | number;

export type MessageParams = Readonly<Record<string, MessageParamValue>>;

type PlainToken =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "param"; readonly name: string };

export type RichNode =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "param"; readonly name: string }
  | {
      readonly type: "slot";
      readonly name: string;
      readonly children: readonly RichNode[];
    };

export type ZeroParamKey = {
  [K in PlainMessageKey]: [PlainMessageArgs[K]] extends [never] ? K : never;
}[PlainMessageKey];

export type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

export type PlainTranslateArgs<K extends PlainMessageKey> = [PlainMessageArgs[K]] extends [never]
  ? []
  : [params: UnionToIntersection<PlainMessageArgs[K]>];

export type TranslateFn = <K extends PlainMessageKey>(
  key: K,
  ...args: PlainTranslateArgs<K>
) => string;

export interface Translator {
  readonly locale: RuntimeLocale;
  readonly formatLocale: string;
  readonly t: TranslateFn;
  readonly formatKey: (key: string, params?: MessageParams) => string;
  readonly format: LocaleFormatters;
  readonly resolveRichTemplate: (key: RichMessageKey) => string;
  readonly hasKey: (key: string) => boolean;
}

interface CreateTranslatorOptions {
  readonly locale: RuntimeLocale;
  readonly formatLocale?: string;
  readonly catalog: CompiledCatalog;
  readonly fallbackCatalog?: CompiledCatalog;
  readonly fallbackLocale?: RuntimeLocale;
}

const PARAM_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const SLOT_NAME_RE = /^[a-z][a-zA-Z0-9_]*$/;
const MAX_RICH_SLOT_DEPTH = 32;

export function parsePlainMessage(template: string): readonly PlainToken[] {
  const tokens: PlainToken[] = [];
  let text = "";
  let i = 0;

  const flushText = () => {
    if (text.length > 0) {
      tokens.push({ type: "text", value: text });
      text = "";
    }
  };

  while (i < template.length) {
    const ch = template[i];
    if (ch === "{") {
      if (template[i + 1] === "{") {
        text += "{";
        i += 2;
        continue;
      }
      const closeIndex = template.indexOf("}", i + 1);
      if (closeIndex === -1) {
        throw new Error(`Unclosed placeholder in message: ${JSON.stringify(template)}`);
      }
      const name = template.slice(i + 1, closeIndex);
      if (!PARAM_NAME_RE.test(name)) {
        throw new Error(`Invalid placeholder "${name}" in message: ${JSON.stringify(template)}`);
      }
      flushText();
      tokens.push({ type: "param", name });
      i = closeIndex + 1;
      continue;
    }
    if (ch === "}") {
      if (template[i + 1] === "}") {
        text += "}";
        i += 2;
        continue;
      }
      throw new Error(`Unmatched "}" in message: ${JSON.stringify(template)}`);
    }
    text += ch;
    i++;
  }

  flushText();
  return tokens;
}

export function extractPlainParams(template: string): readonly string[] {
  const names = new Set<string>();
  for (const token of parsePlainMessage(template)) {
    if (token.type === "param") names.add(token.name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

export function parseRichMessage(template: string): readonly RichNode[] {
  interface Frame {
    readonly name: string | null;
    readonly children: RichNode[];
  }

  const stack: Frame[] = [{ name: null, children: [] }];
  let textBuffer = "";
  let i = 0;

  const pushPlainText = (raw: string) => {
    if (!raw) return;
    const frame = stack[stack.length - 1];
    if (!frame) return;
    for (const token of parsePlainMessage(raw)) {
      frame.children.push(token);
    }
  };

  const flushText = () => {
    if (textBuffer.length > 0) {
      pushPlainText(textBuffer);
      textBuffer = "";
    }
  };

  while (i < template.length) {
    const ch = template[i];
    if (ch === "<") {
      flushText();
      const closeAngle = template.indexOf(">", i + 1);
      if (closeAngle === -1) {
        throw new Error(`Unclosed tag in rich message: ${JSON.stringify(template)}`);
      }
      const rawTag = template.slice(i + 1, closeAngle);
      if (rawTag.startsWith("/")) {
        const name = rawTag.slice(1);
        if (!SLOT_NAME_RE.test(name)) {
          throw new Error(`Invalid closing slot tag "</${name}>" in rich message`);
        }
        const top = stack[stack.length - 1];
        if (!top || top.name !== name) {
          throw new Error(
            `Unbalanced closing tag "</${name}>" in rich message: ${JSON.stringify(template)}`,
          );
        }
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent) {
          parent.children.push({ type: "slot", name, children: top.children });
        }
      } else {
        if (!SLOT_NAME_RE.test(rawTag)) {
          throw new Error(
            `Invalid opening slot tag "<${rawTag}>" (attributes and raw HTML are forbidden) in rich message`,
          );
        }
        if (stack.some((frame) => frame.name === rawTag)) {
          throw new Error(`Nested duplicate slot "<${rawTag}>" in rich message`);
        }
        if (stack.length - 1 >= MAX_RICH_SLOT_DEPTH) {
          throw new Error("rich_slot_depth_exceeded");
        }
        stack.push({ name: rawTag, children: [] });
      }
      i = closeAngle + 1;
      continue;
    }
    if (ch === ">") {
      throw new Error(`Unexpected ">" in rich message: ${JSON.stringify(template)}`);
    }
    textBuffer += ch;
    i++;
  }

  flushText();
  if (stack.length !== 1) {
    const unclosed = stack[stack.length - 1]?.name ?? "";
    throw new Error(`Unclosed slot tag "<${unclosed}>" in rich message`);
  }

  return stack[0]?.children ?? [];
}

export function extractRichStructure(template: string): {
  readonly params: readonly string[];
  readonly slots: readonly string[];
} {
  const params = new Set<string>();
  const slots = new Set<string>();

  const walkNodes = (nodes: readonly RichNode[]) => {
    for (const node of nodes) {
      if (node.type === "param") {
        params.add(node.name);
      } else if (node.type === "slot") {
        slots.add(node.name);
        walkNodes(node.children);
      }
    }
  };

  walkNodes(parseRichMessage(template));
  return {
    params: [...params].sort((a, b) => a.localeCompare(b)),
    slots: [...slots].sort((a, b) => a.localeCompare(b)),
  };
}

export function selectPluralCategory(locale: RuntimeLocale, count: number): PluralCategory {
  const effectiveLocale = locale === PSEUDO_LOCALE ? "en" : locale;
  return getPluralRules(effectiveLocale).select(count);
}

export function selectPluralBranch(
  locale: RuntimeLocale,
  message: PluralMessage,
  count: number,
): string {
  const category = selectPluralCategory(locale, count);
  return (Object.hasOwn(message, category) ? message[category] : undefined) ?? message.other;
}

export function formatParamValue(
  value: MessageParamValue,
  numberFormat?: Intl.NumberFormat,
): string {
  if (typeof value === "number") {
    return numberFormat ? numberFormat.format(value) : String(value);
  }
  return value;
}

export function formatPlainTemplate(
  template: string,
  params?: MessageParams,
  numberFormat?: Intl.NumberFormat,
): string {
  let out = "";
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch === "{") {
      if (template[i + 1] === "{") {
        out += "{";
        i += 2;
        continue;
      }
      const closeIndex = template.indexOf("}", i + 1);
      if (closeIndex === -1) {
        out += template.slice(i);
        break;
      }
      const name = template.slice(i + 1, closeIndex);
      if (params && typeof params === "object" && Object.hasOwn(params, name)) {
        const value = params[name];
        if (value !== undefined) {
          out += formatParamValue(value, numberFormat);
        } else {
          out += `{${name}}`;
        }
      } else {
        out += `{${name}}`;
      }
      i = closeIndex + 1;
      continue;
    }
    if (ch === "}" && template[i + 1] === "}") {
      out += "}";
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function isPluralMessage(entry: CompiledMessage): entry is PluralMessage {
  return typeof entry !== "string";
}

function formatCompiledMessage(
  locale: RuntimeLocale,
  formatLocale: string,
  entry: CompiledMessage,
  params?: MessageParams,
): string {
  const numberFormat = getNumberFormat(formatLocale);
  if (isPluralMessage(entry)) {
    const rawCount =
      params && typeof params === "object" && Object.hasOwn(params, "count")
        ? params.count
        : undefined;
    const count = typeof rawCount === "number" ? rawCount : Number(rawCount ?? 0);
    const branch = selectPluralBranch(locale, entry, Number.isFinite(count) ? count : 0);
    return formatPlainTemplate(branch, params, numberFormat);
  }
  return formatPlainTemplate(entry, params, numberFormat);
}

export function createTranslator(options: CreateTranslatorOptions): Translator {
  const { locale, catalog, fallbackCatalog, fallbackLocale = "en" } = options;
  const effectiveFormatLocale = options.formatLocale ?? (locale === PSEUDO_LOCALE ? "en" : locale);
  const format = createFormatters(locale, effectiveFormatLocale);

  const lookup = (
    key: string,
  ): { readonly entry: CompiledMessage; readonly locale: RuntimeLocale } | undefined => {
    if (Object.hasOwn(catalog, key)) {
      const entry = catalog[key];
      if (entry !== undefined) return { entry, locale };
    }
    if (fallbackCatalog && Object.hasOwn(fallbackCatalog, key)) {
      const entry = fallbackCatalog[key];
      if (entry !== undefined) return { entry, locale: fallbackLocale };
    }
    return undefined;
  };

  const formatKey = (key: string, params?: MessageParams): string => {
    const resolved = lookup(key);
    if (resolved === undefined) return key;
    return formatCompiledMessage(resolved.locale, effectiveFormatLocale, resolved.entry, params);
  };

  const translate: TranslateFn = <K extends PlainMessageKey>(
    key: K,
    ...args: PlainTranslateArgs<K>
  ): string => formatKey(key, args[0] as MessageParams | undefined);

  const resolveRichTemplate = (key: RichMessageKey): string => {
    const resolved = lookup(key);
    if (resolved && typeof resolved.entry === "string") return resolved.entry;
    return key;
  };

  const hasKey = (key: string): boolean => lookup(key) !== undefined;

  return Object.freeze({
    locale,
    formatLocale: effectiveFormatLocale,
    t: translate,
    formatKey,
    format,
    resolveRichTemplate,
    hasKey,
  });
}

let readActiveTranslator: (() => Translator) | null = null;
const EMPTY_FALLBACK_TRANSLATOR: Translator = createTranslator({
  locale: "en",
  formatLocale: "en",
  catalog: Object.freeze({}),
});

export function registerActiveTranslatorReader(reader: () => Translator): void {
  readActiveTranslator = reader;
}

export function getActiveTranslator(): Translator {
  return readActiveTranslator?.() ?? EMPTY_FALLBACK_TRANSLATOR;
}
