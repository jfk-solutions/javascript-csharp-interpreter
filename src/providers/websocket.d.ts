import type {VirtualWebSocketPeer} from '../index.js';
import type {WebSocketProvider} from './index.js';

export interface WebSocketProviderOptions {
  /** Exact ws: or wss: origins, including non-default ports. */
  readonly origins: Iterable<string>;
  /** Defaults to the host's WHATWG WebSocket implementation. */
  readonly WebSocket?: new (url: string, protocols: string[]) =>
    Pick<WebSocket,'binaryType'|'readyState'|'protocol'|'bufferedAmount'|'send'|'close'|'addEventListener'|'removeEventListener'>;
  /** Maximum bytes per complete message. Defaults to 1 MiB. */
  readonly maxMessageBytes?: number;
  /** Maximum queued bytes per direction. Defaults to 1 MiB. */
  readonly maxQueueBytes?: number;
}

/** Only permit trusted endpoints. Browser handshakes may include ambient cookies. */
export class BrowserWebSocketProvider implements WebSocketProvider {
  constructor(options: WebSocketProviderOptions);
  readonly connect: (request: Parameters<WebSocketProvider['connect']>[0]) => Promise<VirtualWebSocketPeer>;
}

/** Requires global WebSocket support or an explicit WHATWG-compatible constructor. */
export class NodeWebSocketProvider extends BrowserWebSocketProvider {}
