// The Cocos glue under node: platform names, the XMLHttpRequest fetch, the
// storage guard, and a native build end to end against a fake server
// through the real JavaScript SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  platformName,
  isMiniGame,
  deviceFrom,
  xhrFetch,
  chooseFetch,
  cocosStorage,
  createRavensight,
} from '../assets/ravensight/ravensight-cocos.ts';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | 'network';
type Seen = { method: string; url: string; headers: Record<string, string>; body: unknown };

/** An XMLHttpRequest that answers from `handler` on the next tick. */
function fakeXhr(handler: (req: Seen) => Reply) {
  const seen: Seen[] = [];
  class FakeXHR {
    method = '';
    url = '';
    headers: Record<string, string> = {};
    status = 0;
    responseText = '';
    timeout = 0;
    replyHeaders: Record<string, string> = {};
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    getResponseHeader(name: string) {
      const key = Object.keys(this.replyHeaders).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? this.replyHeaders[key] : null;
    }
    abort() {
      if (this.onabort) this.onabort();
    }
    send(body: unknown) {
      const req = { method: this.method, url: this.url, headers: this.headers, body };
      seen.push(req);
      setTimeout(() => {
        const reply = handler(req);
        if (reply === 'network') {
          if (this.onerror) this.onerror();
          return;
        }
        this.status = reply.status;
        this.responseText = reply.body === undefined ? '' : JSON.stringify(reply.body);
        this.replyHeaders = reply.headers || {};
        if (this.onload) this.onload();
      }, 0);
    }
  }
  return { FakeXHR, seen };
}

const ORIGIN = { session: 'ses_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', build: '1.0.0', platform: 'android', stamp: 'o1.a.b' };

function server(state: { offline?: boolean; signing?: boolean } = {}) {
  return (req: Seen): Reply => {
    if (state.offline) return 'network';
    if (req.url.includes('/settings')) return { status: 200, body: { trackingEnabled: true } };
    if (req.url.includes('/session')) {
      const body: Record<string, unknown> = { token: 'tok', expiresIn: 3600, origin: ORIGIN };
      if (state.signing) body.signing = { algorithm: 'HMAC-SHA256', version: 1, secret: 's'.repeat(43), serverTime: Math.floor(Date.now() / 1000) };
      return { status: 201, body };
    }
    if (req.url.includes('/track/batch')) {
      const events = JSON.parse(String(req.body)).events;
      return { status: 202, body: { accepted: events.length } };
    }
    return { status: 404, body: {} };
  };
}

function memoryLocalStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function fakeGame() {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    handlers,
    on(type: string, fn: (...args: unknown[]) => void) {
      handlers.set(type, (handlers.get(type) || []).concat(fn));
    },
    off(type: string, fn: (...args: unknown[]) => void) {
      handlers.set(type, (handlers.get(type) || []).filter((f) => f !== fn));
    },
    emit(type: string) {
      for (const fn of handlers.get(type) || []) fn();
    },
  };
}
const Game = { EVENT_HIDE: 'game_on_hide', EVENT_SHOW: 'game_on_show', EVENT_CLOSE: 'game_on_close' };

const settle = () => new Promise((r) => setTimeout(r, 20));
function batchEvents(seen: Seen[]) {
  return seen.filter((r) => r.url.includes('/track/batch')).flatMap((r) => JSON.parse(String(r.body)).events);
}

test('platform names from sys.platform', () => {
  assert.equal(platformName({ platform: 'ANDROID' }), 'android');
  assert.equal(platformName({ platform: 'IOS' }), 'ios');
  assert.equal(platformName({ platform: 'WIN32' }), 'windows');
  assert.equal(platformName({ platform: 'MACOS' }), 'macos');
  assert.equal(platformName({ platform: 'OPENHARMONY' }), 'openharmony');
  assert.equal(platformName({ platform: 'MOBILE_BROWSER', isBrowser: true }), 'web');
  assert.equal(platformName({ platform: 'WECHAT_GAME' }), 'wechat');
  assert.equal(platformName({ platform: 'Some New Host!' }), 'somenewhost');
  assert.equal(platformName({ isBrowser: true }), 'web');
  assert.equal(platformName({}), 'cocos');
  assert.equal(isMiniGame({ platform: 'BYTEDANCE_MINI_GAME' }), true);
  assert.equal(isMiniGame({ platform: 'ANDROID' }), false);
});

test('device fields: the OS version on native, nothing probed on the web, the game wins', () => {
  assert.deepEqual(deviceFrom({ osVersion: ' 14 ' }), { osVersion: '14' });
  assert.equal(deviceFrom({ osVersion: '17.0', isBrowser: true }), undefined);
  assert.equal(deviceFrom({}), undefined);
  assert.deepEqual(deviceFrom({ osVersion: '14' }, { model: 'Pixel 7', osVersion: '14.1' }), { osVersion: '14.1', model: 'Pixel 7' });
});

test('xhrFetch: method, headers and body go out; any status resolves', async () => {
  const { FakeXHR, seen } = fakeXhr(() => ({ status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '7' } }));
  const doFetch = xhrFetch(FakeXHR);
  const res = await doFetch('https://api.test/x', { method: 'POST', headers: { 'X-API-Key': 'k' }, body: '{"a":1}' });
  assert.equal(res.status, 429);
  assert.equal(res.ok, false);
  assert.equal(res.headers.get('retry-after'), '7');
  assert.deepEqual(JSON.parse(await res.text()), { error: 'rate_limited' });
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].headers['X-API-Key'], 'k');
  assert.equal(seen[0].body, '{"a":1}');
});

test('xhrFetch: a network failure rejects, an abort rejects as AbortError', async () => {
  const { FakeXHR } = fakeXhr(() => 'network');
  await assert.rejects(xhrFetch(FakeXHR)('https://api.test/x'), { name: 'TypeError' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(xhrFetch(FakeXHR)('https://api.test/x', { signal: controller.signal }), { name: 'AbortError' });
  const late = new AbortController();
  const pending = xhrFetch(fakeXhr(() => ({ status: 200 })).FakeXHR)('https://api.test/x', { signal: late.signal });
  late.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('chooseFetch: the given fetch, then the global one, then XMLHttpRequest', () => {
  const mine = (() => Promise.resolve()) as unknown as typeof fetch;
  assert.equal(chooseFetch({ sys: {}, fetch: mine }), mine);
  assert.equal(typeof chooseFetch({ sys: {} }), 'function');
  const saved = globalThis.fetch;
  try {
    // @ts-expect-error a native build without fetch
    delete globalThis.fetch;
    const { FakeXHR } = fakeXhr(() => ({ status: 200 }));
    assert.equal(typeof chooseFetch({ sys: {}, XMLHttpRequest: FakeXHR }), 'function');
    assert.equal(chooseFetch({ sys: {} }), null);
  } finally {
    globalThis.fetch = saved;
  }
});

test('cocosStorage guards a storage that throws', () => {
  const broken = {
    getItem() {
      throw new Error('no');
    },
    setItem() {
      throw new Error('full');
    },
  };
  const storage = cocosStorage(broken);
  assert.ok(storage);
  assert.equal(storage.getItem('a'), null);
  storage.setItem('a', 'b');
  storage.removeItem('a');
  assert.equal(cocosStorage(null), null);
  const mem = memoryLocalStorage();
  const wrapped = cocosStorage(mem);
  wrapped?.setItem('k', 'v');
  assert.equal(wrapped?.getItem('k'), 'v');
  wrapped?.setItem('k', '');
  assert.equal(wrapped?.getItem('k'), null, 'an empty string reads as nothing');
});

test('a native build: session as android with the OS version, game_started, events over XMLHttpRequest, signed', async () => {
  const { FakeXHR, seen } = fakeXhr(server({ signing: true }));
  const local = memoryLocalStorage();
  const game = fakeGame();
  const rs = createRavensight(
    { ingestKey: 'gt_pub_test', apiUrl: 'https://api.test', gameVersion: '1.0.0', autoFlushMs: 0, captureErrors: false },
    { sys: { isNative: true, platform: 'ANDROID', osVersion: '14', localStorage: local }, game, Game, fetch: xhrFetch(FakeXHR) as unknown as typeof fetch },
  );
  await settle();
  const session = seen.find((r) => r.url.endsWith('/session'));
  assert.ok(session, 'a session was opened');
  const body = JSON.parse(String(session.body));
  assert.equal(body.platform, 'android');
  assert.deepEqual(body.device, { osVersion: '14' });
  assert.ok([...local.map.keys()].some((k) => k.startsWith('ravensight_device_id')), 'the device id is kept in sys.localStorage');

  rs.client.track('level_start', { level: 'forest_1' });
  game.emit(Game.EVENT_HIDE);
  await settle();
  const events = batchEvents(seen);
  assert.deepEqual(events.map((e: { event: string }) => e.event), ['game_started', 'level_start']);
  const batch = seen.find((r) => r.url.includes('/track/batch'));
  assert.match(String(batch?.headers['X-Ravensight-Signature']), /^v1=[0-9a-f]{64}$/);

  game.emit(Game.EVENT_CLOSE);
  await settle();
  assert.deepEqual(batchEvents(seen).map((e: { event: string }) => e.event).slice(-1), ['game_exited']);
  await rs.dispose();
  assert.equal((game.handlers.get(Game.EVENT_HIDE) || []).length, 0, 'hooks removed');
});

test('offline on native: the queue is kept in sys.localStorage and the next launch sends it with its origin', async () => {
  const state = { offline: false };
  const local = memoryLocalStorage();
  const first = fakeXhr(server(state));
  const sys = { isNative: true, platform: 'IOS', osVersion: '17.2', localStorage: local };
  const rs1 = createRavensight({ ingestKey: 'gt_live_k', apiUrl: 'https://api.test', autoFlushMs: 0, captureErrors: false }, { sys, fetch: xhrFetch(first.FakeXHR) as unknown as typeof fetch });
  await settle();
  await rs1.client.flush();
  state.offline = true;
  rs1.client.track('pickup', { item: 'key' });
  await rs1.client.flush();
  await settle();
  await rs1.dispose().catch(() => undefined);
  const queued = [...local.map.entries()].find(([k]) => k.startsWith('ravensight_queue_'));
  assert.ok(queued, 'the queue was saved');
  const doc = JSON.parse(queued[1]);
  assert.equal(doc.version, 2);
  assert.equal(doc.groups[0].origin.session, ORIGIN.session);

  const NEW = Object.assign({}, ORIGIN, { session: 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
  const second = fakeXhr((req) => {
    if (req.url.includes('/session')) return { status: 201, body: { token: 't2', expiresIn: 3600, origin: NEW } };
    return server()(req);
  });
  const rs2 = createRavensight({ ingestKey: 'gt_live_k', apiUrl: 'https://api.test', autoFlushMs: 0, captureErrors: false }, { sys, fetch: xhrFetch(second.FakeXHR) as unknown as typeof fetch });
  await settle();
  await rs2.client.flush();
  await settle();
  const resent = batchEvents(second.seen).find((e: { event: string }) => e.event === 'pickup');
  assert.ok(resent, 'sent on the next launch');
  assert.equal(resent.origin.stamp, ORIGIN.stamp, 'under its own origin, verbatim');
  await rs2.dispose();
});

test('a web build leaves the page lifecycle and storage to the JavaScript SDK', async () => {
  const { FakeXHR, seen } = fakeXhr(server());
  const local = memoryLocalStorage();
  const game = fakeGame();
  const rs = createRavensight(
    { ingestKey: 'gt_pub_test', apiUrl: 'https://api.test', autoFlushMs: 0, captureErrors: false, fetch: xhrFetch(FakeXHR) },
    { sys: { isBrowser: true, platform: 'DESKTOP_BROWSER', osVersion: '10', localStorage: local }, game, Game },
  );
  await settle();
  assert.equal(rs.platform, 'web');
  assert.equal(local.map.size, 0, 'sys.localStorage is not injected on the web');
  game.emit(Game.EVENT_HIDE);
  game.emit(Game.EVENT_CLOSE);
  await settle();
  assert.equal(batchEvents(seen).some((e: { event: string }) => e.event === 'game_exited'), false, 'no game_exited from the glue on the web');
  const session = JSON.parse(String(seen.find((r) => r.url.endsWith('/session'))?.body));
  assert.notEqual(session.device?.osVersion, '10', 'the glue adds no OS version on the web (the browser SDK probes its own)');
  await rs.dispose();
});

test('without a key the client is inert: no requests, no storage', async () => {
  const { FakeXHR, seen } = fakeXhr(server());
  const local = memoryLocalStorage();
  const rs = createRavensight({ ingestKey: '', optional: true }, { sys: { isNative: true, platform: 'ANDROID', localStorage: local }, fetch: xhrFetch(FakeXHR) as unknown as typeof fetch });
  rs.client.track('x');
  await settle();
  assert.equal(seen.length, 0);
  assert.equal(local.map.size, 0);
  await rs.dispose();
});

test('error queue rules on native: opt-out deletes the queue in sys.localStorage, and no trail is stored', async () => {
  const state = { offline: false };
  const local = memoryLocalStorage();
  const { FakeXHR } = fakeXhr(server(state));
  const rs = createRavensight(
    { ingestKey: 'gt_live_k', apiUrl: 'https://api.test', autoFlushMs: 0, captureErrors: false },
    { sys: { isNative: true, platform: 'ANDROID', localStorage: local }, fetch: xhrFetch(FakeXHR) as unknown as typeof fetch },
  );
  await settle();
  state.offline = true;
  rs.client.track('pickup');
  rs.client.trackError({ severity: 'error', message: 'kept until opt-out' });
  await rs.client.flush();
  await settle();
  const queueKeys = () => [...local.map.keys()].filter((k) => k.startsWith('ravensight_queue_') && local.map.get(k));
  assert.ok(queueKeys().length > 0, 'saved while offline');
  for (const value of local.map.values()) assert.equal(value.includes('rs_trail'), false);
  rs.client.setEnabled(false);
  await settle();
  assert.equal(queueKeys().length, 0, 'opt-out deletes the saved queue');
  await rs.dispose();
});

test('the SDK sends through the XMLHttpRequest it found at start, so a later capture wrapper never sees its own requests', async () => {
  const original = fakeXhr(() => ({ status: 200, body: {} }));
  const wrapper = fakeXhr(() => ({ status: 200, body: {} }));
  const g = globalThis as { fetch?: unknown; XMLHttpRequest?: unknown };
  const savedFetch = g.fetch;
  const savedXhr = g.XMLHttpRequest;
  try {
    delete g.fetch;
    g.XMLHttpRequest = original.FakeXHR;
    const send = chooseFetch({ sys: {} }) as unknown as (url: string) => Promise<unknown>;
    g.XMLHttpRequest = wrapper.FakeXHR; // what an error-capture hook installs later
    await send('https://api.test/x');
    assert.equal(original.seen.length, 1);
    assert.equal(wrapper.seen.length, 0);
  } finally {
    g.fetch = savedFetch;
    if (savedXhr === undefined) delete g.XMLHttpRequest;
    else g.XMLHttpRequest = savedXhr;
  }
});
