import {Thrown,makeException} from '../runtime/errors.js';
import {createRectangularArray} from '../arrays.js';
import {deferred} from './sequence.js';
import {virtualSocket} from './virtual-websocket.js';
import {clientSockets} from './client-websocket.js';

const ns = 'System.Net.WebSockets.';
const enums = {
  WebSocketState:{None:0,Connecting:1,Open:2,CloseSent:3,CloseReceived:4,Closed:5,Aborted:6},
  WebSocketMessageType:{Text:0,Binary:1,Close:2},
  WebSocketMessageFlags:{None:0,EndOfMessage:1,DisableCompression:2},
  WebSocketError:{Success:0,InvalidMessageType:1,Faulted:2,NativeError:3,NotAWebSocket:4,
    UnsupportedVersion:5,UnsupportedProtocol:6,HeaderError:7,ConnectionClosedPrematurely:8,InvalidState:9},
  WebSocketCloseStatus:{NormalClosure:1000,EndpointUnavailable:1001,ProtocolError:1002,
    InvalidMessageType:1003,Empty:1005,InvalidPayloadData:1007,PolicyViolation:1008,MessageTooBig:1009,
    MandatoryExtension:1010,InternalServerError:1011}
};
const enumNames = new Map(Object.entries(enums).map(([name,value])=>[Object.freeze(value),ns+name]));

function checkSize(size,min,param) {
  if (!Number.isInteger(size) || size<min || size>2147483647)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid size.',null,param));
}

export function websockets(context) {
  const {tick,tag,registerEnum,registerTypes}=context;
  const segments=new WeakMap(), sockets=new WeakSet();
  context.acceptWebSocket=(request,protocol,release)=>{
    const connection=virtualSocket(context,segments,result,request,protocol,release);
    sockets.add(connection.socket);
    return connection;
  };
  for (const [type,name] of enumNames) registerEnum(name,type);
  const results = new WeakSet();
  const register = registerTypes(ns.slice(0,-1),['WebSocketReceiveResult','ValueWebSocketReceiveResult',
    'ClientWebSocket','ClientWebSocketOptions']);
  const {ClientWebSocket,dispose}=clientSockets(context,segments,result,sockets,register);
  function result(valueType,Count,MessageType,EndOfMessage,...close) {
    checkSize(Count,0,'count');
    if (typeof EndOfMessage!=='boolean' || !Number.isInteger(MessageType) ||
        close.length && (valueType || close.length!==2 || close[0]!=null && !Number.isInteger(close[0]) ||
          close[1]!=null && typeof close[1]!=='string')) throw new TypeError('Invalid WebSocket receive result');
    const type = valueType ? 'ValueWebSocketReceiveResult' : 'WebSocketReceiveResult';
    const value = Object.freeze({Count,MessageType,EndOfMessage,...(!valueType && {
      CloseStatus:close[0] ?? null,CloseStatusDescription:close[1] ?? null})});
    results.add(value);
    tag(value,type,ns+type);
    register(value,ns+type);
    return value;
  }
  const WebSocket = Object.freeze({
    CreateServerBuffer(size) {
      checkSize(size,1,'receiveBufferSize');
      if (size>100000) throw new RangeError('WebSocket buffer exceeds array limit');
      const bytes = createRectangularArray('byte',[size],Array(size).fill(0));
      const segment = deferred(function*(){
        for (const byte of bytes) { tick(); yield byte; }
      },{Array:bytes,Offset:0,Count:size});
      tag(segment,'ArraySegment<byte>','System.ArraySegment<byte>');
      segments.set(segment,{array:bytes,offset:0,count:size});
      return segment;
    }
  });
  return {
    dispose,
    globals:{...enums,WebSocket},
    classes:{ClientWebSocket,WebSocketReceiveResult:(...args)=>result(false,...args),
      ValueWebSocketReceiveResult:(...args)=>result(true,...args)},
    member(value,key) {
      if (sockets.has(value)) {
        if (key==='State') return {type:ns+'WebSocketState',get:()=>value.State};
        if (key==='CloseStatus') return {type:ns+'WebSocketCloseStatus?',get:()=>value.CloseStatus};
      }
      const name = enumNames.get(value);
      if (name && Object.hasOwn(value,key)) return {type:name,constant:true,get:()=>value[key]};
      if (!results.has(value)) return;
      if (key==='MessageType') return {type:ns+'WebSocketMessageType',get:()=>value.MessageType};
      if (key==='CloseStatus' && Object.hasOwn(value,key))
        return {type:ns+'WebSocketCloseStatus?',get:()=>value.CloseStatus};
    }
  };
}
