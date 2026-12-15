// What the command line refuses. Every refusal is one sentence for the person who called, and the
// status the process exits with.

/**
 * A call that is not carried out: `message` says why, for a person to read, and `status` is what the
 * process exits with. The status is 2 for a call, a key file, a bind address or a surrounding that is
 * not in order, and 3 when no host runs for the folder that was named. A refusal's message never holds
 * a seed.
 */
export class Refusal extends Error {
  /** The status the process exits with. */
  readonly status: number;

  /** A refusal that says `message` and exits with `status`, which is 2 unless it is given. */
  constructor(message: string, status: number = 2) {
    super(message);
    this.name = 'Refusal';
    this.status = status;
  }
}

/** The code the system gave an error (`ENOENT`, `EACCES`), or `unknown` if it gave none. */
export function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return 'unknown';
}

/** What an error says, whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
