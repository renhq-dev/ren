declare module "virtual:ren-whats-new/*" {
  export const notes: {
    readonly version: string;
    readonly locale: string;
    readonly date: string | null;
    readonly sourceDigest: string;
    readonly markdown: string;
  } | null;
}
