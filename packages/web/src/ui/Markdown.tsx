import { Lexer, type Token, type Tokens } from 'marked';
import { memo, useMemo, type ReactNode } from 'react';
import { cx } from '../lib/cx.ts';
import { safeUrl, plain } from '../lib/markdown.ts';
import { CodeBlock } from './CodeBlock.tsx';

/** Words from people and agents. Becomes React elements, never HTML: a tag in the text is shown as text, and pictures from elsewhere stay links. */
export const Markdown = memo(function Markdown({ text, small, className }: { text: string; small?: boolean; className?: string }) {
  const blocks = useMemo(() => new Lexer({ gfm: true, breaks: true }).lex(text), [text]);
  return <div className={cx('flex max-w-[66ch] flex-col gap-3', small ? 'text-ui' : 'text-read', className)}>{blocks.map((t, i) => <Block key={i} token={t} raw={t.raw} />)}</div>;
});

const HEAD: Record<number, string> = { 1: 'text-read font-strong', 2: 'text-read font-strong', 3: 'text-ui font-strong' };
/** While a message is still being written only its last block changes, so only that one is drawn again. */
const Block = memo(function Block({ token }: { token: Token; raw: string }): ReactNode {
  switch (token.type) {
    case 'space': case 'def': return null;
    case 'heading': { const t = token as Tokens.Heading; return <p role="heading" aria-level={Math.min(6, t.depth + 2)} className={cx('mt-1', HEAD[t.depth] ?? 'text-ui font-strong')}>{inline(t.tokens)}</p>; }
    case 'paragraph': return <p>{inline((token as Tokens.Paragraph).tokens)}</p>;
    case 'code': return <CodeBlock text={(token as Tokens.Code).text} diff={(token as Tokens.Code).lang === 'diff'} />;
    case 'blockquote': return <blockquote className="flex flex-col gap-3 pl-4 text-ink-2">{(token as Tokens.Blockquote).tokens.map((t, i) => <Block key={i} token={t} raw={t.raw} />)}</blockquote>;
    case 'hr': return <hr />;
    case 'list': {
      const t = token as Tokens.List, items = t.items.map((item, i) => (
        <li key={i} className={cx('pl-1', item.task && 'list-none')}>
          {item.task && <span>{item.checked ? '[x] ' : '[ ] '}</span>}
          {item.tokens.filter((c) => c.type !== 'checkbox').map((c, j) => (c.type === 'text' ? <span key={j}>{inline((c as Tokens.Text).tokens ?? [c])}</span> : <Block key={j} token={c} raw={c.raw} />))}
        </li>
      ));
      return t.ordered ? <ol start={Number(t.start) || 1} className="flex list-decimal flex-col gap-1 pl-6">{items}</ol> : <ul className="flex list-disc flex-col gap-1 pl-5">{items}</ul>;
    }
    case 'table': {
      const t = token as Tokens.Table;
      return <div className="overflow-x-auto"><table className="text-ui"><thead><tr>{t.header.map((c, i) => <th key={i} className="border-b py-1.5 pr-4 text-left font-strong">{inline(c.tokens)}</th>)}</tr></thead>
        <tbody>{t.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="border-b py-1.5 pr-4 align-top">{inline(c.tokens)}</td>)}</tr>)}</tbody></table></div>;
    }
    default: return <p className="whitespace-pre-wrap">{'tokens' in token && token.tokens ? inline(token.tokens) : token.raw}</p>;
  }
}, (a, b) => a.raw === b.raw && a.token.type === b.token.type);

function inline(tokens: readonly Token[]): ReactNode {
  return tokens.map((token, i): ReactNode => {
    switch (token.type) {
      case 'strong': return <strong key={i}>{inline((token as Tokens.Strong).tokens)}</strong>;
      case 'em': return <em key={i}>{inline((token as Tokens.Em).tokens)}</em>;
      case 'del': return <del key={i}>{inline((token as Tokens.Del).tokens)}</del>;
      case 'codespan': return <code key={i} className="rounded-control bg-sunk px-1 py-px">{(token as Tokens.Codespan).text}</code>;
      case 'br': return <br key={i} />;
      case 'link': { const t = token as Tokens.Link; return <SafeLink key={i} href={t.href}>{inline(t.tokens)}</SafeLink>; }
      // Loading a picture from elsewhere would tell its owner who is reading.
      case 'image': { const t = token as Tokens.Image; return <SafeLink key={i} href={t.href}>{t.text || t.href}</SafeLink>; }
      case 'text': case 'escape': { const t = token as Tokens.Text; return t.tokens ? <span key={i}>{inline(t.tokens)}</span> : plain(t.text); }
      default: return token.raw;
    }
  });
}
function SafeLink({ href, children }: { href: string; children: ReactNode }) {
  const url = safeUrl(href);
  return url ? <a href={url} target="_blank" rel="noreferrer noopener" className="text-link underline underline-offset-2">{children}</a> : <span>{children}</span>;
}
