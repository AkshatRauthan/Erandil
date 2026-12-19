import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, KeyRound, Shield, Trash2, X } from 'lucide-react';
import { devFetch } from '../lib/api';

interface CredentialsDialogProps {
  open: boolean;
  jwt: string;
  apiKey: string;
  onSaveJwt: (jwt: string) => void;
  onSaveApiKey: (key: string) => void;
  onClose: () => void;
}

export function CredentialsDialog({
  open,
  jwt,
  apiKey,
  onSaveJwt,
  onSaveApiKey,
  onClose,
}: CredentialsDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [draftJwt, setDraftJwt] = useState(jwt);
  const [draftKey, setDraftKey] = useState(apiKey);
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setDraftJwt(jwt);
      setDraftKey(apiKey);
      setVerifyMsg(null);
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, jwt, apiKey]);

  const handleSave = async () => {
    onSaveJwt(draftJwt);
    onSaveApiKey(draftKey);
    try {
      const me = await devFetch<{ email?: string }>('/api/v1/auth/me');
      setVerifyMsg({ ok: true, text: `Authenticated as ${me.email ?? 'valid session'}` });
    } catch (e) {
      if (draftJwt.trim()) {
        setVerifyMsg({ ok: false, text: e instanceof Error ? e.message : 'JWT check failed' });
      } else {
        ref.current?.close();
      }
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="vault-title"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div
        className="overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4" style={{ color: 'var(--primary)' }} />
            <h1 id="vault-title" className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Developer Credentials Vault
            </h1>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close vault"
            className="rounded-lg p-1 hover:opacity-75"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <p style={{ color: 'var(--text-secondary)' }}>
            Stored locally in your browser (<span className="inline-code">localStorage</span>) and
            automatically attached to API Reference <strong>Try it</strong> requests, WebSocket
            Inspector, and Dev portal console calls.
          </p>

          <div className="space-y-1.5">
            <label
              htmlFor="vault-jwt"
              className="flex items-center gap-1.5 font-semibold"
              style={{ color: 'var(--text-heading)' }}
            >
              <Shield className="h-3.5 w-3.5" style={{ color: 'var(--primary)' }} />
              Session Bearer JWT
            </label>
            <textarea
              id="vault-jwt"
              autoFocus
              rows={3}
              value={draftJwt}
              onChange={(e) => setDraftJwt(e.target.value)}
              placeholder="eyJhbGciOiJIUzI1NiIs..."
              className="w-full rounded-xl border p-2.5 mono text-[11px] focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="vault-key"
              className="flex items-center gap-1.5 font-semibold"
              style={{ color: 'var(--text-heading)' }}
            >
              <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--primary)' }} />
              Active API Key (<span className="mono">X-Api-Key</span>)
            </label>
            <input
              id="vault-key"
              type="password"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder="er_live_..."
              className="h-10 w-full rounded-xl border px-3 mono text-[11.5px] focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {verifyMsg && (
            <div
              className="flex items-center gap-2 rounded-xl border p-3 text-xs"
              style={{
                backgroundColor: verifyMsg.ok ? 'var(--bg-callout-success)' : 'var(--bg-callout-danger)',
                borderColor: verifyMsg.ok ? 'var(--border-callout-success)' : 'var(--border-callout-danger)',
                color: verifyMsg.ok ? 'var(--text-callout-success)' : 'var(--text-callout-danger)',
              }}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{verifyMsg.text}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => {
                setDraftJwt('');
                setDraftKey('');
                onSaveJwt('');
                onSaveApiKey('');
                setVerifyMsg(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-medium transition-colors hover:opacity-80"
              style={{
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => ref.current?.close()}
                className="rounded-xl border px-3.5 py-1.5 font-medium transition-colors hover:opacity-80"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                className="rounded-xl px-4 py-1.5 font-semibold text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--primary-cta)' }}
              >
                Save &amp; Verify
              </button>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
