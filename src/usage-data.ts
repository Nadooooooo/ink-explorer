// Types and pure helpers of the /usage page: answer validation, chart scale and success share.
export const usageRanges = ["24h", "7d", "30d", "90d"] as const;
export type UsageRange = (typeof usageRanges)[number];
export const usageSlots: Record<UsageRange, number> = { "24h": 24, "7d": 7, "30d": 30, "90d": 90 };
/** What a request was for, in the order of the bars. The order and the colours never change with the values. */
export const usageKinds = ["rpc", "api", "pages", "other"] as const;
export type UsageKind = (typeof usageKinds)[number];

/** `robots`: pages read by programs. `mixed`: pages counted before readers and robots were told apart. */
export type UsageCounts = Record<UsageKind | "robots" | "mixed" | "requests" | "calls" | "connections" | "limited" | "failures" | "service" | "sepolia", number>;
export type UsageRow = { name: string; requests: number };
export type UsageReport = {
  range: UsageRange; step: "hour" | "day"; since: string; robotsSince?: string; generatedAt: string;
  live: { requestsLastMinute: number; robotsLastMinute?: number; connections: number };
  allTime: UsageCounts;
  earlier?: { requests: number; from: string; to: string };
  period: UsageCounts & { responseMs: { half: number | null; most: number | null } };
  points: (UsageCounts & { at: string })[];
  top: { methods: UsageRow[]; endpoints: UsageRow[]; routes: UsageRow[]; robots?: UsageRow[] };
};

export function readUsageReport(value: any, range: UsageRange): UsageReport {
  const ready = value?.range === range && value.points?.length <= usageSlots[range] && Array.isArray(value.points) && value.live && value.period?.responseMs && value.allTime && Number.isFinite(Date.parse(value.since))
    && ["methods", "endpoints", "routes"].every(list => Array.isArray(value.top?.[list])) && value.points.every((point: any) => Number.isFinite(Date.parse(point.at)) && Number.isSafeInteger(point.requests));
  if (!ready) throw new Error("Data source unavailable");
  // A server of the previous version did not tell robots apart.
  const whole = (counts: any) => ({ robots: 0, mixed: 0, ...counts });
  return { ...value, allTime: whole(value.allTime), period: whole(value.period), points: value.points.map(whole) };
}

/** What people and their applications asked: everything but the pages robots read, or may have read. */
export function usageReaders(counts: UsageCounts): number {
  return usageKinds.reduce((sum, kind) => sum + counts[kind], 0);
}

/** The first round number at or above the tallest bar, so that half of it is round as well. */
export function usageScale(tallest: number): number {
  if (tallest <= 2) return 2;
  const unit = 10 ** Math.floor(Math.log10(tallest));
  return [1, 2, 4, 5, 6, 8, 10].map(step => step * unit).find(step => step >= tallest && step % 2 === 0) ?? 10 * unit;
}

/** Rounded down: one failure in a hundred thousand must not read as 100%. */
export function usageShare(part: number, all: number): number {
  return all > 0 ? Math.min(1, Math.floor(part / all * 10_000) / 10_000) : 1;
}
