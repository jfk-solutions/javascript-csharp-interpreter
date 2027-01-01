import {addressText} from './ip-address.js';
import {Thrown,makeException} from '../runtime/errors.js';

const ns = 'System.Net.NetworkInformation.';
const statusType = ns+'IPStatus';
const arrayType = Symbol.for('csharp.arrayType');
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
const IPStatus = Object.freeze({
  Success:0, DestinationNetworkUnreachable:11002, DestinationHostUnreachable:11003,
  DestinationProtocolUnreachable:11004, DestinationProhibited:11004, DestinationPortUnreachable:11005,
  NoResources:11006, BadOption:11007, HardwareError:11008, PacketTooBig:11009, TimedOut:11010,
  BadRoute:11012, TtlExpired:11013, TtlReassemblyTimeExceeded:11014, ParameterProblem:11015,
  SourceQuench:11016, BadDestination:11018, DestinationUnreachable:11040, TimeExceeded:11041,
  BadHeader:11042, UnrecognizedNextHeader:11043, IcmpError:11044, DestinationScopeMismatch:11045,
  Unknown:-1
});

function fail(name,message) { throw new Thrown(makeException(name,message)); }

// These lookups are entirely local. No DNS, sockets, timers or platform
// interfaces participate in constructing replies or reporting listeners.
export function networkDiagnostics(runtime,addresses) {
  const {tick,tag,virtualPing,virtualTcpListeners} = runtime;
  const {IPAddress} = addresses.globals;
  runtime.registerEnum?.(statusType,IPStatus);
  const responses = virtualPing && new Map(virtualPing.map(item=>[
    item.host,{...item,address:item.address===undefined ? null : IPAddress.Parse(item.address)}
  ]));
  const listeners = virtualTcpListeners?.map(item=>({
    address:IPAddress.Parse(item.address),port:item.port
  }));
  const properties = Object.freeze({
    GetActiveTcpListeners() {
      if (!listeners) fail('PlatformNotSupportedException','TCP listeners require virtualTcpListeners.');
      const values = listeners.map(({address,port})=>{
        tick();
        return addresses.classes.IPEndPoint(address,port);
      });
      return Object.defineProperty(values,arrayType,{value:'IPEndPoint[]'});
    }
  });
  tag(properties,'IPGlobalProperties',ns+'IPGlobalProperties');
  const IPGlobalProperties = Object.freeze({GetIPGlobalProperties:()=>properties});

  const replies = new WeakSet(), options = new WeakSet();
  function PingOptions(ttl=128,dontFragment=false) {
    if (arguments.length!==0 && arguments.length!==2)
      fail('ArgumentException','Expected PingOptions() or PingOptions(ttl, dontFragment).');
    const result = Object.freeze({
      get Ttl() { return ttl; },
      set Ttl(value) {
        if (!Number.isInteger(value) || value<=0 || value>2147483647)
          fail('ArgumentOutOfRangeException','Invalid ping TTL.');
        ttl = value;
      },
      get DontFragment() { return dontFragment; },
      set DontFragment(value) {
        if (typeof value!=='boolean') fail('ArgumentException','Expected a Boolean fragment flag.');
        dontFragment = value;
      }
    });
    result.Ttl = ttl;
    result.DontFragment = dontFragment;
    options.add(result);
    tag(result,'PingOptions',ns+'PingOptions');
    return result;
  }
  function payload(data) {
    if (data==null) fail('ArgumentNullException','Missing ping payload.');
    if (!Array.isArray(data) && !(data instanceof Uint8Array))
      fail('ArgumentException','Expected a byte array.');
    const length = Array.isArray(data) ? data.length : typedLength.call(data);
    if (length>65500) fail('ArgumentException','Ping payload is too large.');
    const result = [];
    for (let i=0;i<length;i++) {
      tick();
      const byte = Object.getOwnPropertyDescriptor(data,i)?.value;
      if (!Number.isInteger(byte) || byte<0 || byte>255) fail('ArgumentException','Invalid ping data.');
      result.push(byte);
    }
    return result;
  }

  function Ping() {
    let disposed = false;
    const instance = Object.freeze({
      Dispose() { disposed = true; },
      SendPingAsync(...args) {
        // The reply is ready immediately. Simulated latency never arms a timer.
        const reply = instance.Send(...args);
        return runtime.completedTask ? runtime.completedTask(reply) : Promise.resolve(reply);
      },
      Send(host,timeout=5000,buffer,settings) {
        if (disposed) fail('ObjectDisposedException','Ping has been disposed.');
        if (!responses) fail('PlatformNotSupportedException','Ping requires virtualPing.');
        if (host==null) fail('ArgumentNullException','Missing ping host.');
        if (typeof host!=='string') host = addressText(host);
        if (!host || host.length>255 || /[\s\0]/.test(host))
          fail('ArgumentException','Invalid ping host.');
        if (!Number.isInteger(timeout) || timeout<0 || timeout>2147483647)
          fail('ArgumentOutOfRangeException','Invalid ping timeout.');
        if (arguments.length>4) fail('NotSupportedException','Unsupported ping overload.');
        if (settings!=null && !options.has(settings))
          fail('ArgumentException','Expected local PingOptions.');
        const bytes = payload(arguments.length<3 ? Array.from({length:32},(_,i)=>97+i%23) : buffer);
        const info = responses.get(host.toLowerCase());
        const status = !info || info.roundtripTime>timeout ? IPStatus.TimedOut : info.status;
        const success = status===IPStatus.Success;
        const reply = Object.freeze({
          Status:status,
          Address:status===IPStatus.TimedOut ? null : info.address,
          RoundtripTime:success ? info.roundtripTime : 0,
          Buffer:Object.defineProperty(success ? bytes : [],arrayType,{value:'byte[]'}),
          Options:success && settings ? PingOptions(settings.Ttl,settings.DontFragment) : null
        });
        tag(reply,'PingReply',ns+'PingReply');
        replies.add(reply);
        return reply;
      }
    });
    tag(instance,'Ping',ns+'Ping','IDisposable','System.IDisposable');
    return instance;
  }
  const fields = {Status:statusType,Address:'System.Net.IPAddress',RoundtripTime:'long',Buffer:'byte[]',
    Options:ns+'PingOptions'};
  function member(value,key) {
    if (value===IPStatus && Object.hasOwn(IPStatus,key))
      return {type:statusType,constant:true,get:()=>value[key]};
    if (replies.has(value) && Object.hasOwn(fields,key))
      return {type:fields[key],get:()=>value[key]};
  }
  return {globals:{IPGlobalProperties,IPStatus},classes:{Ping,PingOptions},member};
}
