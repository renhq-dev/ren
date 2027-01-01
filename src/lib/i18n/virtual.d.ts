declare module "virtual:ren-i18n/*" {
  export const catalog: Readonly<
    Record<
      string,
      string | Readonly<Partial<Record<Intl.LDMLPluralRule, string>> & { readonly other: string }>
    >
  >;
}
