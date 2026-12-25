declare module "virtual:ren-whats-new/*" {
  type InlineNode =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "code"; readonly text: string }
    | { readonly kind: "strong"; readonly children: readonly InlineNode[] }
    | { readonly kind: "link"; readonly href: string; readonly children: readonly InlineNode[] };

  export const notes: {
    readonly version: string;
    readonly locale: string;
    readonly date: string | null;
    readonly sourceDigest: string;
    readonly intro: readonly (readonly InlineNode[])[];
    readonly groups: readonly {
      readonly id: string;
      readonly heading: string;
      readonly items: readonly {
        readonly id: string;
        readonly title: readonly InlineNode[] | null;
        readonly paragraphs: readonly (readonly InlineNode[])[];
      }[];
    }[];
  } | null;
}
