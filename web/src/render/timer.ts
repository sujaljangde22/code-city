/** GPU time per frame from EXT_disjoint_timer_query_webgl2, where the browser offers it. Never waits for a result. */
interface TimerExtension { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }
const POOL = 6;

export class GpuTimer {
  /** Latest result in milliseconds; null when unsupported or not known yet. */
  lastMs: number | null = null;
  private extension: TimerExtension | null;
  private free: WebGLQuery[] = [];
  private pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.extension = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null;
  }

  begin(): void {
    const { gl, extension } = this;
    if (!extension) return;
    this.collect(extension);
    if (this.pending.length >= POOL) return;
    this.active = this.free.pop() ?? gl.createQuery();
    if (this.active) gl.beginQuery(extension.TIME_ELAPSED_EXT, this.active);
  }

  end(): void {
    if (!this.extension || !this.active) return;
    this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  private collect(extension: TimerExtension): void {
    const { gl } = this;
    while (this.pending.length > 0) {
      const query = this.pending[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
      const disjoint = gl.getParameter(extension.GPU_DISJOINT_EXT) as boolean;
      if (!disjoint) this.lastMs = (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6;
      this.pending.shift();
      this.free.push(query);
    }
  }

  /** After a lost context: old queries are gone, and the extension must be asked for again. */
  reset(): void {
    this.free = [];
    this.pending = [];
    this.active = null;
    this.lastMs = null;
    this.extension = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null;
  }

  dispose(): void {
    for (const query of [...this.free, ...this.pending]) this.gl.deleteQuery(query);
    this.free = [];
    this.pending = [];
  }
}
