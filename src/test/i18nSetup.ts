import { LAZY_I18N_NAMESPACES } from "../lib/i18n/namespaces.ts";
import { ensureI18nNamespaces, initI18n } from "../lib/i18n/runtime";

await initI18n();
await ensureI18nNamespaces(LAZY_I18N_NAMESPACES);
