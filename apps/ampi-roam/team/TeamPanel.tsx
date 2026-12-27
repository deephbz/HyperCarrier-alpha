// Session-owned run states only. A worker going idle says nothing about its assignment.
import { NO_TIME, type SessionId } from '@earendil-works/pi-roam/v1';
import type { SubagentRow } from '@earendil-works/pi-roam/v1/sessions';
import { useSessionAgent } from '@earendil-works/pi-roam/v1/web/sessions';
import { useState } from 'react';
import css from './team.module.css';

type Props = {
  session: string;
  conversation: string;
  onChoose?: (conversation: string) => void;
  /** A secondary action per member: read its conversation elsewhere (the Rarebit pane). */
  onRead?: (conversation: string) => void;
};

const lists = ['subagents', 'archivedSubagents'] as const;

function runLabel({ run, lastActivityAt }: SubagentRow) {
  switch (run.kind) {
    case 'busy': return 'Working';
    case 'idle': return lastActivityAt === NO_TIME ? 'Starting' : 'Idle';
    case 'failed': return 'Run failed';
    case 'stopped': return 'Stopped';
  }
}

export function TeamPanel({ session, conversation, onChoose, onRead }: Props) {
  const hold = useSessionAgent(session as SessionId, lists);
  if (hold.kind === 'loading') return null;
  if (hold.kind !== 'ready') return <p role="status">Subagent activity unavailable.</p>;
  const { subagents, archivedSubagents } = hold.held.data;
  if (!subagents.rows.length && !archivedSubagents.rows.length) return null;
  return <Roster key={session} conversation={conversation} onChoose={onChoose} onRead={onRead}
    rows={subagents.rows} archived={archivedSubagents.rows} />;
}

type RosterProps = Omit<Props, 'session'> & { rows: readonly SubagentRow[]; archived: readonly SubagentRow[] };
function Roster({ rows, archived, conversation, onChoose, onRead }: RosterProps) {
  const [open, toggle] = useState(false);
  const [query, search] = useState('');
  const compact = rows.length > 2 || archived.length > 0;
  const current = rows.find(row => row.conversation === conversation);
  const selected = current ?? archived.find(row => row.conversation === conversation);
  const working = rows.filter(row => row.run.kind === 'busy').length;
  const failed = rows.filter(row => row.run.kind === 'failed').length;
  const term = query.trim().toLowerCase();
  const matches = (row: SubagentRow) => `${row.name ?? ''} ${row.conversation} ${runLabel(row)}`.toLowerCase().includes(term);

  function worker(row: SubagentRow, past = false) {
    // Names can be reused after archival. Navigation always uses the conversation key.
    const name = past && row.name ? `${row.name} · ${row.conversation}` : row.name || row.conversation;
    return <li key={row.conversation} aria-current={row === selected || undefined}>
      {onChoose ? <button type="button" onClick={() => {
        toggle(false);
        search('');
        onChoose(row.conversation);
      }}><bdi>{name}</bdi></button> : <bdi>{name}</bdi>}
      <small>{runLabel(row)}</small>
      {onRead && <button type="button" className={css.read} data-ampi-read={row.conversation}
        aria-label={`Read ${name} in Rarebit`} onClick={() => onRead(row.conversation)}>Read</button>}
    </li>;
  }

  const activeHits = compact && open ? rows.filter(matches) : rows;
  const archivedHits = compact && open ? archived.filter(matches) : [];
  return <section className={css.team} aria-label="Subagent activity">
    <div className={css.line}>
      <strong>Subagents · {rows.length}</strong>
      {!compact ? <ul className={css.inline}>{rows.map(row => worker(row))}</ul> : <>
        <small>{working} working{failed > 0 && ` · ${failed} failed`}{archived.length > 0 && ` · ${archived.length} archived`}</small>
        <button type="button" aria-expanded={open} onClick={() => { toggle(!open); search(''); }}>
          {open ? 'Close subagents' : 'Choose subagent'}
        </button>
      </>}
    </div>
    {compact && selected && <div className={css.current}>
      {current ? 'Viewing' : 'Viewing archived'} · <bdi>{selected.name || selected.conversation}</bdi> · {runLabel(selected)}
    </div>}
    {compact && open && <>
      <input type="search" value={query} aria-label="Find subagent" placeholder="Find by name, conversation or status"
        onChange={e => search(e.currentTarget.value)} />
      <div className={css.results}>
        {activeHits.length > 0 && <ul>{activeHits.map(row => worker(row))}</ul>}
        {archivedHits.length > 0 && <>
          <strong>Archived subagents · {archivedHits.length}</strong>
          <ul>{archivedHits.map(row => worker(row, true))}</ul>
        </>}
        {!activeHits.length && !archivedHits.length && <p role="status">No matching subagents.</p>}
      </div>
    </>}
  </section>;
}
