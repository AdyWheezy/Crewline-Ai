# The parts the interface is made of

Import from the file, for example `import { Button } from '../../ui/Button.tsx'`. There is no index file, so a page only loads what it uses.

| File | Gives you | Use it for |
|---|---|---|
| `Button` | `Button` (`look`: main, plain, quiet, danger, you; `busy`; `why`) | Verbs. `why` says why it can't be used now. `you` is only for something waiting on a person |
| `IconButton` | `IconButton` (`label`, `keys`) | Dense toolbars |
| `Tabs` | `Tabs`, `TabPanel` | Views of the same thing |
| `Menu` | `Menu`, `MenuItem`, `MenuChoices`, `MenuLine`, `MenuLabel` | Actions behind a button |
| `Select`, `Combobox` | One of a few, one of many (`free` accepts what was typed) | |
| `Switch` | `Switch` | On or off, at once |
| `TextField` | `TextField`, `TextArea`, `Grow`, `Field`, `FIELD` | Words. Give `error` the server's sentence |
| `Dialog` | `Dialog`, `Sheet` | A decision, or something to read beside the page |
| `confirm` | `await confirm({ title, about, yes, danger })` | Before something hard to undo |
| `Row` | `Row`, `stepRow` | Every list. J and K work by themselves |
| `Strand` | `Strand` with `strokesOf(job, tasks, asking)` from `state/say.ts` | A job as a drawing |
| `StateMark` | `StateMark` | A shape for a state, beside its word |
| `Badge` | `Badge`, `Count` | One word that sets a thing apart, or how many |
| `Quiet` | `EmptyLine`, `Skeleton`, `Problem` | Nothing here, nothing known yet, didn't load |
| `Page` | `Page`, `Section` | The frame of a full-width page |
| `RelativeTime` | `RelativeTime` (`as`: age, ago, moment) | Any time |
| `Markdown` | `Markdown` | Words from people and agents. Never raw HTML |
| `CodeBlock` | `CodeBlock`, `CopyButton` | Commands and output |
| `Tooltip`, `Kbd` | | A few words, a key |

## Rules

- Colours, sizes and radii come only from `styles/app.css`: `bg-field` `bg-sheet` `bg-raised` `bg-sunk` `bg-hover`, `border-line` `border-line-strong`, `text-ink` `text-ink-2` `text-ink-3`,
  `text-title` `text-read` `text-ui` `text-small` `text-key` `text-code`, `font-normal` `font-mid` `font-strong`, `rounded-control` `rounded-menu`.
- Yellow means "you". Green and red are only for checks, merges and diffs. Blue is only for links and focus.
- Separate with a change of surface first, one line second, a box last. No cards inside cards.
- Movement means something happened. Nothing loops or pulses.

## Data

- Read with `useApp((s) => s.data.job[id])`, by id. Lists come from `state/select.ts`, sentences from `state/say.ts`.
- Do with `act('job.pause', { id, paused })`: it shows the result at once and puts it back if the server refuses. It never throws.
- Ask with `useAsk('candidate.diff', { id }, { forever: true })`. Follow a run with `useRun(runId)`. Open a job with `useJobRows(id)`, then read its rows from the store.
- Say with `toast('Set aside', { undo })`. Keys with `useKeys({ r: … })`. Permission with `useCan('admin')`.
- Try every state without a server at `/preview` while developing.
