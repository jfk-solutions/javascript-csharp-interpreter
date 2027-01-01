import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';
import {FetchProvider,HttpFileSystemProvider} from '../src/providers/fetch.js';

const origin = 'https://fixtures.invalid';
const request = {url:origin+'/test',method:'GET',headers:{},signal:new AbortController().signal};

test('FetchProvider checks an exact, snapshotted HTTP origin allowlist before dispatch', async ()=>{
  let calls = 0;
  const fetch = async ()=>{ calls++; return new Response('ok'); };
  for (const origins of [undefined,[],origin,['file:///'],['https://a@fixtures.invalid'],[origin+'/test']])
    assert.throws(()=>new FetchProvider({fetch,origins}),TypeError);
  const origins = [origin];
  const client = new FetchProvider({fetch,origins});
  origins.push('https://other.invalid');
  for (const url of ['https://other.invalid','https://fixtures.invalid:8080', 'http://fixtures.invalid',
      'https://fixtures.invalid.example.test','https://user:pw@fixtures.invalid','file:///file','/relative'])
    await assert.rejects(client.request({...request,url}),TypeError);
  await assert.rejects(client.request({...request,method:'TRACE'}),TypeError);
  assert.equal(calls,0);
  assert.equal((await client.request(request)).body,'ok');
});

test('direct httpTransport callback omits credentials and filters headers in both directions', async ()=>{
  const provider = new FetchProvider({origins:[origin],fetch:async (url,options)=>{
    assert.equal(url,request.url);
    assert.equal(options.signal,request.signal);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.cache,'no-store');
    assert.equal(options.method,'POST');
    assert.equal(options.body,'hi');
    assert.deepEqual(Object.fromEntries(options.headers),{accept:'text/plain','content-type':'text/plain'});
    return new Response('Grüße',{status:201,headers:{'Set-Cookie':'private','ETag':'test'}});
  }});
  const send = provider.request;
  const reply = await send({...request,method:'POST',body:'hi',headers:{
    Accept:'text/plain','Content-Type':'text/plain',Cookie:'fake',AUTHORIZATION:'x',Host:'ignored',
    Origin:'unsafe','X-HTTP-Method-Override':'DELETE','Proxy-Authorization':'secret','X-Forwarded-Host':'bad'
  }});
  assert.equal(reply.status,201);
  assert.equal(reply.body,'Grüße');
  assert.equal(reply.headers.etag,'test');
  assert.equal(reply.headers['set-cookie'],undefined);
});

test('rejects redirects, aborts, oversized requests and streamed responses',async ()=>{
  let canceled=false;
  const redirect = new FetchProvider({origins:[origin],fetch:async ()=>Response.redirect(origin+'/next')});
  await assert.rejects(redirect.request(request),/Rejected HTTP response/);
  const provider = new FetchProvider({origins:[origin],fetch:async ()=>new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(1048576)); c.enqueue(new Uint8Array(1)); },
    cancel() { canceled=true; }
  }))});
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(provider.request({...request,signal:ctrl.signal}),{name:'AbortError'});
  await assert.rejects(provider.request({...request,method:'PUT',body:'ü'.repeat(524289)}),/request size limit/);
  await assert.rejects(provider.request(request),/response size limit/);
  assert.equal(canceled,true);
});

test('abort also cancels a pending body read when the transport is already resolved',async ()=>{
  let reading, canceled = false;
  const ready = new Promise(resolve=>{ reading = resolve; });
  const ctrl = new AbortController();
  const files = new HttpFileSystemProvider(origin,['/file'],{
    signal:ctrl.signal,
    fetch:async ()=>new Response(new ReadableStream({
      pull(){ reading(); },
      cancel(){ canceled=true; }
    },{highWaterMark:0}))
  });
  const loading = files.load();
  await ready;
  ctrl.abort();
  await assert.rejects(loading,{name:'AbortError'});
  assert.equal(canceled,true);
});

test('HttpClient can use the callback and cancel pending fetch requests',async ()=>{
  let aborted=false;
  const provider = new FetchProvider({origins:[origin],fetch:async (url,{signal})=>{
    if (url===request.url) return new Response('ok');
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{
      aborted=true;
      reject(signal.reason);
    }));
  }});
  const app = await new CSharpInterpreter({httpTransport:provider.request}).createAsync(`
    using System.Net.Http;
    using System.Threading.Tasks;
    class App {
      async Task<string> Run() {
        using var c = new HttpClient();
        var result = await c.GetStringAsync("https://fixtures.invalid/test");
        var task = c.GetStringAsync("https://fixtures.invalid/wait");
        c.CancelPendingRequests();
        try { return await task; }
        catch (TaskCanceledException) { return result; }
      }
    }`);
  try {
    assert.equal(await app.invoke('Run'),'ok');
    assert.equal(aborted,true);
  } finally {app.dispose();}
});

test('HTTP files preserve exact bytes and path segments under the base directory',async ()=>{
  const urls = [], paths = ['/dir/ä b#1.txt','/payload%20.bin'];
  const files = new HttpFileSystemProvider(origin+'/base',paths,{fetch:async (url,init)=>{
    assert.equal(init.method,'GET');
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    urls.push(url);
    return new Response(Uint8Array.of(0,255,1));
  }});
  paths.push('/extra');
  assert.equal(files.writable,false);
  assert.deepEqual(await files.load(),paths.slice(0,2).map(p=>[p,Uint8Array.of(0,255,1)]));
  assert.deepEqual(urls,[origin+'/base/dir/%C3%A4%20b%231.txt',origin+'/base/payload%2520.bin']);
  await files.commit([]);
  assert.throws(()=>files.validate([{kind:'delete',path:paths[0]}]),/read-only/);
  await assert.rejects(files.commit([{kind:'write',path:paths[0],data:new Uint8Array()}]),/read-only/);
});

test('HTTP files reject unsafe paths and HTTP failures before returning a mount',async ()=>{
  let calls = 0;
  const fetch = async ()=>{calls++;return new Response('missing',{status:404});};
  for (const path of ['//bad.test/a','/../file','/foo/../file','file'])
    assert.throws(()=>new HttpFileSystemProvider(origin,[path],{fetch}),TypeError);
  assert.throws(()=>new HttpFileSystemProvider(origin+'?key=x',['/a'],{fetch}),TypeError);
  assert.equal(calls,0);
  const files = new HttpFileSystemProvider(origin,['/missing'],{fetch});
  await assert.rejects(files.load(),/404/);
  assert.equal((await new FetchProvider({origins:[origin],fetch}).request(request)).status,404);
});
