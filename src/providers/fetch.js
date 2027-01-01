import {filePaths,prepareWrites} from './paths.js';

const fileLimit = 1024 * 1024;
const totalLimit = 16 * fileLimit;
const methods = new Set(['GET','POST','PUT','PATCH','DELETE']);
// Script code may describe content, never credentials, routing or method overrides.
const requestFields = new Set(['accept','accept-language','content-type','content-language',
  'if-match','if-none-match','if-modified-since','if-unmodified-since']);
const responseFields = new Set(['cache-control','content-language','content-length','content-type',
  'date','etag','expires','last-modified','retry-after']);

function httpURL(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\x7f\\]/.test(value))
    throw new TypeError('Expected an absolute HTTP URL');
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password)
    throw new TypeError('Expected HTTP(S) without credentials');
  return url;
}

function allowedOrigins(origins) {
  if (!origins || typeof origins === 'string') throw new TypeError('Expected an origin allowlist');
  const result = new Set();
  for (const origin of origins) {
    const url = httpURL(origin);
    if (url.href !== url.origin + '/') throw new TypeError('Expected an origin without path, query or fragment');
    result.add(url.origin);
  }
  if (!result.size) throw new TypeError('Expected a nonempty origin allowlist');
  return result;
}

function headers(fields,names) {
  const values = new Headers();
  for (const [name,value] of Object.entries(fields)) {
    if (!names.has(name.toLowerCase())) continue;
    if (typeof value !== 'string' || value.length > 8192) throw new TypeError('Invalid HTTP header value');
    values.set(name,value);
  }
  return values;
}

// Content-Length can be missing or reflect compressed data. Bound the bytes
// actually delivered by the stream before accumulating them in memory.
async function readBytes(response,signal,limit) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const cancel = ()=>reader.cancel().catch(()=>{});
  signal?.addEventListener('abort',cancel,{once:true});
  let bytes = new Uint8Array(), size = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit)
      throw new RangeError('Fetch response size limit exceeded');
    for (;;) {
      signal?.throwIfAborted();
      const {done,value} = await reader.read();
      signal?.throwIfAborted();
      if (done) return bytes.slice(0,size);
      const next = size + value.byteLength;
      if (next > limit) throw new RangeError('Fetch response size limit exceeded');
      if (next > bytes.length) {
        const grown = new Uint8Array(Math.min(limit,Math.max(next,bytes.length*2,4096)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value,size);
      size = next;
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort',cancel);
    reader.releaseLock();
  }
}

// An injected fetch implementation may ignore AbortSignal until headers
// arrive. Stop waiting immediately and discard any later response body.
async function fetchResponse(fetch,url,options) {
  const {signal} = options;
  const pending = Promise.resolve(fetch(url,options));
  if (!signal) return pending;
  let abort;
  const cancelled = new Promise((_,reject)=>{
    abort = ()=>reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort',abort,{once:true});
  });
  try { return await Promise.race([pending,cancelled]); }
  catch (error) {
    if (signal.aborted) pending.then(response=>response.body?.cancel()).catch(()=>{});
    throw error;
  } finally { signal.removeEventListener('abort',abort); }
}

function transport(fetch,origins) {
  if (typeof fetch !== 'function') throw new TypeError('Expected a fetch implementation');
  const allowed = allowedOrigins(origins);
  return async ({url,method,headers:fields,body,signal},limit=fileLimit,requireSuccess=false) => {
    const address = httpURL(url);
    if (!allowed.has(address.origin)) throw new TypeError('Origin not allowed');
    if (!methods.has(method)) throw new TypeError('HTTP method not allowed');
    if (body !== undefined && (typeof body !== 'string' || body.length>fileLimit ||
        new TextEncoder().encode(body).length>fileLimit))
      throw new RangeError('Fetch request size limit exceeded');
    signal?.throwIfAborted();
    const response = await fetchResponse(fetch,address.href,{
      method,headers:headers(fields,requestFields),body,signal,
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store'
    });
    const redirect = response.redirected || response.status>=300 && response.status<400 && response.status!==304;
    if (signal?.aborted || redirect || requireSuccess && !response.ok) {
      response.body?.cancel().catch(()=>{});
      signal?.throwIfAborted();
      throw new Error('Rejected HTTP response: ' + response.status);
    }
    const bytes = await readBytes(response,signal,limit);
    const values = Object.create(null);
    for (const name of responseFields) {
      const field = response.headers.get(name);
      if (field !== null && field.length<=8192) values[name] = field;
    }
    return {status:response.status,headers:values,bytes};
  };
}

export class FetchProvider {
  constructor({fetch=globalThis.fetch,origins}={}) {
    const send = transport(fetch,origins);
    // A standalone callback can be passed directly as httpTransport.
    this.request = async request=>{
      const {status,headers,bytes} = await send(request);
      return {status,headers,body:new TextDecoder().decode(bytes)};
    };
    Object.freeze(this);
  }
}

export class HttpFileSystemProvider {
  writable = false;
  constructor(baseURL,paths,{fetch=globalThis.fetch,signal}={}) {
    const base = httpURL(baseURL);
    if (base.href !== base.origin+base.pathname)
      throw new TypeError('Expected a base URL without query or fragment');
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const send = transport(fetch,[base.origin]);
    const files = filePaths(paths).map(path=>{
      const url = new URL(path.slice(1).split('/').map(encodeURIComponent).join('/'),base);
      if (!url.href.startsWith(base.href)) throw new TypeError('Invalid HTTP file path');
      return {path,url:url.href};
    });
    this.load = async ()=>{
      const entries = [];
      let remaining = totalLimit;
      for (const {path,url} of files) {
        const {bytes} = await send({method:'GET',url,headers:{},signal},Math.min(fileLimit,remaining),true);
        entries.push([path,bytes]);
        remaining -= bytes.length;
      }
      return entries;
    };
    this.validate = changes=>{ prepareWrites([],false,changes); };
    this.commit = async changes=>this.validate(changes);
    Object.freeze(this);
  }
}
