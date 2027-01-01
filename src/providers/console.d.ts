import type {ConsoleProvider} from './types.js';

export interface BufferedConsoleOptions {
  readonly maxBufferLength?: number;
  readonly write?: (text: string) => void;
  readonly writeError?: (text: string) => void;
}

export class BufferedConsoleProvider implements ConsoleProvider {
  constructor(options?: BufferedConsoleOptions);
  push(text: string): void;
  close(): void;
  read(signal?: AbortSignal): Promise<string | null>;
  write(text: string): void;
  writeError(text: string): void;
}
