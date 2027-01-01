import type { HttpTransportRequest, HttpTransportResponse, VirtualWebSocketPeer, VirtualHttpRegistration } from '../index.js';
export type {
  HttpTransportRequest, HttpTransportResponse, VirtualHttpRegistration, VirtualHttpRequest,
  VirtualHttpResponse, VirtualWebSocketPeer, VirtualWebSocketFrame
} from '../index.js';

export type FileEntry = readonly [path: string, data?: string | Uint8Array | {readonly byteLength: number}];
export type FileChange =
  | {readonly kind: 'write'; readonly path: string; readonly data: Uint8Array}
  | {readonly kind: 'delete' | 'mkdir' | 'rmdir'; readonly path: string};
export interface FileSystemProvider {
  readonly writable?: boolean;
  load(): Iterable<FileEntry> | Promise<Iterable<FileEntry>>;
  canWrite?(path: string): boolean;
  validate?(changes: readonly FileChange[]): void;
  commit?(changes: readonly FileChange[]): void | Promise<void>;
  /** Live read. Stop pending work when the calling entry or its session is disposed.
   * Return undefined to use the snapshot. The signal does not govern load or commit. */
  readFile?(path: string, signal: AbortSignal): Promise<Uint8Array | undefined>;
}
export interface ConsoleKeyInfo {
  readonly key: string;
  readonly keyChar: string;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly control?: boolean;
}
/** Input calls share the calling entry's lifetime signal. On disposal, cancel its
 * pending reads and leave the input source available to other entries. */
export interface ConsoleProvider {
  write?(text: string): void;
  writeError?(text: string): void;
  /** Supply a chunk of input, including line endings, or null at end of input. */
  read?(signal: AbortSignal): string | null | Promise<string | null>;
  /** Supply a single line without its terminator, or null at end of input. */
  readLine?(signal: AbortSignal): string | null | Promise<string | null>;
  /** Read one key independently of buffered text. Suppress echo when intercept is true. */
  readKey?(intercept: boolean, signal: AbortSignal): ConsoleKeyInfo | Promise<ConsoleKeyInfo>;
  keyAvailable?(): boolean;
}
export interface HttpProvider {
  /** Forward request.signal to the transport through completion of the response body. */
  request(request: HttpTransportRequest): HttpTransportResponse | Promise<HttpTransportResponse>;
}
export interface HttpListenerProvider {
  /** Register routes for this listener start and remove them when listener.signal aborts. */
  register(listener: VirtualHttpRegistration): void;
}
/** Each pending read and write has its own signal. Remove abort handlers when that
 * operation settles. Closing the client cancels both directions. */
export interface TcpPeer {
  read(count: number, signal?: AbortSignal): Promise<Uint8Array>;
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  close(): void;
}
export interface TcpEndpoint {
  readonly host: string;
  readonly port: number;
  /** Cancels only the connection attempt. After connecting, release resources on peer.close(). */
  readonly signal: AbortSignal;
}
export interface TcpProvider {
  connect(endpoint: TcpEndpoint): Promise<TcpPeer>;
}
export interface WebSocketEndpoint {
  readonly url: string;
  readonly protocols: readonly string[];
  /** Covers the handshake and the connected socket. Release both on abort.
   * Cancelling a pending operation can terminate the entire socket. */
  readonly signal: AbortSignal;
}
export interface WebSocketProvider {
  connect(endpoint: WebSocketEndpoint): Promise<VirtualWebSocketPeer>;
}
export interface Providers {
  filesystem?: FileSystemProvider;
  console?: ConsoleProvider;
  http?: HttpProvider;
  httpListener?: HttpListenerProvider;
  tcp?: TcpProvider;
  websocket?: WebSocketProvider;
}
