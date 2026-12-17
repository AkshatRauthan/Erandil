export function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('erandil_dev_jwt') ?? '';
  const apiKey = localStorage.getItem('erandil_dev_apikey') ?? '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (apiKey) headers['X-Api-Key'] = apiKey;
  return headers;
}

export async function devFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${res.status}: ${text || res.statusText}`);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}
