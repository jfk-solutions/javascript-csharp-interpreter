import {mergePartials} from './declarations.js';

// Paths identify syntax trees and diagnostics. They are never resolved or read.
export function compilation(files,parseFile,analysis) {
  if (!files.length) throw new TypeError('Expected at least one source file');
  const paths = new Set(), declarations = new Map(), classes = [];
  const usings = [], externAliases = [], assemblyAttributes = [];
  let program;
  for (const file of files) {
    const {path,source} = file ?? {};
    if (typeof path !== 'string' || !path || typeof source !== 'string')
      throw new TypeError('Expected a source file with path and source strings');
    if (paths.has(path)) throw new TypeError('Duplicate source path: '+path);
    paths.add(path);
    try {
      const unit = parseFile(source);
      if (analysis) for (const directive of unit.usings)
        if (directive.global) analysis.directives.set(directive,path);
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
  for (const cls of classes) {
    cls.usings = [...globalUsings,...cls.usings.filter(u=>!u.global)];
    // A partial method body keeps its own imports after merging the parts.
    const lexical = {sourcePath:cls.sourcePath,usings:cls.usings,namespace:cls.namespace,
      declaringType:cls.declaringType,declaringArities:cls.declaringArities,name:cls.name,generic:cls.generic};
    for (const member of [...cls.methods,...cls.fields]) {
      member.sourcePath = cls.sourcePath;
      member.lexical = lexical;
    }
  }
  if (analysis) for (const [first,parts] of analysis.parts)
    parts[0] = {...first,bases:[...first.bases],fields:[...first.fields],methods:[...first.methods],
      attributes:[...(first.attributes ?? [])],constraints:[...first.constraints]};
  return {classes:mergePartials(classes),usings,globalUsings,externAliases,assemblyAttributes};
}
