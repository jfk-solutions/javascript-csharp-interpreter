import type {FileEntry,FileChange,FileSystemProvider} from './types.js';

/** Each disjoint mount exposes its provider's root beneath an absolute virtual directory.
 * All batches are validated before publication. Publication is not atomic across providers. */
export declare class MountFileSystem implements FileSystemProvider {
  constructor(mounts:Readonly<Record<string,FileSystemProvider>>);
  readonly writable:boolean;
  readonly readFile?: (path:string,signal:AbortSignal)=>Promise<Uint8Array | undefined>;
  canWrite(path:string):boolean;
  load():Promise<FileEntry[]>;
  validate(changes:readonly FileChange[]):void;
  commit(changes:readonly FileChange[]):Promise<void>;
}
