import { system, format } from './system.js';
import { array } from './array.js';
import { metadata } from './metadata.js';
import { version } from './version.js';
import { uri } from './uri.js';
export { captureEnvironment } from './system/environment.js';

// Literal imports allow browser bundlers to split these namespaces. A script
// cannot supply a URL or module specifier.
const loaders = new Map([
  ['System.Numerics', async () => (await import('./bit-operations.js')).bitOperations],
  ['System.Buffers', async () => (await import('./buffers.js')).buffers],
  ['System.Buffers.Binary', async () => (await import('./binary-primitives.js')).binaryPrimitives],
  ['System.Runtime.CompilerServices', async () => (await import('./compiler-services.js')).compilerServices],
  ['System.Diagnostics.Metrics', async () => (await import('./metrics.js')).metrics],
  ['System.Security.Authentication', async () => (await import('./authentication.js')).authentication],
  ['System.Net.Security', async () => (await import('./authentication.js')).networkSecurity],
  ['System.Security.Cryptography', async () => (await import('./hashes.js')).hashes],
  ['System.Security.Cryptography.X509Certificates', async () => (await import('./certificates.js')).certificates],
  ['System.Reflection.Emit', async () => (await import('./emit.js')).emit],
  ['System.IO.Compression', async () => (await import('./compression/zip.js')).compression],
  ['System.IO', async () => (await import('./io-errors.js')).ioErrors],
  ['System.Net.NetworkInformation', async () => (await import('./network-information.js')).networkInformation],
  ['System.Net.Http', async () => (await import('./http.js')).http],
  ['System.Runtime.InteropServices', async () => (await import('./interop.js')).interop],
  ['System.Net', async () => (await import('./net.js')).net],
  ['System.Net.Sockets', async () => (await import('./sockets.js')).sockets],
  ['System.Net.WebSockets', async () => (await import('./websockets.js')).websockets],
  ['System.Threading', async () => (await import('./tasks.js')).threading],
  ['System.Diagnostics', async () => (await import('./diagnostics.js')).diagnostics],
  ['System.ComponentModel', async () => (await import('./component-model.js')).componentModel],
  ['System.Drawing', async () => (await import('./drawing.js')).drawing],
  ['System.Collections', async () => (await import('./legacy.js')).legacy],
  ['System.Collections.Concurrent', async () => (await import('./concurrent.js')).concurrent],
  ['System.Collections.Immutable', async () => (await import('./immutable.js')).immutable],
  ['System.Collections.Specialized', async () => (await import('./specialized.js')).specialized],
  ['System.Timers', async () => (await import('./timers.js')).timers],
  ['System.Text.RegularExpressions', async () => (await import('./regex.js')).regex],
  ['System.Threading.Tasks', async () => (await import('./tasks.js')).tasks],
  ['System.Collections.Generic', async () => (await import('./collections.js')).collections],
  ['System.Linq', async () => (await import('./linq.js')).linq],
  ['System.Linq.Expressions', async () => (await import('./expression-trees.js')).expressionTrees],
  ['System.Text', async () => (await import('./text.js')).text],
  ['System.Text.Json', async () => (await import('./json.js')).json],
  ['System.Globalization', async () => (await import('./globalization.js')).globalization],
  ['System.Xml.Linq', async () => (await import('./xml.js')).xml],
  ['System.Xml.Serialization', async () => (await import('./xml-serializer.js')).xmlSerializer],
]);

export async function loadNamespaces(unit,hasFiles = false) {
  const selected = new Set();
  for (const path of [...unit.usings.map(u=>u.name),...(unit.qualified ?? [])]) {
    let best;
    for (const name of loaders.keys()) {
      if ((path === name || path.startsWith(name + '.')) && (!best || name.length > best.length))
        best = name;
    }
    if (best) selected.add(best);
  }
  const modules = await Promise.all([...selected].map(async name => [name,await loaders.get(name)()]));
  // Share a single virtual tree without exposing System.IO to XML or ZIP-only scripts.
  if (hasFiles && (selected.has('System.Xml.Linq') || selected.has('System.IO.Compression')) && !selected.has('System.IO')) {
    const {virtualFiles} = await import('./virtual-files.js');
    const entry = modules.find(([name])=>name==='System.Xml.Linq' || name==='System.IO.Compression');
    const factory = entry[1];
    entry[1] = context=>{
      const tree = virtualFiles(context.virtualFiles,{...context,attachArchive:storage=>context.archiveStorage=storage});
      context.readVirtualText = tree.File.ReadAllText;
      return factory(context);
    };
  }
  return modules;
}

export function library(context, extra) {
  const globals = Object.create(null), classes = Object.create(null), defaults = Object.create(null);
  const staticNames = new WeakMap(), namespaces = new WeakMap();
  const modules = [], converters = [], indexers = [], members = [];
  const namespacePaths = new Map();
  const collectionTargets = new Set();
  if (extra?.some(([name])=>name==='System.Reflection.Emit')) context.emitNamespace = Object.create(null);
  const reflection = metadata(context);
  context.descriptorType = reflection.descriptorType;
  context.constructorInfo = reflection.constructorInfo;
  context.methodBinding = reflection.methodBinding;
  context.assignable = reflection.assignable;
  context.isScriptMember = reflection.isScriptMember;
  context.describe = reflection.describe;
  context.registerEnum = reflection.registerEnum;
  context.registerTypes = reflection.registerTypes;
  for (const [path, factory] of [['System',()=>reflection],['System',system],['System',array],
    ['System',version],['System',uri],...extra]) {
    const module = factory(context);
    modules.push(module);
    for (const name of module.collectionTargets ?? []) {
      collectionTargets.add(name);
      collectionTargets.add(path+'.'+name);
    }
    if (module.convert) converters.push(module);
    if (module.index) indexers.push(module);
    if (module.member) members.push(module);
    let namespace = globals;
    let prefix = '';
    for (const key of path.split('.')) {
      namespace = namespace[key] ??= Object.create(null);
      prefix += key + '.';
      namespacePaths.set(prefix,namespace);
    }
    Object.assign(classes,module.classes);
    Object.assign(defaults,module.defaults);
    for (const key of Object.keys(module.globals ?? {})) {
      const value = module.globals[key];
      namespace[key] = globals[key] = value;
      if (value && (typeof value==='object' || typeof value==='function')) staticNames.set(value,key);
    }
    if (!namespaces.has(namespace)) namespaces.set(namespace,new Set());
    for (const key of Object.keys(module.classes ?? {})) namespaces.get(namespace).add(key);
  }
  const bases = modules.filter(m=>m.inherited);
  return {
    globals, classes, defaults, collectionTargets, format, describe:reflection.describe, formatEnum:reflection.formatEnum,
    inherited:bases.length ? (receiver,key,context)=>{
      for (const module of bases) {
        const ref = module.inherited(receiver,key,context);
        if (ref) return ref;
      }
    } : undefined,
    baseView(receiver) {
      for (const module of bases) {
        const view = module.baseView(receiver);
        if (view) return view;
      }
    },
    expressionTree:modules.find(module=>module.expressionTree)?.expressionTree,
    descriptorType:reflection.descriptorType,
    namespace:path=>namespacePaths.get(path),
    deconstruct(value) {
      for (const module of modules) {
        const parts = module.deconstruct?.(value);
        if (parts) return parts;
      }
    },
    staticName:target=>staticNames.get(target),
    // A type with no built-in static members still supports script extensions.
    // Never hand the underlying JavaScript constructor to a script.
    classSymbol(namespace,key,args) {
      if (namespace===globals ? !Object.hasOwn(classes,key) : !namespaces.get(namespace)?.has(key)) return;
      const symbol = Object.freeze(Object.create(null));
      staticNames.set(symbol,key+(args?.length ? '<'+args.join(',')+'>' : ''));
      return symbol;
    },
    convert(value,type) {
      for (const module of converters) {
        const result = module.convert(value,type);
        if (result !== undefined) return result;
      }
    },
    dispose() { for (const module of modules) module.dispose?.(); },
    index(target,key,hint) {
      for (const module of indexers) {
        const ref = module.index(target,key,hint);
        if (ref) return ref;
      }
    },
    member(target,key,context) {
      for (const module of members) {
        const ref = module.member(target,key,context);
        if (ref) return ref;
      }
    }
  };
}
