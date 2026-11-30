import { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AGEING_BUCKETS, formatDate } from '@kush/core';
import { Button, Card, H2, Loading, Row, Screen } from '@/components/ui';
import { OpeningBadge, PayBadge } from '@/components/status';
import { useToast } from '@/customer/toast';
import { EmptyState, ErrorBox, Input, Line, Note, Notice, Segments } from '@/customer/ui';
import { useAuth } from '@/lib/auth';
import { previewHref } from '@/lib/documents';
import { errorText, rupees } from '@/lib/format';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

export default function AccountScreen() {
  const { me, signOut } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<'balance' | 'invoices' | 'profile'>('balance');
  const ledger = trpc.portal.ledger.useQuery();
  const docs = trpc.portal.documents.useQuery(undefined, { enabled: tab === 'invoices' });
  const profile = trpc.portal.profile.useQuery(undefined, { enabled: tab === 'profile' });
  const [msg, setMsg] = useState('');
  const req = trpc.portal.requestChange.useMutation();
  const send = () => req.mutate({ message: msg }, { onSuccess: () => { setMsg(''); toast('Request sent'); } });
  const [leaving, setLeaving] = useState(false);
  const failed = (q: { error: unknown; isFetching: boolean; refetch: () => unknown }) => <ErrorBox text={errorText(q.error)} onRetry={() => void q.refetch()} busy={q.isFetching} />;
  const owed = ledger.data?.outstanding ?? 0;
  return (
    <Screen>
      <Segments value={tab} onChange={setTab} options={[['balance', 'Balance'], ['invoices', 'Invoices'], ['profile', 'Profile']]} />

      {tab === 'balance' && (ledger.data ? (
        <>
          <Card>
            <Note>{owed < 0 ? 'Paid in advance' : 'Amount due'}</Note>
            <Text style={{ fontSize: 28, fontWeight: '800', color: owed > 0 ? C.navy : C.ok }}>{rupees(Math.abs(owed))}</Text>
            {ledger.data.overdue > 0 && <Text style={{ fontSize: 15, color: C.danger, fontWeight: '600' }}>{rupees(ledger.data.overdue)} overdue</Text>}
            <Note>Payment terms: {ledger.data.customer.paymentTermsDays} days</Note>
          </Card>
          {/* Your ledger with us as Tally prints it; Share PDF is on that screen. */}
          {!!me?.customerId && <Button title="View ledger" icon={<Ionicons name="eye-outline" size={20} color={C.white} />} onPress={() => router.push(previewHref('statement', me.customerId!, 'My ledger'))} />}
          {owed > 0 && (
            <Card>
              <H2>Ageing</H2>
              {AGEING_BUCKETS.map((b) => <Line key={b} k={`${b} days`} v={rupees(ledger.data!.ageing[b])} />)}
            </Card>
          )}
          <H2>Unpaid invoices</H2>
          {ledger.data.openInvoices.length === 0 && <Note>None</Note>}
          {ledger.data.openInvoices.map((i) => (
            <Card key={i.id}>
              <Row style={{ justifyContent: 'space-between' }}><Text style={{ fontSize: 16, fontWeight: '700', color: C.navy }}>{i.number}</Text><PayBadge status={i.status} /></Row>
              <Note>{rupees(i.due)} due (of {rupees(i.total)}) · by {formatDate(i.dueDate)}{i.isOpening ? ' · opening balance bill' : ''}</Note>
            </Card>
          ))}
        </>
      ) : ledger.error ? failed(ledger) : <Loading />)}

      {tab === 'invoices' && (docs.data ? (
        !docs.data.invoices.length && !docs.data.proformas.length ? (
          <EmptyState icon={<Ionicons name="document-text-outline" size={48} color={C.teal700} />} text="No invoices yet" />
        ) : (
          <>
            {docs.data.invoices.map((i) => (
              <Card key={i.id}>
                <Row style={{ justifyContent: 'space-between' }}><Text style={{ fontSize: 16, fontWeight: '700', color: C.navy }}>{i.number}</Text><PayBadge status={i.status} /></Row>
                <Note>{[i.date && formatDate(i.date), rupees(i.total), i.due > 0 && `${rupees(i.due)} due`].filter(Boolean).join(' · ')}</Note>
                {/* A bill carried over from our earlier (Tally) books has no PDF here. */}
                {i.isOpening ? <OpeningBadge />
                  : <Button variant="secondary" title="View invoice" icon={<Ionicons name="eye-outline" size={20} color={C.ink} />} onPress={() => router.push(previewHref('invoice', i.id, i.number))} />}
              </Card>
            ))}
            {docs.data.proformas.map((p) => (
              <Card key={p.id}>
                <Text style={{ fontSize: 16, fontWeight: '700', color: C.navy }}>Proforma {p.number}</Text>
                <Note>{rupees(p.total)} · {p.status.toLowerCase()}</Note>
                <Button variant="secondary" title="View proforma" icon={<Ionicons name="eye-outline" size={20} color={C.ink} />} onPress={() => router.push(previewHref('proforma', p.id, p.number))} />
              </Card>
            ))}
          </>
        )
      ) : docs.error ? failed(docs) : <Loading />)}

      {tab === 'profile' && (profile.data ? (
        <>
          <Card>
            <H2>{profile.data.name}</H2>
            <Line k="Account number" v={profile.data.code} />
            {!!profile.data.gstin && <Line k="GSTIN" v={profile.data.gstin} />}
            <Line k="Signed in as" v={profile.data.login.name} />
            {profile.data.contact && <Line k="Your contact" v={`${profile.data.contact.name}${profile.data.contact.mobile ? ` · ${profile.data.contact.mobile}` : ''}`} />}
          </Card>
          <Card>{profile.data.addresses.map((a) => <View key={a.id}><Note style={{ fontSize: 14 }}>{a.kind === 'BILLING' ? 'Billing address' : 'Delivery address'}{a.isDefault ? ' (default)' : ''}</Note><Text style={{ fontSize: 15, color: C.ink, lineHeight: 21 }}>{a.text}</Text></View>)}</Card>
          <H2>Change request</H2>
          <Input label="What to change" value={msg} onChangeText={(t) => { setMsg(t); if (req.isSuccess) req.reset(); }} multiline placeholder="e.g. new delivery address"
            error={msg.trim() && msg.trim().length < 10 ? 'At least 10 letters' : null} />
          {req.error && <ErrorBox text={`Not sent. ${errorText(req.error)}`} onRetry={send} busy={req.isPending} />}
          <Button title="Send request" loading={req.isPending} disabled={msg.trim().length < 10} onPress={send} />
        </>
      ) : profile.error ? failed(profile) : <Loading />)}

      <Button variant="secondary" title="Sign out" loading={leaving} icon={<Ionicons name="log-out-outline" size={20} color={C.danger} />} style={{ marginTop: 12 }}
        onPress={() => { setLeaving(true); void signOut().then(() => router.replace('/login')).finally(() => setLeaving(false)); }} />
    </Screen>
  );
}
