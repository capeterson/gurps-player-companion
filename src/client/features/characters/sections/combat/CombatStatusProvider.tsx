import {
  type CSSProperties,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { maneuverIdentity } from '../../../../../shared/domain/maneuvers.ts';
import { type SituationSheet, leftOn, since } from '../../../../../shared/domain/rollSituations.ts';
import type { SituationState } from '../../../../../shared/domain/situations.ts';
import { useAppHeaderBottom } from '../../../../hooks/useAppHeaderBottom.ts';
import { useStatusBarPreferences } from '../../../../lib/statusBarPreferences.ts';
import { RollSheet } from '../RollSheet.tsx';
import type { RollRequest } from '../rollTypes.ts';
import { useCombatPatch } from '../useCombatPatch.ts';
import { usePoolBumpers } from '../usePoolBumpers.ts';
import type { PoolBumpers } from '../usePoolBumpers.ts';
import { CurrentStatusBar } from './CurrentStatusBar.tsx';

interface CombatStatusContextValue {
  bumpers: PoolBumpers;
  patchCombat: ReturnType<typeof useCombatPatch>;
  openRoll: (request: RollRequest) => void;
}

const CombatStatusContext = createContext<CombatStatusContextValue | null>(null);

export function useCombatStatus(): CombatStatusContextValue {
  const value = useContext(CombatStatusContext);
  if (!value) throw new Error('useCombatStatus must be used inside CombatStatusProvider');
  return value;
}

export function CombatStatusProvider({
  character,
  canWrite,
  userId,
  children,
}: {
  character: SituationSheet;
  canWrite: boolean;
  userId: string | undefined;
  children: ReactNode;
}) {
  const patchCombat = useCombatPatch(character);
  const bumpers = usePoolBumpers(character, canWrite, patchCombat);
  const [rollRequest, setRollRequest] = useState<RollRequest | null>(null);
  const declaration = maneuverIdentity(
    character.combat?.maneuver,
    character.combat?.maneuverSelection,
  );
  // What the last attack was made with, until its damage has been rolled.
  const carried = useRef<{
    attack: string;
    declaration: string | null;
    state: SituationState;
    left: SituationState['on'];
  } | null>(null);
  // What is switched on the sheet after the attack counts for its damage as well.
  useEffect(() => {
    const last = carried.current;
    if (!last) return;
    if (declaration !== last.declaration) {
      carried.current = null;
      return;
    }
    carried.current = {
      ...last,
      state: since(character, last.state, last.left),
      left: leftOn(character).on,
    };
  }, [character, declaration]);
  const damageRolled = useRef(false);
  // The provider is keyed by character and survives section changes.
  const [lastDistance, setLastDistance] = useState<number | null>(null);
  const statusBarPreferences = useStatusBarPreferences(userId);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const headerBottom = useAppHeaderBottom();
  const [statusHeight, setStatusHeight] = useState(() =>
    window.matchMedia('(min-width: 768px)').matches ? 56 : 120,
  );

  useLayoutEffect(() => {
    setHeaderSlot(document.getElementById('character-status-header-slot'));
  }, []);

  const value = useMemo<CombatStatusContextValue>(
    () => ({ bumpers, patchCombat, openRoll: setRollRequest }),
    [bumpers, patchCombat],
  );
  const offsetStyle = {
    paddingTop: headerSlot ? 0 : statusHeight,
    '--sheet-sticky-offset': `${headerBottom + (headerSlot ? 0 : statusHeight) + 16}px`,
  } as CSSProperties;

  const statusBar = (
    <CurrentStatusBar
      character={character}
      bumpers={bumpers}
      canWrite={canWrite}
      patchCombat={patchCombat}
      openRoll={setRollRequest}
      top={headerBottom}
      onHeightChange={setStatusHeight}
      preferences={statusBarPreferences}
      embedded={Boolean(headerSlot)}
    />
  );

  return (
    <CombatStatusContext.Provider value={value}>
      {headerSlot ? createPortal(statusBar, headerSlot) : statusBar}
      <div style={offsetStyle}>{children}</div>
      {rollRequest && (
        <RollSheet
          request={rollRequest}
          lastDistance={lastDistance}
          onDistanceRolled={setLastDistance}
          character={character}
          carried={
            rollRequest.damage &&
            rollRequest.carries === carried.current?.attack &&
            declaration === carried.current?.declaration
              ? carried.current?.state
              : undefined
          }
          onRolled={(state, left) => {
            if (rollRequest.damage) damageRolled.current = true;
            else if (rollRequest.carries)
              carried.current = {
                attack: rollRequest.carries,
                declaration,
                state: since(character, state, left),
                left: leftOn(character).on,
              };
          }}
          onClose={() => {
            if (damageRolled.current) carried.current = null;
            damageRolled.current = false;
            setRollRequest(null);
          }}
        />
      )}
    </CombatStatusContext.Provider>
  );
}
