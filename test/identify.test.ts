// identify and campaign links through the Cocos glue. The client a game
// calls is the JavaScript SDK's own, so the hashing, the stored identity,
// the answers table and the campaign link rules are that SDK's code. These
// tests prove the glue passes them through: on native and mini game builds
// the identity is kept in the engine's sys.localStorage and POST /identify
// goes over the glue's XMLHttpRequest fetch; on the web the SDK reads
// rs_link from the page address itself.
//
// identify() and setCampaignLink() need the JavaScript SDK 0.12.0 or newer;
// with an older one installed (npm has 0.11.0 today) those tests skip and
// say why. Reading rs_link from the page address needs 0.8.0 or newer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import Ravensight from 'ravensight';
import { createRavensight, xhrFetch, COCOS_SDK_VERSION } from '../assets/ravensight/ravensight-cocos.ts';

const require = createRequire(import.meta.url);
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SDK_VERSION: string = require('ravensight/package.json').version;
const VECTORS = JSON.parse(readFileSync(new URL('./fixtures/identify-vectors.json', import.meta.url), 'utf8'));
const SALT: string = VECTORS.salt;
const SEQ = VECTORS.sequence;
const KEY = 'gt_live_test';
const IDENTITY_KEY = 'ravensight_identity';
const LINK = '64b0000000000000000000a1';

function atLeast(version: string, floor: string): boolean {
  const a = version.split('.').map((n) => parseInt(n, 10) || 0);
  const b = floor.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

const proto = (Ravensight as unknown as { prototype: Record<string, unknown> }).prototype;
const HAS_IDENTIFY = typeof proto.identify === 'function' && typeof proto.resetIdentity === 'function';
const HAS_SET_LINK = typeof proto.setCampaignLink === 'function';
const NEEDS_IDENTIFY = HAS_IDENTIFY ? false : `the installed ravensight ${SDK_VERSION} has no identify(); it needs 0.12.0 or newer`;
const NEEDS_SET_LINK = HAS_SET_LINK ? false : `the installed ravensight ${SDK_VERSION} has no setCampaignLink(); it needs 0.12.0 or newer`;
const NEEDS_RS_LINK = atLeast(SDK_VERSION, '0.8.0') ? false : `the installed ravensight ${SDK_VERSION} does not read rs_link; it needs 0.8.0 or newer`;

/** The 0.12.0 calls, typed here so the tests read the same against an older SDK's typings. */
type Client = {
  identify(accountId: unknown): Promise<void>;
  resetIdentity(): Promise<void>;
  readonly isIdentified: boolean;
  setCampaignLink(linkId: unknown): boolean;
  resetDeviceId(): Promise<string>;
  setEnabled(on: boolean): void;
  track(name: string, data?: Record<string, unknown>): unknown;
  flush(): Promise<unknown>;
  readonly deviceId: string | null;
  readonly sessionToken: string | null;
};

// --- a fake server behind a fake XMLHttpRequest ------------------------------

type Seen = { method: string; url: string; headers: Record<string, string>; body: unknown };
type Answer = { status: number; body: unknown };

function fakeServer(salt: string | null = SALT) {
  const state = {
    salt,
    /** Every POST /session, in order: its body and the token it was answered with (S1, S2, ...). */
    sessions: [] as Array<{ token: string; body: Record<string, unknown> }>,
    /** Every POST /identify: the session token and key it carried and its body text. */
    identifies: [] as Array<{ token: string; key: string; text: string }>,
    /** One shot answers for POST /identify. */
    identifyAnswers: [] as Answer[],
  };
  const reply = (req: Seen): Answer => {
    if (req.url.endsWith('/settings')) return { status: 200, body: { trackingEnabled: true } };
    if (req.url.endsWith('/api/v1/session')) {
      const token = 'S' + (state.sessions.length + 1);
      state.sessions.push({ token, body: JSON.parse(String(req.body)) });
      const answer: Record<string, unknown> = {
        token,
        expiresIn: 3600,
        origin: { session: 'ses_' + String(state.sessions.length).padStart(32, 'a'), build: '1.0.0', platform: 'android', stamp: 'o1.a.b' },
      };
      if (state.salt) answer.identify = { salt: state.salt };
      return { status: 201, body: answer };
    }
    if (req.url.endsWith('/api/v1/identify')) {
      const text = String(req.body);
      state.identifies.push({ token: req.headers['X-Session-Token'], key: req.headers['X-API-Key'], text });
      const forced = state.identifyAnswers.shift();
      if (forced) return forced;
      const hash = JSON.parse(text).accountHash as string;
      return { status: 200, body: { playerId: 'px_' + hash.slice(0, 32), linked: true, verified: false, repeat: false } };
    }
    if (req.url.includes('/track/batch')) return { status: 202, body: { accepted: 1 } };
    return { status: 404, body: { error: 'not_found' } };
  };
  class FakeXHR {
    method = '';
    url = '';
    headers: Record<string, string> = {};
    status = 0;
    responseText = '';
    timeout = 0;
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
    getResponseHeader() {
      return null;
    }
    abort() {
      // Answered already, or never: nothing to stop.
    }
    send(body: unknown) {
      const req = { method: this.method, url: this.url, headers: this.headers, body };
      setTimeout(() => {
        const answer = reply(req);
        this.status = answer.status;
        this.responseText = JSON.stringify(answer.body);
        if (this.onload) this.onload();
      }, 0);
    }
  }
  /** The session label a token was given (S1, S2, ...), in the order they were issued. */
  const sends = (from = 0) =>
    state.identifies.slice(from).map((r) => ({ session: r.token, accountHash: JSON.parse(r.text).accountHash }));
  return { state, FakeXHR, sends };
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

type Server = ReturnType<typeof fakeServer>;
type Local = ReturnType<typeof memoryLocalStorage>;

/** A native (or mini game) launch through the glue: sys.localStorage and the XMLHttpRequest fetch. */
function launch(srv: Server, local: Local, platform = 'ANDROID', extra: Record<string, unknown> = {}) {
  const rs = createRavensight(
    Object.assign({ ingestKey: KEY, apiUrl: 'https://api.test', gameVersion: '1.0.0', autoFlushMs: 0, captureErrors: false }, extra),
    { sys: { isNative: platform !== 'WECHAT_GAME', platform, osVersion: '14', localStorage: local }, fetch: xhrFetch(srv.FakeXHR) as unknown as typeof fetch },
  );
  return { rs, c: rs.client as unknown as Client };
}

function stored(local: Local) {
  const raw = local.getItem(IDENTITY_KEY);
  return raw == null ? null : JSON.parse(raw);
}

async function waitFor(predicate: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** Lets any request already started settle, so "nothing was sent" is a real check. */
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const refused = (reason: string) => (err: { code?: string }) => err instanceof TypeError && err.code === reason;
const hmac = (salt: string, id: string) => createHmac('sha256', Buffer.from(salt, 'utf8')).update(Buffer.from(id, 'utf8')).digest('hex');

// --- always: the fixture and the version ---------------------------------------

test('the identify vectors fixture is the contract file: every accept wire is the HMAC of its id under the salt', () => {
  assert.equal(VECTORS.version, 2);
  for (const v of VECTORS.accept) {
    assert.equal(hmac(SALT, String(v.accountId)), v.wire, v.note);
    assert.equal(v.playerId, 'px_' + v.wire.slice(0, 32), v.note);
  }
  const d = VECTORS.salts_differ;
  assert.equal(hmac(d.salt_a, d.accountId), d.wire_a);
  assert.equal(hmac(d.salt_b, d.accountId), d.wire_b);
});

test('one version everywhere it lives: the glue, package.json, the README and the CHANGELOG', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  assert.equal(COCOS_SDK_VERSION, PKG.version, 'COCOS_SDK_VERSION');
  assert.equal((/^Version (\d+\.\d+\.\d+)\./m.exec(readme) || [])[1], PKG.version, 'the README Version line');
  assert.match((/^## (.+)$/m.exec(changelog) || [])[1] || '', new RegExp('^' + PKG.version.replace(/\./g, '\\.') + ' - \\d{4}-\\d{2}-\\d{2}$'), 'the newest CHANGELOG entry');
});

test('the client the glue hands out is the SDK\'s own, so identify and setCampaignLink are not wrapped', { skip: NEEDS_IDENTIFY || NEEDS_SET_LINK }, async () => {
  const srv = fakeServer();
  const { rs, c } = launch(srv, memoryLocalStorage());
  assert.ok(rs.client instanceof Ravensight);
  for (const name of ['identify', 'resetIdentity', 'setCampaignLink'] as const) assert.equal(c[name], proto[name], name);
  await rs.dispose();
});

// --- identify on a native build --------------------------------------------------

test('every accept vector goes over XMLHttpRequest as exactly { accountHash }, with the key and session token, and is kept in sys.localStorage', { skip: NEEDS_IDENTIFY }, async () => {
  for (const vector of VECTORS.accept) {
    const srv = fakeServer();
    const local = memoryLocalStorage();
    const { rs, c } = launch(srv, local);
    await waitFor(() => srv.state.sessions.length === 1);
    await c.identify(vector.accountId);
    await waitFor(() => srv.state.identifies.length === 1);
    const sent = srv.state.identifies[0];
    assert.equal(sent.text, JSON.stringify({ accountHash: vector.wire }), vector.note);
    assert.equal(sent.key, KEY);
    assert.equal(sent.token, 'S1');
    assert.deepEqual(stored(local), { salt: SALT, accountHash: vector.wire }, vector.note);
    if (typeof vector.accountId === 'string' && vector.accountId.length > 3) {
      for (const value of local.map.values()) assert.equal(value.includes(vector.accountId), false, 'the raw id is never stored');
    }
    await rs.dispose();
  }
});

test('salts_differ: one account under two salts gives the two wires', { skip: NEEDS_IDENTIFY }, async () => {
  const d = VECTORS.salts_differ;
  for (const [salt, wire] of [[d.salt_a, d.wire_a], [d.salt_b, d.wire_b]]) {
    const srv = fakeServer(salt);
    const { rs, c } = launch(srv, memoryLocalStorage());
    await c.identify(d.accountId);
    await waitFor(() => srv.state.identifies.length === 1);
    assert.equal(srv.sends()[0].accountHash, wire);
    await rs.dispose();
  }
});

test('every refuse vector is refused: nothing sent, nothing stored, the device id kept', { skip: NEEDS_IDENTIFY }, async () => {
  for (const vector of VECTORS.refuse) {
    const srv = fakeServer();
    const local = memoryLocalStorage();
    const { rs, c } = launch(srv, local);
    await waitFor(() => srv.state.sessions.length === 1);
    const device = c.deviceId;
    await assert.rejects(c.identify(vector.accountId), refused(vector.reason), vector.note);
    await settle(20);
    assert.equal(srv.state.identifies.length, 0, vector.note);
    assert.equal(local.getItem(IDENTITY_KEY), null, vector.note);
    assert.equal(c.deviceId, device, vector.note);
    assert.equal(c.isIdentified, false);
    await rs.dispose();
  }
});

test('the contract sequence holds through the glue: relaunches read and write sys.localStorage', { skip: NEEDS_IDENTIFY }, async () => {
  const srv = fakeServer();
  const local = memoryLocalStorage();
  let run = launch(srv, local);
  let from = 0;
  let device: string | null = null;
  const begin = () => {
    from = srv.state.identifies.length;
    device = run.c.deviceId;
  };
  const check = (i: number) => {
    const { step, expect } = SEQ[i];
    assert.deepEqual(srv.sends(from), expect.sends, step);
    if ('stored' in expect) assert.deepEqual(stored(local), expect.stored, step);
    if (expect.device_changed !== undefined) assert.equal(run.c.deviceId !== device, expect.device_changed, step);
  };

  // 0: identify("u1") before any session opens: held in memory only.
  begin();
  await run.c.identify('u1');
  check(0);
  assert.equal(run.c.isIdentified, SEQ[0].expect.held_in_memory);
  assert.equal(srv.state.sessions.length, 0, 'no session yet');

  // 1: S1 answers with the salt: hashed, kept in sys.localStorage, sent.
  await waitFor(() => srv.state.identifies.length === 1);
  await settle(20);
  check(1);
  for (const value of local.map.values()) assert.equal(value.includes('"u1"'), false, 'the raw id is never stored');

  // 2: the same account again in S1.
  begin();
  await run.c.identify('u1');
  await settle();
  check(2);
  await run.rs.dispose();

  // 3: relaunch over the same sys.localStorage: S2 sends the stored hash.
  run = launch(srv, local);
  begin();
  assert.equal(run.c.isIdentified, true, 'read back from sys.localStorage');
  await waitFor(() => srv.state.identifies.length === from + 1);
  await settle(20);
  check(3);

  // 4: an email is refused.
  begin();
  await assert.rejects(run.c.identify('player@example.com'), refused(SEQ[4].expect.refused));
  await settle();
  check(4);

  // 5: another account: a fresh device id, session S3.
  begin();
  await run.c.identify('u2');
  await waitFor(() => srv.state.identifies.length === from + 1);
  await settle(20);
  check(5);
  assert.equal(run.c.sessionToken, SEQ[5].expect.new_session);
  assert.equal(srv.state.sessions[2].body.deviceId, run.c.deviceId);

  // 6: resetIdentity(): a fresh device id, kept in sys.localStorage; its session is S4.
  begin();
  await run.c.resetIdentity();
  run.c.track('tick');
  await run.c.flush();
  await settle();
  check(6);
  assert.equal(run.c.sessionToken, SEQ[6].expect.new_session);
  assert.equal(run.c.isIdentified, false);
  assert.equal(local.getItem('ravensight_device_id'), run.c.deviceId);

  // 7: resetIdentity() again with nothing stored: nothing changes.
  begin();
  await run.c.resetIdentity();
  await settle();
  check(7);

  // 8: identify("u3") answered 429 needs_funds: kept, and never retried in a loop.
  begin();
  srv.state.identifyAnswers.push({ status: 429, body: { error: 'quota_exceeded', reason: 'needs_funds' } });
  await run.c.identify('u3');
  await waitFor(() => srv.state.identifies.length === from + 1);
  await settle(20);
  check(8);
  await run.c.identify('u3');
  run.c.track('tick');
  await run.c.flush();
  await settle();
  assert.equal(srv.state.identifies.length, from + 1, 'never in a loop');
  await run.rs.dispose();

  // 9: relaunch; S5 answers another game's salt: the stored identity is deleted, never sent.
  srv.state.salt = VECTORS.salts_differ.salt_b;
  run = launch(srv, local);
  begin();
  await waitFor(() => srv.state.sessions.length === 5);
  await settle();
  check(9);
  assert.equal(run.c.isIdentified, false);
  await run.rs.dispose();

  // 10: relaunch; identify("u4") and the session answer has no identify.salt.
  srv.state.salt = null;
  run = launch(srv, local);
  begin();
  await run.c.identify('u4');
  await waitFor(() => srv.state.sessions.length === 6);
  await settle();
  check(10);
  assert.equal(run.c.isIdentified, false, 'the held id is dropped');
  await run.c.identify('u4');
  await settle();
  check(10);

  // 11: opt out.
  begin();
  run.c.setEnabled(false);
  await settle();
  check(11);
  await run.rs.dispose();
});

test('the player\'s opt-out deletes the stored identity from sys.localStorage', { skip: NEEDS_IDENTIFY }, async () => {
  const srv = fakeServer();
  const local = memoryLocalStorage();
  const { rs, c } = launch(srv, local);
  await c.identify('u1');
  await waitFor(() => srv.state.identifies.length === 1);
  assert.ok(stored(local));
  c.setEnabled(false);
  await settle(20);
  assert.equal(local.getItem(IDENTITY_KEY), null);
  await rs.dispose();
});

test('without a key identify is held in memory: nothing sent, nothing stored', { skip: NEEDS_IDENTIFY }, async () => {
  const srv = fakeServer();
  const local = memoryLocalStorage();
  const { rs, c } = launch(srv, local, 'ANDROID', { ingestKey: '', optional: true });
  await c.identify('u1');
  await settle();
  assert.equal(srv.state.sessions.length + srv.state.identifies.length, 0);
  assert.equal(local.map.size, 0);
  await rs.dispose();
});

// --- campaign links ----------------------------------------------------------------

/** A page for the web build: window and document as the JavaScript SDK reads them. */
function withPage(search: string) {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: Object.getOwnPropertyDescriptor(g, 'window'), document: Object.getOwnPropertyDescriptor(g, 'document') };
  const quiet = { addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(g, 'window', { value: Object.assign({ location: { search } }, quiet), configurable: true, writable: true });
  Object.defineProperty(g, 'document', {
    value: Object.assign({ visibilityState: 'visible', createElement: () => ({ getContext: () => null }) }, quiet),
    configurable: true,
    writable: true,
  });
  return () => {
    for (const k of ['window', 'document'] as const) {
      if (saved[k]) Object.defineProperty(g, k, saved[k] as PropertyDescriptor);
      else delete g[k];
    }
  };
}

test('web build: rs_link on the page address goes, lowercased, as campaignLink on the first session only', { skip: NEEDS_RS_LINK }, async (t) => {
  t.after(withPage('?lang=en&rs_link=' + LINK.toUpperCase()));
  const srv = fakeServer();
  const local = memoryLocalStorage();
  const rs = createRavensight(
    { ingestKey: KEY, apiUrl: 'https://api.test', autoFlushMs: 0, captureErrors: false, fetch: xhrFetch(srv.FakeXHR) },
    { sys: { isBrowser: true, platform: 'DESKTOP_BROWSER', localStorage: local } },
  );
  const c = rs.client as unknown as Client;
  await waitFor(() => srv.state.sessions.length === 1);
  assert.equal(rs.platform, 'web');
  assert.equal(srv.state.sessions[0].body.campaignLink, LINK);
  await c.resetDeviceId();
  c.track('tick');
  await c.flush();
  await waitFor(() => srv.state.sessions.length === 2);
  assert.equal(srv.state.sessions[1].body.campaignLink, undefined, 'once');
  for (const value of local.map.values()) assert.equal(value.toLowerCase().includes(LINK), false, 'never stored');
  await rs.dispose();
});

for (const platform of ['ANDROID', 'WECHAT_GAME']) {
  test(`${platform}: setCampaignLink(id) goes, lowercased, on the next session through the glue's fetch, once, and is never stored`, { skip: NEEDS_SET_LINK }, async () => {
    const srv = fakeServer();
    const local = memoryLocalStorage();
    const { rs, c } = launch(srv, local, platform);
    for (const bad of ['abc', ' ' + LINK, LINK + ' ', 'g'.repeat(24), LINK + '0', null, 12345]) {
      assert.equal(c.setCampaignLink(bad), false, String(bad));
    }
    // The usual case: from a deep link handler, before the first session.
    assert.equal(c.setCampaignLink(LINK.toUpperCase()), true);
    await waitFor(() => srv.state.sessions.length === 1);
    assert.equal(srv.state.sessions[0].body.campaignLink, LINK);

    // A link learned later goes with the next session the client opens.
    const later = 'abcdef0123456789abcdef01';
    assert.equal(c.setCampaignLink(later), true);
    await c.resetDeviceId();
    c.track('tick');
    await c.flush();
    await waitFor(() => srv.state.sessions.length === 2);
    assert.equal(srv.state.sessions[1].body.campaignLink, later);
    await c.resetDeviceId();
    c.track('tick');
    await c.flush();
    await waitFor(() => srv.state.sessions.length === 3);
    assert.equal(srv.state.sessions[2].body.campaignLink, undefined, 'once');
    for (const value of local.map.values()) {
      assert.equal(value.toLowerCase().includes(LINK) || value.includes(later), false, 'never stored');
    }
    await rs.dispose();
  });
}

test('native with opt-in consent: the link waits for the yes and goes with the first session after it', { skip: NEEDS_SET_LINK }, async () => {
  const srv = fakeServer();
  const local = memoryLocalStorage();
  const { rs, c } = launch(srv, local, 'ANDROID', { consent: 'opt_in' });
  assert.equal(c.setCampaignLink(LINK), true);
  await settle();
  assert.equal(srv.state.sessions.length, 0, 'nothing before the yes');
  c.setEnabled(true);
  await waitFor(() => srv.state.sessions.length === 1);
  assert.equal(srv.state.sessions[0].body.campaignLink, LINK, 'the first session after the yes');
  await rs.dispose();
});
