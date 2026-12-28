import { after } from 'next/server';

/**
 * Schedules asynchronous background work via Next.js `after()` so serverless
 * runtimes (e.g. Vercel) keep the execution context alive after sending the
 * HTTP response.
 *
 * When invoked directly outside a Next.js HTTP request scope (such as in CLI
 * `tsx` test suites), falls back safely to a guarded background promise.
 */
export function scheduleBackgroundTask(
  label: string,
  task: () => Promise<void>,
  scheduler: (callback: () => Promise<void>) => void = after
): void {
  const runSafely = async () => {
    try {
      await task();
    } catch (err) {
      console.error(`[Background Task Error] ${label}:`, err);
    }
  };

  try {
    scheduler(runSafely);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('outside a request scope')) {
      void runSafely();
      return;
    }
    console.error(`[Background Scheduling Error] ${label}:`, err);
  }
}
