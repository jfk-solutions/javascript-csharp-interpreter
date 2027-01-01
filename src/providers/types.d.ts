import type { HttpTransportRequest, HttpTransportResponse, VirtualWebSocketPeer, VirtualHttpRegistration } from '../index.js';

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
export interface TcpPeer {
  read(count: number, signal?: AbortSignal): Promise<Uint8Array>;
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  close(): void;
}
export interface TcpProvider {
  connect(endpoint: {host:string; port:number; signal:AbortSignal}): Promise<TcpPeer>;
}
export interface WebSocketProvider {
  connect(endpoint: {url:string; protocols:string[]; signal:AbortSignal}): Promise<VirtualWebSocketPeer>;
}
export interface Providers {
  filesystem?: FileSystemProvider;
  console?: {write(text:string):void; writeError?(text:string):void};
  http?: {request(req:HttpTransportRequest): HttpTransportResponse | Promise<HttpTransportResponse>};
  httpListener?: {register(listener:VirtualHttpRegistration):void};
  tcp?: TcpProvider;
  websocket?: WebSocketProvider;
}
