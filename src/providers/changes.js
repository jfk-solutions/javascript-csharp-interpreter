const utf8 = new TextEncoder();

function bytes(data) {
  if (typeof data === 'string') return utf8.encode(data);
  if (data instanceof Uint8Array) return data;
}

function metadata(data) {
  if (data === undefined) return;
  const size = Object.getOwnPropertyDescriptor(data,'byteLength')?.value;
  if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('Invalid file size metadata');
  return size;
}

function equal(left,right) {
  if (!left || left.length !== right.length) return false;
  for (let i=0;i<left.length;i++) if (left[i] !== right[i]) return false;
  return true;
}

// Keep the directory markers in the map keys so replacing a directory with
// a file (or vice versa) generates both a removal and a creation.
export function changes(before,after,mode='commit') {
  const previous = new Map(before), current = new Map(after);
  const deletes = [], removals = [], creations = [], writes = [];
  const depth = new Map();
  const countOnly = mode==='count';
  let modified = 0;
  function directory(entries,key) {
    const path = key.slice(0,-1);
    let level = 0;
    for (let i=0;i<path.length;i++) if (path[i]==='/') level++;
    depth.set(path,level);
    entries.push(path);
  }
  for (const key of previous.keys()) {
    if (key==='/' || current.has(key)) continue;
    if (key.endsWith('/')) directory(removals,key);
    else deletes.push(key);
  }
  for (const [path,data] of current) {
    const exists = previous.has(path);
    if (path.endsWith('/')) {
      if (path!=='/' && !exists) directory(creations,path);
      continue;
    }
    const old = previous.get(path);
    if (exists && old===data) continue;
    const next = bytes(data);
    if (!next) {
      // Neither a name nor a length provides content, even for zero bytes.
      if (exists && !bytes(old) && metadata(old)===metadata(data)) continue;
      if (mode==='commit') throw new TypeError('Missing file content for '+path);
    } else if (exists && equal(bytes(old),next)) continue;
    if (countOnly) { modified++; continue; }
    if (mode==='events') writes.push({kind:exists?'Changed':'Created',path});
    else writes.push({kind:'write',path,data:typeof data==='string' ? next : new Uint8Array(next)});
  }
  if (countOnly) return deletes.length+removals.length+creations.length+modified;
  const compare = (a,b)=>a<b ? -1 : a>b ? 1 : 0;
  const events = mode==='events';
  return [
    ...deletes.sort().map(path=>({kind:events?'Deleted':'delete',path})),
    ...removals.sort((a,b)=>depth.get(b)-depth.get(a) || compare(a,b)).map(path=>({kind:events?'Deleted':'rmdir',path})),
    ...creations.sort((a,b)=>depth.get(a)-depth.get(b) || compare(a,b)).map(path=>({kind:events?'Created':'mkdir',path})),
    ...writes.sort((a,b)=>compare(a.path,b.path))
  ];
}
