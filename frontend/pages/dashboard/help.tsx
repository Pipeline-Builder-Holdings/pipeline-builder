// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Search, CornerDownLeft } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { Card } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';
import { RetryError } from '@/components/ui/RetryError';
import { HelpSearchResultCard } from '@/components/help/HelpSearchResult';
import { HelpSearchBox } from '@/components/help/HelpSearchBox';
import { HelpTopicGroup } from '@/components/help/HelpTopicGroup';
import { WhatsNewPanel } from '@/components/help/WhatsNewPanel';
import { ContactSupportCard } from '@/components/help/ContactSupportCard';
import { useHelpSearch } from '@/lib/help/use-help-search';
import { sectionElementId, topicElementId } from '@/components/help/section-anchor';

/**
 * The topic (and optional section) a `#topic-<id>[/<section>]` hash names, or
 * null for any other hash. Ask citations append the cited section; the page
 * scrolls to it when the topic has that section, and to the topic otherwise.
 */
function topicFromHash(hash: string): { id: string; section?: string } | null {
  const m = /^#topic-([^/]+)(?:\/(.+))?$/.exec(hash);
  if (!m) return null;
  // A hand-edited or truncated link can carry a broken `%` escape; that names
  // no topic, and must not throw out of the effect that follows it.
  try {
    return { id: decodeURIComponent(m[1]!), ...(m[2] ? { section: decodeURIComponent(m[2]) } : {}) };
  } catch {
    return null;
  }
}

/** The `q` a router URL carries, '' when it has none. */
function queryOf(url: string): string {
  return new URL(url, 'http://local').searchParams.get('q') ?? '';
}

export default function HelpPage() {
  const { user, isReady, can } = useAuthGuard();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // The topic a `#topic-<id>` link asked for. Ask citations link here, and a
  // reader can hand a colleague the URL of the thing they are reading — neither
  // worked while the page kept all of its state in `useState`.
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  // The section of `openId` the link cited, if any.
  const [openSection, setOpenSection] = useState<string | undefined>(undefined);
  // Bumped per followed link, so following the SAME link again scrolls again.
  const [scrollTick, setScrollTick] = useState(0);
  // The `?q=` being seeded into `query`, until it lands (see the mirror effect).
  const seedRef = useRef<string | null>(null);
  // The `?q=` this page last wrote itself: its echo back through the router is
  // not a navigation, and re-seeding from it would clobber keystrokes typed
  // since (the URL lags the box by one `replace`).
  const writtenRef = useRef<string | null>(null);
  // The `?q=` of this page's `replace` still to complete, so its
  // routeChangeComplete is not mistaken for a followed link.
  const echoRef = useRef<string | null>(null);

  /** Open (and scroll to) the topic a `#topic-…` hash names; a search would hide it. */
  const followHash = useEffectEvent((hash: string) => {
    const target = topicFromHash(hash);
    if (!target) return;
    setQuery('');
    setOpenId(target.id);
    setOpenSection(target.section);
    setScrollTick((n) => n + 1);
  });

  // Seed from the URL once the router has parsed it. `isReady` matters on a cold
  // load: query is an empty object during prerender, and seeding from that would
  // clear a `?q=` the reader arrived with. ANY change of `q` is applied — to ''
  // too, so a link from `?q=x` to the bare page leaves no stale search behind.
  useEffect(() => {
    if (!router.isReady) return;
    const q = typeof router.query.q === 'string' ? router.query.q : '';
    // The echo of this page's own write is not a navigation: following the
    // hash again would clear the search the reader is typing.
    if (q === writtenRef.current) return;
    writtenRef.current = q;
    seedRef.current = q || null;
    setQuery(q);
    followHash(window.location.hash);
  }, [router.isReady, router.query.q]);

  // A `#topic-…` link followed while the page is ALREADY mounted — an Ask
  // citation clicked from here, or a second citation. Next reports a same-path
  // hash change as `hashChangeComplete`, and one that also changed the query as
  // `routeChangeComplete`; the mount-time read above sees neither.
  useEffect(() => {
    const onNavigate = (url: string) => {
      const i = url.indexOf('#');
      followHash(i < 0 ? '' : url.slice(i));
    };
    // The mirror effect's own `replace` keeps the hash and completes as a
    // route change too; that one is not a link followed.
    const onRouteChange = (url: string) => {
      if (echoRef.current !== null && queryOf(url) === echoRef.current) {
        echoRef.current = null;
        return;
      }
      onNavigate(url);
    };
    router.events.on('hashChangeComplete', onNavigate);
    router.events.on('routeChangeComplete', onRouteChange);
    return () => {
      router.events.off('hashChangeComplete', onNavigate);
      router.events.off('routeChangeComplete', onRouteChange);
    };
  }, [router.events]);

  // Mirror the search back into the URL so a result set is linkable. `replace`,
  // not `push`: typing would otherwise write one history entry per keystroke and
  // make Back unusable. `shallow` keeps it from re-running data fetching.
  //
  // Holds off until a seeded `?q=` has reached `query`: the seed effect above
  // calls `setQuery(q)` in the same commit this first runs in, so that run still
  // sees the pre-seed '' and would strip the `?q=` the reader arrived with.
  //
  // The URL write is an Effect Event: it reads the CURRENT router, but `router`
  // is not a trigger — it changes identity on every navigation, so as a dep
  // the write's own `replace` would re-enter this effect.
  const writeQueryToUrl = useEffectEvent((q: string) => {
    const current = typeof router.query.q === 'string' ? router.query.q : '';
    if (current === q) return;
    writtenRef.current = q;
    echoRef.current = q;
    const url = { pathname: router.pathname, query: q ? { q } : {}, hash: window.location.hash };
    void router.replace(url, undefined, { shallow: true });
  });
  useEffect(() => {
    if (!router.isReady) return;
    if (seedRef.current !== null) {
      if (query !== seedRef.current) return;
      seedRef.current = null;
    }
    writeQueryToUrl(query);
  }, [query, router.isReady]);

  // Corpus load, search and miss reporting, shared with the Ask drawer's topics
  // view — which needs the identical five things and had its own copy of all of
  // them. The corpus stays a dynamic import inside the hook, so the page shell
  // still paints from the route chunk.
  const { groups, topics, results, searching, error: corpusError, retry: retryCorpus } = useHelpSearch(query);

  // The browser cannot honour the fragment itself: the anchor does not exist
  // until the corpus chunk has arrived and rendered, which is long after the
  // initial scroll. Scroll once both the topic and its element are present.
  //
  // A cited SECTION is scrolled to by id: it renders as `topic-<id>/<anchor>`,
  // the citation's own hash (see components/help/section-anchor). An anchor
  // the topic has no section for — a sub-heading, a renamed heading — falls
  // back to the topic itself.
  useEffect(() => {
    if (!openId || groups === null) return;
    const topicEl = document.getElementById(topicElementId(openId));
    if (!topicEl) return;
    const findSection = () => (openSection ? document.getElementById(sectionElementId(openId, openSection)) : null);
    const now = findSection();
    if (now || !openSection) { (now ?? topicEl).scrollIntoView({ block: 'start' }); return; }
    // An already-mounted topic expands in its own effect, one render after
    // this one — so its sections may not exist yet. Look once more after that
    // render lands, then settle for the topic.
    const retry = window.setTimeout(() => { (findSection() ?? topicEl).scrollIntoView({ block: 'start' }); }, 0);
    return () => window.clearTimeout(retry);
  }, [openId, openSection, scrollTick, groups]);

  const totalSections = useMemo(
    () => results.reduce((n, r) => n + r.sectionCount, 0),
    [results],
  );

  // `/` focuses search from anywhere on the page, Escape clears it. Both are
  // skipped while the user is typing in another field.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if (e.key === '/' && !typing) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === 'Escape' && el === inputRef.current) {
        setQuery('');
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout title="Help" subtitle="Guides, references, and what's new">
      {/* Two columns: search + topics stack in the main column; "What's new"
          is a sticky sidebar spanning both rows, so the (taller) feed doesn't
          push the topics down and leave a gap under the search box.
          `lg:grid-rows-[auto_1fr]` keeps the spanning sidebar from stretching
          the search row. DOM order (search → feed → topics) gives phones a
          sensible stack; the feed hides there while searching so results sit
          directly under the input. */}
      <div className="max-w-7xl grid grid-cols-1 gap-4 items-start lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr]">
        <div className="lg:col-start-1 lg:row-start-1">
          <HelpSearchBox
            query={query}
            onQueryChange={setQuery}
            inputRef={inputRef}
            topicCount={topics.length}
            resultCount={results.length}
            sectionCount={totalSections}
          />
        </div>

        {/* The sidebar is also Help's only outbound path — "contact support"
            sits ABOVE the changelog so a stuck reader meets it first, and it
            stays visible while searching (a failed search is exactly when
            someone needs a human). */}
        <aside className="lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-24 space-y-4">
          <ContactSupportCard canMessage={can('messages:read')} />
          <div className={searching ? 'hidden lg:block' : ''}>
            <WhatsNewPanel />
          </div>
        </aside>

        <div className="min-w-0 lg:col-start-1 lg:row-start-2">
          {corpusError ? (
            /* The corpus chunk failed to load. Without this the browse view
               would sit on skeletons forever and a search would claim nothing
               matches — neither true, neither recoverable. */
            <RetryError
              title="Couldn't load help topics"
              message="Check your connection and try again."
              onRetry={retryCorpus}
            />
          ) : searching ? (
            /* RESULTS view — replaces the category browse entirely while searching. */
            <div className="space-y-3">
              {results.length === 0 ? (
                <Card className="text-center py-12">
                  <Search className="w-8 h-8 mx-auto text-fg-subtle" />
                  <p className="mt-3 text-sm text-fg-muted">
                    Nothing matches <span className="font-medium">&quot;{query}&quot;</span>.
                  </p>
                  <p className="mt-1 text-xs text-fg-muted">
                    Search covers titles, section headings, body text, code samples and table cells.
                  </p>
                  <button
                    type="button"
                    onClick={() => { setQuery(''); inputRef.current?.focus(); }}
                    className="mt-4 text-xs action-link inline-flex items-center gap-1"
                  >
                    <CornerDownLeft className="w-3 h-3" /> Back to all topics
                  </button>
                </Card>
              ) : (
                results.map((result, i) => (
                  <HelpSearchResultCard
                    key={result.topic.id}
                    result={result}
                    query={query}
                    defaultOpen={i === 0}
                  />
                ))
              )}
            </div>
          ) : (
            /* BROWSE view — the category index. Skeletons stand in for the
               groups only until the corpus chunk lands. */
            <div className="space-y-5">
              {groups === null
                ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)
                : groups.map((group, gi) => (
                  <HelpTopicGroup
                    key={group.category}
                    category={group.category}
                    topics={group.topics}
                    openFirst={gi === 0}
                    openId={openId}
                  />
                ))}
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
