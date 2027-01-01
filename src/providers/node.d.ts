import type { ConsoleProvider, FileChange, FileEntry, FileSystemProvider } from './types.js';

export interface NodeConsoleOptions {
  readonly input?: AsyncIterable<Uint8Array | string>;
  readonly output?: {write(text: string): unknown};
  readonly error?: {write(text: string): unknown};
}

export class NodeConsoleProvider implements ConsoleProvider {
  constructor(options?: NodeConsoleOptions);
  /** Abort the pending read without disposing the shared input stream. */
  read(signal?: AbortSignal): Promise<string | null>;
  write(text: string): void;
  writeError(text: string): void;
  dispose(): void;
}

interface NodeFileOptions {
  readonly writable?: boolean;
  readonly liveReads?: boolean;
}

/**
 * Read explicitly listed existing files below a trusted directory.
 * Opt in to overwriting those files with writable. Writes are not atomic.
 * liveReads enables explicit fresh reads in addition to the initial snapshot.
 * Other processes must not replace the directory or its contents during use.
 */
export function nodeFiles(root: string, paths: Iterable<string>, options?: NodeFileOptions): NodeFileSystemProvider;

export class NodeFileSystemProvider implements FileSystemProvider {
  constructor(root: string, paths: Iterable<string>, options?: NodeFileOptions);
  readonly writable: boolean;
  canWrite(path: string): boolean;
  readFile?(path: string, signal: AbortSignal): Promise<Uint8Array>;
  load(): Promise<FileEntry[]>;
  validate(changes: readonly FileChange[]): void;
  commit(changes: readonly FileChange[]): Promise<void>;
}
