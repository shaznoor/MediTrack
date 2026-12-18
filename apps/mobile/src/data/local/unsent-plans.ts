/** Taking back plans that were only ever made on this phone, with the doses worked out from them. */
import type { PlanRevision, UUID } from '@meditrack/types';

import type { Writer } from './database';

/** Plans made here that never became the record's: given up, or replaced by a decision. */
export async function dropUnsentPlans(w: Writer, entity: PlanRevision['entity'], id: UUID): Promise<void> {
  const first = await w.get<{ at: string | null }>(
    'SELECT min(valid_from) AS at FROM plan_revisions WHERE entity = ? AND entity_id = ? AND version IS NULL',
    entity,
    id,
  );
  if (!first?.at) return;
  await w.run('DELETE FROM plan_revisions WHERE entity = ? AND entity_id = ? AND version IS NULL', entity, id);
  await rewindDue(w, Date.parse(first.at));
}

/** Forgets what was worked out after a moment. `refreshDue` fills it in again. */
export async function rewindDue(w: Writer, moment: number): Promise<void> {
  const to = new Date(moment).toISOString();
  const meta = await w.get<{ until: string | null }>('SELECT calculated_until AS until FROM meta');
  if (!meta?.until || meta.until <= to) return;
  await w.run('DELETE FROM due_doses WHERE scheduled_at > ?', to);
  await w.run('UPDATE meta SET calculated_until = ?', to);
}
