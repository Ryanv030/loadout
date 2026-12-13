import { Blocks, Braces, Cloud, CodeXml, Database, FileText, GitBranch, Globe, Mail, MessagesSquare, Palette, Search, Terminal, Waypoints } from 'lucide-react';

import type { CatalogServerItem } from './catalog';
import { ProductMark, sharedMark } from './marks';

const icons = [
  [/git|source|repo/, GitBranch, 'ink'],
  [/cloud|hosting/, Cloud, 'sky'],
  [/postgre|sql|data|redis/, Database, 'green'],
  [/chat|message/, MessagesSquare, 'plum'],
  [/mail|inbox/, Mail, 'coral'],
  [/drive|doc|notes/, FileText, 'sand'],
  [/design|color/, Palette, 'plum'],
  [/browser|web/, Globe, 'green'],
  [/search|fetch/, Search, 'sand'],
  [/api|json/, Braces, 'sky'],
  [/code|dev/, CodeXml, 'iris'],
] as const;

export function ServerIcon({ rows }: { rows: CatalogServerItem[] }) {
  const mark = sharedMark(rows);
  if (mark) return <ProductMark src={mark} />;
  if (rows.length > 1) return <span className="lo-icon" data-color="iris"><Blocks size={18} aria-hidden /></span>;
  const row = rows[0];
  const match = icons.find(([pattern]) => pattern.test(row.name));
  const Icon = match?.[1] ?? (row.local ? Terminal : Waypoints);
  return <span className="lo-icon" data-color={match?.[2] ?? (row.local ? 'green' : 'iris')}><Icon size={18} strokeWidth={2.1} aria-hidden /></span>;
}

export function Mark() {
  return (
    <svg viewBox="0 0 48 48" width="42" height="42" fill="none" aria-hidden>
      {[16, 8, 0].map(offset => (
        <g key={offset} transform={'translate(0 ' + offset + ')'} stroke="var(--lo-ink)" strokeWidth="2" strokeLinejoin="round">
          <path d="M4 13 24 3l20 10v5L24 28 4 18Z" fill="var(--lo-ink)" />
          <path d="m4 13 20 10 20-10v4L24 27 4 17Z" fill="#ed672f" />
          <path d="M4 13 24 3l20 10-20 10Z" fill={offset ? 'var(--lo-paper)' : '#ff8d4e'} />
          {!offset && <path d="m16 13 8-4 8 4-8 4Z" fill="#fff7e8" stroke="none" />}
        </g>
      ))}
    </svg>
  );
}

export function Machine({ warning = false, vault = false }: { warning?: boolean; vault?: boolean }) {
  return (
    <svg className="lo-machine" viewBox="0 0 210 130" fill="none" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
      <path d="m23 90 75 35 94-45-78-35Z" fill="#231843" opacity=".09" />
      <g stroke="#272539" strokeWidth="2">
        {[58, 36, 14].map((top, index) => (
          <g key={top} transform={'translate(45 ' + top + ')'}>
            <path d="m0 29 60-28 60 28v15L60 72 0 44Z" fill="#38364c" />
            <path d="m0 29 60 28v15L0 44Z" fill={index === 2 ? '#ff8d4e' : '#fefbf4'} />
            <path d="M0 29 60 1l60 28-60 28Z" fill={index === 2 ? '#ffac75' : '#d0ccdf'} />
            <path d="m9 29 51-24 51 24-51 24Z" stroke="#fff" opacity=".48" strokeWidth="1.5" />
            <path d="m8 40 24 11" strokeWidth="3" />
            <path d="m72 59 37-17" stroke="#77738b" strokeWidth="3" />
            <circle cx="48" cy="55" r="3.3" fill={warning ? '#ffcc56' : '#78e6bc'} strokeWidth="1.6" />
          </g>
        ))}
        <path d="m85 43 20-10 20 10-20 10Z" fill="#fff5db" />
        {vault ? <path d="m99 43 6-3 6 3-6 3Z" fill="#272539" /> : <path d="m100 43 5-2 5 2-5 2Z" fill="#ff7d3e" />}
        <path d="M182 18v14m-7-7h14M28 54v8m-4-4h8" stroke="var(--lo-ink)" />
      </g>
    </svg>
  );
}
