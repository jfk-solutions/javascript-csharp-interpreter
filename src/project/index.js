import { names } from '../runtime/names.js';
import { moduleInitializers } from '../language/module-initializers.js';
import { referencedTypes } from './type-references.js';
import { receiverInfo } from './receivers.js';
import { walkBody } from './scopes.js';
import { extensionIndex } from './extensions.js';

const typeNames = new Set(['new','cast','default','typeof','sizeof','type']);

export function projectAnalysis(unit,{parts,directives}) {
  const index = names(unit), extensions = extensionIndex(unit,index);
  const initializers = moduleInitializers(unit.classes,index.imports,index.lookupType);
  const cache = new Map();
  function direct(type) {
    if (cache.has(type)) return cache.get(type);
    const types = new Set(), files = new Set();
    const parent = index.declaring(type);
    if (parent) types.add(parent);
    const members = new Set([...type.fields,...type.methods].map(m=>m.name));
    for (const part of parts.get(type) ?? [type]) {
      files.add(part.sourcePath);
      const owner = part===type ? type : {...type,sourcePath:part.sourcePath,usings:part.usings};
      const globals = owner.usings.filter(u=>u.global);
      const aliases = new Map(globals.filter(u=>u.alias).map(u=>[u.alias,directives.get(u)]));
      const aliasUsed = name=>{ if (aliases.has(name)) files.add(aliases.get(name)); };
      const statics = index.staticImports(owner).map(({path,scope})=>({
        target:index.lookupType('global::'+path,owner),scope
      }));
      let parameters;
      const checked = new Set();
      function include(target) {
        types.add(target);
        for (const u of globals) if (!u.alias && (u.static ? u.name===index.fullName(target) : u.name===target.namespace))
          files.add(directives.get(u));
      }
      function reference(text) {
        if (!text || typeof text!=='string') return;
        if (!parameters?.length) {
          if (checked.has(text)) return;
          checked.add(text);
        }
        for (const target of referencedTypes(text,owner,index,parameters,aliasUsed)) include(target);
      }
      function signature(item) {
        reference(item.type);
        reference(item.result);
        reference(item.explicitInterface);
        for (const c of item.constraints ?? []) c.types?.forEach(reference);
        for (const a of item.attributes ?? []) {
          reference(a.name);
          reference(a.name+'Attribute');
        }
      }
      signature(part);
      part.bases.forEach(reference);
      for (const member of [...part.fields,...part.methods]) {
        parameters = member.generic;
        signature(member);
        const bindings = new Map();
        for (const param of member.parameters ?? []) {
          signature(param);
          bindings.set(param.name,param.type);
        }
        walkBody(member,bindings,(node,scope,parent)=>{
          reference(node.type);
          reference(node.result);
          node.typeArgs?.forEach(reference);
          if (typeNames.has(node.kind)) reference(node.name);
          if (node.kind==='name' && !node.global && !scope.has(node.name) && !members.has(node.name)) {
            let matchedScope;
            for (const {target,scope:level} of statics) {
              if (matchedScope !== undefined && matchedScope !== level) break;
              if (target && (target.methods.some(m=>m.static && m.name===node.name) ||
                  target.fields.some(f=>f.static && f.name===node.name))) {
                include(target);
                matchedScope = level;
              }
            }
            if (parent?.kind==='member' && parent.target===node) reference(node.name);
          }
          if (node.kind!=='member') return;
          const receiver = receiverInfo(node.target,scope,owner,index);
          if (receiver.static) reference(receiver.path ?? receiver.type);
          const arity = parent?.kind==='call' && parent.callee===node ? parent.args.length : undefined;
          for (const target of extensions(node.name,receiver.type,owner,arity,!!receiver.static)) include(target);
        });
      }
    }
    const result = {types,files};
    cache.set(type,result);
    return result;
  }
  return {
    dependencies(className) {
      const root = index.lookupType(className) ?? index.root(className);
      const pending = new Set([root]), files = new Set(), types = new Set();
      for (const {owner} of initializers) pending.add(owner);
      for (const type of pending) {
        types.add(index.fullName(type));
        const edges = direct(type);
        for (const dependency of edges.types) pending.add(dependency);
        for (const path of edges.files) if (path) files.add(path);
      }
      return {files:[...files].sort(),types:[...types].sort()};
    }
  };
}
