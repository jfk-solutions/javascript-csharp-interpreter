import type {FileChange,FileSystemProvider,HttpProvider} from './types.js';
import type {HttpTransportRequest,HttpTransportResponse} from '../index.js';

/** Explicit HTTP(S) origins only. Requests omit credentials and reject redirects.
 * Bodies are limited to 1 MiB. Responses are decoded as UTF-8. */
export class FetchProvider implements HttpProvider {
  constructor(options: {readonly origins: Iterable<string>; readonly fetch?: typeof globalThis.fetch});
  readonly request: (request: HttpTransportRequest) => Promise<HttpTransportResponse>;
}

/** Download only the specified files below baseURL. 1 MiB per file, 16 MiB total. */
export class HttpFileSystemProvider implements FileSystemProvider {
  constructor(baseURL: string, paths: Iterable<string>, options?: {
    readonly fetch?: typeof globalThis.fetch;
    /** Host-supplied signal shared by every load. Once aborted, future loads need a new provider. */
    readonly signal?: AbortSignal;
  });
  readonly writable: false;
  load(): Promise<[string,Uint8Array][]>;
  validate(changes: readonly FileChange[]): void;
  commit(changes: readonly FileChange[]): Promise<void>;
}
