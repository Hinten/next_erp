import { closeSync, openSync, writeSync } from 'node:fs';

/** Characters held in memory before they reach the file. */
export const REGISTRO_BUFFER = 64 * 1024;

/**
 * The JSONL log. One `appendFileSync` per record opens and closes the file every
 * time: about 0.3 ms a line on a laptop, so 5 min for a million lines. This keeps
 * the file open and writes 64 KiB at a time, synchronously.
 *
 * A hard kill loses what is in the buffer, so a pass that writes to Firestore
 * calls {@link flush} after every committed batch. A resume never reads this
 * file: it compares the manifest with the database.
 */
export class Registro {
  private readonly fd: number;
  private buffer = '';

  constructor(path: string) {
    this.fd = openSync(path, 'a');
  }

  readonly add = (record: unknown): void => {
    this.buffer += `${JSON.stringify(record)}\n`;
    if (this.buffer.length >= REGISTRO_BUFFER) this.flush();
  };

  readonly flush = (): void => {
    let bytes = Buffer.from(this.buffer, 'utf8');
    this.buffer = '';
    while (bytes.length) bytes = bytes.subarray(writeSync(this.fd, bytes));
  };

  close(): void {
    this.flush();
    closeSync(this.fd);
  }
}
