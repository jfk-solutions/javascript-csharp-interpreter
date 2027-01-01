import {applyChanges,captureChanges,fileMap} from './file-map.js';

const storeName = 'jfk-script-files';

function open(factory,name) {
  return new Promise((resolve,reject)=>{
    const request = factory.open(name,1);
    let blocked = false;
    request.onblocked = ()=>{
      blocked = true;
      reject(new Error('IndexedDB upgrade blocked'));
    };
    request.onerror = ()=>reject(request.error);
    request.onupgradeneeded = ()=>{
      if (blocked) request.transaction.abort();
      else request.result.createObjectStore(storeName,{keyPath:'path'});
    };
    request.onsuccess = ()=>{
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

export class IndexedDbFileSystemProvider {
  #name;
  #factory;
  constructor(databaseName,{indexedDB = globalThis.indexedDB} = {}) {
    if (typeof databaseName!=='string' || !databaseName.length)
      throw new TypeError('Expected an IndexedDB database name');
    if (typeof indexedDB?.open!=='function') throw new TypeError('IndexedDB is unavailable');
    this.#name = databaseName;
    this.#factory = indexedDB;
  }
  get writable() { return true; }

  async #transaction(mode,action) {
    const db = await open(this.#factory,this.#name);
    try {
      return await new Promise((resolve,reject)=>{
        const tx = db.transaction(storeName,mode);
        const store = tx.objectStore(storeName);
        let value, failure;
        tx.oncomplete = ()=>resolve(value);
        tx.onabort = ()=>reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted'));
        const request = mode==='readonly' ? store.getAll() : store.getAllKeys();
        request.onsuccess = ()=>{
          try { value = action(store,request.result); }
          catch (error) {
            failure = error;
            tx.abort();
          }
        };
      });
    } finally { db.close(); }
  }

  load() {
    return this.#transaction('readonly',(_,records)=>
      [...fileMap(records.map(({path,data})=>[path,data]))]);
  }

  validate(changes) { captureChanges(changes); }

  async commit(changes) {
    const batch = captureChanges(changes);
    if (!batch.length) return;
    // Validate against current keys inside the same read/write transaction
    // that publishes the data. Concurrent writers cannot race this check.
    await this.#transaction('readwrite',(store,keys)=>{
      const before = fileMap(keys.map(path=>[path]));
      const after = applyChanges(before,batch);
      for (const key of before.keys()) if (!after.has(key)) store.delete(key);
      for (const [path,data] of after)
        if (data!==undefined || !before.has(path)) store.put({path,data});
    });
  }
}
