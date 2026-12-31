import type { AgentKind, SessionRole, TokenUsage } from '../schemas/index.js';

export interface ParsedLine {
  ts: string;
  role: SessionRole;
  content: string;
  tool_name?: string;
  model?: string;
  cwd?: string;
  tokens?: Partial<TokenUsage>;
  raw: Record<string, unknown>;
}

export interface NativeLogAdapter {
  readonly agent: AgentKind;
  readonly label: string;
  /** Default native log directories under the user's home directory. */
  getDefaultDirs(homeDir: string): string[];
  /** Does this filename look like a session file for this tool? */
  matchesFile(filePath: string): boolean;
  /** Parse a single JSON line from the native log file. Returns null if ignored/unrecognized. */
  parseLine(rawObj: Record<string, unknown>): ParsedLine | null;
}
