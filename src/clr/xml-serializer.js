import { Thrown } from '../runtime/errors.js';
import { decimalText, isDecimal } from '../decimal.js';
import { xml } from './xml.js';
import { isStringWriter } from './string-writer.js';
import { deserializeXml } from './xml-deserialize.js';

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
  const schemas = new WeakMap();

  // Read only literal names from the declaration, never execute attribute arguments.
  function attribute(node,key) {
    return node.attributes?.find(a=>{
      tick();
      const name = a.name.split('.').at(-1);
      return name === key || name === key+'Attribute';
    });
  }
  function xmlName(annotation,fallback) {
    if (!annotation?.args.length) return fallback;
    let [arg] = annotation.args;
    const nameKey = /XmlAttribute(?:Attribute)?$/.test(annotation.name) ? 'AttributeName' : 'ElementName';
    if (arg.kind === 'assign' && arg.op === '=' && arg.left.kind === 'name' && arg.left.name === nameKey)
      arg = arg.right;
    if (annotation.args.length !== 1 || arg.kind !== 'literal' || typeof arg.value !== 'string')
      invalid('Expected one literal XML name');
    return arg.value || fallback;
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
        if (Number(!!attr)+Number(!!text)+Number(!!element) > 1) invalid('Conflicting XML annotations');
        const setter = field.accessors?.set;
        const writable = !field.accessors || setter && !setter.modifiers.some(m=>['private','protected','internal'].includes(m));
        fields.set(field.name,{key:field.name,name:xmlName(attr ?? element,field.name),attr,text,element,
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
        const data = member(item,field.key).get();
        if (data == null) continue;
        if (field.attr) node.Add(XAttribute(charge(field.name),charge(scalar(data))));
        else if (field.text) node.Add(charge(scalar(data)));
        else if (Array.isArray(data)) {
          if (!field.element) invalid('XML collections require XmlElement');
          for (let i=0;i<data.length;i++) {
            tick();
            const entry = Object.getOwnPropertyDescriptor(data,i);
            if (!entry || !Object.hasOwn(entry,'value')) invalid('Expected XML array data');
            if (entry.value != null) node.Add(visit(field.name,entry.value));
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
      Deserialize:reader=>deserializeXml(context,schema,cls,reader),
      Serialize(writer,value) {
        if (!isStringWriter(writer,context)) invalid('Expected a local StringWriter');
        if (scriptType(value) !== cls) invalid('Incorrect XML root type');
        writer.Write(serialize(schema(cls).root,value));
      }
    });
  }
  return {classes:{XmlSerializer}};
}
