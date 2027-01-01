import type {TcpPeer,TcpProvider} from './types.js';

/**
 * Node-only TCP client. Each allowlisted host must be an IPv4 or IPv6
 * literal. The exact spelling and port must match. No DNS lookup is used.
 * A peer permits one pending read and one pending write. Cancelling an
 * in-flight write closes the connection. Cancelling a read leaves it open.
 */
export class NodeTcpProvider implements TcpProvider {
  constructor(allowed: Iterable<{readonly host: string; readonly port: number}>, options?: {
    /** Maximum simultaneous connections, including pending attempts. Default and upper bound 128. */
    readonly maxConnections?: number;
    /** Per-peer receive capacity and maximum read or write size. Default and upper bound 1 MiB. */
    readonly maxBufferBytes?: number;
  });
  readonly connect: (endpoint: {readonly host: string; readonly port: number; readonly signal?: AbortSignal}) => Promise<TcpPeer>;
}
