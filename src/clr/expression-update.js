import {nodeKinds} from './expression-types.js';
import {isSequence,iterate} from './sequence.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {Thrown,makeException} from '../runtime/errors.js';

// Public Update parameter order is fixed by the expression subclass.
const fields = {
  BinaryExpression:['Left','Conversion','Right'],
  BlockExpression:['Variables','Expressions'],
  ConditionalExpression:['Test','IfTrue','IfFalse'],
  IndexExpression:['Object','Arguments'],
  InvocationExpression:['Expression','Arguments'],
  LambdaExpression:['Body','Parameters'],
  MemberExpression:['Expression'],
  MemberInitExpression:['NewExpression','Bindings'],
  MethodCallExpression:['Object','Arguments'],
  NewArrayExpression:['Expressions'],
  NewExpression:['Arguments'],
  TypeBinaryExpression:['Expression'],
  UnaryExpression:['Operand']
};
const sequences = new Set(['Variables','Expressions','Parameters','Arguments','Bindings']);
export const supportsUpdate = kind=>Object.hasOwn(fields,nodeKinds[kind]);

export function expressionUpdates(api,factories) {
  const {runtime,info,error,make,list} = api;
  function required(node,field) {
    if (node==null) throw new Thrown(makeException('ArgumentNullException',
      'Expected a non-null expression.',null,field));
    if (field==='Bindings') {
      if (!api.bindings.has(node)) throw error('Expected a member binding from this session');
    } else info(node);
  }
  function snapshot(source,field) {
    if (source==null && field==='Bindings') required(source,field);
    if (source === null && field !== 'Expressions') return [];
    if (!isSequence(source) || typeof source === 'string') throw error('Expected an expression sequence');
    const items = [];
    if (Array.isArray(source)) {
      for (let i=0;i<source.length;i++) {
        runtime.tick();
        const slot = Object.getOwnPropertyDescriptor(source,i);
        if (!slot || !Object.hasOwn(slot,'value')) throw error('Expected an expression array');
        required(slot.value,field);
        items.push(slot.value);
      }
    } else for (const item of iterate(source,runtime.tick)) {
      required(item,field);
      items.push(item);
    }
    return items;
  }

  // Syntax trees can carry a constructor or method descriptor without an
  // exposed reflection factory. Never resolve a different overload on update.
  function argumentsFor(node,items) {
    if (items.length !== node.Arguments.length ||
        items.some((item,i)=>item.Type !== node.Arguments[i].Type))
      throw error('Expected arguments matching the original signature');
    return items === node.Arguments ? items : list(items);
  }

  // ArrayAccess rebinds its indexer, but a params ArrayIndex call keeps the
  // original array Get method. Its receiver may use reference covariance.
  function receiverAssignable(actual,declared) {
    for (let depth=0;depth<64;depth++) {
      if (actual===declared) return true;
      if (!actual || !declared || actual.IsValueType || declared.IsValueType) return false;
      if (declared.FullName==='System.Object') return true;
      if (!actual.IsArray || !declared.IsArray) {
        const from = runtime.descriptorType(actual), to = runtime.descriptorType(declared);
        return typeof from==='object' && typeof to==='object' && scriptAssignable(from,to,runtime.lookupType);
      }
      if (actual.GetArrayRank()!==declared.GetArrayRank()) return false;
      actual = actual.GetElementType();
      declared = declared.GetElementType();
    }
    return false;
  }

  return function update(node,...args) {
    const meta = info(node);
    const {kind,type} = meta;
    const shape = fields[nodeKinds[kind]];
    if (!shape || args.length !== shape.length) throw error('Invalid Update arguments');
    let same = true;
    for (let i=0;i<args.length;i++) {
      const field = shape[i], original = node[field], next = args[i];
      if (next === original) continue;
      if (sequences.has(field)) {
        const items = args[i] = snapshot(next,field);
        if (items.length !== original.length || items.some((item,j)=>item !== original[j])) same = false;
      } else {
        if (field==='Conversion' && next===null) { same = false; continue; }
        required(next,field);
        same = false;
      }
    }
    if (same) return node;

    const [a,b,c] = args;
    switch (kind) {
      case 'Lambda': return factories.Lambda(node.Type,a,node.Name,node.TailCall,b);
      case 'Invoke': return factories.Invoke(a,b);
      case 'Block': return factories.Block(node.Type,a,b);
      case 'Conditional': return factories.Condition(a,b,c,node.Type);
      case 'MemberInit': return factories.MemberInit(a,b);
      case 'MemberAccess': {
        if (!a || !node.Expression) throw error('Expected a matching instance member');
        if (a.Type !== node.Expression.Type) {
          const member = factories.PropertyOrField(a,node.Member.Name);
          if (member.Member.DeclaringType !== node.Member.DeclaringType || member.Type !== node.Type)
            throw error('Incompatible member receiver');
        }
        return make(kind,type,{Expression:a,Member:node.Member});
      }
      case 'Call': {
        if (meta.arrayIndex) {
          if (!receiverAssignable(a.Type,node.Method.DeclaringType))
            throw error('Incompatible array method receiver');
          const result = make(kind,type,{Object:a,Method:node.Method,Arguments:argumentsFor(node,b)});
          info(result).arrayIndex = true;
          return result;
        }
        if (meta.call) return api.updateCall(node,a,b);
        if (a?.Type !== node.Object?.Type) throw error('Incompatible method receiver');
        return make(kind,type,{Method:node.Method,Object:a,Arguments:argumentsFor(node,b)});
      }
      case 'Index': return factories.ArrayAccess(a,b);
      case 'New':
        if (meta.constructorOwner || meta.zeroInitialize) return api.updateNew(node,a);
        return make(kind,type,{Constructor:node.Constructor,Members:node.Members,
          Arguments:argumentsFor(node,a)});
      case 'NewArrayInit': case 'NewArrayBounds':
        return factories[kind](node.Type.GetElementType(),a);
      case 'TypeIs': case 'TypeEqual': return factories[kind](a,node.TypeOperand);
      case 'ArrayIndex': return factories.ArrayIndex(a,c);
      case 'ArrayLength': return factories.ArrayLength(a);
      case 'Quote': return factories.Quote(a);
    }
    if (nodeKinds[kind] === 'BinaryExpression') {
      if ((kind === 'Equal' || kind === 'NotEqual') && !node.Method && !node.Left.Type.IsValueType)
        return factories['Reference'+kind](a,c);
      return factories.MakeBinary(node.NodeType,a,c,!!node.IsLiftedToNull,null,
        kind === 'Coalesce' || kind.includes('Assign') ? b : null);
    }
    return factories.MakeUnary(node.NodeType,a,node.Type);
  };
}
