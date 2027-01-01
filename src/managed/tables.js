// ECMA-335 II.22 and II.24.2.6. A column is a fixed byte width, a heap
// flag, or an index whose width depends on the largest target table.
const str = 'string', guid = 'guid', blob = 'blob';
const heapFlags = {string:1,guid:2,blob:4};
const coded = (tagBits,...targets)=>({targets,limit:0x10000 >>> tagBits});
const ref = table=>coded(0,table);
const typeDefOrRef = coded(2,2,1,27);
const hasConstant = coded(2,4,8,23);
const hasAttribute = coded(5,6,4,1,2,8,9,10,0,14,23,20,17,26,27,32,35,38,39,40,42,44,43);
const hasMarshal = coded(1,4,8);
const hasSecurity = coded(2,2,6,32);
const memberParent = coded(3,2,1,26,6,27);
const hasSemantics = coded(1,20,23);
const methodDefOrRef = coded(1,6,10);
const forwarded = coded(1,4,6);
const implementation = coded(2,38,35,39);
const attributeType = coded(3,6,10); // Only tags 2 and 3 are assigned.
const resolutionScope = coded(2,0,26,35,1);
const typeOrMethod = coded(1,2,6);

const schemas = [
  [2,str,guid,guid,guid],                  // 00 Module
  [resolutionScope,str,str],              // 01 TypeRef
  [4,str,str,typeDefOrRef,ref(4),ref(6)],  // 02 TypeDef
  [ref(4)],                               // 03 FieldPtr
  [2,str,blob],                           // 04 Field
  [ref(6)],                               // 05 MethodPtr
  [4,2,2,str,blob,ref(8)],                // 06 MethodDef
  [ref(8)],                               // 07 ParamPtr
  [2,2,str],                              // 08 Param
  [ref(2),typeDefOrRef],                  // 09 InterfaceImpl
  [memberParent,str,blob],                // 0A MemberRef
  [1,1,hasConstant,blob],                 // 0B Constant
  [hasAttribute,attributeType,blob],      // 0C CustomAttribute
  [hasMarshal,blob],                      // 0D FieldMarshal
  [2,hasSecurity,blob],                   // 0E DeclSecurity
  [2,4,ref(2)],                           // 0F ClassLayout
  [4,ref(4)],                             // 10 FieldLayout
  [blob],                                 // 11 StandAloneSig
  [ref(2),ref(20)],                       // 12 EventMap
  [ref(20)],                              // 13 EventPtr
  [2,str,typeDefOrRef],                   // 14 Event
  [ref(2),ref(23)],                       // 15 PropertyMap
  [ref(23)],                              // 16 PropertyPtr
  [2,str,blob],                           // 17 Property
  [2,ref(6),hasSemantics],                // 18 MethodSemantics
  [ref(2),methodDefOrRef,methodDefOrRef],  // 19 MethodImpl
  [str],                                  // 1A ModuleRef
  [blob],                                 // 1B TypeSpec
  [2,forwarded,str,ref(26)],              // 1C ImplMap
  [4,ref(4)],                             // 1D FieldRVA
  [4,4],                                  // 1E EncLog
  [4],                                    // 1F EncMap
  [4,2,2,2,2,4,blob,str,str],             // 20 Assembly
  [4],                                    // 21 AssemblyProcessor
  [4,4,4],                                // 22 AssemblyOS
  [2,2,2,2,4,blob,str,str,blob],          // 23 AssemblyRef
  [4,ref(35)],                            // 24 AssemblyRefProcessor
  [4,4,4,ref(35)],                        // 25 AssemblyRefOS
  [4,str,blob],                           // 26 File
  [4,4,str,str,implementation],           // 27 ExportedType
  [4,4,str,implementation],               // 28 ManifestResource
  [ref(2),ref(2)],                        // 29 NestedClass
  [2,2,typeOrMethod,str],                 // 2A GenericParam
  [methodDefOrRef,blob],                  // 2B MethodSpec
  [ref(42),typeDefOrRef]                  // 2C GenericParamConstraint
];

export function readTables(streams) {
  const bytes = streams.get('#~');
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected a #~ metadata stream');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let offset = 0;
  function reserve(length) {
    if (length > view.byteLength-offset) throw new RangeError('Truncated #~ metadata stream');
    const start = offset;
    offset += length;
    return start;
  }
  reserve(24);
  const heaps = view.getUint8(6);
  const valid = view.getBigUint64(8,true);
  if (valid >> BigInt(schemas.length)) throw new RangeError('Unsupported #~ metadata table');
  const counts = new Uint32Array(64), layouts = [];
  for (let id=0;id<schemas.length;id++) {
    if (!(valid & (1n << BigInt(id)))) continue;
    const rows = view.getUint32(reserve(4),true);
    if (rows>0xffffff) throw new RangeError('Invalid metadata row count');
    counts[id] = rows;
  }
  if (heaps & 0x40) reserve(4); // Optional extra header word.

  function width(column) {
    if (typeof column==='number') return column;
    if (typeof column==='string') return heaps & heapFlags[column] ? 4 : 2;
    return column.targets.some(id=>counts[id]>=column.limit) ? 4 : 2;
  }
  // Widths can depend on later tables. Validate every table up front, but
  // keep storage bounded by the schema size regardless of the row counts.
  for (let id=0;id<schemas.length;id++) {
    if (!counts[id]) continue;
    const widths = schemas[id].map(width);
    const size = widths.reduce((a,b)=>a+b,0);
    layouts[id] = {widths,size,start:reserve(size*counts[id])};
  }
  function count(tableId) {
    if (!Number.isInteger(tableId) || tableId<0 || tableId>=counts.length)
      throw new RangeError('Invalid metadata table ID');
    return counts[tableId];
  }
  function row(tableId,rid) {
    const rows = count(tableId);
    if (!Number.isInteger(rid) || rid<1 || rid>rows) throw new RangeError('Invalid metadata row ID');
    const {widths,size,start} = layouts[tableId];
    let position = start+(rid-1)*size;
    return widths.map(n=>{
      const value = n===1 ? view.getUint8(position) :
        n===2 ? view.getUint16(position,true) : view.getUint32(position,true);
      position += n;
      return value;
    });
  }
  return {count,row};
}
