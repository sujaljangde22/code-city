import type { CameraMode, City, DistrictChunk, ICityView } from '../types';
import { ApiError, type Api } from '../net/api';
import { EMPTY_CATALOG, findCity, loadCatalog, type Catalog } from '../net/catalog';
import { followJob, type JobStreamOptions } from '../net/jobStream';
import { parseRepo, sameRepo, type RepoRef } from '../net/repoUrl';
import type { ChunkEvent, Job } from '../net/types';
import { Clock } from './clock';
import { shortSha } from './format';
import { advance, startBuilding, type CityRef, type Failure, type JobEvent, type Screen } from './machine';
import { CityModel } from './model';
import { nudge, type Nudge } from './nudge';
import { decodeShare, encodeShare, type ShareState } from './share';
import { batch, computed, effect, signal, type ReadonlySignal } from './signal';
import { preferences, session } from './storage';

export type Panel = 'legend' | 'facts' | 'help' | 'search' | 'menu' | null;

/** Something the start page has to say above the input. */
export type LandingNote =
  | { kind: 'text'; text: string }
  | { kind: 'offer'; repo: RepoRef };

export interface AppDeps {
  api: Api;
  /** The renderer loads after the page, so the start page is usable before it. */
  view: Promise<ICityView>;
  decodeCity(buffer: ArrayBuffer): City;
  decodeDistrict(buffer: ArrayBuffer): DistrictChunk;
  base: string;
  reducedMotion(): boolean;
  /** Walking needs a keyboard and room to look around. */
  canWalk(): boolean;
  stream?: JobStreamOptions;
}

const LINK_WRITE_MS = 1000;
const EMPTY_LINK: Omit<ShareState, 'owner' | 'name'> = { sha: null, snapshot: null, date: null, camera: null, file: null };

/** Owns what the page is doing. Components read its signals and call its methods; only it talks to the renderer. */
export class App {
  readonly screen = signal<Screen>({ kind: 'landing' });
  /** Null until the first look at what is available. */
  readonly catalog = signal<Catalog | null>(null);
  /** The city standing in the view, on the start page too. */
  readonly model = signal<CityModel | null>(null);
  readonly clock: Clock;
  /** The snapshot whose facts are shown: the last one reached. */
  readonly snapshot: ReadonlySignal<number>;
  readonly selected = signal<number | null>(null);
  readonly hovered = signal<number | null>(null);
  /** Where the hovered building was picked, in client pixels. */
  readonly hoveredAt = { x: 0, y: 0 };
  readonly mode = signal<CameraMode>('orbit');
  readonly flyover = signal(false);
  readonly panel = signal<Panel>(null);
  readonly shortcutsEnabled = signal(preferences.get('shortcuts') !== 'off');
  readonly landingNote = signal<LandingNote | null>(null);
  readonly inputError = signal<string | null>(null);
  readonly submitting = signal(false);
  readonly contextLost = signal(false);
  /** A short message about something that just happened. */
  readonly toast = signal<{ text: string } | null>(null);

  readonly #deps: AppDeps;
  #view: ICityView | null = null;
  /** Raised by every navigation; async work from an older one is dropped. */
  #epoch = 0;
  #loaded: CityRef | null = null;
  /** Where the renderer puts the camera for a new city. */
  #stopJob: (() => void) | null = null;
  #retry: (() => void) | null = null;
  /** What a shared link asked for, kept while its city is being analysed. */
  #pendingLink: ShareState | null = null;
  #linkTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: AppDeps) {
    this.#deps = deps;
    this.clock = new Clock(deps.reducedMotion);
    this.snapshot = computed(() => Math.floor(this.clock.time.value + 1e-6));
    // A renderer that cannot start is reported by whoever created it.
    deps.view.then((view) => this.#attach(view), () => undefined);
    effect(() => {
      // Any of these changes what a link should restore.
      void [this.clock.time.value, this.selected.value];
      this.#scheduleLink();
    });
  }

  #attach(view: ICityView): void {
    this.#view = view;
    effect(() => view.setTime(this.clock.time.value));
    view.on('select', ({ file }) => {
      if (this.screen.peek().kind === 'exploring') this.selected.value = file;
    });
    view.on('hover', ({ file, x, y }) => {
      Object.assign(this.hoveredAt, { x, y });
      this.hovered.value = this.screen.peek().kind === 'exploring' ? file : null;
    });
    view.on('mode', ({ mode }) => (this.mode.value = mode));
    view.on('flyover', ({ playing }) => (this.flyover.value = playing));
    view.on('camera', () => this.#scheduleLink());
    view.on('contextlost', () => (this.contextLost.value = true));
    view.on('contextrestored', () => (this.contextLost.value = false));
  }

  async start(): Promise<void> {
    window.addEventListener('hashchange', () => void this.#route());
    const link = decodeShare(window.location.hash);
    if (link.ok) this.screen.value = { kind: 'opening', repo: link.state };
    this.catalog.value = await loadCatalog(this.#deps.api, this.#deps.base);
    await this.#route();
  }

  // Navigation

  /** Reads the address bar: a shared link opens its city, anything else is the start page. */
  async #route(): Promise<void> {
    this.landingNote.value = null;
    const link = decodeShare(window.location.hash);
    if (!link.ok) {
      if (link.reason === 'version') this.#note('That link was made by a newer version of this site. Pick a city or paste a repo to start.');
      if (link.reason === 'malformed') this.#note('That link is incomplete, so it cannot be opened. Pick a city or paste a repo to start.');
      this.#showLanding();
      return;
    }
    const { state } = link;
    if (link.damaged) this.say('Part of that link was damaged. The rest has been restored.');
    const epoch = this.#leave();
    this.screen.value = { kind: 'opening', repo: state };
    if (await this.#resumeJob(state, epoch)) return;
    const found = await this.#locate(state);
    if (epoch !== this.#epoch) return;
    if (found) {
      await this.#open(found, { link: state });
      return;
    }
    this.#pendingLink = state;
    this.landingNote.value = { kind: 'offer', repo: { owner: state.owner, name: state.name } };
    this.#showLanding();
  }

  /** The exact city of a link if it is stored anywhere, else the newest one of the same repo. */
  async #locate(link: ShareState): Promise<CityRef | null> {
    const { api } = this.#deps;
    const catalog = this.catalog.peek() ?? EMPTY_CATALOG;
    if (link.sha !== null) {
      const exact = findCity(catalog, link, link.sha);
      if (exact) return exact;
      if (catalog.online) {
        const url = api.cityUrl(link, link.sha);
        // The browser cache answers when it is fetched again to be opened.
        const stored = await api.binary(url).then(() => true, () => false);
        if (stored) return { owner: link.owner, name: link.name, sha: link.sha, url };
      }
    }
    return findCity(catalog, link) ?? (catalog.online ? api.city(link).catch(() => null) : null);
  }

  /** Ends whatever was going on and returns the ticket for what comes next. */
  #leave(): number {
    this.#stopJob?.();
    this.#stopJob = null;
    clearTimeout(this.#linkTimer);
    this.#linkTimer = undefined;
    batch(() => {
      this.panel.value = null;
      this.hovered.value = null;
      this.inputError.value = null;
      this.submitting.value = false;
    });
    this.#view?.setFlyover(false);
    return ++this.#epoch;
  }

  /** Back to the start page. The city on screen stays as its backdrop. */
  goHome(): void {
    this.landingNote.value = null;
    this.#pendingLink = null;
    session.set('job', null);
    if (window.location.hash !== '') window.history.pushState(null, '', window.location.pathname + window.location.search);
    this.#showLanding();
  }

  #showLanding(): void {
    const epoch = this.#leave();
    batch(() => {
      this.selected.value = null;
      this.screen.value = { kind: 'landing' };
    });
    this.#view?.select(null);
    if (this.mode.peek() === 'walk') this.#view?.setMode('orbit');
    if (this.#loaded && this.model.peek()) {
      this.#animateBackdrop(false);
      return;
    }
    const hero = (this.catalog.peek() ?? EMPTY_CATALOG).cities[0];
    if (!hero) return;
    this.#load(hero, epoch).then(
      (ready) => ready && this.#animateBackdrop(true),
      // The start page works without its backdrop.
      () => undefined,
    );
  }

  /** The start page shows a city growing from its first commit, or standing still if motion is unwelcome. */
  #animateBackdrop(fromStart: boolean): void {
    if (this.#deps.reducedMotion()) return;
    if (fromStart) this.clock.scrub(0);
    if (fromStart) this.clock.play();
    this.#view?.setFlyover(true);
  }

  // Opening a stored city

  openCity(ref: CityRef): void {
    this.landingNote.value = null;
    this.#pendingLink = null;
    void this.#open(ref, { push: true });
  }

  async #open(ref: CityRef, options: { link?: ShareState; push?: boolean; keepCamera?: boolean } = {}): Promise<void> {
    const epoch = this.#leave();
    if (options.push) this.#pushRepo(ref);
    if (!this.#isLoaded(ref)) {
      if (!options.keepCamera) this.screen.value = { kind: 'opening', repo: ref };
      try {
        if (!(await this.#load(ref, epoch, options.keepCamera))) return;
      } catch (error) {
        if (epoch !== this.#epoch) return;
        const network = error instanceof ApiError && error.code === 'network';
        this.#fail(ref, network ? 'network' : 'bad_file', error, () => void this.#open(ref, options));
        return;
      }
    }
    this.#explore(ref, options);
  }

  #explore(ref: CityRef, { link, keepCamera }: { link?: ShareState; keepCamera?: boolean }): void {
    const model = this.model.peek()!;
    batch(() => {
      this.selected.value = null;
      this.screen.value = { kind: 'exploring', repo: ref };
    });
    session.set('job', null);
    if (link) this.#restore(link, ref, model);
    else {
      this.clock.seek(model.lastSnapshot);
      if (!keepCamera) this.resetView();
    }
    this.#scheduleLink();
  }

  #restore(link: ShareState, ref: CityRef, model: CityModel): void {
    const { canWalk } = this.#deps;
    const same = link.sha === ref.sha;
    const remarks: string[] = [];
    if (link.sha !== null && !same) {
      remarks.push(`This link was made at commit ${shortSha(link.sha)}. The repo has been analysed again since, so the streets may have moved.`);
    }
    let at = model.lastSnapshot;
    if (same && link.snapshot !== null) at = link.snapshot;
    // The date has day precision, so any snapshot of that day counts.
    else if (link.date !== null) at = model.snapshotAt(link.date + 86_399);
    this.clock.scrub(at);

    const useCamera = same && link.camera !== null && (link.camera.mode === 'orbit' || canWalk());
    if (useCamera) this.#view?.setCamera(link.camera!);
    const file = link.file === null ? null : model.findByPath(link.file);
    if (link.file !== null && file === null) remarks.push(`${link.file} is not in this city.`);
    if (remarks.length > 0) this.say(remarks.join(' '));
    if (file !== null) this.select(file, { focus: !useCamera });
  }

  #isLoaded(ref: CityRef): boolean {
    return this.#loaded !== null && sameRepo(this.#loaded, ref) && this.#loaded.sha === ref.sha;
  }

  /** Puts a stored city into the view. False if something newer has taken over meanwhile. */
  async #load(ref: CityRef, epoch: number, keepCamera = false): Promise<boolean> {
    const { api, decodeCity } = this.#deps;
    const [buffer, view] = await Promise.all([api.binary(ref.url), this.#deps.view]);
    if (epoch !== this.#epoch) return false;
    const city = decodeCity(buffer);
    if (!keepCamera) this.#empty();
    await view.setCity(city, { keepCamera });
    if (epoch !== this.#epoch) return false;
    this.#loaded = { owner: ref.owner, name: ref.name, sha: ref.sha, url: ref.url };
    this.#stand(new CityModel(city));
    return true;
  }

  #stand(model: CityModel): void {
    batch(() => {
      this.model.value = model;
      this.clock.reset(model.lastSnapshot);
    });
    // The new city has not seen the time yet, even if the number is the one it replaces.
    this.#view?.setTime(this.clock.time.peek());
  }

  #empty(): void {
    this.#loaded = null;
    batch(() => {
      this.selected.value = null;
      this.hovered.value = null;
      this.model.value = null;
    });
    this.#view?.clear();
  }

  // Analysing a repo

  async submit(input: string): Promise<void> {
    const parsed = parseRepo(input);
    if (!parsed.ok) {
      this.inputError.value = parsed.message;
      return;
    }
    if (!sameRepo(this.#pendingLink ?? { owner: '', name: '' }, parsed.repo)) this.#pendingLink = null;
    await this.#analyse(parsed.repo);
  }

  async #analyse(repo: RepoRef): Promise<void> {
    const { api, base } = this.#deps;
    const epoch = this.#epoch;
    this.inputError.value = null;
    this.submitting.value = true;
    if (!this.catalog.peek()?.online) this.catalog.value = await loadCatalog(api, base);
    if (epoch !== this.#epoch) return;
    if (!this.catalog.peek()?.online) {
      this.submitting.value = false;
      const stored = findCity(this.catalog.peek() ?? EMPTY_CATALOG, repo);
      if (stored) this.openCity(stored);
      else this.#offline(repo);
      return;
    }
    try {
      const job = await api.createJob(repo);
      if (epoch === this.#epoch) this.#follow(job, true);
    } catch (error) {
      if (epoch !== this.#epoch) return;
      this.submitting.value = false;
      if (error instanceof ApiError && error.code === 'invalid_url') this.inputError.value = error.message;
      else this.#fail(repo, error instanceof ApiError ? error.code : 'internal', error, () => void this.#analyse(repo));
    }
  }

  #offline(repo: RepoRef): void {
    const text = `${repo.owner}/${repo.name} is not among the cities stored here, and new repos cannot be analysed right now because the analysis server is not answering.`;
    if (this.screen.peek().kind === 'landing') this.inputError.value = text;
    else this.#fail(repo, 'network', new Error(text), () => void this.#analyse(repo));
  }

  /** After a reload in the middle of an analysis, picks the same job up again. */
  async #resumeJob(repo: RepoRef, epoch: number): Promise<boolean> {
    const id = session.get('job');
    if (id === null) return false;
    const job = await this.#deps.api.job(id).catch(() => null);
    if (epoch !== this.#epoch) return true;
    if (!job || job.state === 'failed' || !sameRepo(job.repo, repo)) {
      session.set('job', null);
      return false;
    }
    this.#follow(job, false);
    return true;
  }

  #follow(job: Job, push: boolean): void {
    const { api, base } = this.#deps;
    const link = this.#pendingLink;
    const finish = (ref: CityRef, standing: boolean): void => {
      this.landingNote.value = null;
      this.#pendingLink = null;
      void loadCatalog(api, base).then((catalog) => (this.catalog.value = catalog));
      void this.#open(ref, { keepCamera: standing, ...(link && { link }) });
    };
    if (push) this.#pushRepo(job.repo);
    if (job.state === 'succeeded' && job.city) {
      finish(job.city, false);
      return;
    }

    const epoch = this.#leave();
    this.landingNote.value = null;
    session.set('job', job.id);
    this.#empty();
    this.screen.value = startBuilding(job);

    const dispatch = (event: JobEvent): void => {
      const screen = this.screen.peek();
      if (screen.kind === 'building') this.screen.value = advance(screen, event);
    };
    let attempt = 0;
    let standing = false;
    let applied: Promise<void> = Promise.resolve();
    const receive = (chunk: ChunkEvent): void => {
      const current = attempt;
      const download = api.binary(chunk.url);
      // Downloads overlap, but the skeleton has to be in place before any district.
      applied = applied
        .then(async () => {
          const buffer = await download;
          if (epoch !== this.#epoch || current !== attempt) return;
          if (chunk.kind === 'skeleton') {
            const districts = await this.#raiseSkeleton(buffer, () => epoch === this.#epoch && current === attempt);
            if (districts === null) return;
            standing = true;
            dispatch({ type: 'skeleton', districts });
          } else if (standing) {
            this.#view?.addDistrict(this.#deps.decodeDistrict(buffer));
            dispatch({ type: 'district' });
          }
        })
        // A lost chunk leaves a gap that the finished city fills.
        .catch(() => undefined);
    };

    this.#stopJob = followJob(
      api,
      job,
      {
        progress: (event) => dispatch({ type: 'progress', ...event }),
        chunk: receive,
        retry: (next) => {
          attempt++;
          standing = false;
          this.#empty();
          dispatch({ type: 'retry', attempt: next });
        },
        done: (city) => void applied.then(() => epoch === this.#epoch && finish(city, standing)),
        failed: (failure) => {
          session.set('job', null);
          this.#fail(job.repo, failure.code, new Error(failure.message), () => void this.#analyse(job.repo));
        },
        connection: (connection) => dispatch({ type: 'connection', connection }),
      },
      this.#deps.stream,
    );
  }

  async #raiseSkeleton(buffer: ArrayBuffer, current: () => boolean): Promise<number | null> {
    const city = this.#deps.decodeCity(buffer);
    const view = await this.#deps.view;
    await view.setCity(city);
    if (!current()) return null;
    this.#stand(new CityModel(city));
    return city.districts.dir.length;
  }

  #fail(repo: RepoRef, code: string, error: unknown, retry: () => void): void {
    this.#leave();
    const wait = error instanceof ApiError ? error.retryAfter : null;
    const failure: Failure = {
      repo: { owner: repo.owner, name: repo.name },
      code,
      message: error instanceof Error ? error.message : '',
      retryAt: wait === null ? null : Date.now() + wait * 1000,
    };
    this.#retry = retry;
    this.screen.value = { kind: 'failed', failure };
  }

  retry(): void {
    this.#retry?.();
  }

  // Exploring

  select(file: number | null, options: { focus?: boolean } = {}): void {
    // Walkers would have to find their own way, so finding a file takes them up first.
    if (options.focus && this.mode.peek() === 'walk') this.#view?.setMode('orbit');
    this.#view?.select(file, options);
    this.selected.value = file;
  }

  setMode(mode: CameraMode): void {
    if (mode === 'walk' && !this.#deps.canWalk()) return;
    this.#view?.setFlyover(false);
    this.#view?.setMode(mode);
  }

  nudgeCamera(by: Nudge): void {
    if (this.#view) this.#view.setCamera(nudge(this.#view.getCamera(), by));
  }

  /** Back to the bird's-eye view the city opened with. */
  resetView(): void {
    this.#view?.setFlyover(false);
    this.#view?.overview({ animate: !this.#deps.reducedMotion() });
  }

  toggleFlyover(): void {
    this.#view?.setFlyover(!this.flyover.peek());
  }

  togglePanel(panel: Exclude<Panel, null>): void {
    this.panel.value = this.panel.peek() === panel ? null : panel;
  }

  setShortcuts(enabled: boolean): void {
    this.shortcutsEnabled.value = enabled;
    preferences.set('shortcuts', enabled ? null : 'off');
  }

  /** The address that restores exactly what is on screen. */
  link(): string {
    return new URL(this.#hash() ?? '', window.location.href).href;
  }

  say(text: string): void {
    this.toast.value = { text };
  }

  #note(text: string): void {
    this.landingNote.value = { kind: 'text', text };
  }

  #hash(): string | null {
    const screen = this.screen.peek();
    const model = this.model.peek();
    if (screen.kind !== 'exploring' || !model) return null;
    const file = this.selected.peek();
    const at = Math.round(this.clock.time.peek() * 100) / 100;
    return encodeShare({
      owner: screen.repo.owner,
      name: screen.repo.name,
      sha: screen.repo.sha,
      snapshot: at,
      date: model.time(Math.floor(at)),
      camera: this.#view?.getCamera() ?? null,
      file: file === null ? null : model.path(file),
    });
  }

  #pushRepo(repo: RepoRef): void {
    const hash = encodeShare({ ...EMPTY_LINK, owner: repo.owner, name: repo.name });
    if (!window.location.hash.startsWith(hash)) window.history.pushState(null, '', hash);
  }

  /** Browsers limit how often the address may change, so writes are bundled. */
  #scheduleLink(): void {
    if (this.#linkTimer !== undefined || this.screen.peek().kind !== 'exploring') return;
    this.#linkTimer = setTimeout(() => {
      this.#linkTimer = undefined;
      const hash = this.#hash();
      if (hash !== null && hash !== window.location.hash) window.history.replaceState(null, '', hash);
    }, LINK_WRITE_MS);
  }
}
