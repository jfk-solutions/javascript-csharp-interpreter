import { Thrown } from '../runtime/errors.js';
import { simple } from '../runtime/types.js';
import { numbers } from './system/numbers.js';
import { DateTime } from './system/dates.js';
import { Guid } from './system/guid.js';
import { parseDocument } from './xml.js';
import { readLocalText } from './string-reader.js';

const xsi = '{http://www.w3.org/2001/XMLSchema-instance}';
const integers = new Set(['sbyte','byte','short','ushort','int','uint','long','ulong']);
const arrayType = Symbol.for('csharp.arrayType');
const elementType = Symbol.for('csharp.elementType');
function invalid(Message) {
  throw new Thrown({Name:'InvalidOperationException',Message});
}

function primitive(text,type) {
  if (!/^(?:System\.)?\w+$/.test(type)) invalid('Unsupported XML scalar type');
  const name = simple(type);
  if (name === 'string') return text;
  if (name === 'char' && text.length === 1) return text;
  const s = text.trim();
  if (name === 'bool') {
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  if (name === 'DateTime') return DateTime.Parse(s,null,128);
  if (name === 'Guid') return Guid.Parse(s);
  if (integers.has(name) && /^[+-]?\d+$/.test(s)) return numbers[name].Parse(s);
  if (name === 'decimal' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return numbers.decimal.Parse(s);
  if (name === 'float' || name === 'double') {
    if (s === 'INF') return Infinity;
    if (s === '-INF') return -Infinity;
    if (s === 'NaN') return NaN;
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return numbers[name].Parse(s);
  }
  invalid('Invalid or unsupported XML scalar for '+type);
}

export function deserializeXml(context,schema,cls,reader,decodeBase64) {
  const {tick,constructScript,lookupType,member} = context;
  const source = readLocalText(reader,context);
  if (source === undefined) invalid('Expected a local StringReader or StreamReader');
  const text = new WeakMap();
  function bind(node,declared,owner,depth,binary=false) {
    tick();
    const type = declared.replace(/\?$/,'');
    if (node.Attribute(xsi+'type')) invalid('Polymorphic XML type annotations are unsupported');
    const nested = !binary && lookupType(type,owner);
    const nil = node.Attribute(xsi+'nil')?.Value;
    if (nil === 'true' || nil === '1') {
      if (binary || declared.endsWith('?') || simple(type) === 'string' || nested?.kind === 'class') return null;
      invalid('Unexpected null XML value');
    }
    if (nested) return visit(node,nested,depth+1);
    if (node.Elements().length) invalid('Expected scalar XML content');
    const raw = text.get(node) ?? '';
    return binary ? decodeBase64(raw) : primitive(raw,type);
  }
  function collection(nodes,field,depth) {
    const {type,array,itemType,itemName,wrapped} = field.collection;
    if (!array && !context.createList) invalid('XML lists require System.Collections.Generic');
    if (wrapped) {
      if (nodes.length !== 1) invalid('Duplicate XML collection '+field.name);
      const wrapper = nodes[0];
      if (wrapper.Attribute(xsi+'type')) invalid('Polymorphic XML type annotations are unsupported');
      const nil = wrapper.Attribute(xsi+'nil')?.Value;
      if (nil === 'true' || nil === '1') return null;
      nodes = wrapper.Elements().filter(item => item.Name.NamespaceName === wrapper.Name.NamespaceName &&
        item.Name.LocalName === itemName);
    }
    const values = nodes.map(node=>bind(node,itemType,field.owner,depth));
    if (array) return Object.defineProperty(values,arrayType,{value:type});
    const result = context.createList(values);
    Object.defineProperty(result,elementType,{value:itemType});
    context.tag?.(result,type,'List');
    return result;
  }
  function visit(node,declared,depth) {
    tick();
    if (depth >= 64) throw new RangeError('XML object graph limit exceeded');
    if (!['class','struct','record'].includes(declared.kind) || declared.static || declared.abstract)
      invalid('Expected a concrete script DTO');
    const constructors = declared.methods.filter(method=>!method.static && method.name === declared.name);
    if (constructors.length && !constructors.some(method=>!method.parameters.length &&
        !method.modifiers?.some(m=>['private','protected','internal'].includes(m))))
      invalid('XML DTO requires a parameterless constructor');
    const dto = constructScript(declared);
    const children = new Map();
    for (const child of node.Elements()) {
      if (child.Name.NamespaceName !== node.Name.NamespaceName) continue;
      const name = child.Name.LocalName;
      if (!children.has(name)) children.set(name,[]);
      children.get(name).push(child);
    }
    // Only declaration names can reach member lookup. Unknown input names
    // are ignored, never used to select a type, constructor or property.
    for (const field of schema(declared).fields) {
      tick();
      if (!field.writable) continue;
      let value;
      if (field.attr || field.text) {
        const raw = field.attr ? node.Attribute(field.name)?.Value : text.get(node);
        if (raw === undefined) continue;
        value = field.binary ? decodeBase64(raw) : primitive(raw,field.type.replace(/\?$/,''));
      } else {
        const nodes = children.get(field.name);
        if (!nodes) continue;
        children.delete(field.name);
        if (field.collection) value = collection(nodes,field,depth);
        else {
          if (nodes.length !== 1) invalid('Duplicate XML member '+field.name);
          value = bind(nodes[0],field.type,field.owner,depth,field.binary);
        }
      }
      const target = member(dto,field.key);
      if (!target.set) invalid('XML member is not writable');
      target.set(value,field.type);
    }
    return dto;
  }
  try {
    const {Root} = parseDocument(source,tick,text);
    const mapping = schema(cls);
    if (Root.Name.LocalName !== mapping.root ||
        Root.Name.NamespaceName && !mapping.fields.some(f=>f.attr && f.name === 'xmlns'))
      invalid('Unexpected XML root');
    if (Root.Attribute(xsi+'type')) invalid('Polymorphic XML type annotations are unsupported');
    return visit(Root,cls,0);
  } catch (error) {
    if (error instanceof Thrown && ['XmlException','FormatException','OverflowException'].includes(error.value.Name))
      invalid('Invalid XML document: '+error.value.Message);
    throw error;
  }
}
