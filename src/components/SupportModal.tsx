import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  X,
  LifeBuoy,
  Send,
  Inbox,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  Trash2,
  Loader2,
  MessageSquare,
  Reply,
  ShieldCheck
} from 'lucide-react';
import {
  collection,
  addDoc,
  getDocs,
  query,
  orderBy,
  limit,
  doc,
  updateDoc,
  deleteDoc,
  serverTimestamp
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { SupportMessageRecord, SupportTicketStatus, UserAccessMode } from '../types';
import {
  CACHE_TTL,
  SUPPORT_INBOX_CACHE_KEY,
  memGet,
  memSet,
  clearSupportInboxCache,
  withInFlight
} from '../utils/smartCache';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: Array<{ providerId: string; email: string | null }>;
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export type SupportModalTab = 'compose' | 'my_messages' | 'inbox';

export interface SupportModalProps {
  show: boolean;
  initialTab?: SupportModalTab;
  onClose: () => void;
  currentUser: {
    uid: string;
    email: string;
    nome?: string;
    status: string;
    isAdmin: boolean;
    accessMode: UserAccessMode;
  };
  myMessages: SupportMessageRecord[];
  myMessagesError?: string | null;
  onToast?: (msg: string) => void;
}

type StatusFilter = 'all' | SupportTicketStatus;

const SUBJECT_PRESETS = [
  'Dúvida sobre o sistema',
  'Erro ou falha técnica',
  'Liberação / Alteração de acesso',
  'Consulta OSINT / Dados',
  'Sugestão de melhoria'
];

const STATUS_META: Record<
  SupportTicketStatus,
  { label: string; badgeCls: string; icon: React.ReactNode }
> = {
  aberto: {
    label: 'Aberto',
    badgeCls:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    icon: <Clock className="w-3 h-3" />
  },
  em_atendimento: {
    label: 'Em atendimento',
    badgeCls:
      'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800',
    icon: <Loader2 className="w-3 h-3" />
  },
  resolvido: {
    label: 'Resolvido',
    badgeCls:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    icon: <CheckCircle2 className="w-3 h-3" />
  }
};

export function parseSupportDoc(id: string, rawData: Record<string, any>): SupportMessageRecord {
  const raw = rawData || {};
  const ts = raw.createdAt;
  let ms = Date.now();
  let formatted = 'Agora';
  if (ts && typeof ts.toDate === 'function') {
    const dt = ts.toDate();
    ms = dt.getTime();
    formatted = dt.toLocaleString('pt-BR');
  } else if (typeof ts === 'number') {
    ms = ts;
    formatted = new Date(ts).toLocaleString('pt-BR');
  }

  const replyTs = raw.adminReplyAt;
  let replyMs: number | undefined;
  let replyFormatted: string | undefined;
  if (replyTs && typeof replyTs.toDate === 'function') {
    const rdt = replyTs.toDate();
    replyMs = rdt.getTime();
    replyFormatted = rdt.toLocaleString('pt-BR');
  } else if (typeof replyTs === 'number') {
    replyMs = replyTs;
    replyFormatted = new Date(replyTs).toLocaleString('pt-BR');
  }

  const rawStatus = String(raw.status || 'aberto').toLowerCase();
  const ticketStatus: SupportTicketStatus =
    rawStatus === 'resolvido'
      ? 'resolvido'
      : rawStatus === 'em_atendimento'
      ? 'em_atendimento'
      : 'aberto';

  return {
    id,
    uid: String(raw.uid || ''),
    email: String(raw.email || ''),
    nome: String(raw.nome || raw.email || 'Usuário'),
    accessMode: raw.accessMode === 'osint' ? 'osint' : 'full',
    userStatus: String(raw.userStatus || 'comum'),
    subject: String(raw.subject || 'Sem assunto'),
    message: String(raw.message || ''),
    status: ticketStatus,
    adminNote: raw.adminNote ? String(raw.adminNote) : '',
    adminReply: raw.adminReply ? String(raw.adminReply) : '',
    adminReplyBy: raw.adminReplyBy ? String(raw.adminReplyBy) : '',
    adminReplyAtMs: replyMs,
    adminReplyAtFormatted: replyFormatted,
    userReadReply: Boolean(raw.userReadReply),
    createdAtMs: ms,
    createdAtFormatted: formatted
  };
}

export const SupportModal: React.FC<SupportModalProps> = ({
  show,
  initialTab = 'compose',
  onClose,
  currentUser,
  myMessages,
  myMessagesError = null,
  onToast
}) => {
  const [activeTab, setActiveTab] = useState<SupportModalTab>(initialTab);
  const [subject, setSubject] = useState(SUBJECT_PRESETS[0]);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [formNotice, setFormNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Admin inbox state (used strictly when currentUser.isAdmin is true)
  const [messagesList, setMessagesList] = useState<SupportMessageRecord[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const markedReadIdsRef = useRef<Set<string>>(new Set());

  const isAdmin = currentUser.isAdmin;

  const applyInboxState = useCallback((parsed: SupportMessageRecord[]) => {
    setMessagesList(parsed);
    setNoteDrafts(prev => {
      const next = { ...prev };
      parsed.forEach(item => {
        if (next[item.id] === undefined) {
          next[item.id] = item.adminNote || '';
        }
      });
      return next;
    });
    setReplyDrafts(prev => {
      const next = { ...prev };
      parsed.forEach(item => {
        if (next[item.id] === undefined) {
          next[item.id] = item.adminReply || '';
        }
      });
      return next;
    });
  }, []);

  const loadSupportMessages = useCallback(
    async (forceRefresh = false) => {
      if (!isAdmin) return;

      if (!forceRefresh) {
        const cached = memGet<SupportMessageRecord[]>(SUPPORT_INBOX_CACHE_KEY);
        if (cached) {
          applyInboxState(cached);
          setInboxError(null);
          return;
        }
      }

      setLoadingInbox(true);
      setInboxError(null);
      const collectionPath = 'support_messages';

      try {
        const parsed = await withInFlight(SUPPORT_INBOX_CACHE_KEY, async () => {
          const q = query(
            collection(db, collectionPath),
            orderBy('createdAt', 'desc'),
            limit(50)
          );
          let snap;
          try {
            snap = await getDocs(q);
          } catch (err: any) {
            handleFirestoreError(err, OperationType.LIST, collectionPath);
          }

          const list: SupportMessageRecord[] = snap.docs.map(d =>
            parseSupportDoc(d.id, (d.data() || {}) as Record<string, any>)
          );
          memSet(SUPPORT_INBOX_CACHE_KEY, list, CACHE_TTL.SUPPORT_INBOX_MS);
          return list;
        });

        applyInboxState(parsed);
      } catch (err: any) {
        const msgText = String(err?.message || '').toLowerCase();
        if (msgText.includes('permission') || msgText.includes('insufficient')) {
          setInboxError(
            'Permissão negada no Firestore ao ler "support_messages". Publique as regras atualizadas de firestore.rules para liberar leitura ao status adm.'
          );
        } else {
          setInboxError('Não foi possível carregar as mensagens de suporte no momento.');
        }
      } finally {
        setLoadingInbox(false);
      }
    },
    [isAdmin, applyInboxState]
  );

  // Sync tab when modal opens
  useEffect(() => {
    if (!show) return;
    setFormNotice(null);
    setConfirmDeleteId(null);
    const resolvedTab: SupportModalTab =
      initialTab === 'inbox' && !isAdmin ? 'compose' : initialTab;
    setActiveTab(resolvedTab);
  }, [show, initialTab, isAdmin]);

  // Load admin inbox when viewing inbox tab (uses 2-min smart cache)
  useEffect(() => {
    if (!show || !isAdmin || activeTab !== 'inbox') return;
    loadSupportMessages(false);
  }, [show, isAdmin, activeTab, loadSupportMessages]);

  // Automatically mark unread admin replies as read when user opens "Respostas do ADM"
  useEffect(() => {
    if (!show || activeTab !== 'my_messages') return;
    const unread = myMessages.filter(
      m => Boolean(m.adminReply?.trim()) && !m.userReadReply && !markedReadIdsRef.current.has(m.id)
    );
    if (unread.length === 0) return;

    unread.forEach(item => {
      markedReadIdsRef.current.add(item.id);
      updateDoc(doc(db, 'support_messages', item.id), {
        userReadReply: true,
        updatedAt: serverTimestamp()
      }).catch(err => {
        markedReadIdsRef.current.delete(item.id);
        console.warn('Não foi possível marcar resposta como lida:', err);
      });
    });
  }, [show, activeTab, myMessages]);

  const filteredMessages = useMemo(() => {
    if (statusFilter === 'all') return messagesList;
    return messagesList.filter(m => m.status === statusFilter);
  }, [messagesList, statusFilter]);

  const openCount = useMemo(
    () => messagesList.filter(m => m.status === 'aberto').length,
    [messagesList]
  );

  const unreadMyRepliesCount = useMemo(
    () => myMessages.filter(m => Boolean(m.adminReply?.trim()) && !m.userReadReply).length,
    [myMessages]
  );

  const handleSubmitMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormNotice(null);

    const cleanSubject = subject.trim();
    const cleanMessage = message.trim();

    if (cleanSubject.length < 2) {
      setFormNotice({ type: 'err', text: 'Informe um assunto válido para o suporte.' });
      return;
    }
    if (cleanMessage.length < 3) {
      setFormNotice({ type: 'err', text: 'Descreva sua mensagem com pelo menos 3 caracteres.' });
      return;
    }

    setSending(true);
    const collectionPath = 'support_messages';

    try {
      const payload = {
        uid: currentUser.uid,
        email: currentUser.email.slice(0, 160),
        nome: (currentUser.nome || currentUser.email.split('@')[0] || 'Usuário').slice(0, 120),
        accessMode: currentUser.accessMode,
        userStatus: (currentUser.status || 'comum').slice(0, 40),
        subject: cleanSubject.slice(0, 140),
        message: cleanMessage.slice(0, 2000),
        status: 'aberto' as const,
        userReadReply: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };

      try {
        await addDoc(collection(db, collectionPath), payload);
      } catch (err: any) {
        handleFirestoreError(err, OperationType.CREATE, collectionPath);
      }

      setMessage('');
      setFormNotice({
        type: 'ok',
        text: 'Mensagem enviada! Quando o administrador responder, você verá o aviso no ícone de mensagem.'
      });
      clearSupportInboxCache();
      onToast?.('Mensagem enviada ao suporte.');
      if (isAdmin && activeTab === 'inbox') {
        loadSupportMessages(true);
      }
    } catch (err: any) {
      const msgText = String(err?.message || '').toLowerCase();
      if (msgText.includes('permission') || msgText.includes('insufficient')) {
        setFormNotice({
          type: 'err',
          text: 'Permissão negada no Firestore ao salvar em "support_messages". Publique as regras atualizadas de firestore.rules.'
        });
      } else {
        setFormNotice({
          type: 'err',
          text: 'Não foi possível enviar a mensagem de suporte. Verifique sua conexão e tente novamente.'
        });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSendAdminReply = async (
    item: SupportMessageRecord,
    targetStatus?: SupportTicketStatus
  ) => {
    if (!isAdmin) return;
    const cleanReply = (replyDrafts[item.id] ?? '').trim();
    if (cleanReply.length < 2) {
      onToast?.('Digite uma resposta para o usuário antes de enviar.');
      return;
    }

    setBusyDocId(item.id);
    const docPath = `support_messages/${item.id}`;
    const nextStatus: SupportTicketStatus =
      targetStatus || (item.status === 'aberto' ? 'em_atendimento' : item.status);
    const responderLabel = (currentUser.nome || currentUser.email || 'Administrador').slice(0, 160);

    try {
      const updatePayload: Record<string, any> = {
        adminReply: cleanReply.slice(0, 2000),
        adminReplyBy: responderLabel,
        adminReplyAt: serverTimestamp(),
        userReadReply: false,
        status: nextStatus,
        updatedAt: serverTimestamp()
      };

      const noteValue = noteDrafts[item.id];
      if (noteValue !== undefined) {
        updatePayload.adminNote = noteValue.trim().slice(0, 1000);
      }

      try {
        await updateDoc(doc(db, 'support_messages', item.id), updatePayload);
      } catch (err: any) {
        handleFirestoreError(err, OperationType.UPDATE, docPath);
      }

      const nowFormatted = new Date().toLocaleString('pt-BR');
      setMessagesList(prev => {
        const next = prev.map(m =>
          m.id === item.id
            ? {
                ...m,
                adminReply: cleanReply.slice(0, 2000),
                adminReplyBy: responderLabel,
                adminReplyAtMs: Date.now(),
                adminReplyAtFormatted: nowFormatted,
                userReadReply: false,
                status: nextStatus,
                adminNote: noteValue !== undefined ? noteValue.trim() : m.adminNote
              }
            : m
        );
        memSet(SUPPORT_INBOX_CACHE_KEY, next, CACHE_TTL.SUPPORT_INBOX_MS);
        return next;
      });
      onToast?.('Resposta enviada ao usuário.');
    } catch {
      onToast?.('Não foi possível enviar a resposta ao usuário.');
    } finally {
      setBusyDocId(null);
    }
  };

  const handleUpdateTicket = async (
    itemId: string,
    nextStatus: SupportTicketStatus,
    adminNote?: string
  ) => {
    if (!isAdmin) return;
    setBusyDocId(itemId);
    const docPath = `support_messages/${itemId}`;

    try {
      const updatePayload: Record<string, any> = {
        status: nextStatus,
        updatedAt: serverTimestamp()
      };
      if (adminNote !== undefined) {
        updatePayload.adminNote = adminNote.trim().slice(0, 1000);
      }

      try {
        await updateDoc(doc(db, 'support_messages', itemId), updatePayload);
      } catch (err: any) {
        handleFirestoreError(err, OperationType.UPDATE, docPath);
      }

      setMessagesList(prev => {
        const next = prev.map(m =>
          m.id === itemId
            ? {
                ...m,
                status: nextStatus,
                adminNote: adminNote !== undefined ? adminNote.trim() : m.adminNote
              }
            : m
        );
        memSet(SUPPORT_INBOX_CACHE_KEY, next, CACHE_TTL.SUPPORT_INBOX_MS);
        return next;
      });
      onToast?.(`Chamado atualizado para "${STATUS_META[nextStatus].label}".`);
    } catch {
      onToast?.('Não foi possível atualizar o status do chamado.');
    } finally {
      setBusyDocId(null);
    }
  };

  const handleDeleteTicket = async (itemId: string) => {
    if (!isAdmin) return;
    setBusyDocId(itemId);
    const docPath = `support_messages/${itemId}`;

    try {
      try {
        await deleteDoc(doc(db, 'support_messages', itemId));
      } catch (err: any) {
        handleFirestoreError(err, OperationType.DELETE, docPath);
      }
      setMessagesList(prev => {
        const next = prev.filter(m => m.id !== itemId);
        memSet(SUPPORT_INBOX_CACHE_KEY, next, CACHE_TTL.SUPPORT_INBOX_MS);
        return next;
      });
      setConfirmDeleteId(null);
      onToast?.('Mensagem de suporte removida.');
    } catch {
      onToast?.('Não foi possível excluir a mensagem.');
    } finally {
      setBusyDocId(null);
    }
  };

  const loginModeLabel =
    currentUser.accessMode === 'osint'
      ? 'Acesso OSINT'
      : isAdmin
      ? `Administrador (${currentUser.status})`
      : `Sistema (${currentUser.status || 'comum'})`;

  if (!show) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 print:hidden"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <LifeBuoy className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                Suporte ao Sistema
              </h2>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {currentUser.email} <span aria-hidden="true">·</span> {loginModeLabel}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar suporte"
            title="Fechar"
            className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600 inline-flex items-center justify-center transition shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('compose')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'compose'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-600/20'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
            }`}
          >
            <Send className="w-3.5 h-3.5" />
            Enviar Mensagem
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('my_messages')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'my_messages'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-600/20'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Respostas do ADM</span>
            {unreadMyRepliesCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded bg-emerald-500 text-white text-[10px] font-black tabular-nums">
                {unreadMyRepliesCount}
              </span>
            )}
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('inbox')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'inbox'
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-600/20'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
              }`}
            >
              <Inbox className="w-3.5 h-3.5" />
              <span>Recebidas (ADM)</span>
              {openCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded bg-amber-500 text-white text-[10px] font-black tabular-nums">
                  {openCount}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === 'compose' && (
            <form onSubmit={handleSubmitMessage} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  Assunto
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {SUBJECT_PRESETS.map(preset => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setSubject(preset)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                        subject === preset
                          ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={subject}
                  maxLength={140}
                  onChange={e => setSubject(e.target.value)}
                  placeholder="Digite o assunto da sua solicitação"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Mensagem para o Suporte
                  </label>
                  <span className="text-[11px] text-slate-400 tabular-nums font-mono">
                    {message.length}/2000
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={message}
                  maxLength={2000}
                  onChange={e => setMessage(e.target.value)}
                  placeholder="Descreva sua dúvida, problema encontrado ou solicitação..."
                  className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition resize-y min-h-[120px]"
                />
              </div>

              {formNotice && (
                <div
                  className={`p-3 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                    formNotice.type === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                      : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  {formNotice.type === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span>{formNotice.text}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={sending}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-sm shadow-blue-600/20 inline-flex items-center gap-2 transition cursor-pointer"
                >
                  {sending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Enviando...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      Enviar Mensagem
                    </>
                  )}
                </button>
              </div>
            </form>
          )}

          {activeTab === 'my_messages' && (
            <div className="space-y-3">
              {myMessagesError && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 font-medium flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{myMessagesError}</span>
                </div>
              )}

              {myMessages.length === 0 ? (
                <div className="py-10 px-4 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl space-y-2.5">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Você ainda não enviou nenhuma mensagem para o suporte.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('compose')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Enviar primeira mensagem
                  </button>
                </div>
              ) : (
                myMessages.map(item => {
                  const meta = STATUS_META[item.status];
                  const hasReply = Boolean(item.adminReply?.trim());

                  return (
                    <div
                      key={item.id}
                      className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 dark:text-white">
                            {item.subject}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                            Enviada em {item.createdAtFormatted}
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold shrink-0 ${meta.badgeCls}`}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      </div>

                      <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200/80 dark:border-slate-800">
                        {item.message}
                      </div>

                      {hasReply ? (
                        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/70 dark:bg-emerald-950/30 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                              <ShieldCheck className="w-3.5 h-3.5" />
                              Resposta do Administrador
                            </span>
                            {item.adminReplyAtFormatted && (
                              <span className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 font-mono tabular-nums">
                                {item.adminReplyAtFormatted}
                              </span>
                            )}
                          </div>
                          <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
                            {item.adminReply}
                          </p>
                          {item.adminReplyBy && (
                            <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 font-medium">
                              Respondido por: {item.adminReplyBy}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="px-3 py-2 rounded-lg bg-slate-100/80 dark:bg-slate-800/70 text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          Aguardando resposta do administrador.
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'inbox' && isAdmin && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80">
                  {(
                    [
                      { id: 'all', label: 'Todas' },
                      { id: 'aberto', label: 'Abertas' },
                      { id: 'em_atendimento', label: 'Em atendimento' },
                      { id: 'resolvido', label: 'Resolvidas' }
                    ] as Array<{ id: StatusFilter; label: string }>
                  ).map(f => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap shrink-0 cursor-pointer ${
                        statusFilter === f.id
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => loadSupportMessages(true)}
                  disabled={loadingInbox}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400 transition cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingInbox ? 'animate-spin' : ''}`} />
                  Atualizar
                </button>
              </div>

              {inboxError && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 font-medium flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{inboxError}</span>
                </div>
              )}

              {loadingInbox && messagesList.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 flex flex-col items-center gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                  <span>Carregando mensagens da coleção support_messages...</span>
                </div>
              ) : filteredMessages.length === 0 ? (
                <div className="py-10 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl text-xs text-slate-500 dark:text-slate-400">
                  Nenhuma mensagem de suporte encontrada neste filtro.
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMessages.map(item => {
                    const meta = STATUS_META[item.status];
                    const isBusy = busyDocId === item.id;
                    const noteDraft = noteDrafts[item.id] ?? item.adminNote ?? '';
                    const replyDraft = replyDrafts[item.id] ?? item.adminReply ?? '';
                    const isConfirmingDel = confirmDeleteId === item.id;

                    return (
                      <div
                        key={item.id}
                        className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-sm font-bold text-slate-900 dark:text-white">
                              {item.subject}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-slate-700 dark:text-slate-200">
                                {item.nome}
                              </span>
                              <span>({item.email})</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {item.accessMode === 'osint'
                                  ? 'Modo OSINT'
                                  : `Sistema (${item.userStatus})`}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{item.createdAtFormatted}</span>
                            </div>
                          </div>

                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold shrink-0 ${meta.badgeCls}`}
                          >
                            {meta.icon}
                            {meta.label}
                          </span>
                        </div>

                        <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200/80 dark:border-slate-800">
                          {item.message}
                        </div>

                        {/* Responder ao Usuário (visível no painel do usuário) */}
                        <div className="p-3 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/20 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="text-[11px] font-extrabold uppercase tracking-wide text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5">
                              <Reply className="w-3.5 h-3.5" />
                              Resposta ao Usuário
                            </label>
                            {item.adminReplyAtFormatted && (
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                Última resposta: {item.adminReplyAtFormatted}
                              </span>
                            )}
                          </div>
                          <textarea
                            rows={2}
                            value={replyDraft}
                            maxLength={2000}
                            onChange={e =>
                              setReplyDrafts(prev => ({ ...prev, [item.id]: e.target.value }))
                            }
                            placeholder="Escreva a resposta que será exibida na tela do usuário..."
                            className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 resize-y min-h-[68px]"
                          />
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSendAdminReply(item)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              <Send className="w-3 h-3" />
                              {item.adminReply ? 'Atualizar Resposta' : 'Enviar Resposta'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSendAdminReply(item, 'resolvido')}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Responder e Resolver
                            </button>
                          </div>
                        </div>

                        {/* Internal admin note & status actions */}
                        <div className="space-y-2 pt-1">
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={noteDraft}
                              maxLength={1000}
                              onChange={e =>
                                setNoteDrafts(prev => ({ ...prev, [item.id]: e.target.value }))
                              }
                              placeholder="Observação interna do administrador (opcional)"
                              className="flex-1 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateTicket(item.id, item.status, noteDraft)}
                              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-blue-400 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              Salvar nota
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.status !== 'em_atendimento' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleUpdateTicket(item.id, 'em_atendimento', noteDraft)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100 transition cursor-pointer disabled:opacity-50"
                                >
                                  Em atendimento
                                </button>
                              )}
                              {item.status !== 'resolvido' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleUpdateTicket(item.id, 'resolvido', noteDraft)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition cursor-pointer disabled:opacity-50"
                                >
                                  Marcar Resolvido
                                </button>
                              )}
                              {item.status === 'resolvido' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateTicket(item.id, 'aberto', noteDraft)}
                                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 transition cursor-pointer disabled:opacity-50"
                                >
                                  Reabrir
                                </button>
                              )}
                            </div>

                            {!isConfirmingDel ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteId(item.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Excluir
                              </button>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteTicket(item.id)}
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-600 text-white hover:bg-rose-700 transition cursor-pointer"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400 cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
