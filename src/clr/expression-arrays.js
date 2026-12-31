import {Thrown, makeException} from '../runtime/errors.js';
import {canonical} from '../runtime/generics.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {simple} from '../runtime/types.js';
import {iterate,isSequence} from './sequence.js';

const integerBounds = new Set(['sbyte','byte','short','ushort','int','uint','long','ulong']);

// Factory validation works only on registered node metadata. Bounds and
// initializer expressions are evaluated later by the compiled delegate.
export function expressionArrays({make,info,typeName,runtime,list,immutable,error}) {
  function element(array,rank = 1) {
    const {type} = info(array);
    if (!array.Type.IsArray) throw error('Expected an array');
    if (rank < 1 || rank > 32 || array.Type.GetArrayRank() !== rank)
      throw error('Incorrect number of array indices');
    return type.slice(0,-rank-1);
  }
  function inputs(args,max = Infinity) {
    const [source] = args;
    // Freeze a separate list. Neither mutations of the caller's params
    // array nor later enumeration of a lazy source may change this tree.
    if (args.length === 1 && Array.isArray(source)) {
      if (source.length > max) throw error('Too many array expressions');
      const nodes = [];
      for (let i=0;i<source.length;i++) {
        runtime.tick();
        const field = Object.getOwnPropertyDescriptor(source,i);
        if (!field || !Object.hasOwn(field,'value')) throw error('Expected an array of expressions');
        nodes.push(field.value);
      }
      return nodes;
    }
    if (args.length === 1 && typeof source !== 'string' && isSequence(source)) {
      const nodes = [];
      for (const node of iterate(source,runtime.tick)) {
        if (nodes.length === max) throw error('Too many array expressions');
        nodes.push(node);
      }
      return nodes;
    }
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
    const nodes = inputs(expressions,bounds ? 1 : Infinity);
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
  function access(array,args,indexer) {
    const indices = inputs(args,32);
    const type = element(array,indices.length);
    for (const index of indices) {
      runtime.tick();
      if (canonical(info(index).type) !== 'int') throw error('Expected an Int32 array index');
    }
    // The single Expression overload is a BinaryExpression. Passing even a
    // one-element params array selects the array's synthetic Get method.
    if (!indexer && indices === args && indices.length === 1)
      return make('ArrayIndex',type,{
        Left:array,Right:indices[0],Method:null,Conversion:null,IsLifted:false,IsLiftedToNull:false
      });
    const fields = {Object:array,Arguments:list(indices)};
    if (indexer) return make('Index',type,{...fields,Indexer:null});
    const ReturnType = array.Type.GetElementType();
    const Method = immutable({
      Name:'Get',DeclaringType:array.Type,ReturnType,IsStatic:false,IsGenericMethod:false,
      GetParameters:()=>indices.map((_,Position)=>immutable({
        Name:null,Position,ParameterType:runtime.describe('int'),IsOut:false
      })),
      ToString:()=>ReturnType.Name+' Get('+indices.map(()=>'Int32').join(', ')+')'
    });
    const result = make('Call',type,{...fields,Method});
    info(result).arrayIndex = true;
    return result;
  }
  return {
    ArrayAccess:(array,...args)=>access(array,args,true),
    ArrayIndex:(array,...args)=>access(array,args,false),
    ArrayLength(array) {
      if (arguments.length !== 1) throw error('Expected an array');
      element(array);
      return make('ArrayLength','int',{Operand:array,Method:null,IsLifted:false,IsLiftedToNull:false});
    },
    NewArrayInit:(descriptor,...nodes) => create(descriptor,nodes,false),
    NewArrayBounds:(descriptor,...nodes) => create(descriptor,nodes,true)
  };
}
