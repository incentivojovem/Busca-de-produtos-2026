import React, { useState, useEffect } from 'react';
import { Sun, Moon } from 'lucide-react';
import { initializeApp, deleteApp } from 'firebase/app';
import { auth, db, firebaseConfig } from '../firebase';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updatePassword,
  signOut,
  verifyPasswordResetCode,
  confirmPasswordReset
} from 'firebase/auth';
import {
  doc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  limit,
  getDocs
} from 'firebase/firestore';

interface LoginViewProps {
  onLoginSuccess: (user: { uid: string; email: string }) => void;
  showAppLoader: (title: string, text: string) => void;
  hideAppLoader: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

type AuthMode = 'login' | 'signup' | 'recover' | 'oobReset';
type RecoverStep = 'verify' | 'options';
type RecoverAction = 'change' | 'email';

const OWNER_EMAIL = 'juniorfran777@gmail.com';

export const LoginView: React.FC<LoginViewProps> = ({
  onLoginSuccess,
  showAppLoader,
  hideAppLoader,
  theme,
  onToggleTheme
}) => {
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signupName, setSignupName] = useState('');
  const [signupCompany, setSignupCompany] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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
  };

  const openRecoverMode = () => {
    resetMessages();
    setRecoverEmail(email.trim());
    setVerifiedEmail('');
    setRecoverStep('verify');
    setRecoverAction('change');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setAuthMode('recover');
  };

  const backToLogin = (prefillEmail?: string) => {
    setErrorMessage(null);
    if (prefillEmail) setEmail(prefillEmail);
    setPassword('');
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

    const signupMode = authMode === 'signup';
    setLoading(true);
    showAppLoader(
      signupMode ? 'Criando conta' : 'Entrando no sistema',
      signupMode ? 'Registrando seu acesso...' : 'Validando suas credenciais...'
    );

    try {
      if (signupMode) {
        const nome = signupName.trim();
        const empresa = signupCompany.trim();
        if (!nome || !empresa) {
          throw { code: 'validation', message: 'Por favor, preencha seu nome e empresa.' };
        }

        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        const status = cleanEmail.toLowerCase() === OWNER_EMAIL ? 'adm' : 'bloqueado';

        try {
          await setDoc(
            doc(db, 'users', cred.user.uid),
            {
              uid: cred.user.uid,
              email: cleanEmail.toLowerCase(),
              nome,
              empresa,
              status,
              grupo: '',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            },
            { merge: true }
          );
        } catch (dbErr) {
          console.warn('Firestore user doc write notice:', dbErr);
        }

        setSuccessMessage(
          status === 'adm'
            ? 'Cadastro concluído com sucesso!'
            : 'Cadastro concluído! Sua conta está "Aguardando Liberação" de um administrador.'
        );

        onLoginSuccess({
          uid: cred.user.uid,
          email: cleanEmail
        });
      } else {
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        onLoginSuccess({
          uid: cred.user.uid,
          email: cred.user.email || cleanEmail
        });
      }
    } catch (e: any) {
      let m = e.message || 'Falha na autenticação.';
      if (e.code === 'validation') m = e.message;
      else if (e.code === 'auth/email-already-in-use') m = 'Este e-mail já está em uso.';
      else if (e.code === 'auth/invalid-email') m = 'E-mail inválido.';
      else if (
        ['auth/wrong-password', 'auth/user-not-found', 'auth/invalid-credential'].includes(e.code)
      ) {
        m = 'E-mail ou senha incorretos.';
      }
      setErrorMessage(m);
    } finally {
      setLoading(false);
      hideAppLoader();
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

      const snapExact = await getDocs(
        query(usersRef, where('email', '==', cleanEmail), limit(1))
      );

      let found = !snapExact.empty;
      let matchedEmail = cleanEmail;

      if (found) {
        matchedEmail = String(snapExact.docs[0].data()?.email || cleanEmail);
      } else if (cleanEmail !== normalized) {
        const snapLower = await getDocs(
          query(usersRef, where('email', '==', normalized), limit(1))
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
      if (err?.code === 'permission-denied') {
        // Fallback when public read on users is restricted by Firestore rules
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
      : authMode === 'recover'
      ? 'Recuperar / Trocar Senha'
      : authMode === 'oobReset'
      ? 'Cadastrar Nova Senha'
      : 'Acesso ao Sistema';

  const subtitleText =
    authMode === 'signup'
      ? 'Cadastre-se para acessar o sistema de produtos e clientes.'
      : authMode === 'recover'
      ? 'Verifique seu e-mail no banco de usuários para trocar sua senha ou solicitar recuperação.'
      : authMode === 'oobReset'
      ? `Defina uma nova senha de acesso para ${verifiedEmail}.`
      : 'Entre com a mesma conta do sistema original. Os dados só são carregados depois da autenticação e validação do perfil.';

  return (
    <div id="loginView" className="login-shell">
      <div className="login-card">
        <div className="brand justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="brand-mark shrink-0">PS</div>
            <div className="min-w-0">
              <h1 id="authTitle">{titleText}</h1>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Busca de Produtos e Clientes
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

        {(authMode === 'login' || authMode === 'signup') && (
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${authMode === 'login' ? 'active' : ''}`}
              id="tabLogin"
              onClick={() => {
                setAuthMode('login');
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
                resetMessages();
              }}
            >
              Cadastrar
            </button>
          </div>
        )}

        {errorMessage && (
          <div id="loginError">
            <div className="error">{errorMessage}</div>
          </div>
        )}

        {successMessage && (
          <div id="loginSuccess">
            <div className="success">{successMessage}</div>
          </div>
        )}

        {(authMode === 'login' || authMode === 'signup') && (
          <form onSubmit={handleSubmit}>
            {authMode === 'signup' && (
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
                  placeholder="Empresa"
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
              autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={e => setPassword(e.target.value)}
            />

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
                ? authMode === 'signup'
                  ? 'Criando...'
                  : 'Entrando...'
                : authMode === 'signup'
                ? 'Criar Conta'
                : 'Entrar no Sistema'}
            </button>
          </form>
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
          Novos cadastros seguem o padrão do sistema original: usuários comuns ficam{' '}
          <b>Aguardando Liberação</b> até a aprovação do administrador.
        </div>
      </div>
    </div>
  );
};
