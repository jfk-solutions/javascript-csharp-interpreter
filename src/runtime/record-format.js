import {bounded} from './operators.js';

// PrintMembers visits base records first, then the current declaration in
// source order. The plan holds declarations only: each rendering reads live
// values through normal member dispatch, including virtual property getters.
export function recordFormatting(objects,scriptMember,tick,resume,{format,describe}) {
  const plans = new WeakMap();
  function plan(chain) {
    const type = chain[0];
    if (plans.has(type)) return plans.get(type);
    const members = [], inherited = new Set();
    let custom = false;
    for (let i=chain.length-1;i>=0;i--) {
      const owner = chain[i];
      if (owner.methods.some(m=>m.name === 'ToString' && !m.static && !m.explicitInterface &&
          !m.parameters.length && !m.generic?.length)) custom = true;
      if (owner.kind !== 'record') continue;
      for (const field of owner.fields) {
        tick();
        if (!field.public || field.static || field.event || field.explicitInterface || field.parameters) continue;
        if (field.property && !field.primary && !field.get && !field.accessors?.get) continue;
        // A derived positional parameter can reuse an inherited property.
        // Overrides are read through the base slot. A new member prints twice.
        if (field.primary && inherited.has(field.name) || field.modifiers?.includes('override')) continue;
        members.push({owner,field});
        inherited.add(field.name);
      }
    }
    const result = {members,custom};
    plans.set(type,result);
    return result;
  }

  function render(value,spec,type,owner) {
    const info = objects.get(value);
    if (!info || info.static) {
      if (owner && Array.isArray(value) && type?.endsWith(']')) return describe(type,owner).FullName;
      return format(value,spec,type);
    }
    if (!owner && info.chain[0].kind !== 'record') return format(value,spec,type);
    if (typeof spec === 'string' && spec.length > 1024) throw new RangeError('Format string limit');
    return resume(()=>{
      const {members,custom} = plan(info.chain);
      if (custom) return format(scriptMember(info,'ToString').get()());
      if (info.chain[0].kind !== 'record') return describe(info.chain[0]).FullName;
      let text = info.chain[0].name + ' {';
      for (let i=0;i<members.length;i++) {
        tick();
        const {owner,field} = members[i];
        const ref = scriptMember(info,field.name,undefined,{declaring:owner});
        const part = render(ref.get(),undefined,ref.type,owner);
        text = bounded(text + (i ? ', ' : ' ') + field.name + ' = ' + part);
      }
      return bounded(text + ' }');
    });
  }
  return render;
}
