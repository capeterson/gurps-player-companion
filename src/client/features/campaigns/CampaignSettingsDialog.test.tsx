import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { normalizeHouseRuleSettings } from '../../../shared/domain/campaignRules.ts';
import { type CampaignOut, campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { ApiError, api } from '../../lib/api.ts';
import { CampaignSettingsDialog } from './CampaignSettingsDialog.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
vi.mock('../../lib/toast.tsx', () => ({ useToasts: () => ({ push: vi.fn() }) }));
vi.mock('../../components/MediaImage.tsx', () => ({
  MediaImage: () => <input type="file" aria-label="Upload campaign cover" />,
}));
vi.mock('./CampaignMembersPanel.tsx', () => ({ CampaignMembersPanel: () => null }));
vi.mock('./CampaignInvitePanel.tsx', () => ({ CampaignInvitePanel: () => null }));
const campaign = {
  id: 'campaign',
  name: 'Campaign',
  revision: 1,
  ownerId: 'owner',
  members: [],
  manaLevel: 'normal',
  pointTarget: null,
  disadvantageCap: null,
  quirkCap: null,
  techLevel: null,
  enforceAttributeCaps: true,
  shareCharacterSheets: true,
  allowGmCharacterEditing: false,
} as unknown as CampaignOut;
const checkbox = () =>
  screen.getByRole('checkbox', { name: /Armor penetration leaves natural DR intact/ });
beforeEach(() => vi.clearAllMocks());

function setup(
  viewerRole: 'owner' | 'manager' = 'owner',
  campaignOrAvailability: CampaignOut | boolean = campaign,
  availability = true,
) {
  const initialCampaign =
    typeof campaignOrAvailability === 'boolean' ? campaign : campaignOrAvailability;
  const onlineAvailable =
    typeof campaignOrAvailability === 'boolean' ? campaignOrAvailability : availability;
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const onClose = vi.fn();
  const component = (value: CampaignOut, available = onlineAvailable, open = true) => (
    <QueryClientProvider client={client}>
      <CampaignSettingsDialog
        open={open}
        campaign={value}
        viewerRole={viewerRole}
        onlineAvailable={available}
        onClose={onClose}
      />
    </QueryClientProvider>
  );
  return { ...render(component(initialCampaign)), component, onClose };
}

it('defaults on and saves an explicit off selection, retaining the draft through a refetch', async () => {
  vi.mocked(api).mockResolvedValue({ ...campaign, houseRules: { protectNaturalDr: false } });
  const view = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(checkbox()).toBeChecked();
  fireEvent.click(checkbox());
  view.rerender(
    view.component({
      ...campaign,
      houseRules: campaignHouseRules.parse({ protectNaturalDr: true }),
    }),
  );
  expect(checkbox()).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({
          houseRules: expect.objectContaining({
            ruleSet: 'custom',
            protectNaturalDr: false,
          }),
        }),
      }),
    ),
  );
  await waitFor(() => expect(view.onClose).toHaveBeenCalled());
});

it('retains the draft and displays a save failure so it can be retried', async () => {
  vi.mocked(api).mockRejectedValue(new Error('Offline'));
  const view = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  fireEvent.click(checkbox());
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await screen.findByText('Save failed');
  expect(checkbox()).not.toBeChecked();
  expect(view.onClose).not.toHaveBeenCalled();
});

it('lets managers read the rules but reserves edits for the owner', () => {
  setup('manager');
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(checkbox()).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Enforce Legality Class' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
});

it('defaults to enforcing Legality Class and preserves the choice independently of presets', async () => {
  const savedOff = {
    ...campaign,
    enforceLegalityClass: false,
    houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }),
  };
  vi.mocked(api)
    .mockResolvedValueOnce(savedOff)
    .mockResolvedValueOnce({
      ...savedOff,
      enforceLegalityClass: true,
    });
  const first = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const rule = () => screen.getByRole('checkbox', { name: 'Enforce Legality Class' });
  expect(rule()).toBeChecked();
  fireEvent.click(rule());
  const preset = screen.getByRole('combobox', { name: 'House rule set' });
  fireEvent.change(preset, { target: { value: 'j_talisar' } });
  expect(rule()).not.toBeChecked();
  expect(rule()).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(first.onClose).toHaveBeenCalled());
  expect(api).toHaveBeenLastCalledWith(
    '/campaigns/campaign',
    expect.objectContaining({
      body: expect.objectContaining({
        enforceLegalityClass: false,
        houseRules: expect.objectContaining({ ruleSet: 'j_talisar' }),
      }),
    }),
  );

  first.unmount();
  const reopened = setup('owner', savedOff);
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(rule()).not.toBeChecked();
  fireEvent.click(rule());
  expect(screen.getByRole('combobox', { name: 'House rule set' })).toHaveValue('j_talisar');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(reopened.onClose).toHaveBeenCalled());
  expect(api).toHaveBeenLastCalledWith(
    '/campaigns/campaign',
    expect.objectContaining({
      body: expect.objectContaining({
        enforceLegalityClass: true,
      }),
    }),
  );
});

it('preserves the J Talisar bundle when moving from the named set to Custom', async () => {
  vi.mocked(api).mockResolvedValue(campaign);
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));

  const selector = screen.getByRole('combobox', { name: 'House rule set' });
  fireEvent.change(selector, { target: { value: 'j_talisar' } });

  fireEvent.click(screen.getByText('Magic', { selector: 'summary' }));
  const acidMagic = screen.getByRole('checkbox', { name: /Acid magic is forbidden/ });
  expect(checkbox()).toBeChecked();
  expect(acidMagic).toBeChecked();
  expect(acidMagic).toBeDisabled();

  fireEvent.change(selector, { target: { value: 'custom' } });
  expect(checkbox()).toBeChecked();
  expect(acidMagic).toBeChecked();
  expect(acidMagic).toBeEnabled();

  fireEvent.click(acidMagic);
  expect(acidMagic).not.toBeChecked();
  expect(checkbox()).toBeChecked();

  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({
          houseRules: expect.objectContaining({
            ruleSet: 'custom',
            forbidAcidMagic: false,
            forbidDistantBlow: true,
            protectNaturalDr: true,
          }),
        }),
      }),
    ),
  );
});

it('requires owner opt-in for experimental tracking and keeps the choice after a failed save', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(campaign);
  const view = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const tracker = screen.getByRole('checkbox', { name: /Enable turn tracker/ });
  expect(tracker).not.toBeChecked();
  fireEvent.click(tracker);
  view.rerender(view.component({ ...campaign, experimentalTurnTracker: false }));
  expect(tracker).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await screen.findByText('Save failed');
  expect(tracker).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() => expect(view.onClose).toHaveBeenCalled());
  expect(api).toHaveBeenLastCalledWith(
    '/campaigns/campaign',
    expect.objectContaining({
      body: expect.objectContaining({ experimentalTurnTracker: true }),
    }),
  );
});

it('does not let managers enable experimental tracking', () => {
  setup('manager');
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(screen.getByRole('checkbox', { name: /Enable turn tracker/ })).toBeDisabled();
});

it('defaults active effects off, lets the owner enable them, and persists the flag', async () => {
  const enabled = { ...campaign, experimentalActiveEffects: true } as CampaignOut;
  vi.mocked(api).mockResolvedValue(enabled);
  const view = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const activeEffects = screen.getByRole('checkbox', { name: /^Enable active effects/ });
  expect(activeEffects).not.toBeChecked();
  fireEvent.click(activeEffects);
  expect(activeEffects).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({ experimentalActiveEffects: true }),
      }),
    ),
  );
  await waitFor(() => expect(view.onClose).toHaveBeenCalled());
});

it('lets the owner disable active effects for a campaign that already has them enabled', async () => {
  vi.mocked(api).mockResolvedValue({ ...campaign, experimentalActiveEffects: false });
  setup('owner', { ...campaign, experimentalActiveEffects: true } as CampaignOut);
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const activeEffects = screen.getByRole('checkbox', { name: /^Enable active effects/ });
  await waitFor(() => expect(activeEffects).toBeChecked());
  fireEvent.click(activeEffects);
  expect(activeEffects).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({ experimentalActiveEffects: false }),
      }),
    ),
  );
});

it('does not let managers enable active effects', () => {
  setup('manager');
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const activeEffects = screen.getByRole('checkbox', { name: /^Enable active effects/ });
  expect(activeEffects).not.toBeChecked();
  expect(activeEffects).toBeDisabled();
});

it('groups settings and preserves form drafts across sections', () => {
  setup();
  expect(screen.getByLabelText('Upload campaign cover')).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Point target' }), {
    target: { value: '275' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(screen.getByRole('combobox', { name: 'House rule set' })).toBeVisible();
  expect(screen.queryByLabelText('Upload campaign cover')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Campaign' }));
  expect(screen.getByRole('textbox', { name: 'Point target' })).toHaveValue('275');
});

it('keeps the local cover editor available while online settings are unavailable', () => {
  setup('owner', false);
  expect(screen.getByLabelText('Upload campaign cover')).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Point target' })).toBeDisabled();
  expect(screen.getByText(/Connect to change campaign rules/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Members' }));
  expect(screen.queryByText('Delete campaign…')).not.toBeInTheDocument();
});

it('hydrates newly available remote settings before enabling edits, then preserves drafts', () => {
  const view = setup('owner', false);
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  view.rerender(view.component({ ...campaign, pointTarget: 250 }, true));
  expect(screen.getByRole('button', { name: 'Rules' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Campaign' }));
  const target = screen.getByRole('textbox', { name: 'Point target' });
  expect(target).toHaveValue('250');
  expect(target).toBeEnabled();
  fireEvent.change(target, { target: { value: '275' } });
  view.rerender(view.component({ ...campaign, pointTarget: 300 }, true));
  expect(target).toHaveValue('275');
});

it('turns both armor layering rules off for J Talisar and back on for None', () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const limits = screen.getByRole('checkbox', { name: /Enforce armor layering limits/ });
  const dxPenalty = screen.getByRole('checkbox', { name: /Layered armor reduces DX/ });
  expect(limits).toBeChecked();
  expect(dxPenalty).toBeChecked();

  const selector = screen.getByRole('combobox', { name: 'House rule set' });
  fireEvent.change(selector, { target: { value: 'j_talisar' } });
  expect(limits).not.toBeChecked();
  expect(dxPenalty).not.toBeChecked();

  fireEvent.change(selector, { target: { value: 'none' } });
  expect(limits).toBeChecked();
  expect(dxPenalty).toBeChecked();

  fireEvent.change(selector, { target: { value: 'custom' } });
  fireEvent.click(dxPenalty);
  expect(limits).toBeChecked();
  expect(dxPenalty).not.toBeChecked();
});

it('saves a custom limitation cap and rejects one outside 0–100%', async () => {
  vi.mocked(api).mockResolvedValue(campaign);
  const view = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  fireEvent.click(screen.getByText('General', { selector: 'summary' }));
  const cap = screen.getByRole('textbox', { name: 'Limitation cap' });
  expect(cap).toHaveValue('80');

  const selector = screen.getByRole('combobox', { name: 'House rule set' });
  fireEvent.change(selector, { target: { value: 'j_talisar' } });
  expect(cap).toBeDisabled();
  expect(cap).toHaveValue('80');
  fireEvent.change(selector, { target: { value: 'custom' } });
  expect(cap).toBeEnabled();

  fireEvent.change(cap, { target: { value: '150' } });
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Limitation cap must be a whole number from 0 to 100%.',
  );
  expect(api).not.toHaveBeenCalled();
  expect(cap).toHaveValue('150');

  fireEvent.change(cap, { target: { value: '50' } });
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({
          houseRules: expect.objectContaining({
            ruleSet: 'custom',
            limitationCapPercent: 50,
            armorLayeringLimits: false,
            armorLayeringDxPenalty: false,
          }),
        }),
      }),
    ),
  );
  await waitFor(() => expect(view.onClose).toHaveBeenCalled());
});

it.each([
  ['j_talisar', undefined, true],
  ['custom', undefined, false],
  ['none', undefined, false],
  ['j_talisar', false, false],
  ['custom', true, true],
] as const)(
  'shows the effective damage conversion for %s with override %s',
  (ruleSet, override, enabled) => {
    setup('owner', {
      ...campaign,
      houseRules: campaignHouseRules.parse({
        ruleSet,
        ...(override === undefined ? {} : { convertDamageAddsToDice: override }),
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
    const control = screen.getByRole('checkbox', { name: /Convert damage adds to dice/ });
    if (enabled) expect(control).toBeChecked();
    else expect(control).not.toBeChecked();
    expect(screen.getByText(/This changes the roll distribution/)).toBeInTheDocument();
  },
);

it('saves an explicit disabled conversion and retains it through a refetch', async () => {
  vi.mocked(api).mockResolvedValue(campaign);
  const view = setup('owner', {
    ...campaign,
    houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'House rule set' }), {
    target: { value: 'custom' },
  });
  const control = screen.getByRole('checkbox', { name: /Convert damage adds to dice/ });
  expect(control).toBeChecked();
  fireEvent.click(control);
  view.rerender(
    view.component({ ...campaign, houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }) }),
  );
  expect(control).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/campaigns/campaign',
      expect.objectContaining({
        body: expect.objectContaining({
          houseRules: expect.objectContaining({ convertDamageAddsToDice: false }),
        }),
      }),
    ),
  );
});

it('explains that turning group gear off hides the pool, beside the setting or the preset', () => {
  setup('owner', { ...campaign, houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }) });
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const warning =
    'Existing group gear will be hidden, not deleted. Turn this back on to access it.';
  const selector = screen.getByRole('combobox', { name: 'House rule set' });
  const groupGear = screen.getByRole('checkbox', { name: /Enable group gear/ });
  expect(groupGear).toBeChecked();
  expect(screen.queryByText(warning)).not.toBeInTheDocument();

  // A preset change that turns it off names the consequence by the preset.
  fireEvent.change(selector, { target: { value: 'none' } });
  expect(groupGear).not.toBeChecked();
  expect(screen.getByText(warning).closest('label')).toContainElement(selector);

  // Custom keeps the preset's value; unchecking it moves the note beside the setting.
  fireEvent.change(selector, { target: { value: 'j_talisar' } });
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  fireEvent.change(selector, { target: { value: 'custom' } });
  fireEvent.click(groupGear);
  expect(groupGear).not.toBeChecked();
  expect(screen.getByText(warning).closest('label')).toContainElement(groupGear);
  fireEvent.click(groupGear);
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
});

it('shows no group gear warning when the campaign never had it on', () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'House rule set' }), {
    target: { value: 'none' },
  });
  expect(screen.queryByText(/Existing group gear will be hidden/)).not.toBeInTheDocument();
});

function revisedOptions() {
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  const options = within(screen.getByRole('group', { name: 'Combat options' }));
  fireEvent.click(options.getByText('Revised maneuvers', { selector: 'summary' }));
  return options;
}

it('keeps combat options independent of the named preset and clears only the chosen option', async () => {
  const saved = {
    ...campaign,
    houseRules: normalizeHouseRuleSettings(
      campaignHouseRules.parse({
        ruleSet: 'j_talisar',
        combatOptions: { all_out_concentrate: 'revised', ma_aim: 'martial_arts' },
      }),
    ),
  };
  vi.mocked(api).mockResolvedValue(saved);
  const view = setup('owner', saved);
  const options = revisedOptions();
  const concentrate = options.getByRole('checkbox', { name: 'All-Out Concentrate' });
  const defense = options.getByRole('combobox', { name: 'Defensive Attack' });
  expect(concentrate).toBeChecked();
  expect(
    within(defense)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['Off', 'Revised (B576)', 'Martial Arts (MA100)']);

  const preset = screen.getByRole('combobox', { name: 'House rule set' });
  fireEvent.change(preset, { target: { value: 'none' } });
  expect(concentrate).toBeChecked();
  fireEvent.change(preset, { target: { value: 'j_talisar' } });
  fireEvent.click(concentrate);
  expect(concentrate).not.toBeChecked();
  expect(preset).toHaveValue('j_talisar');

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(view.onClose).toHaveBeenCalledOnce());
  expect(api).toHaveBeenLastCalledWith(
    '/campaigns/campaign',
    expect.objectContaining({
      body: {
        expectedRevision: 1,
        houseRules: { ...saved.houseRules, combatOptions: { ma_aim: 'martial_arts' } },
      },
    }),
  );
});

it('resumes an entire mixed draft without leaking it to another campaign', async () => {
  const view = setup();
  const pointTarget = () => screen.getByRole('textbox', { name: 'Point target' });
  fireEvent.change(pointTarget(), { target: { value: '275' } });
  const options = revisedOptions();
  fireEvent.change(options.getByRole('combobox', { name: 'Defensive Attack' }), {
    target: { value: 'revised' },
  });
  expect(screen.getByText('Unsaved changes')).toBeVisible();
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Close settings' }),
  );
  await waitFor(() => expect(view.onClose).toHaveBeenCalledOnce());
  view.rerender(view.component(campaign, true, false));
  view.rerender(view.component({ ...campaign, id: 'another' }));
  expect(pointTarget()).toHaveValue('');
  expect(revisedOptions().getByRole('combobox', { name: 'Defensive Attack' })).toHaveValue('');
  view.rerender(view.component(campaign, true, false));
  view.rerender(view.component(campaign));
  expect(pointTarget()).toHaveValue('275');
  expect(revisedOptions().getByRole('combobox', { name: 'Defensive Attack' })).toHaveValue(
    'revised',
  );
  expect(api).not.toHaveBeenCalled();
});

it('reviews ordinary and combat conflicts together and preserves untouched remote changes on retry', async () => {
  const refreshed = {
    ...campaign,
    revision: 2,
    pointTarget: 300,
    disadvantageCap: 50,
    houseRules: normalizeHouseRuleSettings(
      campaignHouseRules.parse({
        ruleSet: 'j_talisar',
        combatOptions: { defensive_attack: 'martial_arts', ma_aim: 'martial_arts' },
      }),
    ),
  };
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(409, 'Campaign settings changed.'))
    .mockResolvedValueOnce(refreshed);
  const view = setup();
  const options = revisedOptions();
  const defense = options.getByRole('combobox', { name: 'Defensive Attack' });
  fireEvent.change(defense, { target: { value: 'revised' } });
  fireEvent.click(screen.getByRole('button', { name: 'Campaign' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Point target' }), {
    target: { value: '275' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Campaign settings changed.');
  expect(defense).toHaveValue('revised');
  expect(view.onClose).not.toHaveBeenCalled();

  view.rerender(view.component(refreshed));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const conflict = screen.getByRole('region', { name: 'Changed elsewhere' });
  expect(within(conflict).getByText('Revised')).toBeVisible();
  expect(within(conflict).getByText('Martial Arts')).toBeVisible();
  expect(within(conflict).getByText('275')).toBeVisible();
  expect(within(conflict).getByText('300')).toBeVisible();
  const keep = within(conflict).getByRole('button', { name: 'Keep my Defensive Attack' });
  await waitFor(() => expect(keep).toHaveFocus());
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(keep);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(within(conflict).getByRole('button', { name: 'Keep my Point target' })).toHaveFocus(),
  );
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(within(conflict).getByRole('button', { name: 'Use current Point target' }));
  expect(screen.getByRole('textbox', { name: 'Point target' })).toHaveValue('300');
  expect(screen.getByRole('textbox', { name: 'Disadv. cap' })).toHaveValue('50');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(view.onClose).toHaveBeenCalledOnce());
  expect(api).toHaveBeenLastCalledWith(
    '/campaigns/campaign',
    expect.objectContaining({
      body: {
        expectedRevision: 2,
        houseRules: {
          ...refreshed.houseRules,
          combatOptions: { defensive_attack: 'revised', ma_aim: 'martial_arts' },
        },
      },
    }),
  );
});

it('keeps invalid raw edits until confirmed discard restores the latest campaign', async () => {
  const initial = { ...campaign, pointTarget: 250 };
  const view = setup('owner', initial);
  fireEvent.change(screen.getByRole('textbox', { name: 'Point target' }), {
    target: { value: '25 invalid' },
  });
  fireEvent.change(revisedOptions().getByRole('combobox', { name: 'Defensive Attack' }), {
    target: { value: 'revised' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  await waitFor(() => expect(view.onClose).toHaveBeenCalledOnce());
  view.rerender(view.component(initial, true, false));
  view.rerender(view.component({ ...initial, pointTarget: 300, revision: 2 }));

  const target = screen.getByRole('textbox', { name: 'Point target' });
  const discard = screen.getByRole('button', { name: 'Discard changes' });
  expect(target).toHaveValue('25 invalid');
  fireEvent.click(discard);
  const confirm = screen.getByRole('dialog', { name: 'Discard changes to settings for Campaign?' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
  expect(target).toHaveValue('25 invalid');
  fireEvent.click(discard);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(confirm).not.toBeVisible());
  expect(target).toHaveValue('300');
  expect(revisedOptions().getByRole('combobox', { name: 'Defensive Attack' })).toHaveValue('');
  expect(api).not.toHaveBeenCalled();
});

it('does not send a patch for a semantically unchanged settings draft', async () => {
  const initial = { ...campaign, pointTarget: 250 };
  const view = setup('owner', initial);
  fireEvent.change(screen.getByRole('textbox', { name: 'Point target' }), {
    target: { value: '0250' },
  });
  const defense = revisedOptions().getByRole('combobox', { name: 'Defensive Attack' });
  fireEvent.change(defense, { target: { value: 'martial_arts' } });
  fireEvent.change(defense, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(view.onClose).toHaveBeenCalledOnce());
  expect(api).not.toHaveBeenCalled();
});

it.each([
  { role: 'owner', online: false },
  { role: 'manager', online: true },
] as const)(
  'shows saved combat options without allowing changes ($role, online=$online)',
  ({ role, online }) => {
    setup(
      role,
      {
        ...campaign,
        houseRules: campaignHouseRules.parse({ combatOptions: { defensive_attack: 'revised' } }),
      },
      online,
    );
    const options = revisedOptions();
    const defense = options.getByRole('combobox', { name: 'Defensive Attack' });
    expect(defense).toHaveValue('revised');
    expect(defense).toBeDisabled();
    expect(options.getByRole('checkbox', { name: 'All-Out Concentrate' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  },
);
