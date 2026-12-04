import { Global, Module } from '@nestjs/common';

/** Injection token for the clock (`@Inject(CLOCK) now: Clock`), so tests control time. */
export const CLOCK = Symbol('CLOCK');
export type Clock = () => Date;

@Global()
@Module({ providers: [{ provide: CLOCK, useValue: () => new Date() }], exports: [CLOCK] })
export class ClockModule {}
