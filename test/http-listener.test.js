import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const url='http://demo.invalid:8080/api/items?name=Alice+Smith&name=Lee';
const fixture=`
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Threading.Tasks;
class Service {
    HttpListener listener = new HttpListener();
    public void Start() {
        listener.Prefixes.Add("http://demo.invalid:8080/api/");
        listener.Start();
    }
    public void Stop() => listener.Stop();
    public void Close() => listener.Close();
    public bool Running() => listener.IsListening;
    public void Sync() => Handle(listener.GetContext());
    public async Task<string> Wait() {
        try {
            var c = await listener.GetContextAsync();
            Handle(c);
            return c.Request.HttpMethod;
        } catch (HttpListenerException) { return "stopped"; }
    }
    public void Begin() => listener.BeginGetContext(OnRequest, "ok");
    void OnRequest(IAsyncResult result) {
        if (result.IsCompleted && (string)result.AsyncState == "ok") {
            var c = listener.EndGetContext(result);
            Handle(c);
        }
    }
    void Handle(HttpListenerContext ctx) {
        var req = ctx.Request;
        var res = ctx.Response;
        if (req.Url.AbsolutePath != "/api/items") {
            res.StatusCode = (int) HttpStatusCode.NotFound;
            res.Close();
            return;
        }
        res.Headers["Cache-Control"] = "no-store";
        res.Headers["X-Name"] = req.QueryString["NAME"] ?? "none";
        res.Headers["X-Key"] = req.Headers["x-key"] ?? "missing";
        res.Headers["X-Path"] = req.RawUrl;
        res.StatusCode = 201;
        res.StatusDescription = "Created";
        res.ContentType = "text/plain";
        using var buffer = new MemoryStream();
        req.InputStream.CopyTo(buffer);
        byte[] body = buffer.ToArray();
        res.ContentLength64 = body.Length;
        res.OutputStream.Write(body,0,body.Length);
        res.OutputStream.Close();
        res.Close();
    }
    public void Wrong() {
        var res=listener.GetContext().Response;
        res.ContentLength64=3;
        res.Close();
    }
}`;

async function create(t,options={}) {
  const handles=[];
  const script=await new CSharpInterpreter({virtualHttpListener:handle=>handles.push(handle),...options})
    .createAsync(fixture,'Service');
  t.after(()=>script.dispose());
  script.invoke('Start');
  return {script,handles,handle:handles[0]};
}

test('virtual listener copies request bytes, routes by prefix and returns detached responses',async t=>{
  const {script,handle}=await create(t);
  assert.deepEqual(handle.prefixes,['http://demo.invalid:8080/api/']);
  assert.ok(Object.isFrozen(handle.prefixes));
  assert.equal(script.invoke('Running'),true);
  const bytes=Uint8Array.of(1,2,3);
  const response=handle.request({url,method:'POST',headers:{'X-Key':'secret'},body:bytes});
  bytes[0]=255;
  assert.equal(await script.invoke('Wait'),'POST');
  const result=await response;
  assert.equal(result.status,201);
  assert.equal(result.description,'Created');
  assert.deepEqual(result.body,Uint8Array.of(1,2,3));
  assert.deepEqual(result.headers,{'Cache-Control':'no-store','Content-Type':'text/plain',
    'X-Name':'Alice Smith,Lee','X-Key':'secret','X-Path':'/api/items?name=Alice+Smith&name=Lee'});
  const next=script.invoke('Wait');
  const missing=handle.request({url:'http://demo.invalid:8080/api/unknown'});
  assert.equal(await next,'GET');
  assert.equal((await missing).status,404);
});

test('BeginGetContext runs a script callback and EndGetContext supplies the queued request',async t=>{
  const {script,handle}=await create(t);
  script.invoke('Begin');
  const response=await handle.request({url,body:'Ä'});
  assert.equal(new TextDecoder().decode(response.body),'Ä');
  const second=handle.request({url});
  script.invoke('Begin');
  assert.equal((await second).status,201);
});

test('stopping cancels pending requests, revokes old handles and permits a fresh registration',async t=>{
  const {script,handle,handles}=await create(t);
  const waiting=script.invoke('Wait');
  script.invoke('Stop');
  assert.equal(await waiting,'stopped');
  assert.equal(handle.signal.aborted,true);
  assert.equal(script.invoke('Running'),false);
  script.invoke('Start');
  assert.equal(handles.length,2);
  await assert.rejects(handle.request({url}),/stopped/);
  const pending=handles[1].request({url});
  script.dispose();
  await assert.rejects(pending,/stopped/);
  assert.ok(handles[1].signal.aborted);
});

test('virtual listener has no default authority and rejects host coercion and prefix escapes',async t=>{
  const offline=await new CSharpInterpreter().createAsync(fixture,'Service');
  t.after(()=>offline.dispose());
  assert.throws(()=>offline.invoke('Start'),/requires virtualHttpListener/);
  const {script,handle}=await create(t);
  for (const bad of ['https://demo.invalid:8080/api/','http://demo.invalid/api/',
    'http://demo.invalid:8080/apix/','http://demo.invalid:8080/api/../other'])
    await assert.rejects(handle.request({url:bad}),/prefixes/);
  let touched=false;
  await assert.rejects(handle.request({get url(){touched=true;}}),/plain request data/);
  await assert.rejects(handle.request({url,headers:{get Bad(){touched=true;}}}),/plain request data/);
  assert.equal(touched,false);
  await assert.rejects(handle.request({url,body:new Uint8Array(1048577)}),/body limit/);
  assert.throws(()=>script.invoke('Sync'),/No queued/);
  const wrong=handle.request({url});
  assert.throws(()=>script.invoke('Wrong'),/length mismatch/);
  await assert.rejects(wrong,/length mismatch/);
  script.invoke('Close');
  assert.throws(()=>script.invoke('Start'),/closed/);
});

test('session-wide request bound is released on close',async t=>{
  const {script,handle}=await create(t);
  const requests=Array.from({length:32},()=>handle.request({url}));
  await assert.rejects(handle.request({url}),/request limit/);
  script.invoke('Sync');
  assert.equal((await requests.shift()).status,201);
  requests.push(handle.request({url}));
  script.invoke('Stop');
  await Promise.all(requests.map(p=>assert.rejects(p,/stopped/)));
});

test('entry disposal revokes only its own listeners and frees the shared request capacity',async t=>{
  const handles=[];
  const session=await new CSharpInterpreter({virtualHttpListener:handle=>handles.push(handle)})
    .createSessionAsync(fixture);
  t.after(()=>session.dispose());
  const a=session.create('Service'), b=session.create('Service');
  a.invoke('Start');
  b.invoke('Start');
  const pending=Array.from({length:32},()=>handles[0].request({url}));
  await assert.rejects(handles[1].request({url}),/request limit/);
  a.dispose();
  await Promise.all(pending.map(task=>assert.rejects(task,/stopped/)));
  assert.equal(handles[0].signal.aborted,true);
  assert.equal(handles[1].signal.aborted,false);
  await assert.rejects(handles[0].request({url}),/stopped/);
  const response=handles[1].request({url});
  b.invoke('Sync');
  assert.equal((await response).status,201);
});

const sharedListener=`
  using System;
  using System.Net;
  class Shared {
    static HttpListener server = new HttpListener();
    public void Start() {
      server.Prefixes.Add("http://demo.invalid:8080/api/");
      server.Start();
    }
    public void Begin() => server.BeginGetContext(OnRequest, null);
    void OnRequest(IAsyncResult result) {
      var c = server.EndGetContext(result);
      throw new Exception("handler failed");
    }
    public void Take() => server.GetContext();
    public void Reply() => server.GetContext().Response.Close();
  }`;

test('shared listener routes callback failures to the waiting entry and drops disposed waits',async t=>{
  let endpoint;
  const sessionErrors=[], ownerErrors=[], callerErrors=[];
  const session=await new CSharpInterpreter({onError:error=>sessionErrors.push(error),
    virtualHttpListener:handle=>{endpoint=handle;}}).createSessionAsync(sharedListener);
  t.after(()=>session.dispose());
  const owner=session.createWithBindings({onError:error=>ownerErrors.push(error)},'Shared');
  owner.invoke('Start');
  const consumer=session.createWithBindings({onError:error=>callerErrors.push(error)},'Shared');
  consumer.invoke('Begin');
  await assert.rejects(endpoint.request({url}),/aborted/);
  assert.equal(callerErrors.length,1);
  assert.match(callerErrors[0].message,/handler failed/);
  consumer.invoke('Begin');
  consumer.dispose();
  const next=endpoint.request({url});
  owner.invoke('Reply');
  assert.equal((await next).status,200);
  assert.deepEqual(sessionErrors,[]);
  assert.deepEqual(ownerErrors,[]);
  assert.equal(callerErrors.length,1);
});

test('a shared listener closes abandoned responses and stays closed after its owner exits',async t=>{
  let endpoint;
  const session=await new CSharpInterpreter({virtualHttpListener:handle=>{endpoint=handle;}})
    .createSessionAsync(sharedListener);
  t.after(()=>session.dispose());
  const owner=session.create('Shared'), consumer=session.create('Shared'), other=session.create('Shared');
  owner.invoke('Start');
  const pending=endpoint.request({url});
  consumer.invoke('Take');
  consumer.dispose();
  await assert.rejects(pending,/disposed/);
  assert.equal(endpoint.signal.aborted,false);
  owner.dispose();
  assert.equal(endpoint.signal.aborted,true);
  assert.throws(()=>other.invoke('Start'),/closed/);
});

const sockets=`
using System;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
class Service {
    HttpListener listener = new HttpListener();
    WebSocket socket;
    CancellationTokenSource stop = new CancellationTokenSource();
    public void Start() {
        listener.Prefixes.Add("http://demo.invalid:8080/api/");
        listener.Start();
    }
    public async Task<string> Open(string protocol) {
        HttpListenerContext context = await listener.GetContextAsync();
        if (!context.Request.IsWebSocketRequest) {
            context.Response.StatusCode=400;
            context.Response.Close();
            return "HTTP";
        }
        var ws = await context.AcceptWebSocketAsync(subProtocol: protocol);
        socket = ws.WebSocket;
        return $"{ws.RequestUri.AbsolutePath}|{socket.State}|{socket.SubProtocol}";
    }
    public async Task<string> Read() {
        var buffer = WebSocket.CreateServerBuffer(3);
        var r = await socket.ReceiveAsync(buffer,stop.Token);
        string text = Encoding.UTF8.GetString(buffer.Array,0,r.Count);
        return $"{r.MessageType}/{r.Count}/{r.EndOfMessage}/{text}/{socket.State}";
    }
    public async Task<string> Slice() {
        byte[] array = {9,9,9,9,9};
        var slice = new ArraySegment<byte>(array,1,3);
        var r = await socket.ReceiveAsync(slice,CancellationToken.None);
        await socket.SendAsync(slice,WebSocketMessageType.Binary,true,CancellationToken.None);
        return $"{array[0]}/{array[4]}/{r.Count}";
    }
    public async Task Send() {
        var bytes = Encoding.UTF8.GetBytes("abc");
        await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, endOfMessage: true, CancellationToken.None);
    }
    public async Task<string> Close() {
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure,"done",CancellationToken.None);
        return $"{socket.State}/{socket.CloseStatus}/{socket.CloseStatusDescription}";
    }
    public void Cancel() => stop.Cancel();
    public void Abort() => socket.Abort();
    public void Halt() => listener.Stop();
    public async Task BadBuffer(object value) {
        await socket.ReceiveAsync(value,CancellationToken.None);
    }
    public async Task<string> Cancelable() {
        try { return await Read(); }
        catch (OperationCanceledException) { return socket.State.ToString(); }
    }
}`;

async function socketFixture(t) {
  let handle;
  const script=await new CSharpInterpreter({virtualHttpListener:value=>{handle=value;}}).createAsync(sockets,'Service');
  t.after(()=>script.dispose());
  script.invoke('Start');
  const open=script.invoke('Open','chat');
  const peer=await handle.openWebSocket({url,headers:{'Sec-WebSocket-Protocol':'other, chat'}});
  assert.equal(await open,'/api/items|Open|chat');
  return {script,peer,handle};
}

test('virtual upgrades preserve fragments, buffer boundaries, names and the peer close handshake',async t=>{
  const {script,peer}=await socketFixture(t);
  const first=script.invoke('Read');
  peer.send('abcde','text',false);
  assert.equal(await first,'Text/3/False/abc/Open');
  peer.send('fg');
  assert.equal(await script.invoke('Read'),'Text/2/False/de/Open');
  assert.equal(await script.invoke('Read'),'Text/2/True/fg/Open');
  const reply=peer.receive();
  await script.invoke('Send');
  const frame=await reply;
  assert.equal(frame.type,'text');
  assert.equal(new TextDecoder().decode(frame.body),'abc');
  peer.close(1000,'end');
  assert.equal(await script.invoke('Read'),'Close/0/True//CloseReceived');
  assert.equal(await script.invoke('Close'),'Closed/NormalClosure/end');
  assert.equal((await peer.receive()).description,'done');
  assert.ok(peer.signal.aborted);
});

test('WebSocket ArraySegment offsets and script-initiated close preserve byte ownership',async t=>{
  const {script,peer}=await socketFixture(t);
  const bytes=Uint8Array.of(1,2,3);
  peer.send(bytes);
  bytes[0]=255;
  assert.equal(await script.invoke('Slice'),'9/9/3');
  assert.deepEqual((await peer.receive()).body,Uint8Array.of(1,2,3));
  const closing=script.invoke('Close');
  assert.equal((await peer.receive()).status,1000);
  peer.close(1000,'ack');
  assert.equal(await closing,'Closed/NormalClosure/ack');
});

test('canceling an outstanding WebSocket receive terminates both ends',async t=>{
  const {script,peer}=await socketFixture(t);
  const pending=script.invoke('Cancelable');
  const host=peer.receive();
  script.invoke('Cancel');
  await assert.rejects(host,/canceled/);
  assert.equal(await pending,'Aborted');
  assert.throws(()=>peer.send('x'),/closed/);
});

test('stopping a listener revokes upgraded peers and bounds outstanding frames',async t=>{
  const {script,peer}=await socketFixture(t);
  for (let i=0;i<256;i++) peer.send('');
  assert.throws(()=>peer.send(''),/queue limit/);
  script.invoke('Halt');
  await assert.rejects(peer.receive(),/closed/);
  assert.ok(peer.signal.aborted);
});

test('ordinary HTTP never upgrades implicitly and declined upgrades reject the host request',async t=>{
  const {handle,script}=await socketFixture(t);
  const waiting=script.invoke('Open',null);
  const http=await handle.request({url,headers:{Upgrade:'websocket'}});
  assert.equal(http.status,400);
  assert.equal(await waiting,'HTTP');
  const other=await create(t);
  const declined=other.handle.openWebSocket({url:'http://demo.invalid:8080/api/unknown'});
  other.script.invoke('Sync');
  await assert.rejects(declined,/declined with status 404/);
});

test('forged segments never expose host getters, and disposal releases both pending readers',async t=>{
  const {peer,script}=await socketFixture(t);
  let touched=false;
  await assert.rejects(script.invoke('BadBuffer',{get Array(){touched=true;}}),/Expected a byte array/);
  assert.equal(touched,false);
  const read=script.invoke('Read');
  const reply=peer.receive();
  script.dispose();
  await assert.rejects(reply,/aborted/);
  await assert.rejects(read,/disposed|aborted/i);
  assert.equal(peer.signal.aborted,true);
});

test('disposing a WebSocket acceptor revokes its peer without stopping the shared listener',async t=>{
  let handle;
  const session=await new CSharpInterpreter({virtualHttpListener:value=>{handle=value;}})
    .createSessionAsync(sockets.replace('HttpListener listener =','static HttpListener listener ='));
  t.after(()=>session.dispose());
  const owner=session.create('Service');
  owner.invoke('Start');
  async function connect() {
    const entry=session.create('Service');
    const open=entry.invoke('Open',null);
    const peer=await handle.openWebSocket({url});
    await open;
    return {entry,peer};
  }
  const a=await connect(), b=await connect();
  const scriptRead=assert.rejects(a.entry.invoke('Read'),/disposed|aborted/i);
  const peerRead=assert.rejects(a.peer.receive(),/aborted/i);
  const siblingRead=b.entry.invoke('Read');
  a.entry.dispose();
  assert.equal(a.peer.signal.aborted,true);
  await Promise.all([scriptRead,peerRead]);
  assert.throws(()=>a.peer.send('late'),/closed/);
  await assert.rejects(a.peer.receive(),/closed/);
  a.peer.close();
  assert.equal(handle.signal.aborted,false);
  assert.equal(b.peer.signal.aborted,false);
  b.peer.send('ok');
  assert.equal(await siblingRead,'Text/2/True/ok/Open');
  const c=await connect();
  await c.entry.invoke('Send');
  c.entry.dispose();
  await assert.rejects(c.peer.receive(),/closed/);
  owner.dispose();
  assert.equal(b.peer.signal.aborted,true);
});
