import { Global, Inject, Injectable, Logger, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker, type ConnectionOptions, type Job, type JobsOptions } from 'bullmq';
import { ENV, type Env } from '../../config/env';

/** One queue for every background job (backend plan §11, decision D14: BullMQ on Redis). */
export const QUEUE_NAME = 'jobs';
export type JobName = 'outbox.dispatch' | 'mail.send' | 'mail.sweep' | 'daily.tick' | 'files.cleanup' | 'reports.run' | 'reports.scheduled';
export type Processor = (job: Job) => Promise<unknown>;

/** BullMQ wants plain connection options; workers need maxRetriesPerRequest = null. */
export function redisConnection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

/**
 * Adds jobs to the queue (API and worker both use it). The connection opens on first use, so
 * processes that never queue anything (tests, scripts) don't connect.
 */
@Injectable()
export class JobQueue implements OnModuleDestroy {
  private queue?: Queue;
  private worker?: Worker;
  private readonly logger = new Logger('Jobs');

  constructor(@Inject(ENV) private readonly env: Env) {}

  private q(): Queue {
    this.queue ??= new Queue(QUEUE_NAME, { connection: redisConnection(this.env.REDIS_URL), prefix: this.env.QUEUE_PREFIX });
    return this.queue;
  }

  async add(name: JobName, data: Record<string, unknown> = {}, opts: JobsOptions = {}) {
    await this.q().add(name, data, { removeOnComplete: 1000, removeOnFail: 5000, ...opts });
  }

  /** Repeating jobs (BullMQ job schedulers; upsert = safe to call on every start). */
  async every(id: string, ms: number, name: JobName) {
    await this.q().upsertJobScheduler(id, { every: ms }, { name, data: {}, opts: { removeOnComplete: 100, removeOnFail: 1000 } });
  }

  /** Starts processing jobs in this process. */
  start(processor: Processor, concurrency = 4) {
    if (this.worker) return;
    this.worker = new Worker(QUEUE_NAME, processor, { connection: redisConnection(this.env.REDIS_URL), prefix: this.env.QUEUE_PREFIX, concurrency });
    this.worker.on('failed', (job, err) => this.logger.warn(`Job ${job?.name} (${job?.id}) failed (attempt ${job?.attemptsMade}): ${err.message}`));
    this.worker.on('error', (err) => this.logger.error(`Worker error: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}

type Handler = (data: Record<string, unknown>) => Promise<unknown>;

/**
 * The worker side: modules register what each job does (`handle`) and how often repeating jobs run
 * (`schedule`). Processing starts only when WORKER_ENABLED is true (the worker container, or the API
 * in local dev). Tests call `run()` directly instead.
 */
@Injectable()
export class JobRunner implements OnApplicationBootstrap {
  private readonly handlers = new Map<JobName, Handler>();
  private readonly schedules: { id: string; ms: number; name: JobName }[] = [];
  private readonly logger = new Logger('Jobs');

  constructor(
    @Inject(JobQueue) private readonly queue: JobQueue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  handle(name: JobName, fn: Handler) {
    this.handlers.set(name, fn);
  }

  schedule(id: string, ms: number, name: JobName) {
    this.schedules.push({ id, ms, name });
  }

  async run(name: JobName, data: Record<string, unknown> = {}) {
    const h = this.handlers.get(name);
    if (!h) throw new Error(`No handler for job ${name}`);
    return h(data);
  }

  async onApplicationBootstrap() {
    if (!this.env.WORKER_ENABLED) return;
    for (const s of this.schedules) await this.queue.every(s.id, s.ms, s.name);
    this.queue.start((job) => this.run(job.name as JobName, job.data as Record<string, unknown>));
    this.logger.log(`Worker started: ${[...this.handlers.keys()].join(', ')}`);
  }
}

@Global()
@Module({ providers: [JobQueue, JobRunner], exports: [JobQueue, JobRunner] })
export class QueueModule {}
