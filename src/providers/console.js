// Host-side input stream. A UI can submit a line with push(text + '\n') or
// supply raw chunks, including a CR/LF pair split across separate submissions.
export class BufferedConsoleProvider {
  #limit;
  #length = 0;
  #chunks = [];
  #head = 0;
  #readers = new Set();
  #closed = false;

  constructor({maxBufferLength = 65536, write = () => {}, writeError = write} = {}) {
    if (!Number.isSafeInteger(maxBufferLength) || maxBufferLength<1 || maxBufferLength>0x7fffffff)
      throw new RangeError('Invalid console input limit');
    if (typeof write!=='function' || typeof writeError!=='function')
      throw new TypeError('Expected console output callbacks');
    this.#limit = maxBufferLength;
    this.write = write;
    this.writeError = writeError;
  }

  push(text) {
    if (this.#closed) throw new Error('Console input is closed');
    if (typeof text!=='string') throw new TypeError('Expected console input text');
    if (!text.length) return;
    if (text.length>this.#limit-this.#length) throw new RangeError('Console input limit exceeded');
    if (this.#readers.size) {
      this.#readers.values().next().value(text);
    } else {
      this.#chunks.push(text);
      this.#length += text.length;
    }
  }

  async read(signal) {
    signal?.throwIfAborted();
    if (this.#length) {
      const text = this.#chunks[this.#head];
      this.#length -= text.length;
      this.#chunks[this.#head++] = undefined;
      // Avoid repeatedly shifting the whole queue for single-character input.
      if (this.#head*2>=this.#chunks.length) {
        this.#chunks = this.#chunks.slice(this.#head);
        this.#head = 0;
      }
      return text;
    }
    if (this.#closed) return null;
    if (this.#readers.size>=256) throw new RangeError('Too many pending console reads');
    return new Promise((resolve,reject) => {
      const abort = () => {
        this.#readers.delete(deliver);
        reject(signal.reason);
      };
      const deliver = text => {
        this.#readers.delete(deliver);
        signal?.removeEventListener('abort',abort);
        resolve(text);
      };
      signal?.addEventListener('abort',abort,{once:true});
      this.#readers.add(deliver);
    });
  }

  close() {
    this.#closed = true;
    for (const deliver of this.#readers) deliver(null);
  }
}
