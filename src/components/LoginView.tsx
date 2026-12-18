import React, { useState, useEffect } from 'react';
import {
  Sun,
  Moon,
  ShieldCheck,
  Lock,
  Mail,
  User,
  Building2,
  Eye,
  EyeOff,
  ArrowRight,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  ClipboardList
} from 'lucide-react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import { initializeApp, deleteApp } from 'firebase/app';
import { auth, db, firebaseConfig } from '../firebase';
import { UserAccessMode } from '../types';
import { buildUserFolderId } from '../utils/searchEngine';
import {
  CACHE_TTL,
  EMAIL_LOOKUP_CACHE_PREFIX,
  memGet,
  memSet
} from '../utils/smartCache';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updatePassword,
  updateProfile,
  signOut,
  verifyPasswordResetCode,
  confirmPasswordReset
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  limit,
  getDocs
} from 'firebase/firestore';

function withTimeout<T>(promise: Promise<T>, ms = 6000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TIMEOUT')), ms);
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

interface LoginViewProps {
  onLoginSuccess: (user: {
    uid: string;
    email: string;
    accessMode?: UserAccessMode;
    displayName?: string | null;
  }) => Promise<void> | void;
  showAppLoader: (title: string, text: string) => void;
  hideAppLoader: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  externalError?: string | null;
  onClearExternalError?: () => void;
  onOpenPublicPedidos?: () => void;
}

type AuthMode = 'login' | 'signup' | 'signupOsint' | 'recover' | 'oobReset';
type RecoverStep = 'verify' | 'options';
type RecoverAction = 'change' | 'email';

const OWNER_EMAIL = 'juniorfran777@gmail.com';

const fieldWrapperClass =
  'group relative flex items-center h-10 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/75 dark:bg-slate-800/60 focus-within:bg-white dark:focus-within:bg-slate-800 focus-within:border-blue-500 dark:focus-within:border-blue-400 focus-within:ring-3 focus-within:ring-blue-500/12 transition-all duration-150';

const inputClass =
  'w-full h-full bg-transparent text-[13px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none pl-9 pr-3';

const passwordInputClass =
  'w-full h-full bg-transparent text-[13px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none pl-9 pr-9';

const primaryBtnClass =
  'group relative w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.985] disabled:opacity-65 disabled:cursor-wait text-white text-xs font-semibold tracking-wide shadow-[0_6px_18px_-4px_rgba(37,99,235,0.45)] hover:shadow-[0_10px_24px_-4px_rgba(37,99,235,0.55)] transition-all duration-150 flex items-center justify-center gap-2 overflow-hidden cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900';

export const LoginView: React.FC<LoginViewProps> = ({
  onLoginSuccess,
  showAppLoader,
  hideAppLoader,
  theme,
  onToggleTheme,
  externalError,
  onClearExternalError,
  onOpenPublicPedidos
}) => {
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmOsintPassword, setConfirmOsintPassword] = useState('');
  const [signupName, setSignupName] = useState('');
  const [signupCompany, setSignupCompany] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [createdOsintAccount, setCreatedOsintAccount] = useState<{
    email: string;
    nome: string;
    uid: string;
  } | null>(null);

  // Recovery & Password Change states
  const [recoverEmail, setRecoverEmail] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [recoverStep, setRecoverStep] = useState<RecoverStep>('verify');
  const [recoverAction, setRecoverAction] = useState<RecoverAction>('change');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [oobCode, setOobCode] = useState('');

  // Detect Firebase password reset link (?mode=resetPassword&oobCode=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const code = params.get('oobCode');

    if (mode === 'resetPassword' && code) {
      setLoading(true);
      verifyPasswordResetCode(auth, code)
        .then(resetEmail => {
          setOobCode(code);
          setVerifiedEmail(resetEmail);
          setAuthMode('oobReset');
          setErrorMessage(null);
          setSuccessMessage('Link validado! Defina sua nova senha.');
        })
        .catch(() => {
          setErrorMessage('Link expirado ou inválido. Solicite um novo.');
        })
        .finally(() => {
          setLoading(false);
        });
    }
  }, []);

  const resetMessages = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    onClearExternalError?.();
  };

  const openRecoverMode = () => {
    resetMessages();
    setCreatedOsintAccount(null);
    setRecoverEmail(email.trim());
    setVerifiedEmail('');
    setRecoverStep('verify');
    setRecoverAction('change');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setShowPassword(false);
    setAuthMode('recover');
  };

  const openOsintSignupMode = () => {
    resetMessages();
    setCreatedOsintAccount(null);
    setPassword('');
    setConfirmOsintPassword('');
    setShowPassword(false);
    setSignupCompany('osint');
    setAuthMode('signupOsint');
  };

  const backToLogin = (prefillEmail?: string) => {
    setErrorMessage(null);
    onClearExternalError?.();
    setCreatedOsintAccount(null);
    if (prefillEmail) setEmail(prefillEmail);
    setPassword('');
    setConfirmOsintPassword('');
    setShowPassword(false);
    setAuthMode('login');
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    resetMessages();

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMessage('Preencha e-mail e senha.');
      return;
    }

    if (password.length < 6) {
      setErrorMessage('A senha precisa ter pelo menos 6 caracteres.');
      return;
    }

    const isRegularSignup = authMode === 'signup';
    const isOsintSignup = authMode === 'signupOsint';
    const isAnySignup = isRegularSignup || isOsintSignup;

    setLoading(true);
    showAppLoader(
      isOsintSignup
        ? 'Criando login OSINT'
        : isRegularSignup
        ? 'Criando conta'
        : 'Entrando no sistema',
      isOsintSignup
        ? 'Configurando acesso OSINT...'
        : isRegularSignup
        ? 'Registrando seu acesso...'
        : 'Validando credenciais...'
    );

    let tempApp: ReturnType<typeof initializeApp> | null = null;
    try {
      if (isAnySignup) {
        const nome = signupName.trim();
        const empresa = isOsintSignup ? 'osint' : signupCompany.trim();
        if (!nome || !empresa) {
          throw { code: 'validation', message: 'Informe seu nome e empresa ou setor.' };
        }

        if (isOsintSignup) {
          if (cleanEmail.toLowerCase() === OWNER_EMAIL) {
            throw {
              code: 'validation',
              message: 'Este e-mail pertence ao administrador principal.'
            };
          }
          if (confirmOsintPassword && confirmOsintPassword !== password) {
            throw { code: 'validation', message: 'As senhas não conferem.' };
          }
        }

        // Isolated Firebase app ensures Firestore user profile is persisted before primary auth listener reacts
        tempApp = initializeApp(firebaseConfig, `signup-${Date.now()}`);
        const tempAuth = getAuth(tempApp);
        let tempDb;
        try {
          tempDb = initializeFirestore(tempApp, {
            experimentalAutoDetectLongPolling: true
          });
        } catch {
          tempDb = getFirestore(tempApp);
        }

        const cred = await createUserWithEmailAndPassword(tempAuth, cleanEmail, password);
        const userUid = cred.user.uid;
        const isOwner = cleanEmail.toLowerCase() === OWNER_EMAIL;
        const status = isOwner ? 'adm' : 'bloqueado';
        const userFolderId = buildUserFolderId(nome, cleanEmail);

        try {
          await withTimeout(
            updateProfile(cred.user, {
              displayName: nome
            }),
            4000
          );
        } catch {
          // non-fatal if displayName update fails
        }

        await withTimeout(cred.user.getIdToken(true), 4000).catch(() => null);

        const canonicalPayload = {
          uid: userUid,
          email: cleanEmail.toLowerCase(),
          nome,
          empresa,
          status,
          grupo: isOsintSignup ? 'osint' : '',
          googleAccessToken: null,
          tokenSavedAt: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        };

        const extendedPayload = {
          ...canonicalPayload,
          tipoConta: isOsintSignup ? 'osint' : isOwner ? 'adm' : 'comum',
          osintOnly: isOsintSignup,
          accessMode: isOsintSignup ? 'osint' : 'full'
        };

        let profileSaved = false;
        let lastDbError: any = null;

        try {
          await withTimeout(
            setDoc(doc(tempDb, 'users', userUid), extendedPayload, { merge: true }),
            10000
          );
          profileSaved = true;
        } catch (extErr) {
          lastDbError = extErr;
          try {
            await withTimeout(
              setDoc(doc(tempDb, 'users', userUid), canonicalPayload, { merge: true }),
              10000
            );
            profileSaved = true;
          } catch (canonErr) {
            lastDbError = canonErr;
            try {
              await withTimeout(
                setDoc(doc(tempDb, 'users', userFolderId), extendedPayload, { merge: true }),
                8000
              );
              profileSaved = true;
            } catch (folderErr) {
              lastDbError = folderErr;
            }
          }
        }

        await signOut(tempAuth).catch(() => null);

        if (!profileSaved) {
          const errCode = String(lastDbError?.code || lastDbError?.message || 'erro desconhecido');
          throw {
            code: 'validation',
            message: `Conta criada (${userUid}), mas falha ao gravar perfil: ${errCode}.`
          };
        }

        if (isOsintSignup) {
          setCreatedOsintAccount({
            email: cleanEmail,
            nome,
            uid: userUid
          });
          setSuccessMessage('Solicitação OSINT enviada. Aguarde a liberação do administrador.');
          hideAppLoader();
        } else if (isOwner) {
          const mainCred = await signInWithEmailAndPassword(auth, cleanEmail, password);
          await onLoginSuccess({
            uid: mainCred.user.uid,
            email: mainCred.user.email || cleanEmail,
            accessMode: 'full',
            displayName: mainCred.user.displayName
          });
        } else {
          setSuccessMessage('Cadastro concluído! Aguarde a liberação do administrador.');
          setPassword('');
          setAuthMode('login');
          hideAppLoader();
        }
      } else {
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        await onLoginSuccess({
          uid: cred.user.uid,
          email: cred.user.email || cleanEmail,
          displayName: cred.user.displayName
        });
      }
    } catch (e: any) {
      let m = e?.message || 'Falha na autenticação.';
      if (e?.code === 'validation') m = e.message;
      else if (e?.code === 'auth/email-already-in-use') m = 'Este e-mail já está em uso.';
      else if (e?.code === 'auth/invalid-email') m = 'E-mail inválido.';
      else if (e?.code === 'auth/weak-password') m = 'A senha precisa ter pelo menos 6 caracteres.';
      else if (e?.code === 'auth/user-disabled') m = 'Conta desativada pelo administrador.';
      else if (e?.code === 'auth/too-many-requests') {
        m = 'Muitas tentativas. Aguarde alguns minutos.';
      } else if (e?.code === 'auth/network-request-failed') {
        m = 'Falha de conexão. Verifique sua internet.';
      } else if (
        ['auth/wrong-password', 'auth/user-not-found', 'auth/invalid-credential'].includes(e?.code)
      ) {
        m = 'E-mail ou senha incorretos.';
      }
      setErrorMessage(m);
      hideAppLoader();
    } finally {
      if (tempApp) {
        try {
          await deleteApp(tempApp);
        } catch {
          // ignore cleanup errors
        }
      }
      setLoading(false);
    }
  };

  const handleVerifyEmailInDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    const cleanEmail = recoverEmail.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Informe um e-mail válido.');
      return;
    }

    setLoading(true);
    showAppLoader('Verificando cadastro', 'Consultando e-mail...');

    try {
      const normalized = cleanEmail.toLowerCase();
      const emailCacheKey = `${EMAIL_LOOKUP_CACHE_PREFIX}${normalized}`;
      const cachedLookup = memGet<{ found: boolean; matchedEmail: string }>(emailCacheKey);

      let found = false;
      let matchedEmail = cleanEmail;

      if (cachedLookup) {
        found = cachedLookup.found;
        matchedEmail = cachedLookup.matchedEmail;
      } else {
        const usersRef = collection(db, 'users');
        const snapExact = await withTimeout(
          getDocs(query(usersRef, where('email', '==', cleanEmail), limit(1))),
          6000
        );

        found = !snapExact.empty;

        if (found) {
          matchedEmail = String(snapExact.docs[0].data()?.email || cleanEmail);
        } else if (cleanEmail !== normalized) {
          const snapLower = await withTimeout(
            getDocs(query(usersRef, where('email', '==', normalized), limit(1))),
            6000
          );
          if (!snapLower.empty) {
            found = true;
            matchedEmail = String(snapLower.docs[0].data()?.email || normalized);
          }
        }

        if (!found && normalized === OWNER_EMAIL) {
          found = true;
          matchedEmail = OWNER_EMAIL;
        }

        memSet(emailCacheKey, { found, matchedEmail }, CACHE_TTL.EMAIL_LOOKUP_MS);
      }

      if (!found) {
        setErrorMessage('E-mail não encontrado. Confira o endereço ou crie uma conta.');
        return;
      }

      setVerifiedEmail(matchedEmail);
      setRecoverStep('options');
      setSuccessMessage('E-mail confirmado. Escolha uma opção abaixo.');
    } catch (err: any) {
      if (err?.code === 'permission-denied' || err?.message === 'TIMEOUT') {
        setVerifiedEmail(cleanEmail);
        setRecoverStep('options');
        setSuccessMessage('Escolha como deseja redefinir sua senha.');
      } else {
        setErrorMessage('Não foi possível verificar agora. Tente novamente.');
      }
    } finally {
      setLoading(false);
      hideAppLoader();
    }
  };

  const handleDirectPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    if (!currentPassword) {
      setErrorMessage('Informe sua senha atual.');
      return;
    }
    if (newPassword.length < 6) {
      setErrorMessage('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('As senhas não conferem.');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMessage('A nova senha deve ser diferente da atual.');
      return;
    }

    setLoading(true);
    showAppLoader('Atualizando senha', 'Salvando sua nova senha...');

    let tempApp: ReturnType<typeof initializeApp> | null = null;
    try {
      tempApp = initializeApp(firebaseConfig, `pwd-change-${Date.now()}`);
      const tempAuth = getAuth(tempApp);

      const cred = await signInWithEmailAndPassword(tempAuth, verifiedEmail, currentPassword);
      await updatePassword(cred.user, newPassword);
      await signOut(tempAuth);

      setSuccessMessage('Senha alterada com sucesso!');
      backToLogin(verifiedEmail);
    } catch (err: any) {
      let msg = 'Não foi possível alterar a senha.';
      if (['auth/wrong-password', 'auth/invalid-credential'].includes(err?.code)) {
        msg = 'Senha atual incorreta.';
      } else if (err?.code === 'auth/user-not-found') {
        msg = 'Usuário não encontrado.';
      } else if (err?.code === 'auth/weak-password') {
        msg = 'Senha fraca. Use pelo menos 6 caracteres.';
      } else if (err?.code === 'auth/too-many-requests') {
        msg = 'Muitas tentativas. Aguarde alguns minutos.';
      }
      setErrorMessage(msg);
    } finally {
      if (tempApp) {
        try {
          await deleteApp(tempApp);
        } catch {
          // ignore cleanup errors
        }
      }
      setLoading(false);
      hideAppLoader();
    }
  };

  const handleSendResetEmail = async () => {
    resetMessages();
    setLoading(true);
    showAppLoader('Enviando e-mail', 'Enviando link de redefinição...');

    try {
      await sendPasswordResetEmail(auth, verifiedEmail);
      setSuccessMessage(`Link enviado para ${verifiedEmail}. Verifique sua caixa de entrada.`);
    } catch (err: any) {
      let msg = 'Erro ao enviar e-mail de recuperação.';
      if (err?.code === 'auth/user-not-found') {
        msg = 'E-mail sem acesso ativo.';
      } else if (err?.code === 'auth/invalid-email') {
        msg = 'E-mail inválido.';
      } else if (err?.code === 'auth/too-many-requests') {
        msg = 'Muitas solicitações. Aguarde alguns minutos.';
      }
      setErrorMessage(msg);
    } finally {
      setLoading(false);
      hideAppLoader();
    }
  };

  const handleConfirmOobReset = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    if (newPassword.length < 6) {
      setErrorMessage('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('As senhas não conferem.');
      return;
    }

    setLoading(true);
    showAppLoader('Redefinindo senha', 'Salvando nova senha...');

    try {
      await confirmPasswordReset(auth, oobCode, newPassword);
      window.history.replaceState({}, '', window.location.pathname);
      setOobCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setSuccessMessage('Nova senha cadastrada! Faça login para continuar.');
      backToLogin(verifiedEmail);
    } catch (err: any) {
      let msg = 'Não foi possível redefinir a senha.';
      if (['auth/expired-action-code', 'auth/invalid-action-code'].includes(err?.code)) {
        msg = 'Link expirado ou já utilizado.';
      } else if (err?.code === 'auth/weak-password') {
        msg = 'A nova senha precisa ter pelo menos 6 caracteres.';
      }
      setErrorMessage(msg);
    } finally {
      setLoading(false);
      hideAppLoader();
    }
  };

  const titleText =
    authMode === 'signup'
      ? 'Criar Conta'
      : authMode === 'signupOsint'
      ? 'Acesso OSINT'
      : authMode === 'recover'
      ? 'Recuperar Senha'
      : authMode === 'oobReset'
      ? 'Nova Senha'
      : 'Acesso ao Sistema';

  const subtitleText =
    authMode === 'signupOsint'
      ? 'Inteligência Cadastral'
      : authMode === 'recover'
      ? 'Redefinição de acesso'
      : authMode === 'oobReset'
      ? verifiedEmail
      : 'Produtos e Clientes';

  const displayedError = errorMessage || externalError;
  const isAuthFormMode =
    authMode === 'login' || authMode === 'signup' || authMode === 'signupOsint';

  return (
    <MotionConfig reducedMotion="user">
      <div
        id="loginView"
        className="min-h-screen w-full relative overflow-hidden flex items-center justify-center p-4 bg-slate-50 dark:bg-slate-950 transition-colors duration-300"
      >
        {/* Subtle ambient dot grid & soft radial light effects */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:22px_22px] opacity-65 [mask-image:radial-gradient(ellipse_at_center,black_40%,transparent_80%)]"
        />
        <motion.div
          aria-hidden="true"
          animate={{ opacity: [0.45, 0.7, 0.45], scale: [1, 1.06, 1] }}
          transition={{ duration: 9, repeat: Infinity, ease: 'easeInOut' }}
          className="pointer-events-none absolute -top-28 left-1/2 -translate-x-1/2 w-[520px] h-[320px] rounded-full bg-blue-500/12 dark:bg-blue-500/15 blur-3xl"
        />

        {/* Compact, centered glass card */}
        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-[376px] rounded-2xl border border-slate-200/85 dark:border-slate-800/90 bg-white/92 dark:bg-slate-900/90 backdrop-blur-xl shadow-[0_22px_55px_-14px_rgba(15,23,42,0.14)] dark:shadow-[0_24px_65px_-12px_rgba(0,0,0,0.68)] p-6 sm:p-7"
        >
          {/* Subtle top specular accent */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-blue-500/45 to-transparent"
          />

          {/* Quick public shortcut to Controle de Pedidos (no login required) */}
          {onOpenPublicPedidos && (
            <button
              type="button"
              onClick={onOpenPublicPedidos}
              title="Controle de Pedidos (sem login)"
              aria-label="Abrir Controle de Pedidos sem login"
              className="absolute top-4 left-4 h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/80 text-slate-500 dark:text-blue-400 hover:text-blue-600 dark:hover:text-blue-300 hover:bg-slate-100 dark:hover:bg-slate-700/80 active:scale-95 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <ClipboardList className="w-4 h-4" />
            </button>
          )}

          {/* Compact theme toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Modo claro' : 'Modo noturno'}
            aria-label={theme === 'dark' ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            className="absolute top-4 right-4 h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/80 text-slate-500 dark:text-amber-400 hover:text-slate-900 dark:hover:text-amber-300 hover:bg-slate-100 dark:hover:bg-slate-700/80 active:scale-95 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* Centered Brand + Title */}
          <div className="flex flex-col items-center text-center mb-5">
            <motion.div
              whileHover={{ scale: 1.05, rotate: -2 }}
              transition={{ duration: 0.18 }}
              className="w-11 h-11 rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white font-['Plus_Jakarta_Sans',sans-serif] font-extrabold text-sm tracking-tight flex items-center justify-center shadow-[0_10px_22px_-6px_rgba(37,99,235,0.5)] ring-1 ring-blue-400/30 select-none"
            >
              PS
            </motion.div>
            <h1
              id="authTitle"
              className="mt-3 text-[19px] font-bold tracking-tight text-slate-900 dark:text-slate-50 font-['Plus_Jakarta_Sans',sans-serif] leading-tight"
            >
              {titleText}
            </h1>
            <span className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full">
              {subtitleText}
            </span>
          </div>

          {/* Animated Segmented Control */}
          {isAuthFormMode && (
            <div
              role="tablist"
              aria-label="Modo de acesso"
              className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/85 border border-slate-200/60 dark:border-slate-700/60 mb-4"
            >
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'login'}
                id="tabLogin"
                onClick={() => {
                  if (authMode === 'signupOsint' || signupCompany.trim().toLowerCase() === 'osint') {
                    setSignupCompany('');
                  }
                  setAuthMode('login');
                  setCreatedOsintAccount(null);
                  setShowPassword(false);
                  resetMessages();
                }}
                className={`relative z-10 h-8 px-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  authMode === 'login'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {authMode === 'login' && (
                  <motion.span
                    layoutId="loginAuthTabPill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 -z-10 rounded-lg bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700"
                  />
                )}
                Entrar
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'signup'}
                id="tabSignup"
                onClick={() => {
                  if (authMode === 'signupOsint' || signupCompany.trim().toLowerCase() === 'osint') {
                    setSignupCompany('');
                  }
                  setAuthMode('signup');
                  setCreatedOsintAccount(null);
                  setShowPassword(false);
                  resetMessages();
                }}
                className={`relative z-10 h-8 px-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  authMode === 'signup'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {authMode === 'signup' && (
                  <motion.span
                    layoutId="loginAuthTabPill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 -z-10 rounded-lg bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700"
                  />
                )}
                Cadastrar
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'signupOsint'}
                id="tabSignupOsint"
                onClick={openOsintSignupMode}
                className={`relative z-10 h-8 px-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  authMode === 'signupOsint'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {authMode === 'signupOsint' && (
                  <motion.span
                    layoutId="loginAuthTabPill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 -z-10 rounded-lg bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700"
                  />
                )}
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>OSINT</span>
              </button>
            </div>
          )}

          {/* Compact Feedback Messages */}
          <AnimatePresence mode="sync">
            {displayedError && (
              <motion.div
                id="loginError"
                key="loginError"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
                className="mb-3 flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/90 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{displayedError}</span>
              </motion.div>
            )}

            {successMessage && (
              <motion.div
                id="loginSuccess"
                key="loginSuccess"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
                className="mb-3 flex items-start gap-2 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/90 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{successMessage}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* OSINT Account Created Confirmation */}
          {authMode === 'signupOsint' && createdOsintAccount ? (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="space-y-3"
            >
              <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/30 p-3 text-center space-y-1">
                <div className="inline-flex items-center justify-center gap-1.5 text-amber-800 dark:text-amber-300 text-xs font-bold">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>Aguardando Liberação</span>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                  {createdOsintAccount.nome} · {createdOsintAccount.email}
                </div>
              </div>

              <button
                type="button"
                className={primaryBtnClass}
                onClick={() => backToLogin(createdOsintAccount.email)}
              >
                <span>Voltar para o Login</span>
              </button>
            </motion.div>
          ) : (
            isAuthFormMode && (
              <AnimatePresence mode="wait">
                <motion.form
                  key={authMode}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  onSubmit={handleSubmit}
                  className="space-y-2.5"
                >
                  {(authMode === 'signup' || authMode === 'signupOsint') && (
                    <div id="signupExtra" className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className={fieldWrapperClass}>
                        <User className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                        <input
                          id="signupName"
                          type="text"
                          placeholder="Nome"
                          autoComplete="name"
                          value={signupName}
                          onChange={e => setSignupName(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div
                        className={`${fieldWrapperClass} ${
                          authMode === 'signupOsint'
                            ? 'bg-slate-100/90 dark:bg-slate-800/90 cursor-not-allowed'
                            : ''
                        }`}
                      >
                        <Building2 className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                        <input
                          id="signupCompany"
                          type="text"
                          placeholder={authMode === 'signupOsint' ? 'Setor' : 'Empresa'}
                          value={authMode === 'signupOsint' ? 'osint' : signupCompany}
                          readOnly={authMode === 'signupOsint'}
                          aria-readonly={authMode === 'signupOsint'}
                          title={authMode === 'signupOsint' ? 'Setor fixo para cadastro OSINT' : undefined}
                          onChange={e => {
                            if (authMode !== 'signupOsint') {
                              setSignupCompany(e.target.value);
                            }
                          }}
                          className={
                            authMode === 'signupOsint'
                              ? 'w-full h-full bg-transparent text-[13px] font-medium text-slate-600 dark:text-slate-300 outline-none pl-9 pr-8 cursor-not-allowed select-none'
                              : inputClass
                          }
                        />
                        {authMode === 'signupOsint' && (
                          <Lock
                            aria-hidden="true"
                            className="w-3.5 h-3.5 absolute right-3 text-slate-400 dark:text-slate-500 pointer-events-none"
                          />
                        )}
                      </div>
                    </div>
                  )}

                  <div className={fieldWrapperClass}>
                    <Mail className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                    <input
                      id="email"
                      type="email"
                      placeholder="E-mail"
                      autoComplete="username"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <div className={fieldWrapperClass}>
                    <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Senha"
                      autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className={passwordInputClass}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(prev => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 transition-colors cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {authMode === 'signupOsint' && (
                    <div className={fieldWrapperClass}>
                      <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                      <input
                        id="confirmOsintPassword"
                        type={showPassword ? 'text' : 'password'}
                        placeholder="Confirmar senha"
                        autoComplete="new-password"
                        value={confirmOsintPassword}
                        onChange={e => setConfirmOsintPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  )}

                  <div className="pt-1">
                    <button
                      id="loginBtn"
                      className={primaryBtnClass}
                      type="submit"
                      disabled={loading}
                    >
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 bg-gradient-to-r from-transparent via-white/20 to-transparent"
                      />
                      {loading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>
                            {authMode === 'signupOsint'
                              ? 'Criando...'
                              : authMode === 'signup'
                              ? 'Criando...'
                              : 'Entrando...'}
                          </span>
                        </>
                      ) : (
                        <>
                          <span>
                            {authMode === 'signupOsint'
                              ? 'Criar Acesso OSINT'
                              : authMode === 'signup'
                              ? 'Criar Conta'
                              : 'Entrar'}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                        </>
                      )}
                    </button>
                  </div>

                  {authMode === 'login' && (
                    <div className="pt-1 flex justify-center">
                      <button
                        type="button"
                        id="forgotPasswordBtn"
                        onClick={openRecoverMode}
                        className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer py-1 whitespace-nowrap"
                      >
                        Esqueci ou trocar senha
                      </button>
                    </div>
                  )}
                </motion.form>
              </AnimatePresence>
            )
          )}

          {/* Recover / Password Change Mode */}
          {authMode === 'recover' && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16 }}
              className="space-y-3"
            >
              {recoverStep === 'verify' ? (
                <form onSubmit={handleVerifyEmailInDatabase} className="space-y-3">
                  <div className={fieldWrapperClass}>
                    <Mail className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                    <input
                      id="recoverEmail"
                      type="email"
                      placeholder="E-mail cadastrado"
                      autoComplete="email"
                      value={recoverEmail}
                      onChange={e => setRecoverEmail(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <button
                    id="verifyEmailBtn"
                    className={primaryBtnClass}
                    type="submit"
                    disabled={loading}
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Verificando...</span>
                      </>
                    ) : (
                      <span>Continuar</span>
                    )}
                  </button>
                </form>
              ) : (
                <div className="space-y-3">
                  <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {verifiedEmail}
                    </span>
                    <button
                      type="button"
                      className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      onClick={() => {
                        resetMessages();
                        setRecoverStep('verify');
                      }}
                    >
                      Alterar
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/85 border border-slate-200/60 dark:border-slate-700/60">
                    <button
                      type="button"
                      onClick={() => {
                        setRecoverAction('change');
                        resetMessages();
                      }}
                      className={`h-8 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                        recoverAction === 'change'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Trocar Senha
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRecoverAction('email');
                        resetMessages();
                      }}
                      className={`h-8 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                        recoverAction === 'email'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Enviar Link
                    </button>
                  </div>

                  {recoverAction === 'change' ? (
                    <form onSubmit={handleDirectPasswordChange} className="space-y-2.5">
                      <div className={fieldWrapperClass}>
                        <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                        <input
                          id="currentPassword"
                          type="password"
                          placeholder="Senha atual"
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={e => setCurrentPassword(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div className={fieldWrapperClass}>
                        <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                        <input
                          id="newPassword"
                          type="password"
                          placeholder="Nova senha"
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={e => setNewPassword(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div className={fieldWrapperClass}>
                        <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                        <input
                          id="confirmNewPassword"
                          type="password"
                          placeholder="Confirmar nova senha"
                          autoComplete="new-password"
                          value={confirmNewPassword}
                          onChange={e => setConfirmNewPassword(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <button
                        id="saveNewPasswordBtn"
                        className={primaryBtnClass}
                        type="submit"
                        disabled={loading}
                      >
                        {loading ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Salvando...</span>
                          </>
                        ) : (
                          <span>Salvar Nova Senha</span>
                        )}
                      </button>
                    </form>
                  ) : (
                    <button
                      id="sendResetEmailBtn"
                      className={primaryBtnClass}
                      type="button"
                      disabled={loading}
                      onClick={handleSendResetEmail}
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Enviando...</span>
                        </>
                      ) : (
                        <span>Enviar Link por E-mail</span>
                      )}
                    </button>
                  )}
                </div>
              )}

              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => backToLogin(verifiedEmail || recoverEmail)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer py-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Voltar para o login</span>
                </button>
              </div>
            </motion.div>
          )}

          {/* OOB Password Reset Mode */}
          {authMode === 'oobReset' && (
            <motion.form
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16 }}
              onSubmit={handleConfirmOobReset}
              className="space-y-2.5"
            >
              <div className={fieldWrapperClass}>
                <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                <input
                  id="oobNewPassword"
                  type="password"
                  placeholder="Nova senha"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div className={fieldWrapperClass}>
                <Lock className="w-4 h-4 absolute left-3 text-slate-400 dark:text-slate-500 group-focus-within:text-blue-600 dark:group-focus-within:text-blue-400 transition-colors pointer-events-none" />
                <input
                  id="oobConfirmNewPassword"
                  type="password"
                  placeholder="Confirmar nova senha"
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={e => setConfirmNewPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div className="pt-1">
                <button
                  id="confirmOobResetBtn"
                  className={primaryBtnClass}
                  type="submit"
                  disabled={loading}
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Salvando...</span>
                    </>
                  ) : (
                    <span>Salvar Nova Senha</span>
                  )}
                </button>
              </div>
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    window.history.replaceState({}, '', window.location.pathname);
                    backToLogin(verifiedEmail);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer py-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Voltar para o login</span>
                </button>
              </div>
            </motion.form>
          )}

          {onOpenPublicPedidos && (
            <div className="mt-4 pt-3.5 border-t border-slate-200/70 dark:border-slate-800 flex justify-center">
              <button
                type="button"
                onClick={onOpenPublicPedidos}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer py-1"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                <span>Lista de Controle de Pedidos (sem login)</span>
              </button>
            </div>
          )}
        </motion.div>
      </div>
    </MotionConfig>
  );
};
