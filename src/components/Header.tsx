import React from 'react';
import { ShieldCheck, FileText, Sun, Moon, LifeBuoy, MessageSquare, ClipboardList, Plus, Route } from 'lucide-react';
import { UserAccessMode } from '../types';

export type MainNavTab = 'search' | 'osint' | 'identificacao' | 'controle_pedidos' | 'rotas';

interface HeaderProps {
  userEmail: string;
  accessMode?: UserAccessMode;
  isAdmin?: boolean;
  unreadSupportRepliesCount?: number;
  adminOpenTicketsCount?: number;
  activeRouteStopsCount?: number;
  activeTab: MainNavTab;
  onTabChange: (tab: MainNavTab) => void;
  onOpenRecordModal: () => void;
  onOpenSupport: () => void;
  onOpenSupportMessages: () => void;
  onLogout: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  userEmail,
  accessMode = 'full',
  isAdmin = false,
  unreadSupportRepliesCount = 0,
  adminOpenTicketsCount = 0,
  activeRouteStopsCount = 0,
  activeTab,
  onTabChange,
  onOpenRecordModal,
  onOpenSupport,
  onOpenSupportMessages,
  onLogout,
  theme,
  onToggleTheme
}) => {
  const isDark = theme === 'dark';
  const isOsintOnly = accessMode === 'osint';
  const iconBtnBase =
    'relative h-8 w-8 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-lg border transition shrink-0 cursor-pointer';
  const iconBtnInactive =
    'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-blue-300 dark:hover:border-slate-600 hover:text-blue-600 dark:hover:text-blue-400';
  const iconBtnActive =
    'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-500/20';

  return (
    <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 transition-colors print:hidden">
      <div className="w-full max-w-7xl mx-auto px-2.5 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
        {/* Brand & Subtitle */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            id="sfHomeBtn"
            type="button"
            onClick={() => onTabChange(isOsintOnly ? 'osint' : 'search')}
            title={isOsintOnly ? 'Inteligência Cadastral (OSINT)' : 'Voltar para Pesquisa'}
            aria-label={isOsintOnly ? 'Inteligência Cadastral (OSINT)' : 'Voltar para Pesquisa'}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white flex items-center justify-center font-black text-xs sm:text-sm shadow-md shadow-blue-500/20 shrink-0 transition cursor-pointer"
          >
            SF
          </button>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-black tracking-tight text-slate-900 dark:text-slate-100 leading-tight truncate max-w-[120px] sm:max-w-[280px]">
              {isOsintOnly ? 'Inteligência Cadastral (OSINT)' : 'Busca de Produtos e Clientes'}
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate max-w-[90px] sm:max-w-[200px]">
                {userEmail}
              </span>
              {isOsintOnly && (
                <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800 text-[9px] font-black uppercase tracking-wider shrink-0">
                  Somente OSINT
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right Action Buttons */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            id="themeToggleBtn"
            type="button"
            onClick={onToggleTheme}
            title={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            aria-label={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            className={`${iconBtnBase} bg-white dark:bg-slate-800 text-slate-600 dark:text-amber-400 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-blue-300 dark:hover:border-slate-600`}
          >
            {isDark ? <Sun className="w-4 h-4 shrink-0" /> : <Moon className="w-4 h-4 shrink-0" />}
          </button>

          <button
            id="osintBtn"
            type="button"
            onClick={() => onTabChange(isOsintOnly ? 'osint' : activeTab === 'osint' ? 'search' : 'osint')}
            title="Inteligência Cadastral (OSINT)"
            aria-label="Inteligência Cadastral (OSINT)"
            className={`${iconBtnBase} ${activeTab === 'osint' || isOsintOnly ? iconBtnActive : iconBtnInactive}`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
          </button>

          {!isOsintOnly && (
            <>
              {isAdmin && (
                <button
                  id="controlePedidosBtn"
                  type="button"
                  onClick={() =>
                    onTabChange(activeTab === 'controle_pedidos' ? 'search' : 'controle_pedidos')
                  }
                  title="Controle de Pedidos (Planilha 60 linhas — ADM)"
                  aria-label="Controle de Pedidos"
                  className={`${iconBtnBase} ${activeTab === 'controle_pedidos' ? iconBtnActive : iconBtnInactive}`}
                >
                  <ClipboardList className="w-4 h-4 shrink-0" />
                </button>
              )}

              <button
                id="rotasBtn"
                type="button"
                onClick={() => onTabChange(activeTab === 'rotas' ? 'search' : 'rotas')}
                title={
                  activeRouteStopsCount > 0
                    ? `Rotas de Entrega (${activeRouteStopsCount} parada(s) na rota ativa)`
                    : 'Rotas de Entrega e Romaneio'
                }
                aria-label="Rotas de Entrega"
                className={`${iconBtnBase} ${activeTab === 'rotas' ? iconBtnActive : iconBtnInactive}`}
              >
                <Route className="w-4 h-4 shrink-0" />
                {activeRouteStopsCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-md bg-blue-600 border border-white dark:border-slate-900 text-white text-[10px] font-black tabular-nums flex items-center justify-center shadow-sm">
                    {activeRouteStopsCount > 99 ? '99+' : activeRouteStopsCount}
                  </span>
                )}
              </button>

              <button
                id="identificacaoBtn"
                type="button"
                onClick={() => onTabChange(activeTab === 'identificacao' ? 'search' : 'identificacao')}
                title="Identificação"
                aria-label="Identificação"
                className={`${iconBtnBase} ${activeTab === 'identificacao' ? iconBtnActive : iconBtnInactive}`}
              >
                <FileText className="w-4 h-4 shrink-0" />
              </button>

              <button
                id="newRecordBtn"
                type="button"
                onClick={onOpenRecordModal}
                title="Novo Cadastro"
                aria-label="Novo Cadastro"
                className={`${iconBtnBase} bg-blue-600 hover:bg-blue-700 text-white border-blue-600 shadow-sm shadow-blue-500/20 active:scale-95`}
              >
                <Plus className="w-4 h-4 shrink-0 stroke-[2.5]" />
              </button>
            </>
          )}

          <button
            id="supportMessagesBtn"
            type="button"
            onClick={onOpenSupportMessages}
            title={
              unreadSupportRepliesCount > 0
                ? `${unreadSupportRepliesCount} resposta(s) do suporte ADM`
                : 'Mensagens e respostas do suporte'
            }
            aria-label="Mensagens do suporte"
            className={`${iconBtnBase} ${
              unreadSupportRepliesCount > 0
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                : iconBtnInactive
            }`}
          >
            <MessageSquare className="w-4 h-4 shrink-0" />
            {unreadSupportRepliesCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-md bg-emerald-600 text-white text-[10px] font-black tabular-nums flex items-center justify-center shadow-sm">
                {unreadSupportRepliesCount > 9 ? '9+' : unreadSupportRepliesCount}
              </span>
            )}
          </button>

          <button
            id="supportBtn"
            type="button"
            onClick={onOpenSupport}
            title={isAdmin ? 'Suporte e mensagens recebidas (ADM)' : 'Enviar mensagem ao suporte'}
            aria-label="Suporte"
            className={`${iconBtnBase} ${iconBtnInactive}`}
          >
            <LifeBuoy className="w-4 h-4 shrink-0" />
            {isAdmin && adminOpenTicketsCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-md bg-amber-500 text-white text-[10px] font-black tabular-nums flex items-center justify-center shadow-sm">
                {adminOpenTicketsCount > 9 ? '9+' : adminOpenTicketsCount}
              </span>
            )}
          </button>

          <button id="logoutBtn" className="logout whitespace-nowrap shrink-0" onClick={onLogout} type="button">
            Sair
          </button>
        </div>
      </div>
    </header>
  );
};

