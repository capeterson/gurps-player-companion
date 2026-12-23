import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { CampaignLibraryHelpPage } from './CampaignLibraryHelpPage.tsx';

vi.mock('../../hooks/useAppHeaderBottom.ts', () => ({ useAppHeaderBottom: () => 48 }));

function Location() {
  const location = useLocation();
  return (
    <output aria-label="Current location">{`${location.pathname}${location.search}${location.hash}`}</output>
  );
}

describe('CampaignLibraryHelpPage', () => {
  it('routes to a section anchor and returns to the selected campaign library', async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    render(
      <MemoryRouter initialEntries={['/help/library?campaign=campaign-7']}>
        <Location />
        <CampaignLibraryHelpPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('link', { name: 'Back to library' })).toHaveAttribute(
      'href',
      '/campaigns/campaign-7/library',
    );
    const effectsLink = await screen.findByRole('link', {
      name: 'Temporary effects',
    });
    fireEvent.click(effectsLink);
    const heading = await screen.findByRole('heading', {
      name: 'Temporary effects',
    });

    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByLabelText('Current location')).toHaveTextContent(
      '/help/library?campaign=campaign-7#temporary-effects',
    );
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  });

  it('lists the lines of every category with their examples', async () => {
    render(
      <MemoryRouter initialEntries={['/help/library']}>
        <CampaignLibraryHelpPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('Skills', { selector: 'summary' }));
    expect(screen.getAllByText('First Aid or Physician', { exact: false })[0]).toBeVisible();
    expect(screen.getByText('Either skill is enough.')).toBeVisible();
  });
});
