/** What the "?" sheet shows. `mod` becomes Ctrl or ⌘. */
export const KEYMAP: { title: string; keys: [keys: string[], does: string][] }[] = [
  { title: 'Anywhere', keys: [
    [['mod+K'], 'Search or do anything'], [['C'], 'Ask for something'], [['N'], 'Next thing that needs you'],
    [['G', 'G'], 'Chat'], [['G', 'N'], 'Needs you'], [['G', 'M'], 'Live map'], [['G', 'J'], 'All jobs'], [['G', 'C'], 'Crew'], [['G', 'H'], 'History'], [['Esc'], 'Close the job beside the chat'], [['?'], 'Show these keys'],
  ] },
  { title: 'In a list', keys: [[['J'], 'Down'], [['K'], 'Up'], [['Enter'], 'Open'], [['H'], 'Set aside until it changes'], [['Esc'], 'Back']] },
  { title: 'In a job', keys: [
    [['1'], 'Review'], [['2'], 'Plan'], [['3'], 'Work'], [['4'], 'Changes'], [['5'], 'Talk'], [['R'], 'Ask for changes'], [['M'], 'Go to what you can decide. Enter confirms'],
  ] },
  { title: 'While reading changes', keys: [[['V'], 'Mark a file as viewed'], [[']'], 'Next change'], [['['], 'Previous change']] },
  { title: 'While writing', keys: [[['mod+Enter'], 'Send'], [['Esc'], 'Leave the box. What you wrote is kept']] },
];
