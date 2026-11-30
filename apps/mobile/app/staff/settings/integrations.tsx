import { useEffect, useState } from 'react';
import { Check, fieldErrors, Input, Waiting } from '@/components/admin/bits';
import { OwnerOnly, SaveBar } from '@/components/admin/settings-bits';
import { Alert, Card, H2, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { Done } from '@/components/done';

type Cfg = RouterOutputs['integrations']['settings'];
const LEDGERS: [keyof Cfg['tally'], string, string?][] = [
  ['salesLedger', 'Sales ledger', 'e.g. Sales @ {rate}%'],
  ['interstateSalesLedger', 'Interstate sales ledger'],
  ['salesReturnLedger', 'Sales returns ledger'],
  ['cgstLedger', 'Output CGST ledger', 'e.g. Output CGST @ {half}%'],
  ['sgstLedger', 'Output SGST ledger'],
  ['igstLedger', 'Output IGST ledger'],
  ['roundOffLedger', 'Round off ledger'],
  ['bankLedger', 'Bank ledger'],
  ['cashLedger', 'Cash ledger'],
  ['customerGroup', 'Customer group', 'Sundry Debtors'],
];

/** Tally ledger names and the e-invoice / e-way bill switches (website: Settings → Tally & e-filing). */
export default function Integrations() {
  const { me } = useAuth();
  const utils = trpc.useUtils();
  const q = trpc.integrations.settings.useQuery(undefined, { enabled: me?.role === 'OWNER' });
  const [v, setV] = useState<Cfg | null>(null);
  const [threshold, setThreshold] = useState('');
  const [dirty, setDirty] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => { if (q.data && !v) { setV(q.data); setThreshold(String(q.data.ewayBill.thresholdValue)); } }, [q.data, v]);
  const save = trpc.integrations.updateSettings.useMutation({ onSuccess: () => { void utils.integrations.settings.invalidate(); setDirty(false); setFlash('Tally & e-filing saved ✓'); } });
  const fe = fieldErrors(save.error);
  const set = (patch: Partial<Cfg>) => { if (!v) return; setV({ ...v, ...patch }); setDirty(true); setFlash(null); };
  return (
    <OwnerOnly title="Tally & e-filing">
      {!v ? <Screen><Waiting q={q} /></Screen> : (
        <Screen footer={<SaveBar error={save.error} saving={save.isPending} dirty={dirty} onSave={() => save.mutate({ ...v, ewayBill: { thresholdValue: Number(threshold) || 0 } })} />}>
          <Done message={flash} onShown={() => setFlash(null)} />
          <Card>
            <H2>Tally Prime</H2>
            <Input label="Tally company name (optional)" value={v.tally.companyName} onChangeText={(x) => set({ tally: { ...v.tally, companyName: x } })} maxLength={120} />
            {LEDGERS.map(([k, label, hint]) => (
              <Input key={k} label={label} placeholder={hint} value={v.tally[k]} onChangeText={(x) => set({ tally: { ...v.tally, [k]: x } })} error={fe[`tally.${k}`]} maxLength={80} />
            ))}
          </Card>
          <Card>
            <H2>GST e-filing</H2>
            <Check label="e-Invoicing applies" value={v.eInvoice.enabled} onChange={(x) => set({ eInvoice: { enabled: x } })} />
            <Input label="E-way bill above ₹" keyboardType="number-pad" value={threshold} onChangeText={(x) => { setThreshold(x); setDirty(true); setFlash(null); }} error={fe['ewayBill.thresholdValue']} maxLength={10} />
          </Card>
        </Screen>
      )}
    </OwnerOnly>
  );
}
