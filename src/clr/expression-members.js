import {blocked} from '../runtime/bindings.js';

// Resolve against the expression's declared type, never a Constant's value.
// In particular, constructing the tree must not probe host objects or run a
// script getter. Only the compiled delegate evaluates the receiver.
export function expressionMembers({make,info,typeName,runtime,immutable,error,members}) {
  function find(owner,name,property) {
    let best,rank = Infinity;
    for (let depth=0;owner && typeof owner==='object';depth++) {
      if (depth >= 64) throw error('Invalid inheritance chain');
      for (const field of owner.fields) {
        runtime.tick();
        if (field.static || field.event || field.explicitInterface || field.parameters ||
            field.primary && !field.property || blocked.has(field.name)) continue;
        if (property !== undefined && property !== !!field.property) continue;
        if (depth && !(field.public || field.modifiers?.some(m=>m==='internal' || m==='protected'))) continue;
        if (field.name.toUpperCase() !== name) continue;
        // PropertyOrField searches public properties, then public fields,
        // before repeating the same search for non-public members.
        const score = (field.public ? 0 : 2) + (field.property ? 0 : 1);
        if (score === rank && best.owner === owner) throw error('Ambiguous member name');
        if (score < rank) {
          rank = score;
          best = {owner,field};
        }
      }
      owner = owner.base && runtime.lookupType(owner.base,owner.baseLexical ?? owner);
    }
    return best;
  }

  function factory(property) {
    return function access(instance,name) {
      if (arguments.length !== 2 || typeof name !== 'string' || !name)
        throw error('Expected an instance expression and a member name');
      info(instance);
      const owner = runtime.descriptorType(instance.Type);
      const key = name.toUpperCase();
      if (owner === 'System.String' && property !== false && key === 'LENGTH') {
        const Member = immutable({Name:'Length',DeclaringType:instance.Type,IsStatic:false,
          IsPublic:true,PropertyType:runtime.describe('int'),CanRead:true,CanWrite:false});
        return make('MemberAccess','int',{Expression:instance,Member});
      }
      const match = find(owner,key,property);
      if (!match) throw error('No matching instance member');
      const {field} = match;
      const type = runtime.describe(field.type,match.owner);
      const Member = immutable({Name:field.name,DeclaringType:runtime.describe(match.owner),
        IsPublic:!!field.public,IsStatic:false,...(field.property
          ? {PropertyType:type,CanRead:!!field.get || !!field.auto,CanWrite:!field.readonly}
          : {FieldType:type,IsInitOnly:!!field.readonly})});
      members.add(Member);
      return make('MemberAccess',typeName(type),{Expression:instance,Member});
    };
  }
  return {Property:factory(true),Field:factory(false),PropertyOrField:factory()};
}
