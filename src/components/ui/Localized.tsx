import { createMemo, type JSX } from "solid-js";
import type {
  PlainMessageArgs,
  PlainMessageKey,
  RichMessageKey,
  RichMessageSpec,
} from "../../lib/i18n/generated/types.ts";
import {
  formatParamValue,
  parseRichMessage,
  type MessageParams,
  type RichNode,
  type Translator,
} from "../../lib/i18n/messages.ts";
import { getNumberFormat } from "../../lib/i18n/format.ts";
import { i18n } from "../../lib/i18n/runtime";

export type ZeroParamKey = {
  [K in PlainMessageKey]: [PlainMessageArgs[K]] extends [never] ? K : never;
}[PlainMessageKey];

export type RichSlotRenderer = (children: JSX.Element) => JSX.Element;

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

type RichParamsProp<K extends RichMessageKey> = [RichMessageSpec[K]["params"]] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: UnionToIntersection<RichMessageSpec[K]["params"]> };

type RichSlotsProp<K extends RichMessageKey> = [RichMessageSpec[K]["slots"]] extends [never]
  ? { readonly slots?: Readonly<Record<string, RichSlotRenderer>> }
  : { readonly slots: Readonly<Record<RichMessageSpec[K]["slots"], RichSlotRenderer>> };

export type LocalizedProps<K extends RichMessageKey> = {
  readonly id: K;
  readonly translator?: Translator;
} & RichParamsProp<K> &
  RichSlotsProp<K>;

const MAX_AST_CACHE = 256;
const astCache = new Map<string, readonly RichNode[]>();

function getParsedRichNodes(template: string): readonly RichNode[] {
  const cached = astCache.get(template);
  if (cached) {
    astCache.delete(template);
    astCache.set(template, cached);
    return cached;
  }
  let parsed: readonly RichNode[];
  try {
    parsed = parseRichMessage(template);
  } catch {
    parsed = [{ type: "text", value: template }];
  }
  if (astCache.size >= MAX_AST_CACHE) {
    const oldest = astCache.keys().next();
    if (!oldest.done) astCache.delete(oldest.value);
  }
  astCache.set(template, parsed);
  return parsed;
}

function renderNodes(
  nodes: readonly RichNode[],
  params: MessageParams | undefined,
  slots: Readonly<Record<string, RichSlotRenderer>> | undefined,
  numberFormat: Intl.NumberFormat,
): JSX.Element {
  return nodes.map((node): JSX.Element => {
    if (node.type === "text") return node.value;
    if (node.type === "param") {
      if (params && Object.hasOwn(params, node.name)) {
        const value = params[node.name];
        if (value !== undefined) return formatParamValue(value, numberFormat);
      }
      return `{${node.name}}`;
    }
    const renderedChildren = renderNodes(node.children, params, slots, numberFormat);
    const renderer = slots && Object.hasOwn(slots, node.name) ? slots[node.name] : undefined;
    return renderer ? renderer(renderedChildren) : renderedChildren;
  });
}

export function Localized<K extends RichMessageKey>(props: LocalizedProps<K>): JSX.Element {
  const activeTranslator = createMemo(() => props.translator ?? i18n());
  const content = createMemo(() => {
    const translator = activeTranslator();
    const template = translator.resolveRichTemplate(props.id);
    const nodes = getParsedRichNodes(template);
    const numberFormat = getNumberFormat(translator.formatLocale);
    const params = props.params as MessageParams | undefined;
    const slots = props.slots as Readonly<Record<string, RichSlotRenderer>> | undefined;
    return renderNodes(nodes, params, slots, numberFormat);
  });

  return <>{content()}</>;
}
