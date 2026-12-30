export interface SyntaxNode {
  readonly kind: string;
  readonly [key: string]: unknown;
}
export interface UsingDirective {
  readonly name: string;
  readonly alias?: string;
  readonly static: boolean;
}
export interface ParameterDeclaration {
  readonly name: string;
  readonly type: string;
  readonly modifier?: string | null;
  readonly init?: SyntaxNode | null;
}
export interface MethodDeclaration {
  readonly name: string;
  readonly result: string;
  readonly static: boolean;
  readonly params: readonly string[];
  readonly parameters: readonly ParameterDeclaration[];
  readonly body: SyntaxNode | null;
}
export interface FieldDeclaration {
  readonly name: string;
  readonly type: string;
  readonly static: boolean;
  readonly property?: boolean;
  readonly event?: boolean;
  readonly init: SyntaxNode | null;
}
export interface TypeDeclaration extends SyntaxNode {
  readonly name: string;
  readonly namespace: string;
  readonly declaringType?: string;
  readonly base: string | null;
  readonly bases: readonly string[];
  readonly fields: readonly FieldDeclaration[];
  readonly methods: readonly MethodDeclaration[];
}
export interface CompilationUnit {
  readonly classes: readonly TypeDeclaration[];
  readonly usings: readonly UsingDirective[];
  readonly qualified: ReadonlySet<string>;
}
/** Parse source without loading namespaces, running initializers or calling the host. */
export function parse(source: string, symbols?: readonly string[]): CompilationUnit;
export function genericMethod<T extends unknown[], R>(
  method: (types: readonly string[], ...args: T) => R
): (types: readonly string[], ...args: T) => R;
export function hostEvent<T extends unknown[]>(
  subscribe: (handler: (...args: T) => void) => () => void
): object;
export interface InterpreterOptions {
  onError?: (error: unknown) => void;
  symbols?: readonly string[];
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
  parse(source: string): CompilationUnit;
  createAsync(source: string, className?: string): Promise<ScriptInstance>;
  create(source: string, className?: string): ScriptInstance;
}

