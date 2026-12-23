import { createContext, type Accessor } from "solid-js";
import type { RegisteredAlternateAccount } from "./accountRegistry";
import type { HarnessCatalogEntry } from "./models";

export interface HarnessScope {
  catalog: Accessor<readonly HarnessCatalogEntry[]>;
  alternateAccounts?: Accessor<readonly RegisteredAlternateAccount[]>;
}

export const HarnessScopeContext = createContext<HarnessScope | null>(null);
