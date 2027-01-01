import { Thrown,makeException } from '../runtime/errors.js';

const error=(name,message)=>new Thrown(makeException(name,message));
export function closePeer(peer) {
  // A faulty provider must not leak its exceptions to script or prevent
  // the other pending operations from being released during disposal.
  try {
    const close=peer && Object.getOwnPropertyDescriptor(peer,'close')?.value;
    if (typeof close==='function') Reflect.apply(close,peer,[]);
  } catch {}
}

export function bindPeer(peer) {
  // Capture the granted callbacks once. Do not execute accessors on a
  // malformed result, including when releasing a late connection.
  const methods={};
  for (const name of ['read','write','close']) {
    const fn=peer && typeof peer==='object' && Object.getOwnPropertyDescriptor(peer,name)?.value;
    if (typeof fn!=='function') throw error('SocketException','Invalid TCP peer');
    methods[name]=(...args)=>Reflect.apply(fn,peer,args);
  }
  return methods;
}

// Each operation has its own signal. A token can interrupt a pending read
// without affecting a simultaneous write on the same connection.
export function tcpOperations(runtime,owner) {
  const pending=new Map();
  function run(kind,token,start,complete,onFailure) {
    if (pending.has(kind)) throw error('InvalidOperationException','TCP operation already pending');
    const resume=runtime.capture();
    // Disposing the client owner closes every operation. A different entry
    // borrowing this client can cancel only the operation it initiated.
    const caller=runtime.entrySignal?.();
    const borrower=caller!==owner ? caller : undefined;
    const connecting=kind==='connect';
    const controller=new AbortController();
    const task=new Promise((resolve,reject)=>{
      let unsubscribe;
      function disposed() { cancel(error('ObjectDisposedException','TCP operation owner disposed')); }
      function release() {
        if (pending.get(kind)!==cancel) return false;
        pending.delete(kind);
        borrower?.removeEventListener('abort',disposed);
        unsubscribe?.();
        return true;
      }
      function cancel(reason) {
        if (!release()) return;
        onFailure?.();
        controller.abort();
        reject(reason);
      }
      function finish(result,failed) {
        if (!release()) {
          if (connecting && !failed) closePeer(result);
          return;
        }
        try {
          resolve(resume(()=>{
            if (failed) throw error(connecting ? 'SocketException' : 'IOException',
              connecting ? 'TCP connection failed' : 'TCP stream operation failed');
            return complete(result);
          }));
        } catch (reason) {
          if (connecting && !failed) closePeer(result);
          onFailure?.();
          reject(reason);
        }
      }
      pending.set(kind,cancel);
      try {
        if (borrower?.aborted) return disposed();
        borrower?.addEventListener('abort',disposed,{once:true});
        if (token!=null) unsubscribe=runtime.subscribeCancellation(token,cancel);
        if (controller.signal.aborted) return;
        const result=start(controller.signal);
        if (!(result instanceof Promise)) {
          if (connecting) closePeer(result);
          finish(null,true);
          return;
        }
        Promise.prototype.then.call(result,value=>finish(value,false),()=>finish(null,true));
      } catch { finish(null,true); }
    });
    task.catch(()=>{});
    return task;
  }
  function close() {
    for (const cancel of pending.values()) cancel(error('ObjectDisposedException','TCP client closed'));
  }
  return {run,close};
}
