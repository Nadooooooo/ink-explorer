// True while the index refuses this explorer: its sections then say so instead
// of listing records, and their reads answer 503 with "indexUnavailable".
export async function indexClosed(base) {
  const response = await fetch(`${base}/api/explorer/internal-transactions`);
  const payload = await response.json().catch(() => ({}));
  return response.status === 503 && payload.error === "indexUnavailable";
}
