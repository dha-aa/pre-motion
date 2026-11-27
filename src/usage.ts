// The token meter: an estimate of what pre-motion sends the model, shown in the Premiere panel. Tool results count
// about 3.6 characters a token and images width x height / 750 (from the PNG header); the tool list counts once per
// listing. Estimates of what this server sends, not the client's bill. Ported from ae-motion.

export interface UsageTotals {
  calls: number;
  /** Tokens of tool results (text and images). */
  tokens: number;
  /** Tokens of the last tools/list (sent with every request by clients that don't defer definitions). */
  list_tokens: number;
}

/** Tokens of a PNG from its header (bytes 16-23: width, height), given as base64. */
export function imageTokens(base64: string): number {
  const head = Buffer.from(base64.slice(0, 44), "base64");
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47) return 0;
  return Math.ceil((head.readUInt32BE(16) * head.readUInt32BE(20)) / 750);
}

export class Usage {
  readonly totals: UsageTotals = { calls: 0, tokens: 0, list_tokens: 0 };
  /** Called after every change, to pass the totals on (to the panel). */
  onChange: (t: UsageTotals) => void = () => {};

  /** A tool result's content blocks. */
  result(content: Array<{ type: string; text?: string; data?: string }>): void {
    let tokens = 0;
    for (const c of content) tokens += c.type === "image" ? imageTokens(c.data ?? "") : Math.ceil((c.text ?? "").length / 3.6);
    this.totals.calls++;
    this.totals.tokens += tokens;
    this.onChange(this.totals);
  }

  list(characters: number): void {
    this.totals.list_tokens = Math.ceil(characters / 3.6);
    this.onChange(this.totals);
  }
}

/** 12345 -> "12.3k". */
export function short(n: number): string {
  return n < 1000 ? String(n) : n < 1e6 ? `${Math.round(n / 100) / 10}k` : `${Math.round(n / 1e5) / 10}M`;
}
