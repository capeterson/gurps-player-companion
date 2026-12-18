import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../lib/api.ts';
import { useIsGuestSession } from '../../lib/guestSession.ts';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { enqueueCreate, newClientId } from '../../sync/outbox.ts';
import { CharacterCard } from './CharacterCard.tsx';
import { CharacterCardMenu } from './CharacterCardMenu.tsx';
import { useCharactersList } from './useCharacterDetail.ts';

interface MeResponse {
  displayName: string;
}

/** The signed-in home: a welcome, the creation form and recent-first character cards. */
export function CharactersPage() {
  const navigate = useNavigate();
  const guest = useIsGuestSession();
  // Account identity is server-issued; the list itself reads from Dexie.
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<MeResponse>('/auth/me'),
    enabled: !guest,
  });
  const characters = useCharactersList();
  const myId = readUserIdFromToken();
  // Guests own nothing, so they see one list. Signed-in users see their own
  // characters first and readable characters owned by others below.
  const own = guest ? (characters ?? []) : (characters ?? []).filter((c) => c.ownerId === myId);
  const shared = guest ? [] : (characters ?? []).filter((c) => c.ownerId !== myId);
  const firstCharacter = !guest && characters !== undefined && own.length === 0;

  const [name, setName] = useState('');
  const latestName = useRef('');
  const createInFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || createInFlight.current) return;
    const trimmed = name.trim();
    const localId = newClientId();
    createInFlight.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      // Local-first: write to Dexie + enqueue outbox; the orchestrator
      // pushes to /sync/operations in the background.  We can navigate
      // immediately because the sheet reads from Dexie via useLiveQuery,
      // not from the server.
      await enqueueCreate({
        entityClass: 'character',
        entityId: localId,
        humanName: 'character',
        attemptedValue: {
          // ownerId is set server-side from the session, but including the
          // local token sub here means the Dexie row has the correct ownerId
          // immediately — before the create round-trips — so canWrite works
          // offline and on the character sheet before the first sync.
          ownerId: readUserIdFromToken() ?? undefined,
          name: trimmed,
          st: 10,
          dx: 10,
          iq: 10,
          ht: 10,
          hpMod: 0,
          willMod: 0,
          perMod: 0,
          fpMod: 0,
          speedQuarterMod: 0,
          moveMod: 0,
          tempEffects: [],
          dismissedWarnings: [],
        },
      });
      // Per AGENTS.md rule 1: only navigate / clear if the input still
      // matches what we submitted.  If the user has started typing the
      // next character's name, leave it alone.
      if (latestName.current === name) {
        latestName.current = '';
        setName('');
        navigate(`/characters/${localId}`);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'create failed');
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="min-w-0">
        <p className="label-eyebrow [overflow-wrap:anywhere]">
          {guest ? 'Characters' : me.data ? `Welcome, ${me.data.displayName}` : 'Welcome'}
        </p>
        <h1 className="font-display text-3xl">{guest ? 'Characters' : 'Your characters'}</h1>
      </header>

      {!guest && (
        <form
          aria-labelledby={firstCharacter ? 'first-character-heading' : undefined}
          className="card grid gap-3 p-4 sm:grid-cols-[minmax(16rem,24rem)_auto] sm:items-end"
          onSubmit={submit}
        >
          {firstCharacter && (
            <h2 id="first-character-heading" className="font-display text-xl sm:col-span-2">
              Create your first character
            </h2>
          )}
          <label className="form-control">
            <span className="label-text">New character name</span>
            <input
              className="input input-bordered w-full"
              value={name}
              onChange={(e) => {
                latestName.current = e.target.value;
                setName(e.target.value);
              }}
              placeholder="Sir Lancelot"
            />
          </label>
          <button type="submit" className="btn btn-primary sm:w-fit" disabled={creating}>
            {creating ? 'Creating…' : 'Create'}
          </button>
        </form>
      )}

      {createError && <p className="text-error text-sm">Couldn’t create — {createError}</p>}

      <ul className="grid md:grid-cols-2 gap-3">
        {own.map((c) => (
          <li key={c.id} className="min-w-0">
            <CharacterCard
              character={c}
              menu={
                guest ? undefined : <CharacterCardMenu character={{ id: c.id, name: c.name }} />
              }
            />
          </li>
        ))}
        {guest && characters?.length === 0 && (
          <li className="text-base-content/60 text-sm">No characters yet.</li>
        )}
      </ul>

      {shared.length > 0 && (
        <section aria-labelledby="shared-characters-heading" className="space-y-3">
          <h2
            id="shared-characters-heading"
            className="border-t border-base-300 pt-6 font-display text-xl"
          >
            Shared with you
          </h2>
          <ul className="grid md:grid-cols-2 gap-3">
            {shared.map((c) => (
              <li key={c.id} className="min-w-0">
                <CharacterCard character={c} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
