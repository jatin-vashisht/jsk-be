import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { dateInZone, type IsoDate } from './dates';

/**
 * The only source of "now" and "today" in the app. Business dates are computed in the society's
 * timezone. Tests replace it with FixedClock so date-based rules are deterministic.
 */
@Injectable()
export class Clock {
  constructor(@Inject(ENV) private readonly env: Pick<Env, 'APP_TIMEZONE'>) {}

  now(): Date {
    return new Date();
  }

  /** Today's calendar date in the society's timezone (business date until day-end close exists). */
  today(): IsoDate {
    return dateInZone(this.now(), this.timeZone);
  }

  get timeZone(): string {
    return this.env.APP_TIMEZONE;
  }
}

export class FixedClock extends Clock {
  private current: Date;

  constructor(at: string | Date, timeZone = 'Asia/Kolkata') {
    super({ APP_TIMEZONE: timeZone });
    this.current = new Date(at);
  }

  override now(): Date {
    return new Date(this.current);
  }

  set(at: string | Date): void {
    this.current = new Date(at);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}
