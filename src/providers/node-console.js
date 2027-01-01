import {Readable} from 'node:stream';

const aborted = ()=>new DOMException('Console read aborted','AbortError');

// Keep input in chunks. Console.ReadLine and Console.Read share a cursor in
// the runtime, so the provider must preserve line endings and partial lines.
export class NodeConsoleProvider {
  #input;
  #output;
  #error;
  #decoder = new TextDecoder('utf-8',{ignoreBOM:true});
  #iterator;
  #pulling = false;
  #ready;
  #pending;
  #disposed = false;

  constructor({input,output,error}={}) {
    if (input !== undefined && typeof input?.[Symbol.asyncIterator] !== 'function')
      throw new TypeError('Expected an asynchronous console input stream');
    for (const stream of [output,error])
      if (stream !== undefined && typeof stream?.write !== 'function')
        throw new TypeError('Expected a writable console stream');
    this.#input = input;
    this.#output = output;
    this.#error = error;
  }

  write(text) {
    if (this.#disposed) throw new Error('Console provider disposed');
    this.#output?.write(text);
  }
  writeError(text) {
    if (this.#disposed) throw new Error('Console provider disposed');
    this.#error?.write(text);
  }

  async read(signal) {
    if (this.#disposed) throw new Error('Console provider disposed');
    signal?.throwIfAborted();
    if (this.#pending) throw new Error('Console read already pending');
    return new Promise((resolve,reject)=>{
      const cancel = ()=>this.#finish({error:aborted()});
      signal?.addEventListener('abort',cancel,{once:true});
      this.#pending = {resolve,reject,cleanup:()=>signal?.removeEventListener('abort',cancel)};
      this.#pump();
    });
  }

  #finish(result) {
    const request = this.#pending;
    if (!request) return;
    this.#pending = undefined;
    request.detach?.();
    request.cleanup();
    if ('error' in result) request.reject(result.error);
    else request.resolve(result.value);
  }

  #watch(input) {
    const request = this.#pending;
    const wake = ()=>{
      detach();
      request.detach = undefined;
      this.#pump();
    };
    const fail = error=>this.#finish({error});
    function detach() {
      input.off('readable',wake).off('end',wake).off('close',wake).off('error',fail);
    }
    request.detach = detach;
    input.on('readable',wake).on('end',wake).on('close',wake).on('error',fail);
  }

  #pump() {
    try {
      while (this.#pending) {
        const input = this.#input;
        if (!input) return this.#finish({value:null});
        let chunk;
        if (input instanceof Readable) {
          // A Node async iterator can keep listeners and a pending next()
          // alive after cancellation. Pull directly without owning the stream.
          if (input.errored) throw input.errored;
          chunk = input.read();
          if (!this.#pending) return;
          // A synchronous destroy(error) schedules the error event for the
          // next tick even though the stream is already marked destroyed.
          if (input.errored || chunk === null && !input.readableEnded && !input.destroyed)
            return this.#watch(input);
        } else {
          // Generic iterators have no per-read cancellation. Keep exactly one
          // outstanding pull and deliver any late result to the next reader.
          if (!this.#ready) {
            if (!this.#pulling) this.#pull();
            return;
          }
          const result = this.#ready;
          this.#ready = undefined;
          if ('error' in result) throw result.error;
          if (!result.done && result.value == null) throw new TypeError('Expected console text or bytes');
          chunk = result.done ? null : result.value;
        }
        if (chunk === null) {
          this.#input = undefined;
          return this.#finish({value:this.#decoder.decode() || null});
        }
        if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array))
          throw new TypeError('Expected console text or bytes');
        const text = typeof chunk === 'string' ? this.#decoder.decode()+chunk :
          this.#decoder.decode(chunk,{stream:true});
        if (text) return this.#finish({value:text});
      }
    } catch (error) {
      this.#finish({error});
    }
  }

  async #pull() {
    this.#pulling = true;
    try {
      this.#iterator ??= this.#input[Symbol.asyncIterator]();
      const {value,done} = await this.#iterator.next();
      if (!this.#disposed) this.#ready = {value,done};
    } catch (error) {
      if (!this.#disposed) this.#ready = {error};
    }
    this.#pulling = false;
    if (!this.#disposed) this.#pump();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#pending) this.#finish({error:aborted()});
    this.#input = this.#output = this.#error = this.#ready = undefined;
    const iterator = this.#iterator;
    this.#iterator = undefined;
    if (iterator?.return) Promise.resolve(iterator.return()).catch(()=>{});
  }
}
