// ECMA-335 II.22. The list columns of TypeDef delimit contiguous ranges
// of one-based MethodDef row IDs. In unoptimized metadata MethodPtr may
// redirect those ranges, so do not interpret such a table as MethodDef IDs.
const TypeRef=1, TypeDef=2, Field=4, MethodPtr=5, MethodDef=6, TypeSpec=27, ImplMap=28, NestedClass=41, GenericParam=42;

function index(value,max,min=1) {
  if (!Number.isInteger(value) || value<min || value>max) throw new RangeError('Invalid managed catalog index');
  return value;
}

export function catalog({tables,heaps}) {
  let remainingRows = 100000, remainingChars = 4*1024*1024;
  function count(table) {
    const n = index(tables.count(table),remainingRows,0);
    remainingRows -= n;
    return n;
  }
  function text(id,optional=false) {
    const value = heaps.string(index(id,0xffffffff,optional ? 0 : 1));
    if (typeof value !== 'string' || (!optional && !value) || value.length>4096 ||
        (remainingChars-=value.length)<0 || /[\x00-\x1f\x7f]/.test(value))
      throw new RangeError('Invalid managed catalog name');
    return value;
  }
  if (count(MethodPtr)) throw new TypeError('Unsupported managed MethodPtr table');
  const types = count(TypeDef), methods = count(MethodDef);
  const skipTypes = new Set(), skipMethods = new Set();
  for (let rid=1,n=count(NestedClass);rid<=n;rid++) {
    const [nested,enclosing] = tables.row(NestedClass,rid);
    skipTypes.add(index(nested,types));
    index(enclosing,types);
  }
  for (let rid=1,n=count(GenericParam);rid<=n;rid++) {
    const owner = index(tables.row(GenericParam,rid)[2],0xffffffff);
    if (owner&1) skipMethods.add(index(owner>>>1,methods));
    else skipTypes.add(index(owner>>>1,types));
  }
  for (let rid=1,n=count(ImplMap);rid<=n;rid++) {
    const member = index(tables.row(ImplMap,rid)[1],0xffffffff);
    if (member&1) skipMethods.add(index(member>>>1,methods));
    else index(member>>>1,tables.count(Field));
  }
  function excludedBase(extendsIndex) {
    if (!extendsIndex) return false;
    const tag = extendsIndex&3;
    if (tag===2) {
      index(extendsIndex>>>2,tables.count(TypeSpec));
      return false;
    }
    if (tag===3) throw new RangeError('Invalid managed base type');
    const table = tag===1 ? TypeRef : TypeDef;
    const base = tables.row(table,index(extendsIndex>>>2,tables.count(table)));
    return text(base[2],true)==='System' &&
      ['Enum','ValueType','Delegate','MulticastDelegate'].includes(text(base[1]));
  }

  const result = [];
  let row = types ? tables.row(TypeDef,1) : null;
  let start = row ? row[5] : methods+1;
  if (start!==1) throw new RangeError('Invalid managed MethodList origin');
  for (let typeId=1;typeId<=types;typeId++) {
    const [flags,nameId,namespaceId,base] = row;
    row = typeId<types ? tables.row(TypeDef,typeId+1) : null;
    const first = start;
    start = row ? index(row[5],methods+1,first) : methods+1;
    index(flags,0xffffffff,0);
    index(base,0xffffffff,0);
    if (first===start) continue;
    const simple = text(nameId);
    // A module initializer can affect every type, even those without a .cctor.
    if (simple==='<Module>') {
      for (let rid=first;rid<start;rid++)
        if (text(tables.row(MethodDef,rid)[3])==='.cctor')
          throw new TypeError('Unsupported managed module initializer');
      continue;
    }
    // Exclude nested types, interfaces, imported and Windows Runtime types.
    if (skipTypes.has(typeId) || (flags&7)>1 || (flags&0x5020) ||
        simple.includes('`') || excludedBase(base)) continue;
    const namespace = text(namespaceId,true);
    const type = namespace ? namespace+'.'+simple : simple;
    const mark = result.length;
    for (let rid=first;rid<start;rid++) {
      const [rva,impl,attributes,id,signature] = tables.row(MethodDef,rid);
      const name = text(id);
      // A type initializer can appear after ordinary methods. Discard the
      // entire type rather than exposing methods without running its initializer.
      if (name==='.cctor') {
        result.length = mark;
        break;
      }
      index(rva,0xffffffff,0);
      index(impl,0xffff,0);
      index(attributes,0xffff,0);
      // Allow only static managed IL. HideBySig and optimization hints
      // are harmless, unlike P/Invoke, synchronized or runtime methods.
      if (!rva || skipMethods.has(rid) || !(attributes&0x10) ||
          (attributes&~0x97) || (attributes&7)===7 || (impl&~0x3c8) ||
          name==='.ctor' || name.includes('`')) continue;
      // Consumers may build a fully qualified string for every method.
      if ((remainingChars-=type.length)<0) throw new RangeError('Managed catalog name limit exceeded');
      result.push({type,name,rid,rva,public:!!(flags&1) && (attributes&7)===6,
        signature:index(signature,0xffffffff)});
    }
  }
  return result;
}
