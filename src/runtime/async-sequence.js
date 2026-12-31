import { iteratorFrames } from './iterator.js';
import { simple, typeArguments } from './types.js';

const elements = new WeakMap();
export const asyncElement = source => elements.get(source);

export function asyncSequence(p,locals,createIterator) {
  const createFrame = iteratorFrames(p,locals);
  if (simple(locals.result) === 'IAsyncEnumerator') return createIterator(createFrame());
  const parameter = locals.iteratorParameters?.find(param=>
    simple(param.type) === 'CancellationToken' && param.attributes?.some(attr=>
      /^(?:EnumeratorCancellation|EnumeratorCancellationAttribute)$/.test(simple(attr.name))));
  const element = typeArguments(locals.result ?? '')[0];
  // An unannotated token is just an ordinary argument. WithCancellation
  // supplies the enumeration token; the iterator body decides when to check.
  const open = p.bindEntry(enumeratorToken=>{
    if (p.signal.aborted) throw new Error('Instance disposed');
    const frame = createFrame();
    if (!parameter || !p.linkEnumeratorTokens) return createIterator(frame);
    const binding = frame.bindings.get(parameter.name);
    const {token,release} = p.linkEnumeratorTokens(binding.get(),enumeratorToken);
    try {
      binding.set(token);
      return createIterator(frame,release);
    } catch (error) {
      release?.();
      throw error;
    }
  });
  function configured(token) {
    const sequence = Object.freeze({
      GetAsyncEnumerator: supplied=>open(token ?? supplied),
      WithCancellation: next=>configured(next),
      // The interpreter has no separate synchronization context.
      ConfigureAwait: ()=>sequence
    });
    elements.set(sequence,element);
    return sequence;
  }
  return configured();
}
