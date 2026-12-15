import { useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api.ts';

export type SecuritySection = 'passkeys' | 'api-keys';

/** The server asks for a fresh sign-in before it adds a passkey or creates an API key. */
export function requiresRecentAuthentication(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.message === 'recent authentication required'
  );
}

/**
 * Inline recovery for a recent-authentication refusal. Sign-in is an explicit
 * choice; afterwards the user returns to this section and retries deliberately.
 */
export function RecentAuthNotice({
  section,
  action,
  onBeforeSignIn,
}: {
  section: SecuritySection;
  /** What was refused, e.g. "add a passkey". */
  action: string;
  /** Runs before leaving, e.g. to keep a non-sensitive draft. */
  onBeforeSignIn?: () => void;
}) {
  const navigate = useNavigate();
  return (
    <div role="alert" className="alert alert-warning flex-col items-start gap-2 text-sm">
      <p>{`Sign in again to ${action}. You'll come back to this section.`}</p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          onBeforeSignIn?.();
          navigate('/login', {
            state: { returnTo: `/settings#${section}`, reason: 'settings-reauthentication' },
          });
        }}
      >
        Sign in again
      </button>
    </div>
  );
}
