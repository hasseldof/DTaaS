export const CLOCK_TOKEN = Symbol('CLOCK');

export interface IClock {
  now(): Date;
}

export class SystemClock implements IClock {
  now(): Date {
    return new Date();
  }
}
