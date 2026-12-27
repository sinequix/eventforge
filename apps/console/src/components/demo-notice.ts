import type { IngestResult } from "../api";

/** Says what the control plane did with a demo event, from the runs it reports. */
export function demoNotice(provider: string, { duplicate, runs }: IngestResult): string {
  const event = `${provider.charAt(0).toUpperCase()}${provider.slice(1)} event`;
  if (duplicate) return `${event} was already received. Nothing new ran.`;
  if (!runs) return `${event} received.`;
  if (runs.some((run) => run.status === "waiting_for_approval"))
    return `${event} processed. Review the pending proposal.`;
  if (runs.some((run) => run.cancelledAt))
    return `${event} received. Its investigation was cancelled.`;
  const failed = runs.find((run) => run.status === "failed");
  if (failed) {
    // The control plane starts the reason with "Not started:" when a limit refused the run.
    if (failed.summary?.startsWith("Not started:")) return `${event} received. ${failed.summary}`;
    return `${event} received, but the investigation failed. See the agent run log.`;
  }
  if (runs.some((run) => run.status === "queued"))
    return `${event} received. Its investigation is queued and has not started.`;
  if (runs.some((run) => run.status === "running"))
    return `${event} received. Its investigation is still running.`;
  if (runs.length === 0) return `${event} received. No workflow matched it.`;
  return `${event} processed. No proposal was created.`;
}
