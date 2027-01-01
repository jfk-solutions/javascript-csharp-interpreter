import {applyChanges,captureChanges,fileMap} from './file-map.js';

export class MemoryFileSystemProvider {
  #entries;
  constructor(entries = []) { this.#entries = fileMap(entries); }
  get writable() { return true; }
  load() { return [...fileMap(this.#entries)]; }
  validate(changes) {
    applyChanges(this.#entries,captureChanges(changes));
  }
  commit(changes) {
    const batch = captureChanges(changes);
    if (batch.length) this.#entries = applyChanges(this.#entries,batch);
  }
}
