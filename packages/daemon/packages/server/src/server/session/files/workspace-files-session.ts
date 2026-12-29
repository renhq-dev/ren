import type pino from "pino";
import type { SessionDelivery } from "../owned-subscriptions/index.js";
import { getErrorMessage } from "@ren/protocol/error-utils";
import {
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ren/protocol/binary-frames/index";
import type {
  FileExplorerRequest,
  FileUploadRequest,
  SessionOutboundMessage,
} from "../../messages.js";
import { FileUploadStore } from "../../file-upload/index.js";
import { listDirectoryEntries, streamExplorerFile } from "../../file-explorer/service.js";
import { DAEMON_STATE_ACCESS_MESSAGE, type DaemonStateGuard } from "../../daemon-state-guard.js";

/**
 * What a workspace file-access request reaches outside its own domain: the
 * outbound message channel (text + binary).
 */
export interface WorkspaceFilesSessionHost {
  emit(msg: SessionOutboundMessage, source?: object): void;
  emitBinary(frame: Uint8Array, source?: object): Promise<void>;
  isFilePathAllowed?(cwd: string, relativePath?: string): boolean;
}

export interface WorkspaceFilesSessionOptions {
  host: WorkspaceFilesSessionHost;
  renHome: string;
  daemonState: DaemonStateGuard;
  logger: pino.Logger;
}

/**
 * A client's workspace file-access surface: browsing directories, reading file
 * contents (binary frames), and receiving uploads. It owns the upload store and reaches no
 * workspace-git, registry, or subscription state — file I/O scoped to a cwd is
 * the whole concern. Every request is refused when its path resolves into the
 * daemon's own state, whatever cwd the client names.
 */
export class WorkspaceFilesSession {
  private readonly host: WorkspaceFilesSessionHost;
  private readonly logger: pino.Logger;
  private readonly fileUploads: FileUploadStore;
  private readonly daemonState: DaemonStateGuard;

  constructor(options: WorkspaceFilesSessionOptions) {
    this.host = options.host;
    this.logger = options.logger;
    this.fileUploads = new FileUploadStore({ renHome: options.renHome });
    this.daemonState = options.daemonState;
  }

  private reachesDaemonState(cwd: string, relativePath: string): boolean {
    return this.daemonState.reachesDaemonState({ cwd, relativePath });
  }

  private assertOutsideDaemonState(cwd: string, relativePath: string): void {
    if (this.reachesDaemonState(cwd, relativePath)) throw new Error(DAEMON_STATE_ACCESS_MESSAGE);
  }

  async handleFileExplorerRequest(request: FileExplorerRequest, source?: object): Promise<void> {
    const { cwd: workspaceCwd, path: requestedPath = ".", mode, requestId } = request;
    const cwd = workspaceCwd.trim();
    if (!cwd) {
      this.host.emit(
        {
          type: "file_explorer_response",
          payload: {
            cwd: workspaceCwd,
            path: requestedPath,
            mode,
            directory: null,
            error: "cwd is required",
            requestId,
          },
        },
        source,
      );
      return;
    }

    try {
      this.assertOutsideDaemonState(cwd, requestedPath);
      if (mode === "list") {
        const listed = await listDirectoryEntries({
          root: cwd,
          relativePath: requestedPath,
        });
        const directory = {
          ...listed,
          entries: listed.entries.filter(
            (entry) =>
              !this.reachesDaemonState(cwd, entry.path) &&
              this.host.isFilePathAllowed?.(cwd, entry.path) !== false,
          ),
        };

        this.host.emit(
          {
            type: "file_explorer_response",
            payload: {
              cwd,
              path: directory.path,
              mode,
              directory,
              error: null,
              requestId,
            },
          },
          source,
        );
        return;
      }

      await streamExplorerFile(
        { root: cwd, relativePath: requestedPath, maxBytes: request.maxBytes },
        async (file) => {
          await this.host.emitBinary(
            encodeFileTransferFrame({
              opcode: FileTransferOpcode.FileBegin,
              requestId,
              metadata: {
                mime: file.mimeType,
                size: file.size,
                encoding: file.encoding,
                modifiedAt: file.modifiedAt,
                revision: file.revision,
              },
            }),
            source,
          );
          for await (const chunk of file.chunks) {
            await this.host.emitBinary(
              encodeFileTransferFrame({
                opcode: FileTransferOpcode.FileChunk,
                requestId,
                payload: chunk,
              }),
              source,
            );
          }
          await this.host.emitBinary(
            encodeFileTransferFrame({
              opcode: FileTransferOpcode.FileEnd,
              requestId,
            }),
            source,
          );
        },
      );
    } catch (error) {
      this.logger.error(
        { err: error, cwd, path: requestedPath },
        `Failed to fulfill file explorer request for workspace ${cwd}`,
      );
      this.host.emit(
        {
          type: "file_explorer_response",
          payload: {
            cwd,
            path: requestedPath,
            mode,
            directory: null,
            error: getErrorMessage(error),
            requestId,
          },
        },
        source,
      );
    }
  }

  handleFileUploadRequest(request: FileUploadRequest, ownership: SessionDelivery): void {
    let cancel: (() => Promise<void>) | undefined;
    const operation = ownership.operation(
      (message) =>
        message.type === "file.upload.response" && message.payload.requestId === request.requestId,
      () => cancel?.(),
    );
    cancel = this.fileUploads.beginUpload(request, operation.source, (response) => {
      if (response) operation.emit(response);
      void operation
        .release()
        .catch((error) => this.logger.error({ err: error }, "Upload cleanup failed"));
    });
  }

  async handleFileTransferFrame(frame: FileTransferFrame, source: object): Promise<void> {
    await this.fileUploads.receiveFrame(frame, source);
  }
}
