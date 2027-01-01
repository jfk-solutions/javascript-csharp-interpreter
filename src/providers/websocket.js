// The provider is host-side only. No transport object crosses into script.
const bytes = 1024 * 1024;
const maxCount = 256;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

function address(value,origin=false) {
  if (typeof value!=='string' || value.length>8192 || !/^wss?:\/\//i.test(value) || /[\x00-\x20\x7f\\#]/.test(value))
    throw new TypeError('Expected an absolute ws: or wss: URL');
  const url = new URL(value);
  if (url.username || url.password || origin && !/^wss?:\/\/[^/?@]+\/?$/i.test(value))
    throw new TypeError('Invalid WebSocket origin or credentials');
  return url;
}

function limit(value) {
  if (!Number.isSafeInteger(value) || value<1 || value>0x7fffffff)
    throw new RangeError('Invalid WebSocket byte limit');
  return value;
}

function copy(value,max) {
  if (typeof value==='string') {
    if (value.length<=max) {
      const body = encoder.encode(value);
      if (body.length<=max) return body;
    }
  } else if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    if (value.byteLength<=max) return new Uint8Array(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
  } else throw new TypeError('Expected a WebSocket text or binary message');
  throw new RangeError('WebSocket message limit exceeded');
}

function open(socket,protocols,signal,maxMessage,maxQueue) {
  return new Promise((resolve,reject)=>{
    const lifetime = new AbortController();
    const frames = [], parts = [];
    let active=false, closing=false, stopped=false, reader, failure;
    let queued=0, size=0, fragmentType;

    function finish(reason) {
      if (stopped) return;
      stopped=true;
      failure=reason;
      signal.removeEventListener('abort',abort);
      for (const [event,listener] of Object.entries(events)) socket.removeEventListener(event,listener);
      parts.length=0;
      if (reason) {
        frames.length=0;
        if (!active) reject(reason);
        reader?.reject(reason);
        reader=undefined;
        if (!closing) {
          try { socket.close(); } catch { /* Already closed or failed. */ }
        }
      }
      lifetime.abort(reason);
    }
    function abort() { finish(new DOMException('WebSocket aborted','AbortError')); }
    function deliver(frame) {
      if (reader) {
        reader.resolve(frame);
        reader=undefined;
      } else {
        frames.push(frame);
        queued+=frame.body.length;
      }
    }
    function receive() {
      if (frames.length) {
        const frame=frames.shift();
        queued-=frame.body.length;
        return Promise.resolve(frame);
      }
      if (reader || stopped) return Promise.reject(failure ?? new Error('WebSocket closed or receive pending'));
      return new Promise((resolve,reject)=>{reader={resolve,reject};});
    }
    function send(body,type=typeof body==='string'?'text':'binary',end=true) {
      if (stopped || closing || socket.readyState!==1) throw new Error('WebSocket output is closed');
      if (!['text','binary'].includes(type) || typeof end!=='boolean' || fragmentType && type!==fragmentType)
        throw new TypeError('Invalid WebSocket fragment');
      if (parts.length>=maxCount) throw new RangeError('WebSocket fragment limit exceeded');
      const part=copy(body,Math.min(maxMessage,maxQueue)-size);
      if (socket.bufferedAmount>maxQueue-size-part.length) throw new RangeError('WebSocket output queue limit exceeded');
      parts.push(part);
      size+=part.length;
      fragmentType=type;
      if (!end) return;
      const message = new Uint8Array(size);
      let offset=0;
      for (const chunk of parts) {
        message.set(chunk,offset);
        offset+=chunk.length;
      }
      parts.length=0;
      size=0;
      fragmentType=undefined;
      // UTF-8 code points may straddle fragments.
      socket.send(type==='text' ? decoder.decode(message) : message);
    }
    function close(status=1000,description=null) {
      if (stopped || closing) return;
      if (!Number.isInteger(status) || status!==1000 && status!==1005 && (status<3000 || status>=5000) ||
          description!=null && (typeof description!=='string' || description.length>123 ||
            encoder.encode(description).length>123 || status===1005 && description))
        throw new TypeError('Invalid WebSocket close parameters');
      closing=true;
      try {
        if (status===1005) socket.close();
        else socket.close(status,description ?? '');
      } catch (reason) { closing=false; finish(reason); throw reason; }
    }
    const events = {
      open() {
        const protocol=socket.protocol || null;
        if (protocol && !protocols.includes(protocol)) return finish(new Error('Unrequested WebSocket protocol'));
        active=true;
        resolve(Object.freeze({protocol,signal:lifetime.signal,send,receive,close,abort}));
      },
      message({data}) {
        try {
          if (frames.length>=maxCount) throw new RangeError('WebSocket input queue limit exceeded');
          const body=copy(data,Math.min(maxMessage,maxQueue-queued));
          deliver({type:typeof data==='string'?'text':'binary',body,endOfMessage:true});
        } catch (reason) { finish(reason); }
      },
      close({code,reason}) {
        if (!active || code===1006) return finish(new Error('WebSocket disconnected'));
        deliver({type:'close',status:code,description:reason ?? null,endOfMessage:true,body:new Uint8Array()});
        finish();
      },
      error() { finish(new Error('WebSocket transport error')); }
    };
    try {
      socket.binaryType='arraybuffer';
      for (const [event,listener] of Object.entries(events)) socket.addEventListener(event,listener);
      signal.addEventListener('abort',abort,{once:true});
      if (signal.aborted) abort();
    } catch (reason) { finish(reason); }
  });
}

export class BrowserWebSocketProvider {
  constructor({origins,WebSocket:Socket=globalThis.WebSocket,maxMessageBytes=bytes,maxQueueBytes=bytes}={}) {
    if (!origins || typeof origins==='string') throw new TypeError('Explicit WebSocket origins required');
    const allowed = new Set();
    for (const origin of origins) allowed.add(address(origin,true).origin);
    if (!allowed.size) throw new TypeError('Explicit WebSocket origins required');
    if (typeof Socket!=='function') throw new TypeError('WebSocket implementation required');
    limit(maxMessageBytes);
    limit(maxQueueBytes);
    this.connect=async ({url,protocols=[],signal})=>{
      const target=address(url);
      if (!allowed.has(target.origin)) throw new Error('WebSocket origin denied');
      if (!Array.isArray(protocols) || protocols.length>64 || new Set(protocols).size!==protocols.length ||
          protocols.some(s=>typeof s!=='string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(s)))
        throw new TypeError('Invalid WebSocket protocols');
      if (!signal || typeof signal.addEventListener!=='function' || typeof signal.removeEventListener!=='function')
        throw new TypeError('WebSocket AbortSignal required');
      if (signal.aborted) throw new DOMException('WebSocket aborted','AbortError');
      const offered=[...protocols];
      return open(new Socket(target.href,[...offered]),offered,signal,maxMessageBytes,maxQueueBytes);
    };
  }
}

// Modern Node exposes the same WHATWG WebSocket contract as the browser.
export class NodeWebSocketProvider extends BrowserWebSocketProvider {}
