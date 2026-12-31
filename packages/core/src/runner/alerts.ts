export interface AlertPayload {
  event: 'task_blocked' | 'checkpoint_reached' | 'project_completed' | 'budget_paused';
  project_key: string;
  task_id?: string;
  message: string;
  ts: string;
}

export async function emitAlert(
  payload: AlertPayload,
  opts: { webhookUrl?: string; desktopNotify?: boolean; log?: (msg: string) => void } = {},
): Promise<void> {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[itiha alert] ${m}\n`));
  log(`${payload.event} (${payload.project_key}${payload.task_id ? `/${payload.task_id}` : ''}): ${payload.message}`);

  const url = opts.webhookUrl ?? process.env.ITIHA_WEBHOOK_URL;
  if (url) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      log(`webhook delivery failed: ${(err as Error).message}`);
    }
  }
}
