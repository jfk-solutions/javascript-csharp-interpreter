import {Thrown, makeException} from '../runtime/errors.js';
import {canonical} from '../runtime/generics.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {simple} from '../runtime/types.js';
import {iterate,isSequence} from './sequence.js';

const integerBounds = new Set(['sbyte','byte','short','ushort','int','uint','long','ulong']);

// Factory validation works only on registered node metadata. Bounds and
// initializer expressions are evaluated later by the compiled delegate.
export function expressionArrays({make,info,typeName,runtime,list,error}) {
  function element(array) {
    const {type} = info(array);
    if (!type?.endsWith('[]')) throw error('Expected a one-dimensional array');
    return type.slice(0,-2);
  }
  function inputs(args) {
    const [source] = args;
    // Freeze a separate list. Neither mutations of the caller's params
    // array nor later enumeration of a lazy source may change this tree.
    if (args.length === 1 && Array.isArray(source)) {
      const nodes = [];
      for (let i=0;i<source.length;i++) {
        runtime.tick();
        const field = Object.getOwnPropertyDescriptor(source,i);
        if (!field || !Object.hasOwn(field,'value')) throw error('Expected an array of expressions');
        nodes.push(field.value);
      }
      return nodes;
    }
    if (args.length === 1 && typeof source !== 'string' && isSequence(source))
      return Array.from(iterate(source,runtime.tick));
    return args;
  }
  function referenceConversion(source,target) {
    if (source.IsValueType || target.IsValueType) return false;
    if (target.FullName === 'System.Object') return true;
    if (runtime.lookupType && scriptAssignable(runtime.lookupType(typeName(source)),
        runtime.lookupType(typeName(target)),runtime.lookupType)) return true;
    const seen = new Set();
    for (let type=source;type && !seen.has(type);type=type.BaseType) {
      runtime.tick();
      if (type === target || type.FullName === target.FullName) return true;
      if (seen.size >= 64) throw error('Inheritance depth limit exceeded');
      seen.add(type);
    }
    return false;
  }
  function create(descriptor,expressions,bounds) {
    const type = typeName(descriptor);
    if (descriptor.ContainsGenericParameters || ['Void','void'].includes(simple(type)) ||
        type.endsWith('&') || type.endsWith('*'))
      throw error('Invalid array element type');
    const nodes = inputs(expressions);
    if (bounds && nodes.length !== 1) throw error('Expected one array bound');
    for (const node of nodes) {
      runtime.tick();
      const source = info(node).type;
      if (bounds) {
        if (!integerBounds.has(simple(source)) || source.endsWith('?'))
          throw error('Expected an integer array bound');
      } else if (canonical(source) !== canonical(type)) {
        // NewArrayInit does not insert numeric conversions or boxing.
        if (!referenceConversion(node.Type,descriptor))
          throw new Thrown(makeException('InvalidOperationException',
            'Expression type cannot initialize the array element type'));
      }
    }
    return make(bounds ? 'NewArrayBounds' : 'NewArrayInit',type+'[]',{Expressions:list(nodes)});
  }
  return {
    ArrayIndex(array,index) {
      if (arguments.length !== 2) throw error('Expected one array index');
      const type = element(array);
      if (canonical(info(index).type) !== 'int') throw error('Expected an Int32 array index');
      return make('ArrayIndex',type,{
        Left:array,Right:index,Method:null,Conversion:null,IsLifted:false,IsLiftedToNull:false
      });
    },
    ArrayLength(array) {
      if (arguments.length !== 1) throw error('Expected an array');
      element(array);
      return make('ArrayLength','int',{Operand:array,Method:null,IsLifted:false,IsLiftedToNull:false});
    },
    NewArrayInit:(descriptor,...nodes) => create(descriptor,nodes,false),
    NewArrayBounds:(descriptor,...nodes) => create(descriptor,nodes,true)
  };
}
