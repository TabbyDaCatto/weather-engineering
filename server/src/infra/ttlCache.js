import NodeCache from 'node-cache';

const cache = new NodeCache({ stdTTL: 600, checkperiod: 120, useClones: false });

export async function getOrFetch(key, ttlSeconds, fetcherFn) {
  const hit = cache.get(key);
  if (hit !== undefined) {
    return { data: hit, cached: true };
  }
  const fresh = await fetcherFn();
  cache.set(key, fresh, ttlSeconds);
  return { data: fresh, cached: false };
}

export function getCacheStats() {
  return cache.getStats();
}

export function flushCache() {
  cache.flushAll();
}

export function closeCache() {
  cache.close();
}