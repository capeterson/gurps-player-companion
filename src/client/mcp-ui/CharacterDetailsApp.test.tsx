import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  bladeId,
  bladeName,
  mcpCharacter,
  mcpMinimalCharacter,
} from '../../../tests/fixtures/mcp-character.ts';
import { ToastProvider } from '../lib/toast.tsx';
import { CharacterDetailsApp } from './CharacterDetailsApp.tsx';

function show(data = mcpCharacter()) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <CharacterDetailsApp data={data} error={null} />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('embedded character details', () => {
  it('renders authoritative effective stats and the existing read-only skill details', async () => {
    show();
    expect(screen.getByRole('heading', { name: 'MCP Test Hero' })).toBeVisible();
    const strength = screen.getByText('ST', { exact: true }).parentElement;
    if (!strength) throw new Error('Missing ST display');
    expect(within(strength).getByText('15')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    expect(screen.queryByRole('heading', { name: /^Attributes$/ })).toBeNull();
    expect(screen.getByText('Broadsword')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View Broadsword' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View Broadsword' }));
    expect(await screen.findByText('blade', { selector: 'strong' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '+ Add skill' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Broadsword name' })).toBeNull();
  });

  it('reuses nested inventory rows and opens read-only item details', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Inventory' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand contents' }));
    expect(screen.getByText(bladeName)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: `View ${bladeName}` }));
    expect(await screen.findByText('balanced', { selector: 'strong' })).toBeVisible();
    expect(screen.getByText(/Damage sw\+1 cut/)).toBeVisible();
    expect(screen.queryByRole('button', { name: `Edit ${bladeName}` })).toBeNull();
  });

  it('minimal views expose only public identity and replace full details', async () => {
    const view = show();
    view.rerender(
      <MemoryRouter>
        <ToastProvider>
          <CharacterDetailsApp data={mcpMinimalCharacter()} error={null} />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText(/Limited view/)).toBeVisible();
    expect(await screen.findByText('Public description')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Skills' })).toBeNull();
    expect(screen.queryByText('ST')).toBeNull();
    expect(screen.queryByText('Broadsword')).toBeNull();
  });

  it('failure clears the character and offers an explicit refresh', () => {
    const view = show();
    view.rerender(
      <MemoryRouter>
        <ToastProvider>
          <CharacterDetailsApp data={null} error="Access denied" refresh={() => undefined} />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Access denied');
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeVisible();
    expect(screen.queryByText('MCP Test Hero')).toBeNull();
  });

  describe('embedded inventory links', () => {
    const stoneId = '0193b3c0-f1f0-7000-8000-00000000a0f1';
    const stoneName = 'Moonlit powerstone';
    function withStone() {
      const base = mcpCharacter();
      const blade = base.inventory.find((item) => item.id === bladeId);
      if (!blade) throw new Error('Missing blade');
      return {
        ...base,
        inventory: [
          ...base.inventory,
          {
            ...blade,
            id: stoneId,
            name: stoneName,
            parentId: blade.parentId,
            weaponData: null,
            powerstoneData: { maxEnergy: 10, currentEnergy: 4 },
          },
        ],
      };
    }

    it('opens Inventory, expands the closed container and highlights the target, repeatedly', async () => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      show(withStone());
      fireEvent.click(screen.getByRole('button', { name: 'Magic' }));
      const link = screen.getByRole('link', { name: stoneName });
      fireEvent.click(link);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Inventory' })).toHaveAttribute(
          'aria-current',
          'page',
        ),
      );
      expect(await screen.findByText(stoneName)).toBeVisible();
      expect(document.getElementById(`inventory-${stoneId}`)).not.toBeNull();
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: `Edit ${stoneName}` })).toBeNull();

      // The same link followed again from another section re-reveals and re-scrolls.
      fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
      fireEvent.click(screen.getByRole('button', { name: 'Magic' }));
      fireEvent.click(screen.getByRole('link', { name: stoneName }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Inventory' })).toHaveAttribute(
          'aria-current',
          'page',
        ),
      );
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    });

    it('stays put and clears the hash when the linked item does not exist', () => {
      render(
        <MemoryRouter initialEntries={['/#inventory-missing']}>
          <ToastProvider>
            <CharacterDetailsApp data={withStone()} error={null} />
          </ToastProvider>
        </MemoryRouter>,
      );
      expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.getByRole('heading', { name: 'Attributes' })).toBeVisible();
      expect(window.location.hash).toBe('');
    });
  });
});
