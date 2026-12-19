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
      <div className="overflow-hidden rounded-xl border border-[#2C384E] bg-[#0E131B] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1E2736] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-[#F5B700]" />
            <h1 id="vault-title" className="text-sm font-bold text-[#EAECEF]">
              Developer Credentials Vault
            </h1>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close vault"
            className="rounded p-1 text-[#8B96A8] hover:bg-[#141B26] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <p className="text-[#8B96A8]">
            Stored locally in your browser (<span className="mono text-[#EAECEF]">localStorage</span>) and
            automatically attached to API Explorer, WebSocket Inspector, and Console requests.
          </p>

          <div className="space-y-1.5">
            <label htmlFor="vault-jwt" className="flex items-center gap-1.5 font-semibold text-[#EAECEF]">
              <Shield className="h-3.5 w-3.5 text-[#3B82F6]" />
              Session Bearer JWT
            </label>
            <textarea
              id="vault-jwt"
              autoFocus
              rows={3}
              value={draftJwt}
              onChange={(e) => setDraftJwt(e.target.value)}
              placeholder="eyJhbGciOiJIUzI1NiIs..."
              className="w-full rounded-md border border-[#1E2736] bg-[#0A0F17] p-2.5 mono text-[11px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="vault-key" className="flex items-center gap-1.5 font-semibold text-[#EAECEF]">
              <KeyRound className="h-3.5 w-3.5 text-[#F5B700]" />
              Active API Key (<span className="mono">X-Api-Key</span>)
            </label>
            <input
              id="vault-key"
              type="password"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder="er_live_..."
              className="h-9 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-[11.5px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          {verifyMsg && (
            <div
              className={`flex items-center gap-2 rounded-md border p-2.5 text-[11.5px] ${
                verifyMsg.ok
                  ? 'border-[#00C896]/40 bg-[#00C896]/10 text-[#00C896]'
                  : 'border-[#F23645]/40 bg-[#F23645]/10 text-[#F87171]'
              }`}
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
              className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] px-3 py-1.5 text-[#8B96A8] hover:border-[#F23645]/50 hover:text-[#F87171]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => ref.current?.close()}
                className="rounded-md border border-[#1E2736] px-3.5 py-1.5 font-medium text-[#8B96A8] hover:text-[#EAECEF]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                className="rounded-md bg-[#3B82F6] px-4 py-1.5 font-semibold text-white hover:bg-[#2563EB]"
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
