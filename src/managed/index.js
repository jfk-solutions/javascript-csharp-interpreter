import {readPE} from './pe.js';
import {readHeaps} from './heaps.js';
import {readTables} from './tables.js';
import {catalog} from './catalog.js';
import {methodSignature} from './signatures.js';
import {linker} from './link.js';
export {managedGlobals} from './globals.js';

function limit(value,max) {
  if (!Number.isSafeInteger(value) || value<1 || value>max) throw new RangeError('Invalid managed execution limit');
  return value;
}

function inspect(bytes,maxSteps,maxDepth) {
  const {streams,section} = readPE(bytes);
  const tables = readTables(streams), heaps = readHeaps(streams);
  if (tables.count(32)!==1 || tables.count(0)!==1) throw new SyntaxError('Expected a single managed assembly');
  const name = heaps.string(tables.row(32,1)[7]);
  if (!name || name.length>4096) throw new SyntaxError('Invalid assembly name');
  const image = {tables,heaps,section};
  const byId = new Map(), methods = [], publicTypes = new Map();
  let slots = 0;
  for (const entry of catalog(image)) {
    const blob = heaps.blob(entry.signature);
    let signature;
    try { signature = methodSignature(blob); }
    catch (error) {
      // Unsupported signatures remain inaccessible even to internal calls.
      if (error instanceof TypeError) continue;
      throw error;
    }
    const {parameters,result} = signature;
    slots += parameters.length;
    if (slots>262144) throw new RangeError('Managed signature limit exceeded');
    const {type,name} = entry;
    const info = Object.freeze({type,name,parameters:Object.freeze(parameters),result});
    const method = {...entry,...info};
    byId.set(entry.rid,method);
    if (entry.public) {
      methods.push(info);
      if (!publicTypes.has(type)) publicTypes.set(type,new Map());
      const members = publicTypes.get(type);
      const key = JSON.stringify([name,...parameters]);
      members.set(key,members.has(key) ? null : method);
    }
  }
  return {name,methods:Object.freeze(methods),publicTypes,runtime:linker(image,byId,maxSteps,maxDepth)};
}

export function loadAssembly(bytes,{maxSteps=100000,maxDepth=64}={}) {
  const {name,methods,publicTypes,runtime} = inspect(bytes,limit(maxSteps,100000),limit(maxDepth,64));
  let disposed = false;
  function bind(type,name,parameters) {
    if (disposed) throw new Error('Assembly disposed');
    if (typeof type!=='string' || typeof name!=='string' || !Array.isArray(parameters) || parameters.length>64)
      throw new TypeError('Expected managed type, method name and parameter types');
    if (type.length>8193 || name.length>4096) throw new TypeError('Invalid managed name');
    const types = [name];
    for (let i=0;i<parameters.length;i++) {
      const item = Object.getOwnPropertyDescriptor(parameters,i)?.value;
      if (typeof item!=='string' || item.length>64) throw new TypeError('Invalid managed parameter type');
      types.push(item);
    }
    const found = publicTypes.get(type)?.get(JSON.stringify(types));
    if (found===null) throw new TypeError('Ambiguous managed method');
    if (!found) throw new TypeError('Unavailable managed method signature');
    return runtime.bind(found);
  }
  function dispose() {
    disposed = true;
    publicTypes.clear();
    runtime.dispose();
  }
  return Object.freeze({name,methods,bind,dispose});
}
