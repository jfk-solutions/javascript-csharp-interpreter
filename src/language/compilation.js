import {assignMemberScope,bindAttributeAliases,mergePartials} from './declarations.js';

// Paths identify syntax trees and diagnostics. They are never resolved or read.
export function compilation(files,parseFile,analysis) {
  if (!files.length) throw new TypeError('Expected at least one source file');
  const paths = new Set(), declarations = new Map(), classes = [];
  const usings = [], externAliases = [], assemblyAttributes = [];
  const attributeScopes = new Map();
  let program;
  for (const file of files) {
    const {path,source} = file ?? {};
    if (typeof path !== 'string' || !path || typeof source !== 'string')
      throw new TypeError('Expected a source file with path and source strings');
    if (paths.has(path)) throw new TypeError('Duplicate source path: '+path);
    paths.add(path);
    try {
      const unit = parseFile(source);
      for (const [scope,sites] of unit.attributeScopes) attributeScopes.set(scope,sites);
      for (const directive of unit.usings) {
        directive.sourcePath = path;
        if (analysis && directive.global) analysis.directives.set(directive,path);
      }
      for (const alias of unit.externAliases) alias.sourcePath = path;
      usings.push(...unit.usings);
      externAliases.push(...unit.externAliases);
      assemblyAttributes.push(...unit.assemblyAttributes);
      const local = new Set();
      for (const cls of unit.classes) {
        cls.sourcePath = path;
        if (cls.topLevel) {
          if (program) throw new SyntaxError('Top-level statements already present in '+program);
          program = path;
        }
        const parent = JSON.stringify([cls.namespace,cls.declaringType,cls.declaringArities]);
        if (cls.modifiers?.includes('file') || local.has(parent)) {
          cls.fileLocal = true;
          local.add(JSON.stringify([cls.namespace,[cls.declaringType,cls.name].filter(Boolean).join('.'),
            [...cls.declaringArities,cls.generic.length]]));
        }
        const key = JSON.stringify([cls.fileLocal && path,cls.namespace,cls.declaringType,
          cls.declaringArities,cls.name,cls.generic.length]);
        const previous = declarations.get(key);
        if (previous && (!previous.partial || !cls.partial || previous.kind!==cls.kind))
          throw new SyntaxError('Conflicting type '+cls.name+' in '+previous.sourcePath);
        if (analysis && cls.partial) {
          const first = previous ?? cls;
          if (!previous) analysis.parts.set(first,[]);
          analysis.parts.get(first).push(cls);
        }
        declarations.set(key,previous ?? cls);
        classes.push(cls);
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        error.path = path;
        error.message = path+': '+error.message;
      }
      throw error;
    }
  }
  const globalUsings = usings.filter(u=>u.global);
  bindAttributeAliases(attributeScopes,globalUsings);
  const scopes = new WeakMap();
  for (const cls of classes) {
    if (globalUsings.length) {
      if (!scopes.has(cls.usings))
        scopes.set(cls.usings,[...globalUsings,...cls.usings.filter(u=>!u.global)]);
      cls.usings = scopes.get(cls.usings);
    }
    assignMemberScope(cls);
  }
  if (analysis) for (const [first,parts] of analysis.parts)
    parts[0] = {...first,bases:[...first.bases],fields:[...first.fields],methods:[...first.methods],
      attributes:[...(first.attributes ?? [])],constraints:[...first.constraints]};
  return {classes:mergePartials(classes),usings,globalUsings,externAliases,assemblyAttributes};
}
