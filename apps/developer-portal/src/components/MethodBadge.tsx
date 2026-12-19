interface MethodBadgeProps {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  variant?: 'sidebar' | 'pill';
}

export function MethodBadge({ method, variant = 'sidebar' }: MethodBadgeProps) {
  const isSolidPost = variant === 'sidebar' && method === 'POST';

  let bg = 'var(--api-get-bg)';
  let color = 'var(--api-get-text)';
  if (method === 'POST') {
    bg = isSolidPost ? 'var(--api-post)' : 'var(--api-post-soft)';
    color = isSolidPost ? '#ffffff' : 'var(--primary)';
  } else if (method === 'DELETE') {
    bg = 'var(--api-del-bg)';
    color = 'var(--api-del-text)';
  } else if (method === 'PATCH' || method === 'PUT') {
    bg = 'var(--api-patch-bg)';
    color = 'var(--api-patch-text)';
  }

  return (
    <span
      className={
        variant === 'pill'
          ? 'inline-flex shrink-0 items-center justify-center rounded-lg px-2 py-0.5 mono text-xs font-bold tracking-wide'
          : 'inline-flex w-9 shrink-0 items-center justify-center rounded-md px-1 py-0.5 mono text-[9.5px] font-bold tracking-wide'
      }
      style={{ backgroundColor: bg, color }}
    >
      {method === 'DELETE' ? 'DEL' : method}
    </span>
  );
}
