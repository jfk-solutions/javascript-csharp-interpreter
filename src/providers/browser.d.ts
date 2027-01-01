import type {FileChange,FileEntry,FileSystemProvider} from './index.js';

interface BrowserFileOptions {
  readonly writable?: boolean;
  /** Expose readFile to reopen authorized paths on demand. */
  readonly liveReads?: boolean;
}

/**
 * Load existing files under a browser directory handle by explicit absolute
 * virtual path. Opt in to overwrites with writable. Each file closes separately,
 * so a later I/O failure can leave earlier overwrites in place.
 */
export function browserFiles(
  directoryHandle: FileSystemDirectoryHandle,
  paths: Iterable<string>,
  options?: BrowserFileOptions
): FileSystemProvider;

export class BrowserFileSystemProvider implements FileSystemProvider {
  constructor(directoryHandle: FileSystemDirectoryHandle, paths: Iterable<string>, options?: BrowserFileOptions);
  readonly writable: boolean;
  canWrite(path: string): boolean;
  readFile?(path: string, signal: AbortSignal): Promise<Uint8Array>;
  load(): Promise<FileEntry[]>;
  validate(changes: readonly FileChange[]): void;
  commit(changes: readonly FileChange[]): Promise<void>;
}
