export interface InterpreterOptions {
  globals?: Record<string, unknown>;
  classes?: Record<string, (...args: any[]) => object>;
  write?: (text: string) => void;
  maxSteps?: number;
  maxDepth?: number;
}
export interface ScriptInstance {
  invoke(name: string, ...args: unknown[]): unknown;
  dispose(): void;
}
export class CSharpInterpreter {
  constructor(options?: InterpreterOptions);
  createAsync(source: string, className?: string): Promise<ScriptInstance>;
  create(source: string, className?: string): ScriptInstance;
}

