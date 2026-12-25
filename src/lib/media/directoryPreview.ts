import type { RenDaemonClient } from "../daemon/daemon";
import { fileBaseName, isImageFilePath, normalizePosixPath } from "../links";
import type { FilePreviewTarget } from "./filePreview";
import type { LightboxGallery } from "./lightboxGallery";

export type DirectoryEntry = Awaited<
  ReturnType<RenDaemonClient["listDirectory"]>
>["entries"][number];

const NAME_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const isDirectory = (entry: DirectoryEntry) => entry.kind === "directory";

export const isImageEntry = (entry: DirectoryEntry) =>
  !isDirectory(entry) && isImageFilePath(entry.name);

export function sortDirectoryEntries(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  return entries
    .slice()
    .sort(
      (a, b) =>
        Number(isDirectory(b)) - Number(isDirectory(a)) || NAME_ORDER.compare(a.name, b.name),
    );
}

const directoryPrefix = (directory: string) => {
  const normalized = normalizePosixPath(directory);
  return normalized === "/" ? "/" : `${normalized}/`;
};

export function joinChildPath(directory: string, name: string): string {
  return directoryPrefix(directory) + name;
}

export function childNameWithin(directory: string, path: string): string | null {
  const prefix = directoryPrefix(directory);
  return path.startsWith(prefix) ? path.slice(prefix.length).split("/")[0] || null : null;
}

export function childTarget(
  directory: FilePreviewTarget,
  entry: DirectoryEntry,
): FilePreviewTarget {
  return {
    path: joinChildPath(directory.path, entry.name),
    line: null,
    endLine: null,
    origin: directory.origin,
    kind: entry.kind,
  };
}

export function directoryImageGallery(
  directory: FilePreviewTarget,
  entries: readonly DirectoryEntry[],
  clicked: DirectoryEntry,
): LightboxGallery {
  const images = entries.filter(isImageEntry);
  return {
    items: images.map((entry) => {
      const { path, origin } = childTarget(directory, entry);
      return { src: "", alt: fileBaseName(path), file: { path, origin } };
    }),
    index: Math.max(
      0,
      images.findIndex((entry) => entry.name === clicked.name),
    ),
  };
}
