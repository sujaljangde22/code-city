import { describe, expect, it } from 'vitest';
import { decodeShare, encodeShare, plainLink, type ShareState } from '../../src/app/share';
import { day } from './city';

const full: ShareState = {
  owner: 'pallets',
  name: 'flask',
  sha: '3f2a9c1b00ff7e6d5c4b3a291807f6e5d4c3b2a1',
  engine: '0.2.0',
  snapshot: 57.25,
  date: day('2019-03-14'),
  camera: { mode: 'orbit', position: [12.5, 80.0625, -33.125], target: [0, -1.5, 1200.25] },
  file: 'src/flask/app.py',
  nth: 2,
};
const roundTrip = (state: ShareState): ShareState => {
  const decoded = decodeShare(encodeShare(state));
  if (!decoded.ok || decoded.damaged) throw new Error('did not survive');
  return decoded.state;
};

describe('share links', () => {
  it('restore everything exactly', () => {
    expect(roundTrip(full)).toEqual(full);
  });

  it('are compact and readable', () => {
    expect(encodeShare(full)).toBe(
      '#1/pallets/flask/PyqcGwD_fm1cSzopGAf25dTDsqE?e=0.2.0&t=57.25&d=20190314&c=o,12.5,80.0625,-33.125,0,-1.5,1200.25&f=src/flask/app.py&n=2',
    );
  });

  it('keep a walking camera and work without optional parts', () => {
    const walk: ShareState = { ...full, camera: { mode: 'walk', position: [1, 1.7, -2], target: [3.14159, -0.25, 0] }, file: null, nth: 0 };
    expect(roundTrip(walk)).toEqual(walk);
    const bare: ShareState = { owner: 'a', name: 'b.c', sha: null, engine: null, snapshot: null, date: null, camera: null, file: null, nth: 0 };
    expect(encodeShare(bare)).toBe('#1/a/b.c');
    expect(encodeShare(plainLink({ owner: 'a', name: 'b.c' }))).toBe('#1/a/b.c');
    expect(roundTrip(bare)).toEqual(bare);
  });

  it.each(['a b/ü&x=1?#.py', "it's (1)*!.md", '100%.txt', '日本語/ファイル.ts'])('carry the path %s', (file) => {
    const hash = encodeShare({ ...full, file });
    expect(hash).not.toMatch(/[\s()'*!]/);
    expect(new URL(hash, 'https://example.org/').hash).toBe(hash);
    expect(roundTrip({ ...full, file }).file).toBe(file);
  });

  it('do not drift when a camera is encoded again and again', () => {
    let seed = 7;
    const random = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 5000;
    for (let i = 0; i < 200; i++) {
      const position: [number, number, number] = [random(), random(), random()];
      const once = roundTrip({ ...full, camera: { mode: 'orbit', position, target: position } });
      expect(roundTrip(once)).toEqual(once);
      once.camera!.position.forEach((n, axis) => expect(Math.abs(n - position[axis])).toBeLessThan(0.006));
    }
  });

  it('drop damaged parts but still open the repo', () => {
    const bad = ['e=<script>', 'n=-1', 'n=x', 't=abc', 't=-4', 'd=20190231', 'd=2019', 'c=o,1,2,3', 'c=x,1,2,3,4,5,6', 'c=o,1,2,3,4,5,NaN', 'c=o,1,2,3,4,5,1e99', 'f=%E0%A4%A'];
    for (const part of bad) {
      expect(decodeShare(`#1/pallets/flask?${part}`), part).toEqual({
        ok: true,
        damaged: true,
        state: { owner: 'pallets', name: 'flask', sha: null, engine: null, snapshot: null, date: null, camera: null, file: null, nth: 0 },
      });
    }
    expect(decodeShare('#1/pallets/flask/tooshort')).toMatchObject({ ok: true, damaged: true, state: { sha: null } });
    expect(decodeShare('#1/pallets/flask?future=1')).toMatchObject({ ok: true, damaged: false });
  });

  it('refuse what is not a link to a repo', () => {
    expect(decodeShare('')).toEqual({ ok: false, reason: 'none' });
    expect(decodeShare('#')).toEqual({ ok: false, reason: 'none' });
    expect(decodeShare('#2/pallets/flask')).toEqual({ ok: false, reason: 'version' });
    for (const hash of ['#hello', '#1/pallets', '#1/../etc', '#1/pallets/..', '#1/a/b/PyqcGwD_fm1cSzopGAf25dTDsqE/x', '#1/<script>/x']) {
      expect(decodeShare(hash), hash).toEqual({ ok: false, reason: 'malformed' });
    }
  });
});
