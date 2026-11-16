import { MOCK_USER } from "@/lib/telegram/mock-webapp";

function getInitials(firstName: string, lastName?: string): string {
  const first = firstName.charAt(0).toUpperCase();
  const last = lastName?.charAt(0).toUpperCase() ?? "";
  return `${first}${last}`;
}

export function Header() {
  const displayName = MOCK_USER.last_name
    ? `${MOCK_USER.first_name} ${MOCK_USER.last_name}`
    : MOCK_USER.first_name;

  return (
    <header className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-sm font-semibold text-[var(--accent-ink)]"
        aria-hidden
      >
        {getInitials(MOCK_USER.first_name, MOCK_USER.last_name)}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-[var(--ink)]">
          {displayName}
        </p>
        {MOCK_USER.username ? (
          <p className="truncate text-sm text-[var(--ink-mute)]">
            @{MOCK_USER.username}
          </p>
        ) : null}
      </div>
    </header>
  );
}
