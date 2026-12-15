const SERVICE_WORKER_URL = import.meta.env.DEV ? '/sw.js?mode=development' : '/sw.js';
const CONTROLLER_WAIT_MS = 2_000;
const SOUND_FONT_CACHE = 'meowcan-soundfonts-v1';

/**
 * Activates the production asset cache before WebGL and WebAudio request their
 * large static files. Failure is non-fatal: normal browser requests still work.
 */
export async function initializeAssetCache(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;

  // Some embedded browsers expose the API but never settle register() or
  // ready. Bound the entire handshake; caching is optional for playback.
  const worker = navigator.serviceWorker;
  let timeout: number | undefined;
  let onControllerChange: (() => void) | undefined;
  try {
    const deadline = new Promise<void>(resolve => {
      timeout = window.setTimeout(resolve, CONTROLLER_WAIT_MS);
    });
    const activation = new Promise<void>((resolve, reject) => {
      onControllerChange = () => { if (worker.controller) resolve(); };
      worker.addEventListener('controllerchange', onControllerChange);
      worker.register(SERVICE_WORKER_URL, { scope: '/' }).then(onControllerChange, reject);
    });
    await Promise.race([activation, deadline]);
  } catch (error) {
    console.warn('[MeowCan] Persistent asset cache is unavailable.', error);
  } finally {
    window.clearTimeout(timeout);
    if (onControllerChange) worker.removeEventListener('controllerchange', onControllerChange);
  }
}

/** Requests eviction-resistant storage when the browser supports it. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** Reports whether a large optional asset is already in the app-managed cache. */
export async function isAssetCached(url: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    return Boolean(await (await caches.open(SOUND_FONT_CACHE)).match(url, { ignoreSearch: true })
      ?? await caches.match(url, { ignoreSearch: true }));
  } catch {
    return false;
  }
}

export async function getCachedSoundFont(url: string): Promise<Response | undefined> {
  if (typeof caches === 'undefined') return undefined;
  try {
    const cache = await caches.open(SOUND_FONT_CACHE);
    const saved = await cache.match(url, { ignoreSearch: true });
    if (saved) return saved;
    const legacy = await caches.match(url, { ignoreSearch: true });
    if (legacy) {
      try {
        await cache.put(new URL(url, location.origin).pathname, legacy.clone());
      } catch (error) {
        console.warn('[MeowCan] Could not migrate the SoundFont cache.', error);
      }
      return legacy;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Clears legacy whole-file entries after their Blob has been saved in IndexedDB. */
export async function deleteCachedSoundFont(url: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      await cache.delete(url, { ignoreSearch: true });
    }
  } catch (error) {
    console.warn('[MeowCan] Could not remove an old SoundFont cache entry.', error);
  }
}
