import type { DecisionRecord, MaterializedTask, VisionDocument } from '../schemas/index.js';

export function buildScopedTaskContext(
  task: MaterializedTask,
  vision: VisionDocument,
  decisions: DecisionRecord[],
  attempt: number,
  previousVerifyOutput?: string,
): string {
  const relevantAdrs =
    task.adr_ids.length > 0
      ? decisions.filter((d) => task.adr_ids.includes(d.adr_id))
      : decisions.filter((d) => d.status === 'accepted').slice(0, 5);

  const injectedNotes = task.notes.filter((n) => n.inject_next_attempt);

  const lines: string[] = [
    `# Task Context: ${task.task_id} — ${task.title}`,
    `Attempt: ${attempt}/3`,
    '',
    '## Project Vision (Read-Only)',
    `Project: ${vision.name} (${vision.project_key})`,
    ...(vision.constraints.length
      ? ['Constraints:', ...vision.constraints.map((c) => `- ${c}`)]
      : []),
    '',
    '## Task Specification',
    task.description || '(No additional description provided.)',
    '',
    '## Acceptance Criteria',
    ...(task.acceptance.verify_cmd ? [`Verification command: \`${task.acceptance.verify_cmd}\``] : []),
    ...(task.acceptance.checks.length
      ? task.acceptance.checks.map((c) => `- [ ] ${c}`)
      : ['- [ ] Satisfy task title and pass verification command.']),
  ];

  if (task.allowed_paths?.length) {
    lines.push('', '## Allowed File Scope (Hard Guard)', ...task.allowed_paths.map((p) => `- \`${p}\``));
  }

  if (relevantAdrs.length > 0) {
    lines.push('', '## Relevant ADRs');
    for (const d of relevantAdrs) {
      lines.push(`### ADR-${d.adr_id}: ${d.title} (${d.status})`, d.body.slice(0, 600), '');
    }
  }

  if (injectedNotes.length > 0) {
    lines.push('', '## Human Supervisor Notes (Redirect Feedback)');
    for (const n of injectedNotes) {
      lines.push(`- [${n.ts.slice(0, 16)}] ${n.note}`);
    }
  }

  if (previousVerifyOutput) {
    lines.push('', '## Previous Verification Output', '```text', previousVerifyOutput.slice(0, 4000), '```');
  }

  lines.push('');
  return lines.join('\n');
}
