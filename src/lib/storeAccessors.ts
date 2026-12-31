import type { Accessor, SourceAccessor } from "solid-js";

export type StoreAccessors<T> = {
  [K in keyof T]: T[K] extends SourceAccessor<infer V> ? Accessor<V> : T[K];
};
