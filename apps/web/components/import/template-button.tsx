'use client';
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { downloadBase64 } from './shared';

/** Download a blank import template (.xlsx) with the expected columns. */
export function TemplateButton({ kind, label, variant = 'secondary' }: { kind: 'items' | 'stock' | 'both'; label?: string; variant?: 'primary' | 'secondary' | 'ghost' }) {
  const utils = trpc.useUtils();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col">
      <Button type="button" size="sm" variant={variant} loading={busy} onClick={async () => {
        setBusy(true); setError(null);
        try {
          const t = await utils.imports.template.fetch({ kind });
          downloadBase64(t.fileName, t.base64);
        } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
      }}>
        <Download className="size-4" aria-hidden /> {label ?? 'Download template'}
      </Button>
      {error && <span role="alert" className="mt-1 text-xs text-danger">{error}</span>}
    </span>
  );
}
