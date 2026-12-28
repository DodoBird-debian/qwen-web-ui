export function isQuotaExceededError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 3) return false;
  const candidate = error as { name?: unknown; code?: unknown; cause?: unknown };
  if (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    candidate.code === 22 ||
    candidate.code === 1014
  ) {
    return true;
  }
  return candidate.cause !== undefined && isQuotaExceededError(candidate.cause, depth + 1);
}

export function formatStorageMB(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const mb = safe / (1024 * 1024);
  return `${mb.toFixed(1).replace(/\.0$/, "")} MB`;
}

export async function estimateStorageUsage(
  storage?: Pick<StorageManager, "estimate">,
  timeoutMs = 500,
): Promise<{ usage: number; quota: number } | undefined> {
  const manager = storage ?? globalThis.navigator?.storage;
  if (typeof manager?.estimate !== "function") return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const estimate = await Promise.race([
      manager.estimate(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
    if (!estimate) return undefined;
    const { usage, quota } = estimate;
    if (
      typeof usage === "number" &&
      typeof quota === "number" &&
      Number.isFinite(usage) &&
      Number.isFinite(quota) &&
      usage >= 0 &&
      quota > 0
    ) {
      return { usage, quota };
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function formatQuotaErrorMessage(
  context: "job" | "draft",
  estimate?: { usage: number; quota: number },
): string {
  const detail = estimate
    ? ` (${formatStorageMB(estimate.usage)} of ${formatStorageMB(estimate.quota)} used)`
    : "";
  if (context === "job") {
    return `Browser storage is full${detail}. Delete old jobs in Job history or disable browser storage, then retry saving. Download your result.`;
  }
  return `Browser storage is full${detail}. Delete old jobs in Job history or disable browser storage, then retry saving the draft.`;
}

export async function describeStorageError(
  error: unknown,
  context: "job" | "draft",
  fallback: string,
  storage?: Pick<StorageManager, "estimate">,
): Promise<{ quotaExceeded: boolean; message: string }> {
  if (!isQuotaExceededError(error)) {
    return { quotaExceeded: false, message: fallback };
  }
  const estimate = await estimateStorageUsage(storage);
  return {
    quotaExceeded: true,
    message: formatQuotaErrorMessage(context, estimate),
  };
}
