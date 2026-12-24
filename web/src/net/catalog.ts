import type { Api } from './api';
import { sameRepo, type RepoRef } from './repoUrl';
import type { CitySummary } from './types';

export interface Catalog {
  /** Cities shipped with the site first, in their own order, then the ones the server has analysed. */
  cities: CitySummary[];
  preloaded: number;
  /** Whether a backend answered, so new repos can be analysed. */
  online: boolean;
}

export const EMPTY_CATALOG: Catalog = { cities: [], preloaded: 0, online: false };

/** The city built from exactly this commit, or the one at the newest commit when none is given. Shipped files win a tie. */
export function findCity(catalog: Catalog, repo: RepoRef, sha?: string): CitySummary | null {
  const matches = catalog.cities.filter((city) => sameRepo(city, repo) && (sha === undefined || city.sha === sha));
  return matches.reduce<CitySummary | null>((best, city) => (!best || city.lastCommit > best.lastCommit ? city : best), null);
}

/** One entry per repo, each at its newest commit, in catalog order. */
export function listCities(catalog: Catalog): CitySummary[] {
  return catalog.cities
    .filter((city, i) => catalog.cities.findIndex((other) => sameRepo(other, city)) === i)
    .map((city) => findCity(catalog, city) ?? city);
}

/** `live` is false where the site was built to run without a server, which is then not asked for anything. */
export async function loadCatalog(
  api: Api,
  base: string,
  live: boolean,
  fetcher: typeof fetch = (...args) => fetch(...args),
): Promise<Catalog> {
  const [shipped, served] = await Promise.all([
    readIndex(base, fetcher),
    live ? api.cities().catch(() => null) : null,
  ]);
  return { cities: [...shipped, ...(served ?? [])], preloaded: shipped.length, online: served !== null };
}

/** A static host without the file may answer with its HTML fallback, so anything but a valid index counts as empty. */
async function readIndex(base: string, fetcher: typeof fetch): Promise<CitySummary[]> {
  try {
    const response = await fetcher(`${base}cities/index.json`);
    if (!response.ok) return [];
    const body = (await response.json()) as { cities?: CitySummary[] };
    return (body.cities ?? []).map((city) => ({ ...city, url: base + city.url.replace(/^\//, '') }));
  } catch {
    return [];
  }
}
