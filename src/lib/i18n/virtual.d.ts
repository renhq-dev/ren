declare module "virtual:ren-i18n/en-XA" {
  export const catalog: Readonly<
    Record<
      string,
      string | Readonly<Partial<Record<Intl.LDMLPluralRule, string>> & { readonly other: string }>
    >
  >;
}
