import {Socket,isIP} from 'node:net';

const maxBytes = 1024 * 1024;
const maxPeers = 128;

function endpoint(host,port) {
  // Keep the original spelling, including compressed vs expanded IPv6.
  // Zone identifiers, hostnames and alternate numeric spellings are not paths
  // through the allowlist. Only a fixed port on the specified IP is granted.
  if (typeof host !== 'string' || host.length>45 || host.includes('%') || !isIP(host))
    throw new TypeError('Expected an IPv4 or IPv6 address');
  if (!Number.isInteger(port) || port<1 || port>65535)
    throw new RangeError('Expected a TCP port from 1 to 65535');
  return '['+host+']:'+port;
}

function checkSignal(signal) {
  if (signal===undefined) return;
  if (!(signal instanceof AbortSignal)) throw new TypeError('Expected an AbortSignal');
  if (signal.aborted) throw aborted();
}

function aborted() {
  return new DOMException('TCP operation aborted','AbortError');
}

export class NodeTcpProvider {
  #allowed = new Set();
  #active = 0;
  #maxConnections;
  #maxBufferBytes;
  #createSocket;

  constructor(allowed,{maxConnections=maxPeers,maxBufferBytes=maxBytes,createSocket=options=>new Socket(options)}={}) {
    if (!Number.isInteger(maxConnections) || maxConnections<1 || maxConnections>maxPeers)
      throw new RangeError('Invalid TCP connection limit');
    if (!Number.isInteger(maxBufferBytes) || maxBufferBytes<1 || maxBufferBytes>maxBytes)
      throw new RangeError('Invalid TCP buffer limit');
    if (typeof createSocket!=='function') throw new TypeError('Expected a socket factory');
    for (const {host,port} of allowed) this.#allowed.add(endpoint(host,port));
    if (!this.#allowed.size) throw new TypeError('Expected a nonempty TCP endpoint allowlist');
    this.#maxConnections = maxConnections;
    this.#maxBufferBytes = maxBufferBytes;
    this.#createSocket = createSocket;
  }

  connect = async ({host,port,signal})=>{
    if (!this.#allowed.has(endpoint(host,port))) throw new Error('TCP endpoint not allowed');
    checkSignal(signal);
    if (this.#active>=this.#maxConnections) throw new RangeError('TCP connection limit exceeded');
    const limit = this.#maxBufferBytes;
    const socket = this.#createSocket({highWaterMark:Math.min(limit,65536)});
    this.#active++;
    return open(socket,host,port,signal,limit,()=>{ this.#active--; });
  };
}

function open(socket,host,port,signal,limit,release) {
  return new Promise((resolve,reject)=>{
    let connected = false, ended = false, failure, reading, writing;

    function connectedPeer() {
      if (failure) return;
      connected = true;
      signal?.removeEventListener('abort',cancelConnect);
      resolve(Object.freeze({read,write,close}));
    }
    function cancelConnect() { stop(aborted()); }
    function close() { stop(new Error('TCP connection closed')); }
    function closed() {
      stop(new Error('TCP connection closed'),false);
      socket.off('error',stop);
    }
    function stop(error,destroy=true) {
      if (failure) return;
      failure = error;
      release();
      signal?.removeEventListener('abort',cancelConnect);
      socket.off('connect',connectedPeer);
      socket.off('readable',readable);
      socket.off('end',end);
      if (!connected) reject(error);
      reading?.finish(error);
      writing?.finish(error);
      // A failed write callback may precede the corresponding error event.
      // Keep that listener until close, even after the promise has settled.
      if (destroy) socket.destroy();
    }

    // Read directly from the paused stream. There is no second growing
    // receive queue. A transport exceeding the cap is closed immediately.
    function readable() {
      const size = socket.readableLength;
      if (size>limit) return stop(new RangeError('TCP receive buffer limit exceeded'));
      if (!reading) return;
      if (size) {
        const bytes = socket.read(Math.min(size,reading.count));
        if (bytes) reading?.finish(null,new Uint8Array(bytes));
      } else if (ended) reading.finish(null,new Uint8Array());
      else socket.read(0);
    }
    function end() { ended = true; readable(); }

    async function read(count,signal) {
      checkSignal(signal);
      if (!Number.isInteger(count) || count<0 || count>limit) throw new RangeError('Invalid TCP read size');
      if (reading) throw new Error('TCP read already pending');
      if (ended && !socket.readableLength) return new Uint8Array();
      if (failure) throw failure;
      if (!count) return new Uint8Array();
      return new Promise((resolve,reject)=>{
        function cancel() { finish(aborted()); }
        function finish(error,bytes) {
          reading = undefined;
          signal?.removeEventListener('abort',cancel);
          if (error) reject(error);
          else resolve(bytes);
        }
        reading = {count,finish};
        signal?.addEventListener('abort',cancel,{once:true});
        try { readable(); }
        catch (error) { stop(error); }
      });
    }

    async function write(bytes,signal) {
      checkSignal(signal);
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected TCP bytes');
      if (bytes.byteLength>limit) throw new RangeError('TCP write buffer limit exceeded');
      if (writing) throw new Error('TCP write already pending');
      if (failure) throw failure;
      if (!bytes.length) return;
      const copy = new Uint8Array(bytes);
      return new Promise((resolve,reject)=>{
        // A partially submitted write cannot be undone. Close the stream
        // before any further operation could assume a clean message boundary.
        function cancel() { stop(aborted()); }
        function finish(error) {
          writing = undefined;
          signal?.removeEventListener('abort',cancel);
          if (error) reject(error);
          else resolve();
        }
        writing = {finish};
        signal?.addEventListener('abort',cancel,{once:true});
        try {
          socket.write(copy,error=>{
            if (failure) return;
            if (error) stop(error);
            else finish();
          });
        } catch (error) { stop(error); }
      });
    }

    socket.once('connect',connectedPeer);
    socket.on('error',stop);
    socket.once('close',closed);
    socket.on('readable',readable);
    socket.once('end',end);
    signal?.addEventListener('abort',cancelConnect,{once:true});
    if (signal?.aborted) return cancelConnect();
    try {
      socket.connect({host,port,family:isIP(host),autoSelectFamily:false});
    } catch (error) { stop(error); }
  });
}
