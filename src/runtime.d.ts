import type { CSharpInterpreter as FullInterpreter, InterpreterOptions } from './index.js';
export * from './index.js';
export type CSharpInterpreter = Omit<FullInterpreter, 'analyzeProject'>;
export declare const CSharpInterpreter: {
  new(options?: InterpreterOptions): CSharpInterpreter;
};
