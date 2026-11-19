// Ravensight for Cocos Creator: the glue between the engine and the
// Ravensight JavaScript SDK (the `ravensight` npm package).
//
// Everything about delivery, the saved queue, signing, sessions, error
// capture, ads, attribution, experiments, identify (the salted account
// hash, kept beside the device id) and campaign links (the page's rs_link
// on the web, setCampaignLink elsewhere) is the JavaScript SDK's own code;
// this file only gives it what a Cocos build has:
//
//   * a fetch over the engine's XMLHttpRequest where a native build has no
//     fetch,
//   * the engine's sys.localStorage as the SDK's storage on native builds,
//   * a platform name and the OS version from `sys`,
//   * game_started and game_exited on native builds, where there is no page
//     to hide, and a flush when the game goes to the background.
//
// It imports nothing from 'cc': the engine objects are passed in, so the
// same code runs under node in the tests. RavensightComponent.ts is the
// engine-facing part.
//
// MIT licensed, part of ravensight-cocos.

import Ravensight from 'ravensight';

export const COCOS_SDK_VERSION = '0.2.0';

/** The parts of `cc.sys` this file reads. */
export interface CocosSys {
  isBrowser?: boolean;
  isNative?: boolean;
  isMobile?: boolean;
  platform?: string | number;
  os?: string;
  osVersion?: string;
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void } | null;
}

/** The parts of `cc.game` and `cc.Game` this file uses. */
export interface CocosGame {
  on(type: string, callback: (...args: unknown[]) => void, target?: unknown): unknown;
  off(type: string, callback: (...args: unknown[]) => void, target?: unknown): unknown;
}
export interface CocosGameEvents {
  EVENT_HIDE: string;
  EVENT_SHOW: string;
  /** Present in recent engine versions; the game is closing. */
  EVENT_CLOSE?: string;
}

export interface CocosEnv {
  sys: CocosSys;
  game?: CocosGame | null;
  Game?: CocosGameEvents | null;
  /** Defaults to the global fetch, then a fetch over XMLHttpRequest. */
  fetch?: typeof fetch;
  XMLHttpRequest?: unknown;
}

export interface RavensightCocosOptions {
  ingestKey?: string | null;
  gameVersion?: string;
  apiUrl?: string;
  consent?: 'opt_out' | 'opt_in';
  distribution?: string | null;
  captureErrors?: boolean;
  debug?: boolean;
  optional?: boolean;
  persistQueue?: boolean;
  maxQueueSize?: number;
  device?: { model?: string; osVersion?: string; gpu?: string };
  /** Anything else the JavaScript SDK takes, passed through unchanged. */
  [key: string]: unknown;
}

// --- platform and device --------------------------------------------------

/**
 * `sys.platform` as the session's platform name. Cocos 3.x reports names
 * such as ANDROID, IOS, WIN32, MACOS, LINUX, OHOS, OPENHARMONY,
 * MOBILE_BROWSER, DESKTOP_BROWSER and the mini game hosts (WECHAT_GAME,
 * BYTEDANCE_MINI_GAME, ...). Unknown names are lower-cased.
 */
export function platformName(sys: CocosSys): string {
  const raw = sys && sys.platform != null ? String(sys.platform) : '';
  const name = raw.toUpperCase();
  const table: Record<string, string> = {
    ANDROID: 'android',
    IOS: 'ios',
    WIN32: 'windows',
    WINDOWS: 'windows',
    MACOS: 'macos',
    LINUX: 'linux',
    OHOS: 'openharmony',
    OPENHARMONY: 'openharmony',
    MOBILE_BROWSER: 'web',
    DESKTOP_BROWSER: 'web',
    EDITOR_PAGE: 'web',
    EDITOR_CORE: 'web',
    WECHAT_GAME: 'wechat',
    WECHAT_MINI_PROGRAM: 'wechat',
    BAIDU_MINI_GAME: 'baidu',
    XIAOMI_QUICK_GAME: 'xiaomi',
    ALIPAY_MINI_GAME: 'alipay',
    TAOBAO_CREATIVE_APP: 'taobao',
    TAOBAO_MINI_GAME: 'taobao',
    BYTEDANCE_MINI_GAME: 'bytedance',
    OPPO_MINI_GAME: 'oppo',
    VIVO_MINI_GAME: 'vivo',
    HUAWEI_QUICK_GAME: 'huawei',
    COCOSPLAY: 'cocosplay',
    LINKSURE_MINI_GAME: 'linksure',
    QTT_MINI_GAME: 'qtt',
  };
  if (table[name]) return table[name];
  if (sys && sys.isBrowser) return 'web';
  const fallback = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return fallback || 'cocos';
}

/** Mini game hosts: their own adapters provide XMLHttpRequest and storage. */
export function isMiniGame(sys: CocosSys): boolean {
  return !['android', 'ios', 'windows', 'macos', 'linux', 'openharmony', 'web', 'cocos'].includes(platformName(sys));
}

/**
 * The session's device object from what `sys` says without a prompt: the
 * OS version only. Cocos exposes no device model or GPU name to scripts;
 * on the web the JavaScript SDK reads the GPU itself where the browser
 * allows it. A game's own values win.
 */
export function deviceFrom(sys: CocosSys, own?: RavensightCocosOptions['device']): { model?: string; osVersion?: string; gpu?: string } | undefined {
  const device: { model?: string; osVersion?: string; gpu?: string } = {};
  const version = sys && typeof sys.osVersion === 'string' ? sys.osVersion.trim() : '';
  if (version && !(sys && sys.isBrowser)) device.osVersion = version;
  if (own) {
    for (const key of ['model', 'osVersion', 'gpu'] as const) {
      if (typeof own[key] === 'string' && own[key]) device[key] = own[key];
    }
  }
  return Object.keys(device).length > 0 ? device : undefined;
}

// --- transport -------------------------------------------------------------

interface XhrLike {
  open(method: string, url: string, async: boolean): void;
  setRequestHeader(name: string, value: string): void;
  getResponseHeader(name: string): string | null;
  send(body?: unknown): void;
  abort(): void;
  status: number;
  responseText: string;
  timeout: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
}

/** The answer the JavaScript SDK reads: status, ok, headers.get and text. */
export interface XhrResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/**
 * A fetch over XMLHttpRequest for native and mini game builds. It carries a
 * method, headers, a string or byte body and an AbortSignal, which is all the
 * JavaScript SDK sends. A network failure, a timeout or an abort rejects, as
 * fetch does; any HTTP status resolves.
 */
export function xhrFetch(XHR: new () => unknown, timeoutMs = 15000): (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal | null }) => Promise<XhrResponse> {
  return (url, init = {}) =>
    new Promise<XhrResponse>((resolve, reject) => {
      const xhr = new XHR() as XhrLike;
      let settled = false;
      const fail = (message: string, name = 'TypeError') => {
        if (settled) return;
        settled = true;
        const err = new Error(message);
        err.name = name;
        reject(err);
      };
      const signal = init.signal;
      if (signal && signal.aborted) {
        fail('The operation was aborted.', 'AbortError');
        return;
      }
      xhr.open(init.method || 'GET', url, true);
      xhr.timeout = timeoutMs;
      for (const [name, value] of Object.entries(init.headers || {})) xhr.setRequestHeader(name, String(value));
      xhr.onload = () => {
        if (settled) return;
        settled = true;
        const status = Number(xhr.status) || 0;
        const text = typeof xhr.responseText === 'string' ? xhr.responseText : '';
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers: { get: (name: string) => xhr.getResponseHeader(name) },
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      };
      xhr.onerror = () => fail('Network request failed');
      xhr.ontimeout = () => fail('Network request timed out');
      xhr.onabort = () => fail('The operation was aborted.', 'AbortError');
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => {
          try {
            xhr.abort();
          } catch (_err) {
            // Already finished.
          }
          fail('The operation was aborted.', 'AbortError');
        });
      }
      xhr.send(init.body === undefined ? null : init.body);
    });
}

/** The fetch for this build: the global one where it exists, else XMLHttpRequest. */
export function chooseFetch(env: CocosEnv): ((...args: never[]) => unknown) | null {
  if (typeof env.fetch === 'function') return env.fetch;
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  const XHR = (env.XMLHttpRequest || (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest) as (new () => unknown) | undefined;
  if (typeof XHR === 'function') return xhrFetch(XHR) as unknown as (...args: never[]) => unknown;
  return null;
}

// --- storage ---------------------------------------------------------------

/**
 * `sys.localStorage` as the SDK's storage, where a native or mini game build
 * has one. Every call is guarded: a storage that throws reads as empty and
 * writes nothing, so the SDK falls back to memory instead of failing.
 */
export function cocosStorage(local: CocosSys['localStorage']): { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } | null {
  if (!local || typeof local.getItem !== 'function' || typeof local.setItem !== 'function') return null;
  return {
    getItem(key) {
      try {
        const value = local.getItem(key);
        return value == null || value === '' ? null : String(value);
      } catch (_err) {
        return null;
      }
    },
    setItem(key, value) {
      try {
        local.setItem(key, value);
      } catch (_err) {
        // Full or unavailable: the queue stays in memory this run.
      }
    },
    removeItem(key) {
      try {
        if (typeof local.removeItem === 'function') local.removeItem(key);
        else local.setItem(key, '');
      } catch (_err) {
        // Nothing to remove.
      }
    },
  };
}

// --- the client --------------------------------------------------------------

export interface RavensightCocos {
  /**
   * The JavaScript SDK client: track, trackError, trackAd, getConfig and the
   * rest, and with `ravensight` 0.12.0 or newer identify, resetIdentity,
   * isIdentified and setCampaignLink.
   */
  client: InstanceType<typeof Ravensight>;
  platform: string;
  /** Stops the engine hooks and disposes the client (flushing first). */
  dispose(): Promise<unknown>;
}

/**
 * Creates and starts the client for this build. On the web the JavaScript
 * SDK runs as in any page (its own page hide, storage and automatic
 * events). On native and mini game builds this file supplies the transport,
 * the storage, game_started at start, a flush on EVENT_HIDE, and
 * game_exited on EVENT_CLOSE where the engine has it.
 */
export function createRavensight(options: RavensightCocosOptions, env: CocosEnv): RavensightCocos {
  const sys = env.sys || {};
  const web = Boolean(sys.isBrowser) && !isMiniGame(sys);
  const platform = platformName(sys);
  const opts: Record<string, unknown> = Object.assign({}, options);
  opts.platform = typeof options.platform === 'string' ? options.platform : platform;
  const device = deviceFrom(sys, options.device);
  if (device) opts.device = device;
  if (!web) {
    const chosen = chooseFetch(env);
    if (chosen && opts.fetch === undefined) opts.fetch = chosen;
    const storage = cocosStorage(sys.localStorage);
    if (storage && opts.storage === undefined) opts.storage = storage;
    // No page to hide: game_started and game_exited come from this file.
    opts.autoEvents = false;
  }

  const client = new Ravensight(opts as ConstructorParameters<typeof Ravensight>[0]);
  const ownEvents = !web && options.autoEvents !== false;
  let exited = false;

  const onHide = () => {
    if (!web) void client.flush();
  };
  const onClose = () => {
    if (exited || !ownEvents) return;
    exited = true;
    client.track('game_exited');
    void client.flush();
  };
  const game = env.game;
  const Game = env.Game;
  if (game && Game) {
    game.on(Game.EVENT_HIDE, onHide);
    if (Game.EVENT_CLOSE) game.on(Game.EVENT_CLOSE, onClose);
  }

  if (ownEvents && client.isEnabled()) client.track('game_started');
  void client.init();

  return {
    client,
    platform,
    dispose(): Promise<unknown> {
      if (game && Game) {
        game.off(Game.EVENT_HIDE, onHide);
        if (Game.EVENT_CLOSE) game.off(Game.EVENT_CLOSE, onClose);
      }
      onClose();
      return client.dispose();
    },
  };
}
