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
const assignments = new Map(Object.entries({
  Assign:'=', AddAssign:'+=', AddAssignChecked:'+=', SubtractAssign:'-=', SubtractAssignChecked:'-=',
  MultiplyAssign:'*=', MultiplyAssignChecked:'*=', DivideAssign:'/=', ModuloAssign:'%=',
  AndAssign:'&=', OrAssign:'|=', ExclusiveOrAssign:'^=', LeftShiftAssign:'<<=', RightShiftAssign:'>>='
}));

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
      values.push(read(item.value,i));
    }
    return values;
  }
  function bindings(parameters,scope) {
    const local = new Set();
    return list(parameters,param=>{
      const entry = info(param);
      if (entry.kind !== 'Parameter' || local.has(param)) throw new TypeError('Invalid or duplicate parameter');
      local.add(param);
      const name = '$tree'+serial++;
      scope.set(param,name);
      return {name,type:entry.type};
    });
  }
  function lambda(body,parameters,type,parent,depth) {
    const signature = delegateSignature(type,p.lookupType);
    if (!signature || signature.args.length !== parameters.length)
      throw new TypeError('Expected delegate with matching parameters');
    const scope = new Map(parent);
    const inputs = bindings(parameters,scope);
    const params = inputs.map(x=>x.name), types = inputs.map(x=>x.type);
    const expr = lower(body,scope,depth,false);
    return {kind:'lambda',params,types,result:signature.result,body:{kind:'return',expr}};
  }
  function lower(node,scope,depth,parentChecked) {
    if (depth > 128) throw new RangeError('Expression tree depth limit exceeded');
    const entry = info(node);
    const {kind,type} = entry;
    const checked = kind.endsWith('Checked');
    const child = value=>lower(value,scope,depth+1,checked);
    const writable = value=>{
      if (!['Parameter','MemberAccess','Index'].includes(metadata.get(value)?.kind))
        throw new TypeError('Expected a writable expression');
      return child(value);
    };
    // Expression-tree checked nodes affect just that operation. Restore
    // normal overflow rules for independently constructed operands.
    const wrap = ast=>checked === parentChecked ? ast : unary(checked ? 'checked' : 'unchecked',ast);
    if (binary.has(kind))
      return wrap({kind:'binary',op:binary.get(kind),left:child(node.Left),right:child(node.Right),
        liftToNull:node.IsLiftedToNull === true});
    if (assignments.has(kind))
      return wrap({kind:'assign',op:assignments.get(kind),left:writable(node.Left),right:child(node.Right)});
    switch (kind) {
      case 'PowerAssign':
        // The compound factory captures property receivers and array
        // indices in temporaries, so the read and write share one target.
        return wrap(child(node.Reduce()));
      case 'Power': {
        const pow = p.callback(([base,exponent],names,context)=>{
          if (context) context.type = type;
          if (node.IsLifted && (base == null || exponent == null)) return null;
          if (typeof base !== 'number' || typeof exponent !== 'number')
            throw new TypeError('Expected Double operands for Power');
          if (base === 1 || base === -1 && Math.abs(exponent) === Infinity) return 1;
          return Math.pow(base,exponent);
        },2);
        return wrap({kind:'call',callee:{kind:'literal',value:pow},args:[child(node.Left),child(node.Right)]});
      }
      case 'Block': {
        const inner = new Map(scope);
        const variables = bindings(node.Variables,inner);
        const items = list(node.Expressions,item=>lower(item,inner,depth+1,false));
        return wrap({kind:'treeBlock',variables,items,type});
      }
      case 'PreIncrementAssign': case 'PostIncrementAssign':
      case 'PreDecrementAssign': case 'PostDecrementAssign':
        return wrap({kind:'unary',op:kind.includes('Increment') ? '++' : '--',
          arg:writable(node.Operand),postfix:kind.startsWith('Post')});
      case 'Parameter': {
        const name = scope.get(node);
        if (!name) throw new TypeError('Unbound expression parameter');
        return {kind:'name',name};
      }
      case 'Constant': return {kind:'literal',value:entry.receiver ?? node.Value,numericType:type,boxedType:entry.boxedType};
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
      case 'Call':
        if (entry.lowerCall) return wrap(entry.lowerCall(p,node,child,metadata));
        if (!entry.arrayIndex) throw new TypeError('Expected a bound expression method');
        // Rectangular ArrayIndex is represented by a Get call.
      case 'Index': {
        if (node.Indexer != null) throw new TypeError('Expected an array access');
        const array = child(node.Object), args = list(node.Arguments,child);
        const source = metadata.get(node.Object).type;
        const rank = /\[(,*)\]$/.exec(source);
        if (!rank || rank[1].length+1 !== args.length || args.length>32)
          throw new TypeError('Incorrect array index count');
        const guard = p.callback(([value],names,context)=>{
          if (value != null && !Array.isArray(value)) throw new TypeError('Expected an array');
          if (context) context.type = source;
          return value;
        },1);
        const target = {kind:'call',callee:{kind:'literal',value:guard},args:[array]};
        return wrap({kind:'index',target,args});
      }
      case 'New': {
        if (entry.zeroInitialize && !entry.constructorOwner) return {kind:'default',name:type};
        // Resolve the exact script declaration before emitting a normal new.
        // A missing binding must never fall back to a host factory.
        const owner = entry.constructorOwner;
        if (!owner || owner.static) throw new TypeError('Expected a bound script constructor');
        const name = 'global::'+p.isType.fullName(owner);
        if (p.lookupType(name) !== owner) throw new TypeError('Unbound script constructor');
        const signature = entry.constructorParameters;
        const args = list(node.Arguments,(value,index)=>{
          const arg = child(value);
          const formal = signature?.[index];
          // Keep the selected constructor when a more specific overload
          // could otherwise win on the argument's original static type.
          return formal && formal !== metadata.get(value).type ? {kind:'cast',name:formal,arg} : arg;
        });
        if (signature && signature.length !== args.length) throw new TypeError('Incorrect constructor argument count');
        return wrap({kind:'new',name,args});
      }
      case 'MemberInit': {
        if (metadata.get(node.NewExpression)?.kind !== 'New')
          throw new TypeError('Expected a new expression');
        const created = child(node.NewExpression);
        const init = list(node.Bindings,binding=>{
          const field = Object.getOwnPropertyDescriptor(binding,'Member')?.value;
          const name = field && Object.getOwnPropertyDescriptor(field,'Name')?.value;
          if (typeof name !== 'string' || !name || blocked.has(name))
            throw new TypeError('Expected an instance field or property');
          const right = child(Object.getOwnPropertyDescriptor(binding,'Expression')?.value);
          return {kind:'assign',op:'=',left:{kind:'name',name},right};
        });
        return wrap({...created,init});
      }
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
        if (entry.capture) return wrap({kind:'call',callee:{kind:'literal',value:entry.capture},args:[]});
        const name = Object.getOwnPropertyDescriptor(node.Member,'Name')?.value;
        if (!node.Expression || typeof name !== 'string' || !name || blocked.has(name))
          throw new TypeError('Expected an instance field or property');
        const target = child(node.Expression);
        const source = metadata.get(node.Expression).type;
        // A host object passed in place of a script instance must not gain
        // access to an arbitrary host getter through a string member name.
        const guard = p.callback(([value],names,context)=>{
          if (value != null && !(typeof value === 'string' && simple(source) === 'string') &&
              !(p.scriptType(value) && p.isType(value,source)))
            throw new TypeError('Invalid expression member receiver');
          if (context) context.type = source;
          return value;
        },1);
        // Guard just the receiver. Ordinary member resolution then supplies
        // a single storage location for reads, writes and compound updates.
        const instance = {kind:'call',callee:{kind:'literal',value:guard},args:[target]};
        return wrap({kind:'member',target:instance,name});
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
