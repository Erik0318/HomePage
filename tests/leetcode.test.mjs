// Run with node --test tests/leetcode.test.mjs (Node 22+).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { progressApi, questionSlots } from '../leetcode/cloud.js';
import { AccountProgress, localAdditions, readBackup } from '../leetcode/progress.js';

const html = readFileSync(new URL('../leetcode/index.html', import.meta.url), 'utf8');
const sections = JSON.parse(html.match(/const sections = (.*);/)[1]);
const ids = sections.flatMap(section => section.items.map(item => item.id));
const [a,b,c] = ids;
const devices = new AsyncLocalStorage();
Object.defineProperty(globalThis, 'localStorage', {get: () => devices.getStore()});

function device() {
  const map = new Map();
  const storage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key)
  };
  return fn => devices.run(storage, fn);
}

function server() {
  const db = {};
  return {
    offline: false,
    async exchange(user, edits) {
      for (const [id, {done, seed}] of edits) await this.save(user, {[id]:done}, seed);
      return this.load(user);
    },
    async load(user) {
      if (this.offline) throw Error('offline');
      return {...db[user]};
    },
    async save(user, edits, seed) {
      if (this.offline) throw Error('offline');
      const row = db[user] ??= {};
      for (const [id, done] of Object.entries(edits)) {
        if (!seed || !(id in row)) row[id] = done;
      }
    }
  };
}

function open(cloud, owner = 'one', update = () => {}) {
  return new AccountProgress(ids, owner, cloud, update);
}

async function settle(view) {
  for (let i=0; view.running && i<100; i++) await new Promise(r => setImmediate(r));
  assert.equal(view.running, false);
}

test('stable question IDs and old Markdown retain distinct checks even for shared LC numbers', () => {
  assert.equal(new Set(ids).size, ids.length);
  const md = sections.map(s => '## ' + s.n + '. ' + s.name + '\r\n' +
    s.items.map(q => '- [x] ' + q.title + ' · [LaiCode](example)').join('\r\n')).join('\r\n');
  assert.deepEqual(readBackup(md, ids), ids);
  assert.deepEqual(readBackup('## 2. Linked lists\n- [x] Reverse Linked List (iterative) — [LC 206](example)\n' +
    '## 3. Recursion\n- [ ] Reverse Linked List (recursive) — [LC 206](example)', ids), ['2:Reverse Linked List (iterative)']);
  assert.throws(() => readBackup('unrelated text', ids));
});

test('stale devices write only touched questions, legacy merge respects explicit unchecks', async () => {
  const cloud = server(), first = device(), second = device();
  const left = first(() => open(cloud)), right = second(() => open(cloud));
  await first(() => left.sync());
  await second(() => right.sync());
  first(() => left.change({[a]:true, [b]:true}, true));
  await settle(left);
  second(() => right.change({[c]:true}));
  await settle(right);
  await first(() => left.sync());
  assert.deepEqual(left.snapshot(), {[a]:true,[b]:true,[c]:true});
  first(() => left.change({[a]:false}));
  await settle(left);
  second(() => right.change({[a]:true}, true));
  await settle(right);
  assert.equal(right.snapshot()[a], false);
  assert.deepEqual(localAdditions(ids, {[a]:true,[b]:true}, {[a]:false}), [b]);
});

test('offline edits survive reload, are isolated by user and drain on reconnection', async () => {
  const cloud = server();
  await device()(async () => {
    const states = [];
    const one = open(cloud, 'one', s => states.push(s));
    await one.sync();
    cloud.offline = true;
    one.change({[a]:true});
    await settle(one);
    assert.equal(states.at(-1), 'error');
    one.closed = true;
    cloud.offline = false;
    const two = open(cloud, 'two');
    await two.sync();
    assert.deepEqual(two.snapshot(), {});
    const reopened = open(cloud);
    assert.equal(reopened.snapshot()[a], true);
    await reopened.sync();
    assert.equal(reopened.pending.size, 0);
    assert.deepEqual(await cloud.load('one'), {[a]:true});
    assert.deepEqual(await cloud.load('two'), {});
  });
});

test('a slow save cannot swallow a later uncheck or another click', async () => {
  const cloud = server();
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const original = cloud.save;
  cloud.save = async (...args) => {
    started.resolve();
    await resume.promise;
    return original.apply(cloud, args);
  };
  await device()(async () => {
    const view = open(cloud);
    view.change({[a]:true});
    await started.promise;
    view.change({[a]:false,[b]:true});
    resume.resolve();
    await settle(view);
    assert.deepEqual(await cloud.load('one'), {[a]:false,[b]:true});
    assert.equal(view.pending.size, 0);
  });
});

test('a late cloud read never paints the previous account', async () => {
  const cloud = server(), result = Promise.withResolvers(), started = Promise.withResolvers();
  cloud.load = () => { started.resolve(); return result.promise; };
  await device()(async () => {
    const states = [];
    const old = open(cloud, 'one', state => states.push(state));
    const pending = old.sync();
    await started.promise;
    old.closed = true;
    result.resolve({[a]:true});
    await pending;
    assert.deepEqual(states, []);
    assert.deepEqual(old.snapshot(), {});
  });
});

function authMock(t) {
  const users = {one: {username:'First'}, two: {username:'Second'}};
  const writes = [];
  const client = {
    projectUrl: 'https://project.invalid', publishableKey: 'publishable',
    supabase: {auth: {getSession: async () => ({data:{session:{
      access_token: client.owner, user:{id:client.owner}
    }}})}},
    owner: 'one'
  };
  const api = progressApi(client, sections.flatMap(s => s.items));
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, client.projectUrl + '/auth/v1/user');
    assert.equal(init.headers.apikey, client.publishableKey);
    const id = init.headers.Authorization.split(' ')[1];
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body), ['data']);
      assert.ok(Object.keys(body.data).every(key => key.startsWith('lc1_')));
      writes.push(body.data);
      Object.assign(users[id], body.data);
    }
    return Response.json({id, user_metadata: users[id]});
  });
  return {users, client, writes, api};
}

test('all slots round-trip with one write, regardless of display order', async t => {
  const {users, client, writes, api} = authMock(t);
  const all = ids.map((id, i) => [id, {done: i%2 === 0}]);
  const expected = Object.fromEntries(all.map(([id, edit]) => [id, edit.done]));
  assert.deepEqual(await api.exchange('one', all), expected);
  assert.equal(writes.length, 1);
  assert.ok(JSON.stringify(writes[0]).length < 1200);
  assert.equal(users.one.username, 'First');
  const other = progressApi(client, sections.flatMap(s => s.items).reverse());
  assert.deepEqual(await other.exchange('one'), expected);
  assert.deepEqual(await other.exchange('one', [[b, {done:true,seed:true}]]), expected);
  assert.equal(writes.length, 1);
  client.owner = 'two';
  await assert.rejects(api.exchange('one', [[a, {done:false}]]));
  assert.deepEqual(await api.exchange('two'), {});
  assert.deepEqual(users.two, {username:'Second'});
});

test('each edit reads the latest account state and leaves adjacent answers intact', async t => {
  const {api, writes} = authMock(t);
  const slots = questionSlots(sections.flatMap(s => s.items));
  const related = ids.find(id => id !== a && slots.get(id).field === slots.get(a).field);
  await api.exchange('one', [[a,{done:true}]]);
  await api.exchange('one', [[related,{done:true}]]);
  assert.deepEqual(await api.exchange('one'), {[a]:true, [related]:true});
  assert.deepEqual(await api.exchange('one', [[a,{done:false}]]), {[a]:false,[related]:true});
  assert.ok(writes.every(patch => Object.keys(patch).length === 1));
});

test('a rejected write stays pending until the matching account can retry', async t => {
  const {api} = authMock(t);
  const raw = globalThis.fetch;
  let fail = true;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (init.method === 'PUT' && fail) return new Response('', {status: 429});
    return raw(url, init);
  });
  await device()(async () => {
    const view = open(api);
    view.change({[a]:true});
    await settle(view);
    assert.equal(view.pending.size, 1);
    assert.deepEqual(await api.exchange('one'), {});
    fail = false;
    await view.sync();
    assert.equal(view.pending.size, 0);
    assert.deepEqual(await api.exchange('one'), {[a]:true});
  });
});
