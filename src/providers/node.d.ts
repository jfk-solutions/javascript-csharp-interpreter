import type { FileChange, FileEntry, FileSystemProvider } from './index.js';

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
