import { explain, oneClause, what, when } from './clauses.ts';
import { plainLine, publicationLines, refused, understood } from './common.ts';
import { type EntryLine, entryLine } from './contract.ts';

const signLine = entryLine<true>({
  id: 'form',
  label: 'Type',
  owns: ['isSignLanguage'],
  examples: [{ text: 'Sign language', means: 'It is signed, so it has no written form.' }],
  marks: oneClause(() =>
    explain([[what('Sign language', 'type'), when('no written form', 'has')]]),
  ),
  rules: (entry) => (entry.isSignLanguage === true ? [true] : []),
  write: () => 'Sign language',
  read: (text) =>
    /^(?:a )?sign(?:ed)? language$/i.test(plainLine(text))
      ? understood(true)
      : refused(text, 'Write “Sign language”, or leave this line out for any other language.', [
          { label: 'It is a sign language', text: 'Sign language' },
        ]),
  fields: (rules) => ({ isSignLanguage: rules.length > 0 }),
});

export const languageLines: readonly EntryLine[] = [signLine, ...publicationLines];
