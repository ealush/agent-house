// What the jobs context says no with (docs/spec/13-conductor.md, CND-4).
import { DomainError } from '../errors.ts';

export class JobError extends DomainError {
  declare readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(status, message, code);
  }
}
