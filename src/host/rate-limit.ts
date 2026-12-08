/** 100 requests per client IP per rolling 60s window, same as mcp-ui. */
export const RATE_LIMIT_MAX = 100;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;

export class RateLimiter {
  private readonly requests = new Map<string, { count: number; resetTime: number }>();

  constructor(
    private readonly maxRequests: number = RATE_LIMIT_MAX,
    private readonly windowMs: number = RATE_LIMIT_WINDOW_MS,
  ) {}

  isAllowed(ip: string, now: number = Date.now()): boolean {
    const key = ip || 'unknown';
    const record = this.requests.get(key);
    if (!record || now > record.resetTime) {
      this.requests.set(key, { count: 1, resetTime: now + this.windowMs });
      this.cleanup(now);
      return true;
    }
    if (record.count >= this.maxRequests) return false;
    record.count++;
    return true;
  }

  private cleanup(now: number): void {
    for (const [key, record] of this.requests) {
      if (now > record.resetTime) this.requests.delete(key);
    }
  }
}

/** Edge or proxy headers first; requests with none share one bucket. */
export function clientIpOf(headers: Headers): string {
  const cloudflare = headers.get('cf-connecting-ip')?.trim();
  if (cloudflare) return cloudflare;
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get('x-real-ip')?.trim() || 'unknown';
}
