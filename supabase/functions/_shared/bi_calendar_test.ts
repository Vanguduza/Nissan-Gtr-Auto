import {assertEquals} from 'jsr:@std/assert@1';
import {completeHararePeriod} from './bi_calendar.ts';
Deno.test('daily and weekly reports use completed Harare days across UTC midnight',()=>{const n=new Date('2026-12-10T23:30:00Z');assertEquals(completeHararePeriod('daily',n),{from:'2026-12-09T22:00:00.000Z',to:'2026-12-10T22:00:00.000Z'});assertEquals(completeHararePeriod('weekly',n),{from:'2026-12-03T22:00:00.000Z',to:'2026-12-10T22:00:00.000Z'});});
