import { Thrown } from '../runtime/errors.js';
import { decimalText, isDecimal } from '../decimal.js';
import { xml } from './xml.js';
import { isStringWriter } from './string-writer.js';
import { deserializeXml } from './xml-deserialize.js';
import { simple } from '../runtime/types.js';
import { byteCodec } from './system/byte-codec.js';

const itemNames = new Map(Object.entries({
  bool:'boolean', byte:'unsignedByte', sbyte:'byte', ushort:'unsignedShort',
  uint:'unsignedInt', ulong:'unsignedLong', DateTime:'dateTime', Guid:'guid'
}));

function invalid(Message) {
  throw new Thrown({Name:'InvalidOperationException',Message});
}

function scalar(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (typeof value === 'number') return value === Infinity ? 'INF' : value === -Infinity ? '-INF' : String(value);
  if (isDecimal(value)) return decimalText(value);
  invalid('Expected an XML scalar');
}

export function xmlSerializer(context) {
  const {tick,scriptType,descriptorType,lookupType,member} = context;
  const {XElement,XAttribute} = xml(context).classes;
  const {ToBase64String,FromBase64String} = byteCodec(tick);
  const schemas = new WeakMap();

  // Read only literal names from the declaration, never execute attribute arguments.
  function attribute(node,key) {
    let result;
    for (const a of node.attributes ?? []) {
      tick();
      const name = a.name.split('.').at(-1);
      if (name !== key && name !== key+'Attribute') continue;
      if (result) invalid('Multiple XML mappings for '+key+' are unsupported');
      result = a;
    }
    return result;
  }
  function xmlName(annotation,fallback,itemType,binary=false) {
    if (!annotation?.args.length) return fallback;
    let args = annotation.args;
    if (binary) {
      let specified = false;
      args = args.filter(arg=>{
        if (arg.kind !== 'assign' || arg.op !== '=' || arg.left.kind !== 'name' || arg.left.name !== 'DataType') return true;
        if (specified || arg.right.kind !== 'literal' || arg.right.value !== 'base64Binary')
          invalid('Expected XML base64Binary data');
        specified = true;
        return false;
      });
      if (!args.length) return fallback;
    }
    // A literal typeof(T) may repeat the declared item type, but cannot
    // select a different constructor or enable polymorphic binding.
    if (itemType) {
      let specified = false;
      args = args.filter(arg=>{
        const type = arg.kind === 'assign' && arg.op === '=' && arg.left.kind === 'name' && arg.left.name === 'Type'
          ? arg.right : arg;
        if (type.kind !== 'typeof') return true;
        if (specified || type.name !== itemType.replace(/\?$/,'')) invalid('Unsupported XML item type');
        specified = true;
        return false;
      });
      if (!args.length) return fallback;
    }
    let [arg] = args;
    const nameKey = /XmlAttribute(?:Attribute)?$/.test(annotation.name) ? 'AttributeName' : 'ElementName';
    if (arg.kind === 'assign' && arg.op === '=' && arg.left.kind === 'name' && arg.left.name === nameKey)
      arg = arg.right;
    if (args.length !== 1 || arg.kind !== 'literal' || typeof arg.value !== 'string')
      invalid('Expected one literal XML name');
    return arg.value || fallback;
  }
  function collectionShape(field,wrapper,item,element) {
    const type = field.type.replace(/\?$/,'');
    const array = type.endsWith('[]');
    const itemType = array ? type.slice(0,-2) : /^(?:System\.Collections\.Generic\.)?List<(.+)>$/.exec(type)?.[1];
    if (!itemType) {
      if (wrapper || item) invalid('XML array annotations require an array or List<T>');
      return;
    }
    if (/[<>\[\]]/.test(itemType)) invalid('Nested XML collection types are unsupported');
    const short = simple(itemType);
    return {type,array,itemType,wrapped:!element,
      itemName:xmlName(item,itemNames.get(short) ?? short,itemType)};
  }
  function schema(cls) {
    if (schemas.has(cls)) return schemas.get(cls);
    const bases = new Set(), fields = new Map();
    for (let base = cls; base; base = base.base && lookupType(base.base,base)) {
      tick();
      if (bases.has(base) || bases.size >= 64) invalid('Invalid class hierarchy');
      bases.add(base);
    }
    for (const owner of [...bases].reverse()) {
      for (const field of owner.fields) {
        tick();
        if (!field.public || field.static || field.event || field.parameters || field.readonly) continue;
        if (field.accessors && (!field.accessors.get ||
          field.accessors.get.modifiers.some(m=>['private','protected','internal'].includes(m)))) continue;
        if (attribute(field,'XmlIgnore')) continue;
        const attr = attribute(field,'XmlAttribute'), text = attribute(field,'XmlText');
        const element = attribute(field,'XmlElement');
        const wrapper = attribute(field,'XmlArray'), item = attribute(field,'XmlArrayItem');
        if ([attr,text,element,wrapper || item].filter(Boolean).length > 1) invalid('Conflicting XML annotations');
        // byte[] is an XML scalar unless the declaration requests array elements.
        const binary = !wrapper && !item && /^(?:byte|(?:System\.)?Byte)\[\]\??$/.test(field.type);
        const collection = !binary && collectionShape(field,wrapper,item,element);
        const setter = field.accessors?.set;
        const writable = !field.accessors || setter && !setter.modifiers.some(m=>['private','protected','internal'].includes(m));
        const name = xmlName(attr ?? element ?? wrapper ?? (binary ? text : undefined),field.name,undefined,binary);
        fields.set(field.name,{key:field.name,name,attr,text,collection,binary,
          type:field.type,owner,writable});
      }
    }
    const result = {root:xmlName(attribute(cls,'XmlRoot'),cls.name),fields:[...fields.values()]};
    schemas.set(cls,result);
    return result;
  }

  function serialize(root,value) {
    const active = new Set();
    let remaining = 1048576, nodes = 16384;
    function charge(text) {
      if ((remaining -= text.length) < 0) throw new RangeError('XML length limit exceeded');
      return text;
    }
    function visit(name,item) {
      tick();
      if (active.size >= 64 || --nodes < 0) throw new RangeError('XML object graph limit exceeded');
      if (active.has(item)) invalid('Cyclic XML object graph');
      const node = XElement(charge(name));
      const cls = scriptType(item);
      if (!cls) {
        node.Add(charge(scalar(item)));
        return node;
      }
      active.add(item);
      for (const field of schema(cls).fields) {
        tick();
        const value = member(item,field.key).get();
        if (value == null) continue;
        if (field.binary && !Array.isArray(value)) invalid('Expected XML byte array data');
        const data = field.binary ? ToBase64String(value) : value;
        if (field.attr) node.Add(XAttribute(charge(field.name),charge(scalar(data))));
        else if (field.text) node.Add(charge(scalar(data)));
        else if (field.collection) {
          if (!Array.isArray(data)) invalid('Expected XML array data');
          const {wrapped,itemName} = field.collection;
          if (wrapped && --nodes < 0) throw new RangeError('XML object graph limit exceeded');
          const parent = wrapped ? XElement(charge(field.name)) : node;
          if (wrapped) node.Add(parent);
          for (let i=0;i<data.length;i++) {
            tick();
            const entry = Object.getOwnPropertyDescriptor(data,i);
            if (!entry || !Object.hasOwn(entry,'value')) invalid('Expected XML array data');
            if (entry.value != null) parent.Add(visit(wrapped ? itemName : field.name,entry.value));
          }
        } else node.Add(visit(field.name,data));
      }
      active.delete(item);
      return node;
    }
    return '<?xml version="1.0" encoding="utf-16"?>\n'+visit(root,value).ToString();
  }

  function XmlSerializer(type) {
    const cls = descriptorType(type);
    if (!cls || typeof cls !== 'object' || !['class','struct','record'].includes(cls.kind))
      invalid('Expected a script type for XML serialization');
    return Object.freeze({
      Deserialize:reader=>deserializeXml(context,schema,cls,reader,FromBase64String),
      Serialize(writer,value) {
        if (!isStringWriter(writer,context)) invalid('Expected a local StringWriter');
        if (scriptType(value) !== cls) invalid('Incorrect XML root type');
        writer.Write(serialize(schema(cls).root,value));
      }
    });
  }
  return {classes:{XmlSerializer}};
}
