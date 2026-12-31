import {blocked} from '../runtime/bindings.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {expressionBlocks} from './expression-blocks.js';
import {isSequence,iterate} from './sequence.js';

export const MemberBindingType = Object.freeze({Assignment:0,MemberBinding:1,ListBinding:2});

export function expressionInit(api) {
  const {runtime,members,bindings,make,info,typeName,list,immutable,error} = api;
  const ns = 'System.Linq.Expressions';
  runtime.registerEnum(ns+'.MemberBindingType',MemberBindingType);
  const register = runtime.registerTypes(ns,['MemberAssignment','MemberBinding']);
  let blocks;

  function compatible(from,to) {
    if (from===to) return true;
    if (from.IsValueType || to.IsValueType) return false;
    if (to.FullName==='System.Object') return true;
    const source = runtime.descriptorType(from), target = runtime.descriptorType(to);
    return typeof source==='object' && typeof target==='object' &&
      scriptAssignable(source,target,runtime.lookupType);
  }

  function Bind(Member,Expression) {
    // Host objects cannot supply reflection metadata. Check both brands
    // before inspecting any fields, including during Update.
    if (!members.has(Member) && !runtime.isScriptMember(Member)) throw error('Expected a member from this session');
    info(Expression);
    const owner = runtime.descriptorType(Member.DeclaringType);
    const target = Member.PropertyType ?? Member.FieldType;
    if (!owner || typeof owner!=='object' || Member.DeclaringType.ContainsGenericParameters ||
        !target || blocked.has(Member.Name) || Member.IsStatic || Member.IsInitOnly || Member.IsLiteral ||
        Member.CanWrite===false) throw error('Expected a writable instance field or property');
    if (!compatible(Expression.Type,target)) throw error('Expression type does not match the member');
    const binding = immutable({BindingType:MemberBindingType.Assignment,Member,Expression,
      Update:expression=>expression===Expression ? binding : Bind(Member,expression),
      ToString:()=>Member.Name+' = '+Expression.ToString()});
    bindings.add(binding);
    runtime.tag(binding,'MemberAssignment','MemberBinding',ns+'.MemberAssignment',ns+'.MemberBinding');
    register(binding,ns+'.MemberAssignment');
    return binding;
  }

  function snapshot(args) {
    if (args.length!==1) return args;
    const source = args[0];
    if (Array.isArray(source)) {
      const result = [];
      for (let i=0;i<source.length;i++) {
        runtime.tick();
        const slot = Object.getOwnPropertyDescriptor(source,i);
        if (!slot || !Object.hasOwn(slot,'value')) throw error('Expected an array of member bindings');
        result.push(slot.value);
      }
      return result;
    }
    if (typeof source!=='string' && isSequence(source)) return Array.from(iterate(source,runtime.tick));
    return args;
  }

  // Construct once, then apply setters in source order. The reduced tree
  // shares neither a variable nor a constructed instance across invocations.
  function reduce(node,type,items) {
    blocks ??= expressionBlocks(api);
    const variable = make('Parameter',type,{Name:null,IsByRef:false});
    const body = [blocks.Assign(variable,node)];
    for (const {Member,Expression} of items) {
      runtime.tick();
      const access = make('MemberAccess',typeName(Member.PropertyType ?? Member.FieldType),
        {Expression:variable,Member});
      body.push(blocks.Assign(access,Expression));
    }
    body.push(variable);
    return blocks.Block([variable],body);
  }

  function MemberInit(NewExpression,...args) {
    const {kind,type,constructorOwner} = info(NewExpression);
    if (kind!=='New' || !constructorOwner) throw error('Expected a script constructor expression');
    const items = snapshot(args);
    for (const binding of items) {
      runtime.tick();
      if (!bindings.has(binding)) throw error('Expected a member binding from this session');
      const declaring = runtime.descriptorType(binding.Member.DeclaringType);
      if (!scriptAssignable(constructorOwner,declaring,runtime.lookupType))
        throw error('Member does not belong to the constructed type');
    }
    const Bindings = list(items);
    return make('MemberInit',type,{NewExpression,Bindings,CanReduce:true,
      Reduce:()=>reduce(NewExpression,type,Bindings)});
  }
  return {Bind,MemberInit};
}
