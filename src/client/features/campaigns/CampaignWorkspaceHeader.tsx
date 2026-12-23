import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useMatch } from 'react-router-dom';
import { MANA_LEVEL_LABELS } from '../../../shared/constants/magic.ts';
import { groupGearEnabled } from '../../../shared/domain/campaignRules.ts';
import { MediaImage } from '../../components/MediaImage.tsx';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { useDraftSummaries } from '../../drafts/index.ts';
import { GROUP_GEAR_CREATION_KIND } from '../groupGear/groupGearRoute.ts';
import { CampaignSettingsDialog } from './CampaignSettingsDialog.tsx';
import type { CampaignWorkspace } from './useCampaignWorkspace.ts';

interface Props {
  campaignId: string;
  workspace: CampaignWorkspace;
}

function navClass(active: boolean): string {
  return `tab h-auto min-h-10 shrink-0 whitespace-nowrap px-3 pointer-coarse:min-h-11 ${active ? 'tab-active font-semibold' : ''}`;
}

interface SectionLink {
  label: string;
  to: string;
  end: boolean;
  alsoActive?: boolean;
  hasDraft?: boolean;
}

/**
 * The section tabs form one sideways-scrolling row (daisyUI `tabs` wraps by default).
 * The current tab is brought into the strip when the route, the visible tabs or the
 * strip's width (resize, rotation) changes; the user's own sideways scrolling is left
 * alone. Only the strip scrolls: scrollIntoView could also move the document.
 */
function CampaignSectionTabs({ links }: { links: readonly SectionLink[] }) {
  const stripRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const tabsKey = links.map((link) => `${link.to}${link.hasDraft ? '*' : ''}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-reveal on route and tab-set changes.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    let width = strip.clientWidth;
    const reveal = () => {
      const current = strip.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current) return;
      const stripBox = strip.getBoundingClientRect();
      const box = current.getBoundingClientRect();
      const inset = Number.parseFloat(getComputedStyle(strip).paddingLeft) || 0;
      if (box.left < stripBox.left + inset) strip.scrollLeft -= stripBox.left + inset - box.left;
      else if (box.right > stripBox.right - inset)
        strip.scrollLeft += box.right - (stripBox.right - inset);
    };
    reveal();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (strip.clientWidth === width) return;
            width = strip.clientWidth;
            reveal();
          });
    observer?.observe(strip);
    return () => observer?.disconnect();
  }, [pathname, tabsKey]);

  return (
    <nav
      ref={stripRef}
      aria-label="Campaign sections"
      className="tabs tabs-border flex-nowrap overflow-x-auto overscroll-x-contain scroll-px-2 border-t border-base-300 px-2 sm:scroll-px-4 sm:px-4"
    >
      {links.map((link) =>
        link.alsoActive ? (
          <Link key={link.to} to={link.to} aria-current="page" className={navClass(true)}>
            {link.label}
            {link.hasDraft && <DraftMark />}
          </Link>
        ) : (
          <NavLink
            key={link.to}
            to={link.to}
            end={link.end}
            className={({ isActive }) => navClass(isActive)}
          >
            {link.label}
            {link.hasDraft && <DraftMark />}
          </NavLink>
        ),
      )}
    </nav>
  );
}

/** Marks a section holding unsaved drafts without shifting its label. */
function DraftMark() {
  return (
    <>
      <span aria-hidden="true" className="ml-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
      <span className="sr-only"> (unsaved draft)</span>
    </>
  );
}

export function CampaignWorkspaceHeader({ campaignId, workspace }: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Library transfer is an operation inside Library, so Library stays current there.
  const onLibraryTransfer = useMatch('/campaigns/:id/library-transfer') !== null;
  const onLibrary = useMatch('/campaigns/:id/library') !== null;
  // An unset id would otherwise drop the scope filter and match every campaign's drafts.
  const draftSummaries = useDraftSummaries({ campaignId: campaignId || null });
  const holdsDraft = (matches: (kind: string) => boolean): boolean =>
    campaignId
      ? (draftSummaries?.some(
          (summary) => summary.campaignId === campaignId && matches(summary.kind),
        ) ?? false)
      : false;
  const hasLibraryDraft = holdsDraft((kind) => kind.startsWith('library.'));
  const hasLogDraft = holdsDraft((kind) => kind === 'adventure_log.entry');
  const hasGroupGearDraft = holdsDraft((kind) => kind === GROUP_GEAR_CREATION_KIND);
  const { campaign, remoteCampaign, viewerRole, canManage } = workspace;
  if (!campaign) return null;

  const roleLabel =
    viewerRole === 'owner' ? 'Owner' : viewerRole === 'manager' ? 'Manager' : 'Player';
  const links: (SectionLink & { show: boolean })[] = [
    { label: 'Overview', to: `/campaigns/${campaignId}`, end: true, show: true },
    {
      label: 'Adventure log',
      to: `/campaigns/${campaignId}/log`,
      end: true,
      show: true,
      hasDraft: hasLogDraft,
    },
    {
      label: 'Group gear',
      to: `/campaigns/${campaignId}/group-gear`,
      end: true,
      show: groupGearEnabled(campaign.houseRules),
      hasDraft: hasGroupGearDraft,
    },
    {
      label: 'Library',
      to: `/campaigns/${campaignId}/library`,
      end: false,
      show: true,
      alsoActive: onLibraryTransfer,
      hasDraft: hasLibraryDraft,
    },
    { label: 'History', to: `/campaigns/${campaignId}/history`, end: true, show: true },
    {
      label: 'Encounters',
      to: `/campaigns/${campaignId}/encounters`,
      end: false,
      show: campaign.experimentalTurnTracker === true,
    },
    {
      label: 'GM dashboard',
      to: `/campaigns/${campaignId}/gm`,
      end: true,
      show: canManage,
    },
  ];

  return (
    <header data-campaign-workspace-header className="card card-border overflow-hidden bg-base-100">
      {onLibrary ? (
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm">
          <Link className="link min-w-0 truncate" to={`/campaigns/${campaignId}`}>
            {campaign.name}
          </Link>
          <span aria-hidden="true">/</span>
          <span className="shrink-0 font-semibold">Library</span>
          {canManage && (
            <button
              type="button"
              className="btn btn-ghost btn-square btn-sm ml-auto shrink-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              aria-label="Campaign settings"
              onClick={() => setSettingsOpen(true)}
            >
              <AppIcon name="settings" size={16} />
            </button>
          )}
        </nav>
      ) : (
        <div className="card-body gap-2 p-3 sm:gap-3 sm:p-5">
          <MediaImage
            targetType="campaign"
            targetId={campaignId}
            assetId={campaign.coverAssetId}
            name={campaign.name}
          />
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="label-eyebrow">Campaign workspace</p>
              <h1
                className="card-title block [overflow-wrap:anywhere] font-display text-2xl leading-tight sm:text-3xl"
                title={campaign.name}
              >
                {campaign.name}
              </h1>
              {campaign.description && (
                <p className="mt-1 max-w-prose text-sm text-base-content/60">
                  {campaign.description}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5 sm:mt-3" aria-label="Campaign details">
                <span className="badge badge-sm badge-outline">{roleLabel}</span>
                {campaign.pointTarget != null && (
                  <span className="badge badge-sm badge-outline">
                    {campaign.pointTarget} points
                  </span>
                )}
                {campaign.techLevel != null && (
                  <span className="badge badge-sm badge-outline">TL{campaign.techLevel}</span>
                )}
                <span className="badge badge-sm badge-outline">
                  {MANA_LEVEL_LABELS[campaign.manaLevel ?? 'normal']}
                </span>
              </div>
            </div>
            {canManage && (
              <button
                type="button"
                className="btn btn-sm pointer-coarse:min-h-11"
                title="Campaign settings"
                onClick={() => setSettingsOpen(true)}
              >
                <AppIcon name="settings" size={16} />
                Settings
              </button>
            )}
          </div>
        </div>
      )}
      <CampaignSectionTabs links={links.filter((link) => link.show)} />
      {settingsOpen && canManage && (
        <CampaignSettingsDialog
          open
          campaign={campaign}
          onlineAvailable={Boolean(remoteCampaign)}
          viewerRole={viewerRole}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </header>
  );
}

export function CampaignPageHeading({
  title,
  description,
  actions,
}: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="font-display text-2xl font-semibold">{title}</h2>
        {description && (
          <p className="mt-1 max-w-prose text-sm text-base-content/60">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
