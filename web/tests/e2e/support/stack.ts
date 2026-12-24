import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CitySummary } from '../../../src/net/types';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The names of the cities that ship with the site. Expected numbers are asked of the running site instead. */
export const PRELOADED = (
  JSON.parse(readFileSync(fileURLToPath(new URL('../../../public/cities/index.json', import.meta.url)), 'utf8')) as { cities: CitySummary[] }
).cities.map(({ owner, name }) => ({ owner, name }));

const docker = (...args: string[]): string => execFileSync('docker', args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }).trim();

/**
 * Whether the site under test is this checkout's own compose stack on this machine: the daemon is reached through a
 * local socket, and the port in the address is the one its gateway publishes. Anywhere else the database is not ours.
 */
export function isLocalStack(address: string): boolean {
  const { protocol, hostname, port } = new URL(address);
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(hostname)) return false;
  try {
    const socket = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
    return /^(unix|npipe):/.test(socket) && docker('compose', 'port', 'gateway', '8080') === `127.0.0.1:${port || '80'}`;
  } catch {
    return false;
  }
}

/** Makes the local server forget a finished city, so that the next submission has to analyse it again. */
export function forgetCity(address: string, owner: string, name: string): void {
  if (!isLocalStack(address)) throw new Error(`${address} is not the local compose stack`);
  const sql = `DELETE FROM cities WHERE repo_key = lower('${owner}/${name}')`;
  docker('compose', 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'codecity', '-v', 'ON_ERROR_STOP=1', '-c', sql);
}
