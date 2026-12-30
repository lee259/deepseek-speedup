const edits = new Set(["Edit", "Write", "NotebookEdit"]);
const reads = new Set(["Read", "Grep", "Glob"]);
const lookup = /^(?:ls|cat|grep|rg|sed|head|tail|find|pwd|wc)(?:\s|$)/;

export type Turn = { tools: string[]; request?: string; end?: number; queries: number };

// A response can contain several streamed blocks. Only count its request once.
export function turnStats(turns: ReadonlyMap<string | symbol, Turn>, starts: Map<string, number>) {
  let beforeEdit: number | null = null;
  let consecutive = 0,
    longest = 0,
    adjacentBash = 0,
    previousBash = false,
    queries = 0;
  let windows = 0,
    requestMs = 0,
    maxMs = 0,
    slowestTurn = 0;
  let index = 0;
  for (const { tools, request, end, queries: count } of turns.values()) {
    if (beforeEdit === null && tools.some((t) => edits.has(t))) beforeEdit = index;
    index++;
    queries += count;
    const single = tools.length === 1;
    const bash = single && count === 1;
    if (bash && previousBash) adjacentBash++;
    previousBash = bash;
    consecutive = single && (bash || reads.has(tools[0])) ? consecutive + 1 : 0;
    longest = Math.max(longest, consecutive);
    const start = request ? starts.get(request) : undefined;
    if (start === undefined || end === undefined || end < start) continue;
    windows++;
    requestMs += end - start;
    if (end - start >= maxMs) {
      maxMs = end - start;
      slowestTurn = index;
    }
  }
  return {
    turns_before_edit: beforeEdit,
    bash_queries: queries,
    adjacent_bash_queries: adjacentBash,
    longest_single_query_streak: longest,
    timed_requests: windows,
    request_s: windows ? requestMs / 1000 : null,
    slowest_request_s: windows ? maxMs / 1000 : null,
    slowest_request_turn: slowestTurn || null,
  };
}

export function isBashQuery(name: string, command: unknown) {
  return name === "Bash" && typeof command === "string" && lookup.test(command.trimStart());
}
