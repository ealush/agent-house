import type { ExecutionHost } from './api.ts';
import { cantStart } from './machines.ts';

/**
 * Which machine of the House: '' is the ah itself, first. One that can't be used now is listed, not
 * to be picked. `starting`: for a new session, which a draining machine takes none of. With the last
 * machine gone while it's chosen, the ah itself is there to go back to.
 */
export function MachineSelect({ machines, value, onChange, starting = false, className, id }: { machines: ExecutionHost[]; value: string; onChange: (machine: string) => void; starting?: boolean; className?: string; id?: string }) {
  return (
    <select id={id} className={className} aria-label="Machine" value={value} onChange={(e) => onChange(e.target.value)}>
      {value && !machines.some((m) => m.id === value) && <option value={value}>A machine that’s gone</option>}
      {!machines.some((m) => m.kind === 'local') && <option value="">This host</option>}
      {machines.map((m) => {
        const no = m.kind === 'local' || (!starting && m.online) ? null : cantStart(m);
        return (
          <option key={m.id} value={m.kind === 'local' ? '' : m.id} disabled={!!no}>
            {m.name}
            {no ? ` (${no.toLowerCase()})` : ''}
          </option>
        );
      })}
    </select>
  );
}
