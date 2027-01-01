import { Thrown, makeException } from '../runtime/errors.js';
import { HttpStatusCode, statusType } from './http-status.js';

const bodyLimit = 1048576;
function httpError(message = 'The HTTP request failed.') {
  if (typeof message !== 'string') fail('ArgumentException', 'Expected a string message.');
  return makeException('HttpRequestException', message);
}
const failure = () => new Thrown(httpError());

function fail(name, message) {
  throw new Thrown(makeException(name, message));
}

// The transport exchanges plain data only. Do not retain response objects or
// invoke their getters, constructors, toString, or arbitrary then methods.
function data(object, key) {
  if (!object || typeof object !== 'object') throw failure();
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (field && !('value' in field)) throw failure();
  return field?.value;
}

function headers(source) {
  const fields = new Map();
  function add(name, value) {
    if (typeof name !== 'string' || name.length > 128 || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(name)
      || typeof value !== 'string' || value.length > 8192 || /[\x00-\x08\x0a-\x1f\x7f]/.test(value))
      fail('FormatException', 'Invalid HTTP header.');
    const key = name.toLowerCase();
    const prior = fields.get(key);
    if (prior) {
      if (prior.value.length + value.length + 2 > 8192) throw new RangeError('HTTP header length limit');
      prior.value += ', ' + value;
    } else {
      if (fields.size >= 64) throw new RangeError('HTTP header count limit');
      fields.set(key, { name, value });
    }
  }
  if (source !== undefined) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw failure();
    let count = 0;
    for (const key in source) {
      if (++count > 64) throw failure();
      if (Object.hasOwn(source, key)) add(key, data(source, key));
    }
  }
  function keyOf(name) {
    if (typeof name !== 'string') fail('ArgumentException', 'Expected a header name.');
    return name.toLowerCase();
  }
  const api = Object.freeze({
    Add: add,
    Clear() { fields.clear(); },
    Remove: name => fields.delete(keyOf(name)),
    Contains: name => fields.has(keyOf(name)),
    GetValues(name) {
      const field = fields.get(keyOf(name));
      if (!field) fail('InvalidOperationException', 'Header not found.');
      return [field.value];
    }
  });
  return { api, fields };
}

function address(input, base) {
  const text = typeof input === 'string' ? input : input == null ? '' : data(input, 'OriginalString');
  if (typeof text !== 'string' || text.length > 8192 || /[\x00-\x1f\x7f]/.test(text))
    fail('ArgumentException', 'Invalid request URI.');
  let url;
  try { url = new URL(text, base); }
  catch { fail('InvalidOperationException', 'Expected an absolute request URI or a BaseAddress.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    fail('ArgumentException', 'Expected an HTTP(S) URL without credentials.');
  url.hash = '';
  if (url.href.length > 8192) throw new RangeError('HTTP URL length limit');
  return url.href;
}

export function http({ httpTransport, signal, entrySignal, capture, tag, tick, registerEnum }) {
  registerEnum(statusType,HttpStatusCode);
  const responses = new WeakSet();
  const content = new WeakMap(), pending = new Map(), watching = new WeakSet();
  // A shared client belongs to its creator, but each request also belongs to
  // the calling entry. Keep one listener per entry and a session-wide limit.
  function watch(scope) {
    if (scope === signal || watching.has(scope)) return;
    watching.add(scope);
    scope.addEventListener('abort', () => {
      for (const [cancel, { owner, caller }] of pending)
        if (scope === owner || scope === caller) cancel();
    }, { once: true });
  }
  function check(disposed) {
    if (disposed || signal.aborted) fail('ObjectDisposedException', 'HTTP object disposed.');
  }

  function StringContent(body, encoding, mediaType = 'text/plain') {
    if (typeof body !== 'string') fail('ArgumentException', 'Expected a string body.');
    if (body.length > bodyLimit) throw new RangeError('HTTP body length limit');
    let disposed = false;
    const fields = headers();
    if (mediaType !== null) {
      const charset = encoding == null ? 'utf-8' : data(encoding, 'WebName');
      if (typeof mediaType !== 'string' || typeof charset !== 'string' || mediaType.length > 256 || charset.length > 64)
        fail('ArgumentException', 'Invalid content type.');
      fields.api.Add('Content-Type', mediaType + '; charset=' + charset);
    }
    const value = Object.freeze({
      Headers: fields.api,
      ReadAsStringAsync() { check(disposed); return Promise.resolve(body); },
      Dispose() { disposed = true; }
    });
    content.set(value, () => { check(disposed); return { body, fields: fields.fields }; });
    tag(value, 'StringContent', 'System.Net.Http.StringContent', 'HttpContent', 'System.Net.Http.HttpContent', 'IDisposable');
    return value;
  }

  function HttpResponseMessage(status = 200, initial, fields = headers()) {
    let disposed = false, body;
    const response = Object.freeze({
      Headers: fields.api,
      get StatusCode() { return status; },
      set StatusCode(code) {
        check(disposed);
        if (!Number.isInteger(code) || code < 0 || code > 999)
          fail('ArgumentOutOfRangeException', 'Invalid HTTP status.');
        status = code;
      },
      get IsSuccessStatusCode() { return status >= 200 && status <= 299; },
      EnsureSuccessStatusCode() {
        if (!response.IsSuccessStatusCode) throw new Thrown(httpError('HTTP status ' + status + '.'));
        return response;
      },
      get Content() { check(disposed); return body ??= StringContent('', null, null); },
      set Content(value) {
        check(disposed);
        if (value != null && !content.has(value)) fail('ArgumentException', 'Expected HttpContent.');
        body = value;
      },
      Dispose() { disposed = true; body?.Dispose(); }
    });
    response.StatusCode = status;
    response.Content = initial;
    responses.add(response);
    tag(response, 'HttpResponseMessage', 'System.Net.Http.HttpResponseMessage', 'IDisposable');
    return response;
  }

  function receive(raw, textOnly) {
    let response;
    try {
      const status = data(raw, 'status'), body = data(raw, 'body');
      if (!Number.isInteger(status) || status < 100 || status > 599 ||
        body !== undefined && (typeof body !== 'string' || body.length > bodyLimit)) throw failure();
      const fields = headers(data(raw, 'headers'));
      const value = StringContent(body ?? '', null, null);
      for (const [key, field] of fields.fields) {
        if (!key.startsWith('content-')) continue;
        value.Headers.Add(field.name, field.value);
        fields.fields.delete(key);
      }
      response = HttpResponseMessage(status, value, fields);
      if (!textOnly) return response;
    } catch { throw failure(); }
    response.EnsureSuccessStatusCode();
    return response.Content.ReadAsStringAsync();
  }

  function HttpClient(...args) {
    if (args.length) fail('NotSupportedException', 'Custom HTTP handlers are unavailable.');
    const owner = entrySignal?.() ?? signal;
    const defaults = headers(), requests = new Set();
    let disposed = false, started = false, baseAddress = null, base;

    function send(method, input, payload, textOnly, token) {
      const caller = entrySignal?.() ?? signal;
      check(disposed || owner.aborted || caller.aborted);
      tick();
      if (token !== undefined) fail('NotSupportedException', 'CancellationToken overloads are unavailable.');
      if (!httpTransport) fail('PlatformNotSupportedException', 'HTTP requires an explicit host transport.');
      if (pending.size >= 32) throw new RangeError('Outstanding HTTP request limit');
      const url = address(input, base);
      if (payload != null && !content.has(payload)) fail('ArgumentException', 'Expected HttpContent.');
      const entity = content.get(payload)?.();
      const headers = Object.create(null);
      for (const [key, field] of defaults.fields)
        if (!entity?.fields.has(key)) headers[field.name] = field.value;
      if (entity) for (const field of entity.fields.values()) headers[field.name] = field.value;
      if (Object.keys(headers).length > 64) throw new RangeError('HTTP header count limit');
      const controller = new AbortController();
      const request = Object.freeze({ method, url, headers: Object.freeze(headers),
        ...(entity && { body: entity.body }), signal: controller.signal });
      started = true;
      const resume = capture();
      const task = new Promise((resolve, reject) => {
        function release() {
          requests.delete(cancel);
          return pending.delete(cancel);
        }
        function cancel() {
          if (!release()) return;
          controller.abort();
          reject(new Thrown(makeException('TaskCanceledException', 'HTTP request canceled.')));
        }
        function finish(raw, failed) {
          if (!release()) return;
          try { resolve(resume(() => {
            if (failed) throw failure();
            return receive(raw, textOnly);
          })); }
          catch (error) { reject(error); }
        }
        watch(owner);
        watch(caller);
        pending.set(cancel, { owner, caller });
        requests.add(cancel);
        try {
          const result = httpTransport(request);
          if (result instanceof Promise)
            Promise.prototype.then.call(result, raw => finish(raw, false), () => finish(null, true));
          else finish(result, false);
        } catch { finish(null, true); }
      });
      // Discarded requests must not produce an unhandled host rejection.
      task.catch(() => {});
      return task;
    }

    function CancelPendingRequests() {
      for (const cancel of [...requests]) cancel();
    }
    const client = Object.freeze({
      DefaultRequestHeaders: defaults.api,
      get BaseAddress() { return baseAddress; },
      set BaseAddress(value) {
        check(disposed || owner.aborted);
        if (started) fail('InvalidOperationException', 'A request has already started.');
        base = value == null ? undefined : address(value);
        baseAddress = value;
      },
      GetAsync: (url, token) => send('GET', url, null, false, token),
      GetStringAsync: (url, token) => send('GET', url, null, true, token),
      DeleteAsync: (url, token) => send('DELETE', url, null, false, token),
      PostAsync: (url, payload, token) => send('POST', url, payload, false, token),
      PutAsync: (url, payload, token) => send('PUT', url, payload, false, token),
      PatchAsync: (url, payload, token) => send('PATCH', url, payload, false, token),
      CancelPendingRequests,
      Dispose() { disposed = true; CancelPendingRequests(); }
    });
    tag(client, 'HttpClient', 'System.Net.Http.HttpClient', 'IDisposable');
    return client;
  }
  return {
    classes: { HttpClient, StringContent, HttpResponseMessage: status => HttpResponseMessage(status),
      HttpRequestException: httpError },
    member(value,key) {
      if (key==='StatusCode' && responses.has(value))
        return {type:statusType,get:()=>value.StatusCode,set:code=>{ value.StatusCode=code; }};
    },
    dispose() { for (const cancel of pending.keys()) cancel(); }
  };
}
