import type { MaterializedTask } from '../schemas/index.js';

export interface PickResult {
  next: MaterializedTask | null;
  waitingOnCheckpoints: MaterializedTask[];
  waitingOnCrossRepo: Array<{ task_id: string; dependency: string }>;
}

/**
 * Topological task picker: selects the next unblocked pending non-human task,
 * skipping locked tasks and respecting checkpoint gates and cross-repo done IDs.
 */
export function pickNextTask(
  tasks: MaterializedTask[],
  externalDoneIds: Set<string> = new Set(),
  skippedIds: Set<string> = new Set(),
): PickResult {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const doneSet = new Set<string>(externalDoneIds);
  for (const t of tasks) {
    if (t.status === 'done') doneSet.add(t.task_id);
  }

  const waitingOnCheckpoints: MaterializedTask[] = [];
  const waitingOnCrossRepo: Array<{ task_id: string; dependency: string }> = [];

  for (const task of tasks) {
    if (task.status !== 'pending') continue;
    if (skippedIds.has(task.task_id)) continue;
    if (task.locked_by) continue;

    // Human checkpoint or human-owned task pauses auto-pickup
    if (task.type === 'checkpoint' || task.owner.type === 'human') {
      const depsMet = task.depends_on.every((d) => doneSet.has(d));
      if (depsMet && task.type === 'checkpoint') {
        waitingOnCheckpoints.push(task);
      }
      continue;
    }

    let blocked = false;
    for (const dep of task.depends_on) {
      if (doneSet.has(dep)) continue;
      blocked = true;
      if (!byId.has(dep)) {
        waitingOnCrossRepo.push({ task_id: task.task_id, dependency: dep });
      }
    }

    if (!blocked) {
      return { next: task, waitingOnCheckpoints, waitingOnCrossRepo };
    }
  }

  return { next: null, waitingOnCheckpoints, waitingOnCrossRepo };
}
