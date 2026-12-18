import React, { useState, useEffect } from 'react';
import { Sun, Moon, ShieldCheck, Lock } from 'lucide-react';
import { initializeApp, deleteApp } from 'firebase/app';
import { auth, db, firebaseConfig } from '../firebase';
import { UserAccessMode } from '../types';
import { buildUserFolderId } from '../utils/searchEngine';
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
}

type AuthMode = 'login' | 'signup' | 'signupOsint' | 'recover' | 'oobReset';
type RecoverStep = 'verify' | 'options';
type RecoverAction = 'change' | 'email';

const OWNER_EMAIL = 'juniorfran777@gmail.com';

export const LoginView: React.FC<LoginViewProps> = ({
  onLoginSuccess,
  showAppLoader,
  hideAppLoader,
  theme,
  onToggleTheme,
  externalError,
  onClearExternalError
}) => {
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmOsintPassword, setConfirmOsintPassword] = useState('');
  const [signupName, setSignupName] = useState('');
  const [signupCompany, setSignupCompany] = useState('');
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
          setSuccessMessage('Link validado! Defina sua nova senha abaixo.');
        })
        .catch(() => {
          setErrorMessage('O link de redefinição expirou ou é inválido. Solicite um novo.');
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
    setAuthMode('recover');
  };

  const openOsintSignupMode = () => {
    resetMessages();
    setCreatedOsintAccount(null);
    setPassword('');
    setConfirmOsintPassword('');
    setAuthMode('signupOsint');
  };

  const backToLogin = (prefillEmail?: string) => {
    setErrorMessage(null);
    onClearExternalError?.();
    setCreatedOsintAccount(null);
    if (prefillEmail) setEmail(prefillEmail);
    setPassword('');
    setConfirmOsintPassword('');
    setAuthMode('login');
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    resetMessages();

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMessage('Por favor, preencha todos os campos.');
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
        ? 'Configurando acesso exclusivo à aba OSINT...'
        : isRegularSignup
        ? 'Registrando seu acesso...'
        : 'Validando suas credenciais...'
    );

    let tempApp: ReturnType<typeof initializeApp> | null = null;
    try {
      if (isAnySignup) {
        const nome = signupName.trim();
        const empresa = signupCompany.trim();
        if (!nome || !empresa) {
          throw { code: 'validation', message: 'Por favor, preencha seu nome e empresa ou setor.' };
        }

        if (isOsintSignup) {
          if (cleanEmail.toLowerCase() === OWNER_EMAIL) {
            throw {
              code: 'validation',
              message: 'Este e-mail pertence ao administrador principal do sistema.'
            };
          }
          if (confirmOsintPassword && confirmOsintPassword !== password) {
            throw { code: 'validation', message: 'A confirmação de senha não confere.' };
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

        // Ensure fresh ID token is attached before writing to Firestore (default)
        await withTimeout(cred.user.getIdToken(true), 4000).catch(() => null);

        // Canonical schema matching users/{uid} in the (default) database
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

        // Extended payload adding explicit OSINT usage fields when permitted by rules
        const extendedPayload = {
          ...canonicalPayload,
          tipoConta: isOsintSignup ? 'osint' : isOwner ? 'adm' : 'comum',
          osintOnly: isOsintSignup,
          accessMode: isOsintSignup ? 'osint' : 'full'
        };

        let profileSaved = false;
        let lastDbError: any = null;

        // 1. Primary write: users/{uid} with extended OSINT identification fields
        try {
          await withTimeout(
            setDoc(doc(tempDb, 'users', userUid), extendedPayload, { merge: true }),
            10000
          );
          profileSaved = true;
        } catch (extErr) {
          lastDbError = extErr;
          // 2. Fallback: users/{uid} with strict canonical schema (still identifies OSINT via grupo: "osint")
          try {
            await withTimeout(
              setDoc(doc(tempDb, 'users', userUid), canonicalPayload, { merge: true }),
              10000
            );
            profileSaved = true;
          } catch (canonErr) {
            lastDbError = canonErr;
            // 3. Secondary fallback: users/{Nome - email} if rules require folder ID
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
            message: `Login criado na Autenticação (${userUid}), mas não foi possível gravar na coleção "users" do banco (default): ${errCode}. Verifique as regras do Firestore para permitir criação em users/{uid}.`
          };
        }

        if (isOsintSignup) {
          setCreatedOsintAccount({
            email: cleanEmail,
            nome,
            uid: userUid
          });
          setSuccessMessage(
            'Solicitação OSINT registrada na coleção users! Por segurança, o acesso inicia bloqueado até o administrador liberar seu status no Firebase.'
          );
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
          setSuccessMessage(
            `Cadastro concluído (${userUid})! Seu acesso está BLOQUEADO até a liberação do administrador no Firebase.`
          );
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
      else if (e?.code === 'auth/user-disabled') m = 'Esta conta foi desativada pelo administrador.';
      else if (e?.code === 'auth/too-many-requests') {
        m = 'Muitas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.';
      } else if (e?.code === 'auth/network-request-failed') {
        m = 'Falha de conexão com a rede. Verifique sua internet e tente novamente.';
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

  // Step 1 of recovery: verify if email exists in Firestore users collection
  const handleVerifyEmailInDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    const cleanEmail = recoverEmail.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Informe um endereço de e-mail válido.');
      return;
    }

    setLoading(true);
    showAppLoader('Verificando cadastro', 'Consultando e-mail no banco de dados...');

    try {
      const usersRef = collection(db, 'users');
      const normalized = cleanEmail.toLowerCase();

      const snapExact = await withTimeout(
        getDocs(query(usersRef, where('email', '==', cleanEmail), limit(1))),
        6000
      );

      let found = !snapExact.empty;
      let matchedEmail = cleanEmail;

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

      // Owner fallback if Firestore doc was not created yet
      if (!found && normalized === OWNER_EMAIL) {
        found = true;
        matchedEmail = OWNER_EMAIL;
      }

      if (!found) {
        setErrorMessage(
          'E-mail não encontrado no banco de dados. Confira o endereço digitado ou crie um novo cadastro na aba Cadastrar.'
        );
        return;
      }

      setVerifiedEmail(matchedEmail);
      setRecoverStep('options');
      setSuccessMessage(
        'E-mail confirmado no banco de dados! Escolha como deseja trocar ou recuperar sua senha.'
      );
    } catch (err: any) {
      if (err?.code === 'permission-denied' || err?.message === 'TIMEOUT') {
        // Fallback when public read on users is restricted or slow
        setVerifiedEmail(cleanEmail);
        setRecoverStep('options');
        setSuccessMessage(
          'Valide sua senha atual para trocar a senha aqui ou solicite o link de redefinição por e-mail.'
        );
      } else {
        setErrorMessage('Não foi possível verificar o e-mail no momento. Tente novamente.');
      }
    } finally {
      setLoading(false);
      hideAppLoader();
    }
  };

  // Option A: Change password directly on the login screen (verifies current password via isolated Auth instance)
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
      setErrorMessage('A confirmação da nova senha não confere.');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMessage('A nova senha deve ser diferente da senha atual.');
      return;
    }

    setLoading(true);
    showAppLoader('Atualizando senha', 'Validando credenciais e salvando sua nova senha...');

    let tempApp: ReturnType<typeof initializeApp> | null = null;
    try {
      // Isolated Firebase app instance prevents primary onAuthStateChanged from unmounting LoginView mid-change
      tempApp = initializeApp(firebaseConfig, `pwd-change-${Date.now()}`);
      const tempAuth = getAuth(tempApp);

      const cred = await signInWithEmailAndPassword(tempAuth, verifiedEmail, currentPassword);
      await updatePassword(cred.user, newPassword);
      await signOut(tempAuth);

      setSuccessMessage('Senha alterada com sucesso! Agora você já pode entrar com a nova senha.');
      backToLogin(verifiedEmail);
    } catch (err: any) {
      let msg = 'Não foi possível alterar a senha.';
      if (['auth/wrong-password', 'auth/invalid-credential'].includes(err?.code)) {
        msg = 'Senha atual incorreta.';
      } else if (err?.code === 'auth/user-not-found') {
        msg = 'Usuário não encontrado na autenticação. Use a aba Cadastrar ou solicite o link por e-mail.';
      } else if (err?.code === 'auth/weak-password') {
        msg = 'A nova senha é muito fraca. Use pelo menos 6 caracteres.';
      } else if (err?.code === 'auth/too-many-requests') {
        msg = 'Muitas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.';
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

  // Option B: Send Firebase password reset email
  const handleSendResetEmail = async () => {
    resetMessages();
    setLoading(true);
    showAppLoader('Enviando e-mail', 'Disparando link seguro de redefinição de senha...');

    try {
      await sendPasswordResetEmail(auth, verifiedEmail);
      setSuccessMessage(
        `Link de redefinição enviado para ${verifiedEmail}! Verifique sua caixa de entrada e a pasta de spam.`
      );
    } catch (err: any) {
      let msg = 'Erro ao enviar e-mail de recuperação.';
      if (err?.code === 'auth/user-not-found') {
        msg = 'Este e-mail ainda não possui acesso ativo na autenticação. Crie uma conta na aba Cadastrar.';
      } else if (err?.code === 'auth/invalid-email') {
        msg = 'E-mail inválido.';
      } else if (err?.code === 'auth/too-many-requests') {
        msg = 'Muitas solicitações seguidas. Aguarde alguns minutos.';
      }
      setErrorMessage(msg);
    } finally {
      setLoading(false);
      hideAppLoader();
    }
  };

  // Complete password reset via in-app oobCode
  const handleConfirmOobReset = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    if (newPassword.length < 6) {
      setErrorMessage('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('A confirmação da nova senha não confere.');
      return;
    }

    setLoading(true);
    showAppLoader('Redefinindo senha', 'Salvando sua nova senha...');

    try {
      await confirmPasswordReset(auth, oobCode, newPassword);
      window.history.replaceState({}, '', window.location.pathname);
      setOobCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setSuccessMessage('Nova senha cadastrada com sucesso! Faça login para continuar.');
      backToLogin(verifiedEmail);
    } catch (err: any) {
      let msg = 'Não foi possível redefinir a senha.';
      if (['auth/expired-action-code', 'auth/invalid-action-code'].includes(err?.code)) {
        msg = 'Este link expirou ou já foi utilizado. Solicite uma nova recuperação.';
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
      ? 'Criar Login OSINT'
      : authMode === 'recover'
      ? 'Recuperar / Trocar Senha'
      : authMode === 'oobReset'
      ? 'Cadastrar Nova Senha'
      : 'Acesso ao Sistema';

  const subtitleText =
    authMode === 'signup'
      ? 'Cadastre-se para acessar o sistema de produtos e clientes.'
      : authMode === 'signupOsint'
      ? 'Crie um acesso exclusivo para a aba de Inteligência Cadastral (OSINT), sem acesso a produtos, clientes ou cadastros.'
      : authMode === 'recover'
      ? 'Verifique seu e-mail no banco de usuários para trocar sua senha ou solicitar recuperação.'
      : authMode === 'oobReset'
      ? `Defina uma nova senha de acesso para ${verifiedEmail}.`
      : 'Entre com a mesma conta do sistema original. Os dados só são carregados depois da autenticação e validação do perfil.';

  const displayedError = errorMessage || externalError;
  const isAuthFormMode =
    authMode === 'login' || authMode === 'signup' || authMode === 'signupOsint';

  return (
    <div id="loginView" className="login-shell">
      <div className="login-card">
        <div className="brand justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="brand-mark shrink-0">PS</div>
            <div className="min-w-0">
              <h1 id="authTitle">{titleText}</h1>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {authMode === 'signupOsint'
                  ? 'Acesso Restrito — Inteligência Cadastral'
                  : 'Busca de Produtos e Clientes'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            aria-label={theme === 'dark' ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-amber-400 hover:bg-slate-100 dark:hover:bg-slate-700 transition shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        <p id="authSubtitle">{subtitleText}</p>

        {isAuthFormMode && (
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${authMode === 'login' ? 'active' : ''}`}
              id="tabLogin"
              onClick={() => {
                setAuthMode('login');
                setCreatedOsintAccount(null);
                resetMessages();
              }}
            >
              Entrar
            </button>
            <button
              type="button"
              className={`auth-tab ${authMode === 'signup' ? 'active' : ''}`}
              id="tabSignup"
              onClick={() => {
                setAuthMode('signup');
                setCreatedOsintAccount(null);
                resetMessages();
              }}
            >
              Cadastrar
            </button>
            <button
              type="button"
              className={`auth-tab inline-flex items-center justify-center gap-1 ${
                authMode === 'signupOsint' ? 'active' : ''
              }`}
              id="tabSignupOsint"
              onClick={openOsintSignupMode}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>Acesso OSINT</span>
            </button>
          </div>
        )}

        {displayedError && (
          <div id="loginError">
            <div className="error">{displayedError}</div>
          </div>
        )}

        {successMessage && (
          <div id="loginSuccess">
            <div className="success">{successMessage}</div>
          </div>
        )}

        {authMode === 'signupOsint' && createdOsintAccount ? (
          <div className="mt-3 space-y-3">
            <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 space-y-2">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 text-xs font-extrabold">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Acesso Bloqueado — Aguardando Liberação</span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
                <div>
                  <span className="font-semibold">Responsável:</span> {createdOsintAccount.nome}
                </div>
                <div>
                  <span className="font-semibold">E-mail:</span> {createdOsintAccount.email}
                </div>
                <div>
                  <span className="font-semibold">Documento em users (UID):</span>{' '}
                  <span className="font-mono text-[10px]">{createdOsintAccount.uid}</span>
                </div>
                <div>
                  <span className="font-semibold">Identificação no banco:</span>{' '}
                  <span className="font-mono text-[10px]">grupo: &quot;osint&quot;</span>
                </div>
                <div>
                  <span className="font-semibold">Permissão após liberação:</span> Apenas Aba OSINT
                </div>
              </div>
            </div>

            <button
              type="button"
              className="primary w-full"
              onClick={() => backToLogin(createdOsintAccount.email)}
            >
              Voltar para o Login
            </button>
          </div>
        ) : (
          isAuthFormMode && (
            <form onSubmit={handleSubmit}>
              {authMode === 'signupOsint' && (
                <div className="mb-2.5 px-3 py-2.5 rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 text-[11px] text-blue-800 dark:text-blue-200 flex items-start gap-2 leading-relaxed">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
                  <span>
                    Este login terá acesso restrito <b>exclusivamente à aba OSINT</b>, sem acesso à pesquisa de produtos/clientes, identificação ou cadastros.
                  </span>
                </div>
              )}

              {(authMode === 'signup' || authMode === 'signupOsint') && (
                <div id="signupExtra" className="signup-extra">
                  <input
                    id="signupName"
                    type="text"
                    placeholder="Seu nome"
                    autoComplete="name"
                    value={signupName}
                    onChange={e => setSignupName(e.target.value)}
                  />
                  <input
                    id="signupCompany"
                    type="text"
                    placeholder={authMode === 'signupOsint' ? 'Empresa / Setor' : 'Empresa'}
                    value={signupCompany}
                    onChange={e => setSignupCompany(e.target.value)}
                  />
                </div>
              )}

              <input
                id="email"
                type="email"
                placeholder="E-mail"
                autoComplete="username"
                value={email}
                onChange={e => setEmail(e.target.value)}
              />

              <input
                id="password"
                type="password"
                placeholder="Senha (mínimo 6 caracteres)"
                autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
              />

              {authMode === 'signupOsint' && (
                <input
                  id="confirmOsintPassword"
                  type="password"
                  placeholder="Confirmar senha"
                  autoComplete="new-password"
                  value={confirmOsintPassword}
                  onChange={e => setConfirmOsintPassword(e.target.value)}
                />
              )}

              {authMode === 'login' && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '2px' }}>
                  <button
                    type="button"
                    id="forgotPasswordBtn"
                    className="login-link-btn"
                    onClick={openRecoverMode}
                  >
                    Esqueci ou quero trocar minha senha
                  </button>
                </div>
              )}

              <button
                id="loginBtn"
                className="primary"
                style={{ width: '100%', marginTop: '8px' }}
                type="submit"
                disabled={loading}
              >
                {loading
                  ? authMode === 'signupOsint'
                    ? 'Criando acesso OSINT...'
                    : authMode === 'signup'
                    ? 'Criando...'
                    : 'Entrando...'
                  : authMode === 'signupOsint'
                  ? 'Criar Login Exclusivo OSINT'
                  : authMode === 'signup'
                  ? 'Criar Conta'
                  : 'Entrar no Sistema'}
              </button>

              {authMode === 'login' && (
                <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <button
                    id="createOsintLoginBtn"
                    type="button"
                    onClick={openOsintSignupMode}
                    className="w-full h-10 px-3 rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100/80 dark:hover:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-xs font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Criar login exclusivo para aba OSINT</span>
                  </button>
                </div>
              )}
            </form>
          )
        )}

        {authMode === 'recover' && (
          <div>
            {recoverStep === 'verify' ? (
              <form onSubmit={handleVerifyEmailInDatabase}>
                <input
                  id="recoverEmail"
                  type="email"
                  placeholder="Digite o e-mail cadastrado"
                  autoComplete="email"
                  value={recoverEmail}
                  onChange={e => setRecoverEmail(e.target.value)}
                />

                <button
                  id="verifyEmailBtn"
                  className="primary"
                  style={{ width: '100%', marginTop: '8px' }}
                  type="submit"
                  disabled={loading}
                >
                  {loading ? 'Verificando no banco...' : 'Verificar E-mail'}
                </button>
              </form>
            ) : (
              <div>
                <div className="mt-2.5 mb-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                    {verifiedEmail}
                  </span>
                  <button
                    type="button"
                    className="login-link-btn"
                    style={{ fontSize: '11px', whiteSpace: 'nowrap' }}
                    onClick={() => {
                      resetMessages();
                      setRecoverStep('verify');
                    }}
                  >
                    Alterar
                  </button>
                </div>

                <div className="auth-tabs" style={{ marginBottom: '12px' }}>
                  <button
                    type="button"
                    className={`auth-tab ${recoverAction === 'change' ? 'active' : ''}`}
                    onClick={() => {
                      setRecoverAction('change');
                      resetMessages();
                    }}
                  >
                    Trocar Senha
                  </button>
                  <button
                    type="button"
                    className={`auth-tab ${recoverAction === 'email' ? 'active' : ''}`}
                    onClick={() => {
                      setRecoverAction('email');
                      resetMessages();
                    }}
                  >
                    Recuperar por E-mail
                  </button>
                </div>

                {recoverAction === 'change' ? (
                  <form onSubmit={handleDirectPasswordChange}>
                    <input
                      id="currentPassword"
                      type="password"
                      placeholder="Senha atual"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={e => setCurrentPassword(e.target.value)}
                    />
                    <input
                      id="newPassword"
                      type="password"
                      placeholder="Nova senha (mínimo 6 caracteres)"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                    />
                    <input
                      id="confirmNewPassword"
                      type="password"
                      placeholder="Confirmar nova senha"
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={e => setConfirmNewPassword(e.target.value)}
                    />
                    <button
                      id="saveNewPasswordBtn"
                      className="primary"
                      style={{ width: '100%', marginTop: '8px' }}
                      type="submit"
                      disabled={loading}
                    >
                      {loading ? 'Salvando nova senha...' : 'Salvar Nova Senha'}
                    </button>
                  </form>
                ) : (
                  <div className="mt-1.5">
                    <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-2.5">
                      Caso tenha esquecido sua senha atual, enviaremos um link seguro de redefinição para{' '}
                      <b>{verifiedEmail}</b>.
                    </div>
                    <button
                      id="sendResetEmailBtn"
                      className="primary"
                      style={{ width: '100%' }}
                      type="button"
                      disabled={loading}
                      onClick={handleSendResetEmail}
                    >
                      {loading ? 'Enviando...' : 'Enviar Link de Redefinição'}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div style={{ marginTop: '12px', textAlign: 'center' }}>
              <button
                type="button"
                className="login-link-btn"
                onClick={() => backToLogin(verifiedEmail || recoverEmail)}
              >
                ← Voltar para o login
              </button>
            </div>
          </div>
        )}

        {authMode === 'oobReset' && (
          <form onSubmit={handleConfirmOobReset}>
            <input
              id="oobNewPassword"
              type="password"
              placeholder="Nova senha (mínimo 6 caracteres)"
              autoComplete="new-password"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
            />
            <input
              id="oobConfirmNewPassword"
              type="password"
              placeholder="Confirmar nova senha"
              autoComplete="new-password"
              value={confirmNewPassword}
              onChange={e => setConfirmNewPassword(e.target.value)}
            />
            <button
              id="confirmOobResetBtn"
              className="primary"
              style={{ width: '100%', marginTop: '8px' }}
              type="submit"
              disabled={loading}
            >
              {loading ? 'Salvando...' : 'Cadastrar Nova Senha'}
            </button>
            <div style={{ marginTop: '12px', textAlign: 'center' }}>
              <button
                type="button"
                className="login-link-btn"
                onClick={() => {
                  window.history.replaceState({}, '', window.location.pathname);
                  backToLogin(verifiedEmail);
                }}
              >
                ← Voltar para o login
              </button>
            </div>
          </form>
        )}

        <div className="hint">
          {authMode === 'signupOsint' ? (
            <>
              Por segurança, todo novo cadastro inicia <b>Bloqueado</b> na coleção <b>users</b> (identificado como <b>osint</b>). Após o administrador liberar seu status no Firebase, o login dará acesso apenas à aba <b>OSINT</b>.
            </>
          ) : (
            <>
              Todo novo cadastro (comum ou <b>Acesso OSINT</b>) inicia com status <b>bloqueado</b> na coleção <b>users</b> até que o administrador faça a liberação no Firebase.
            </>
          )}
        </div>
      </div>
    </div>
  );
};
