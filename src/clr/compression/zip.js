import {Thrown,makeException} from '../../runtime/errors.js';
import {readOnlyArrays} from '../sequence.js';
import {readZip,writeZip,limit} from './zip-format.js';

const ZipArchiveMode = Object.freeze({Read:0,Create:1,Update:2});
const CompressionLevel = Object.freeze({Optimal:0,Fastest:1,NoCompression:2,SmallestSize:3});
function fail(type,message) { throw new Thrown(makeException(type,message)); }
function format(fn) {
  try { return fn(); }
  catch (error) {
    if (error instanceof SyntaxError) fail('InvalidDataException',error.message);
    throw error;
  }
}
function relative(name) {
  if (typeof name!=='string' || name.length>4096 || /[:\0]/.test(name)) fail('IOException','Invalid ZIP entry name.');
  const path = name.replaceAll('\\','/').replace(/\/$/,'');
  const parts = path.split('/');
  if (parts.length>128 || parts.some(p=>!p || p==='.' || p==='..')) fail('IOException','Unsafe ZIP entry path.');
  return path;
}

export function compression(context) {
  const {tick,tag} = context;
  function storage(write) {
    if (!context.archiveStorage || write && !context.virtualWritable)
      fail('UnauthorizedAccessException','A mounted virtual file tree with suitable permissions is required.');
    return context.archiveStorage;
  }
  function open(path,mode) {
    if (arguments.length!==2 || ![0,1,2].includes(mode)) fail('ArgumentException','Expected path and ZipArchiveMode.');
    const tree = storage(mode!==0);
    const full = mode ? tree.mutableFile(path) : tree.Path.GetFullPath(path);
    const exists = tree.File.Exists(full);
    if (mode===1 && exists) fail('IOException','Archive already exists.');
    const initial = exists || mode===0 ? tree.read(full) : undefined;
    const entries = initial && (initial.length || mode!==2) ? format(()=>readZip(initial,tick)) : [];
    let closed = false, dirty = mode!==0 && !initial?.length;
    let size = entries.reduce((sum,e)=>sum+e.content.length,0);
    function active() {
      if (closed) fail('ObjectDisposedException','Archive closed.');
    }
    function entry({name,content}) {
      const result = Object.freeze({FullName:name,Name:name.split(/[\\/]/).at(-1),Length:content.length});
      tag?.(result,'ZipArchiveEntry','System.IO.Compression.ZipArchiveEntry');
      return result;
    }
    // Keep a live view of public wrappers, separate from the ZIP contents.
    // Duplicate paths denote distinct entries, so cache by position, not name.
    const wrappers = entries.map(entry);
    const reject = ()=>fail('NotSupportedException','ZIP entry collection is read-only.');
    Object.defineProperties(wrappers,{
      Count:{get:()=>wrappers.length},
      Contains:{value:item=>wrappers.includes(item)},
      IndexOf:{value:item=>wrappers.indexOf(item)},
      Add:{value:reject},Insert:{value:reject},Remove:{value:reject},
      RemoveAt:{value:reject},Clear:{value:reject}
    });
    const view = new Proxy(wrappers,{
      set:reject,deleteProperty:reject,defineProperty:reject,preventExtensions:reject,setPrototypeOf:reject
    });
    readOnlyArrays.add(view);
    tag?.(view,'ReadOnlyCollection<ZipArchiveEntry>','IReadOnlyList<ZipArchiveEntry>',
      'IList<ZipArchiveEntry>','IEnumerable<ZipArchiveEntry>');
    const archive = Object.freeze({
      Mode:mode,
      get Entries() { active(); return view; },
      GetEntry(name) {
        active();
        return wrappers.find(e=>e.FullName===name) ?? null;
      },
      CreateEntryFromFile(source,name,level=0) {
        active();
        if (!mode) fail('NotSupportedException','Archive is read-only.');
        if (![0,1,2,3].includes(level)) fail('ArgumentException','Invalid compression level.');
        relative(name);
        if (/[\\/]$/.test(name)) fail('IOException','Expected a file entry.');
        const content = tree.read(source);
        if (entries.length>=2048 || size+content.length>limit) fail('IOException','ZIP entry limit.');
        size += content.length;
        const item = {name,content};
        entries.push(item);
        const wrapper = entry(item);
        wrappers.push(wrapper);
        dirty = true;
        return wrapper;
      },
      Dispose() {
        if (closed) return;
        closed = true;
        if (!dirty) return;
        if (tree.File.Exists(full) ? tree.read(full)!==initial : initial!==undefined)
          fail('IOException','Virtual archive changed while open.');
        tree.write(full,format(()=>writeZip(entries,tick)));
      }
    });
    tag?.(archive,'ZipArchive','System.IO.Compression.ZipArchive','IDisposable');
    return archive;
  }

  function extract(path,destination,overwrite=false) {
    if (arguments.length>3 || typeof overwrite!=='boolean') fail('ArgumentException','Expected optional overwrite flag.');
    const tree = storage(true);
    const {Path,Directory,File} = tree;
    const root = Path.GetFullPath(destination);
    const prefix = root==='/' ? root : root+'/';
    const entries = format(()=>readZip(tree.read(path),tick));
    const seen = new Set(), parents = new Set([root]);
    let pathSize = 0;
    // Validate the entire directory before creating any files, even when
    // the unsafe or conflicting entry occurs at the end of the archive.
    const plan = entries.map(({name,content})=>{
      const dir = /[\\/]$/.test(name);
      const full = Path.GetFullPath(prefix+relative(name));
      pathSize += full.length;
      if (pathSize>limit || !full.startsWith(prefix) || dir && content.length)
        fail('IOException','Invalid extraction path.');
      if (!dir && (Directory.Exists(full) || !overwrite && (File.Exists(full) || seen.has(full))))
        fail('IOException','Destination already exists.');
      if (!dir) seen.add(full);
      for (let p = dir ? full : Path.GetDirectoryName(full); p && !parents.has(p); p=Path.GetDirectoryName(p))
        parents.add(p);
      return {dir,full,content};
    });
    for (const p of parents) if (seen.has(p) || File.Exists(p)) fail('IOException','File used as directory.');
    Directory.CreateDirectory(root);
    for (const {dir,full,content} of plan) {
      tick();
      Directory.CreateDirectory(dir ? full : Path.GetDirectoryName(full));
      if (!dir) {
        if (!overwrite && File.Exists(full)) fail('IOException','Destination already exists.');
        tree.write(full,content.slice());
      }
    }
  }
  const ZipFile = Object.freeze({Open:open,OpenRead:path=>open(path,0),ExtractToDirectory:extract});
  return {globals:{ZipFile,ZipArchiveMode,CompressionLevel}};
}
