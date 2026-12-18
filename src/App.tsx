import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  DataRow,
  CategoryType,
  SearchResultItem,
  ClientPrintFields,
  RecordCategory,
  UserAccessMode,
  SupportMessageRecord
} from './types';
import {
  scoreRow,
  getProductCode,
  getClientCode,
  getName,
  clientExtras,
  highlightText,
  clientFields,
  cleanData,
  buildHeaders,
  allowedStatus,
  isAdminStatus,
  extractUserStatus,
  buildUserFolderId,
  isOsintOnlyProfile,
  sampleProducts,
  sampleClients,
  triggerPrintCard
} from './utils/searchEngine';
import { auth, db } from './firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc, collection, getDocs, query, where, limit, onSnapshot } from 'firebase/firestore';

function withTimeout<T>(promise: Promise<T>, ms = 6500): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('FIRESTORE_TIMEOUT')), ms);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

import { GlobalLoader } from './components/GlobalLoader';
import { Toast } from './components/Toast';
import { Header, MainNavTab } from './components/Header';
import { LoginView } from './components/LoginView';
import { PrintModal } from './components/PrintModal';
import { RecordModal } from './components/RecordModal';
import { OsintTool } from './components/OsintTool';
import { IdentificacaoView } from './components/IdentificacaoView';
import { ControlePedidosView } from './components/ControlePedidosView';
import { SupportModal, SupportModalTab, parseSupportDoc } from './components/SupportModal';
import { RegisterOrderModal, RegisterClientTarget } from './components/RegisterOrderModal';
import { fetchCurrentOrderControl } from './utils/orderControlService';

function checkControlePedidosRoute(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const pagina = (params.get('pagina') || params.get('view') || params.get('page') || '')
      .trim()
      .toLowerCase();
    const hash = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
    return (
      pagina === 'controle-pedidos' ||
      pagina === 'controle_pedidos' ||
      pagina === 'pedidos' ||
      hash === 'controle-pedidos' ||
      hash === 'pedidos'
    );
  } catch {
    return false;
  }
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('sf_theme_mode');
      if (saved === 'dark' || saved === 'light') return saved;
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {
      // ignore storage access issues
    }
    return 'light';
  });
  const [currentUser, setCurrentUser] = useState<{
    uid: string;
    email: string;
    nome?: string;
    status: string;
    isAdmin: boolean;
    accessMode: UserAccessMode;
  } | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [publicPedidosRoute, setPublicPedidosRoute] = useState<boolean>(() =>
    checkControlePedidosRoute()
  );
  const [activeNavTab, setActiveNavTab] = useState<MainNavTab>('search');
  const [products, setProducts] = useState<DataRow[]>([]);
  const [clients, setClients] = useState<DataRow[]>([]);
  const [prodHeaders, setProdHeaders] = useState<string[]>([]);
  const [clientHeaders, setClientHeaders] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [statusMessage, setStatusMessage] = useState('Aguardando autenticação...');

  // Search state
  const [category, setCategory] = useState<CategoryType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [showDropdown, setShowDropdown] = useState(false);
  const [recentClients, setRecentClients] = useState<
    Array<{
      key: string;
      code: string;
      name: string;
      fantasia?: string;
      cnpj?: string;
      bairro?: string;
      record: DataRow;
    }>
  >(() => {
    try {
      const saved = localStorage.getItem('sf_recent_client_searches');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.slice(0, 5);
      }
    } catch {
      // ignore storage read issues
    }
    return [];
  });

  // Modals & Overlays
  const [currentPrint, setCurrentPrint] = useState<ClientPrintFields | null>(null);
  const [registerTarget, setRegisterTarget] = useState<RegisterClientTarget | null>(null);
  const [pendingHybridPrint, setPendingHybridPrint] = useState<ClientPrintFields | null>(null);
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [supportModalTab, setSupportModalTab] = useState<SupportModalTab>('compose');
  const [mySupportMessages, setMySupportMessages] = useState<SupportMessageRecord[]>([]);
  const [mySupportMessagesError, setMySupportMessagesError] = useState<string | null>(null);
  const [adminOpenTicketsCount, setAdminOpenTicketsCount] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [loader, setLoader] = useState<{ show: boolean; title: string; text: string }>({
    show: false,
    title: 'Carregando sistema',
    text: 'Aguarde...'
  });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<any>(null);

  // Loader triggers
  const showAppLoader = useCallback((title = 'Carregando sistema', text = 'Aguarde...') => {
    setLoader({ show: true, title, text });
    document.body.classList.add('is-loading');
  }, []);

  const hideAppLoader = useCallback(() => {
    setLoader(prev => ({ ...prev, show: false }));
    document.body.classList.remove('is-loading');
  }, []);

  // Toast trigger
  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 1800);
  }, []);

  // Sync theme class with <html> & localStorage
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
    try {
      localStorage.setItem('sf_theme_mode', theme);
    } catch {
      // ignore storage write issues
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Sync browser back/forward with public QR route
  useEffect(() => {
    const onPopState = () => {
      setPublicPedidosRoute(checkControlePedidosRoute());
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onPopState);
    };
  }, []);

  const openPublicPedidosPage = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('pagina', 'controle-pedidos');
      window.history.pushState({}, '', url.toString());
    } catch {
      // ignore history errors
    }
    setPublicPedidosRoute(true);
    window.scrollTo({ top: 0 });
  }, []);

  const closePublicPedidosPage = useCallback((goToTab?: MainNavTab) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('pagina');
      url.searchParams.delete('view');
      url.searchParams.delete('page');
      if (url.hash.toLowerCase().includes('controle-pedidos') || url.hash.toLowerCase().includes('pedidos')) {
        url.hash = '';
      }
      window.history.pushState({}, '', url.toString());
    } catch {
      // ignore history errors
    }
    setPublicPedidosRoute(false);
    if (goToTab) setActiveNavTab(goToTab);
    window.scrollTo({ top: 0 });
  }, []);

  // Close search dropdown when clicking outside search-wrap
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const saveRecentClient = useCallback(
    (record: DataRow) => {
      const code = getClientCode(record, clientHeaders);
      const name = getName({ category: 'clientes', record }, prodHeaders, clientHeaders);
      const extras = clientExtras(record);
      const key = String(record._docId || code || name).trim();
      if (!key) return;

      setRecentClients(prev => {
        const filtered = prev.filter(
          item => item.key !== key && !(code && item.code && item.code === code)
        );
        const next = [
          {
            key,
            code,
            name,
            fantasia: extras.fantasia,
            cnpj: extras.cnpj,
            bairro: extras.bairro,
            record
          },
          ...filtered
        ].slice(0, 5);
        try {
          localStorage.setItem('sf_recent_client_searches', JSON.stringify(next));
        } catch {
          // ignore storage write issues
        }
        return next;
      });
    },
    [clientHeaders, prodHeaders]
  );

  const clearRecentClients = useCallback(() => {
    setRecentClients([]);
    setShowDropdown(false);
    try {
      localStorage.removeItem('sf_recent_client_searches');
    } catch {
      // ignore storage remove issues
    }
  }, []);

  // Sync to window.__CADASTRO_DATA for backwards-compatibility
  useEffect(() => {
    (window as any).__CADASTRO_DATA = {
      products,
      clients,
      prodHeaders,
      clientHeaders
    };
  }, [products, clients, prodHeaders, clientHeaders]);

  // Load data function
  const loadData = useCallback(async () => {
    setStatusMessage('Carregando dados autorizados...');
    try {
      const targetGroup = 'default';
      const [pm, cm, pSnap, cSnap] = await withTimeout(
        Promise.all([
          getDoc(doc(db, 'spreadsheetSyncMetadata', 'produtos')).catch(() => null),
          getDoc(doc(db, 'spreadsheetSyncMetadata', 'clientes')).catch(() => null),
          getDocs(query(collection(db, 'syncedProducts'), where('groupName', '==', targetGroup))).catch(() => null),
          getDocs(query(collection(db, 'syncedClients'), where('groupName', '==', targetGroup))).catch(() => null)
        ]),
        7000
      );

      let ps = pSnap;
      let cs = cSnap;
      if (!ps || ps.empty) {
        ps = await withTimeout(getDocs(collection(db, 'syncedProducts')), 5000).catch(() => null);
      }
      if (!cs || cs.empty) {
        cs = await withTimeout(getDocs(collection(db, 'syncedClients')), 5000).catch(() => null);
      }

      let loadedProducts: DataRow[] = [];
      let loadedClients: DataRow[] = [];

      if (ps && !ps.empty) {
        loadedProducts = ps.docs
          .map(d => cleanData({ id: d.id, data: () => d.data() }, 'produtos'))
          .filter(Boolean) as DataRow[];
      }
      if (cs && !cs.empty) {
        loadedClients = cs.docs
          .map(d => cleanData({ id: d.id, data: () => d.data() }, 'clientes'))
          .filter(Boolean) as DataRow[];
      }

      // If remote collections are empty or initial sync hasn't occurred yet, populate with sample base
      if (loadedProducts.length === 0) {
        loadedProducts = [...sampleProducts];
      }
      if (loadedClients.length === 0) {
        loadedClients = [...sampleClients];
      }

      const pHeaders = buildHeaders(
        loadedProducts,
        pm && pm.exists() ? pm.data()?.headers : []
      );
      const cHeaders = buildHeaders(
        loadedClients,
        cm && cm.exists() ? cm.data()?.headers : []
      );

      setProducts(loadedProducts);
      setClients(loadedClients);
      setProdHeaders(pHeaders);
      setClientHeaders(cHeaders);
      setLoaded(true);
      setStatusMessage(`Base carregada: ${loadedProducts.length} produtos e ${loadedClients.length} clientes.`);
    } catch (e: any) {
      console.error('Error loading data, applying fallback sample data:', e);
      setProducts([...sampleProducts]);
      setClients([...sampleClients]);
      setProdHeaders(buildHeaders(sampleProducts));
      setClientHeaders(buildHeaders(sampleClients));
      setLoaded(true);
      setStatusMessage(`Base carregada: ${sampleProducts.length} produtos e ${sampleClients.length} clientes.`);
    }
  }, []);

  const resolvingRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);

  const resolveUserSession = useCallback(
    async (user: {
      uid: string;
      email: string;
      accessMode?: UserAccessMode;
      displayName?: string | null;
    }) => {
      if (resolvingRef.current && resolvingRef.current.uid === user.uid) {
        await resolvingRef.current.promise;
        return;
      }

      const runResolution = async () => {
        const emailRaw = (user.email || '').trim();
        const emailNorm = emailRaw.toLowerCase();
        const isOwner = emailNorm === 'juniorfran777@gmail.com';

        const isPermissionDenied = (err: any): boolean => {
          const code = String(err?.code || '').toLowerCase();
          const msg = String(err?.message || '').toLowerCase();
          return (
            code === 'permission-denied' ||
            code === 'firestore/permission-denied' ||
            msg.includes('permission-denied') ||
            msg.includes('missing or insufficient permissions')
          );
        };

        try {
          type CandidateDoc = { id: string; source: string; data: Record<string, any> };
          const candidates: CandidateDoc[] = [];
          const seenIds = new Set<string>();
          let anyLookupSucceeded = false;
          let hadPermissionError = false;
          let lastLookupError: any = null;

          const addCandidate = (id: string, source: string, data: Record<string, any> | undefined) => {
            if (!data || typeof data !== 'object') return;
            if (seenIds.has(id)) return;
            seenIds.add(id);
            candidates.push({ id, source, data });
          };

          const hasAllowedCandidate = () =>
            candidates.some(c => allowedStatus(extractUserStatus(c.data)));

          const runStep = async (fn: () => Promise<void>) => {
            if (hasAllowedCandidate()) return;
            try {
              await fn();
              anyLookupSucceeded = true;
            } catch (err: any) {
              lastLookupError = err;
              if (isPermissionDenied(err)) {
                hadPermissionError = true;
              }
            }
          };

          // 1. Direct lookup by uid document ID (primary structure in (default) database)
          await runStep(async () => {
            const legacySnap = await withTimeout(getDoc(doc(db, 'users', user.uid)), 5000);
            if (legacySnap.exists()) {
              addCandidate(legacySnap.id, 'doc:uid', legacySnap.data());
            }
          });

          // 2. Lookup by uid field (returns up to 10 docs so a blocked duplicate doesn't hide an active doc)
          await runStep(async () => {
            const uidSnap = await withTimeout(
              getDocs(query(collection(db, 'users'), where('uid', '==', user.uid), limit(10))),
              6000
            );
            uidSnap.docs.forEach(d => addCandidate(d.id, 'query:uid', d.data()));
          });

          // 3. Direct lookup by folder ID ("Nome - email") when displayName & email exist
          if (user.displayName && emailNorm) {
            const folderCandidates = Array.from(
              new Set([
                buildUserFolderId(user.displayName, emailNorm),
                `${user.displayName.trim()} - ${emailRaw}`,
                `${user.displayName.trim()} - ${emailNorm}`
              ].filter(Boolean))
            );
            for (const folderId of folderCandidates) {
              await runStep(async () => {
                const folderSnap = await withTimeout(getDoc(doc(db, 'users', folderId)), 4500);
                if (folderSnap.exists()) {
                  addCandidate(folderSnap.id, 'doc:folderId', folderSnap.data());
                }
              });
            }
          }

          // 4. Fallback lookup by email field (exact Auth casing first, then lowercase)
          if (emailRaw) {
            await runStep(async () => {
              const emailSnap = await withTimeout(
                getDocs(query(collection(db, 'users'), where('email', '==', emailRaw), limit(10))),
                4500
              );
              emailSnap.docs.forEach(d => addCandidate(d.id, 'query:email', d.data()));
            });
          }

          if (emailNorm && emailNorm !== emailRaw) {
            await runStep(async () => {
              const emailLowerSnap = await withTimeout(
                getDocs(query(collection(db, 'users'), where('email', '==', emailNorm), limit(10))),
                4500
              );
              emailLowerSnap.docs.forEach(d => addCandidate(d.id, 'query:emailNorm', d.data()));
            });
          }

          // 5. Fallback for manually created docs using capitalized "Email" field or email as doc ID
          if (candidates.length === 0 && emailRaw) {
            await runStep(async () => {
              const capSnap = await withTimeout(
                getDocs(query(collection(db, 'users'), where('Email', '==', emailRaw), limit(10))),
                4000
              );
              capSnap.docs.forEach(d => addCandidate(d.id, 'query:Email', d.data()));
            });

            const emailDocIds = Array.from(new Set([emailNorm, emailRaw].filter(Boolean)));
            for (const eid of emailDocIds) {
              await runStep(async () => {
                const emailDocSnap = await withTimeout(getDoc(doc(db, 'users', eid)), 4000);
                if (emailDocSnap.exists()) {
                  addCandidate(emailDocSnap.id, 'doc:email', emailDocSnap.data());
                }
              });
            }
          }

          const allowedCandidate = candidates.find(c => allowedStatus(extractUserStatus(c.data)));
          const selectedCandidate = allowedCandidate || candidates[0] || null;
          const docData = selectedCandidate?.data || null;

          if (!docData && hadPermissionError && !isOwner) {
            await signOut(auth).catch(() => null);
            setCurrentUser(null);
            setLoaded(false);
            setAuthError(
              'Acesso bloqueado pelas regras do Firebase (permission-denied ao ler a coleção "users"). Atualize as Firestore Rules para liberar a leitura do próprio documento por uid ou e-mail.'
            );
            return;
          }

          if (!anyLookupSucceeded && lastLookupError && !isOwner) {
            throw lastLookupError;
          }

          const status = extractUserStatus(docData);

          if (!isOwner && !allowedStatus(status)) {
            await signOut(auth);
            setCurrentUser(null);
            setLoaded(false);
            const normalizedStatus = status.trim().toLowerCase();
            if (['bloqueado', 'pendente', 'aguardando'].includes(normalizedStatus)) {
              setAuthError(
                `Acesso bloqueado (Pasta "${selectedCandidate?.id || 'desconhecida'}" com status "${status}"). Aguarde o administrador liberar seu cadastro no Firebase alterando o status para "comum", "adm" ou "adm02".`
              );
            } else if (!docData) {
              setAuthError(
                'Cadastro não encontrado na coleção "users" do Firebase. Solicite ao administrador a criação ou liberação da sua pasta.'
              );
            } else {
              setAuthError(
                `Seu usuário está bloqueado no Firebase (Pasta: "${selectedCandidate?.id || 'desconhecida'}", Status atual: "${status || 'vazio'}"). Apenas contas com status "comum", "adm" ou "adm02" são liberadas.`
              );
            }
            return;
          }

          const osintOnly = !isOwner && isOsintOnlyProfile(docData);
          const resolvedStatus = status || (isOwner ? 'adm' : 'comum');
          const isAdmin = isOwner || isAdminStatus(resolvedStatus);
          const nome =
            String(docData?.nome || docData?.Nome || user.displayName || '').trim() || undefined;

          setAuthError(null);
          if (osintOnly) {
            setCurrentUser({
              uid: user.uid,
              email: emailRaw,
              nome,
              status: resolvedStatus,
              isAdmin,
              accessMode: 'osint'
            });
            setActiveNavTab('osint');
            setProducts([]);
            setClients([]);
            setLoaded(true);
            fetchCurrentOrderControl({ isAdmin }).catch(() => null);
            window.scrollTo({ top: 0 });
          } else {
            setCurrentUser({
              uid: user.uid,
              email: emailRaw,
              nome,
              status: resolvedStatus,
              isAdmin,
              accessMode: 'full'
            });
            await loadData();
            fetchCurrentOrderControl({ isAdmin }).catch(() => null);
            window.scrollTo({ top: 0 });
            setTimeout(() => searchInputRef.current?.focus(), 100);
          }
        } catch (e: any) {
          console.error('Auth verify error:', e);
          if (!isOwner) {
            await signOut(auth).catch(() => null);
            setCurrentUser(null);
            setLoaded(false);
            setAuthError(
              isPermissionDenied(e)
                ? 'Acesso bloqueado pelas regras do Firebase (permission-denied ao ler "users"). Verifique as Firestore Rules no console do Firebase.'
                : 'Não foi possível verificar sua liberação no Firebase. Por segurança, o acesso permanece bloqueado até validação.'
            );
            return;
          }

          // Fallback strictly for owner when Firestore is unreachable
          setAuthError(null);
          setCurrentUser({
            uid: user.uid,
            email: emailRaw,
            nome: user.displayName || undefined,
            status: 'adm',
            isAdmin: true,
            accessMode: 'full'
          });
          await loadData();
          fetchCurrentOrderControl({ isAdmin: true }).catch(() => null);
          window.scrollTo({ top: 0 });
        } finally {
          hideAppLoader();
        }
      };

      const promise = runResolution().finally(() => {
        if (resolvingRef.current?.promise === promise) {
          resolvingRef.current = null;
        }
      });

      resolvingRef.current = { uid: user.uid, promise };
      await promise;
    },
    [loadData, hideAppLoader]
  );

  // Firebase Auth listener
  useEffect(() => {
    if (!checkControlePedidosRoute()) {
      showAppLoader('Verificando acesso', 'Validando sua sessão e preparando o sistema...');
    }
    const unsubscribe = onAuthStateChanged(auth, async user => {
      if (!user) {
        // If not authenticated via real Firebase, remain on login view
        setCurrentUser(null);
        setLoaded(false);
        hideAppLoader();
        return;
      }

      await resolveUserSession({
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName
      });
    });

    return () => unsubscribe();
  }, [resolveUserSession, showAppLoader, hideAppLoader]);

  // Real-time listener for the signed-in user's own support messages & ADM replies
  useEffect(() => {
    if (!currentUser?.uid) {
      setMySupportMessages([]);
      setMySupportMessagesError(null);
      return;
    }

    const q = query(
      collection(db, 'support_messages'),
      where('uid', '==', currentUser.uid),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      q,
      snapshot => {
        const list = snapshot.docs
          .map(d => parseSupportDoc(d.id, (d.data() || {}) as Record<string, any>))
          .sort((a, b) => b.createdAtMs - a.createdAtMs);
        setMySupportMessages(list);
        setMySupportMessagesError(null);
      },
      err => {
        const msg = String(err?.message || '').toLowerCase();
        if (msg.includes('permission') || msg.includes('insufficient')) {
          setMySupportMessagesError(
            'Permissão negada ao ler suas mensagens em "support_messages". Publique as regras atualizadas de firestore.rules.'
          );
        } else {
          setMySupportMessagesError('Não foi possível sincronizar as respostas do suporte.');
        }
      }
    );

    return () => unsubscribe();
  }, [currentUser?.uid]);

  // Real-time counter of open support tickets for ADM users
  useEffect(() => {
    if (!currentUser?.uid || !currentUser.isAdmin) {
      setAdminOpenTicketsCount(0);
      return;
    }

    const q = query(
      collection(db, 'support_messages'),
      where('status', '==', 'aberto'),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      q,
      snapshot => {
        setAdminOpenTicketsCount(snapshot.size);
      },
      () => {
        setAdminOpenTicketsCount(0);
      }
    );

    return () => unsubscribe();
  }, [currentUser?.uid, currentUser?.isAdmin]);

  // Execute search
  const performSearch = useCallback(
    (q: string, cat: CategoryType) => {
      const queryTrim = q.trim();
      if (!queryTrim) {
        setResults([]);
        setShowDropdown(false);
        return;
      }

      const out: SearchResultItem[] = [];
      if (cat === 'all' || cat === 'produtos') {
        products.forEach(r => {
          const x = scoreRow(r, 'produtos', queryTrim);
          if (x) out.push(x);
        });
      }
      if (cat === 'all' || cat === 'clientes') {
        clients.forEach(r => {
          const x = scoreRow(r, 'clientes', queryTrim);
          if (x) out.push(x);
        });
      }

      const sorted = out.sort((a, b) => b.score - a.score);
      setResults(sorted);
      setShowDropdown(true);
    },
    [products, clients]
  );

  // Search input handler
  const handleSearchChange = (val: string) => {
    setSearchQuery(val);
    setFocusedIndex(-1);
    performSearch(val, category);
  };

  // Category switch
  const handleCategoryTab = (cat: CategoryType) => {
    setCategory(cat);
    performSearch(searchQuery, cat);
  };

  // Clear search
  const handleClearSearch = () => {
    setSearchQuery('');
    setResults([]);
    setFocusedIndex(-1);
    setShowDropdown(false);
    searchInputRef.current?.focus();
  };

  // Copy code handler
  const copyCode = (item: SearchResultItem) => {
    const code =
      item.category === 'produtos'
        ? getProductCode(item.record, prodHeaders)
        : getClientCode(item.record, clientHeaders);

    if (item.category === 'clientes') {
      saveRecentClient(item.record);
    }

    if (navigator.clipboard) {
      navigator.clipboard
        .writeText(code)
        .then(() => showToast('Código copiado.'))
        .catch(() => fallbackCopy(code));
    } else {
      fallbackCopy(code);
    }
  };

  const fallbackCopy = (text: string, successMsg = 'Código copiado.') => {
    const a = document.createElement('textarea');
    a.value = text;
    document.body.appendChild(a);
    a.select();
    document.execCommand('copy');
    a.remove();
    showToast(successMsg);
  };

  // Copy CNPJ handler (separated from copy code)
  const copyCnpj = (cnpjValue?: string | null) => {
    const val = String(cnpjValue || '').trim();
    if (!val) {
      showToast('CNPJ não informado para este cliente.');
      return;
    }

    if (navigator.clipboard) {
      navigator.clipboard
        .writeText(val)
        .then(() => showToast(`CNPJ copiado: ${val}`))
        .catch(() => fallbackCopy(val, `CNPJ copiado: ${val}`));
    } else {
      fallbackCopy(val, `CNPJ copiado: ${val}`);
    }
  };

  // Open item action
  const openItem = (item: SearchResultItem) => {
    if (item.category === 'clientes') {
      openPrint(item);
    } else {
      showToast('Produto selecionado: ' + getName(item, prodHeaders, clientHeaders));
    }
  };

  // Open print modal
  const openPrint = (item: { record: DataRow }) => {
    saveRecentClient(item.record);
    const fieldsData = clientFields(item, clientHeaders);
    setCurrentPrint(fieldsData);
  };

  // Clientes data formatted for IdentificacaoView (Puxar Clientes)
  const clientesData = useMemo(() => {
    if (!clients || clients.length === 0) return undefined;
    const rawHeaders = clientHeaders.length > 0 ? clientHeaders : buildHeaders(clients);
    const nameHeader =
      rawHeaders.find(h =>
        ['razão social', 'razao social', 'cliente', 'nome', 'nome fantasia', 'empresa'].includes(
          h.trim().toLowerCase()
        )
      ) || rawHeaders[0];
    const orderedHeaders = nameHeader
      ? [nameHeader, ...rawHeaders.filter(h => h !== nameHeader)]
      : rawHeaders;

    const stringRows: Record<string, string>[] = clients.map(row => {
      const obj: Record<string, string> = {};
      orderedHeaders.forEach(h => {
        obj[h] = String(row[h] ?? '');
      });
      return obj;
    });

    return {
      headers: orderedHeaders,
      rows: stringRows
    };
  }, [clients, clientHeaders]);

  const clientSuggestionNames = useMemo(() => {
    if (!clients || clients.length === 0) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    clients.forEach(c => {
      const n = getName({ category: 'clientes', record: c }, prodHeaders, clientHeaders)
        .trim()
        .toUpperCase();
      if (n && !seen.has(n)) {
        seen.add(n);
        list.push(n);
      }
    });
    return list;
  }, [clients, prodHeaders, clientHeaders]);

  // Automatic return to Smart Search after printing a client complete
  const handlePrintSuccess = useCallback(() => {
    setCurrentPrint(null);
    setActiveNavTab('search');
    setSearchQuery('');
    setResults([]);
    setFocusedIndex(-1);
    setShowDropdown(false);
    setStatusMessage('Ficha impressa com sucesso! Pronto para nova pesquisa inteligente.');
    showToast('Ficha impressa! Retornando à pesquisa inteligente.');
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 150);
  }, [showToast]);

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const showingRecent = !searchQuery.trim() && showDropdown && recentClients.length > 0;
    const top = results.slice(0, 6);
    const listLen = showingRecent ? recentClients.length : top.length;

    if (e.key === 'ArrowDown' && listLen) {
      e.preventDefault();
      setFocusedIndex(prev => (prev + 1) % listLen);
    } else if (e.key === 'ArrowUp' && listLen) {
      e.preventDefault();
      setFocusedIndex(prev => (prev <= 0 ? listLen - 1 : prev - 1));
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (showingRecent) {
        const picked = recentClients[focusedIndex >= 0 ? focusedIndex : 0];
        if (picked) {
          const liveRecord =
            clients.find(
              c =>
                (picked.record._docId && String(c._docId) === String(picked.record._docId)) ||
                (picked.code && getClientCode(c, clientHeaders) === picked.code)
            ) || picked.record;
          openPrint({ record: liveRecord });
        }
        return;
      }

      const digits = searchQuery.trim().toLowerCase().replace(/[^a-z0-9]/g, '');

      // Check exact client code or CNPJ
      const exact = clients.find(r => {
        const code = getClientCode(r, clientHeaders).toLowerCase().replace(/[^a-z0-9]/g, '');
        const cnpj = (r['CNPJ'] || '').toString().toLowerCase().replace(/[^a-z0-9]/g, '');
        return digits && (digits === code || digits === cnpj);
      });

      if (exact) {
        openPrint({ record: exact });
        return;
      }

      if (focusedIndex >= 0 && top[focusedIndex]) {
        openItem(top[focusedIndex]);
      } else if (top[0]) {
        openItem(top[0]);
      }
    }
  };

  // Save record callback from modal
  const handleSaveRecord = (savedRow: DataRow, cat: RecordCategory, isEditing: boolean) => {
    if (cat === 'produtos') {
      setProducts(prev => {
        const index = prev.findIndex(r => String(r._docId) === String(savedRow._docId));
        if (index >= 0) {
          const updated = [...prev];
          updated[index] = savedRow;
          return updated;
        }
        return [...prev, savedRow];
      });
      setProdHeaders(prev => buildHeaders([...products, savedRow], prev));
    } else {
      setClients(prev => {
        const index = prev.findIndex(r => String(r._docId) === String(savedRow._docId));
        if (index >= 0) {
          const updated = [...prev];
          updated[index] = savedRow;
          return updated;
        }
        return [...prev, savedRow];
      });
      setClientHeaders(prev => buildHeaders([...clients, savedRow], prev));
    }

    setSearchQuery('');
    setResults([]);
    setFocusedIndex(-1);
    setShowDropdown(false);
    setStatusMessage('Cadastro atualizado com sucesso. Digite para pesquisar.');
    setTimeout(() => searchInputRef.current?.focus(), 80);
  };

  // Delete record callback from modal
  const handleDeleteRecord = (docId: string, cat: RecordCategory) => {
    if (cat === 'produtos') {
      setProducts(prev => prev.filter(r => String(r._docId) !== String(docId)));
    } else {
      setClients(prev => prev.filter(r => String(r._docId) !== String(docId)));
      setRecentClients(prev => {
        const next = prev.filter(rc => String(rc.record._docId) !== String(docId));
        try {
          localStorage.setItem('sf_recent_client_searches', JSON.stringify(next));
        } catch {
          // ignore storage write issues
        }
        return next;
      });
    }
    setResults(prev => prev.filter(x => String(x.record._docId) !== String(docId)));
  };

  // Logout handler
  const handleLogout = async () => {
    showAppLoader('Encerrando sessão', 'Aguarde...');
    try {
      await signOut(auth);
    } catch (e) {
      console.error(e);
    } finally {
      setCurrentUser(null);
      setActiveNavTab('search');
      setShowRecordModal(false);
      setShowSupportModal(false);
      setSupportModalTab('compose');
      setMySupportMessages([]);
      setMySupportMessagesError(null);
      setAdminOpenTicketsCount(0);
      setCurrentPrint(null);
      setRegisterTarget(null);
      setAuthError(null);
      setLoaded(false);
      hideAppLoader();
    }
  };

  // Login success handler
  const handleLoginSuccess = useCallback(
    async (user: {
      uid: string;
      email: string;
      accessMode?: UserAccessMode;
      displayName?: string | null;
    }) => {
      showAppLoader('Carregando sistema', 'Validando perfil e preparando sua sessão...');
      await resolveUserSession(user);
    },
    [resolveUserSession, showAppLoader]
  );

  const unreadSupportRepliesCount = useMemo(
    () => mySupportMessages.filter(m => Boolean(m.adminReply?.trim()) && !m.userReadReply).length,
    [mySupportMessages]
  );

  const isOsintOnly = currentUser?.accessMode === 'osint';
  const effectiveNavTab: MainNavTab = isOsintOnly ? 'osint' : activeNavTab;

  return (
    <>
      <GlobalLoader show={loader.show} title={loader.title} text={loader.text} />
      <Toast message={toastMessage} />

      {publicPedidosRoute ? (
        <ControlePedidosView
          isAdmin={Boolean(currentUser?.isAdmin)}
          isPublicRoute={true}
          isLoggedIn={Boolean(currentUser)}
          theme={theme}
          onToggleTheme={toggleTheme}
          onBack={currentUser ? () => closePublicPedidosPage(isOsintOnly ? 'osint' : 'search') : undefined}
          onGoToLogin={!currentUser ? () => closePublicPedidosPage() : undefined}
          onToast={showToast}
          clientSuggestions={currentUser?.isAdmin ? clientSuggestionNames : []}
        />
      ) : !currentUser ? (
        <LoginView
          onLoginSuccess={handleLoginSuccess}
          showAppLoader={showAppLoader}
          hideAppLoader={hideAppLoader}
          theme={theme}
          onToggleTheme={toggleTheme}
          externalError={authError}
          onClearExternalError={() => setAuthError(null)}
          onOpenPublicPedidos={openPublicPedidosPage}
        />
      ) : (
        <div id="appView">
          <Header
            userEmail={currentUser.email}
            accessMode={currentUser.accessMode}
            isAdmin={currentUser.isAdmin}
            unreadSupportRepliesCount={unreadSupportRepliesCount}
            adminOpenTicketsCount={adminOpenTicketsCount}
            activeTab={effectiveNavTab}
            onTabChange={tab => {
              if (isOsintOnly) {
                setActiveNavTab('osint');
                return;
              }
              if (tab === 'controle_pedidos' && !currentUser.isAdmin) {
                return;
              }
              setActiveNavTab(tab);
              if (tab === 'search') {
                setTimeout(() => searchInputRef.current?.focus(), 100);
              }
            }}
            onOpenRecordModal={() => {
              if (!isOsintOnly) setShowRecordModal(true);
            }}
            onOpenSupport={() => {
              setSupportModalTab(
                currentUser.isAdmin && adminOpenTicketsCount > 0 ? 'inbox' : 'compose'
              );
              setShowSupportModal(true);
            }}
            onOpenSupportMessages={() => {
              setSupportModalTab('my_messages');
              setShowSupportModal(true);
            }}
            onLogout={handleLogout}
            theme={theme}
            onToggleTheme={toggleTheme}
          />

          {effectiveNavTab === 'search' && (
            <main className="main">
              <section className="hero">
                <h2>Pesquisa Inteligente</h2>
                <p>Digite para localizar produtos e clientes por aproximação, código, CNPJ ou texto.</p>
              </section>

              <div className="search-wrap" ref={searchWrapRef}>
                <div className="search-box">
                  <span className="search-icon">⌕</span>
                  <input
                    ref={searchInputRef}
                    id="searchInput"
                    type="text"
                    autoComplete="off"
                    placeholder="Digite o código do produto, nome do cliente, CPF, preço..."
                    value={searchQuery}
                    onChange={e => handleSearchChange(e.target.value)}
                    onKeyDown={handleKeyDown}
                    onClick={() => {
                      if (searchQuery.trim()) {
                        setShowDropdown(true);
                      } else if (recentClients.length > 0) {
                        setFocusedIndex(-1);
                        setShowDropdown(true);
                      }
                    }}
                    onFocus={() => {
                      if (searchQuery.trim() && results.length) setShowDropdown(true);
                    }}
                  />
                  {searchQuery && (
                    <button
                      id="clearBtn"
                      className="clear"
                      onClick={handleClearSearch}
                      type="button"
                    >
                      Limpar
                    </button>
                  )}
                </div>

                {showDropdown && !searchQuery.trim() && recentClients.length > 0 && (
                  <div id="dropdown" className="dropdown">
                    <div className="dropdown-head">
                      <span>Últimas 5 Pesquisas de Clientes</span>
                      <button
                        type="button"
                        onClick={clearRecentClients}
                        className="text-[10px] font-extrabold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer uppercase tracking-wider"
                      >
                        Limpar Histórico
                      </button>
                    </div>
                    <div id="suggestions" className="suggestions">
                      {recentClients.map((rc, i) => {
                        const liveRecord =
                          clients.find(
                            c =>
                              (rc.record._docId && String(c._docId) === String(rc.record._docId)) ||
                              (rc.code && getClientCode(c, clientHeaders) === rc.code)
                          ) || rc.record;
                        const itemObj: SearchResultItem = {
                          category: 'clientes',
                          record: liveRecord,
                          score: 100,
                          quantidade: null,
                          matchedFields: []
                        };

                        return (
                          <div
                            key={rc.key || i}
                            className={`suggestion ${focusedIndex === i ? 'focused' : ''}`}
                            data-index={i}
                            onClick={e => {
                              if ((e.target as HTMLElement).closest('button')) return;
                              openPrint({ record: liveRecord });
                            }}
                          >
                            <div className="s-top">
                              <div className="left-tags">
                                <span className="type client">Cliente recente</span>
                                {rc.code && <span className="code">{rc.code}</span>}
                              </div>
                              <div className="s-actions">
                                <button
                                  className="small"
                                  onClick={e => {
                                    e.stopPropagation();
                                    copyCode(itemObj);
                                  }}
                                  title="Copiar código do cadastro"
                                  type="button"
                                >
                                  Copiar
                                </button>
                                <button
                                  className="small cnpj"
                                  onClick={e => {
                                    e.stopPropagation();
                                    saveRecentClient(liveRecord);
                                    copyCnpj(rc.cnpj || String(liveRecord['CNPJ'] || liveRecord['CPF/CNPJ'] || ''));
                                  }}
                                  title="Copiar apenas o CNPJ do cliente"
                                  type="button"
                                >
                                  Copiar CNPJ
                                </button>
                                {currentUser.isAdmin && (
                                  <button
                                    className="small register"
                                    onClick={e => {
                                      e.stopPropagation();
                                      saveRecentClient(liveRecord);
                                      setRegisterTarget({
                                        code: rc.code || getClientCode(liveRecord, clientHeaders),
                                        name: rc.name
                                      });
                                    }}
                                    title="Registrar cliente no Controle de Pedidos"
                                    type="button"
                                  >
                                    Registrar
                                  </button>
                                )}
                                <button
                                  className="small print"
                                  onClick={e => {
                                    e.stopPropagation();
                                    openPrint({ record: liveRecord });
                                  }}
                                  type="button"
                                >
                                  🖨 Imprimir
                                </button>
                              </div>
                            </div>

                            <div className="name-label">Cliente</div>
                            <div className="name">{rc.name}</div>

                            {(rc.fantasia || rc.cnpj || rc.bairro) && (
                              <div className="client-extra">
                                {rc.fantasia && <span>Fantasia: {rc.fantasia}</span>}
                                {rc.cnpj && (
                                  <span
                                    className="cnpj-tag-btn"
                                    onClick={e => {
                                      e.stopPropagation();
                                      saveRecentClient(liveRecord);
                                      copyCnpj(rc.cnpj);
                                    }}
                                    title="Clique para copiar este CNPJ"
                                  >
                                    CNPJ: {rc.cnpj}
                                    <span className="opacity-70 text-[9px] ml-0.5">📋</span>
                                  </span>
                                )}
                                {rc.bairro && <span>Bairro: {rc.bairro}</span>}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {showDropdown && searchQuery.trim() && (
                  <div id="dropdown" className="dropdown">
                    <div className="dropdown-head">
                      <span>Sugestões Inteligentes</span>
                      <span>↑ ↓ + Enter</span>
                    </div>
                    <div id="suggestions" className="suggestions">
                      {results.length === 0 ? (
                        <div className="empty" style={{ width: '100%', border: 0, margin: 0 }}>
                          Nenhum resultado direto para este termo.
                        </div>
                      ) : (
                        results.slice(0, 6).map((it, i) => {
                          const isP = it.category === 'produtos';
                          const code = isP
                            ? getProductCode(it.record, prodHeaders)
                            : getClientCode(it.record, clientHeaders);
                          const name = getName(it, prodHeaders, clientHeaders);
                          const ex = !isP ? clientExtras(it.record) : null;

                          return (
                            <div
                              key={it.record._docId || i}
                              className={`suggestion ${focusedIndex === i ? 'focused' : ''}`}
                              data-index={i}
                              onClick={e => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                openItem(it);
                              }}
                            >
                              <div className="s-top">
                                <div className="left-tags">
                                  <span className={`type ${isP ? 'product' : 'client'}`}>
                                    {isP ? 'Produto' : 'Cliente'}
                                  </span>
                                  <span
                                    className="code"
                                    dangerouslySetInnerHTML={{
                                      __html: highlightText(code, searchQuery)
                                    }}
                                  />
                                  {isP && (
                                    <span className="relevance">{it.score}% rel.</span>
                                  )}
                                </div>
                                <div className="s-actions">
                                  <button
                                    className="small"
                                    data-copy={i}
                                    onClick={e => {
                                      e.stopPropagation();
                                      copyCode(it);
                                    }}
                                    title="Copiar código do cadastro"
                                    type="button"
                                  >
                                    Copiar
                                  </button>
                                  {!isP && (
                                    <button
                                      className="small cnpj"
                                      onClick={e => {
                                        e.stopPropagation();
                                        saveRecentClient(it.record);
                                        copyCnpj(ex?.cnpj || String(it.record['CNPJ'] || it.record['CPF/CNPJ'] || ''));
                                      }}
                                      title="Copiar apenas o CNPJ do cliente"
                                      type="button"
                                    >
                                      Copiar CNPJ
                                    </button>
                                  )}
                                  {!isP && currentUser.isAdmin && (
                                    <button
                                      className="small register"
                                      onClick={e => {
                                        e.stopPropagation();
                                        saveRecentClient(it.record);
                                        setRegisterTarget({
                                          code,
                                          name
                                        });
                                      }}
                                      title="Registrar cliente no Controle de Pedidos"
                                      type="button"
                                    >
                                      Registrar
                                    </button>
                                  )}
                                  {!isP && (
                                    <button
                                      className="small print"
                                      data-print={i}
                                      onClick={e => {
                                        e.stopPropagation();
                                        openPrint(it);
                                      }}
                                      type="button"
                                    >
                                      🖨 Imprimir
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="name-label">{isP ? 'Produto' : 'Cliente'}</div>
                              <div
                                className="name"
                                dangerouslySetInnerHTML={{
                                  __html: highlightText(name, searchQuery)
                                }}
                              />

                              {ex && (ex.fantasia || ex.cnpj || ex.bairro) && (
                                <div className="client-extra">
                                  {ex.fantasia && (
                                    <span>
                                      Fantasia:{' '}
                                      <span
                                        dangerouslySetInnerHTML={{
                                          __html: highlightText(ex.fantasia, searchQuery)
                                        }}
                                      />
                                    </span>
                                  )}
                                  {ex.cnpj && (
                                    <span
                                      className="cnpj-tag-btn"
                                      onClick={e => {
                                        e.stopPropagation();
                                        saveRecentClient(it.record);
                                        copyCnpj(ex.cnpj);
                                      }}
                                      title="Clique para copiar este CNPJ"
                                    >
                                      CNPJ:{' '}
                                      <span
                                        dangerouslySetInnerHTML={{
                                          __html: highlightText(ex.cnpj, searchQuery)
                                        }}
                                      />
                                      <span className="opacity-70 text-[9px] ml-0.5">📋</span>
                                    </span>
                                  )}
                                  {ex.bairro && (
                                    <span>
                                      Bairro:{' '}
                                      <span
                                        dangerouslySetInnerHTML={{
                                          __html: highlightText(ex.bairro, searchQuery)
                                        }}
                                      />
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="tabs">
                <button
                  className={`tab ${category === 'all' ? 'active' : ''}`}
                  data-cat="all"
                  onClick={() => handleCategoryTab('all')}
                  type="button"
                >
                  Todos
                </button>
                <button
                  className={`tab ${category === 'produtos' ? 'active' : ''}`}
                  data-cat="produtos"
                  onClick={() => handleCategoryTab('produtos')}
                  type="button"
                >
                  Produtos
                </button>
                <button
                  className={`tab ${category === 'clientes' ? 'active' : ''}`}
                  data-cat="clientes"
                  onClick={() => handleCategoryTab('clientes')}
                  type="button"
                >
                  Clientes
                </button>
              </div>

              <div id="status" className="status">
                {statusMessage}
              </div>

              {searchQuery.trim() ? (
                <div id="countLine" className="count-line">
                  {results.length} resultado(s) encontrado(s) — exibindo até 6 sugestões mais relevantes.
                </div>
              ) : (
                <div id="emptyBox" className="empty">
                  {loaded
                    ? 'Comece a digitar. A busca exibe sugestões inteligentes enquanto você escreve.'
                    : 'Carregando dados autorizados...'}
                </div>
              )}
            </main>
          )}

          {effectiveNavTab === 'osint' && (
            <main className="w-full min-h-[calc(100vh-4rem)] print:min-h-0 print:p-0 print:m-0">
              <OsintTool
                onClose={
                  isOsintOnly
                    ? undefined
                    : () => {
                        setActiveNavTab('search');
                        setTimeout(() => searchInputRef.current?.focus(), 100);
                      }
                }
                clientesData={isOsintOnly ? [] : clients}
                onToast={showToast}
              />
            </main>
          )}

          {effectiveNavTab === 'identificacao' && (
            <main className="w-full max-w-[1160px] mx-auto px-3 sm:px-5 py-5 sm:py-7 print:p-0 print:m-0 print:max-w-none">
              <IdentificacaoView
                onBack={() => {
                  setActiveNavTab('search');
                  setTimeout(() => searchInputRef.current?.focus(), 150);
                }}
                clientesData={clientesData}
              />
            </main>
          )}

          {effectiveNavTab === 'controle_pedidos' && currentUser.isAdmin && (
            <main className="w-full print:p-0 print:m-0">
              <ControlePedidosView
                isAdmin={true}
                isPublicRoute={false}
                isLoggedIn={true}
                theme={theme}
                onToggleTheme={toggleTheme}
                onBack={() => {
                  setActiveNavTab('search');
                  setTimeout(() => searchInputRef.current?.focus(), 150);
                }}
                onToast={showToast}
                clientSuggestions={clientSuggestionNames}
              />
            </main>
          )}
        </div>
      )}

      {/* Record Modal (Novo / Editar Cadastro) */}
      {!isOsintOnly && (
        <RecordModal
          show={showRecordModal}
          onClose={() => setShowRecordModal(false)}
          products={products}
          clients={clients}
          currentUser={currentUser}
          onSaveRecord={handleSaveRecord}
          onDeleteRecord={handleDeleteRecord}
          onToast={showToast}
          showAppLoader={showAppLoader}
          hideAppLoader={hideAppLoader}
        />
      )}

      {/* Print Modal (Ficha de Identificação) */}
      {!isOsintOnly && (
        <PrintModal
          key={currentPrint ? `${currentPrint.code || currentPrint.razao || 'print'}_${currentPrint.date || ''}` : 'no-print'}
          currentPrint={currentPrint}
          onClose={() => {
            setCurrentPrint(null);
            setPendingHybridPrint(null);
          }}
          onToast={showToast}
          onPrintComplete={handlePrintSuccess}
          canRegisterOrder={Boolean(currentUser?.isAdmin)}
          onPrintAndRegister={client => {
            setPendingHybridPrint(client);
            setRegisterTarget({
              code: client.code || '',
              name: client.razao || 'NÃO INFORMADO'
            });
          }}
        />
      )}

      {/* Confirmation Modal to register client in Controle de Pedidos (ADM only) */}
      {!isOsintOnly && currentUser?.isAdmin && (
        <RegisterOrderModal
          target={registerTarget}
          title={pendingHybridPrint ? 'Confirmar Registro e Impressão' : undefined}
          confirmLabel={pendingHybridPrint ? 'Confirmar e Imprimir' : undefined}
          submittingLabel={pendingHybridPrint ? 'Registrando...' : undefined}
          onClose={() => {
            setRegisterTarget(null);
            setPendingHybridPrint(null);
          }}
          onSuccess={async (assignedPedido, clienteText) => {
            const cardToPrint = pendingHybridPrint;
            setRegisterTarget(null);
            setPendingHybridPrint(null);

            if (cardToPrint) {
              showToast(`Pedido Nº ${assignedPedido} registrado: ${clienteText}. Abrindo impressão...`);
              try {
                const ok = await triggerPrintCard(cardToPrint, () => {
                  handlePrintSuccess();
                });
                if (!ok) {
                  showToast(`Pedido Nº ${assignedPedido} registrado, mas falhou ao abrir impressão.`);
                }
              } catch {
                showToast(`Pedido Nº ${assignedPedido} registrado, mas falhou ao abrir impressão.`);
              }
            } else {
              showToast(`Pedido Nº ${assignedPedido} registrado: ${clienteText}`);
            }
          }}
        />
      )}

      {/* Support Modal (Disponível em todos os modos de login; ADM visualiza e responde; usuário vê respostas) */}
      {currentUser && (
        <SupportModal
          show={showSupportModal}
          initialTab={supportModalTab}
          onClose={() => setShowSupportModal(false)}
          currentUser={currentUser}
          myMessages={mySupportMessages}
          myMessagesError={mySupportMessagesError}
          onToast={showToast}
        />
      )}
    </>
  );
}
