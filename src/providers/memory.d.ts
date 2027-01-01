import type {FileChange,FileEntry,FileSystemProvider} from './index.js';

/** In-memory virtual files. Each load returns independent byte arrays. */
export class MemoryFileSystemProvider implements FileSystemProvider {
  constructor(entries?: Iterable<FileEntry>);
  readonly writable: true;
  load(): FileEntry[];
  /** Check a complete batch against the current tree without changing it. */
  validate(changes: readonly FileChange[]): void;
  /** Publish all changes together, or leave the previous tree intact. */
  commit(changes: readonly FileChange[]): void;
}
