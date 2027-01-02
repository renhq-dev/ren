export interface PostCssPosition {
  line?: number;
}

interface PostCssNodeBase {
  parent?: PostCssNode;
  source?: { start?: PostCssPosition };
  nodes?: readonly PostCssNode[];
}

export interface PostCssRule extends PostCssNodeBase {
  type: "rule";
  selector: string;
}

export interface PostCssAtRule extends PostCssNodeBase {
  type: "atrule";
  name: string;
  params: string;
}

export interface PostCssDecl extends PostCssNodeBase {
  type: "decl";
  prop: string;
  value: string;
}

export interface PostCssComment extends PostCssNodeBase {
  type: "comment";
  text: string;
}

export interface PostCssRoot extends PostCssNodeBase {
  type: "root";
  walk(callback: (node: PostCssNode) => void): void;
}

export type PostCssNode = PostCssRule | PostCssAtRule | PostCssDecl | PostCssComment | PostCssRoot;

export interface PostCssApi {
  parse(css: string, opts?: { from?: string }): PostCssRoot;
}

export interface SelectorPartNode {
  type: string;
  value?: string;
  attribute?: string;
  nodes?: readonly SelectorNode[];
  toString(): string;
}

export interface SelectorNode {
  type: "selector";
  nodes: readonly SelectorPartNode[];
  toString(): string;
}

export interface SelectorRootNode {
  nodes: readonly SelectorNode[];
}

export type SelectorParserFactory = () => {
  astSync(selector: string): SelectorRootNode;
};

export declare const postcss: PostCssApi;
export declare const createSelectorParser: SelectorParserFactory;
