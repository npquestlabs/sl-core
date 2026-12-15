/**
 * Background jobs, run by the API servers themselves.
 *
 * Every server runs a timer, but a job runs only on the server that claims it:
 * a conditional UPDATE on its scheduled_jobs row that succeeds for exactly one
 * of them. Postgres decides, using its own clock, so servers whose clocks
 * disagree still agree on who goes. The claim lasts lockMs; a server that dies
 * mid-run stops holding the job once that passes, and another picks it up.
 *
 * Because a run can be cut short and repeated, every job must be idempotent:
 * running it twice has the same effect as running it once.
 */
import os from 'os'
import crypto from 'crypto'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'

export type JobResult = Record<string, unknown>

export type Job = {
  name: string
  /** Time from the end of one run to the start of the next */
  everyMs: number
  run: (ctx: { now: Date }) => Promise<JobResult>
}

export type RunnerOptions = {
  /** How often each server checks for due jobs */
  tickMs?: number
  /** How long a claim lasts. Longer than any run should take. */
  lockMs?: number
  /** Logged as an error from this many failures in a row */
  alertAfterFailures?: number
}

export type RunOutcome =
  | { job: string; ran: false }
  | { job: string; ran: true; ok: true; result: JobResult }
  | { job: string; ran: true; ok: false; error: string }

export class JobRunner {
  /** Unique per process, so a claim says exactly which server holds it */
  readonly instanceId = `${os.hostname()}:${process.pid}:${crypto.randomUUID().slice(0, 8)}`
  private timer: NodeJS.Timeout | null = null
  private ticking: Promise<RunOutcome[]> | null = null
  private readonly tickMs: number
  private readonly lockMs: number
  private readonly alertAfter: number

  constructor(
    private readonly jobs: Job[],
    opts: RunnerOptions = {},
  ) {
    this.tickMs = opts.tickMs ?? 60_000
    this.lockMs = opts.lockMs ?? 10 * 60_000
    this.alertAfter = opts.alertAfterFailures ?? 3
  }

  /** One row per job; rows that already exist keep their schedule */
  async register() {
    await prisma.scheduledJob.createMany({
      data: this.jobs.map((j) => ({ name: j.name })),
      skipDuplicates: true,
    })
  }

  /** Take the job if it is due and nobody holds it. True for one server only. */
  private async claim(job: Job) {
    const claimed = await prisma.$executeRaw`
      UPDATE scheduled_jobs
         SET locked_by = ${this.instanceId},
             locked_until = now() + ${this.lockMs}::double precision * interval '1 millisecond',
             last_started_at = now()
       WHERE name = ${job.name}
         AND next_run_at <= now()
         AND (locked_until IS NULL OR locked_until < now())`
    return claimed === 1
  }

  /**
   * Record the run and schedule the next. Only if we still hold the claim: if
   * the run outlasted it and another server took over, its record wins.
   */
  private async release(
    job: Job,
    outcome: { result?: JobResult; error?: string },
  ) {
    const failed = outcome.error !== undefined
    const released = await prisma.$executeRaw`
      UPDATE scheduled_jobs
         SET locked_by = NULL,
             locked_until = NULL,
             last_finished_at = now(),
             next_run_at = now() + ${job.everyMs}::double precision * interval '1 millisecond',
             last_result = ${outcome.result ? JSON.stringify(outcome.result) : null}::jsonb,
             last_error = ${outcome.error ?? null},
             consecutive_failures = CASE WHEN ${failed}::boolean THEN consecutive_failures + 1 ELSE 0 END
       WHERE name = ${job.name}
         AND locked_by = ${this.instanceId}`
    if (released === 0) {
      logger.warn(
        `Job ${job.name} outran its claim; another server took it over`,
      )
    }
  }

  /** Run one job now if it is due and unclaimed (also what the tests call) */
  async runIfDue(job: Job): Promise<RunOutcome> {
    if (!(await this.claim(job))) return { job: job.name, ran: false }
    const started = Date.now()
    try {
      const result = await job.run({ now: new Date() })
      await this.release(job, { result })
      logger.info(`Job ${job.name} done in ${Date.now() - started}ms`, result)
      return { job: job.name, ran: true, ok: true, result }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      await this.release(job, { error }).catch((err) =>
        logger.error(`Job ${job.name}: could not record its failure`, err),
      )
      const row = await prisma.scheduledJob
        .findUnique({ where: { name: job.name } })
        .catch(() => null)
      const failures = row?.consecutiveFailures ?? 1
      const message = `Job ${job.name} failed (${failures} in a row): ${error}`
      if (failures >= this.alertAfter) logger.error(message)
      else logger.warn(message)
      return { job: job.name, ran: true, ok: false, error }
    }
  }

  /** Every due job, one after another. Overlapping ticks on one server are skipped. */
  tick(): Promise<RunOutcome[]> {
    if (this.ticking) return this.ticking
    this.ticking = (async () => {
      const outcomes: RunOutcome[] = []
      for (const job of this.jobs) {
        try {
          outcomes.push(await this.runIfDue(job))
        } catch (e) {
          // The database itself is unreachable: try again next tick
          logger.warn(`Job ${job.name} could not be claimed`, e)
        }
      }
      return outcomes
    })().finally(() => {
      this.ticking = null
    })
    return this.ticking
  }

  async start() {
    await this.register()
    this.timer = setInterval(() => void this.tick(), this.tickMs)
    this.timer.unref() // never keeps the process alive on its own
    void this.tick()
    logger.info(`Background jobs started on ${this.instanceId}`)
  }

  /** Stop taking new runs and wait for the current one, for a clean shutdown */
  async stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.ticking?.catch(() => undefined)
  }
}
