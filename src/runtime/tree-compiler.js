import {blocked} from './bindings.js';
import {delegateSignature} from './generics.js';
import {simple} from './types.js';

const binary = new Map(Object.entries({
  Add:'+', AddChecked:'+', Subtract:'-', SubtractChecked:'-', Multiply:'*', MultiplyChecked:'*',
  Divide:'/', Modulo:'%', LeftShift:'<<', RightShift:'>>', And:'&', Or:'|', ExclusiveOr:'^',
  AndAlso:'&&', OrElse:'||', Coalesce:'??', Equal:'==', NotEqual:'!=',
  LessThan:'<', LessThanOrEqual:'<=', GreaterThan:'>', GreaterThanOrEqual:'>='
}));
const unary = (op,arg)=>({kind:'unary',op,arg});

// Translate a branded expression tree into the interpreter's own operations.
// Parameter names on the public nodes are display text, never identifiers.
// A shared subtree counts once per use so a compact DAG cannot expand unchecked.
export function compileExpression(p,body,parameters,delegateType,metadata) {
  let remaining = 10000, serial = 0;
  function info(node) {
    p.tick();
    if (--remaining < 0) throw new RangeError('Expression tree size limit exceeded');
    const entry = metadata.get(node);
    if (!entry || typeof entry.type !== 'string')
      throw new TypeError('Expected an expression node from this interpreter');
    return entry;
  }
  function list(items,read) {
    if (!Array.isArray(items)) throw new TypeError('Expected expression list');
    if (items.length > remaining) throw new RangeError('Expression tree size limit exceeded');
    const values = [];
    for (let i=0;i<items.length;i++) {
      const item = Object.getOwnPropertyDescriptor(items,i);
      if (!item || !Object.hasOwn(item,'value')) throw new TypeError('Invalid expression list');
      values.push(read(item.value));
    }
    return values;
  }
  function lambda(body,parameters,type,parent,depth) {
    const signature = delegateSignature(type,p.lookupType);
    if (!signature || signature.args.length !== parameters.length)
      throw new TypeError('Expected delegate with matching parameters');
    const scope = new Map(parent);
    const local = new Set(), types = [];
    const params = list(parameters,param=>{
      const entry = info(param);
      if (entry.kind !== 'Parameter' || local.has(param)) throw new TypeError('Invalid or duplicate parameter');
      local.add(param);
      const name = '$tree'+serial++;
      scope.set(param,name);
      types.push(entry.type);
      return name;
    });
    const expr = lower(body,scope,depth,false);
    return {kind:'lambda',params,types,result:signature.result,body:{kind:'return',expr}};
  }
  function lower(node,scope,depth,parentChecked) {
    if (depth > 128) throw new RangeError('Expression tree depth limit exceeded');
    const entry = info(node);
    const {kind,type} = entry;
    const checked = kind.endsWith('Checked');
    const child = value=>lower(value,scope,depth+1,checked);
    // Expression-tree checked nodes affect just that operation. Restore
    // normal overflow rules for independently constructed operands.
    const wrap = ast=>checked === parentChecked ? ast : unary(checked ? 'checked' : 'unchecked',ast);
    if (binary.has(kind))
      return wrap({kind:'binary',op:binary.get(kind),left:child(node.Left),right:child(node.Right),
        liftToNull:node.IsLiftedToNull === true});
    switch (kind) {
      case 'Parameter': {
        const name = scope.get(node);
        if (!name) throw new TypeError('Unbound expression parameter');
        return {kind:'name',name};
      }
      case 'Constant': return {kind:'literal',value:node.Value,numericType:type,boxedType:entry.boxedType};
      case 'Default': return {kind:'default',name:type};
      case 'Negate': case 'NegateChecked': return wrap(unary('-',child(node.Operand)));
      case 'UnaryPlus': return wrap(unary('+',child(node.Operand)));
      case 'OnesComplement': case 'Not':
        return wrap(unary(kind === 'Not' && simple(type) === 'bool' ? '!' : '~',child(node.Operand)));
      case 'IsTrue': return wrap(child(node.Operand));
      case 'IsFalse': return wrap(unary('!',child(node.Operand)));
      case 'Increment': case 'Decrement':
        return wrap({kind:'binary',op:kind === 'Increment' ? '+' : '-',left:child(node.Operand),
          right:{kind:'literal',value:1,numericType:type}});
      case 'Convert': case 'ConvertChecked': case 'TypeAs': case 'Unbox':
        return wrap({kind:'cast',name:type,arg:child(node.Operand),soft:kind === 'TypeAs'});
      case 'TypeIs': {
        const operand = p.descriptorType(node.TypeOperand);
        if (!operand) throw new TypeError('Expected a type descriptor');
        const name = typeof operand === 'string' ? operand : p.isType.fullName(operand);
        return wrap({kind:'is',arg:child(node.Expression),pattern:{kind:'type',name}});
      }
      case 'Conditional': return wrap({kind:'conditional',test:child(node.Test),
        yes:child(node.IfTrue),no:child(node.IfFalse)});
      case 'Throw': return wrap({kind:'throw',expr:child(node.Operand)});
      case 'ArrayIndex': return wrap({kind:'index',target:child(node.Left),args:[child(node.Right)]});
      case 'ArrayLength': return wrap({kind:'member',target:child(node.Operand),name:'Length'});
      case 'NewArrayInit': case 'NewArrayBounds': {
        const items = list(node.Expressions,child);
        if (!type.endsWith('[]') || kind === 'NewArrayBounds' && items.length !== 1)
          throw new TypeError('Expected one-dimensional array expression');
        return wrap({kind:'new',name:type,args:[],sizes:kind === 'NewArrayBounds' ? items : [],
          init:kind === 'NewArrayInit' ? items : undefined});
      }
      case 'Invoke':
        return wrap({kind:'call',callee:child(node.Expression),args:list(node.Arguments,child)});
      case 'Lambda': {
        // Script lambdas already own a captured frame. For factory lambdas
        // lower inside the outer scope so parameter captures keep identity.
        if (entry.delegate) return {kind:'literal',value:entry.delegate,numericType:type};
        return lambda(node.Body,node.Parameters,type,scope,depth+1);
      }
      case 'MemberAccess': {
        const name = Object.getOwnPropertyDescriptor(node.Member,'Name')?.value;
        if (!node.Expression || typeof name !== 'string' || !name || blocked.has(name))
          throw new TypeError('Expected an instance field or property');
        const target = child(node.Expression);
        const source = metadata.get(node.Expression).type;
        // A host object passed in place of a script instance must not gain
        // access to an arbitrary host getter through a string member name.
        const read = p.callback(([value],names,context)=>{
          if (value != null && !(typeof value === 'string' && simple(source) === 'string') &&
              !(p.scriptType(value) && p.isType(value,source)))
            throw new TypeError('Invalid expression member receiver');
          if (context) context.type = type;
          return p.member(value,name,{receiverType:source}).get();
        },1);
        return wrap({kind:'call',callee:{kind:'literal',value:read},args:[target]});
      }
      default: throw new TypeError('Unsupported expression tree node: '+kind);
    }
  }
  function compile() {
    const ast = lambda(body,parameters,delegateType,null,1);
    return p.evaluate(ast,p.scope(null),delegateType,{});
  }
  return p.running() ? compile() : p.run(compile);
}
