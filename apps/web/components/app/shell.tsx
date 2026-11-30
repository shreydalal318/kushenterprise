'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { NAV, navFor, type NavItem } from '@/lib/nav';
import type { Principal } from '@kush/core';
import { StaffBell } from './staff-bell';

interface ShellUser extends Principal { name: string; email: string | null }

const RAIL_KEY = 'ke-sidebar-rail';
const initials = (name: string) => name.split(/s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '·';

export function AppShell({ user, children }: { user: ShellUser; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Desktop: the sidebar can be closed down to a strip of icons (remembered on this computer; Ctrl+B toggles).
  const [rail, setRail] = useState(false);
  useEffect(() => { try { setRail(localStorage.getItem(RAIL_KEY) === '1'); } catch { /* private window */ } }, []);
  const toggleRail = useCallback(() => setRail((r) => { try { localStorage.setItem(RAIL_KEY, r ? '0' : '1'); } catch { /* ignore */ } return !r; }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b' && !e.altKey && !e.shiftKey) { e.preventDefault(); toggleRail(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleRail]);
  const sections = navFor(user);
  const all = sections.flatMap((s) => s.items.map((i) => i.href));
  // Most specific match wins (so "Receive goods" doesn't also light up "Stock").
  const isActive = (i: NavItem) =>
    i.href === '/app' ? pathname === '/app' : pathname.startsWith(i.href) && !all.some((h) => h !== i.href && h.startsWith(i.href) && pathname.startsWith(h));

  const nav = (
    <nav aria-label="Main" className="flex flex-col gap-4 px-3 py-3">
      {sections.map((s) => (
        <div key={s.section || 'root'}>
          {s.section && <p className={cn('px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-white/50', rail && 'lg:hidden')}>{s.section}</p>}
          {s.section && rail && <div className="mx-3 mb-1 hidden border-t border-white/10 lg:block" aria-hidden />}
          <ul className="flex flex-col gap-0.5">
            {s.items.map((i) => (
              <li key={i.href}>
                <Link
                  href={i.href}
                  onClick={() => setOpen(false)}
                  aria-current={isActive(i) ? 'page' : undefined}
                  title={rail ? i.label : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm transition-colors',
                    rail && 'lg:justify-center lg:px-0 lg:py-2',
                    isActive(i) ? 'bg-white/12 font-semibold text-white shadow-[inset_3px_0_0_var(--color-teal)]' : 'text-white/80 hover:bg-white/8 hover:text-white',
                  )}
                >
                  <i.icon className="size-4 shrink-0" aria-hidden />
                  <span className={cn('flex-1', rail && 'lg:sr-only')}>{i.label}</span>
                  {i.phase && <span className={cn('rounded bg-white/10 px-1.5 text-[10px] font-medium text-white/60', rail && 'lg:hidden')}>P{i.phase}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className={cn('min-h-dvh lg:grid lg:transition-[grid-template-columns] lg:duration-200', rail ? 'lg:grid-cols-[68px_1fr]' : 'lg:grid-cols-[248px_1fr]')}>
      {/* Sidebar (desktop) / drawer (mobile & tablet portrait) */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col bg-navy text-white transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0',
          rail && 'lg:w-[68px]',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className={cn('flex h-16 items-center gap-3 border-b border-white/10 px-5', rail && 'lg:justify-center lg:px-0')}>
          <span className="grid size-9 place-items-center rounded-lg bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/logo-icon.png" alt="" className="h-5 w-auto" />
          </span>
          <span className={cn('font-semibold tracking-tight', rail && 'lg:hidden')}>Kush Enterprise</span>
          <button className="ml-auto lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-5" /></button>
        </div>
        <div className="scroll-dark flex-1 overflow-y-auto">{nav}</div>
        {/* Close the sidebar down to icons (desktop only; phones use the menu button). */}
        <button type="button" onClick={toggleRail} aria-label={rail ? 'Open the sidebar' : 'Close the sidebar'} title={rail ? 'Open the sidebar (Ctrl+B)' : 'Close the sidebar (Ctrl+B)'}
          className={cn('mx-3 mb-2 hidden items-center gap-3 rounded-lg px-3 py-1.5 text-sm text-white/70 hover:bg-white/8 hover:text-white lg:flex', rail && 'lg:justify-center lg:px-0')}>
          {rail ? <PanelLeftOpen className="size-4" aria-hidden /> : <><PanelLeftClose className="size-4" aria-hidden /><span>Close sidebar</span></>}
        </button>
        <div className={cn('border-t border-white/10 p-4', rail && 'lg:px-2')}>
          <StaffBell label={!rail} className={cn('rounded-lg px-2 py-1.5 text-white/80 hover:bg-white/8 hover:text-white', rail && 'lg:justify-center')} />
          {/* Password, devices and sign out are on the account page. */}
          <Link href="/app/account" title={rail ? `${user.name} · Account & sign out` : undefined} className={cn('mt-1 flex items-center gap-2 rounded-lg p-2 hover:bg-white/8', rail && 'lg:justify-center')}>
            {rail && <span className="hidden size-8 place-items-center rounded-full bg-white/15 text-xs font-semibold lg:grid" aria-hidden>{initials(user.name)}</span>}
            <span className={cn('min-w-0 flex-1', rail && 'lg:hidden')}>
              <span className="block truncate text-sm font-medium">{user.name}</span>
              <span className="block truncate text-xs text-white/60">{user.role === 'OWNER' ? 'Owner' : 'Employee'} · Account &amp; sign out</span>
            </span>
            <ChevronRight className={cn('size-4 shrink-0 text-white/50', rail && 'lg:hidden')} aria-hidden />
          </Link>
        </div>
      </aside>
      {open && <button aria-label="Close menu" className="fixed inset-0 z-30 bg-ink/40 lg:hidden" onClick={() => setOpen(false)} />}

      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-white/90 px-4 backdrop-blur lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Open menu" className="rounded-md p-1.5 hover:bg-aqua-50"><Menu className="size-5" /></button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logo-primary.png" alt="Kush Enterprise" className="h-6 w-auto" />
          <StaffBell className="ml-auto rounded-md p-1.5 text-muted hover:bg-aqua-50" />
        </header>
        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}

export { NAV };
