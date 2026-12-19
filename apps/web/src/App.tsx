import { useEndPull } from "./useEndPull";
import { ArrowLeft } from "@dakia/ui/icons";
import { threadTargets, unchangedTargets, type ThreadAction } from "./threadActions";
import { groupThreads, useThreadCounts } from "./useThreadCounts";
import { AutomatedFilterRail } from "./AutomatedFilterRail";
import { MatchingSelection } from "./MatchingSelection";
import { snoozeTime } from "./snoozeTime";
import { Button, DropdownMenu, DropdownMenuItem, IconButton, Toast, Tooltip, useDakiaColorScheme } from "@dakia/ui";
import { DateTimeDialog } from "./DateTimeDialog";
import { deviceTranslator } from "./deviceTranslation";
import { useSearchSupplements } from "./useSearchSupplements";
import { useRuleUpdates } from "./mailRules";
import { localMailCache } from "./localMailCache";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { measureElement, useVirtualizer } from "@tanstack/react-virtual";
import {
  Archive,
  Layers,
  ReceiptText,
  ShoppingBag,
  Truck,
  CalendarDays,
  KeyRound,
  Plane,
  Newspaper,
  Tag,
  ShieldCheck,
  Settings,
  FolderInput,
  ChevronDown,
  Clock,
  DraftsIcon,
  Inbox,
  LogOut,
  Mail,
  Menu,
  Moon,
  ComposeIcon,
  RefreshCw,

  Send,
  ShieldAlert,
  Star,
  FilledStar,
  Sun,
  Trash2,
  X,
} from "@dakia/ui/icons";
import type {
  Account,
  Change,
  ConversationPage,
  Draft,
  Message,
  MessageContent,
  SearchPage,
  Submission,
} from "@dakia/api-types";
import { escapeHtml } from "@dakia/mail-renderer";
import { api, ApiFailure, OperationQueue, optimistic } from "./api";
import { MailSearch } from "./MailSearch";
import { Composer, newDraft } from "./Composer";
import { AccountSetup } from "./AccountSetup";
import { MailboxSettingsDialog } from "./MailboxSettings";
import { AccountRemoval } from "./AccountRemoval";
import { Empty, Modal, ToastStack } from "./ui";
import { DraftList, ScheduledList } from "./Records";

import { extraApi } from "./extra-api";
import { useMailEvents } from "./useMailEvents";
import { usePullToRefresh } from "./usePullToRefresh";
import { Workspace } from "./Workspace";
import { ReleaseNotice } from "./Releases";
import { InstallApp, MobileInstallPrompt } from "./InstallApp";
import { InboxSyncStatus } from "./InboxSyncStatus";
import { RefreshButton } from "./RefreshButton";
import { AccountSyncIndicator } from "./AccountSyncIndicator";
import { MessageActions } from "./MessageActions";
import { MoveMessages } from "./MoveMessages";
import { submissionLabel } from "./scheduled";
import { useImagePrivacy } from "./useImagePrivacy";
import { canDismissMail, canUseMailShortcut, plainKey } from "./keyboard";

import { KeyboardHints, ShortcutKeys, shortcutGroups, menuKeyboardHint, useKeyboardPreferences } from "./KeyboardHints";

import { Conversation } from "./Conversation";
import { useCleanupProjection } from "./cleanupJobs";
import { replyDraft } from "./reply";
import { emptySelection, reconcileSelection, selectMail, selectionMembers } from "./selection";
import { classification, correctionTargets, matchesClassification, type InboxTab, type MailFilter } from "./classification";
import { MailDetails } from "./MailDetails";
import { AttentionStrip } from "./AttentionStrip";
import { mailRows, mailSearchSections } from "./mailRows";
import { formatMailDate } from "./mailDate";
import { useMailInfiniteLoading } from "./useMailInfiniteLoading";
import { composeLink, mailtoDraft, rememberComposeLink } from "./mailto";
import { notificationLink, rememberNotificationLink } from "./notificationLink";
import { useAppHistory, useBackLayer } from "./appHistory";

type Nav =
  | "INBOX"
  | "Needs attention"
  | "Starred"
  | "Snoozed"
  | "Sent"
  | "Drafts"
  | "Trash"
  | "Spam"
  | "Scheduled";
const automatedFilters = [
  { value: "transactions", label: "Transactions", icon: ReceiptText },
  { value: "order", label: "Orders", icon: ShoppingBag },
  { value: "shipping", label: "Shipping", icon: Truck },
  { value: "event_invitation", label: "Invitations", icon: CalendarDays },
  { value: "verification_code", label: "Codes", icon: KeyRound },
  { value: "flight_booking", label: "Flights", icon: Plane },
  { value: "newsletter", label: "Newsletters", icon: Newspaper },
  { value: "offer", label: "Offers", icon: Tag },
  { value: "security_alert", label: "Security alerts", icon: ShieldCheck },
] as const;
const navs = [
  { id: "INBOX", label: "Unified inbox", icon: Inbox },
  { id: "Needs attention", label: "Needs attention", icon: ShieldAlert },
  { id: "Starred", label: "Starred", icon: Star },
  { id: "Snoozed", label: "Snoozed", icon: Clock },
  { id: "Sent", label: "Sent", icon: Send },
  { id: "Drafts", label: "Drafts", icon: DraftsIcon },
  { id: "Scheduled", label: "Scheduled", icon: Clock },
  { id: "Trash", label: "Trash", icon: Trash2 },
  { id: "Spam", label: "Spam", icon: ShieldAlert },
] as const;
// Spam views query the \Junk special-use attribute / Graph's Junk folder, not a literal "Spam" name.
const folderForNav = (nav: Nav) => (nav === "Needs attention" ? "INBOX" : nav === "Spam" ? "Junk" : nav);
const identity = (m: Message) => `${m.account_id}/${m.id}`;
const failureSummary = (failures: string[]) => failures.length > 1
  ? `${failures[0]} ${failures.length - 1} other messages also need checking.` : failures[0];

const time = (t: string) => formatMailDate(t);
const operations = new OperationQueue((operation, owner) => {
  if (operation.change.kind === "archive") return localMailCache.archiveVerified(owner, operation.account_id, operation.target_id, operation.revision);
  localMailCache.recordVerified(owner, operation);
  return Promise.resolve(true);
});
export function App() {
  const client = useQueryClient();
  const [pendingCompose] = useState(composeLink);
  const composeConsumed = useRef(false);
  const initialLink = useRef(notificationLink());
  const [online, setOnline] = useState(navigator.onLine);
  const session = useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      const ticket = localMailCache.ticket();
      const session = await api.session();
      if (!await localMailCache.identify(session.user_id, client, ticket)) throw new ApiFailure(401, "session_changed", "Please sign in again.");
      return session;
    },
    retry: false,
    enabled: online,
  });
  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: async () => {
      const ticket = localMailCache.ticket();
      const accounts = await api.accounts();
      await localMailCache.activate(session.data!.user_id, accounts, client, ticket);
      return accounts;
    },
    enabled: !!session.data,
  });
  const { alwaysLoadImages, setAlwaysLoadImages, blockHiddenImages, setBlockHiddenImages } = useImagePrivacy(session.data?.user_id);
  useEffect(() => () => deviceTranslator.reset(), [session.data?.user_id]);
  const keyboardPreferences = useKeyboardPreferences(session.data?.user_id);
  const [shortcutHelp, setShortcutHelp] = useState(false);
  const [account, setAccount] = useState("all");
  const [nav, setNav] = useState<Nav>("INBOX");
  const [view, setView] = useState<InboxTab>("all");
  const [typeFilter, setTypeFilter] = useState<(typeof automatedFilters)[number]["value"] | "">("");
  const tabOwner = useRef("");
  useEffect(() => {
    const owner = session.data?.user_id;
    if (!owner) return;
    if (tabOwner.current !== owner) {
      tabOwner.current = owner;
      try { const saved = localStorage.getItem(`dakia-inbox-tab:${owner}`); setView(saved === "conversations" || saved === "personal" ? "conversations" : "all"); } catch { setView("all"); }
    }
  }, [session.data?.user_id]);
  function changeTab(tab: InboxTab) {
    positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] = listRef.current?.scrollTop || 0;
    savedSelections.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] = currentSelection;
    if (tab === "all") setTypeFilter("");
    setView(tab);
    try { if (session.data) localStorage.setItem(`dakia-inbox-tab:${session.data.user_id}`, tab); } catch { /* denied storage */ }
  }
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const inboxFilter: MailFilter = !q && nav === "INBOX" ? { ...(view === "conversations" ? { conversations: true } : {}), ...(view === "all" && typeFilter ? typeFilter === "transactions" ? { transactions: true } : { email_type: typeFilter } : {}) } : !q && nav === "Needs attention" ? { attention: true } : {};
  const listDate = (m: Message) => inboxFilter.conversations ? m.classification?.conversation_at ?? m.received_at : m.received_at;
  const categoryFilter = JSON.stringify({ revision: "conversations-2", ...inboxFilter });

  const [selected, setSelected] = useState<Message | null>(null);
  const savedSelections = useRef<Record<string, ReturnType<typeof emptySelection>>>({});
  const [selection, setSelection] = useState(() => emptySelection("", "all"));
  const [matching, setMatching] = useState<{ scope: string; rows: Message[]; summaries?: Map<string, import("./api").ThreadSummary> }>();
  const [selectionReset, setSelectionReset] = useState(0);
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [committedOverrides, setOverrides] = useState<Record<string, Message>>({});
  const [resolving, setResolving] = useState<Record<string, Message>>({});
  const overrides = useMemo(() => ({ ...committedOverrides, ...resolving }), [committedOverrides, resolving]);
  const [removed, setRemoved] = useState<Record<string, symbol>>({});
  const [restoredRows, setRestoredRows] = useState<Record<string, { message: Message; scope: string; token: symbol }>>({});
  const { colorScheme, setColorScheme } = useDakiaColorScheme();
  const dark = colorScheme === "dark";
  const [sidebar, setSidebar] = useState(false);
  const [workspace, setWorkspace] = useState(false);
  const [updatesFocus, setUpdatesFocus] = useState(0);
  const [setup, setSetup] = useState(false);
  const [reconnect, setReconnect] = useState<Account | null>(null);
  const [settingsAccount, setSettingsAccount] = useState<Account | null>(null);
  const [removingAccount, setRemovingAccount] = useState<Account | null>(null);
  const [compose, setCompose] = useState<{
    draft: Draft;
    quote?: string;
    initialDue?: string;
    forwardAttachments?: import("@dakia/api-types").Attachment[];
  } | null>(null);
  const [error, setError] = useState<unknown>(() => {
    const microsoft = new URLSearchParams(window.location.search).get("microsoft_error");
    if (microsoft) {
      const messages: Record<string, string> = {
        cancelled: "Microsoft sign-in was cancelled. You can try connecting again.",
        expired: "Microsoft sign-in expired. Start connecting again.",
        mismatch: "Choose the Microsoft account that matches the email you entered.",
        permission: "Allow mail access when connecting your Microsoft account. Your organization may require admin approval.",
        offline: "Microsoft didn’t grant ongoing access. Try connecting again.",
      };
      return new Error(messages[microsoft] || "Couldn’t finish connecting Microsoft. Ask your operator to check the client secret, tenant, and admin consent, then try again.");
    }
    const reason = new URLSearchParams(window.location.search).get("gmail_error");
    if (!reason) return undefined;
    const messages: Record<string, string> = {
      cancelled: "Google sign-in was cancelled. You can try connecting again.",
      expired: "Google sign-in expired. Start connecting again.",
      mismatch: "Choose the Google account that matches the email you entered.",
      permission: "Allow mail access when connecting your Google account.",
      offline: "Google didn’t grant ongoing access. Try connecting again.",
      exchange: "Dakia couldn’t finish Google sign-in. Try connecting again in Settings.",
      profile: "Dakia couldn’t confirm your Google account. Try connecting again in Settings.",
      authentication: "Google sign-in finished, but Gmail rejected the connection. Reconnect in Settings and allow mail access.",
      connection: "Google sign-in finished, but Dakia couldn’t reach Gmail. Try connecting again in Settings.",
    };
    return new Error(messages[reason] || "Couldn’t finish connecting Gmail. Check your account in Settings and try again.");
  });
  const [deepLinkError, setDeepLinkError] = useState<unknown>();
  const deepLinkPending = useRef(true);
  const [actionError, setActionError] = useState<string>();
  const attemptedReads = useRef(new Set<string>());
  const [pendingTargets, setPendingTargets] = useState<Record<string, number>>({});
  const [trackedSubmission, setTrackedSubmission] = useState<{
    submission: Submission;
    scheduledForLater: boolean;
  } | null>(null);
  const [toast, setToast] = useState<{ id: string; message: string } | null>(null);
  const [toastStack, setToastStack] = useState<HTMLDivElement | null>(null);
  const [dismissedSubmission, setDismissedSubmission] = useState<string>();
  const [snooze, setSnooze] = useState<Message[] | null>(null);
  const [move, setMove] = useState<Message[] | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const positions = useRef<Record<string, number>>({});
  const route = { account, nav, view, typeFilter, q, search, categoryFilter, selected, workspace };
  const navigation = useAppHistory(route, next => {
    deepLinkPending.current = false; setDeepLinkError(undefined);
    if (account !== next.account || nav !== next.nav || q !== next.q) clearSelection();
    setAccount(next.account); setNav(next.nav); setView(next.view); setTypeFilter(next.typeFilter);
    setQ(next.q); setSearch(next.search);
    setSelected(next.selected); setWorkspace(next.workspace); setSidebar(false);
  }, !!session.data);
  useBackLayer(() => setSidebar(false), sidebar);
  const replyIntent = useRef(0);
  useEffect(() => { replyIntent.current++; }, [account, nav, q, selected, workspace, compose]);
  const mutationTokens = useRef(new Map<string, symbol>());
  const actionIntents = useRef(new Map<string, number>());
  const actionSequence = useRef(0);
  const settledTokens = useRef(new Map<string, symbol>());
  const ready = (accounts.data || []).filter(
    (a) => account === "all" || a.id === account,
  );
  const ids = ready.map((a) => a.id);
  const restoredUser = useRef<string | null>(null);
  // Mask durable pending rows before an authorized saved snapshot is painted.
  useLayoutEffect(() => {
    const user = session.data?.user_id;
    if (!user || !accounts.data || restoredUser.current === user) return;
    restoredUser.current = user;
    const pending = operations.restore(user).filter(op => accounts.data!.some(account => account.id === op.account_id));
    if (!pending.length) return;
    const token = Symbol();
    const failures: string[] = [];
    setRemoved(old => ({ ...old, ...Object.fromEntries(pending.filter(op => ["archive", "trash", "spam", "move", "snooze"].includes(op.change.kind)).map(op => [`${op.account_id}/${op.target_id}`, token])) }));
    setPendingTargets(old => {
      const next = { ...old };
      for (const op of pending) {
        const id = `${op.account_id}/${op.target_id}`;
        next[id] = (next[id] || 0) + 1;
      }
      return next;
    });
    void Promise.all(pending.map(op => operations.resume(op).catch(error => {
      const account = accounts.data!.find(account => account.id === op.account_id)!;
      failures.push(`${account.display_name}: ${error instanceof Error ? error.message : "Pending action could not be verified."}`);
      setActionError(failureSummary(failures));
      setRemoved(old => {
        const next = { ...old };
        const id = `${op.account_id}/${op.target_id}`;
        if (next[id] === token) delete next[id];
        return next;
      });
    }).finally(() => releasePending(`${op.account_id}/${op.target_id}`))))
      .finally(async () => {
        await client.invalidateQueries({ queryKey: ["mail"] });
        setRemoved(old => Object.fromEntries(Object.entries(old).filter(([, value]) => value !== token)));
      });
  }, [session.data?.user_id, accounts.data, client]);
  useRuleUpdates();
  useMailEvents(accounts.data || []);
  const cleanupRows = useCleanupProjection(accounts.data || []);
  const deepLinkOpened = useRef(false);
  useEffect(() => {
    if (!accounts.data || deepLinkOpened.current || !deepLinkPending.current) return;
    const link = initialLink.current;
    const a = link?.account;
    const id = link?.message;
    if (!a || !id || !accounts.data.some((account) => account.id === a)) return;
    deepLinkOpened.current = true;
    void api
      .contentById(a, id)
      .then((result) => {
        if (!deepLinkPending.current) return;
        client.setQueryData(["content", a, id], result);
        void open(result.message, a);
      })
      .catch(error => { if (deepLinkPending.current) setDeepLinkError(error); });
  }, [accounts.data, client]);
  const mailboxCounts = useQuery({
    queryKey: ["mailbox-counts", ids], enabled: !!session.data && !!accounts.data,
    queryFn: async ({ signal }) => {
      const counts = await Promise.all(ids.map(id => api.mailboxCounts(id, signal)));
      return counts.reduce((sum, count) => ({ starred: sum.starred + count.starred, attention: sum.attention + count.attention }), { starred: 0, attention: 0 });
    },
    refetchInterval: 15000, retry: false,
  });
  const snoozeState = useQuery({
    queryKey: ["snoozes", ids], enabled: !!session.data && ids.length > 0,
    queryFn: async ({ signal }) => (await Promise.all(ids.map(async account_id =>
      (await api.snoozes(account_id, signal)).map(row => ({ ...row, account_id }))))).flat(),
    refetchInterval: 30000, retry: false,
  });
  const [snoozeClock, setSnoozeClock] = useState(Date.now);
  useEffect(() => {
    if (!snoozeState.data?.length) return;
    const timer = setInterval(() => setSnoozeClock(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [snoozeState.data?.length]);
  const snoozedThreads = useMemo(() => Object.fromEntries((snoozeState.data || [])
    .filter(row => Date.parse(row.until) > Date.now()).map(row => [`${row.account_id}/${row.thread_id}`, row])), [snoozeState.data, snoozeClock]);
  const snoozedCount = Object.values(snoozedThreads).reduce((sum, row) => sum + row.message_count, 0);
  const listKey = ["mail", account, nav, q, categoryFilter, ids];
  const explicitRefresh = useRef(false);
  const mail = useInfiniteQuery<SearchPage, Error, InfiniteData<SearchPage>, typeof listKey, string | null>({
    queryKey: listKey,
    initialPageParam: null as string | null,
    enabled:
      !!accounts.data &&
      !workspace &&
      ids.length > 0 &&
      !["Drafts", "Scheduled"].includes(nav),
    staleTime: 30000,
    refetchInterval: query => query.state.data?.pages.some(p => p.cache_preview) ? false : query.state.data?.pages.some(p => p.pending) ? 3000 : 60000,
    queryFn: async ({ pageParam, signal }): Promise<SearchPage> => {
      if (q) return client.fetchQuery({
        queryKey: ["search-page", q, ids, categoryFilter, pageParam],
        queryFn: ({ signal }) => api.search(q, ids, pageParam, undefined, signal, false, false, true),
        staleTime: pageParam ? 30000 : 0,
        retry: false,
      });
      // Use cached search for single-account folders too.
      return api.search(
          nav === "Starred"
            ? "is:starred"
            : nav === "Snoozed"
              ? "is:snoozed"
              : `folder:${folderForNav(nav)}`,
          ids,
          pageParam,
          undefined,
          signal,
          false,
          explicitRefresh.current,
          true,
          inboxFilter,
        );
    },
    // Repeated opaque cursors are not progress, including multi-page cycles.
    getNextPageParam: (page, _pages, _param, params) =>
      page.continuation && !params.includes(page.continuation) ? page.continuation : undefined,
    retry: false,
  });
  const [attentionNow, setAttentionNow] = useState(Date.now);
  useEffect(() => { if (nav !== "Needs attention") return; const timer = setInterval(() => setAttentionNow(Date.now()), 15000); return () => clearInterval(timer); }, [nav]);
  useEffect(()=>()=>{
    void client.cancelQueries({predicate:query=>query.queryKey[0]==="search-page" && query.queryKey[1]===q && JSON.stringify(query.queryKey[2])===JSON.stringify(ids) && query.queryKey[3]===categoryFilter});
  },[client,q,ids.join(","),categoryFilter]);
  const providerRoots=q ? (mail.data?.pages.flatMap(page=>page.supplement||[])||[]).filter((root,index,all)=>all.findIndex(other=>other.account_id===root.account_id)===index) : [];
  const supplements=useSearchSupplements(q,ids,undefined,providerRoots,!mail.isFetching,categoryFilter);
  const supplementRefresh=useRef({ refresh:supplements.refresh, key:listKey });
  supplementRefresh.current={ refresh:supplements.refresh, key:listKey };
  const primaryHasNext=mail.hasNextPage && !(providerRoots.length && !mail.data?.pages.at(-1)?.index_page);
  const hasNext=primaryHasNext || supplements.hasNextPage;
  const fetchingMore=mail.isFetchingNextPage || supplements.isFetching;
  const { filtered, loadedPages } = useMemo(() => {
    // A pending server projection may already have removed the cached row.
    // Keep failed originals in their source query until a fresh read reconciles.
    const restored = Object.values(restoredRows).filter(row => row.scope === JSON.stringify(listKey)).map(row => row.message);
    const loadedPages = [...(mail.data?.pages || []), ...supplements.pages];
    let all = mailRows([...loadedPages, { rows: restored }], overrides, inboxFilter.conversations).filter(m => !removed[identity(m)]);
    // Frozen cleanup targets use the same account/message identity and Trash
    // projection as ordinary mail actions, independent of stale cached pages.
    if (nav === "Trash" && !q) all = mailRows([{ rows: all }, { rows: Object.values(cleanupRows).filter(m => ids.includes(m.account_id)) }], cleanupRows);
    else all = all.filter(m => !cleanupRows[identity(m)]);
    if (!q && (nav === "INBOX" || nav === "Needs attention"))
      all = all.filter((m) =>
        m.folder_ids.some((f) => f.toUpperCase() === "INBOX") && !snoozedThreads[`${m.account_id}/${m.thread_id}`],
      );
    if (!q && nav === "Snoozed" && snoozeState.isSuccess) all = all.filter(m => !!snoozedThreads[`${m.account_id}/${m.thread_id}`]);
    if (nav === "Starred") all = all.filter((m) => m.starred);
    const filtered = all.filter(m => matchesClassification(m, inboxFilter));
    return { filtered, loadedPages };
  }, [mail.data, supplements.pages, overrides, removed, restoredRows, nav, q, account, categoryFilter, accounts.data, cleanupRows, snoozedThreads, snoozeState.isSuccess, attentionNow]);
  const selectionScope = JSON.stringify([account, nav, q, view === "all" ? typeFilter : "", ids, workspace]);
  const matchingScope = `${selectionScope}/${view}`;
  const allMatching = matching?.scope === matchingScope ? matching.rows : undefined;
  const { messages, counts: threadCounts, representative, unread, members, summaries } =
    useThreadCounts(filtered, allMatching ? matching?.summaries : undefined);
  const searchGroups = q ? mailSearchSections(messages, loadedPages) : { topMatches: [], recent: messages };
  const rows = [...searchGroups.topMatches, ...searchGroups.recent];
  const rowId = (message: Message) => representative.get(identity(message)) ?? identity(message);
  const selectedRow = selected && rowId(selected);
  const searchMatches=useMemo(()=>new Map([...mail.data?.pages||[],...supplements.pages].flatMap(page=>page.search?.matches||[]).map(match=>[`${match.account_id}/${match.message_id}`,match])),[mail.data,supplements.pages]);
  const cursor = mail.data?.pages.at(-1)?.continuation;
  const lastContinuation = primaryHasNext ? cursor : undefined;
  // Start provider reconciliation after a preview without waiting for scroll.
  useEffect(() => {
    if (!providerRoots.length && mail.data?.pages.at(-1)?.cache_preview && !mail.data?.pages.at(-1)?.index_page && mail.hasNextPage && !mail.isFetching && !mail.isError)
      void mail.fetchNextPage({ cancelRefetch: false });
  }, [mail.data, providerRoots.length, mail.hasNextPage, mail.isFetching, mail.isError, mail.fetchNextPage]);
  // Warm exactly one following page without appending it or changing scroll.
  // Query keys bind both account scope and query. Foreground load reuses the
  // same promise, so prefetched local continuations are never fetched twice.
  useEffect(() => {
    if (q && lastContinuation && mail.data?.pages.at(-1)?.index_page && !mail.isFetching && !mail.isError)
      void client.prefetchQuery({
        queryKey: ["search-page", q, ids, categoryFilter, lastContinuation],
        queryFn: ({ signal }) => api.search(q, ids, lastContinuation, undefined, signal, false, false, true),
        staleTime: 30000,
        retry: false,
      });
  }, [q, ids.join(","), categoryFilter, lastContinuation, mail.data, mail.isFetching, mail.isError, client]);
  const paginationStalled = supplements.stalled || !!cursor && !!mail.data?.pageParams.includes(cursor);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const refreshMail = useCallback(() => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const work = (async () => {
      setManualRefreshing(true);
      explicitRefresh.current = true;
      const providerRefresh=supplementRefresh.current;
      try {
        await reconcileMail(true);
        const latest=client.getQueryData<InfiniteData<SearchPage>>(providerRefresh.key);
        const roots=(latest?.pages.flatMap(page=>page.supplement||[])||[]).filter((root,index,all)=>all.findIndex(other=>other.account_id===root.account_id)===index);
        providerRefresh.refresh(roots);
      } finally {
        setManualRefreshing(false);
        explicitRefresh.current = false;
      }
    })().finally(() => { refreshInFlight.current = null; });
    refreshInFlight.current = work;
    return work;
  }, [client]);
  const pull = usePullToRefresh(listRef, !workspace && !mail.isPending && !["Drafts", "Scheduled"].includes(nav), refreshMail);
  const sectionScope = JSON.stringify([account, nav, q, categoryFilter, ids]);
  const items = useMemo(() => {
    if (searchGroups.topMatches.length > 0 && searchGroups.recent.length > 0) {
      return [
        { kind: "heading" as const, id: "heading:top-matches", label: "Top matches" },
        ...searchGroups.topMatches.map(message => ({ kind: "mail" as const, message })),
        { kind: "heading" as const, id: "heading:most-recent", label: "Most recent" },
        ...searchGroups.recent.map(message => ({ kind: "mail" as const, message })),
      ];
    }
    return rows.map(message => ({ kind: "mail" as const, message }));
  }, [rows, searchGroups]);
  function loadMore() {
    if (primaryHasNext && !mail.isFetching) void mail.fetchNextPage({ cancelRefetch: false });
    else if (!primaryHasNext && supplements.hasNextPage && !supplements.isFetching) supplements.loadMore();
  }
  const footer = useMailInfiniteLoading(listRef,
    JSON.stringify([sectionScope, view, typeFilter, lastContinuation, loadedPages.length]),
    online && !workspace && !!hasNext && !mail.isFetching && !mail.isError &&
    (primaryHasNext || (!supplements.isFetching && !supplements.hasError)) && !paginationStalled && !["Drafts", "Scheduled"].includes(nav), loadMore);
  const selectionOrder = useMemo(() => items.flatMap(item =>
    item.kind === "mail" ? [identity(item.message)] : []), [items]);
  const selectionRows = allMatching || filtered;
  const selectionIds = selectionRows.map(identity);
  // A later arrival can become the head without joining the frozen selection.
  const combined = allMatching ? groupThreads([...filtered, ...allMatching], summaries).representative : representative;
  const memberIds = selectionMembers(selectionIds, combined);
  const currentSelection = useMemo(() => {
    const saved = selection.view !== view ? savedSelections.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] : undefined;
    const candidate = saved || selection;
    if (mail.isPending && candidate.scope === selectionScope) return candidate;
    return reconcileSelection(candidate, [...selectionIds, ...Object.keys(pendingTargets)], selectionScope, view);
  }, [selection, selectionIds, selectionScope, view, pendingTargets, mail.isPending, allMatching]);
  const checked = currentSelection.checked;
  const selectedHeads = new Set([...checked].map(id => combined.get(id) ?? id));
  const readTargets = (message: Message) => members.get(rowId(message)) ?? [message];
  useEffect(() => {
    if (selection !== currentSelection) setSelection(currentSelection);
    if (allMatching && !currentSelection.checked.size) setMatching(undefined);
  }, [selection, currentSelection, allMatching]);
  function clearSelection() {
    setSelectionReset(n => n + 1);
    setMatching(undefined);
    setSelection(emptySelection(selectionScope, view));
  }
  function selectMessage(message: Message, range: boolean, value: boolean) {
    if (matchingBusy) setSelectionReset(n => n + 1);
    setSelection(old => selectMail(
      reconcileSelection(old, [...selectionIds], selectionScope, view),
      selectionOrder, rowId(message), range, value, memberIds,
    ));
  }
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => listRef.current,
    estimateSize: (i) => items[i]?.kind === "heading" ? 32 : 64,
    // display:none on mobile must not collapse every measured row to zero.
    measureElement: (element, entry, instance) => measureElement(element, entry, instance)
      || instance.measurementsCache[instance.indexFromElement(element)]?.size
      || (items[instance.indexFromElement(element)]?.kind === "heading" ? 32 : 64),
    overscan: 8,
    getItemKey: (i) => {
      const item = items[i];
      return item.kind === "heading" ? item.id : identity(item.message);
    },
  });
  const active = selected
    ? overrides[identity(selected)] ||
      filtered.find((m) => identity(m) === identity(selected)) ||
      selected
    : null;

  const submission = trackedSubmission?.submission;
  const scheduledForLater = trackedSubmission?.scheduledForLater ?? false;
  const submitState = useQuery({
    queryKey: ["submission", submission?.account_id, submission?.id],
    queryFn: () => api.submission(submission!),
    enabled: !!submission,
    refetchInterval: (query) => {
      const current = query.state.data || submission;
      if (!current) return false;
      const sending = ["scheduled", "claimed", "submitting"].includes(current.state);
      const filing = current.state === "accepted" && current.filing_status === "pending";
      return sending || filing ? 3000 : false;
    },
  });
  const latestSubmission = submitState.data || submission;
  const sendMessage = latestSubmission ? submissionLabel(latestSubmission, scheduledForLater) : undefined;
  const sendNoticeKey = latestSubmission && JSON.stringify([latestSubmission.account_id, latestSubmission.id, sendMessage]);
  const sendNotice = sendNoticeKey === dismissedSubmission ? null : latestSubmission;
  const sendError = sendNotice?.state === "failed" || sendNotice?.state === "delivery_unknown" || sendNotice?.filing_status === "failed";
  const sendComplete = !sendError && (sendNotice?.state === "accepted" || sendNotice?.state === "cancelled");

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const listReady = virtual.getTotalSize() > 0;
  useEndPull(listRef, listReady, matchingScope);
  // Keep the reading position by identity, without pinning late, newer
  // matches below the oldest result. Virtual item sizes are keyed by mail.
  const previous = useRef<{ scope: string; items: typeof virtual.measurementsCache } | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    const items = virtual.measurementsCache;
    previous.current = q ? { scope: matchingScope, items } : null;
    const list = listRef.current;
    if (!list?.clientHeight || !list.scrollTop || before?.scope !== matchingScope) return;
    const anchor = before.items.find(item => item.end > list.scrollTop);
    if (!anchor || items[anchor.index]?.key === anchor.key) return;
    const next = items.find(item => item.key === anchor.key);
    if (!next) return;
    list.scrollTop += next.start - anchor.start;
    positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] = list.scrollTop;
  });
  useLayoutEffect(() => {
    // The virtualizer temporarily measures zero while the mobile list is
    // hidden. Restore again when its rows regain height, before paint.
    const list = listRef.current;
    if (!list?.clientHeight || !listReady) return;
    const offset = positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] || 0;
    if (Math.abs(list.scrollTop - offset) > 1) list.scrollTop = offset;
  }, [account, nav, q, view, typeFilter, mail.isPending, selected, listReady]);
  useEffect(() => {
    const restore = () => void reconcileMail();
    window.addEventListener("online", restore);
    window.addEventListener("focus", restore);
    return () => {
      window.removeEventListener("online", restore);
      window.removeEventListener("focus", restore);
    };
  }, [client]);

  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if (compose || setup || workspace || !session.data) return;
      if (canDismissMail(e)) {
        if (selected) closeReader();
        setSidebar(false);
        clearSelection();
        return;
      }
      if (!keyboardPreferences.shortcuts || !canUseMailShortcut(e)) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const focusedId = (e.target as Element).closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
      const focused = rows.find(message => identity(message) === focusedId);
      const target = focused || active;
      const targets = checked.size ? bulk : target ? [target] : [];
      const pending = targets.some(message => pendingTargets[identity(message)] > 0 || !!cleanupRows[identity(message)]);
      const consume = (action: () => void) => { e.preventDefault(); action(); };
      if (key === "?") return consume(() => setShortcutHelp(true));
      if (key === "c" && !e.shiftKey) return consume(startCompose);
      if (key === "/" && !e.shiftKey) return consume(() => {
        if (selected) navigation.push({ ...route, selected: null });
        setSidebar(false);
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.mailbox .search input')?.focus());
      });
      if ((key === "j" || key === "k") && !e.shiftKey) return consume(() => navigateMessage(key === "j" ? 1 : -1, target));
      if (!targets.length || pending) return;
      if (key === "x" && !e.shiftKey && target) return consume(() => selectMessage(target, false, !selectedHeads.has(rowId(target))));
      if ((key === "r" || (key === "f" && !e.shiftKey)) && !checked.size && target) {
        // Use the focused message's own loaded content, never another email's body.
        consume(() => { void shortcutReply(target, key === "f" ? "forward" : e.shiftKey ? "all" : "reply"); });
        return;
      }
      const change: Change | undefined = key === "e" && !e.shiftKey ? { kind: "archive" }
        : key === "Delete" && !e.shiftKey ? { kind: "trash" }
        : key === "u" && !e.shiftKey ? { kind: "read", value: false }
        : key === "u" && e.shiftKey ? { kind: "read", value: true }
        : key === "s" && !e.shiftKey ? { kind: "star", value: targets.some(message => !message.starred) }
        : key === "!" ? { kind: "spam" } : undefined;
      if (change) return consume(() => {
        if (!checked.size) void actOnThread(targets[0], change);
        else void act(targets, change);
        if (["archive", "trash", "spam"].includes(change.kind) && active && targets.some(message => rowId(message) === selectedRow)) closeReader();
      });
      if (key === "m" && !e.shiftKey) return consume(() => setMove([...targets]));
      if (key === "b" && !e.shiftKey) return consume(() => setSnooze([...targets]));
    };
    // Returning focus from a reader menu opens its Mantine tooltip. Floating UI
    // stops Escape before the window bubble handler, even after the menu closes.
    const readerEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !selected || compose || setup || workspace || !session.data ||
          !(e.target instanceof Element) || !e.target.closest('.reader button[aria-label="More actions"]') ||
          document.querySelector('[role="menu"],[role="listbox"],[aria-expanded="true"][aria-haspopup="menu"]') ||
          !canDismissMail(e)) return;
      keyboard(e);
      e.preventDefault();
    };
    window.addEventListener("keydown", readerEscape, true);
    window.addEventListener("keydown", keyboard);
    return () => {
      window.removeEventListener("keydown", readerEscape, true);
      window.removeEventListener("keydown", keyboard);
    };
  });
  function releasePending(id: string) {
    setPendingTargets(old => {
      const next = { ...old };
      if (next[id] > 1) next[id]--;
      else delete next[id];
      return next;
    });
  }
  function focusAfterRemoval(messages: Message[]) {
    if (document.activeElement instanceof Element) {
      const focused = document.activeElement.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
      const removedIds = new Set(messages.map(identity));
      if (focused && removedIds.has(focused)) {
        const index = selectionOrder.indexOf(focused);
        const next = selectionOrder.slice(index + 1).find(id => !removedIds.has(id))
          || selectionOrder.slice(0, index).reverse().find(id => !removedIds.has(id));
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body) return;
          const row = Array.from(document.querySelectorAll<HTMLElement>("[data-message-id]")).find(el => el.dataset.messageId === next);
          (row?.querySelector<HTMLButtonElement>(".message-open") || listRef.current)?.focus();
        });
      }
    }
  }
  async function act(input: Message[], change: Change, destinations?: Record<string, string>, background = false) {
    const messages = [...new Map(input.map(message => [identity(message), message])).values()];
    const localClassification = ["inbox_kind", "detected_type", "attention", "category"].includes(change.kind);
    if (!messages.length) return { applied: 0, failed: 0 };
    if (!background && change.kind === "read") {
      for (const message of messages) attemptedReads.current.delete(identity(message));
    }
    const cacheAccounts = ["archive", "trash", "spam", "move", "snooze", "inbox_kind", "detected_type", "attention", "category"].includes(change.kind) ? [...new Set(messages.map(m => m.account_id))] : [];
    const cacheStarted = Date.now();
    const cacheInvalidation = cacheAccounts.length ? localMailCache.invalidateFolders(cacheAccounts, change.kind === "archive") : Promise.resolve();
    const failures: string[] = [];
    setError(undefined);
    const removing = ["archive", "trash", "spam", "move", "snooze"].includes(change.kind);
    if (localClassification && document.activeElement?.closest(".selection-actions")) {
      requestAnimationFrame(() => { if (document.activeElement === document.body) listRef.current?.focus(); });
    }

    if (removing) focusAfterRemoval(messages);
    const selectedTargets = new Set(messages.filter(m => checked.has(identity(m))).map(identity));
    if (removing) setSelection(old => ({ ...old, checked: new Set([...old.checked].filter(id => !selectedTargets.has(id))) }));
    setPendingTargets(old => {
      const next = { ...old };
      if (!background && !localClassification) for (const message of messages) next[identity(message)] = (next[identity(message)] || 0) + 1;
      return next;
    });
    const prepared = messages.map(m => {
      const token = Symbol();
      mutationTokens.current.set(identity(m), token);
      if (!background) actionIntents.current.set(identity(m), ++actionSequence.current);
      const senderTargets = change.kind === "inbox_kind" && change.sender
        ? mailRows(client.getQueriesData<InfiniteData<SearchPage>>({ queryKey: ["mail"] }).flatMap(([, data]) => data?.pages || []), overrides)
          .filter(row => row.account_id === m.account_id && row.sender.email.trim().toLowerCase() === m.sender.email.trim().toLowerCase() && identity(row) !== identity(m) && classification(row).source !== "message") : [];
      for (const row of senderTargets) mutationTokens.current.set(identity(row), token);
      const effectiveChange: Change = destinations ? { kind: "move", folder_id: destinations[m.account_id] } : change;
      return { m, token, senderTargets, effectiveChange, value: optimistic(m, effectiveChange) };
    });
    // One local transition for the complete selection, before any provider work.
    setOverrides(old => ({ ...old, ...Object.fromEntries(prepared.flatMap(p => [[identity(p.m), p.value], ...p.senderTargets.map(row => [identity(row), optimistic(row, change)])])) }));
    setSelected(old => old ? prepared.find(p => identity(p.m) === identity(old))?.value || old : old);
    if (removing) setRemoved(old => ({ ...old, ...Object.fromEntries(prepared.map(p => [identity(p.m), p.token])) }));
    if (messages.length > 1 && !background) {
      requestAnimationFrame(() => { if (document.activeElement === document.body) listRef.current?.focus(); });
    }
    await Promise.all(
      prepared.map(({ m, token, senderTargets, effectiveChange }) => {
        return operations
          .enqueue(
            m,
            effectiveChange,
            () => {},
            () => {
              settledTokens.current.set(identity(m), token);
              for (const row of senderTargets) settledTokens.current.set(identity(row), token);
            },
          )
          .then(async () => {
            if (["inbox_kind","detected_type","attention","category"].includes(change.kind) && selected && identity(selected) === identity(m)) {
              const current = await api.content(m).catch(() => null);
              if (current && mutationTokens.current.get(identity(m)) === token) setSelected(old => old && identity(old) === identity(m) ? current.message : old);
            }
          })
          .catch((e) => {
            failures.push(e instanceof Error ? e.message : "Mail action could not be verified.");
            setOverrides(old => ({ ...old, ...Object.fromEntries(senderTargets.filter(row => mutationTokens.current.get(identity(row)) === token).map(row => [identity(row), row])) }));
            if (mutationTokens.current.get(identity(m)) === token) setSelected(old => old && identity(old) === identity(m) ? m : old);

            if (!background) {
              setActionError(failureSummary(failures));
            }
            // Restore this item immediately, without overwriting newer intent.
            if (mutationTokens.current.get(identity(m)) === token) {
              setOverrides(old => ({ ...old, [identity(m)]: m }));
              setRestoredRows(old => ({ ...old, [identity(m)]: { message: m, scope: JSON.stringify(listKey), token } }));
              if (selectedTargets.has(identity(m))) setSelection(old => old.scope === selectionScope
                ? { ...old, checked: new Set([...old.checked, identity(m)]) } : old);
              setRemoved(old => {
                const next = { ...old };
                if (next[identity(m)] === token) delete next[identity(m)];
                return next;
              });
            }
          }).finally(() => { if (!background && !localClassification) releasePending(identity(m)); });
      }),
    );
    await reconcileMail(background);
    await cacheInvalidation;
    localMailCache.resumeFolders(cacheAccounts, listKey, cacheStarted);
    return { applied: messages.length - failures.length, failed: failures.length };
  }
  async function reconcileMail(quiet = false) {
    try {
      await client.cancelQueries({ queryKey: ["mail"] });
      const completed = new Map(settledTokens.current);
      await Promise.all([client.invalidateQueries({ queryKey: ["mail"] }, { throwOnError: true }), client.invalidateQueries({ queryKey: ["snoozes"] }), client.invalidateQueries({ queryKey: ["mailbox-counts"] })]);
      setOverrides(old => {
        const next = { ...old };
        for (const [id, done] of completed) {
          if (mutationTokens.current.get(id) === done) delete next[id];
          if (settledTokens.current.get(id) === done) settledTokens.current.delete(id);
        }
        return next;
      });
      setRemoved(old => {
        const next = { ...old };
        for (const [id, done] of completed) if (next[id] === done) delete next[id];
        return next;
      });
      setRestoredRows(old => {
        const next = { ...old };
        for (const [id, done] of completed) if (next[id]?.token === done) delete next[id];
        return next;
      });
    } catch (error) { if (!quiet) setError(error); }
  }
  async function snoozeMessages(messages: Message[], until: string) {
    const result = await act(messages, { kind: "snooze", until: new Date(until).toISOString() });
    if (!result.applied) return;
    const count = result.applied;
    setToast({ id: crypto.randomUUID(), message: `${count === 1 ? "Email" : `${count} emails`} snoozed until ${snoozeTime(until)}.` });
    if (active && messages.some(m => identity(m) === identity(active))) closeReader();
  }
  async function restoreInbox(messages: Message[]) {
    const result = await act(messages, { kind: "move", folder_id: "INBOX" });
    if (!result.applied) return;
    setToast({ id: crypto.randomUUID(), message: `${result.applied === 1 ? "Email" : `${result.applied} emails`} moved back to Inbox.` });
    if (active && messages.some(m => identity(m) === identity(active))) closeReader();
  }
  function navigateMessage(direction: number, from: Message | null = active) {
    const visible = items.flatMap(item => item.kind === "mail" ? [item.message] : []);
    const index = from ? visible.findIndex(message => identity(message) === rowId(from)) : -1;
    const next = index < 0 ? (direction > 0 ? visible[0] : visible.at(-1)) : visible[index + direction];
    if (!next) return;
    virtual.scrollToIndex(items.findIndex(item => item.kind === "mail" && identity(item.message) === identity(next)), { align: "auto" });
    void open(next);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".reader")?.focus());
  }
  function closeReader() {
    navigation.backTo(previous => !previous.selected && !previous.workspace);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement?.closest(".reader")) listRef.current?.focus();
    });
  }
  async function actOnThread(message: Message, change: ThreadAction) {
    const id = identity(message);
    const head = rowId(message);
    const loaded = readTargets(message);
    const summary = summaries.get(head);
    const reported = typeof summary === "number" ? summary : summary?.count;
    const count = loaded.some(row => summaries.has(identity(row))) ? threadCounts[head] : undefined;
    const cached = active && selectedRow === head
      ? client.getQueryData<ConversationPage>(["conversation-snapshot", active.account_id, active.id])
        ?? client.getQueryData<InfiniteData<ConversationPage>>(["conversation", active.account_id, active.id])?.pages.at(-1)
      : undefined;
    const available = (rows: Message[]) => threadTargets(message, [...rows, ...loaded], change)
      .filter(row => !removed[identity(row)] && !cleanupRows[identity(row)]);
    const matchesList = (page: ConversationPage) => {
      const ids = new Set(page.rows.filter(row => row.account_id === message.account_id).map(identity));
      if (loaded.every(row => ids.has(identity(row)))) return !count || ids.size === count;
      // Gmail groups by native thread ID even when the saved header graph
      // omits a loaded member. Accept only a subset of the visible group.
      if (!message.thread_id?.startsWith("gmail-thread:") || !ids.has(id) || (count && count > loaded.length)) return false;
      const visible = new Set(loaded.map(identity));
      return loaded.every(row => row.account_id === message.account_id && row.thread_id === message.thread_id)
        && [...ids].every(key => visible.has(key));
    };
    if (cached && matchesList(cached) && (cached.complete || cached.rows.length > 1)) {
      return act(available(cached.rows), change);
    }
    if (!cached && reported === loaded.length && count === loaded.length) return act(available(loaded), change);

    // Project the click before the lookup. A saved snapshot uses the same
    // graph as the count without waiting for provider discovery.
    const token = Symbol();
    const ticket = localMailCache.ticket();
    const before = actionSequence.current;
    const preview = optimistic(message, change);
    const known = available(loaded);
    setPendingTargets(old => ({ ...old, [id]: (old[id] || 0) + 1 }));
    if (change.kind === "star" || change.kind === "read") setResolving(old => ({ ...old, [id]: preview }));
    else {
      focusAfterRemoval(known);
      setRemoved(old => ({ ...old, ...Object.fromEntries(known.map(row => [identity(row), token])) }));
    }
    try {
      const page = await api.conversation(message, null, undefined, "snapshot");
      if (ticket !== localMailCache.ticket()) return;
      // Don't silently apply a destructive action to a partial thread or
      // include a fresh reply that arrived while the lookup was pending.
      if (!matchesList(page)) {
        void client.invalidateQueries({ queryKey: ["thread-counts", message.account_id] });
        void client.invalidateQueries({ queryKey: listKey });
        void client.invalidateQueries({ queryKey: ["conversation-snapshot", message.account_id, message.id] });
        setActionError("The conversation changed. Review it and try again.");
        return;
      }
      const targets = unchangedTargets(available(page.rows), before, actionIntents.current);
      return act(targets, change);
    } catch {
      if (ticket === localMailCache.ticket()) setActionError("Couldn’t load the conversation. Try again.");
    } finally {
      releasePending(id);
      setResolving(old => {
        if (old[id] !== preview) return old;
        const next = { ...old };
        delete next[id];
        return next;
      });
      setRemoved(old => {
        if (!known.some(row => old[identity(row)] === token)) return old;
        return Object.fromEntries(Object.entries(old).filter(([, value]) => value !== token));
      });
    }
  }
  function readerAction(change: ThreadAction) {
    if (checked.size) return void act(bulk, change);
    if (!active) return;
    void actOnThread(active, change);
    if (["archive", "trash", "spam"].includes(change.kind)) closeReader();
  }
  function restoreToastFocus() {
    const target = workspace ? "#workspace-accounts"
      : active ? ".reader" : listRef.current?.matches("[tabindex]") ? ".mailbox .message-list[tabindex]" : ".mailbox";
    document.querySelector<HTMLElement>(target)?.focus();
  }

  function trackSubmission(next: Submission, scheduledForLater: boolean) {
    setDismissedSubmission(undefined);
    setTrackedSubmission({ submission: next, scheduledForLater });
  }

  async function cancelSend(current: Submission, button: HTMLButtonElement, edit: boolean) {
    try {
      const cancelled = await api.cancelSubmission(current);
      if (document.activeElement === button) {
        button.closest(".dakia-toast")?.querySelector<HTMLElement>(".dakia-toast-dismiss")?.focus();
      }
      client.setQueryData(["submission", cancelled.account_id, cancelled.id], cancelled);
      setTrackedSubmission(previous =>
        previous?.submission.id === cancelled.id && previous.submission.account_id === cancelled.account_id
          ? { ...previous, submission: cancelled } : previous,
      );
      void client.invalidateQueries({ queryKey: ["submission"] });
      if (edit) {
        const draft = await api.draft(cancelled.account_id, cancelled.draft_id);
        setCompose({ draft, initialDue: current.due_at });
      }
    } catch (error) {
      setError(error);
    }
  }

  async function open(m: Message, linkedAccount?: string) {
    if (!selected && listRef.current)
      positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] = listRef.current.scrollTop;
    const url = new URL(location.href);
    url.searchParams.set("account", m.account_id); url.searchParams.set("message", m.id);
    if (!selected || identity(selected) !== identity(m)) navigation.push({ ...route, account: linkedAccount || account, selected: m, workspace: false }, url.href);
    setSelection(old => ({
      ...reconcileSelection(old, selectionIds, selectionScope, view),
      anchor: rowId(m),
    }));
    setSidebar(false);
    if (m.unread && !pendingTargets[identity(m)] && !attemptedReads.current.has(identity(m))) {
      attemptedReads.current.add(identity(m));
      void act([m], { kind: "read", value: true }, undefined, true);
    }
  }
  useEffect(() => {
    if (composeConsumed.current || pendingCompose === null || !session.data || !accounts.data) return;
    const sender = accounts.data.find(a => a.state === "ready");
    if (!sender) return;
    composeConsumed.current = true;
    try { setCompose({ draft: mailtoDraft(pendingCompose, sender.id) }); }
    catch (error) { setError(error); }
  }, [pendingCompose, session.data, accounts.data]);
  function startCompose() {
    const a = (accounts.data || []).find(
      (a) => a.state === "ready" && (account === "all" || a.id === account),
    );
    if (a) setCompose({ draft: newDraft(a.id) });
    else setSetup(true);
  }
  async function shortcutReply(target: Message, mode: "reply" | "all" | "forward") {
    const intent = ++replyIntent.current;
    try {
      const key = ["content", target.account_id, target.id];
      const metadata = client.getQueryData<MessageContent>(key) || await client.fetchQuery<MessageContent>({ queryKey: key, queryFn: () => api.content(target) });
      if (intent === replyIntent.current) reply(mode, metadata);
    } catch (error) { if (intent === replyIntent.current) setError(error); }
  }
  function reply(mode: "reply" | "all" | "forward", metadata: MessageContent) {
    const active = metadata.message;
    const d = replyDraft(mode, metadata, accounts.data || []);
    const quote = `<p>On ${escapeHtml(new Date(active.received_at).toLocaleString())}, ${escapeHtml(active.sender.email)} wrote:</p><blockquote>${metadata.html || escapeHtml(metadata.text).replace(/\n/g, "<br>")}</blockquote>`;
    setCompose({
      draft: d,
      quote,
      forwardAttachments:
        mode === "forward" ? metadata.attachments : undefined,
    });
  }
  function navigate(next: Nav) {
    positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] =
      listRef.current?.scrollTop || 0;
    if (nav !== next || selected || workspace || q) navigation.push({ ...route, nav: next, selected: null, workspace: false, q: "", search: "" });
    clearSelection();
    setSidebar(false);
    setSearch("");
    setQ("");
  }
  function changeAccount(next: string) {
    if (account !== next || selected || workspace) navigation.push({ ...route, account: next, selected: null, workspace: false }, undefined, undefined, sidebar);
    setSidebar(false);
    if (sidebar) requestAnimationFrame(() => document.querySelector<HTMLElement>(".mailbox")?.focus());
  }
  function applySearch(next: string) {
    if (next === q) return;
    positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] = listRef.current?.scrollTop || 0;
    // A mobile search is submitted from a navigation history layer. Update its
    // underlying screen before closing it, or Back restores the previous query.
    if (!!next !== !!q || sidebar || selected) {
      navigation.push({ ...route, q: next, search: next, selected: null, workspace: false }, undefined, { ...route, search: q }, sidebar);
      setSidebar(sidebar);
    }
    else setQ(next);
  }
  const currentRows = new Map(filtered.map(m => [identity(m), m]));
  const bulk = checked.size
    ? selectionRows.filter((m) => checked.has(identity(m)) && !removed[identity(m)]).map(m => overrides[identity(m)] || currentRows.get(identity(m)) || m)
    : active
      ? [active]
      : [];
  const allStarred = bulk.every(message => message.starred);
  const messageActions = bulk.length > 0 ? <MessageActions
    sender={checked.size === 0 ? active || undefined : undefined}
    accounts={accounts.data || []}
    onCleanup={targets => { clearSelection(); if (active && targets.some(m => identity(m) === identity(active))) closeReader(); }}
    pending={matchingBusy || bulk.some(message => !!cleanupRows[identity(message)] || !!pendingTargets[identity(message)])}
    archive={() => readerAction({ kind: "archive" })}
    unread={() => readerAction({ kind: "read", value: false })}
    read={() => readerAction({ kind: "read", value: true })}
    starred={allStarred}
    toggleStar={() => readerAction({ kind: "star", value: !allStarred })}
    trash={() => readerAction({ kind: "trash" })}
    spam={() => readerAction({ kind: "spam" })}
    restore={bulk.every(m => !!snoozedThreads[`${m.account_id}/${m.thread_id}`]) ? () => void restoreInbox([...bulk]) : undefined}
    snooze={() => setSnooze([...bulk])} move={() => setMove([...bulk])}
    messages={bulk}
    classify={change => {
      if (checked.size || !active || nav !== "INBOX" || q || change.kind !== "inbox_kind" || change.sender || change.value === "personal") {
        void act(bulk, change);
        return;
      }
      // Include older inbox members discovered in the reader, even off-page.
      const snapshot = client.getQueryData<{ rows: Message[] }>(["conversation-snapshot", active.account_id, active.id]);
      const rows = [...(snapshot?.rows ?? []), ...readTargets(active)].map(m => overrides[identity(m)] ?? m);
      void act(correctionTargets(active, rows, change.value === null), change);
    }}
  /> : null;
  const selectionControls = <MatchingSelection key={`${matchingScope}/${selectionReset}`}
          visible={virtual.getVirtualItems().filter(v => v.end > (listRef.current?.scrollTop || 0) && v.start < (listRef.current?.scrollTop || 0) + (listRef.current?.clientHeight || 0)).flatMap(v => { const item = items[v.index]; return item?.kind === "mail" ? [item.message] : []; })}
          actions={checked.size ? messageActions : null} clear={clearSelection} checked={checked} selectedHeads={selectedHeads} expanded={allMatching} accounts={ids} busy={matchingBusy} setBusy={setMatchingBusy}
          fetchPage={(token, signal) => api.search(q || (nav === "Starred" ? "is:starred" : nav === "Snoozed" ? "is:snoozed" : `folder:${folderForNav(nav)}`), ids, token, undefined, signal, false, false, false, inboxFilter)}
          select={(messages, expanded, frozen) => {
            setMatching(expanded ? { scope: matchingScope, rows: messages, summaries: frozen } : undefined);
            const targets = expanded ? messages : messages.flatMap(readTargets);
            setSelection({ scope: selectionScope, view, checked: new Set(targets.map(identity)), anchor: null });
          }} />;
  function emailCount(count: number, snoozed = false) {
    return `${count} ${snoozed ? "snoozed " : ""}${count === 1 ? "email" : "emails"}`;
  }
  const coverage = mail.data?.pages.at(-1);
  const inboxCoverage = !q && nav === "INBOX" ? coverage : undefined;
  const inboxStale = !!inboxCoverage?.coverage.some(c => c.inbox?.stale);
  const providerCoverage = new Map([...mail.data?.pages || [], ...supplements.pages].flatMap(page => page.coverage.map(status => [status.account_id, status.state] as const)));
  const searchPartial = !!q && [...providerCoverage.values()].includes("partial");
  const searchIncomplete = !!q && [...mail.data?.pages || [], ...supplements.pages].some(page => page.coverage.some(c => c.state === "error"));
  const listReadFailed = mail.isError && !mail.isFetchNextPageError && !["Drafts", "Scheduled"].includes(nav);
  const mailError = accounts.error || error || deepLinkError;
  const refreshFailed = !!mail.error || inboxStale;
  const updating = manualRefreshing;
  const refreshStatus = refreshFailed
    ? "Couldn’t update mail. Try refreshing again."
    : updating ? (!q && nav === "INBOX" ? "Updating inbox…" : "Updating mail…")
    : "Refresh mail";
  const signedInUser = useRef<string | undefined>(undefined);
  if (!signedInUser.current && session.data?.user_id) signedInUser.current = session.data.user_id;
  const identityChanged = !!signedInUser.current && !!session.data?.user_id && signedInUser.current !== session.data.user_id;
  useEffect(() => { if (identityChanged) window.location.replace("/"); }, [identityChanged]);
  if (identityChanged) return <Empty title="Opening Dakia…" />;
  const sessionExpired = session.error instanceof ApiFailure && session.error.status === 401;
  const connectionProblem = !online || !!session.error;
  const connectionMessage = connectionProblem && !sessionExpired
    ? online
      ? (session.error instanceof Error ? session.error.message : "Couldn’t connect to Dakia. Please try again.")
      : "You’re offline. Connect to the internet to load or change mail."
    : undefined;
  // A failed session read is not evidence of logout. Retain the mounted
  // workspace (including reader/composer state) unless authentication is denied.
  if (!session.data && !sessionExpired && connectionProblem)
    return (
      <div className="login connection-recovery">
        <img src="/dakia-icon-512.png" alt="Dakia" width="72" height="72" />
        <h1>{online ? "Dakia is unavailable" : "You’re offline"}</h1>
        <p role="status">{online ? (session.error instanceof Error ? session.error.message : "Please try again.") : "Connect to the internet to load your mail."}</p>
        <Button variant="primary" title="Retry connection" disabled={session.isFetching || !online} onClick={() => void session.refetch()}>
          {session.isFetching ? "Retrying…" : "Retry connection"}
        </Button>
      </div>
    );
  if (session.isPending) return <Empty title="Opening Dakia…" />;
  if (sessionExpired)
    return (
      <div className="login">
        <img src="/dakia-icon-512.png" alt="Dakia" width="72" height="72" />
        <h1>Your mail, in one place.</h1>
        <Tooltip label="Sign in"><a className="primary" href="/auth/login" onClick={() => { rememberNotificationLink(); rememberComposeLink(pendingCompose); }}>
          Sign in
        </a></Tooltip>
        <InstallApp />
      </div>
    );
  return (
    <KeyboardHints.Provider value={keyboardPreferences.hints && keyboardPreferences.shortcuts}>
    <ToastStack.Provider value={toastStack}>
    <div
      className={`app ${selected ? "reading" : ""} ${sidebar ? "nav-open" : ""} ${workspace ? "workspace-view" : ""}`}

    >
      <aside className="sidebar">
        <div className="brand">
          <DropdownMenu label="Dakia menu" trigger={<button type="button" className="brand-menu" aria-label="Dakia menu">
            <img src="/dakia-icon-192.png" alt="" width="20" height="20" />Dakia<ChevronDown size={14} />
          </button>}>
            <DropdownMenuItem label={dark ? "Light theme" : "Dark theme"} icon={dark ? <Sun /> : <Moon />} onClick={() => setColorScheme(dark ? "light" : "dark")} />
            <DropdownMenuItem label="Sign out" icon={<LogOut />} onClick={async () => {
              try {
                await localMailCache.clear();
                await api.logout();
                client.clear();
                window.location.assign("/auth/login");
              } catch (e) {
                setError(e);
              }
            }} />
          </DropdownMenu>
          <Tooltip label="Close navigation"><button
            aria-label="Close navigation"
            className="mobile"
            onClick={() => setSidebar(false)}
          >
            <X size={18} />
          </button></Tooltip>
        </div>

        <nav aria-label="Mailboxes">
          {navs.map(({ id, label, icon: Icon }) => (
            <Tooltip label={label} key={id}><button
              aria-label={["Snoozed", "Starred", "Needs attention"].includes(id) ? label : undefined}
              aria-describedby={id === "Snoozed" ? "snoozed-count" : id === "Starred" || id === "Needs attention" ? `${id === "Starred" ? "starred" : "attention"}-count` : undefined}
              className={!workspace && nav === id && !q ? "selected" : ""}
              aria-current={!workspace && nav === id && !q ? "page" : undefined}
              onClick={() => navigate(id)}
            >
              <Icon size={17} />
              {label}
              {id === "Snoozed" && <><span className="count" aria-hidden="true">{snoozeState.isSuccess ? snoozedCount : "…"}</span><span className="sr-only" id="snoozed-count">{snoozeState.isSuccess ? emailCount(snoozedCount, true) : "Snoozed count unavailable"}</span></>}
              {(id === "Starred" || id === "Needs attention") && <>
                <span className="count" aria-hidden="true">{mailboxCounts.isSuccess ? mailboxCounts.data[id === "Starred" ? "starred" : "attention"] : "…"}</span>
                <span className="sr-only" id={`${id === "Starred" ? "starred" : "attention"}-count`}>{mailboxCounts.isSuccess ? emailCount(mailboxCounts.data[id === "Starred" ? "starred" : "attention"]) : "Count unavailable"}</span>
              </>}
            </button></Tooltip>
          ))}
        </nav>
        <nav aria-label="Accounts">
          <Tooltip label="All accounts"><button
            aria-pressed={account === "all"}
            className={account === "all" ? "selected" : ""}
            onClick={() => {
              changeAccount("all");
            }}
          >
            All accounts
          </button></Tooltip>
          {(accounts.data || []).map((a) => (
            <div className="account-entry" key={a.id}>
            <button
              aria-pressed={account === a.id}
              className={account === a.id ? "selected" : ""}
              onClick={() => {
                changeAccount(a.id);
              }}
            >
              <span className="account-name">
                {a.display_name}
                <small>{a.email}</small>
              </span>
              <AccountSyncIndicator account={a} online={online} />
              {a.state !== "ready" && (
                <span className="account-state">{a.state}</span>
              )}
            </button>
            </div>
          ))}
        </nav>
        <div className="profile">
          <Tooltip label="Settings"><button className="workspace-link" aria-label="Settings" aria-current={workspace ? "page" : undefined} onClick={() => { if (!workspace) navigation.push({ ...route, workspace: true }); setSidebar(false); }}><Settings size={17} aria-hidden="true" /><span>Settings</span></button></Tooltip>
          <RefreshButton updating={updating} failed={refreshFailed} status={refreshStatus} onRefresh={() => { void refreshMail(); setSidebar(false); }} />
        </div>
        <ReleaseNotice userId={session.data?.user_id} onDetails={() => {
          if (!workspace) navigation.push({ ...route, workspace: true });
          setUpdatesFocus(value => value + 1); setSidebar(false);
        }} />
      </aside>
      {sidebar && (
        <Tooltip label="Close navigation"><button
          className="nav-scrim"
          aria-label="Close navigation"
          onClick={() => setSidebar(false)}
        /></Tooltip>
      )}
      {workspace && <Workspace updatesFocus={updatesFocus} userId={session.data?.user_id} accounts={accounts.data || []} blockHiddenImages={blockHiddenImages} onHiddenImagesChange={setBlockHiddenImages} keyboardHints={keyboardPreferences.hints} onKeyboardHintsChange={keyboardPreferences.setHints} keyboardShortcuts={keyboardPreferences.shortcuts} onKeyboardShortcutsChange={keyboardPreferences.setShortcuts} onShortcutHelp={() => setShortcutHelp(true)} alwaysLoadImages={alwaysLoadImages} onImagePrivacyChange={setAlwaysLoadImages} onOpenNavigation={() => setSidebar(true)} onConnect={() => setSetup(true)} onSettings={setSettingsAccount} onRemove={setRemovingAccount} onReconnect={(account) => { setReconnect(account); setSetup(true); }} />}
      <main tabIndex={-1} className={`mailbox ${(nav === "INBOX" || nav === "Needs attention") && !q ? "compact-inbox" : ""} ${checked.size ? "has-selection" : ""}`}>
        <header className="pane-header mail-search-toolbar">
          {q ? <button className="search-return" aria-label={nav === "INBOX" ? "Back to inbox" : `Back to ${nav.toLowerCase()}`} onClick={() => { navigation.backTo(previous => !previous.q && !previous.selected); requestAnimationFrame(() => document.querySelector<HTMLElement>(".mailbox")?.focus()); }}><ArrowLeft size={20}/></button> : <Tooltip label="Open navigation"><button
            className="mobile"
            aria-label="Open navigation"
            onClick={() => setSidebar(true)}
          >
            <Menu size={20} />
          </button></Tooltip>}
          <h1 className="dakia-sr-only">{q ? "Search" : nav === "INBOX" ? "Inbox" : nav}</h1>
          <MailSearch value={search} committed={q} ids={ids} accounts={accounts.data || []}
            onChange={setSearch} onSearch={next => { if (next === q) void refreshMail(); applySearch(next); setSidebar(false); }}
            onOpen={message => { setSidebar(false); void open(message, message.account_id); requestAnimationFrame(() => document.querySelector<HTMLElement>(".reader")?.focus()); }}
            backLabel={nav === "INBOX" ? "Back to inbox" : `Back to ${nav.toLowerCase()}`}
            onBack={() => { navigation.backTo(previous => !previous.q && !previous.selected); requestAnimationFrame(() => document.querySelector<HTMLElement>(".mailbox")?.focus()); }}
            actions={<IconButton label="Compose" className="list-compose" variant="primary" onClick={startCompose}><ComposeIcon size={16} /></IconButton>} />
        </header>
        {!q && nav === "INBOX" && <InboxSyncStatus accounts={ready} coverage={inboxCoverage?.coverage ?? []} reconnect={a => { setReconnect(a); setSetup(true); }} />}
        {nav === "INBOX" && !q && <AttentionStrip account={account} ids={ids} overrides={overrides} removed={{...removed,...cleanupRows}} snoozed={snoozedThreads} showAll={() => navigate("Needs attention")} open={message => void open(message)} act={(messages, change) => void act(messages, change)} />}
        <div className="mail-filters">
        {nav === "INBOX" && !q && <select aria-label="Inbox view" className="mobile-view" value={view}
          onChange={e => changeTab(e.target.value as InboxTab)}>
          <option value="all">All</option><option value="conversations">Conversations</option>
        </select>}
        <div className="view-toolbar">
          {nav === "INBOX" && !q && <div role="tablist" aria-label="Inbox view" onKeyDown={(event) => {
            if (!plainKey(event.nativeEvent) || event.repeat) return;
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
            const index = tabs.indexOf(event.target as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
            tabs[next]?.focus();
            tabs[next]?.click();
          }}>
            {(["all", "conversations"] as const).map(tab => <button key={tab} role="tab" aria-selected={view === tab} tabIndex={view === tab ? 0 : -1} className={view === tab ? "active" : ""} onClick={() => changeTab(tab)}>{tab === "all" ? "All" : "Conversations"}</button>)}
          </div>}


        </div>
        {nav === "INBOX" && !q && view === "all" && <AutomatedFilterRail>
          <button aria-pressed={!typeFilter} onClick={() => setTypeFilter("")}><Layers size={14} aria-hidden="true" />All types</button>
          {automatedFilters.map(({ value, label, icon: Icon }) => <button key={value} aria-pressed={typeFilter === value} onClick={() => setTypeFilter(value)}><Icon size={14} aria-hidden="true" />{label}</button>)}
        </AutomatedFilterRail>}
        </div>
        <div className="mail-list-area">
        {!workspace && selectionControls}
        <div className="pull-status" role="status" style={{ height: pull.refreshing ? 44 : pull.distance }}>
          {(pull.distance > 0 || pull.refreshing) && <span><RefreshCw size={15} />{pull.refreshing ? "Refreshing…" : pull.distance >= 64 ? "Release to refresh" : "Pull to refresh"}</span>}
        </div>
        {!(accounts.data || []).length && !accounts.isPending ? (
          <Empty title="Welcome to Dakia">
            <p>Connect your first mailbox to get started.</p>
            <Button variant="primary" title="Connect account" onClick={() => setSetup(true)}>
              Connect account
            </Button>
          </Empty>
        ) : nav === "Drafts" ? (
          <DraftList
            accounts={ready}
            onOpen={(draft) => setCompose({ draft })}
          />
        ) : nav === "Scheduled" ? (
          <ScheduledList accounts={ready} onSelect={s => trackSubmission(s, true)} />
        ) : mail.isPending ? (
          <Empty title="Loading mail…" />
        ) : !rows.length && !mail.error && !supplements.hasError && !hasNext && !supplements.isFetching && !paginationStalled ? (
          <div className="message-list" ref={listRef}><Empty title={q ? coverage?.coverage.some(c => c.state !== "complete") ? "No matches yet" : "No results" : nav === "INBOX" && coverage?.coverage.some(c => c.state === "pending" || c.state === "error" || c.inbox?.stale) ? "Checking for mail…" : nav === "INBOX" ? view === "conversations" ? "No conversations" : typeFilter ? "No matching mail" : "All caught up" : nav === "Snoozed" ? "No snoozed messages" : nav === "Needs attention" ? "Nothing needs attention" : `No messages in ${nav}`}>

          </Empty></div>
        ) : (
          <div
            ref={listRef}
            className="message-list"
            aria-label="Messages"
            role="region"
            tabIndex={0}
            aria-busy={fetchingMore}
            onScroll={() => {

              // Mobile hides this pane while reading, which can emit a zero
              // scroll event. Keep the position captured before opening mail.
              if (listRef.current?.clientHeight) positions.current[`${account}/${nav}/${q}/${view}/${typeFilter}`] =
                listRef.current?.scrollTop || 0;
            }}
          >
            <div
              style={{ height: virtual.getTotalSize(), position: "relative" }}
            >
              {virtual.getVirtualItems().map((v) => {
                const item = items[v.index];
                if (item.kind === "heading") {
                  return (
                    <div
                      key={v.key}
                      data-index={v.index}
                      ref={virtual.measureElement}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${v.start}px)`,
                      }}
                    >
                      <div className="message-section-heading" role="heading" aria-level={2}>
                        {item.label}
                      </div>
                    </div>
                  );
                }
                const threadCount = threadCounts[identity(item.message)];
                const subject = threadCount > 1 ? "conversation" : "message";
                const starLabel = `${item.message.starred ? "Unstar" : "Star"} ${subject}`;
                const preview = q && searchMatches.get(identity(item.message))?.excerpt || item.message.preview;
                return (
                  <div
                    key={v.key}
                    data-index={v.index}
                    ref={virtual.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${v.start}px)`,
                    }}
                  >
                      <div
                        data-message-id={identity(item.message)}
                        className={`message-row ${identity(item.message) === selectedRow ? "selected" : ""} ${unread.has(identity(item.message)) ? "unread" : ""}`}
                      >
                        <label className="message-select" onClick={(e) => {
                          // Label-forwarded checkbox clicks can lose modifier keys.
                          if (e.target instanceof HTMLInputElement) return;
                          e.preventDefault();
                          e.currentTarget.querySelector("input")?.focus();
                          selectMessage(item.message, e.shiftKey, !selectedHeads.has(identity(item.message)));
                        }}>
                        <Tooltip label="Shift-click or Shift+Space to select a range"><input
                          type="checkbox"
                          aria-label={`Select ${item.message.subject || "(No subject)"}`}
                          checked={selectedHeads.has(identity(item.message))}
                          onChange={(e) => selectMessage(item.message,
                            (e.nativeEvent as MouseEvent).shiftKey === true, e.currentTarget.checked)}
                          onKeyDown={(e) => {
                            if (!plainKey(e.nativeEvent, true)) return;
                            if (e.key === " " && e.shiftKey) {
                              e.preventDefault();
                              if (!e.repeat) selectMessage(item.message, true, !selectedHeads.has(identity(item.message)));
                            }
                          }}
                        /></Tooltip>
                        </label>
                        <div className="message-main">
                        <button
                          className="message-open"
                          onClick={(e) => {
                            if (e.shiftKey) selectMessage(item.message, true, true);
                            else void open(item.message);
                          }}
                          onKeyDown={(e) => {
                            if (!plainKey(e.nativeEvent, true)) return;
                            if (e.shiftKey && (e.key === " " || e.key === "Enter")) {
                              e.preventDefault();
                              if (!e.repeat) selectMessage(item.message, true, true);
                            }
                          }}
                        >
                          <Tooltip label={item.message.sender.name || item.message.sender.email || "Unknown sender"}><span className="sender">
                            <span
                              className={`unread-dot ${unread.has(identity(item.message)) ? "" : "is-read"}`}
                              aria-label={unread.has(identity(item.message)) ? "Unread" : undefined}
                            />
                            <bdi className="sender-name">{item.message.sender.name || item.message.sender.email || "Unknown sender"}</bdi>
                            {threadCount > 1 && <span className="thread-message-count" aria-label={`${threadCount} messages in thread`}>{threadCount}</span>}
                          </span></Tooltip>
                          <Tooltip label={listDate(item.message)}><time dateTime={listDate(item.message)}>{time(listDate(item.message))}</time></Tooltip>
                          <span className="message-summary">
                            <Tooltip label={item.message.subject || "(No subject)"}><span className="subject" dir="auto">
                              {item.message.subject || "(No subject)"}
                            </span></Tooltip>
                            {snoozedThreads[`${item.message.account_id}/${item.message.thread_id}`]
                              ? <span className="preview snooze-deadline">Snoozed until {snoozeTime(snoozedThreads[`${item.message.account_id}/${item.message.thread_id}`].until)}</span>
                              : preview && <span className="preview" dir="auto">{preview}</span>}
                          </span>
                          <Tooltip label={accounts.data?.find((a) => a.id === item.message.account_id)?.display_name || item.message.account_id}><span className="account-label" dir="auto">
                            {accounts.data?.find((a) => a.id === item.message.account_id)?.display_name || item.message.account_id}
                          </span></Tooltip>
                        </button>
                        <MailDetails message={item.message} />
                        </div>
                        <div className="row-quick-actions" role="group" aria-label="Quick message actions">
                          {snoozedThreads[`${item.message.account_id}/${item.message.thread_id}`] && <IconButton label="Move back to Inbox" disabled={pendingTargets[identity(item.message)] > 0} onClick={() => void restoreInbox([item.message])}><FolderInput size={16} /></IconButton>}
                          {([
                            ["archive", `Archive ${subject}`, "Archive", Archive],
                            ["trash", `Move ${subject} to trash`, "Move to Trash", Trash2],
                            ["spam", `Move ${subject} to spam`, "Move to spam", ShieldAlert],
                          ] as const).map(([kind, label, title, Icon]) => (
                            <Tooltip label={title} key={kind}><button
                              aria-label={label}
                              disabled={pendingTargets[identity(item.message)] > 0 || !!cleanupRows[identity(item.message)]}
                              onClick={() => {
                                void actOnThread(item.message, { kind });
                                if (selectedRow === identity(item.message)) closeReader();
                              }}
                            >
                              <Icon size={16} aria-hidden="true" />
                            </button></Tooltip>
                          ))}
                        </div>
                        <Tooltip label={starLabel}><button
                          className={`star ${item.message.starred ? "starred" : ""}`}
                          disabled={pendingTargets[identity(item.message)] > 0 || !!cleanupRows[identity(item.message)]}
                          aria-label={starLabel}
                          onClick={() =>
                            void actOnThread(item.message, {
                              kind: "star",
                              value: !item.message.starred,
                            })
                          }
                        >
                          {item.message.starred ? <FilledStar size={15} /> : <Star size={15} />}
                        </button></Tooltip>
                      </div>
                  </div>
                );
              })}
            </div>
            <div ref={footer} className="mail-tail" role="status">
              {!online ? "Offline" : fetchingMore ? <span className="tail-progress" aria-label="Loading more mail">•••</span>
                : !hasNext && !paginationStalled && !mail.isError && !supplements.hasError &&
                  (searchPartial || searchIncomplete ? "Partial results" :
                   !coverage?.pending && providerCoverage.size > 0 && [...providerCoverage.values()].every(state => state === "complete") && <span className="tail-end"><span className="sr-only">End of list</span></span>)}
            </div>
            {(mail.isFetchNextPageError || supplements.hasError || paginationStalled) && <p className="mail-load-status" role="status">
              {mail.isFetchNextPageError || supplements.hasError ? "Couldn’t load more mail." : paginationStalled ? "Paging stopped. Refresh mail to try again." : ""}
            </p>}
            {(mail.isFetchNextPageError || supplements.hasError) && <Tooltip label="Retry loading mail"><button className="load-more" disabled={mail.isFetching} onClick={() => supplements.hasError && !mail.isFetchNextPageError ? supplements.retry() : loadMore()}>Retry loading mail</button></Tooltip>}
          </div>
        )}
        </div>
        {keyboardPreferences.hints && <div className="keyboard-hints">
          <span className="keyboard-hint"><kbd>Tab</kbd> Navigate controls</span><span className="keyboard-hint"><kbd>Enter</kbd> Activate</span>
          {keyboardPreferences.shortcuts && <>
            <span className="keyboard-hint"><kbd>J</kbd> / <kbd>K</kbd> Next / previous</span><span className="keyboard-hint"><kbd>E</kbd> Archive</span><span className="keyboard-hint"><kbd>R</kbd> Reply</span>
          </>}
          <Button variant="tertiary" onClick={() => setShortcutHelp(true)}>Keyboard shortcuts</Button>
        </div>}
      </main>
      <section className="reader" aria-label="Reading pane" tabIndex={-1}>
        {active && !checked.size && messageActions}
        {active && snoozedThreads[`${active.account_id}/${active.thread_id}`] && <p className="snooze-notice">Snoozed until {snoozeTime(snoozedThreads[`${active.account_id}/${active.thread_id}`].until)}</p>}
        {active ? (
          <Conversation onBack={closeReader} key={identity(active)} selected={active} accounts={accounts.data || []} cleanupRows={cleanupRows}
            dark={dark} alwaysLoadImages={alwaysLoadImages} blockHiddenImages={blockHiddenImages} onReply={reply}
            onDraft={(draft) => setCompose({ draft })}
            onCleanup={targets => { clearSelection(); if (active && targets.some(m => identity(m) === identity(active))) closeReader(); }} />
        ) : (
          <Empty title="Select a message" />
        )}
      </section>

      {settingsAccount && <MailboxSettingsDialog account={settingsAccount} onClose={() => setSettingsAccount(null)} />}
      {removingAccount && <AccountRemoval account={removingAccount} onClose={() => setRemovingAccount(null)} onRemoved={() => { void localMailCache.clear().finally(() => { client.clear(); window.location.assign("/"); }); }} />}
      {setup && (
        <AccountSetup
          account={reconnect}
          onClose={() => {
            setSetup(false);
            setReconnect(null);
          }}
        />
      )}{" "}
      {compose && (
        <Composer
          initial={compose.draft}
          initialDue={compose.initialDue}
          quote={compose.quote}
          forwardAttachments={compose.forwardAttachments}
          accounts={accounts.data || []}
          onClose={() => setCompose(null)}
          onSubmitted={(s, scheduledForLater) => {
            trackSubmission(s, scheduledForLater);
            void client.invalidateQueries({ queryKey: ["mail"] });
          }}
        />
      )}
      <MobileInstallPrompt enabled={!!accounts.data?.some(a => a.state === "ready") && !mail.isPending && !compose && !setup && !workspace && !sidebar} />
      <div className="dakia-toast-stack" ref={setToastStack}>
        <Toast tone="success" announcementKey={toast?.id} autoClose>{toast?.message}</Toast>
        <Toast tone="error" onFocusLost={restoreToastFocus}
          actions={<Button variant="tertiary" onClick={() => void mail.refetch()}>Retry</Button>}>
          {listReadFailed ? (rows.length ? "Couldn’t update mail. Showing saved messages." : "Couldn’t load mail.") : undefined}
        </Toast>
        <Toast tone="error">{mailError ? (mailError instanceof Error ? mailError.message : String(mailError)) : undefined}</Toast>
        <Toast tone="error" onFocusLost={restoreToastFocus} dismiss={actionError ? {
          label: "Dismiss mail action error",
          onClick: () => setActionError(undefined),
        } : undefined}>{actionError}</Toast>
        <Toast tone="error">{!mailError && !listReadFailed && !supplements.hasError && searchIncomplete ? "Some accounts couldn’t be searched completely. Try searching again." : undefined}</Toast>
        {ready.filter(a => a.state === "reconnect" && (q || nav !== "INBOX")).map(a => (
          <Toast key={a.id} tone="error" onFocusLost={restoreToastFocus} actions={
            <Button variant="tertiary" onClick={() => {
              setReconnect(a);
              setSetup(true);
            }}>Reconnect</Button>
          }>{`Reconnect ${a.display_name || a.email} to update mail.`}</Toast>
        ))}
        <Toast tone="error" onFocusLost={restoreToastFocus} actions={online && connectionMessage && (
          <Button variant="tertiary" aria-disabled={session.isFetching || undefined}
            onClick={() => void session.refetch()}>
            {session.isFetching ? "Retrying…" : "Retry connection"}
          </Button>
        )}>{connectionMessage}</Toast>
        <Toast tone={sendError ? "error" : sendComplete ? "success" : "info"} announcementKey={sendNoticeKey || undefined} autoClose={sendComplete}
          onFocusLost={restoreToastFocus}
          dismiss={sendNotice && sendNoticeKey ? { label: "Dismiss send status", onClick: () => setDismissedSubmission(sendNoticeKey) } : undefined}
          actions={sendNotice && ["scheduled", "claimed"].includes(sendNotice.state) ? (
            <>
              <Button variant="tertiary" onClick={event => void cancelSend(sendNotice, event.currentTarget, false)}>Cancel send</Button>
              {scheduledForLater && sendNotice.state === "scheduled" &&
                <Button variant="tertiary" onClick={event => void cancelSend(sendNotice, event.currentTarget, true)}>Edit scheduled</Button>}
            </>
          ) : undefined}>
          {sendNotice ? sendMessage : undefined}
        </Toast>
      </div>
      {snooze && <DateTimeDialog title="Snooze until" confirmLabel="Snooze"
        onChoose={until => { void snoozeMessages([...snooze], until); }}
        onClose={() => setSnooze(null)} />}
      {move && <MoveMessages messages={move} accounts={accounts.data || []}
        onMove={(messages, destinations) => void act(messages, { kind: "move", folder_id: "" }, destinations)}
        onClose={() => setMove(null)} />}
      {shortcutHelp && <Modal title="Keyboard shortcuts" className="keyboard-dialog" onClose={() => setShortcutHelp(false)}>
        <div className="shortcut-help">
          <p className="shortcut-intro">{keyboardPreferences.shortcuts ? "Use these keys when you’re not typing or selecting text." : "Mail shortcuts are off. Enable them in Settings."}</p>
          <div className="shortcut-groups">
            <div>{shortcutGroups.slice(0, 2).map(group => <section key={group.title} aria-label={group.title}>
              <h3>{group.title}</h3><dl className="shortcut-list">{group.shortcuts.map(([keys, label]) => <div key={keys}><dt>{label}</dt><dd><ShortcutKeys keys={keys} /></dd></div>)}</dl>
            </section>)}</div>
            <section aria-label={shortcutGroups[2].title}><h3>{shortcutGroups[2].title}</h3><dl className="shortcut-list">{shortcutGroups[2].shortcuts.map(([keys, label]) => <div key={keys}><dt>{label}</dt><dd><ShortcutKeys keys={keys} /></dd></div>)}</dl></section>
          </div>
          <p className="muted">{menuKeyboardHint}</p>
          <div className="shortcut-basics"><p><ShortcutKeys keys="Tab / Shift+Tab" /> Move between controls and fields</p><p><ShortcutKeys keys="Enter / Space" /> Activate buttons</p></div>
        </div>
      </Modal>}
    </div>
    </ToastStack.Provider>
    </KeyboardHints.Provider>
  );
}
