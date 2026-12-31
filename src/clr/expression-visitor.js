import {nodeKinds} from './expression-types.js';
import {simple,typeArguments} from '../runtime/types.js';
import {withCallContext} from '../runtime/host.js';
import {Thrown,makeException} from '../runtime/errors.js';

const visitors = new Map([
  'Binary','Block','Conditional','Constant','Default','Index','Invocation','Lambda',
  'Member','MethodCall','New','NewArray','Parameter','TypeBinary','Unary'
].map(name=>['Visit'+name,name+'Expression']));
const categories = new Set(visitors.values());

function invalid() {
  throw new Thrown(makeException('InvalidOperationException',
    'Rewriting this node requires a non-null result of the same expression type.'));
}

// The public Visit method dispatches to the virtual VisitXxx hook. A call
// through base.VisitXxx skips that hook for the current node only. Child
// visits always dispatch from the original receiver, including Visit itself.
export function expressionVisitor({runtime,info,list,isList},update) {
  let depth = 0;
  function guarded(action) {
    runtime.tick();
    if (depth>=128) throw new RangeError('Expression visitor depth limit');
    depth++;
    try { return action(); }
    finally { depth--; }
  }

  function visit(receiver,node,required) {
    if (node!=null) info(node);
    const result = guarded(()=>{
      const override = runtime.visitorOverride(receiver,'Visit',node);
      return override ? override.value : accept(receiver,node);
    });
    if (result!=null) info(result);
    if (required && node!=null) {
      if (result==null) invalid();
      if (required==='Expression<T>') {
        if (info(result).kind!=='Lambda' || result.Type!==node.Type) invalid();
      } else if (required!=='Expression' && nodeKinds[info(result).kind]!==required) invalid();
    }
    return result;
  }

  function accept(receiver,node) {
    if (node==null) return null;
    const {kind,type} = info(node);
    const category = nodeKinds[kind];
    const key = 'Visit'+category.slice(0,-'Expression'.length);
    if (!visitors.has(key)) throw new TypeError('Unsupported expression visitor node');
    const override = runtime.visitorOverride(receiver,key,node,kind==='Lambda' ? [type] : undefined);
    if (!override) return walk(receiver,node,category);
    if (override.value!=null) info(override.value);
    return override.value;
  }

  // The same node may occur on multiple paths. Each occurrence must run
  // its virtual hook, but an unchanged collection keeps its identity.
  function many(receiver,nodes,required) {
    let rewritten;
    for (let i=0;i<nodes.length;i++) {
      const result = visit(receiver,nodes[i],required);
      if (result!==nodes[i] && !rewritten) rewritten = nodes.slice(0,i);
      if (rewritten) rewritten.push(result);
    }
    return rewritten ? list(rewritten) : nodes;
  }

  // A default visitor cannot introduce an operator overload, switch
  // between value and reference operands, or change a value operand's type.
  function operation(node,...args) {
    const result = update(node,...args);
    if (node.Method || result===node) return result;
    if (result.Method) invalid();
    for (const key of args.length===1 ? ['Operand'] : ['Left','Right']) {
      const before = node[key]?.Type, after = result[key]?.Type;
      if (before!==after && (before?.IsValueType || after?.IsValueType)) invalid();
    }
    return result;
  }

  function walk(receiver,node,category) {
    const child = value=>visit(receiver,value);
    const children = values=>many(receiver,values);
    const parameters = values=>many(receiver,values,'ParameterExpression');
    switch (category) {
      case 'ConstantExpression': case 'DefaultExpression': case 'ParameterExpression':
        return node;
      case 'BinaryExpression':
        return operation(node,child(node.Left),node.Conversion == null ? null :
          visit(receiver,node.Conversion,'LambdaExpression'),child(node.Right));
      case 'UnaryExpression': return operation(node,child(node.Operand));
      case 'ConditionalExpression': return update(node,child(node.Test),child(node.IfTrue),child(node.IfFalse));
      case 'LambdaExpression': return update(node,child(node.Body),parameters(node.Parameters));
      case 'MemberExpression': case 'TypeBinaryExpression': return update(node,child(node.Expression));
      case 'InvocationExpression': return update(node,child(node.Expression),children(node.Arguments));
      case 'MethodCallExpression': case 'IndexExpression':
        return update(node,child(node.Object),children(node.Arguments));
      case 'NewArrayExpression': return update(node,children(node.Expressions));
      case 'NewExpression': return update(node,children(node.Arguments));
      case 'BlockExpression': {
        const expressions = children(node.Expressions);
        return update(node,parameters(node.Variables),expressions);
      }
      default: throw new TypeError('Unsupported expression visitor node');
    }
  }

  return function member(target,key,context={}) {
    const category = visitors.get(key);
    if (!category && key!=='Visit' && key!=='VisitAndConvert') return;
    const receiver = runtime.visitorReceiver(target);
    if (!receiver || category && receiver===target) return;
    const convert = key==='VisitAndConvert';
    function invoke(node,declared) {
      return guarded(()=>{
        if (category) {
          if (nodeKinds[info(node).kind]!==category) throw new TypeError('Expected '+category);
          return walk(receiver,node,category);
        }
        const element = simple(declared)==='ReadOnlyCollection' ? typeArguments(declared)[0] : declared;
        const name = simple(element);
        const required = !convert ? undefined :
          name==='Expression' && element.includes('<') ? 'Expression<T>' :
          name==='Expression' || categories.has(name) ? name : undefined;
        if (isList(node)) {
          const type = required ?? (convert && node.length ? nodeKinds[info(node[0]).kind] : undefined);
          return many(receiver,node,type);
        }
        if (!convert) return accept(receiver,node);
        if (node==null) return null;
        return visit(receiver,node,required ?? nodeKinds[info(node).kind]);
      });
    }
    return {get:()=>convert ? withCallContext(node=>invoke(node,context.types?.[0]),
      (call,hints,node)=>invoke(node,call.types?.[0] ?? hints[0]?.type)) : node=>invoke(node)};
  };
}
