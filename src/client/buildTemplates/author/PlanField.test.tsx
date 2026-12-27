import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { readPlan } from '../../../shared/domain/entryText/buildTemplates/index.ts';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { LIBRARY_SECTIONS } from '../../../shared/schemas/campaignLibrary.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { type DraftScope, draftScopeKey } from '../../drafts/draftStore.ts';
import { useWorkingDraft } from '../../drafts/useWorkingDraft.ts';
import { tokenStore } from '../../lib/tokenStore.ts';
import { PlanField } from './PlanField.tsx';
import { applyEdit, insertRows, newRow, shiftRows } from './planEditing.ts';

const traits = ['8', '12'].map((page, edition) => ({
  name: 'Quay Sense',
  kind: 'advantage',
  sourceId: `00000000-0000-4000-8000-0000000000c${edition}`,
  sourceLocator: page,
}));
const context: EntryContext = {
  sources: [
    { id: '00000000-0000-4000-8000-0000000000c0', name: 'Harbor Code', abbreviation: 'HC' },
    { id: '00000000-0000-4000-8000-0000000000c1', name: 'Far Coast', abbreviation: 'FC' },
  ],
  names: Object.fromEntries(
    LIBRARY_SECTIONS.map((section) => [section, []]),
  ) as unknown as EntryContext['names'],
  entries: (section) => (section === 'traits' ? traits : []),
};

const field = () => screen.getByRole('combobox', { name: 'Plan' }) as HTMLTextAreaElement;
function Held({ initial = '' }: { initial?: string }) {
  const [text, setText] = useState(initial);
  return (
    <MemoryRouter>
      <PlanField text={text} context={context} onChange={setText} />
      <output>{text}</output>
    </MemoryRouter>
  );
}
const caretAt = (position: number) => {
  field().focus();
  field().setSelectionRange(position, position);
};

describe('editing the levels of a plan', () => {
  const applied = (text: string, edit: ReturnType<typeof newRow>) => [
    applyEdit(text, edit),
    edit.select[0],
  ];

  it('keeps the level on Enter, goes deeper under a group, and steps out from an empty row', () => {
    expect(applied('  DX +1', newRow('  DX +1', 7))).toEqual(['  DX +1\n  ', 10]);
    expect(applied('Choose 1:', newRow('Choose 1:', 9))).toEqual(['Choose 1:\n  ', 12]);
    expect(applied('Choose 1:\n  ', newRow('Choose 1:\n  ', 12))).toEqual(['Choose 1:\n', 10]);
  });

  it('indents and outdents the selected rows', () => {
    const text = 'Choose 1:\nDX +1\nIQ +1';
    const indented = applyEdit(text, shiftRows(text, 12, 20, 1));
    expect(indented).toBe('Choose 1:\n  DX +1\n  IQ +1');
    expect(applyEdit(indented, shiftRows(indented, 0, indented.length, -1))).toBe(text);
  });

  it('writes an example at the caret’s level with a row ready under a group', () => {
    expect(applyEdit('', insertRows('', 0, ['Choose 1:']))).toBe('Choose 1:\n  ');
    expect(applyEdit('Choose 1:', insertRows('Choose 1:', 9, ['DX +1']))).toBe(
      'Choose 1:\n  DX +1',
    );
    expect(applyEdit('IQ 12\nHT 11', insertRows('IQ 12\nHT 11', 2, ['DX +1']))).toBe(
      'IQ 12\nDX +1\nHT 11',
    );
  });
});

describe('the Plan field', () => {
  it('builds a readable group from an example, Enter and typing', () => {
    render(<Held />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose 1:' }));
    expect(field()).toHaveValue('Choose 1:\n  ');
    fireEvent.change(field(), { target: { value: 'Choose 1:\n  DX +1' } });
    caretAt(field().value.length);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(field()).toHaveValue('Choose 1:\n  DX +1\n  ');
    fireEvent.change(field(), { target: { value: `${field().value}IQ +1` } });
    expect(readPlan(field().value, context).ok).toBe(true);
    expect(field()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('replaces a selection on Enter without indenting the following unselected row', () => {
    render(<Held initial={'Choose 1:\n  DX 11 or IQ 12\nHT 11'} />);
    const input = field();
    input.focus();
    input.setSelectionRange(input.value.indexOf(' or '), input.value.indexOf('IQ'));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('Choose 1:\n  DX 11\n  IQ 12\nHT 11');
    input.setSelectionRange(input.value.indexOf('  DX'), input.value.indexOf('HT'));
    fireEvent.click(screen.getByRole('button', { name: 'Indent row' }));
    expect(input).toHaveValue('Choose 1:\n    DX 11\n    IQ 12\nHT 11');
  });

  it('indents the row the caret is in without a Tab key', () => {
    render(<Held initial={'Choose 1:\nDX +1'} />);
    caretAt(12);
    fireEvent.click(screen.getByRole('button', { name: 'Indent row' }));
    expect(field()).toHaveValue('Choose 1:\n  DX +1');
  });

  it('offers each edition and applies the one chosen', () => {
    render(<Held initial="Quay Sense" />);
    expect(screen.getByText('Which book? Choose an edition.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quay Sense [FC12]' }));
    expect(field()).toHaveValue('Quay Sense [FC12]');
    expect(screen.queryByText('Which book? Choose an edition.')).not.toBeInTheDocument();
  });
});

describe('an unsaved plan', () => {
  const scope: DraftScope = {
    campaignId: 'c1',
    characterId: null,
    kind: 'library.build_templates',
    target: { creationKey: 'new' },
  };
  const latest = { plan: '' };
  beforeEach(() => {
    localStorage.clear();
    tokenStore.write({
      accessToken: `h.${btoa(JSON.stringify({ sub: 'a1' }))}.s`,
      refreshToken: 'refresh',
      accessTokenExpiresIn: 900,
    });
  });

  function Drafted() {
    const draft = useWorkingDraft({ scope, latest, label: 'new template', persistDelayMs: 0 });
    return draft.loaded ? (
      <PlanField
        text={String(draft.values?.plan ?? '')}
        context={context}
        onChange={(plan) => draft.setValues({ plan })}
      />
    ) : null;
  }

  it('comes back exactly as typed, its indents and mistakes included', async () => {
    const typed = 'Choose 1:\n  DX +1\n  Quay Sense';
    const first = render(<Drafted />);
    await waitFor(() => expect(field()).toBeInTheDocument());
    act(() => {
      fireEvent.change(field(), { target: { value: typed } });
    });
    await waitFor(async () =>
      expect(await getLocalDb().workingDrafts.get(draftScopeKey('a1', scope))).toBeDefined(),
    );
    first.unmount();
    render(<Drafted />);
    await waitFor(() => expect(field()).toHaveValue(typed));
  });
});
