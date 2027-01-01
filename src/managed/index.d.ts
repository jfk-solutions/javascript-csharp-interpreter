export type ManagedType = 'int'|'uint'|'long'|'ulong'|'double'|'bool'|'string';
export type ManagedValue = number|bigint|boolean|string|null;
export interface ManagedSignature {
  readonly type: string;
  readonly name: string;
  readonly parameters: readonly ManagedType[];
}
export interface ManagedMethod extends ManagedSignature {
  readonly result: ManagedType|'void';
}
export interface ManagedBinding extends ManagedSignature {
  readonly as?: string;
}
export type ManagedFunction = (...args: ManagedValue[]) => ManagedValue|undefined;
export interface ManagedAssembly {
  readonly name: string;
  /** Public static candidates. Binding checks the method body and its dependencies. */
  readonly methods: readonly ManagedMethod[];
  bind(type:string,name:string,parameters:readonly ManagedType[]):ManagedFunction;
  dispose():void;
}
export function loadAssembly(bytes:Uint8Array,options?:{maxSteps?:number;maxDepth?:number}):ManagedAssembly;
export function managedGlobals(assembly:ManagedAssembly,bindings:readonly ManagedBinding[]):Readonly<Record<string,Readonly<Record<string,ManagedFunction>>>>;
