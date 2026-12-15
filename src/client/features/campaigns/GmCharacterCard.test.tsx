import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import type { CharacterDetail } from '../../../shared/schemas/character.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { GmCharacterCard } from './GmCharacterCard.tsx';

it('hides attributes when linked mechanics are unavailable', () => {
  const character = {
    id: 'character-1',
    name: 'Marin Vale',
    portraitAssetId: null,
    campaignId: 'campaign-1',
    st: 11,
    dx: 12,
    iq: 13,
    ht: 14,
    libraryEffectsKnown: false,
    campaignName: 'The Long March',
  } as unknown as CharacterDetail;

  render(
    <MemoryRouter>
      <ToastProvider>
        <GmCharacterCard character={character} />
      </ToastProvider>
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { level: 2, name: 'Marin Vale' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'The Long March' })).not.toBeInTheDocument();
  expect(screen.queryByText(/^Campaign:/)).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Calculated stats and rolls are paused');
  expect(screen.queryByText(/\b(?:ST 11|DX 12|IQ 13|HT 14)\b/)).not.toBeInTheDocument();
});

it('does not claim a character has no conditions when combat state is not loaded', () => {
  const character = {
    id: 'character-1',
    name: 'Marin Vale',
    portraitAssetId: null,
    campaignId: 'campaign-1',
    st: 11,
    dx: 12,
    iq: 13,
    ht: 14,
    techLevel: null,
    combat: null,
    encumbrance: { dodgePenalty: 0 },
    derived: {
      hp: 11,
      fp: 11,
      basicMove: 5,
      dodge: 8,
      will: 13,
      per: 13,
      effectiveSt: 11,
      effectiveDx: 12,
      effectiveIq: 13,
      effectiveHt: 14,
    },
  } as unknown as CharacterDetail;
  render(
    <MemoryRouter>
      <ToastProvider>
        <GmCharacterCard character={character} />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(screen.getByText('Combat state not loaded')).toBeVisible();
  expect(screen.queryByText('No active conditions')).not.toBeInTheDocument();
});
