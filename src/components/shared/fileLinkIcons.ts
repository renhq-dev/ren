import Braces from "@lucide/solid/icons/braces";
import CodeXml from "@lucide/solid/icons/code-xml";
import File from "@lucide/solid/icons/file";
import FileText from "@lucide/solid/icons/file-text";
import Folder from "@lucide/solid/icons/folder";
import Image from "@lucide/solid/icons/image";
import Table2 from "@lucide/solid/icons/table-2";
import Terminal from "@lucide/solid/icons/terminal";
import type { classifyFileLinkKind } from "../../lib/links";

const icons = {
  code: CodeXml,
  config: Braces,
  doc: FileText,
  fallback: File,
  folder: Folder,
  image: Image,
  shell: Terminal,
  table: Table2,
} satisfies Record<ReturnType<typeof classifyFileLinkKind>, typeof File>;

function isFileKind(kind: string): kind is keyof typeof icons {
  return Object.hasOwn(icons, kind);
}

export function fileLinkIcon(kind: string | undefined) {
  return kind && isFileKind(kind) ? icons[kind] : File;
}
