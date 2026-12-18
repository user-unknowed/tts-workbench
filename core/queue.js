/**
 * 串行任务队列：同一时刻最多一个任务 running。
 * runner(job, ctx) 由调用方注入，ctx 提供 progress / shouldAbort。
 */
export class JobQueue {
  constructor({ runner, onUpdate }) {
    this.runner = runner;
    this.onUpdate = onUpdate ?? (() => {});
    this.jobs = [];
    this.runningId = null;
    this.cancelledIds = new Set();
    this.processing = false;
  }

  add(job) {
    this.jobs.push(job);
    this.onUpdate(job);
    this._kick();
    return job;
  }

  list() {
    return this.jobs;
  }

  get(id) {
    return this.jobs.find((j) => j.id === id);
  }

  remove(id) {
    const idx = this.jobs.findIndex((j) => j.id === id);
    if (idx === -1) return false;
    if (this.jobs[idx].status === "running") {
      throw new Error("进行中的任务不能直接删除，请先取消");
    }
    this.jobs.splice(idx, 1);
    return true;
  }

  cancel(id) {
    const job = this.get(id);
    if (!job) return false;
    if (job.status === "queued") {
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
      this.onUpdate(job);
      return true;
    }
    if (job.status === "running") {
      this.cancelledIds.add(id);
      return true;
    }
    return false;
  }

  isCancelled(id) {
    return this.cancelledIds.has(id);
  }

  async drain() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (true) {
        this._ensureSerial();
        const next = this.jobs.find((j) => j.status === "queued");
        if (!next) break;
        this.runningId = next.id;
        next.status = "running";
        next.startedAt = new Date().toISOString();
        next.progress = { stage: "starting", done: 0, total: 0 };
        this.onUpdate(next);
        try {
          const result = await this.runner(next, {
            progress: (patch) => {
              next.progress = { ...(next.progress ?? {}), ...patch };
              this.onUpdate(next);
            },
            shouldAbort: () => this.cancelledIds.has(next.id),
          });
          if (this.cancelledIds.has(next.id)) {
            next.status = "cancelled";
          } else {
            Object.assign(next, result ?? {});
            next.status = "succeeded";
          }
        } catch (e) {
          if (this.cancelledIds.has(next.id) || e?.code === "CANCELLED") {
            next.status = "cancelled";
          } else {
            next.status = "failed";
            next.error = e?.message ?? String(e);
          }
        } finally {
          this.cancelledIds.delete(next.id);
          next.finishedAt = new Date().toISOString();
          this.runningId = null;
          this.onUpdate(next);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  _ensureSerial() {
    const running = this.jobs.filter((j) => j.status === "running");
    if (running.length > 1) {
      throw new Error("队列串行不变量被破坏：存在多个 running 任务");
    }
  }

  _kick() {
    if (!this.processing) this.drain().catch(() => {});
  }
}
