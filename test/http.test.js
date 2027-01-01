import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function create(methods, httpTransport) {
  return new CSharpInterpreter({ httpTransport }).createAsync(`
    using System;
    using System.Net.Http;
    using System.Text;
    using System.Threading.Tasks;
    class Client {
      HttpClient client = new HttpClient();
      ${methods}
    }`);
}

test('HTTP is unavailable unless the interpreter receives an explicit transport', async () => {
  const instance = await create(`
    async Task<string> Run() {
      try { return await client.GetStringAsync("https://unit.invalid/"); }
      catch (PlatformNotSupportedException) { return "offline"; }
    }`);
  assert.equal(await instance.invoke('Run'), 'offline');
  assert.throws(() => new CSharpInterpreter({ httpTransport: true }), TypeError);
});

test('HTTP uses a frozen request snapshot and copies only supported response data', async () => {
  let request;
  const instance = await create(`
    async Task<string> Send() {
      client.BaseAddress = new Uri("https://unit.invalid/api/");
      client.DefaultRequestHeaders.Add("X-Name", "demo");
      using var body = new StringContent("hello", Encoding.UTF8, "text/plain");
      using var response = await client.PostAsync("say?q=1#fragment", body);
      client.DefaultRequestHeaders.Clear();
      response.EnsureSuccessStatusCode();
      var value = await response.Content.ReadAsStringAsync();
      return response.StatusCode + ":" + value + ":" +
        response.Headers.Contains("x-reply") + ":" + response.Content.Headers.Contains("Content-Type");
    }`, async input => {
    request = input;
    return { status: 201, body: 'ok', headers: { 'X-Reply': 'yes', 'Content-Type': 'text/plain' } };
  });
  assert.equal(await instance.invoke('Send'), 'Created:ok:True:True');
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://unit.invalid/api/say?q=1');
  assert.equal(request.body, 'hello');
  assert.deepEqual({ ...request.headers }, { 'X-Name': 'demo', 'Content-Type': 'text/plain; charset=utf-8' });
  assert.ok(request.signal instanceof AbortSignal);
  assert.ok(Object.isFrozen(request) && Object.isFrozen(request.headers));
});

test('GetAsync preserves error responses and GetStringAsync requires a successful status', async () => {
  const instance = await create(`
    async Task<int> Status() {
      using var response = await client.GetAsync(new Uri("https://unit.invalid/"));
      if (response.IsSuccessStatusCode) return -1;
      try { response.EnsureSuccessStatusCode(); }
      catch (HttpRequestException) { return (int)response.StatusCode; }
      return -2;
    }
    async Task<string> Body() {
      try { return await client.GetStringAsync("https://unit.invalid/"); }
      catch (Exception e) { return e.Message; }
    }`, () => ({ status: 404, body: 'hidden' }));
  assert.equal(await instance.invoke('Status'), 404);
  assert.equal(await instance.invoke('Body'), 'HTTP status 404.');
});

test('transport errors, malformed replies, getters and oversized bodies stay behind the task boundary', async () => {
  let reads = 0;
  const replies = [
    () => { throw new Error('host secret'); },
    () => Promise.reject(new Error('host secret')),
    () => ({ status: 0 }),
    () => ({ status: 200, get body() { reads++; return 'secret'; } }),
    () => ({ status: 200, headers: { get field() { reads++; return 'secret'; } } }),
    () => ({ status: 200, body: 'x'.repeat(1048577) }),
    () => ({ status: 200, body: 'success' })
  ];
  const instance = await create(`
    async Task<string> Run() {
      try { return await client.GetStringAsync("https://unit.invalid/"); }
      catch (HttpRequestException e) { return e.Message; }
    }`, () => replies.shift()());
  for (let i = 0; i < 6; i++)
    assert.equal(await instance.invoke('Run'), 'The HTTP request failed.');
  assert.equal(await instance.invoke('Run'), 'success');
  assert.equal(reads, 0);
});

test('invalid schemes, credentials, malformed headers and disposed content never reach the host', async () => {
  let calls = 0;
  const instance = await create(`
    async Task Request(string url) { await client.GetAsync(url); }
    void Header(string value) => client.DefaultRequestHeaders.Add("X-Test", value);
    async Task Released() {
      var content = new StringContent("body");
      content.Dispose();
      await client.PutAsync("https://unit.invalid/", content);
    }`, () => { calls++; return { status: 200 }; });
  for (const url of ['relative', 'file:///path', 'https://name:password@unit.invalid/'])
    await assert.rejects(instance.invoke('Request', url), /URI|URL/);
  assert.throws(() => instance.invoke('Header', 'one\r\ntwo'), /header/);
  await assert.rejects(instance.invoke('Released'), /disposed/);
  assert.equal(calls, 0);
});

test('client cancellation and interpreter disposal abort even a non-cooperating transport', async () => {
  const signals = [];
  const instance = await create(`
    async Task<string> Run() {
      try { return await client.GetStringAsync("https://unit.invalid/"); }
      catch (TaskCanceledException) { return "canceled"; }
    }
    void Cancel() => client.CancelPendingRequests();
    void Close() => client.Dispose();
    void Reset() => client = new HttpClient();
    `, request => {
    signals.push(request.signal);
    return new Promise(() => {});
  });
  for (const method of ['Cancel', 'Close']) {
    const pending = instance.invoke('Run');
    instance.invoke(method);
    assert.equal(await pending, 'canceled');
    assert.equal(signals.at(-1).aborted, true);
  }
  await assert.rejects(instance.invoke('Run'), /disposed/);
  instance.invoke('Reset');
  const pending = instance.invoke('Run');
  instance.dispose();
  assert.equal(signals.at(-1).aborted, true);
  await assert.rejects(pending, /disposed/);
});

test('outstanding HTTP request limit is shared across clients and released by cancellation', async () => {
  const signals = [];
  const instance = await create(`
    void Start() { client.GetAsync("https://unit.invalid/"); }
    void Other() { new HttpClient().GetAsync("https://unit.invalid/"); }
    void Cancel() { client.CancelPendingRequests(); }`, request => {
    signals.push(request.signal);
    return new Promise(() => {});
  });
  for (let i = 0; i < 32; i++) instance.invoke('Start');
  assert.throws(() => instance.invoke('Other'), /request limit/);
  assert.equal(signals.length, 32);
  instance.invoke('Cancel');
  assert.ok(signals.every(signal => signal.aborted));
  instance.invoke('Other');
  assert.equal(signals.length, 33);
  instance.dispose();
});

test('script-created responses own their assigned HttpContent and release it on disposal', async () => {
  const instance = await create(`
    async Task<string> Run() {
      HttpContent body = new StringContent("sample");
      var response = new HttpResponseMessage();
      response.Content = body;
      var result = await response.Content.ReadAsStringAsync();
      response.Dispose();
      try { await body.ReadAsStringAsync(); }
      catch (ObjectDisposedException) { return result; }
      return "still readable";
    }`);
  assert.equal(await instance.invoke('Run'), 'sample');
});

async function sharedClients(t) {
  const calls = [];
  const session = await new CSharpInterpreter({
    httpTransport({ signal }) {
      return new Promise((resolve, reject) => calls.push({ signal, resolve, reject }));
    }
  }).createSessionAsync(`
    using System.Net.Http;
    using System.Threading.Tasks;
    class Client {
      static HttpClient shared;
      HttpClient client = new HttpClient();
      public void Publish() => shared = client;
      public void Start() { shared.GetAsync("https://unit.invalid/"); }
      public async Task<string> Read(bool useShared) {
        try { return await (useShared ? shared : client).GetStringAsync("https://unit.invalid/"); }
        catch (TaskCanceledException) { return "canceled"; }
      }
    }`);
  t.after(() => session.dispose());
  const owner = session.create('Client'), caller = session.create('Client');
  owner.invoke('Publish');
  return { owner, caller, calls };
}

test('HTTP client owner disposal cancels sibling requests on that client and ignores late replies', async t => {
  const { owner, caller, calls } = await sharedClients(t);
  const shared = caller.invoke('Read', true), own = caller.invoke('Read', false);
  owner.dispose();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].signal.aborted, false);
  assert.equal(await shared, 'canceled');
  await assert.rejects(caller.invoke('Read', true), /disposed/);
  assert.equal(calls.length, 2);
  let inspected = false;
  calls[0].resolve(new Proxy({}, { getOwnPropertyDescriptor() { inspected = true; } }));
  calls[1].resolve({ status: 200, body: 'ok' });
  assert.equal(await own, 'ok');
  assert.equal(inspected, false);
  caller.dispose();
  assert.equal(calls[1].signal.aborted, false);
});

test('disposing a borrower releases its HTTP slots without canceling the owner or its client', async t => {
  const { owner, caller, calls } = await sharedClients(t);
  const own = owner.invoke('Read', true), borrowed = caller.invoke('Read', true);
  for (let i = 0; i < 30; i++) caller.invoke('Start');
  assert.throws(() => owner.invoke('Start'), /request limit/);
  caller.dispose();
  assert.equal(calls[0].signal.aborted, false);
  assert.ok(calls.slice(1).every(call => call.signal.aborted));
  await assert.rejects(borrowed, /disposed/);
  for (const call of calls.slice(1)) call.reject(new Error('late'));
  const next = owner.invoke('Read', true);
  calls[0].resolve({ status: 200, body: 'original' });
  calls.at(-1).resolve({ status: 200, body: 'next' });
  assert.equal(await own, 'original');
  assert.equal(await next, 'next');
});
