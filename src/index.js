import { CSharpInterpreter as Runtime, parse } from './runtime.js';
import { projectAnalysis } from './project/index.js';

export * from './runtime.js';

export class CSharpInterpreter extends Runtime {
  analyzeProject(files) {
    if (!Array.isArray(files)) throw new TypeError('Expected source files');
    const analysis = {parts:new Map(),directives:new Map()};
    return projectAnalysis(parse(files,this.symbols,true,false,analysis),analysis);
  }
}
