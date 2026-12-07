import React from 'react';
import { Search, ShieldAlert, FileText, Sun, Moon } from 'lucide-react';

export type MainNavTab = 'search' | 'osint' | 'identificacao';

interface HeaderProps {
  userEmail: string;
  activeTab: MainNavTab;
  onTabChange: (tab: MainNavTab) => void;
  onOpenRecordModal: () => void;
  onLogout: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  userEmail,
  activeTab,
  onTabChange,
  onOpenRecordModal,
  onLogout,
  theme,
  onToggleTheme
}) => {
  const isDark = theme === 'dark';

  return (
    <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 transition-colors print:hidden">
      <div className="w-full max-w-7xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
        {/* Brand & Subtitle */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center font-black text-xs sm:text-sm shadow-md shadow-blue-500/20 shrink-0">
            SF
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-black tracking-tight text-slate-900 dark:text-slate-100 leading-tight truncate max-w-[115px] sm:max-w-[220px]">
              Busca de Produtos e Clientes
            </div>
            <div className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate max-w-[115px] sm:max-w-[200px]">
              {userEmail}
            </div>
          </div>
        </div>

        {/* Center Nav Modules */}
        <nav className="hidden lg:flex items-center gap-1 bg-slate-100 dark:bg-slate-800/90 p-1 rounded-xl border border-slate-200/80 dark:border-slate-700/80 shrink-0">
          <button
            type="button"
            onClick={() => onTabChange('search')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'search'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Pesquisa & Cadastros
          </button>

          <button
            type="button"
            onClick={() => onTabChange('osint')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'osint'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Inteligência Cadastral (OSINT)
          </button>
        </nav>

        {/* Right Action Buttons */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            id="themeToggleBtn"
            type="button"
            onClick={onToggleTheme}
            title={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            aria-label={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            className="h-8 w-8 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-blue-200 dark:hover:border-slate-600 transition shrink-0 cursor-pointer"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            id="identificacaoBtn"
            type="button"
            onClick={() => onTabChange('identificacao')}
            className={`h-8 sm:h-9 px-2 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold inline-flex items-center gap-1 sm:gap-1.5 whitespace-nowrap shrink-0 border transition cursor-pointer ${
              activeTab === 'identificacao'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-500/20'
                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-blue-300 dark:hover:border-slate-600 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>Identificação</span>
          </button>

          <button
            id="newRecordBtn"
            className="new-record whitespace-nowrap shrink-0"
            onClick={onOpenRecordModal}
            type="button"
          >
            ＋ Cadastro
          </button>
          <button id="logoutBtn" className="logout whitespace-nowrap shrink-0" onClick={onLogout} type="button">
            Sair
          </button>
        </div>
      </div>

      {/* Mobile / Tablet Nav Bar */}
      <div className="lg:hidden flex border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/95 px-3 py-1.5 justify-around text-xs font-bold">
        <button
          type="button"
          onClick={() => onTabChange('search')}
          className={`py-1 px-2 rounded-lg flex items-center gap-1 whitespace-nowrap shrink-0 ${
            activeTab === 'search'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Search className="w-3.5 h-3.5" />
          Pesquisa
        </button>
        <button
          type="button"
          onClick={() => onTabChange('osint')}
          className={`py-1 px-2 rounded-lg flex items-center gap-1 whitespace-nowrap shrink-0 ${
            activeTab === 'osint'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          OSINT
        </button>
        <button
          type="button"
          onClick={() => onTabChange('identificacao')}
          className={`py-1 px-2 rounded-lg flex items-center gap-1 whitespace-nowrap shrink-0 ${
            activeTab === 'identificacao'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          Identificação
        </button>
      </div>
    </header>
  );
};

