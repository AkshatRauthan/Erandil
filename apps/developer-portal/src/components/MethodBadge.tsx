export function MethodBadge({ method }: { method: string }) {
  const m = method.toUpperCase();
  const styles =
    m === 'GET'
      ? 'bg-[#00C896]/15 text-[#00C896] border-[#00C896]/30'
      : m === 'POST'
        ? 'bg-[#3B82F6]/15 text-[#60A5FA] border-[#3B82F6]/30'
        : m === 'PATCH' || m === 'PUT'
          ? 'bg-[#F5B700]/15 text-[#F5B700] border-[#F5B700]/30'
          : m === 'DELETE'
            ? 'bg-[#F23645]/15 text-[#F87171] border-[#F23645]/30'
            : 'bg-[#1E2736] text-[#8B96A8] border-[#2C384E]';

  return (
    <span
      className={`inline-flex w-14 shrink-0 items-center justify-center rounded border px-1.5 py-0.5 mono text-[10px] font-bold tracking-wider ${styles}`}
    >
      {m}
    </span>
  );
}
