export * from './types.js';
export * from './browser.js';
export * from './fetch.js';
export * from './mount.js';
export * from './memory.js';
export * from './indexeddb.js';
export * from './websocket.js';
export class BrowserConsoleProvider {
  constructor(target?: Pick<Console,'log'|'error'>);
  write(text:string):void;
  writeError(text:string):void;
}
