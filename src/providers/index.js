export * from './browser.js';
export * from './console.js';
export * from './fetch.js';
export * from './mount.js';
export * from './memory.js';
export * from './indexeddb.js';
export * from './websocket.js';

export class BrowserConsoleProvider {
  constructor(target = globalThis.console) {
    this.write = text => target.log(text);
    this.writeError = text => target.error(text);
  }
}
