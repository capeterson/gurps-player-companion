import { plainLine, refused, understood } from './common.ts';
import { type EntryLine, entryLine } from './contract.ts';
import { exactLine, proseLine, readProse } from './exactLine.ts';

const abbreviationLine = exactLine<string>({
  id: 'abbreviation',
  label: 'Abbreviation',
  owns: ['abbreviation'],
  required: '',
  examples: [{ text: 'MA', means: 'Entries cite this book as MA, then the page: MA65.' }],
  marks: { plain: 'How entries cite the book.' },
  rules: (entry) => [String(entry.abbreviation)],
  forms: (text) => (/[\r\n]/.test(text) ? [] : [text]),
  read: (text) => readProse(text, 40),
  fields: ([abbreviation]) => ({ abbreviation }),
});
const editionLine = proseLine({
  id: 'bookEdition',
  label: 'Edition',
  field: 'edition',
  max: 160,
  examples: [
    { text: 'Fourth Edition', means: 'Tells two printings with the same abbreviation apart.' },
  ],
  marks: { plain: 'Tells two printings apart.' },
});
const STANDARD = 100;
const priorityLine = entryLine<number>({
  id: 'priority',
  label: 'Priority',
  owns: ['priority'],
  examples: [
    {
      text: '10',
      means: `Offered before books with a higher number. Without this line it is ${STANDARD}.`,
    },
  ],
  marks: { plain: 'Only orders which book is offered first.' },
  rules: (entry) => {
    const priority = Number(entry.priority ?? STANDARD);
    return priority === STANDARD ? [] : [priority];
  },
  write: (priority) => String(priority),
  read: (text) => {
    const typed = plainLine(text);
    return /^\d{1,6}$/.test(typed) && Number(typed) <= 100_000
      ? understood(Number(typed))
      : refused(text, 'Write a whole number from 0 to 100000. Lower numbers are offered first.');
  },
  fields: ([priority]) => ({ priority: priority ?? STANDARD }),
});

export const sourceLines: readonly EntryLine[] = [abbreviationLine, editionLine, priorityLine];
