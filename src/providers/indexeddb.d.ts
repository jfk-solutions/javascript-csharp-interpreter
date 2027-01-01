import type {FileChange,FileEntry,FileSystemProvider} from './index.js';

/** Persistent virtual files in a dedicated IndexedDB database on this origin. */
export class IndexedDbFileSystemProvider implements FileSystemProvider {
  constructor(databaseName: string, options?: {readonly indexedDB?: IDBFactory});
  readonly writable: true;
  load(): Promise<FileEntry[]>;
  /** Check the batch format. Directory conflicts are checked inside commit. */
  validate(changes: readonly FileChange[]): void;
  /** Publish all changes in one read/write transaction. */
  commit(changes: readonly FileChange[]): Promise<void>;
}
