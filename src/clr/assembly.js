import {version} from './version.js';
import {Thrown} from '../runtime/errors.js';

// Script units and built-ins have in-memory identities. No path, executable
// or external assembly can be resolved through these descriptors.
export function assemblyMetadata(context,knownTypes) {
  const {assemblyAttributes = [],tag} = context;
  const createVersion = version(context).classes.Version;
  function assembly(Name,parts) {
    let identity;
    const result = Object.freeze({
      Location:Name === 'Script' ? context.scriptAssembly?.location ?? '' : '',
      GetName() {
        if (!identity) {
          identity = Object.freeze({Name,Version:createVersion(...parts)});
          tag?.(identity,'AssemblyName','System.Reflection.AssemblyName');
        }
        return identity;
      }
    });
    tag?.(result,'Assembly','System.Reflection.Assembly');
    return result;
  }
  const attribute = assemblyAttributes.find(a=>a.target === 'assembly' &&
    /^(System\.Reflection\.)?AssemblyVersion(Attribute)?$/.test(a.name));
  const literal = attribute?.args[0];
  const text = literal?.kind === 'literal' && typeof literal.value === 'string' ? literal.value : '';
  const parts = [0,0,0,0];
  if (/^\d{1,5}(\.\d{1,5}){0,3}$/.test(text)) {
    const supplied = text.split('.').map(Number);
    if (supplied.every(n=>n<65535)) parts.splice(0,supplied.length,...supplied);
  }
  const script = assembly('Script',parts);
  const core = assembly('System.Private.CoreLib',[0,0,0,0]);
  const Assembly = Object.freeze({
    GetExecutingAssembly:()=>script,
    GetAssembly(type) {
      if (!knownTypes.has(type)) throw new Thrown({Name:'ArgumentException',Message:'Expected a type descriptor.'});
      return type.Assembly;
    }
  });
  return {script,core,Assembly};
}
