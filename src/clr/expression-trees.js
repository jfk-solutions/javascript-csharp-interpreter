import {delegateSignature,widening} from '../runtime/generics.js';
import {simple} from '../runtime/types.js';
import {decimal} from '../decimal.js';
import {ExpressionType,expressionTypes,nodeKinds} from './expression-types.js';
import {renderExpression} from './expression-render.js';
import {expressionFactories} from './expression-factories.js';
import {dynamicInvoker} from './expression-invocation.js';
import {expressionUpdates,supportsUpdate} from './expression-update.js';
import {expressionVisitor} from './expression-visitor.js';
import {MemberBindingType} from './expression-init.js';

const binary = new Map(Object.entries({
  '+':'Add', '-':'Subtract', '*':'Multiply', '/':'Divide', '%':'Modulo',
  '==':'Equal', '!=':'NotEqual', '<':'LessThan', '>':'GreaterThan',
  '<=':'LessThanOrEqual', '>=':'GreaterThanOrEqual', '&&':'AndAlso', '||':'OrElse',
  '&':'And', '|':'Or', '^':'ExclusiveOr', '<<':'LeftShift', '>>':'RightShift', '??':'Coalesce'
}));
const immutable = fields=>Object.freeze(Object.assign(Object.create(null),fields));

export function expressionTrees(runtime) {
  const types = expressionTypes(runtime);
  const metadata = new WeakMap();
  const compiled = new WeakMap();
  const lists = new WeakSet();
  function list(items) {
    Object.defineProperty(items,'Count',{value:items.length});
    lists.add(items);
    return Object.freeze(items);
  }
  function create(kind,name,fields,className,owner,delegate) {
    runtime.tick();
    if (!Object.hasOwn(ExpressionType,kind)) throw new TypeError('Unsupported expression tree node');
    if (kind === 'Lambda') {
      const compile = fields.Compile;
      fields = {...fields,Compile(...args) {
        const fn = compile(...args);
        compiled.set(fn,name);
        return fn;
      }};
    }
    const result = immutable({NodeType:ExpressionType[kind],Type:types.describe(name ?? 'object',owner),
      CanReduce:false,...fields,ToString:()=>renderExpression(result,runtime.tick,runtime.descriptorType)});
    metadata.set(result,{kind,type:name,delegate});
    types.register(result,className ?? nodeKinds[kind]);
    return result;
  }
  function member(target,key,context) {
    if (target===MemberBindingType && Object.hasOwn(target,key) || key==='BindingType' && api.bindings.has(target))
      return {type:'System.Linq.Expressions.MemberBindingType',get:()=>target[key]};
    if (baseReceivers.has(target)) return inherited(target,key,context);
    if (key === 'DynamicInvoke' && compiled.has(target))
      return {get:()=>dynamicInvoker(runtime,target,compiled.get(target)),result:'object'};
    const info = metadata.get(target);
    if (info) {
      if (key==='Update' && supportsUpdate(info.kind))
        return {get:()=>(...args)=>update(target,...args)};
      if (key === 'Value' && info.kind === 'Constant')
        return {get:()=>target.Value,type:'object',boxedType:info.boxedType ?? info.type};
      if (key === 'Compile' && info.kind === 'Lambda')
        return {get:()=>target.Compile,result:info.type};
    }
    return types.member(target,key,context);
  }

  function expressionTree({node,locals,delegateType,delegate,p,owner,type}) {
    const signature = delegateSignature(delegateType,p.lookupType,owner);
    if (!signature || signature.args.length !== node.params.length || node.async ||
        node.body.kind !== 'return' || !node.body.expr)
      throw new TypeError('Expected an expression-bodied lambda matching the delegate');

    // This scope supplies types only. Do not fetch a captured value, run a
    // property getter or call user code while constructing the public tree.
    const scope = p.scope(locals);
    scope.owner = owner;
    const describe = name=>types.describe(name ?? 'object',owner);
    const parameters = new Map();
    const declared = expr=>p.staticHint(expr,scope)?.type;
    function make(kind,name,fields) {
      return create(kind,name,fields,kind==='Lambda' ? type : undefined,owner,
        kind==='Lambda' ? delegate : undefined);
    }
    const args = node.params.map((name,i)=>{
      const input = signature.args[i];
      scope.bindings.set(name,{type:input});
      const parameter = make('Parameter',input,{Name:name,IsByRef:false});
      parameters.set(name,parameter);
      return parameter;
    });

    const ownerName = owner && p.isType.fullName(owner);
    let captured,instance;
    function receiver(current) {
      if (current) {
        if (!instance) {
          instance = make('Constant',ownerName,{Value:immutable({})});
          metadata.get(instance).receiver = locals.receiver;
        }
        return instance;
      }
      const name = (ownerName ?? 'Program')+'+<>c__DisplayClass0_0';
      return captured ??= make('Constant',name,{Value:immutable({})});
    }
    function target(expr,method) {
      if (expr.target) {
        const source = expr.target;
        if (source.receiver) return {object:receiver(true),name:ownerName};
        const type = declared(source);
        if (!type && (source.kind === 'name' || source.kind === 'member'))
          return {object:null,name:source.name};
        return {object:build(source,false,type),name:type};
      }
      if (!method) for (let frame=locals;frame;frame=frame.parent) {
        if (frame.bindings.has(expr.name)) return {object:receiver(false)};
      }
      const members = method ? owner?.methods : owner?.fields;
      const member = members?.find(m=>m.name === expr.name);
      return {object:member?.static ? null : receiver(true),name:ownerName};
    }
    function convert(operand,to,checked = false) {
      return make(checked ? 'ConvertChecked' : 'Convert',to,
        {Operand:operand,Method:null,IsLifted:false,IsLiftedToNull:false});
    }
    function promote(value,to) {
      const from = metadata.get(value).type;
      if (!from || !to || simple(from) === simple(to)) return value;
      if (widening.get(simple(from))?.has(simple(to))) {
        if (value.NodeType === ExpressionType.Constant && typeof value.Value === 'number')
          return make('Constant',to,{Value:value.Value});
        return convert(value,to);
      }
      if (simple(to) === 'object' && value.Type.IsValueType) return convert(value,to);
      return value;
    }
    function pair(kind,name,left,right) {
      const lifted = !!(metadata.get(left).type?.endsWith('?') || metadata.get(right).type?.endsWith('?'));
      return make(kind,name,{Left:left,Right:right,Method:null,Conversion:null,
        IsLifted:lifted,IsLiftedToNull:lifted && name.endsWith('?')});
    }
    function build(expr,checked = false,expected) {
      if (expr.kind === 'name' && !expr.receiver && parameters.has(expr.name)) return parameters.get(expr.name);
      const name = declared(expr) ?? expected ?? 'object';
      switch (expr.kind) {
        case 'literal': {
          if (expr.value !== null && !['string','number','bigint','boolean'].includes(typeof expr.value))
            throw new TypeError('Unsupported expression constant');
          return make('Constant',name,{Value:expr.decimalText == null ? expr.value : decimal(expr.decimalText)});
        }
        case 'typeof': return make('Constant','Type',{Value:describe(expr.name)});
        case 'default': return make('Default',name,{});
        case 'name': case 'member': {
          if (expr.receiver) return receiver(true);
          const source = target(expr,false);
          if (expr.name === 'Length' && source.name?.endsWith('[]'))
            return make('ArrayLength','int',{Operand:source.object,Method:null});
          const declaring = source.object?.Type ?? describe(source.name);
          const Member = immutable({Name:expr.name,DeclaringType:declaring,PropertyType:describe(name),
            FieldType:describe(name),IsStatic:!source.object});
          const access = make('MemberAccess',name,{Member,Expression:source.object});
          // A rebuilt lambda still reads the original lexical frame. Keep
          // that capability private and never materialize it on the node.
          if (expr.kind === 'name' && captured && source.object === captured)
            metadata.get(access).capture = p.callback((args,names,hint)=>
              p.evaluate(expr,locals,undefined,hint ?? {}),0);
          return access;
        }
        case 'binary': {
          let kind = binary.get(expr.op);
          if (checked && ['Add','Multiply','Subtract'].includes(kind)) kind += 'Checked';
          let left = build(expr.left,checked), right = build(expr.right,checked);
          const a = metadata.get(left).type, b = metadata.get(right).type;
          if (expr.op !== '??' && !['<<','>>'].includes(expr.op)) {
            if (widening.get(simple(a))?.has(simple(b))) left = promote(left,b);
            else if (widening.get(simple(b))?.has(simple(a))) right = promote(right,a);
          }
          return pair(kind,name,left,right);
        }
        case 'conditional': return make('Conditional',name,{Test:build(expr.test,checked,'bool'),
          IfTrue:promote(build(expr.yes,checked,name),name),IfFalse:promote(build(expr.no,checked,name),name)});
        case 'cast': {
          const operand = build(expr.arg,checked);
          return expr.soft ? make('TypeAs',name,{Operand:operand,Method:null}) : convert(operand,name,checked);
        }
        case 'unary': {
          if (expr.op === 'checked' || expr.op === 'unchecked')
            return build(expr.arg,expr.op === 'checked',expected);
          const kind = expr.op === '-' ? checked ? 'NegateChecked' : 'Negate' :
            expr.op === '+' ? 'UnaryPlus' : ['!','~'].includes(expr.op) ? 'Not' : undefined;
          return make(kind,name,{Operand:build(expr.arg,checked),Method:null,
            IsLifted:name.endsWith('?'),IsLiftedToNull:name.endsWith('?')});
        }
        case 'index': {
          if (expr.args.length !== 1) break;
          return pair('ArrayIndex',name,build(expr.target,checked),build(expr.args[0],checked));
        }
        case 'is': {
          if (expr.pattern.kind !== 'type' || expr.pattern.binding) break;
          return make('TypeIs','bool',{Expression:build(expr.arg,checked),TypeOperand:describe(expr.pattern.name)});
        }
        case 'call': {
          const Arguments = list(expr.args.map(arg=>build(arg,checked)));
          if (expr.callee.kind === 'name' && parameters.has(expr.callee.name))
            return make('Invoke',name,{Expression:parameters.get(expr.callee.name),Arguments});
          if (!['member','name'].includes(expr.callee.kind)) break;
          const source = target(expr.callee,true);
          const DeclaringType = source.object?.Type ?? describe(source.name);
          const bound = api.sourceCall(DeclaringType,source.object,expr.callee.name,expr.types ?? [],Arguments);
          if (bound) return bound;
          const Method = immutable({Name:expr.callee.name,IsStatic:!source.object,
            DeclaringType,ReturnType:describe(name),
            IsGenericMethod:!!expr.types?.length});
          return make('Call',name,{Object:source.object,Method,Arguments});
        }
        case 'new': {
          if (expr.sizes) return make(expr.init ? 'NewArrayInit' : 'NewArrayBounds',name,
            {Expressions:list((expr.init ?? expr.sizes).map(x=>build(x,checked)))});
          const args = expr.args.map(x=>build(x,checked));
          const descriptor = describe(name);
          const creation = api.sourceNew(descriptor,args,promote);
          if (expr.init) {
            if (!creation) break;
            const bindings = expr.init.map(item=>{
              if (item.kind!=='assign' || item.op!=='=' || item.left.kind!=='name')
                throw new TypeError('Expected an assignment in the object initializer');
              const {Member} = Expression.PropertyOrField(creation,item.left.name);
              const targetType = api.typeName(Member.PropertyType ?? Member.FieldType);
              return Expression.Bind(Member,promote(build(item.right,checked,targetType),targetType));
            });
            return Expression.MemberInit(creation,bindings);
          }
          return creation ?? make('New',name,{Arguments:list(args),
            Constructor:immutable({Name:'.ctor',DeclaringType:descriptor}),Members:null});
        }
      }
      throw new TypeError('Unsupported expression tree syntax: '+expr.kind);
    }
    const result = signature.result;
    const body = promote(build(node.body.expr,false,result),result);
    return make('Lambda',delegateType,{Parameters:list(args),Body:body,Name:null,TailCall:false,
      ReturnType:describe(result),Compile:(...args)=>{
        if (args.length > 1 || args.length && typeof args[0] !== 'boolean')
          throw new TypeError('Expected an optional Boolean argument to Compile');
        return delegate;
      }});
  }
  const {api,Expression} = expressionFactories(runtime,metadata,create,list,immutable);
  api.isList = value=>lists.has(value);
  const update = expressionUpdates(api,Expression);
  const baseReceivers = new WeakMap();
  function visitorReceiver(target) {
    const base = baseReceivers.get(target);
    if (base) return base;
    const name = runtime.libraryBase(target);
    if (name==='ExpressionVisitor' || name==='System.Linq.Expressions.ExpressionVisitor') return target;
  }
  function baseView(receiver) {
    if (!visitorReceiver(receiver)) return;
    const view = immutable({});
    baseReceivers.set(view,receiver);
    return view;
  }
  const inherited = expressionVisitor({...api,runtime:{...runtime,visitorReceiver,
    visitorOverride:runtime.invokeOverride}},update);
  return {globals:{ExpressionType,MemberBindingType,Expression},expressionTree,member,inherited,baseView};
}
