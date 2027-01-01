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
  readFile?(path: string, signal: AbortSignal): Promise<Uint8Array | undefined>;
}
export interface ConsoleKeyInfo {
  readonly key: string;
  readonly keyChar: string;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly control?: boolean;
}
export interface ConsoleProvider {
  write?(text: string): void;
  writeError?(text: string): void;
  /** Supply a chunk of input, including line endings, or null at end of input. */
  read?(signal: AbortSignal): string | null | Promise<string | null>;
  /** Supply a single line without its terminator, or null at end of input. */
  readLine?(signal: AbortSignal): string | null | Promise<string | null>;
  readKey?(intercept: boolean, signal: AbortSignal): ConsoleKeyInfo | Promise<ConsoleKeyInfo>;
  keyAvailable?(): boolean;
}
export interface HttpProvider {
  request(request: HttpTransportRequest): HttpTransportResponse | Promise<HttpTransportResponse>;
}
export interface HttpListenerProvider {
  register(listener: VirtualHttpRegistration): void;
}
export interface TcpPeer {
  read(count: number, signal?: AbortSignal): Promise<Uint8Array>;
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  close(): void;
}
export interface TcpEndpoint {
  readonly host: string;
  readonly port: number;
  readonly signal: AbortSignal;
}
export interface TcpProvider {
  connect(endpoint: TcpEndpoint): Promise<TcpPeer>;
}
export interface WebSocketEndpoint {
  readonly url: string;
  readonly protocols: readonly string[];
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
