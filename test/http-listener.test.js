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
