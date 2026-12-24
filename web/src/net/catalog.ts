import type { Api } from './api';
import { sameRepo, type RepoRef } from './repoUrl';
import type { CitySummary } from './types';

export interface Catalog {
  /** Cities shipped with the site first, then the ones the server has analysed. */
  cities: CitySummary[];
  preloaded: number;
  /** Whether a backend answered, so new repos can be analysed. */
  online: boolean;
}

export const EMPTY_CATALOG: Catalog = { cities: [], preloaded: 0, online: false };

/** The city built from exactly this commit, or the newest one when no commit is given. */
export function findCity(catalog: Catalog, repo: RepoRef, sha?: string): CitySummary | null {
  const matches = catalog.cities.filter((city) => sameRepo(city, repo) && (sha === undefined || city.sha === sha));
  return matches.reduce<CitySummary | null>((best, city) => (!best || city.analysedAt > best.analysedAt ? city : best), null);
}

/** One entry per repo, each at its newest analysis, in catalog order. */
export function listCities(catalog: Catalog): CitySummary[] {
  return catalog.cities
    .filter((city, i) => catalog.cities.findIndex((other) => sameRepo(other, city)) === i)
    .map((city) => findCity(catalog, city) ?? city);
}

export async function loadCatalog(api: Api, base: string, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<Catalog> {
  const [shipped, served] = await Promise.all([
    readIndex(base, fetcher),
    api.cities().catch(() => null),
  ]);
  const extra = (served ?? []).filter((city) => !shipped.some((s) => sameRepo(s, city) && s.sha === city.sha));
  return { cities: [...shipped, ...extra], preloaded: shipped.length, online: served !== null };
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
