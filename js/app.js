// ================= إعدادات Supabase والمصادقة =================
const SUPABASE_URL = 'https://tucbszsepxqcfpmhymnw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_5JWAuDLjBkpvsefbZxeR7A_8UqpsYeV';

const LOCAL_PROGRESS_KEY = 'step_platform_local_progress';
const STORAGE_KEY = 'step_study_platform_v2';
const USER_STORAGE_PREFIX = 'step_study_platform_user_';
const DEFAULT_ACCENT_COLOR = '#375b9a';

let sbClient = null;
let currentUser = null;
let isSyncingFromCloud = false;
let cloudSyncTimer = null;
let hasPendingCloudWrite = false;
let guestEnteredSetup = false;
let forceAuthGateScreen = false;
let authMode = 'login'; // 'login' | 'signup'
let avatarMenuOpen = false;

if (window.supabase && typeof window.supabase.createClient === 'function') {
  sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`
      }
    }
  });
  window.sbClient = sbClient;
}

function getStorageKeyForUser(user) {
  if (user && user.id) {
    return `${USER_STORAGE_PREFIX}${user.id}`;
  }
  return STORAGE_KEY;
}

async function supabaseRestFetch(path, options = {}) {
  const sessionResp = sbClient ? await sbClient.auth.getSession() : { data: { session: null } };
  const token = sessionResp?.data?.session?.access_token || SUPABASE_ANON_KEY;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;

  return fetch(`${SUPABASE_URL}${cleanPath}`, {
    ...options,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}
window.supabaseRestFetch = supabaseRestFetch;

function sanitizeStateObject(rawState) {
  const def = getDefaultState();
  const parsed = rawState && typeof rawState === 'object' ? rawState : {};
  const mergedAppearance = { ...def.appearance, ...(parsed.appearance || {}) };

  const normalizedOld = String(mergedAppearance.accent || '').toLowerCase();
  if (
    !normalizedOld ||
    normalizedOld === '#0f766e' ||
    normalizedOld === '#1e3a5f' ||
    normalizedOld === '#182f57'
  ) {
    mergedAppearance.accent = DEFAULT_ACCENT_COLOR;
  }

  return {
    ...def,
    ...parsed,
    onboarded: Boolean(parsed.onboarded),
    profile: { ...def.profile, ...(parsed.profile || {}) },
    appearance: mergedAppearance,
    completedLessons: Array.isArray(parsed.completedLessons) ? parsed.completedLessons : [],
    completedQuizzes: Array.isArray(parsed.completedQuizzes) ? parsed.completedQuizzes : [],
    listenedLessons: Array.isArray(parsed.listenedLessons) ? parsed.listenedLessons : [],
    mistakes: {
      grammar: Array.isArray(parsed.mistakes?.grammar) ? parsed.mistakes.grammar : [],
      reading: Array.isArray(parsed.mistakes?.reading) ? parsed.mistakes.reading : [],
      listening: Array.isArray(parsed.mistakes?.listening) ? parsed.mistakes.listening : []
    }
  };
}

function getLocalProgress() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_PROGRESS_KEY) || '{}');
  } catch {
    return {};
  }
}

function setLocalProgress(progressData) {
  try {
    localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify(progressData || {}));
  } catch {}
}

function persistStateLocally(progressData) {
  const clean = sanitizeStateObject(progressData);
  memoryFallbackState = JSON.parse(JSON.stringify(clean));
  setLocalProgress(clean);

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    if (currentUser && currentUser.id) {
      localStorage.setItem(getStorageKeyForUser(currentUser), JSON.stringify(clean));
    }
  } catch {}
}

async function saveProgressToCloud(progressData) {
  const clean = sanitizeStateObject(progressData);
  persistStateLocally(clean);

  if (!sbClient || !currentUser || isSyncingFromCloud) return;

  hasPendingCloudWrite = false;
  const { error } = await sbClient
    .from('user_progress')
    .upsert(
      {
        user_id: currentUser.id,
        data: clean,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id' }
    );

  if (error) {
    hasPendingCloudWrite = true;
    console.error('خطأ أثناء حفظ التقدم في Supabase:', error.message);
  }
}

function scheduleCloudSave(progressData) {
  const clean = sanitizeStateObject(progressData);
  persistStateLocally(clean);

  if (!sbClient || !currentUser || isSyncingFromCloud) return;

  hasPendingCloudWrite = true;
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    saveProgressToCloud(clean);
  }, 150);
}

function hideManualSyncButtons() {
  document.querySelectorAll('[onclick*="syncProgressNow"], #syncNowBtn, #manualSyncBtn').forEach(btn => {
    btn.classList.add('hidden');
    btn.style.display = 'none';
  });
}

async function syncProgressNow() {
  saveState();
  if (currentUser && sbClient) {
    await saveProgressToCloud(state);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    persistStateLocally(state);
    if (hasPendingCloudWrite && currentUser && sbClient) {
      clearTimeout(cloudSyncTimer);
      saveProgressToCloud(state);
    }
  }
});

window.addEventListener('beforeunload', () => {
  persistStateLocally(state);
  if (hasPendingCloudWrite && currentUser && sbClient) {
    clearTimeout(cloudSyncTimer);
    saveProgressToCloud(state);
  }
});

async function loadCloudProgress(userId) {
  if (!sbClient || !userId) return null;

  const { data, error } = await sbClient
    .from('user_progress')
    .select('data')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error('خطأ أثناء جلب التقدم من Supabase:', error.message);
    return null;
  }

  if (data && data.data && typeof data.data === 'object' && Object.keys(data.data).length > 0) {
    return data.data;
  }

  return null;
}

async function applyCloudProgressToPlatform(user) {
  if (!user) return;

  isSyncingFromCloud = true;
  try {
    let localUserRaw = null;
    try {
      const savedForUser = localStorage.getItem(getStorageKeyForUser(user));
      if (savedForUser) {
        localUserRaw = JSON.parse(savedForUser);
      }
    } catch {}

    const cloudRaw = await loadCloudProgress(user.id);
    const chosenRaw = cloudRaw || localUserRaw;

    if (chosenRaw) {
      const normalized = sanitizeStateObject(chosenRaw);
      if (!normalized.profile.name && user.email) {
        normalized.profile.name = user.email.split('@')[0];
      }
      normalized.onboarded = true;
      state = normalized;
      forceAuthGateScreen = false;
      persistStateLocally(state);
      applyAppearance();
      syncScreens({ scrollTop: false });
    } else {
      const hasCurrentProgress = Boolean(
        state &&
        (
          state.onboarded ||
          (state.profile && state.profile.name) ||
          (state.profile && state.profile.avatar) ||
          state.completedLessons.length ||
          state.completedQuizzes.length ||
          (state.mistakes.grammar?.length || 0) ||
          (state.mistakes.reading?.length || 0) ||
          (state.mistakes.listening?.length || 0)
        )
      );

      if (hasCurrentProgress) {
        if (!state.profile.name && user.email) {
          state.profile.name = user.email.split('@')[0];
        }
        state.onboarded = true;
        forceAuthGateScreen = false;
        isSyncingFromCloud = false;
        await saveProgressToCloud(state);
        applyAppearance();
        syncScreens({ scrollTop: false });
      } else {
        state = getDefaultState();
        if (user.email) {
          state.profile.name = user.email.split('@')[0];
        }
        forceAuthGateScreen = false;
        guestEnteredSetup = true;
        persistStateLocally(state);
        applyAppearance();
        syncScreens({ scrollTop: false });
      }
    }
  } finally {
    isSyncingFromCloud = false;
  }
}

async function signInWithGoogle() {
  if (!sbClient) {
    showToast('مكتبة Supabase غير متاحة حالياً.');
    return;
  }

  forceAuthGateScreen = false;
  const { error } = await sbClient.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.href.split('#')[0].split('?')[0]
    }
  });

  if (error) {
    console.error('فشل تسجيل الدخول عبر Google:', error.message);
    showToast('تعذر بدء تسجيل الدخول عبر Google.');
  }
}

function setEmailAuthMode(mode) {
  authMode = mode === 'signup' ? 'signup' : 'login';
  const loginTab = document.getElementById('emailTabLogin');
  const signupTab = document.getElementById('emailTabSignup');
  const submitBtn = document.getElementById('emailAuthSubmitBtn');

  if (loginTab) {
    loginTab.className = `flex-1 py-2 px-3 rounded-lg text-xs font-bold cursor-pointer transition ${authMode === 'login' ? 'accent-btn' : 'subtle-box'}`;
  }
  if (signupTab) {
    signupTab.className = `flex-1 py-2 px-3 rounded-lg text-xs font-bold cursor-pointer transition ${authMode === 'signup' ? 'accent-btn' : 'subtle-box'}`;
  }
  if (submitBtn) {
    submitBtn.textContent = authMode === 'signup' ? 'إنشاء حساب جديد' : 'تسجيل الدخول';
  }
  applySectionFade();
}

async function handleEmailPasswordSubmit(e) {
  if (e) e.preventDefault();
  if (!sbClient) {
    showToast('مكتبة Supabase غير متاحة حالياً.');
    return;
  }

  const emailEl = document.getElementById('authEmailInput');
  const passEl = document.getElementById('authPasswordInput');
  const submitBtn = document.getElementById('emailAuthSubmitBtn');

  const email = emailEl ? emailEl.value.trim() : '';
  const password = passEl ? passEl.value : '';

  if (!email || !password) {
    showToast('أدخل البريد الإلكتروني وكلمة المرور.');
    return;
  }

  if (password.length < 6) {
    showToast('كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
    return;
  }

  if (submitBtn) submitBtn.disabled = true;

  try {
    if (authMode === 'signup') {
      const { data, error } = await sbClient.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: window.location.href.split('#')[0].split('?')[0]
        }
      });

      if (error) {
        showToast(error.message || 'تعذر إنشاء الحساب.');
        return;
      }

      if (data?.session?.user) {
        currentUser = data.session.user;
        forceAuthGateScreen = false;
        guestEnteredSetup = true;
        updateAuthUI(currentUser);
        await applyCloudProgressToPlatform(currentUser);
        showToast('تم إنشاء الحساب وتسجيل الدخول بنجاح.');
      } else {
        showToast('تم إنشاء الحساب؛ إذا كان تفعيل البريد مفعلاً فراجع بريدك ثم سجّل دخولك.');
        setEmailAuthMode('login');
      }
    } else {
      const { data, error } = await sbClient.auth.signInWithPassword({
        email,
        password
      });

      if (error) {
        showToast('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
        return;
      }

      if (data?.user) {
        currentUser = data.user;
        forceAuthGateScreen = false;
        guestEnteredSetup = true;
        updateAuthUI(currentUser);
        await applyCloudProgressToPlatform(currentUser);
        showToast('تم تسجيل الدخول واستعادة بيانات حسابك.');
      }
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function signOutUser() {
  if (currentUser) {
    persistStateLocally(state);
    if (sbClient) {
      try {
        await saveProgressToCloud(state);
      } catch {}
    }
  }

  forceAuthGateScreen = true;
  avatarMenuOpen = false;
  currentUser = null;
  guestEnteredSetup = false;
  state = getDefaultState();
  state.onboarded = false;
  state.profile.name = '';

  if (sbClient) {
    try {
      await sbClient.auth.signOut({ scope: 'local' });
    } catch (err) {
      console.error('فشل تسجيل الخروج:', err);
    }
  }

  memoryFallbackState = JSON.parse(JSON.stringify(state));
  setLocalProgress(state);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {}

  const onboarding = document.getElementById('onboardingScreen');
  const mainApp = document.getElementById('mainApp');
  const authGate = document.getElementById('authGateStep');
  const profileSetup = document.getElementById('profileSetupStep');

  if (mainApp) mainApp.classList.add('hidden');
  if (onboarding) onboarding.classList.remove('hidden');
  if (authGate) authGate.classList.remove('hidden');
  if (profileSetup) profileSetup.classList.add('hidden');

  updateAuthUI(null);
  resetScrollToTop();
  showToast('تم تسجيل الخروج؛ عدت إلى صفحة إنشاء الحساب وتسجيل الدخول.');
}

function setOnboardingStep(stepName) {
  const authGate = document.getElementById('authGateStep');
  const profileSetup = document.getElementById('profileSetupStep');
  if (!authGate || !profileSetup) return;

  if (stepName === 'auth' || forceAuthGateScreen) {
    authGate.classList.remove('hidden');
    profileSetup.classList.add('hidden');
    return;
  }

  const showProfile =
    stepName === 'profile' ||
    Boolean(currentUser) ||
    guestEnteredSetup;

  authGate.classList.toggle('hidden', showProfile);
  profileSetup.classList.toggle('hidden', !showProfile);
}

function proceedToProfileSetup() {
  forceAuthGateScreen = false;
  guestEnteredSetup = true;
  setOnboardingStep('profile');
}

function backToAuthGate() {
  forceAuthGateScreen = true;
  guestEnteredSetup = false;
  setOnboardingStep('auth');
}

function updateAuthUI(user) {
  const statusEl = document.getElementById('auth-status');
  const topBadgeEl = document.getElementById('topbarAccountBadge');
  const loginBtn = document.getElementById('google-login-btn');
  const logoutBtn = document.getElementById('logout-btn');

  if (user && !forceAuthGateScreen) {
    guestEnteredSetup = true;
  }

  const label = user ? (user.email || 'حساب متصل') : 'وضع الزائر (محلي)';
  if (statusEl) {
    statusEl.textContent = label;
  }
  if (topBadgeEl) {
    topBadgeEl.textContent = user ? (user.email || 'حساب متصل') : 'وضع الزائر';
  }
  if (loginBtn) {
    loginBtn.style.display = user ? 'none' : 'block';
  }
  if (logoutBtn) {
    logoutBtn.style.setProperty('display', 'inline-flex', 'important');
    logoutBtn.style.setProperty('background-color', '#dc2626', 'important');
    logoutBtn.style.setProperty('color', '#ffffff', 'important');
    logoutBtn.style.setProperty('border', '1px solid #ef4444', 'important');
  }

  hideManualSyncButtons();

  if (!state.onboarded) {
    setOnboardingStep(forceAuthGateScreen ? 'auth' : (user || guestEnteredSetup ? 'profile' : 'auth'));
  }
}

async function initAuthAndCloudSync() {
  document.getElementById('google-login-btn')?.addEventListener('click', signInWithGoogle);
  document.getElementById('logout-btn')?.addEventListener('click', signOutUser);
  document.getElementById('emailAuthForm')?.addEventListener('submit', handleEmailPasswordSubmit);
  setEmailAuthMode(authMode);
  hideManualSyncButtons();

  if (!sbClient) {
    updateAuthUI(null);
    return;
  }

  const { data: { session } } = await sbClient.auth.getSession();
  currentUser = session?.user || null;
  updateAuthUI(currentUser);

  if (currentUser && !forceAuthGateScreen) {
    await applyCloudProgressToPlatform(currentUser);
  }

  sbClient.auth.onAuthStateChange(async (event, newSession) => {
    if (event === 'SIGNED_OUT' || forceAuthGateScreen) {
      currentUser = null;
      updateAuthUI(null);
      setOnboardingStep('auth');
      return;
    }

    currentUser = newSession?.user || null;
    updateAuthUI(currentUser);

    if (currentUser) {
      await applyCloudProgressToPlatform(currentUser);
    }
  });
}
// ===============================================================

/* =====================================================================
   منطق المنصة والتخزين المحلي والاختبار المستقل وبنك الأخطاء
===================================================================== */
let memoryFallbackState = null;

function getDefaultState() {
  const defaultExam = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
  return {
    onboarded: false,
    profile: { name: '', examDate: defaultExam, plan: 'month', avatar: '' },
    appearance: { mode: 'dark', accent: DEFAULT_ACCENT_COLOR },
    completedLessons: [],
    completedQuizzes: [],
    listenedLessons: [],
    mistakes: {
      grammar: [],
      reading: [],
      listening: []
    }
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || memoryFallbackState;
    if (!raw) return getDefaultState();
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return sanitizeStateObject(parsed);
  } catch (e) {
    return getDefaultState();
  }
}

let state = loadState();
let activeNav = 'dashboard';
let activePlanSection = 'grammar';
let expandedLessonId = null;
let activeMistakeTab = 'grammar';
let currentResetCode = generateVerificationCode();
let pendingCompleteLessonId = null;

let runnerSession = null;
let runnerTimerInterval = null;
let runnerElapsedSeconds = 0;
let appearanceRafId = null;
let lastThemeKey = '';

function resetScrollToTop() {
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;

  const mainApp = document.getElementById('mainApp');
  if (mainApp) mainApp.scrollTop = 0;

  const viewsParent = getViewsParentContainer();
  if (viewsParent) viewsParent.scrollTop = 0;

  const sidebar = document.getElementById('sidebar') || document.querySelector('aside');
  if (sidebar) sidebar.scrollTop = 0;
}

function saveState() {
  persistStateLocally(state);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    scheduleCloudSave(state);
    return true;
  } catch (e) {
    scheduleCloudSave(state);
    showToast('تعذر الحفظ الدائم في المتصفح؛ تأكد أنك لست في التصفح الخاص.');
    return false;
  }
}

function generateVerificationCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

/* =====================================================================
   الثيم: ألوان مبنية من لون المنصة (#375b9a) + أزرار مسطحة + فيد خلفية
===================================================================== */
function isDarkThemeActive() {
  return state.appearance.mode !== 'light';
}

function hexToRgb(hex) {
  const clean = (hex || DEFAULT_ACCENT_COLOR).replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 55, g: 91, b: 154 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHex(r, g, b) {
  const c = v => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [c(r), c(g), c(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function hexToHsl(hex) {
  const { r, g, b } = hexToRgb(hex);
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const d = max - min;
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === R) h = (G - B) / d + (G < B ? 6 : 0);
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255);
}

function hsla(h, s, l, a) {
  const alpha = a === undefined ? 1 : a;
  return 'hsla(' + Math.round(h) + ', ' + s + '%, ' + l + '%, ' + alpha + ')';
}

function getPalette() {
  const dark = isDarkThemeActive();
  const hsl = hexToHsl(state.appearance.accent);
  const h = hsl.h;
  const sat = Math.max(45, Math.min(hsl.s + 10, 72));

  if (dark) {
    return {
      dark: true,
      h: h,
      accent: hslToHex(h, sat, 50),
      accentHover: hslToHex(h, sat, 56),
      text: hslToHex(h, 85, 74),
      onAccent: '#ffffff',
      textSecondary: hslToHex(h, 25, 78),
      textMuted: hslToHex(h, 18, 62),
      border: hsla(h, 30, 40, 0.20),
      bgSolid: hsla(h, 42, 6),
      pageGlow:
        'radial-gradient(900px 520px at 85% -10%, ' + hsla(h, 75, 38, 0.30) + ', transparent 62%), ' +
        'radial-gradient(760px 520px at 0% 0%, ' + hsla(h + 25, 65, 32, 0.16) + ', transparent 60%), ' +
        'linear-gradient(180deg, ' + hsla(h, 42, 10) + ' 0%, ' + hsla(h, 42, 5) + ' 100%)',
      sidebarBg: hsla(h, 40, 7),
      cardBg: hsla(h, 32, 10),
      subtleBg: hsla(h, 30, 13),
      priBg: hslToHex(h, sat - 8, 40),
      priHover: hslToHex(h, sat - 8, 45),
      secBg: hsla(h, 40, 60, 0.07),
      secHover: hsla(h, 40, 60, 0.13),
      secText: hslToHex(h, 45, 90),
      soft: hsla(h, 60, 50, 0.16),
      softBorder: hsla(h, 70, 62, 0.35)
    };
  }

  return {
    dark: false,
    h: h,
    accent: hslToHex(h, sat, 42),
    accentHover: hslToHex(h, sat, 36),
    text: hslToHex(h, 70, 30),
    onAccent: '#ffffff',
    textSecondary: hslToHex(h, 25, 28),
    textMuted: hslToHex(h, 15, 42),
    border: hsla(h, 30, 40, 0.18),
    bgSolid: hsla(h, 40, 96),
    pageGlow:
      'radial-gradient(900px 520px at 85% -10%, ' + hsla(h, 80, 82, 0.55) + ', transparent 62%), ' +
      'radial-gradient(760px 520px at 0% 0%, ' + hsla(h + 25, 70, 88, 0.50) + ', transparent 60%), ' +
      'linear-gradient(180deg, ' + hsla(h, 40, 97) + ' 0%, ' + hsla(h, 30, 94) + ' 100%)',
    sidebarBg: hsla(h, 40, 98),
    cardBg: '#ffffff',
    subtleBg: hsla(h, 40, 96),
    priBg: hslToHex(h, sat - 8, 42),
    priHover: hslToHex(h, sat - 8, 37),
    secBg: hsla(h, 40, 40, 0.06),
    secHover: hsla(h, 40, 40, 0.11),
    secText: hslToHex(h, 50, 22),
    soft: hsla(h, 60, 45, 0.10),
    softBorder: hsla(h, 60, 45, 0.30)
  };
}

function injectThemeStyles() {
  if (document.getElementById('platformThemeStyles')) return;
  const style = document.createElement('style');
  style.id = 'platformThemeStyles';
  style.textContent = `
    html, body { background-color: var(--bg-solid, #080d17) !important; background-image: none !important; max-width: 100%; overflow-x: hidden; }
    body::before {
      content: ''; position: fixed; inset: 0; z-index: 0;
      pointer-events: none; background: var(--page-glow);
    }
    #mainApp, #onboardingScreen { position: relative; z-index: 1; background: transparent !important; max-width: 100%; overflow-x: hidden; }

    input, select, textarea {
      box-sizing: border-box !important;
      max-width: 100% !important;
      min-width: 0 !important;
    }
    input[type="date"] {
      display: block !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      -webkit-appearance: none;
      appearance: none;
      text-align: right;
    }
    @media (max-width: 640px) {
      input[type="date"] {
        font-size: 13px !important;
        padding-left: 10px !important;
        padding-right: 10px !important;
      }
    }

    #sidebar, aside {
      background: var(--sidebar-bg) !important;
      border-color: var(--ui-border) !important;
    }

    .surface-card:not([data-completed-lesson="1"]) {
      background: var(--card-bg) !important;
      border: 1px solid var(--ui-border) !important;
      box-shadow: none !important;
    }
    .subtle-box:not(button):not(a):not([data-completed-lesson="1"]) {
      background: var(--subtle-bg) !important;
      border: 1px solid var(--ui-border) !important;
    }

    .accent-btn, .nav-btn, button.subtle-box, a.subtle-box, .elevated-box,
    .plan-tab-btn, .mistake-tab-btn, .ob-plan-btn {
      background-image: none !important;
      box-shadow: none !important;
      text-shadow: none !important;
      border-radius: 12px;
      font-weight: 600;
      transition: background-color .15s ease, border-color .15s ease, color .15s ease;
    }

    .accent-btn {
      background-color: var(--pri-bg) !important;
      color: #fff !important;
      border: 1px solid transparent !important;
    }
    .accent-btn:hover:not(:disabled) { background-color: var(--pri-hover) !important; }

    button.subtle-box, a.subtle-box, .elevated-box,
    .plan-tab-btn:not(.accent-btn), .mistake-tab-btn:not(.accent-btn), .ob-plan-btn:not(.accent-btn) {
      background-color: var(--sec-bg) !important;
      color: var(--sec-text) !important;
      border: 1px solid var(--ui-border) !important;
    }
    button.subtle-box:hover:not(:disabled), a.subtle-box:hover, .elevated-box:hover:not(:disabled),
    .plan-tab-btn:not(.accent-btn):hover, .mistake-tab-btn:not(.accent-btn):hover {
      background-color: var(--sec-hover) !important;
    }

    .nav-btn {
      background-color: transparent !important;
      color: var(--text-secondary) !important;
      border: 1px solid transparent !important;
    }
    .nav-btn:hover { background-color: var(--sec-bg) !important; }
    .nav-btn.nav-item-active {
      background-color: var(--soft) !important;
      color: var(--accent-text) !important;
      border-color: var(--soft-border) !important;
    }

    #logout-btn {
      background-color: #dc2626 !important;
      color: #ffffff !important;
      border: 1px solid #ef4444 !important;
    }
    #logout-btn:hover {
      background-color: #b91c1c !important;
    }

    .accent-btn:active:not(:disabled) { transform: scale(.98); }
    button:focus-visible, a:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 2px; }
  `;
  document.head.appendChild(style);
}

function applySectionFade() {
  injectThemeStyles();

  const key = state.appearance.mode + '|' + state.appearance.accent;
  if (key === lastThemeKey) return;
  lastThemeKey = key;

  const p = getPalette();
  const root = document.documentElement.style;
  root.setProperty('--bg-solid', p.bgSolid);
  root.setProperty('--page-glow', p.pageGlow);
  root.setProperty('--sidebar-bg', p.sidebarBg);
  root.setProperty('--card-bg', p.cardBg);
  root.setProperty('--subtle-bg', p.subtleBg);
  root.setProperty('--ui-border', p.border);
  root.setProperty('--pri-bg', p.priBg);
  root.setProperty('--pri-hover', p.priHover);
  root.setProperty('--sec-bg', p.secBg);
  root.setProperty('--sec-hover', p.secHover);
  root.setProperty('--sec-text', p.secText);
  root.setProperty('--soft', p.soft);
  root.setProperty('--soft-border', p.softBorder);

  root.setProperty('--fade-card-bg', p.cardBg);
  root.setProperty('--fade-subtle-bg', p.subtleBg);
  root.setProperty('--fade-border', p.border);
}

function stabilizeSidebarSurface() {}

function applyAppearance() {
  const mode = state.appearance.mode === 'light' ? 'light' : 'dark';
  const root = document.documentElement.style;
  document.documentElement.classList.toggle('dark', mode === 'dark');

  const p = getPalette();

  root.setProperty('--accent', p.accent);
  root.setProperty('--accent-hover', p.accentHover);
  root.setProperty('--accent-text', p.text);
  root.setProperty('--accent-soft', hsla(p.h, 60, p.dark ? 50 : 45, p.dark ? 0.18 : 0.10));
  root.setProperty('--accent-border', hsla(p.h, 70, p.dark ? 62 : 45, p.dark ? 0.45 : 0.30));
  root.setProperty('--on-accent', p.onAccent);
  root.setProperty('--text-secondary', p.textSecondary);
  root.setProperty('--text-muted', p.textMuted);
  root.setProperty('--border-color', p.border);

  applySectionFade();
  renderSettingsUI();
}

function scheduleAppearanceUpdate() {
  if (appearanceRafId) {
    cancelAnimationFrame(appearanceRafId);
  }
  appearanceRafId = requestAnimationFrame(() => {
    appearanceRafId = null;
    applyAppearance();
  });
}

function setThemeMode(mode) {
  state.appearance.mode = mode;
  saveState();
  scheduleAppearanceUpdate();
}

function setAccentColor(hex) {
  if (!hex || state.appearance.accent === hex) return;
  state.appearance.accent = hex;
  saveState();
  scheduleAppearanceUpdate();
}

/* =====================================================================
   التنقل والقوائم (اختبارات محاكية + روابط تهمك فوق الإعدادات) + BETA
===================================================================== */
function showToast(msg) {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toastMessage');
  if (!toast || !toastMsg) return;
  toastMsg.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(window.__toastTimeout);
  window.__toastTimeout = setTimeout(() => toast.classList.add('hidden'), 2800);
}

function findTopBrandTargets() {
  const targets = new Set();
  const allEls = Array.from(document.querySelectorAll('header *, nav *, aside *, #mainApp *'));

  allEls.forEach(el => {
    if (el.closest('#hatemBottomFooter')) return;
    const directText = Array.from(el.childNodes)
      .filter(n => n.nodeType === Node.TEXT_NODE)
      .map(n => n.textContent || '')
      .join(' ')
      .trim();

    if (
      el.matches('[data-brand-home], #brandTitle, #appTitle, #topBrandTitle') ||
      directText.includes('منصة ستيب')
    ) {
      const clickable = el.closest('a, button') || el;
      targets.add(clickable);
    }
  });

  return Array.from(targets);
}

function getTelegramIconSvg(sizeClass = 'w-4 h-4') {
  return `
    <svg class="${sizeClass} shrink-0 text-sky-400" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.944 4.668a1.5 1.5 0 0 0-1.63-.242L3.168 11.04a1.5 1.5 0 0 0 .113 2.83l4.39 1.463 1.664 5.202a1.5 1.5 0 0 0 2.548.59l2.448-2.515 4.46 3.274a1.5 1.5 0 0 0 2.365-.91l2.24-13.44a1.5 1.5 0 0 0-.4-1.556zM9.67 14.51l8.53-6.48-6.46 7.89-.25 3.1-1.82-4.51z"/>
    </svg>
  `;
}

function getWhatsAppOrPhoneIconSvg(sizeClass = 'w-4 h-4') {
  return `
    <svg class="${sizeClass} shrink-0" style="color: var(--accent-text);" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
    </svg>
  `;
}

function getTelegramMarkHtml() {
  return `
    <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-400/35 shrink-0" title="تيليجرام">
      ${getTelegramIconSvg('w-3.5 h-3.5')}
      <span>تيليجرام</span>
    </span>
  `;
}

function applyBetaBadgeNextToPlatformName() {
  findTopBrandTargets().forEach(target => {
    const labelEl = target.matches('[data-brand-home], #brandTitle, #appTitle, #topBrandTitle')
      ? target
      : (target.querySelector('[data-brand-home], #brandTitle, #appTitle, #topBrandTitle') || target);

    if (!labelEl || labelEl.querySelector('[data-platform-beta="1"]')) return;
    const text = (labelEl.textContent || '').trim();
    if (!text.includes('منصة ستيب')) return;

    const betaSpan = document.createElement('span');
    betaSpan.dataset.platformBeta = '1';
    betaSpan.className = 'font-en text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full accent-badge align-middle mr-1.5';
    betaSpan.textContent = 'BETA';

    const textNode = Array.from(labelEl.childNodes).find(
      n => n.nodeType === Node.TEXT_NODE && (n.textContent || '').includes('منصة ستيب')
    );

    if (textNode) {
      textNode.textContent = (textNode.textContent || '').replace(/\s*BETA\s*/gi, ' ').trim() + ' ';
      labelEl.insertBefore(betaSpan, textNode.nextSibling);
    } else if (!text.endsWith('BETA')) {
      labelEl.appendChild(betaSpan);
    }
  });
}

function bindTopTitleToDashboard() {
  applyBetaBadgeNextToPlatformName();
  findTopBrandTargets().forEach(target => {
    if (target.dataset.homeBound === '1') return;
    target.dataset.homeBound = '1';
    target.classList.add('cursor-pointer');
    target.setAttribute('title', 'العودة إلى الصفحة الرئيسية');
    target.addEventListener('click', (e) => {
      e.preventDefault();
      navigateTo('dashboard');
    }, true);
  });
}

document.addEventListener('click', (e) => {
  const brandMatch = findTopBrandTargets().find(target => target === e.target || target.contains(e.target));
  if (brandMatch) {
    e.preventDefault();
    navigateTo('dashboard');
  }

  if (avatarMenuOpen && !e.target.closest('#profileAvatarInteractiveSlot')) {
    avatarMenuOpen = false;
    renderProfileAvatarMenuOnly();
  }
}, true);

function syncScreens(options = {}) {
  const shouldScrollTop = options.scrollTop !== false;
  const onboarding = document.getElementById('onboardingScreen');
  const mainApp = document.getElementById('mainApp');
  if (!onboarding || !mainApp) return;

  if (!state.onboarded || forceAuthGateScreen) {
    onboarding.classList.remove('hidden');
    mainApp.classList.add('hidden');
    const nameEl = document.getElementById('userNameInput');
    const dateEl = document.getElementById('examDateInput');
    if (nameEl) nameEl.value = state.profile.name || '';
    if (dateEl) dateEl.value = state.profile.examDate || '';
    setOnboardingStep(forceAuthGateScreen ? 'auth' : (currentUser || guestEnteredSetup ? 'profile' : 'auth'));
    applySectionFade();
  } else {
    onboarding.classList.add('hidden');
    mainApp.classList.remove('hidden');
    bindTopTitleToDashboard();
    mountCleanFooterInsideContentArea();
    renderAll();
  }
  syncAllUserAvatarsEverywhere();
  updateAuthUI(currentUser);
  hideManualSyncButtons();
  if (shouldScrollTop) {
    resetScrollToTop();
  }
}

const LINK_SECTION_ICON_SVG = `
  <svg data-links-icon="1" class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
  </svg>
`;

const MOCK_SECTION_ICON_SVG = `
  <svg data-mocks-icon="1" class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
  </svg>
`;

function getViewsParentContainer() {
  const dash = document.getElementById('view-dashboard');
  return dash ? dash.parentElement : null;
}

function ensureExtraViewsExist() {
  const parent = getViewsParentContainer();
  if (!parent) return;

  if (!document.getElementById('view-mocks')) {
    const mocksSection = document.createElement('section');
    mocksSection.id = 'view-mocks';
    mocksSection.className = 'hidden space-y-6';
    mocksSection.innerHTML = `
      <div class="surface-card rounded-2xl p-6 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-start gap-3.5">
            <div class="subtle-box p-2.5 rounded-xl shrink-0">
              ${MOCK_SECTION_ICON_SVG}
            </div>
            <div class="space-y-1">
              <h2 class="text-xl font-bold">اختبارات محاكية</h2>
              <p class="text-xs sm:text-sm" style="color: var(--text-muted);">معاينة أولية لفكرة الاختبارات المحاكية.</p>
            </div>
          </div>
          <span class="text-xs font-bold px-3 py-1 rounded-full border border-amber-400/35 bg-amber-500/15 text-amber-300">
            قيد الإنشاء
          </span>
        </div>

        <div class="subtle-box rounded-xl p-4 space-y-2">
          <div class="text-sm font-bold">هذا القسم قيد الإنشاء حالياً</div>
          <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">
            تمت إضافة تبويب <strong>اختبارات محاكية</strong> لتوضيح التصور المخطط له قبل تفعيل النماذج التفاعلية الكاملة (مؤقت اختبار كامل، توزيع الأسئلة حسب الأقسام، وتقرير الأداء النهائي).
          </p>
        </div>
      </div>

      <div id="mockExamsGrid" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>
    `;
    parent.appendChild(mocksSection);
  }

  if (!document.getElementById('view-links')) {
    const linksSection = document.createElement('section');
    linksSection.id = 'view-links';
    linksSection.className = 'hidden space-y-6';
    linksSection.innerHTML = `
      <div class="surface-card rounded-2xl p-6 flex items-start gap-3.5">
        <div class="subtle-box p-2.5 rounded-xl shrink-0">
          ${LINK_SECTION_ICON_SVG}
        </div>
        <div class="space-y-1">
          <h2 class="text-xl font-bold">روابط تهمك</h2>
          <p class="text-xs sm:text-sm" style="color: var(--text-muted);">مجموعات وقنوات وقنوات تواصل مفيدة لاختبار ستيب.</p>
        </div>
      </div>
      <div id="importantLinksGrid" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>
    `;
    parent.appendChild(linksSection);
  }
}

function positionLinksAboveSettings(navContainer) {
  if (!navContainer) return;
  const linksBtn = navContainer.querySelector('.nav-btn[data-nav="links"]');
  const settingsBtn = navContainer.querySelector('.nav-btn[data-nav="settings"]');
  if (linksBtn && settingsBtn && linksBtn !== settingsBtn) {
    navContainer.insertBefore(linksBtn, settingsBtn);
  }
}

function ensureExtraNavButtonsExist() {
  const sampleBtn = document.querySelector('.nav-btn');
  const navContainer = sampleBtn?.parentElement;
  const baseBtnClass = sampleBtn
    ? `${sampleBtn.className.replace('nav-item-active', '').trim()} flex items-center gap-3 py-3 px-4`
    : 'nav-btn w-full text-right py-3 px-4 rounded-xl text-sm font-semibold flex items-center gap-3 cursor-pointer';

  let mocksBtn = document.querySelector('.nav-btn[data-nav="mocks"]');
  if (!mocksBtn) {
    mocksBtn = Array.from(document.querySelectorAll('.nav-btn')).find(btn =>
      (btn.textContent || '').includes('اختبارات محاكية')
    );
    if (mocksBtn && !mocksBtn.dataset.nav) {
      mocksBtn.dataset.nav = 'mocks';
    }
  }

  if (!mocksBtn && navContainer) {
    mocksBtn = document.createElement('button');
    mocksBtn.type = 'button';
    mocksBtn.dataset.nav = 'mocks';
    mocksBtn.className = baseBtnClass;
    mocksBtn.innerHTML = `
      ${MOCK_SECTION_ICON_SVG}
      <span>اختبارات محاكية</span>
    `;
    const mistakesBtn = navContainer.querySelector('.nav-btn[data-nav="mistakes"]');
    if (mistakesBtn && mistakesBtn.nextSibling) {
      navContainer.insertBefore(mocksBtn, mistakesBtn.nextSibling);
    } else {
      navContainer.appendChild(mocksBtn);
    }
  } else if (mocksBtn && !mocksBtn.querySelector('svg')) {
    mocksBtn.insertAdjacentHTML('afterbegin', MOCK_SECTION_ICON_SVG);
  }

  let existingLinksBtn = document.querySelector('.nav-btn[data-nav="links"]');
  if (!existingLinksBtn) {
    existingLinksBtn = Array.from(document.querySelectorAll('.nav-btn')).find(btn =>
      (btn.textContent || '').includes('روابط تهمك')
    );
    if (existingLinksBtn && !existingLinksBtn.dataset.nav) {
      existingLinksBtn.dataset.nav = 'links';
    }
  }

  if (existingLinksBtn) {
    const existingSvg = existingLinksBtn.querySelector('svg');
    if (existingSvg) {
      if (!existingSvg.dataset.linksIcon) {
        existingSvg.outerHTML = LINK_SECTION_ICON_SVG;
      } else {
        existingSvg.style.color = 'var(--text-secondary)';
      }
    } else {
      existingLinksBtn.insertAdjacentHTML('afterbegin', LINK_SECTION_ICON_SVG);
    }
  } else if (navContainer) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.nav = 'links';
    btn.className = baseBtnClass;
    btn.innerHTML = `
      ${LINK_SECTION_ICON_SVG}
      <span>روابط تهمك</span>
    `;
    navContainer.appendChild(btn);
  }

  positionLinksAboveSettings(navContainer);
}

function navigateTo(view) {
  avatarMenuOpen = false;
  ensureExtraViewsExist();
  ensureExtraNavButtonsExist();
  bindTopTitleToDashboard();
  activeNav = view;
  ['dashboard', 'plan', 'mistakes', 'mocks', 'links', 'profile', 'settings'].forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) {
      el.classList.toggle('hidden', v !== view);
      if (v === view) {
        el.scrollTop = 0;
        el.classList.remove('view-enter');
        void el.offsetWidth;
        el.classList.add('view-enter');
      }
    }
  });
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('nav-item-active', btn.dataset.nav === view);
  });
  closeSidebar();
  mountCleanFooterInsideContentArea();
  renderAll();
  resetScrollToTop();
}

function openSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebarBackdrop');
  if (sb) sb.classList.remove('translate-x-full');
  if (bd) bd.classList.remove('hidden');
  stabilizeSidebarSurface();
  applySectionFade();
}

function closeSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebarBackdrop');
  if (sb) sb.classList.add('translate-x-full');
  if (bd) bd.classList.add('hidden');
}

/* =====================================================================
   تذييل واحد نظيف بأيقونة التيليجرام والعبارة الجديدة أسفله
===================================================================== */
function hideLegacyCreditCardsSafely() {
  const mainApp = document.getElementById('mainApp');
  if (!mainApp) return;

  mainApp.querySelectorAll('.surface-card, .subtle-box, footer').forEach(el => {
    if (el.id === 'hatemBottomFooter' || el.closest('#hatemBottomFooter')) return;
    if (el.id === 'importantLinksGrid' || el.closest('#importantLinksGrid')) return;
    if (el.matches('section[id^="view-"]') || el.querySelector('section[id^="view-"]')) return;

    const txt = (el.textContent || '').trim();
    if (
      txt.includes('إعداد وتطوير: حاتم') ||
      txt.includes('إعداد وتطوير حاتم') ||
      txt.includes('تم برمجة وتطوير هذه المنصة بمساعدة الذكاء الاصطناعي') ||
      txt.includes('في حال وجود اي خطا برمجي')
    ) {
      el.classList.add('hidden');
    }
  });
}

function mountCleanFooterInsideContentArea() {
  hideLegacyCreditCardsSafely();

  const viewsParent = getViewsParentContainer();
  if (!viewsParent) return;

  const tgIcon = getTelegramIconSvg('w-4 h-4');
  const phoneIcon = getWhatsAppOrPhoneIconSvg('w-4 h-4');

  let footer = document.getElementById('hatemBottomFooter');
  if (!footer) {
    footer = document.createElement('footer');
    footer.id = 'hatemBottomFooter';
    footer.className = 'mt-8 pt-2';
    viewsParent.appendChild(footer);
  } else if (footer.parentElement !== viewsParent || viewsParent.lastElementChild !== footer) {
    viewsParent.appendChild(footer);
  }

  footer.innerHTML = `
    <div class="surface-card rounded-2xl p-5 sm:p-6 space-y-4 text-center">
      <div class="font-bold text-sm sm:text-base">إعداد وتطوير: حاتم</div>

      <div class="flex flex-wrap items-center justify-center gap-3">
        <a
          href="https://t.me/STEP_5117"
          target="_blank"
          rel="noopener noreferrer"
          class="subtle-box px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 hover:opacity-90 transition"
        >
          ${tgIcon}
          <span>قروب مناقشة ومساعدة STEP (@STEP_5117)</span>
        </a>

        <a
          href="https://t.me/iihatem49"
          target="_blank"
          rel="noopener noreferrer"
          class="subtle-box px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 hover:opacity-90 transition"
        >
          ${tgIcon}
          <span>تيليجرام: @iihatem49</span>
        </a>

        <a
          href="https://wa.me/966548259577"
          target="_blank"
          rel="noopener noreferrer"
          class="subtle-box px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 hover:opacity-90 transition"
        >
          ${phoneIcon}
          <span>واتساب: 0548259577</span>
        </a>
      </div>

      <div class="subtle-box rounded-xl px-4 py-3 text-xs leading-relaxed" style="color: var(--text-secondary);">
        في حال وجود اي خطا برمجي او مشكلة الرجاء التواصل مع
        <a href="https://t.me/iihatem49" target="_blank" rel="noopener noreferrer" dir="ltr" class="font-en font-semibold underline inline-flex items-center gap-1 mx-1 align-middle" style="color: var(--accent-text);">
          ${getTelegramIconSvg('w-3.5 h-3.5')}
          <span>[telegram : @iihatem49]</span>
        </a>
      </div>
    </div>
  `;

  applySectionFade();
}

/* =====================================================================
   لون أخضر أخف وعصري لإنجاز الدرس + زر تحديد كمكتمل خفيف غير غامق
===================================================================== */
function getCompletedLessonVisuals(isCompleted) {
  if (!isCompleted) {
    return {
      cardStyle: '',
      badgeHtml: '',
      titleClass: '',
      completeBtnStyle: ''
    };
  }

  const dark = isDarkThemeActive();
  return {
    cardStyle: dark
      ? 'border: 1px solid rgba(52, 211, 153, 0.30); background: linear-gradient(125deg, rgba(16, 185, 129, 0.09) 0%, rgba(15, 23, 42, 0.85) 70%);'
      : 'border: 1px solid rgba(5, 150, 105, 0.26); background: linear-gradient(125deg, rgba(16, 185, 129, 0.06) 0%, rgba(240, 253, 250, 0.96) 72%);',
    badgeHtml: dark
      ? '<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 text-emerald-300 inline-flex items-center gap-1"><span>✓</span><span>منجز</span></span>'
      : '<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border border-emerald-600/25 bg-emerald-50 text-emerald-800 inline-flex items-center gap-1"><span>✓</span><span>منجز</span></span>',
    titleClass: dark ? 'text-emerald-200' : 'text-emerald-900',
    completeBtnStyle: dark
      ? 'background-color: rgba(148, 163, 184, 0.12); color: #a7f3d0; border: 1px solid rgba(52, 211, 153, 0.28);'
      : 'background-color: rgba(15, 23, 42, 0.04); color: #065f46; border: 1px solid rgba(5, 150, 105, 0.24);'
  };
}

function getUncompletedActionBtnStyle() {
  const dark = isDarkThemeActive();
  return dark
    ? 'background-color: rgba(148, 163, 184, 0.09); color: var(--text-secondary); border: 1px solid rgba(148, 163, 184, 0.22);'
    : 'background-color: rgba(15, 23, 42, 0.03); color: var(--text-secondary); border: 1px solid rgba(15, 23, 42, 0.14);';
}

/* =====================================================================
   نافذة تأكيد الإنجاز لمن لم يحل الكويز (خلفية صلبة غير شفافة)
===================================================================== */
function ensureUnfinishedQuizModal() {
  if (document.getElementById('unsolvedQuizConfirmModal')) return;
  const dark = isDarkThemeActive();
  const modal = document.createElement('div');
  modal.id = 'unsolvedQuizConfirmModal';
  modal.className = 'hidden fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75';
  modal.innerHTML = `
    <div id="unsolvedQuizConfirmBox" style="background-color: ${dark ? '#111827' : '#ffffff'}; color: ${dark ? '#f8fafc' : '#0f172a'}; border: 1px solid rgba(251, 191, 36, 0.45);" class="w-full max-w-md rounded-2xl p-6 space-y-5 shadow-2xl">
      <div class="space-y-2">
        <span class="inline-block text-xs font-bold px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/35">تنبيه قبل الإنجاز</span>
        <h3 class="text-lg font-bold">أنت لم تحل الكويز بعد</h3>
        <p class="text-sm leading-relaxed" style="color: ${dark ? '#cbd5e1' : '#334155'};">
          أنت لم تحل الكويز بعد، هل متأكد تبي تحطه كمنجز؟
        </p>
      </div>
      <div class="flex items-center justify-end gap-2.5">
        <button
          type="button"
          onclick="cancelMarkLessonComplete()"
          class="elevated-box px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
        >
          إلغاء
        </button>
        <button
          type="button"
          onclick="confirmMarkLessonComplete()"
          class="accent-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
        >
          نعم، حطه كمنجز
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
}

function syncUnfinishedQuizModalTheme() {
  const box = document.getElementById('unsolvedQuizConfirmBox');
  if (!box) return;
  const dark = isDarkThemeActive();
  box.style.backgroundColor = dark ? '#111827' : '#ffffff';
  box.style.color = dark ? '#f8fafc' : '#0f172a';
  const desc = box.querySelector('p');
  if (desc) desc.style.color = dark ? '#cbd5e1' : '#334155';
}

function findLessonById(lessonId) {
  return getAllLessonsFlat().find(u => u.id === lessonId) || null;
}

function openUnfinishedQuizModal(lessonId) {
  ensureUnfinishedQuizModal();
  syncUnfinishedQuizModalTheme();
  pendingCompleteLessonId = lessonId;
  const modal = document.getElementById('unsolvedQuizConfirmModal');
  if (modal) modal.classList.remove('hidden');
}

function cancelMarkLessonComplete() {
  pendingCompleteLessonId = null;
  const modal = document.getElementById('unsolvedQuizConfirmModal');
  if (modal) modal.classList.add('hidden');
}

function confirmMarkLessonComplete() {
  const id = pendingCompleteLessonId;
  cancelMarkLessonComplete();
  if (id) {
    commitLessonCompleteToggle(id);
  }
}

/* =====================================================================
   نافذة تقرير الكويز بعد الانتهاء (الدرجة + الوقت + كلام مناسب)
===================================================================== */
function ensureQuizReportModal() {
  if (document.getElementById('quizReportModal')) return;
  const dark = isDarkThemeActive();
  const modal = document.createElement('div');
  modal.id = 'quizReportModal';
  modal.className = 'hidden fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75';
  modal.innerHTML = `
    <div id="quizReportModalBox" style="background-color: ${dark ? '#111827' : '#ffffff'}; color: ${dark ? '#f8fafc' : '#0f172a'}; border: 1px solid var(--fade-border);" class="w-full max-w-lg rounded-2xl p-6 space-y-5 shadow-2xl">
      <div class="flex items-start justify-between gap-3">
        <div class="space-y-1">
          <span id="reportSectionBadge" class="accent-badge inline-block text-xs font-semibold px-2.5 py-0.5 rounded-full"></span>
          <h3 id="reportQuizTitle" class="text-lg sm:text-xl font-bold">تقرير الكويز</h3>
        </div>
        <button
          type="button"
          onclick="closeQuizReportModal()"
          class="elevated-box px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
        >
          إغلاق
        </button>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="subtle-box rounded-xl p-4 space-y-1">
          <div class="text-xs" style="color: var(--text-muted);">الدرجة</div>
          <div id="reportScoreValue" class="text-xl sm:text-2xl font-extrabold" style="color: var(--accent-text);"></div>
          <div id="reportScorePct" class="text-xs font-semibold" style="color: var(--text-secondary);"></div>
        </div>

        <div class="subtle-box rounded-xl p-4 space-y-1">
          <div class="text-xs" style="color: var(--text-muted);">الوقت المستغرق</div>
          <div id="reportTimeClock" class="text-xl sm:text-2xl font-extrabold font-en"></div>
          <div id="reportTimeText" class="text-xs" style="color: var(--text-secondary);"></div>
        </div>
      </div>

      <div id="reportMessageBox" class="rounded-xl p-4 space-y-1.5 border">
        <div id="reportMessageHeading" class="text-sm font-bold"></div>
        <p id="reportMessageBody" class="text-xs sm:text-sm leading-relaxed"></p>
      </div>

      <div class="flex flex-wrap items-center justify-end gap-2.5 pt-1">
        <button
          type="button"
          id="reportGoMistakesBtn"
          onclick="goToMistakesFromReport()"
          class="hidden elevated-box px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
        >
          مراجعة بنك الأخطاء
        </button>
        <button
          type="button"
          onclick="closeQuizReportModal()"
          class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
        >
          إغلاق التقرير
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
}

function formatDurationArabic(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  const clock = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  let readable = '';
  if (mins > 0 && secs > 0) {
    readable = `${mins} ${mins === 1 ? 'دقيقة' : 'دقائق'} و${secs} ${secs === 1 ? 'ثانية' : 'ثوانٍ'}`;
  } else if (mins > 0) {
    readable = `${mins} ${mins === 1 ? 'دقيقة' : 'دقائق'}`;
  } else {
    readable = `${secs} ${secs === 1 ? 'ثانية' : 'ثوانٍ'}`;
  }

  return { clock, readable };
}

function buildQuizReportCommentary(correctCount, totalCount, pct, elapsedSeconds) {
  const name = (state.profile.name || '').trim() || 'بطل';
  const wrongCount = Math.max(0, totalCount - correctCount);
  const timeText = formatDurationArabic(elapsedSeconds).readable;

  if (correctCount === totalCount && totalCount > 0) {
    return {
      heading: `ممتاز يا ${name}، درجة كاملة!`,
      body: `أنهيت الكويز بدون أي خطأ خلال ${timeText}. تركيزك ممتاز وتطبيقك للقاعدة واضح، كمل بنفس الأسلوب.`,
      boxClass: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
    };
  }

  if (pct >= 70) {
    return {
      heading: `أداء جيد جداً يا ${name}`,
      body: `حققت ${correctCount} من ${totalCount} في ${timeText}. باقي لك ${wrongCount} ${wrongCount === 1 ? 'سؤال' : 'أسئلة'} فقط؛ راجعها في بنك الأخطاء لتثبيت الفكرة بالكامل.`,
      boxClass: 'border-teal-400/35 bg-teal-500/15 text-teal-200'
    };
  }

  if (pct >= 50) {
    return {
      heading: `بداية طيبة وتحتاج تثبيت بسيط يا ${name}`,
      body: `أنهيت الكويز خلال ${timeText} بدرجة ${correctCount} من ${totalCount}. تم حفظ الأخطاء في بنك الأخطاء لتراجعها وتفهم سببها بهدوء.`,
      boxClass: 'border-amber-400/35 bg-amber-500/15 text-amber-200'
    };
  }

  return {
    heading: `فرصة ممتازة للتطوير يا ${name}`,
    body: `الدرجة ${correctCount} من ${totalCount} في ${timeText}. راجع الشرح والأمثلة ثم عد للأسئلة في بنك الأخطاء وستلاحظ تحسناً سريعاً.`,
    boxClass: 'border-rose-400/35 bg-rose-500/15 text-rose-200'
  };
}

function openQuizReportModal(session, elapsedSeconds) {
  ensureQuizReportModal();
  const dark = isDarkThemeActive();
  const box = document.getElementById('quizReportModalBox');
  if (box) {
    box.style.backgroundColor = dark ? '#111827' : '#ffffff';
    box.style.color = dark ? '#f8fafc' : '#0f172a';
  }

  const questions = session?.questions || [];
  const totalCount = questions.length;
  const correctCount = questions.reduce((acc, q) => {
    return acc + (session.answers?.[q.id] === q.correctIndex ? 1 : 0);
  }, 0);
  const pct = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;
  const duration = formatDurationArabic(elapsedSeconds);
  const comment = buildQuizReportCommentary(correctCount, totalCount, pct, elapsedSeconds);

  const badgeEl = document.getElementById('reportSectionBadge');
  const titleEl = document.getElementById('reportQuizTitle');
  const scoreValEl = document.getElementById('reportScoreValue');
  const scorePctEl = document.getElementById('reportScorePct');
  const timeClockEl = document.getElementById('reportTimeClock');
  const timeTextEl = document.getElementById('reportTimeText');
  const msgBoxEl = document.getElementById('reportMessageBox');
  const msgHeadEl = document.getElementById('reportMessageHeading');
  const msgBodyEl = document.getElementById('reportMessageBody');
  const mistakesBtnEl = document.getElementById('reportGoMistakesBtn');

  if (badgeEl) badgeEl.textContent = session?.sectionLabel || 'تقرير الكويز';
  if (titleEl) titleEl.textContent = session?.title || 'تقرير الكويز';
  if (scoreValEl) scoreValEl.textContent = `${correctCount} / ${totalCount}`;
  if (scorePctEl) scorePctEl.textContent = `النسبة: ${pct}%`;
  if (timeClockEl) timeClockEl.textContent = duration.clock;
  if (timeTextEl) timeTextEl.textContent = duration.readable;

  if (msgBoxEl) {
    msgBoxEl.className = `rounded-xl p-4 space-y-1.5 border ${comment.boxClass}`;
  }
  if (msgHeadEl) msgHeadEl.textContent = comment.heading;
  if (msgBodyEl) msgBodyEl.textContent = comment.body;

  if (mistakesBtnEl) {
    const hasSectionMistakes = (state.mistakes?.[session?.section] || []).length > 0;
    mistakesBtnEl.classList.toggle('hidden', !hasSectionMistakes);
  }

  const modal = document.getElementById('quizReportModal');
  if (modal) modal.classList.remove('hidden');
}

function closeQuizReportModal() {
  const modal = document.getElementById('quizReportModal');
  if (modal) modal.classList.add('hidden');
  renderAll();
}

function goToMistakesFromReport() {
  const modal = document.getElementById('quizReportModal');
  if (modal) modal.classList.add('hidden');
  navigateTo('mistakes');
}

/* =====================================================================
   حساب الأيام المتبقية والتقدم والخطط
===================================================================== */
function getSafeUnits() {
  return typeof UNITS_BY_SECTION !== 'undefined' && UNITS_BY_SECTION
    ? UNITS_BY_SECTION
    : { quick: [], grammar: [], reading: [], listening: [] };
}

function getQuickFoundationLessons() {
  const units = getSafeUnits();
  if (Array.isArray(units.quick) && units.quick.length) {
    return units.quick;
  }
  if (typeof QUICK_FOUNDATION_UNITS !== 'undefined' && Array.isArray(QUICK_FOUNDATION_UNITS)) {
    return QUICK_FOUNDATION_UNITS;
  }
  return [];
}

function getAllLessonsFlat() {
  const units = getSafeUnits();
  return [
    ...getQuickFoundationLessons(),
    ...(units.grammar || []),
    ...(units.reading || []),
    ...(units.listening || [])
  ];
}

function getCoreCurriculumLessons() {
  const units = getSafeUnits();
  return [
    ...(units.grammar || []),
    ...(units.reading || []),
    ...(units.listening || [])
  ];
}

function getPlanLessons(planKey) {
  const units = getSafeUnits();
  const quick = getQuickFoundationLessons();
  const grammar = units.grammar || [];
  const reading = units.reading || [];
  const listening = units.listening || [];

  if (planKey === 'quick' || planKey === 'week') {
    return quick;
  }

  if (planKey === '15days') {
    return [
      grammar[0],
      reading[0],
      listening[0]
    ].filter(Boolean);
  }

  return [
    grammar[0],
    reading[0]
  ].filter(Boolean);
}

function applyPlanToUnitsAndSections(planKey) {
  if (planKey === 'quick' || planKey === 'week') {
    activePlanSection = 'quick';
  } else if (activePlanSection === 'quick') {
    activePlanSection = 'grammar';
  }
  expandedLessonId = null;
}

function calcDaysRemaining(dateStr) {
  if (!dateStr) return 0;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
}

function calcOverallProgress() {
  const all = getCoreCurriculumLessons();
  const total = all.length * 2;
  if (!total) return 0;
  const done = state.completedLessons.length + state.completedQuizzes.length;
  return Math.min(100, Math.round((done / total) * 100));
}

/* =====================================================================
   عرض الرئيسية
===================================================================== */
const PLAN_LABELS = {
  month: 'خطة شهر (30 يوم)',
  '15days': 'خطة 15 يوم',
  week: 'خطة أسبوع (7 أيام)',
  quick: 'التأسيس المستعجل'
};

function selectOnboardingPlan(planKey) {
  const hidden = document.getElementById('onboardingPlanInput');
  if (hidden) hidden.value = planKey;
  document.querySelectorAll('.ob-plan-btn').forEach(btn => {
    const active = btn.dataset.plan === planKey;
    btn.className = `ob-plan-btn ${active ? 'accent-btn' : 'subtle-box'} rounded-xl py-2.5 px-2 text-xs font-semibold cursor-pointer transition text-center`;
  });
  applySectionFade();
}

function arrangeDashboardQuickActionButtons() {
  const dash = document.getElementById('view-dashboard');
  if (!dash) return;

  const allBtns = Array.from(dash.querySelectorAll('button, a'));
  const planBtn = allBtns.find(el =>
    (el.textContent || '').includes('دخول الخطة والوحدات') ||
    (el.getAttribute('onclick') || '').includes("navigateTo('plan')")
  );
  const mistakesBtn = allBtns.find(el =>
    (el.textContent || '').includes('بنك الأخطاء') ||
    (el.getAttribute('onclick') || '').includes("navigateTo('mistakes')")
  );

  if (planBtn && mistakesBtn) {
    const parent = planBtn.parentElement;
    if (parent && mistakesBtn.parentElement === parent) {
      parent.classList.remove('flex-col', 'space-y-2', 'space-y-2.5', 'space-y-3', 'grid');
      parent.classList.add('flex', 'flex-wrap', 'items-center', 'gap-3');
      parent.appendChild(planBtn);
      parent.appendChild(mistakesBtn);
    }
  }
}

function hideDashboardPlanControls() {
  const dash = document.getElementById('view-dashboard');
  if (!dash) return;

  dash.querySelectorAll('select, [data-plan-switcher], [id*="planSwitch"], [id*="PlanSwitch"]').forEach(el => {
    const holder = el.closest('[data-plan-box]') || el;
    holder.classList.add('hidden');
  });

  dash.querySelectorAll('button').forEach(btn => {
    const fnAttr = btn.getAttribute('onclick') || '';
    if (fnAttr.includes('changeStudyPlan')) {
      btn.classList.add('hidden');
    }
  });
}

function updateTodayTasksHeaderAndNotice() {
  const tasksListEl = document.getElementById('todayTasksList');
  if (!tasksListEl) return;

  const containerCard = tasksListEl.closest('.surface-card, .subtle-box, section, div');
  if (containerCard) {
    containerCard.querySelectorAll('h2, h3, span, p').forEach(el => {
      if (el === tasksListEl || tasksListEl.contains(el)) return;
      const txt = (el.textContent || '').trim();
      if (txt === 'مهام اليوم حسب الخطة' || txt.startsWith('مهام اليوم حسب الخطة')) {
        el.textContent = 'مهام اليوم';
      }
    });
  }

  let noticeEl = document.getElementById('todayPlanSettingsNotice');
  if (!noticeEl) {
    noticeEl = document.createElement('p');
    noticeEl.id = 'todayPlanSettingsNotice';
    noticeEl.className = 'text-xs mt-3';
    noticeEl.style.color = 'var(--text-muted)';
    noticeEl.textContent = 'تقدر تغير الخطة من الإعدادات';
    tasksListEl.insertAdjacentElement('afterend', noticeEl);
  } else {
    noticeEl.textContent = 'تقدر تغير الخطة من الإعدادات';
  }
}

function renderDashboard() {
  arrangeDashboardQuickActionButtons();
  hideDashboardPlanControls();

  const displayName = (state.profile.name || '').trim() || 'بطل';
  const currentPlan = state.profile.plan || 'month';
  const greetingEl = document.getElementById('greetingTitle');
  if (greetingEl) greetingEl.textContent = `مرحبا ${displayName}.`;

  const planSub = document.getElementById('activePlanSubtitle');
  if (planSub) planSub.textContent = PLAN_LABELS[currentPlan] || PLAN_LABELS.month;

  const days = calcDaysRemaining(state.profile.examDate);
  const numEl = document.getElementById('daysRemainingNum');
  const lblEl = document.getElementById('daysRemainingLabel');
  const mobBadge = document.getElementById('mobileDaysBadge');

  if (numEl && lblEl && mobBadge) {
    if (days > 0) {
      numEl.textContent = days;
      lblEl.textContent = days === 1 ? 'يوم متبقٍ' : 'أيام متبقية';
      mobBadge.textContent = `باقي ${days} ${days === 1 ? 'يوم' : 'أيام'}`;
    } else if (days === 0) {
      numEl.textContent = 'اليوم';
      lblEl.textContent = 'موعد الاختبار';
      mobBadge.textContent = 'الاختبار اليوم';
    } else {
      numEl.textContent = Math.abs(days);
      lblEl.textContent = 'يوم مضى على التاريخ المحدد';
      mobBadge.textContent = 'راجع التاريخ';
    }
  }

  const examCaption = document.getElementById('examDateCaption');
  const sidebarDate = document.getElementById('sidebarExamDate');
  if (examCaption) examCaption.textContent = `تاريخ الاختبار: ${state.profile.examDate || 'غير محدد'}`;
  if (sidebarDate) sidebarDate.textContent = state.profile.examDate || 'غير محدد';

  const pct = calcOverallProgress();
  const allLessons = getCoreCurriculumLessons();
  const progText = document.getElementById('overallProgressText');
  const progBar = document.getElementById('overallProgressBar');
  const progBreak = document.getElementById('progressBreakdown');
  if (progText) progText.textContent = `${pct}%`;
  if (progBar) progBar.style.width = `${pct}%`;
  if (progBreak) {
    progBreak.innerHTML = `
      <span>الدروس المنجزة: <strong class="text-emerald-300">${state.completedLessons.length} / ${allLessons.length}</strong></span>
      <span>كويزات الوحدات المنجزة: <strong>${state.completedQuizzes.length} / ${allLessons.length}</strong></span>
    `;
  }

  updateTodayTasksHeaderAndNotice();

  const todayItems = getPlanLessons(currentPlan);
  const doneToday = todayItems.filter(item => state.completedLessons.includes(item.id)).length;
  const badgeEl = document.getElementById('todayTasksBadge');
  if (badgeEl) badgeEl.textContent = `${doneToday} من ${todayItems.length} منجز`;

  const tasksListEl = document.getElementById('todayTasksList');
  if (tasksListEl) {
    tasksListEl.innerHTML = todayItems.map(item => {
      const isDone = state.completedLessons.includes(item.id);
      const vis = getCompletedLessonVisuals(isDone);
      return `
        <div data-completed-lesson="${isDone ? '1' : '0'}" style="${vis.cardStyle}" class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">${item.sectionLabel}</span>
              <span class="text-xs" style="color: var(--text-muted);">${item.duration}</span>
              ${vis.badgeHtml}
            </div>
            <div class="font-bold text-sm ${vis.titleClass}">${escapeHtml(item.title)}</div>
          </div>
          <button
            type="button"
            onclick="jumpToLesson('${item.section}', '${item.id}')"
            style="${vis.completeBtnStyle}"
            class="${isDone ? '' : 'accent-btn'} px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer shrink-0 transition"
          >
            ${isDone ? 'منجز ✓ • فتح الدرس' : 'ابدأ الآن'}
          </button>
        </div>
      `;
    }).join('');
  }

  applySectionFade();
}

function jumpToLesson(section, lessonId) {
  activePlanSection = section;
  expandedLessonId = lessonId;
  navigateTo('plan');
}

/* =====================================================================
   الخطة والوحدات (بدون فرض قفز السكرول عند الفتح أو التبديل الداخلي)
===================================================================== */
function switchPlanSection(section) {
  activePlanSection = section;
  expandedLessonId = null;
  renderPlanSection();
}

function toggleLessonAccordion(lessonId) {
  const nextId = expandedLessonId === lessonId ? null : lessonId;
  expandedLessonId = nextId;

  document.querySelectorAll('[data-lesson-card]').forEach(card => {
    const id = card.getAttribute('data-lesson-card');
    const isOpen = id === nextId;
    const btn = card.querySelector('[data-lesson-trigger]');
    const drawer = card.querySelector('.accordion-drawer');
    const chevron = card.querySelector('.chevron-icon');
    if (btn) btn.setAttribute('aria-expanded', String(isOpen));
    if (drawer) drawer.classList.toggle('is-open', isOpen);
    if (chevron) chevron.classList.toggle('is-open-chevron', isOpen);
  });
}

function markAudioListened(lessonId) {
  if (!state.listenedLessons.includes(lessonId)) {
    state.listenedLessons.push(lessonId);
    saveState();
    showToast('تم تسجيل الاستماع؛ يمكنك الآن بدء الاختبار.');
    renderPlanSection();
  }
}

function renderPlanSection() {
  document.querySelectorAll('.plan-tab-btn').forEach(btn => {
    const active = btn.dataset.sectionTab === activePlanSection;
    btn.className = `plan-tab-btn py-2.5 px-3.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center ${active ? 'accent-btn' : 'subtle-box'}`;
  });

  const units = getSafeUnits();
  const items = activePlanSection === 'quick'
    ? getQuickFoundationLessons()
    : (units[activePlanSection] || []);
  const container = document.getElementById('planSectionList');
  if (!container) return;

  const idleBtnStyle = getUncompletedActionBtnStyle();

  container.innerHTML = items.map(item => {
    const isOpen = expandedLessonId === item.id;
    const isCompleted = state.completedLessons.includes(item.id);
    const isQuizDone = state.completedQuizzes.includes(item.id);
    const isListened = state.listenedLessons.includes(item.id);
    const listeningQuizUnlocked = activePlanSection !== 'listening' || isListened;
    const qCount = (item.questions || []).length;
    const hasQuiz = qCount > 0;
    const vis = getCompletedLessonVisuals(isCompleted);
    const completeBtnStyle = isCompleted ? vis.completeBtnStyle : idleBtnStyle;

    return `
      <div data-lesson-card="${item.id}" data-completed-lesson="${isCompleted ? '1' : '0'}" style="${vis.cardStyle}" class="surface-card rounded-2xl overflow-hidden transition">
        <button
          type="button"
          data-lesson-trigger
          onclick="toggleLessonAccordion('${item.id}')"
          aria-expanded="${isOpen}"
          class="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-right cursor-pointer hover:opacity-95 transition"
        >
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">${item.sectionLabel}</span>
              <span class="text-xs" style="color: var(--text-muted);">${item.duration}</span>
              ${vis.badgeHtml}
              ${isQuizDone ? '<span class="text-xs font-semibold text-emerald-300">• اختبار محلول</span>' : ''}
            </div>
            <div class="font-bold text-base ${vis.titleClass}">${escapeHtml(item.title)}</div>
          </div>

          <svg class="w-5 h-5 shrink-0 chevron-icon ${isOpen ? 'is-open-chevron' : ''}" style="color: ${isCompleted ? '#34d399' : 'var(--text-secondary)'};" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        <div class="accordion-drawer ${isOpen ? 'is-open' : ''}">
          <div class="accordion-inner">
            <div class="px-4 sm:px-5 pb-5 pt-2 border-t space-y-5" style="border-color: var(--border-color);">

              <div class="subtle-box rounded-xl p-4 space-y-2.5">
                <div class="text-xs font-bold" style="color: var(--accent-text);">
                  ${activePlanSection === 'reading' ? 'إرشاد التجميعة والقطعة' : activePlanSection === 'listening' ? 'ملخص مهارة الاستماع' : 'شرح القاعدة'}
                </div>
                <p class="text-sm leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(item.note)}</p>

                ${item.exampleSentence ? `
                  <div class="font-en text-sm p-3 rounded-lg elevated-box">${escapeHtml(item.exampleSentence)}</div>
                ` : ''}

                ${item.passage ? `
                  <div class="font-en text-sm leading-relaxed p-3.5 rounded-lg elevated-box">${escapeHtml(item.passage)}</div>
                ` : ''}

                ${item.transcriptHint ? `
                  <div class="font-en text-xs leading-relaxed p-3 rounded-lg elevated-box" style="color: var(--text-secondary);">${escapeHtml(item.transcriptHint)}</div>
                ` : ''}
              </div>

              ${activePlanSection === 'listening' ? `
                <div class="subtle-box rounded-xl p-4 space-y-3">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="text-xs font-bold">${escapeHtml(item.audioLabel || 'ملف الاستماع')}</span>
                    <span class="text-xs font-semibold ${isListened ? 'text-emerald-300' : ''}" style="${isListened ? '' : 'color: var(--text-muted);'}">
                      ${isListened ? 'تم الاستماع ✓' : 'استمع للمقطع لتفعيل الاختبار'}
                    </span>
                  </div>
                  <audio
                    controls
                    class="w-full h-10"
                    src="${item.audioSrc || ''}"
                    onplay="markAudioListened('${item.id}')"
                    onended="markAudioListened('${item.id}')"
                  ></audio>
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px]" style="color: var(--text-muted);">في حال عدم وجود ملف صوتي مرفق بعد، يمكنك تأكيد الاستماع يدوياً.</span>
                    <button
                      type="button"
                      onclick="markAudioListened('${item.id}')"
                      class="elevated-box px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer shrink-0"
                    >
                      ${isListened ? 'مؤكد ✓' : 'تأكيد الاستماع'}
                    </button>
                  </div>
                </div>
              ` : ''}

              <div class="subtle-box rounded-xl p-4 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div class="text-xs font-bold">مقطع الشرح المرئي</div>
                    <div class="text-xs" style="color: var(--text-muted);">${escapeHtml(item.videoCaption || item.title)}</div>
                  </div>
                  <a
                    href="${item.videoUrl}"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="elevated-box px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90"
                  >
                    <span>فتح في يوتيوب</span>
                    <span>↗</span>
                  </a>
                </div>

                <div class="rounded-xl overflow-hidden aspect-video elevated-box">
                  <iframe
                    class="w-full h-full"
                    src="https://www.youtube.com/embed/${item.videoId}?rel=0"
                    title="${escapeHtml(item.title)}"
                    frameborder="0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    referrerpolicy="strict-origin-when-cross-origin"
                    allowfullscreen
                  ></iframe>
                </div>
              </div>

              <div class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div class="space-y-1">
                  <div class="text-xs font-bold" style="color: var(--accent-text);">اختبار الدرس</div>
                  <div class="text-xs" style="color: var(--text-muted);">
                    ${!hasQuiz
                      ? 'لا يوجد اختبار مضاف لهذا الدرس.'
                      : (activePlanSection === 'listening' && !listeningQuizUnlocked
                        ? `يحتوي على ${qCount} أسئلة — سيُفعّل فور بدء أو إنهاء الاستماع للمقطع الصوتي.`
                        : `يحتوي على ${qCount} ${qCount === 1 ? 'سؤال' : 'أسئلة'} في صفحة اختبار مستقلة.`)}
                  </div>
                </div>
                <button
                  type="button"
                  ${hasQuiz && listeningQuizUnlocked ? `onclick="openLessonQuiz('${item.section}', '${item.id}')"` : 'disabled'}
                  class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                >
                  ${!hasQuiz ? 'لا يوجد اختبار' : (activePlanSection === 'listening' && !listeningQuizUnlocked ? 'استمع أولاً لبدء الاختبار' : 'بدء الاختبار')}
                </button>
              </div>

              <div class="flex items-center justify-end pt-1">
                <button
                  type="button"
                  onclick="toggleLessonComplete('${item.id}')"
                  style="${completeBtnStyle}"
                  class="text-xs sm:text-sm px-4 py-2 rounded-xl font-semibold cursor-pointer transition"
                >
                  ${isCompleted ? 'مكتمل ✓' : 'تحديد كمكتمل'}
                </button>
              </div>

            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  applySectionFade();
}

function commitLessonCompleteToggle(lessonId) {
  const idx = state.completedLessons.indexOf(lessonId);
  if (idx === -1) {
    state.completedLessons.push(lessonId);
    showToast('تم تحديد الدرس كمكتمل وحفظه على حسابك.');
  } else {
    state.completedLessons.splice(idx, 1);
    showToast('تم إلغاء تحديد الإتمام.');
  }
  saveState();
  renderPlanSection();
  renderDashboard();
}

function toggleLessonComplete(lessonId) {
  const alreadyDone = state.completedLessons.includes(lessonId);
  if (alreadyDone) {
    commitLessonCompleteToggle(lessonId);
    return;
  }

  const lesson = findLessonById(lessonId);
  const hasQuiz = Boolean(lesson && Array.isArray(lesson.questions) && lesson.questions.length > 0);
  const quizSolved = state.completedQuizzes.includes(lessonId);

  if (hasQuiz && !quizSolved) {
    openUnfinishedQuizModal(lessonId);
    return;
  }

  commitLessonCompleteToggle(lessonId);
}

/* =====================================================================
   قسم اختبارات محاكية
===================================================================== */
function renderMocksSection() {
  ensureExtraViewsExist();
  const grid = document.getElementById('mockExamsGrid');
  if (!grid) return;

  const draftMocks = [
    {
      title: 'نموذج محاكاة شامل — التصور الأولي',
      meta: 'مدة مقترحة: 150 دقيقة • قرامر + قراءة + استماع',
      desc: 'نموذج تجريبي يوضح آلية المحاكاة الكاملة بزمن محدد وتقسيم متوازن للأسئلة (قيد الإنشاء).'
    },
    {
      title: 'محاكاة سريعة للتركيز والسرعة',
      meta: 'مدة مقترحة: 45 دقيقة • تدريب على إدارة الوقت',
      desc: 'فكرة اختبار قصير لقياس سرعة الحل قبل الاختبار الفعلي مع حفظ الأخطاء تلقائياً في بنك الأخطاء (قيد الإنشاء).'
    }
  ];

  grid.innerHTML = draftMocks.map(mock => `
    <div class="surface-card rounded-2xl p-5 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-bold px-2.5 py-0.5 rounded-full border border-amber-400/30 bg-amber-500/10 text-amber-300">قيد الإنشاء</span>
        <span class="text-xs" style="color: var(--text-muted);">${escapeHtml(mock.meta)}</span>
      </div>
      <div class="font-bold text-base">${escapeHtml(mock.title)}</div>
      <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(mock.desc)}</p>
      <div class="pt-1">
        <button
          type="button"
          disabled
          class="elevated-box px-4 py-2 rounded-xl text-xs font-semibold opacity-55 cursor-not-allowed"
        >
          قيد الإنشاء
        </button>
      </div>
    </div>
  `).join('');

  applySectionFade();
}

/* =====================================================================
   قسم روابط تهمك
===================================================================== */
function isTelegramResourceLink(link) {
  const url = String(link?.url || '').toLowerCase();
  const text = `${link?.title || ''} ${link?.subtitle || ''}`.toLowerCase();
  return (
    url.includes('t.me') ||
    url.includes('telegram') ||
    text.includes('تيليجرام') ||
    text.includes('تليجرام') ||
    text.includes('telegram') ||
    text.includes('@')
  );
}

function renderLinksSection() {
  ensureExtraViewsExist();
  ensureExtraNavButtonsExist();

  const grid = document.getElementById('importantLinksGrid');
  if (!grid) return;

  const links = typeof IMPORTANT_LINKS !== 'undefined' && Array.isArray(IMPORTANT_LINKS)
    ? IMPORTANT_LINKS
    : [];

  if (links.length) {
    grid.innerHTML = links.map(link => {
      const hasTelegramMark = isTelegramResourceLink(link);
      return `
        <div class="surface-card rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-base">${escapeHtml(link.title || '')}</span>
              ${hasTelegramMark ? getTelegramMarkHtml() : ''}
            </div>
            <p class="text-xs" style="color: var(--text-muted);">${escapeHtml(link.subtitle || '')}</p>
          </div>
          <a
            href="${link.url || '#'}"
            target="_blank"
            rel="noopener noreferrer"
            class="accent-btn px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
          >
            ${hasTelegramMark ? `${getTelegramIconSvg('w-3.5 h-3.5')}<span>فتح في تيليجرام</span>` : '<span>فتح الرابط</span>'}
            <span>↗</span>
          </a>
        </div>
      `;
    }).join('');
  }

  applySectionFade();
}

/* =====================================================================
   تغيير أو حذف صورة الحساب (قائمة عند الضغط + حفظ على الحساب)
===================================================================== */
function getEditPencilSvg() {
  return `
    <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
    </svg>
  `;
}

function injectProfileAvatarStyles() {
  if (document.getElementById('profileAvatarHoverStyles')) return;
  const style = document.createElement('style');
  style.id = 'profileAvatarHoverStyles';
  style.textContent = `
    .profile-avatar-trigger {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 96px;
      height: 96px;
      border-radius: 9999px;
      overflow: hidden;
      cursor: pointer;
      border: 2px solid var(--accent-border, rgba(148, 163, 184, 0.35));
      background: var(--subtle-bg, rgba(15, 23, 42, 0.7));
      transition: border-color 0.2s ease, transform 0.15s ease;
      -webkit-tap-highlight-color: transparent;
    }
    .profile-avatar-trigger:active {
      transform: scale(0.97);
    }
    .profile-avatar-trigger img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      transition: opacity 0.2s ease;
    }
    .profile-avatar-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(8, 13, 23, 0.50);
      color: #ffffff;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s ease;
    }
    .profile-avatar-trigger:hover img,
    .profile-avatar-trigger:focus-visible img,
    .profile-avatar-trigger.is-touched img {
      opacity: 0.45;
    }
    .profile-avatar-trigger:hover .profile-avatar-overlay,
    .profile-avatar-trigger:focus-visible .profile-avatar-overlay,
    .profile-avatar-trigger.is-touched .profile-avatar-overlay {
      opacity: 1;
    }
    @media (hover: none) {
      .profile-avatar-overlay {
        opacity: 0.85;
        background: rgba(8, 13, 23, 0.28);
      }
      .profile-avatar-trigger img {
        opacity: 0.78;
      }
    }
  `;
  document.head.appendChild(style);
}

function syncAllUserAvatarsEverywhere() {
  const avatarData = state.profile?.avatar || '';
  const initialChar = ((state.profile?.name || '').trim() || 'م').charAt(0).toUpperCase();

  document.querySelectorAll('[data-user-avatar-img]').forEach(img => {
    if (avatarData) {
      img.src = avatarData;
      img.classList.remove('hidden');
    } else {
      img.removeAttribute('src');
      img.classList.add('hidden');
    }
  });

  document.querySelectorAll('[data-user-avatar-fallback]').forEach(el => {
    el.textContent = initialChar;
    el.classList.toggle('hidden', Boolean(avatarData));
  });

  document.querySelectorAll('[data-topbar-user-name]').forEach(el => {
    const cleanName = (state.profile?.name || '').trim();
    if (cleanName) {
      el.textContent = cleanName;
    }
  });
}

function toggleAvatarActionMenu(e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  avatarMenuOpen = !avatarMenuOpen;
  renderProfileAvatarMenuOnly();
}

function triggerChangeAvatarPicker() {
  avatarMenuOpen = false;
  renderProfileAvatarMenuOnly();
  const input = document.getElementById('profileAvatarUpload');
  if (input) {
    input.click();
  }
}

function deleteProfileAvatar() {
  avatarMenuOpen = false;
  state.profile = {
    ...(state.profile || {}),
    avatar: ''
  };
  saveState();
  renderProfileSection();
  showToast('تم حذف صورة الحساب.');
}

function renderProfileAvatarMenuOnly() {
  const menu = document.getElementById('profileAvatarActionMenu');
  if (!menu) return;
  const dark = isDarkThemeActive();
  menu.style.backgroundColor = dark ? '#111827' : '#ffffff';
  menu.style.color = dark ? '#f8fafc' : '#0f172a';
  menu.style.borderColor = dark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(15, 23, 42, 0.16)';
  menu.classList.toggle('hidden', !avatarMenuOpen);

  const delBtn = menu.querySelector('[data-delete-avatar-btn]');
  if (delBtn) {
    delBtn.classList.toggle('hidden', !Boolean(state.profile?.avatar));
  }
}

function handleAvatarFileUpload(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    showToast('اختر ملف صورة صالح (JPG أو PNG أو WebP).');
    event.target.value = '';
    return;
  }

  const maxBytes = 3 * 1024 * 1024;
  if (file.size > maxBytes) {
    showToast('حجم الصورة كبير؛ اختر صورة أقل من 3 ميجابايت.');
    event.target.value = '';
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) {
      showToast('تعذر قراءة الصورة.');
      return;
    }

    state.profile = {
      ...(state.profile || {}),
      avatar: dataUrl
    };
    avatarMenuOpen = false;
    saveState();
    renderProfileSection();
    showToast('تم حفظ صورة الحساب.');
  };
  reader.onerror = () => {
    showToast('حدث خطأ أثناء تحميل الصورة.');
  };
  reader.readAsDataURL(file);
  event.target.value = '';
}

function mountInteractiveProfileAvatar() {
  injectProfileAvatarStyles();
  const profileView = document.getElementById('view-profile');
  if (!profileView) return;

  profileView.querySelectorAll('label[for="profileAvatarUpload"], button[onclick*="resetCustomAvatar"], button[onclick*="pickPresetAvatar"]').forEach(el => {
    const wrapper = el.closest('.flex.flex-wrap') || el;
    wrapper.remove();
  });

  const slot = document.getElementById('profileAvatarInteractiveSlot');
  if (!slot) return;

  let trigger = slot.querySelector('.profile-avatar-trigger');
  if (!trigger) {
    slot.innerHTML = '';

    trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'profile-avatar-trigger';
    trigger.setAttribute('title', 'خيارات صورة الحساب');
    trigger.setAttribute('aria-label', 'خيارات صورة الحساب');
    trigger.addEventListener('click', toggleAvatarActionMenu);
    trigger.addEventListener('touchstart', () => {
      trigger.classList.add('is-touched');
      setTimeout(() => trigger.classList.remove('is-touched'), 900);
    }, { passive: true });

    const img = document.createElement('img');
    img.id = 'profileInteractiveAvatarImg';
    img.alt = 'صورة الحساب';
    img.className = 'hidden';

    const fallback = document.createElement('span');
    fallback.id = 'profileInteractiveAvatarFallback';
    fallback.className = 'text-2xl font-bold';
    fallback.style.color = 'var(--accent-text)';

    const overlay = document.createElement('span');
    overlay.className = 'profile-avatar-overlay';
    overlay.innerHTML = getEditPencilSvg();

    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'profileAvatarUpload';
    input.accept = 'image/*';
    input.className = 'hidden';
    input.addEventListener('change', handleAvatarFileUpload);

    const menu = document.createElement('div');
    menu.id = 'profileAvatarActionMenu';
    menu.className = 'hidden absolute top-full mt-2 right-0 z-30 w-44 rounded-xl p-1.5 border shadow-xl space-y-1';
    menu.innerHTML = `
      <button
        type="button"
        onclick="triggerChangeAvatarPicker()"
        class="w-full text-right px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer hover:opacity-90 transition flex items-center justify-between"
      >
        <span>تغيير الصورة</span>
        <span>✎</span>
      </button>
      <button
        type="button"
        data-delete-avatar-btn
        onclick="deleteProfileAvatar()"
        class="w-full text-right px-3 py-2 rounded-lg text-xs font-semibold text-rose-400 cursor-pointer hover:bg-rose-500/10 transition flex items-center justify-between"
      >
        <span>حذف الصورة</span>
        <span>✕</span>
      </button>
    `;

    trigger.appendChild(img);
    trigger.appendChild(fallback);
    trigger.appendChild(overlay);

    slot.appendChild(trigger);
    slot.appendChild(input);
    slot.appendChild(menu);
  }

  const avatarData = state.profile?.avatar || '';
  const initialChar = ((state.profile?.name || '').trim() || 'م').charAt(0).toUpperCase();
  const imgEl = trigger.querySelector('#profileInteractiveAvatarImg');
  const fallbackEl = trigger.querySelector('#profileInteractiveAvatarFallback');

  if (avatarData) {
    if (imgEl) {
      imgEl.src = avatarData;
      imgEl.classList.remove('hidden');
    }
    if (fallbackEl) fallbackEl.classList.add('hidden');
  } else {
    if (imgEl) {
      imgEl.removeAttribute('src');
      imgEl.classList.add('hidden');
    }
    if (fallbackEl) {
      fallbackEl.textContent = initialChar;
      fallbackEl.classList.remove('hidden');
    }
  }

  renderProfileAvatarMenuOnly();
  syncAllUserAvatarsEverywhere();
}

/* =====================================================================
   الصفحة الشخصية
===================================================================== */
function renderProfileSection() {
  mountInteractiveProfileAvatar();
  hideManualSyncButtons();

  const nameEl = document.getElementById('profileDisplayName');
  const accBadgeEl = document.getElementById('profileAccountTypeBadge');
  const lessonsEl = document.getElementById('profileCompletedLessonsCount');
  const quizzesEl = document.getElementById('profileCompletedQuizzesCount');
  const mistakesEl = document.getElementById('profileMistakesCount');

  if (nameEl) nameEl.textContent = (state.profile?.name || '').trim() || 'بطل ستيب';
  if (accBadgeEl) {
    accBadgeEl.textContent = currentUser ? (currentUser.email || 'حساب متصل') : 'وضع الزائر';
  }
  if (lessonsEl) lessonsEl.textContent = state.completedLessons.length;
  if (quizzesEl) quizzesEl.textContent = state.completedQuizzes.length;
  if (mistakesEl) {
    mistakesEl.textContent =
      (state.mistakes.grammar?.length || 0) +
      (state.mistakes.reading?.length || 0) +
      (state.mistakes.listening?.length || 0);
  }

  const pName = document.getElementById('profileNameInput');
  const pDate = document.getElementById('profileExamDateInput');
  const pPlan = document.getElementById('profilePlanSelect');

  if (pName && document.activeElement !== pName) pName.value = state.profile.name || '';
  if (pDate && document.activeElement !== pDate) pDate.value = state.profile.examDate || '';
  if (pPlan && document.activeElement !== pPlan) pPlan.value = state.profile.plan || 'month';
}

/* =====================================================================
   صفحة الاختبار المستقلة + نافذة التقرير بعد الكويز
===================================================================== */
function openLessonQuiz(section, lessonId) {
  const units = getSafeUnits();
  const pool = section === 'quick' ? getQuickFoundationLessons() : (units[section] || []);
  const lesson = pool.find(u => u.id === lessonId);
  if (!lesson || !Array.isArray(lesson.questions) || !lesson.questions.length) {
    showToast('لا توجد أسئلة مضافة لهذا الدرس بعد.');
    return;
  }
  startRunner({
    mode: 'lesson',
    section,
    sectionLabel: lesson.sectionLabel,
    title: `اختبار: ${lesson.title}`,
    lessonId: lesson.id,
    questions: lesson.questions
  });
}

function launchMistakeSectionQuiz() {
  const list = state.mistakes[activeMistakeTab] || [];
  if (!list.length) {
    showToast('لا توجد أخطاء مسجلة في هذا القسم حالياً.');
    return;
  }
  const labels = {
    grammar: 'بنك أخطاء القرامر',
    reading: 'بنك أخطاء الريدنق',
    listening: 'بنك أخطاء الاستماع'
  };
  startRunner({
    mode: 'mistake_drill',
    section: activeMistakeTab,
    sectionLabel: labels[activeMistakeTab],
    title: `تدريب مكثف — ${labels[activeMistakeTab]}`,
    lessonId: null,
    questions: list
  });
}

function startRunner(sessionConfig) {
  runnerSession = {
    ...sessionConfig,
    currentIndex: 0,
    answers: {}
  };
  runnerElapsedSeconds = 0;

  const modal = document.getElementById('quizRunnerModal');
  if (modal) modal.classList.remove('hidden');
  renderRunner();
  startRunnerTimer();
}

function finishRunnerWithReport() {
  stopRunnerTimer();
  const snapshotSession = runnerSession
    ? {
        ...runnerSession,
        answers: { ...(runnerSession.answers || {}) }
      }
    : null;
  const finalSeconds = runnerElapsedSeconds;

  runnerSession = null;
  const modal = document.getElementById('quizRunnerModal');
  if (modal) modal.classList.add('hidden');

  if (snapshotSession) {
    openQuizReportModal(snapshotSession, finalSeconds);
  } else {
    renderAll();
  }
}

function closeQuizRunner() {
  stopRunnerTimer();
  runnerSession = null;
  const modal = document.getElementById('quizRunnerModal');
  if (modal) modal.classList.add('hidden');
  renderAll();
}

function startRunnerTimer() {
  stopRunnerTimer();
  updateTimerText();
  runnerTimerInterval = setInterval(() => {
    runnerElapsedSeconds += 1;
    updateTimerText();
  }, 1000);
}

function stopRunnerTimer() {
  if (runnerTimerInterval) {
    clearInterval(runnerTimerInterval);
    runnerTimerInterval = null;
  }
}

function updateTimerText() {
  const mins = String(Math.floor(runnerElapsedSeconds / 60)).padStart(2, '0');
  const secs = String(runnerElapsedSeconds % 60).padStart(2, '0');
  const el = document.getElementById('runnerTimer');
  if (el) el.textContent = `${mins}:${secs}`;
}

function renderRunner() {
  if (!runnerSession) return;
  const q = runnerSession.questions[runnerSession.currentIndex];
  if (!q) return;

  const secBadge = document.getElementById('runnerSectionBadge');
  const titleEl = document.getElementById('runnerTitle');
  const progEl = document.getElementById('runnerProgressLabel');
  if (secBadge) secBadge.textContent = runnerSession.sectionLabel;
  if (titleEl) titleEl.textContent = runnerSession.title;
  if (progEl) progEl.textContent = `سؤال ${runnerSession.currentIndex + 1} من ${runnerSession.questions.length}`;

  const chosenIdx = runnerSession.answers[q.id];
  const hasAnswered = typeof chosenIdx === 'number';
  const isCorrect = hasAnswered && chosenIdx === q.correctIndex;

  const body = document.getElementById('runnerBody');
  if (body) {
    body.innerHTML = `
      <p class="font-en text-base sm:text-xl font-semibold leading-relaxed">${escapeHtml(q.prompt)}</p>

      <div class="space-y-3">
        ${q.options.map((opt, idx) => {
          let cls = 'subtle-box hover:opacity-95 cursor-pointer';
          if (hasAnswered) {
            if (idx === q.correctIndex) {
              cls = 'border border-emerald-400/50 bg-emerald-500/15 text-emerald-200 font-semibold';
            } else if (idx === chosenIdx && idx !== q.correctIndex) {
              cls = 'border border-rose-500/50 bg-rose-500/15 text-rose-200';
            } else {
              cls = 'subtle-box opacity-60';
            }
          }
          return `
            <button
              type="button"
              ${hasAnswered ? 'disabled' : `onclick="runnerPickOption(${idx})"`}
              class="w-full text-left font-en text-sm sm:text-base p-4 rounded-xl transition ${cls}"
            >
              <span class="font-bold mr-2.5">${String.fromCharCode(65 + idx)}.</span>
              <span>${escapeHtml(opt)}</span>
            </button>
          `;
        }).join('')}
      </div>

      ${hasAnswered ? `
        <div class="rounded-xl p-4 text-sm leading-relaxed ${isCorrect ? 'border border-emerald-400/35 bg-emerald-500/10 text-emerald-200' : 'border border-amber-400/35 bg-amber-500/10 text-amber-200'}">
          <div class="font-bold mb-1">
            ${isCorrect
              ? (runnerSession.mode === 'mistake_drill' ? 'إجابة صحيحة — تمت إزالة السؤال من بنك الأخطاء' : 'إجابة صحيحة')
              : 'إجابة غير صحيحة — تم حفظ السؤال في بنك الأخطاء للقسم'}
          </div>
          <div>${escapeHtml(q.explanation)}</div>
        </div>
      ` : ''}
    `;
  }

  const prevBtn = document.getElementById('runnerPrevBtn');
  const nextBtn = document.getElementById('runnerNextBtn');
  if (prevBtn) prevBtn.disabled = runnerSession.currentIndex === 0;
  if (nextBtn) {
    nextBtn.textContent =
      runnerSession.currentIndex + 1 < runnerSession.questions.length ? 'السؤال التالي' : 'إنهاء الاختبار';
  }

  const markBtn = document.getElementById('runnerMarkLessonBtn');
  if (markBtn) {
    if (runnerSession.mode === 'lesson' && runnerSession.lessonId) {
      markBtn.classList.remove('hidden');
      const alreadyDone = state.completedLessons.includes(runnerSession.lessonId);
      markBtn.textContent = alreadyDone ? 'الدرس مكتمل ✓' : 'تحديد كمكتمل';
    } else {
      markBtn.classList.add('hidden');
    }
  }
}

function runnerPickOption(chosenIdx) {
  if (!runnerSession) return;
  const q = runnerSession.questions[runnerSession.currentIndex];
  runnerSession.answers[q.id] = chosenIdx;
  const isCorrect = chosenIdx === q.correctIndex;
  const sec = runnerSession.section;

  if (isCorrect) {
    if (runnerSession.mode === 'mistake_drill') {
      state.mistakes[sec] = state.mistakes[sec].filter(m => m.id !== q.id);
    }
    if (runnerSession.mode === 'lesson' && runnerSession.lessonId && !state.completedQuizzes.includes(runnerSession.lessonId)) {
      state.completedQuizzes.push(runnerSession.lessonId);
    }
  } else {
    addMistakeToSection(sec, q, runnerSession.title);
  }

  saveState();
  renderRunner();
}

function runnerPrevQuestion() {
  if (!runnerSession || runnerSession.currentIndex === 0) return;
  runnerSession.currentIndex -= 1;
  renderRunner();
}

function runnerNextQuestion() {
  if (!runnerSession) return;
  if (runnerSession.currentIndex + 1 < runnerSession.questions.length) {
    runnerSession.currentIndex += 1;
    renderRunner();
  } else {
    finishRunnerWithReport();
  }
}

function runnerToggleCurrentLessonComplete() {
  if (!runnerSession || !runnerSession.lessonId) return;
  toggleLessonComplete(runnerSession.lessonId);
  renderRunner();
}

/* =====================================================================
   بنك الأخطاء
===================================================================== */
function addMistakeToSection(section, questionObj, sourceTitle) {
  const bucket = state.mistakes[section] || [];
  if (!bucket.some(item => item.id === questionObj.id)) {
    bucket.unshift({
      id: questionObj.id,
      section,
      source: sourceTitle || section,
      prompt: questionObj.prompt,
      options: questionObj.options,
      correctIndex: questionObj.correctIndex,
      explanation: questionObj.explanation
    });
    state.mistakes[section] = bucket;
  }
}

function deleteMistakeItem(section, mistakeId) {
  state.mistakes[section] = (state.mistakes[section] || []).filter(m => m.id !== mistakeId);
  saveState();
  renderMistakesSection();
  showToast('تمت إزالة السؤال من القسم.');
}

function switchMistakeTab(tab) {
  activeMistakeTab = tab;
  renderMistakesSection();
}

function renderMistakesSection() {
  const gCount = state.mistakes.grammar.length;
  const rCount = state.mistakes.reading.length;
  const lCount = state.mistakes.listening.length;
  const total = gCount + rCount + lCount;

  const totalEl = document.getElementById('sidebarMistakesTotal');
  const gEl = document.getElementById('count-mistake-grammar');
  const rEl = document.getElementById('count-mistake-reading');
  const lEl = document.getElementById('count-mistake-listening');
  if (totalEl) totalEl.textContent = total;
  if (gEl) gEl.textContent = gCount;
  if (rEl) rEl.textContent = rCount;
  if (lEl) lEl.textContent = lCount;

  document.querySelectorAll('.mistake-tab-btn').forEach(btn => {
    const active = btn.dataset.mistakeTab === activeMistakeTab;
    btn.className = `mistake-tab-btn py-2.5 px-3.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition flex items-center justify-center gap-2 ${active ? 'accent-btn' : 'subtle-box'}`;
  });

  const currentItems = state.mistakes[activeMistakeTab] || [];
  const container = document.getElementById('mistakeSectionItems');
  if (!container) return;

  if (!currentItems.length) {
    const sectionArabic = { grammar: 'القرامر', reading: 'الريدنق', listening: 'الاستماع' }[activeMistakeTab];
    container.innerHTML = `
      <div class="surface-card rounded-2xl p-8 text-center space-y-1.5">
        <div class="text-base font-bold">لا توجد أخطاء مسجلة في قسم ${sectionArabic}</div>
        <p class="text-xs" style="color: var(--text-muted);">أي سؤال تخطئ فيه في اختبارات ${sectionArabic} سيُحفظ هنا لوحده.</p>
      </div>
    `;
    applySectionFade();
    return;
  }

  container.innerHTML = currentItems.map(item => `
    <div class="surface-card rounded-2xl p-5 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs" style="color: var(--text-muted);">${escapeHtml(item.source)}</span>
        <button
          type="button"
          onclick="deleteMistakeItem('${activeMistakeTab}', '${item.id}')"
          class="elevated-box px-3 py-1 rounded-lg text-xs font-medium cursor-pointer hover:opacity-85"
        >
          إزالة
        </button>
      </div>
      <p class="font-en text-sm sm:text-base font-semibold">${escapeHtml(item.prompt)}</p>
      <div class="font-en text-xs p-3 rounded-xl subtle-box">
        <strong>Correct:</strong> ${escapeHtml(item.options[item.correctIndex])}
      </div>
      <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(item.explanation)}</p>
    </div>
  `).join('');

  applySectionFade();
}

/* =====================================================================
   الإعدادات
===================================================================== */
function renderColorPresets() {
  const container = document.getElementById('colorPresets');
  if (!container) return;
  const presets = typeof COLOR_PRESETS !== 'undefined' && Array.isArray(COLOR_PRESETS) ? COLOR_PRESETS : [];
  container.innerHTML = presets.map(p => {
    const colorVal = p.hex || p.accent;
    return `
      <button
        type="button"
        onclick="setAccentColor('${colorVal}')"
        class="flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium subtle-box cursor-pointer"
      >
        <span class="w-3 h-3 rounded-full" style="background-color: ${colorVal};"></span>
        <span>${p.name}</span>
      </button>
    `;
  }).join('');
}

function stylePlanSelectAndOptions(selectEl, dark) {
  if (!selectEl) return;
  const selectBg = dark ? '#0f172a' : '#f8fafc';
  const selectColor = dark ? '#e2e8f0' : '#0f172a';
  const selectBorder = dark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 23, 42, 0.16)';

  selectEl.style.backgroundColor = selectBg;
  selectEl.style.backgroundImage = 'none';
  selectEl.style.color = selectColor;
  selectEl.style.borderColor = selectBorder;

  Array.from(selectEl.options).forEach(opt => {
    opt.style.backgroundColor = selectBg;
    opt.style.color = selectColor;
  });
}

function renderSettingsUI() {
  hideManualSyncButtons();

  const darkBtn = document.getElementById('modeDarkBtn');
  const lightBtn = document.getElementById('modeLightBtn');
  const dark = isDarkThemeActive();

  if (darkBtn && lightBtn) {
    const isDarkSelected = state.appearance.mode === 'dark';
    const isLightSelected = state.appearance.mode === 'light';

    darkBtn.className = `py-3 px-4 rounded-xl text-sm font-semibold cursor-pointer transition ${isDarkSelected ? 'accent-btn' : 'subtle-box'}`;
    lightBtn.className = `py-3 px-4 rounded-xl text-sm font-semibold cursor-pointer transition ${isLightSelected ? 'accent-btn' : 'subtle-box'}`;

    const activeTextColor = getComputedStyle(document.documentElement).getPropertyValue('--on-accent').trim() || '#f1f5f9';
    const inactiveBg = dark ? '#111827' : '#f1f5f9';
    const inactiveColor = dark ? '#e2e8f0' : '#0f172a';
    const inactiveBorder = dark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 23, 42, 0.14)';

    if (isDarkSelected) {
      darkBtn.style.background = 'var(--accent)';
      darkBtn.style.color = activeTextColor;
      darkBtn.style.borderColor = 'transparent';
    } else {
      darkBtn.style.background = inactiveBg;
      darkBtn.style.color = inactiveColor;
      darkBtn.style.borderColor = inactiveBorder;
    }

    if (isLightSelected) {
      lightBtn.style.background = 'var(--accent)';
      lightBtn.style.color = activeTextColor;
      lightBtn.style.borderColor = 'transparent';
    } else {
      lightBtn.style.background = inactiveBg;
      lightBtn.style.color = inactiveColor;
      lightBtn.style.borderColor = inactiveBorder;
    }
  }

  const picker = document.getElementById('customColorPicker');
  const hexLabel = document.getElementById('currentHexLabel');
  if (picker && picker.value.toLowerCase() !== state.appearance.accent.toLowerCase()) {
    picker.value = state.appearance.accent;
  }
  if (hexLabel) hexLabel.textContent = state.appearance.accent;

  const sName = document.getElementById('settingsNameInput');
  const sDate = document.getElementById('settingsDateInput');
  const sPlan = document.getElementById('settingsPlanSelect');
  if (sName && document.activeElement !== sName) sName.value = state.profile.name || '';
  if (sDate && document.activeElement !== sDate) sDate.value = state.profile.examDate || '';
  if (sPlan) {
    if (!sPlan.querySelector('option[value="quick"]')) {
      const opt = document.createElement('option');
      opt.value = 'quick';
      opt.textContent = 'التأسيس المستعجل';
      sPlan.appendChild(opt);
    }
    if (document.activeElement !== sPlan) {
      sPlan.value = state.profile.plan || 'month';
    }
    stylePlanSelectAndOptions(sPlan, dark);
  }

  const codeDisplay = document.getElementById('resetVerificationCodeDisplay');
  if (codeDisplay) codeDisplay.textContent = currentResetCode;

  syncUnfinishedQuizModalTheme();
}

function generateTransferCode() {
  try {
    const payload = JSON.stringify({ v: 2, state });
    const bytes = new TextEncoder().encode(payload);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    const encoded = 'STEP2:' + btoa(bin);
    const box = document.getElementById('exportTransferCodeBox');
    if (box) box.value = encoded;
    showToast('تم توليد كود التقدم.');
  } catch (e) {
    showToast('تعذر توليد كود التقدم.');
  }
}

function copyTransferCode() {
  const box = document.getElementById('exportTransferCodeBox');
  if (!box || !box.value.trim()) {
    generateTransferCode();
  }
  const target = document.getElementById('exportTransferCodeBox');
  if (!target) return;
  target.select();
  document.execCommand('copy');
  showToast('تم نسخ كود التقدم.');
}

function importProgressFromInput(inputId) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const raw = el.value.trim();
  if (!raw) {
    showToast('الصق كود التقدم أولاً.');
    return;
  }

  try {
    const clean = raw.startsWith('STEP2:') ? raw.slice(6) : raw;
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const decoded = JSON.parse(new TextDecoder().decode(bytes));
    if (!decoded || !decoded.state || !decoded.state.profile) {
      throw new Error('Invalid payload');
    }

    forceAuthGateScreen = false;
    state = sanitizeStateObject(decoded.state);
    state.onboarded = true;

    saveState();
    applyAppearance();
    syncScreens();
    navigateTo('dashboard');
    showToast('تم استيراد التقدم وحفظه على حسابك.');
  } catch (e) {
    showToast('كود التقدم غير صالح أو تالف.');
  }
}

function confirmResetWithCode() {
  const inputEl = document.getElementById('resetVerificationInput');
  const errEl = document.getElementById('resetErrorMsg');
  if (!inputEl || !errEl) return;
  const typed = (inputEl.value || '').trim().toUpperCase();

  if (typed !== currentResetCode) {
    errEl.textContent = 'الرمز غير مطابق للرمز الظاهر أعلاه. لم يتم مسح البيانات.';
    errEl.classList.remove('hidden');
    return;
  }

  errEl.classList.add('hidden');
  inputEl.value = '';
  forceAuthGateScreen = true;
  state = getDefaultState();
  currentResetCode = generateVerificationCode();
  saveState();
  applyAppearance();
  syncScreens();
  showToast('تم مسح البيانات وإعادة الضبط.');
}

/* =====================================================================
   أدوات مساعدة وتهيئة التطبيق
===================================================================== */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAll() {
  renderDashboard();
  renderPlanSection();
  renderMistakesSection();
  renderMocksSection();
  renderLinksSection();
  renderProfileSection();
  syncAllUserAvatarsEverywhere();
  mountCleanFooterInsideContentArea();
  bindTopTitleToDashboard();
  renderSettingsUI();
  hideManualSyncButtons();
  applySectionFade();
}

function handleOnboardingSubmit(e) {
  if (e) e.preventDefault();
  const nameEl = document.getElementById('userNameInput');
  const dateEl = document.getElementById('examDateInput');
  const planEl = document.getElementById('onboardingPlanInput');

  const name = nameEl ? nameEl.value.trim() : '';
  const examDate = dateEl ? dateEl.value : '';
  const plan = planEl ? (planEl.value || 'month') : 'month';

  if (!name || !examDate) {
    showToast('أدخل الاسم وتاريخ الاختبار للمتابعة.');
    return;
  }

  forceAuthGateScreen = false;
  state.profile.name = name;
  state.profile.examDate = examDate;
  state.profile.plan = plan;
  state.onboarded = true;
  applyPlanToUnitsAndSections(plan);
  saveState();
  syncScreens();
  navigateTo('dashboard');
  showToast(`مرحبا ${name}.`);
}

document.addEventListener('DOMContentLoaded', () => {
  persistStateLocally(state);
  ensureUnfinishedQuizModal();
  ensureQuizReportModal();
  ensureExtraNavButtonsExist();
  ensureExtraViewsExist();
  bindTopTitleToDashboard();
  renderColorPresets();
  applyAppearance();
  applyPlanToUnitsAndSections(state.profile.plan || 'month');
  syncScreens({ scrollTop: false });
  initAuthAndCloudSync();
  hideManualSyncButtons();

  const onboardingForm = document.getElementById('onboardingForm');
  if (onboardingForm) {
    onboardingForm.addEventListener('submit', handleOnboardingSubmit);
  }

  const profilePageForm = document.getElementById('profilePageForm');
  if (profilePageForm) {
    profilePageForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('profileNameInput')?.value.trim() || '';
      const examDate = document.getElementById('profileExamDateInput')?.value || '';
      const plan = document.getElementById('profilePlanSelect')?.value || 'month';
      if (!name || !examDate) return;

      state.profile.name = name;
      state.profile.examDate = examDate;
      state.profile.plan = plan;
      applyPlanToUnitsAndSections(plan);
      saveState();
      renderAll();
      showToast('تم حفظ التعديلات على حسابك.');
    });
  }

  const picker = document.getElementById('customColorPicker');
  if (picker) {
    picker.addEventListener('input', (e) => {
      setAccentColor(e.target.value);
    });
    picker.addEventListener('change', (e) => {
      setAccentColor(e.target.value);
    });
  }

  const settingsForm = document.getElementById('settingsProfileForm');
  if (settingsForm) {
    settingsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('settingsNameInput')?.value.trim() || '';
      const examDate = document.getElementById('settingsDateInput')?.value || '';
      const plan = document.getElementById('settingsPlanSelect')?.value || 'month';
      if (!name || !examDate) return;

      state.profile.name = name;
      state.profile.examDate = examDate;
      state.profile.plan = plan;
      applyPlanToUnitsAndSections(plan);
      saveState();
      renderAll();
      showToast('تم حفظ البيانات وتحديث الخطة على حسابك.');
    });
  }

  const settingsPlanSelect = document.getElementById('settingsPlanSelect');
  if (settingsPlanSelect) {
    settingsPlanSelect.addEventListener('focus', () => {
      stylePlanSelectAndOptions(settingsPlanSelect, isDarkThemeActive());
    });
    settingsPlanSelect.addEventListener('change', (e) => {
      const plan = e.target.value;
      state.profile.plan = plan;
      stylePlanSelectAndOptions(settingsPlanSelect, isDarkThemeActive());
      applyPlanToUnitsAndSections(plan);
      saveState();
      renderAll();
      showToast(`تم تغيير الخطة إلى ${PLAN_LABELS[plan] || plan}.`);
    });
  }

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.nav));
  });

  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const closeSidebarBtn = document.getElementById('closeSidebarBtn');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');
  if (mobileMenuBtn) mobileMenuBtn.addEventListener('click', openSidebar);
  if (closeSidebarBtn) closeSidebarBtn.addEventListener('click', closeSidebar);
  if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', closeSidebar);
});
/* === قائمة تغيير أو حذف صورة الملف الشخصي === */
(function () {
  let menuOpen = false;

  function setupAvatarMenu() {
    const profileView = document.getElementById('view-profile');
    if (!profileView) return;

    const triggerEl =
      document.getElementById('profileAvatarInteractiveSlot') ||
      document.querySelector('#view-profile .profile-avatar-trigger') ||
      document.getElementById('profileAvatarBtn') ||
      profileView.querySelector('img')?.parentElement;

    if (!triggerEl) return;

    triggerEl.style.position = 'relative';
    triggerEl.style.cursor = 'pointer';

    // 1. إنشاء حقل اختيار الصورة المخفي إذا لم يكن موجوداً
    let fileInput = document.getElementById('customAvatarFileInput');
    if (!fileInput) {
      fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.id = 'customAvatarFileInput';
      fileInput.accept = 'image/*';
      fileInput.style.display = 'none';
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result !== 'string') return;
          if (typeof state !== 'undefined') {
            state.profile = state.profile || {};
            state.profile.avatar = reader.result;
          }
          menuOpen = false;
          if (typeof saveState === 'function') saveState();
          if (typeof renderAll === 'function') renderAll();
          if (typeof showToast === 'function') showToast('تم تغيير الصورة.');
        };
        reader.readAsDataURL(file);
        e.target.value = '';
      });
      document.body.appendChild(fileInput);
    }

    // 2. إنشاء القائمة المنبثقة
    let menu = document.getElementById('simpleAvatarMenu');
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'simpleAvatarMenu';
      menu.style.cssText = `
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        z-index: 9999;
        min-width: 155px;
        padding: 6px;
        border-radius: 12px;
        background: #111827;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.3);
        box-shadow: 0 10px 25px rgba(0, 0, 0, 0.45);
        display: none;
      `;

      const btnChange = document.createElement('button');
      btnChange.type = 'button';
      btnChange.textContent = 'تغيير الصورة';
      btnChange.style.cssText = 'width:100%;text-align:right;padding:8px 12px;border-radius:8px;font-size:13px;font-weight:600;background:transparent;color:#f8fafc;border:none;cursor:pointer;display:block;';
      btnChange.onclick = (e) => {
        e.stopPropagation();
        menuOpen = false;
        menu.style.display = 'none';
        fileInput.click();
      };

      const btnDelete = document.createElement('button');
      btnDelete.type = 'button';
      btnDelete.id = 'simpleAvatarDeleteBtn';
      btnDelete.textContent = 'حذف الصورة';
      btnDelete.style.cssText = 'width:100%;text-align:right;padding:8px 12px;border-radius:8px;font-size:13px;font-weight:600;background:transparent;color:#f87171;border:none;cursor:pointer;display:block;margin-top:2px;';
      btnDelete.onclick = (e) => {
        e.stopPropagation();
        if (typeof state !== 'undefined' && state.profile) {
          state.profile.avatar = '';
        }
        menuOpen = false;
        menu.style.display = 'none';
        if (typeof saveState === 'function') saveState();
        if (typeof renderAll === 'function') renderAll();
        if (typeof showToast === 'function') showToast('تم حذف الصورة.');
      };

      menu.appendChild(btnChange);
      menu.appendChild(btnDelete);
      triggerEl.appendChild(menu);

      // فتح وإغلاق القائمة عند الضغط على الصورة
      triggerEl.addEventListener('click', (e) => {
        if (e.target.closest('#simpleAvatarMenu')) return;
        e.preventDefault();
        e.stopPropagation();
        menuOpen = !menuOpen;
        const delBtn = document.getElementById('simpleAvatarDeleteBtn');
        const hasImg = Boolean(typeof state !== 'undefined' && state.profile && state.profile.avatar);
        if (delBtn) delBtn.style.display = hasImg ? 'block' : 'none';
        menu.style.display = menuOpen ? 'block' : 'none';
      }, true);

      // إغلاق القائمة عند الضغط في أي مكان خارجها
      document.addEventListener('click', (e) => {
        if (menuOpen && !triggerEl.contains(e.target)) {
          menuOpen = false;
          menu.style.display = 'none';
        }
      });
    }
  }

  // يعمل تلقائياً عند تحميل الصفحة وعند أي تحديث للواجهة
  window.addEventListener('load', setupAvatarMenu);
  setInterval(setupAvatarMenu, 1000);
})();
/* =====================================================================
   قسم "نماذج الحساني" (ترتيب القائمة + كويز للقسم + تحديد كمكتمل بتأثير الوحدات)
===================================================================== */
(function () {
  const HASSANI_STORAGE_KEY = 'step_hassani_completed_v1';

  const HASSANI_SECTIONS = [
    { key: 'grammar', label: 'القرامر', prefix: 'قرامر الحساني' },
    { key: 'reading', label: 'الريدنق', prefix: 'ريدنق الحساني' },
    { key: 'listening', label: 'الاستماع', prefix: 'استماع الحساني' }
  ];

  const HASSANI_MODELS = (() => {
    const data = { grammar: [], reading: [], listening: [] };
    HASSANI_SECTIONS.forEach(sec => {
      for (let i = 1; i <= 30; i++) {
        const num = String(i).padStart(2, '0');
        const qId = `hq-${sec.key}-${i}`;
        let sampleQuestion = null;

        if (sec.key === 'grammar') {
          const isEven = i % 2 === 0;
          sampleQuestion = {
            id: qId,
            prompt: isEven
              ? `Hassani Grammar Model #${num}: They ______ their homework before 8 PM yesterday.`
              : `Hassani Grammar Model #${num}: She usually ______ coffee in the morning.`,
            options: isEven
              ? ['had finished', 'finish', 'finishes', 'is finishing']
              : ['drink', 'drinks', 'is drinking', 'has drank'],
            correctIndex: isEven ? 0 : 1,
            explanation: isEven
              ? `نموذج ${num} (قرامر): حدث وقع قبل وقت محدد في الماضي يفضّل فيه الماضي التام (had + V3).`
              : `نموذج ${num} (قرامر): وجود usually مع فاعل مفرد (She) يتطلب مضارعاً بسيطاً بإضافة s.`
          };
        } else if (sec.key === 'reading') {
          sampleQuestion = {
            id: qId,
            prompt: `Hassani Reading Model #${num}: Which strategy helps locate a specific date fastest in a passage?`,
            options: [
              'Scanning for numbers and capital letters',
              'Translating every word into Arabic first',
              'Reading the last sentence only',
              'Guessing without reading the question'
            ],
            correctIndex: 0,
            explanation: `نموذج ${num} (ريدنق): المسح السريع (Scanning) للبحث عن الأرقام والتواريخ يوفر الوقت في قطع ستيب.`
          };
        } else {
          sampleQuestion = {
            id: qId,
            prompt: `Hassani Listening Model #${num}: Which pair of numbers is commonly confused in short audio clips?`,
            options: [
              'Fifteen (15) and fifty (50)',
              'One (1) and ten (10)',
              'Two (2) and twenty (20)',
              'Both A and C are common traps'
            ],
            correctIndex: 3,
            explanation: `نموذج ${num} (استماع): التشابه في النبر بين الأرقام (مثل 15 و50 أو 2 و20) من أبرز فخاخ الاستماع.`
          };
        }

        data[sec.key].push({
          id: `hassani-${sec.key}-${i}`,
          number: i,
          section: sec.key,
          sectionLabel: sec.label,
          title: `${sec.prefix} — نموذج ${num}`,
          summary: `نموذج تجريبي رقم ${num} لقسم ${sec.label} ضمن سلسلة نماذج الحساني (بدون أسئلة).`,
          notes: `محتوى تجريبي قابل للفتح خاص بالنموذج رقم ${num} في قسم ${sec.label}. يمكنك تحديده كمكتمل أو بدء كويز القسم.`,
          questions: [sampleQuestion]
        });
      }
    });
    return data;
  })();

  let activeHassaniTab = 'grammar';
  let hassaniSearchQuery = '';
  let hassaniSearchAllSections = false;
  let expandedHassaniId = null;

  function getCompletedHassaniIds() {
    try {
      if (typeof state !== 'undefined' && Array.isArray(state.completedHassaniModels)) {
        return state.completedHassaniModels;
      }
      const saved = JSON.parse(localStorage.getItem(HASSANI_STORAGE_KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }

  function setCompletedHassaniIds(ids) {
    const unique = Array.from(new Set(ids));
    if (typeof state !== 'undefined') {
      state.completedHassaniModels = unique;
      if (typeof saveState === 'function') saveState();
    }
    try {
      localStorage.setItem(HASSANI_STORAGE_KEY, JSON.stringify(unique));
    } catch {}
  }

  function isHassaniCompleted(modelId) {
    return getCompletedHassaniIds().includes(modelId);
  }

  function getUnitLikeCompletedStyle(isCompleted) {
    if (!isCompleted) {
      return {
        cardStyle: '',
        badgeHtml: '',
        titleClass: '',
        completeBtnStyle: ''
      };
    }

    if (typeof getCompletedLessonVisuals === 'function') {
      return getCompletedLessonVisuals(true);
    }

    const isDark = typeof isDarkThemeActive === 'function'
      ? isDarkThemeActive()
      : document.documentElement.classList.contains('dark');

    return {
      cardStyle: isDark
        ? 'border: 1px solid rgba(52, 211, 153, 0.30); background: linear-gradient(125deg, rgba(16, 185, 129, 0.09) 0%, rgba(15, 23, 42, 0.85) 70%);'
        : 'border: 1px solid rgba(5, 150, 105, 0.26); background: linear-gradient(125deg, rgba(16, 185, 129, 0.06) 0%, rgba(240, 253, 250, 0.96) 72%);',
      badgeHtml: isDark
        ? '<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 text-emerald-300 inline-flex items-center gap-1"><span>✓</span><span>منجز</span></span>'
        : '<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border border-emerald-600/25 bg-emerald-50 text-emerald-800 inline-flex items-center gap-1"><span>✓</span><span>منجز</span></span>',
      titleClass: isDark ? 'text-emerald-200' : 'text-emerald-900',
      completeBtnStyle: isDark
        ? 'background-color: rgba(148, 163, 184, 0.12); color: #a7f3d0; border: 1px solid rgba(52, 211, 153, 0.28);'
        : 'background-color: rgba(15, 23, 42, 0.04); color: #065f46; border: 1px solid rgba(5, 150, 105, 0.24);'
    };
  }

  function escapeText(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getHassaniIconSvg() {
    return `
      <svg class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
      </svg>
    `;
  }

  function reorderSidebarNavButtons(navContainer) {
    if (!navContainer) return;

    const hassaniBtn = navContainer.querySelector('.nav-btn[data-nav="hassani"]');
    const mistakesBtn = navContainer.querySelector('.nav-btn[data-nav="mistakes"]');
    if (hassaniBtn && mistakesBtn && hassaniBtn !== mistakesBtn) {
      navContainer.insertBefore(hassaniBtn, mistakesBtn);
    }

    const profileBtn = navContainer.querySelector('.nav-btn[data-nav="profile"]');
    const settingsBtn = navContainer.querySelector('.nav-btn[data-nav="settings"]');
    if (profileBtn && settingsBtn && profileBtn !== settingsBtn) {
      navContainer.insertBefore(profileBtn, settingsBtn);
    }
  }

  function ensureHassaniViewAndNav() {
    const dashView = document.getElementById('view-dashboard');
    const viewsContainer = dashView ? dashView.parentElement : null;

    if (viewsContainer && !document.getElementById('view-hassani')) {
      const sectionEl = document.createElement('section');
      sectionEl.id = 'view-hassani';
      sectionEl.className = 'hidden space-y-6';
      sectionEl.innerHTML = `
        <div class="surface-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div class="flex items-start gap-3.5">
            <div class="subtle-box p-2.5 rounded-xl shrink-0">
              ${getHassaniIconSvg()}
            </div>
            <div class="space-y-1">
              <h2 class="text-xl font-bold">نماذج الحساني</h2>
              <p class="text-xs sm:text-sm" style="color: var(--text-muted);">
                30 نموذجاً تجريبياً قابلاً للفتح في كل قسم (القرامر، الريدنق، الاستماع) مع إمكانية بدء كويز القسم وتحديد الإنجاز.
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <span id="hassaniResultsCounter" class="accent-badge text-xs font-bold px-3 py-1 rounded-full">
              30 نموذج
            </span>
            <button
              type="button"
              id="hassaniStartSectionQuizBtn"
              class="accent-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition"
            >
              بدء على شكل كويز
            </button>
          </div>
        </div>

        <div class="surface-card rounded-2xl p-4 sm:p-5 space-y-4">
          <div class="grid grid-cols-3 gap-2.5" id="hassaniTabsRow">
            <button type="button" data-hassani-tab="grammar" class="hassani-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center">
              القرامر (30)
            </button>
            <button type="button" data-hassani-tab="reading" class="hassani-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center">
              الريدنق (30)
            </button>
            <button type="button" data-hassani-tab="listening" class="hassani-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center">
              الاستماع (30)
            </button>
          </div>

          <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div class="relative flex-1">
              <input
                type="search"
                id="hassaniSearchInput"
                placeholder="ابحث برقم النموذج أو العنوان (مثال: 05 أو قرامر أو نموذج 12)..."
                class="w-full subtle-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
              />
            </div>

            <button
              type="button"
              id="hassaniScopeBtn"
              class="subtle-box px-3.5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0 transition"
            >
              القسم الحالي
            </button>

            <button
              type="button"
              id="hassaniClearSearchBtn"
              class="elevated-box px-3.5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0 transition hidden"
            >
              مسح البحث
            </button>
          </div>
        </div>

        <div id="hassaniModelsList" class="space-y-3"></div>
      `;
      viewsContainer.appendChild(sectionEl);

      sectionEl.querySelectorAll('.hassani-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          activeHassaniTab = btn.dataset.hassaniTab;
          expandedHassaniId = null;
          renderHassaniSection();
        });
      });

      const startQuizBtn = sectionEl.querySelector('#hassaniStartSectionQuizBtn');
      if (startQuizBtn) {
        startQuizBtn.addEventListener('click', () => {
          startHassaniSectionQuiz();
        });
      }

      const searchInput = sectionEl.querySelector('#hassaniSearchInput');
      const scopeBtn = sectionEl.querySelector('#hassaniScopeBtn');
      const clearBtn = sectionEl.querySelector('#hassaniClearSearchBtn');

      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          hassaniSearchQuery = (e.target.value || '').trim();
          if (clearBtn) {
            clearBtn.classList.toggle('hidden', !hassaniSearchQuery);
          }
          renderHassaniSection();
        });
      }

      if (scopeBtn) {
        scopeBtn.addEventListener('click', () => {
          hassaniSearchAllSections = !hassaniSearchAllSections;
          scopeBtn.textContent = hassaniSearchAllSections ? 'بحث في كل الأقسام' : 'القسم الحالي';
          renderHassaniSection();
        });
      }

      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          hassaniSearchQuery = '';
          if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
          }
          clearBtn.classList.add('hidden');
          renderHassaniSection();
        });
      }
    }

    const sampleBtn = document.querySelector('.nav-btn');
    const navContainer = sampleBtn ? sampleBtn.parentElement : null;

    if (navContainer && !navContainer.querySelector('.nav-btn[data-nav="hassani"]')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.nav = 'hassani';
      btn.className = sampleBtn
        ? `${sampleBtn.className.replace('nav-item-active', '').trim()} flex items-center gap-3 py-3 px-4`
        : 'nav-btn w-full text-right py-3 px-4 rounded-xl text-sm font-semibold flex items-center gap-3 cursor-pointer';
      btn.innerHTML = `
        ${getHassaniIconSvg()}
        <span>نماذج الحساني</span>
      `;
      navContainer.appendChild(btn);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        openHassaniPage();
      });
    }

    reorderSidebarNavButtons(navContainer);
  }

  function getFilteredHassaniModels() {
    const sourceList = hassaniSearchAllSections
      ? [
          ...HASSANI_MODELS.grammar,
          ...HASSANI_MODELS.reading,
          ...HASSANI_MODELS.listening
        ]
      : (HASSANI_MODELS[activeHassaniTab] || []);

    const q = hassaniSearchQuery.toLowerCase();
    if (!q) return sourceList;

    const numericMatch = q.match(/^\d+$/);
    const parsedNum = numericMatch ? parseInt(q, 10) : null;

    return sourceList.filter(item => {
      const haystack = `${item.title} ${item.summary} ${item.notes} ${item.sectionLabel} ${item.number}`.toLowerCase();
      if (haystack.includes(q)) return true;
      if (parsedNum !== null && item.number === parsedNum) return true;
      return false;
    });
  }

  function startHassaniSectionQuiz() {
    const models = getFilteredHassaniModels();
    const questions = models
      .flatMap(m => Array.isArray(m.questions) ? m.questions : []);

    if (!questions.length) {
      if (typeof showToast === 'function') showToast('لا توجد أسئلة متاحة لكويز هذا القسم حالياً.');
      return;
    }

    const secMeta = HASSANI_SECTIONS.find(s => s.key === activeHassaniTab) || HASSANI_SECTIONS[0];
    const quizTitle = hassaniSearchAllSections
      ? 'كويز نماذج الحساني — جميع الأقسام'
      : `كويز نماذج الحساني — ${secMeta.label}`;

    if (typeof startRunner === 'function') {
      startRunner({
        mode: 'hassani_quiz',
        section: activeHassaniTab,
        sectionLabel: hassaniSearchAllSections ? 'نماذج الحساني' : `الحساني • ${secMeta.label}`,
        title: quizTitle,
        lessonId: null,
        questions
      });
    } else if (typeof showToast === 'function') {
      showToast('نافذة الاختبار غير متاحة في هذه الصفحة.');
    }
  }

  function toggleHassaniModelComplete(modelId) {
    const current = getCompletedHassaniIds();
    const idx = current.indexOf(modelId);
    let nowCompleted = false;

    if (idx === -1) {
      current.push(modelId);
      nowCompleted = true;
    } else {
      current.splice(idx, 1);
      nowCompleted = false;
    }

    setCompletedHassaniIds(current);
    renderHassaniSection();

    if (typeof showToast === 'function') {
      showToast(nowCompleted ? 'تم تحديد النموذج كمكتمل.' : 'تم إلغاء تحديد الإتمام.');
    }
  }

  function toggleHassaniModel(modelId) {
    expandedHassaniId = expandedHassaniId === modelId ? null : modelId;

    document.querySelectorAll('[data-hassani-card]').forEach(card => {
      const id = card.getAttribute('data-hassani-card');
      const isOpen = id === expandedHassaniId;
      const trigger = card.querySelector('[data-hassani-trigger]');
      const body = card.querySelector('[data-hassani-body]');
      const arrow = card.querySelector('[data-hassani-arrow]');

      if (trigger) trigger.setAttribute('aria-expanded', String(isOpen));
      if (body) body.classList.toggle('hidden', !isOpen);
      if (arrow) arrow.style.transform = isOpen ? 'rotate(180deg)' : 'rotate(0deg)';
    });
  }

  function renderHassaniSection() {
    ensureHassaniViewAndNav();

    document.querySelectorAll('.hassani-tab-btn').forEach(btn => {
      const isActive = btn.dataset.hassaniTab === activeHassaniTab;
      btn.className = `hassani-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center ${isActive ? 'accent-btn' : 'subtle-box'}`;
    });

    const listEl = document.getElementById('hassaniModelsList');
    const counterEl = document.getElementById('hassaniResultsCounter');
    const startQuizBtn = document.getElementById('hassaniStartSectionQuizBtn');
    if (!listEl) return;

    const filtered = getFilteredHassaniModels();
    const sectionCompletedCount = filtered.filter(item => isHassaniCompleted(item.id)).length;

    if (counterEl) {
      counterEl.textContent = hassaniSearchQuery
        ? `${filtered.length} نتيجة • ${sectionCompletedCount} مكتمل`
        : `${filtered.length} نموذج • ${sectionCompletedCount} مكتمل`;
    }

    if (startQuizBtn) {
      startQuizBtn.disabled = filtered.length === 0;
    }

    if (!filtered.length) {
      listEl.innerHTML = `
        <div class="surface-card rounded-2xl p-8 text-center space-y-1.5">
          <div class="text-base font-bold">لا توجد نماذج مطابقة لبحثك</div>
          <p class="text-xs" style="color: var(--text-muted);">جرّب كلمة أو رقم آخر، أو بدّل نطاق البحث.</p>
        </div>
      `;
      if (typeof applySectionFade === 'function') applySectionFade();
      return;
    }

    const idleBtnStyle = typeof getUncompletedActionBtnStyle === 'function'
      ? getUncompletedActionBtnStyle()
      : '';

    listEl.innerHTML = filtered.map(item => {
      const isOpen = expandedHassaniId === item.id;
      const isCompleted = isHassaniCompleted(item.id);
      const numLabel = String(item.number).padStart(2, '0');
      const vis = getUnitLikeCompletedStyle(isCompleted);
      const btnStyle = isCompleted ? vis.completeBtnStyle : idleBtnStyle;

      return `
        <div data-hassani-card="${item.id}" data-completed-lesson="${isCompleted ? '1' : '0'}" style="${vis.cardStyle}" class="surface-card rounded-2xl overflow-hidden transition">
          <button
            type="button"
            data-hassani-trigger
            aria-expanded="${isOpen}"
            class="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-right cursor-pointer hover:opacity-95 transition"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="accent-badge text-xs font-bold px-2.5 py-1 rounded-lg shrink-0">#${numLabel}</span>
              <div class="min-w-0 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-bold text-sm sm:text-base ${vis.titleClass}">${escapeText(item.title)}</span>
                  ${vis.badgeHtml}
                  ${hassaniSearchAllSections ? `<span class="text-[11px] px-2 py-0.5 rounded-full subtle-box">${escapeText(item.sectionLabel)}</span>` : ''}
                </div>
                <div class="text-xs truncate" style="color: var(--text-muted);">${escapeText(item.summary)}</div>
              </div>
            </div>

            <svg data-hassani-arrow class="w-5 h-5 shrink-0 transition-transform duration-200" style="color: ${isCompleted ? '#34d399' : 'var(--text-secondary)'}; transform: rotate(${isOpen ? '180deg' : '0deg'});" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          <div data-hassani-body class="${isOpen ? '' : 'hidden'} px-4 sm:px-5 pb-5 pt-2 border-t space-y-4" style="border-color: var(--border-color);">
            <div class="subtle-box rounded-xl p-4 space-y-2">
              <div class="text-xs font-bold" style="color: var(--accent-text);">
                ${escapeText(item.sectionLabel)} • نموذج تجريبي (${numLabel} / 30)
              </div>
              <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">
                ${escapeText(item.notes)}
              </p>
            </div>

            <div class="flex items-center justify-end">
              <button
                type="button"
                data-hassani-complete-btn="${item.id}"
                style="${btnStyle}"
                class="text-xs sm:text-sm px-4 py-2 rounded-xl font-semibold cursor-pointer transition"
              >
                ${isCompleted ? 'مكتمل ✓' : 'تحديد كمكتمل'}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-hassani-trigger]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const card = btn.closest('[data-hassani-card]');
        if (card) {
          toggleHassaniModel(card.getAttribute('data-hassani-card'));
        }
      });
    });

    listEl.querySelectorAll('[data-hassani-complete-btn]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const modelId = btn.getAttribute('data-hassani-complete-btn');
        if (modelId) {
          toggleHassaniModelComplete(modelId);
        }
      });
    });

    if (typeof applySectionFade === 'function') applySectionFade();
  }

  function openHassaniPage() {
    ensureHassaniViewAndNav();

    ['dashboard', 'plan', 'mistakes', 'mocks', 'links', 'profile', 'settings', 'hassani'].forEach(v => {
      const el = document.getElementById(`view-${v}`);
      if (!el) return;
      const isTarget = v === 'hassani';
      el.classList.toggle('hidden', !isTarget);
      if (isTarget) {
        el.scrollTop = 0;
        el.classList.remove('view-enter');
        void el.offsetWidth;
        el.classList.add('view-enter');
      }
    });

    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('nav-item-active', btn.dataset.nav === 'hassani');
    });

    if (typeof closeSidebar === 'function') closeSidebar();
    if (typeof mountCleanFooterInsideContentArea === 'function') mountCleanFooterInsideContentArea();
    renderHassaniSection();
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }

  document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('.nav-btn');
    if (!navBtn) return;
    const navTarget = navBtn.dataset.nav;
    const hassaniView = document.getElementById('view-hassani');
    if (navTarget && navTarget !== 'hassani' && hassaniView) {
      hassaniView.classList.add('hidden');
    }
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    ensureHassaniViewAndNav();
    renderHassaniSection();
  });

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    ensureHassaniViewAndNav();
    renderHassaniSection();
  }
})();
/* =====================================================================
   تغيير أو حذف صورة الملف الشخصي عند الضغط عليها (متوافق مع HTML)
===================================================================== */
(function () {
  const AVATAR_KEY = 'step_profile_avatar_v2';
  let menuOpen = false;

  function getSavedAvatar() {
    if (typeof state !== 'undefined' && state && state.profile && typeof state.profile.avatar === 'string' && state.profile.avatar) {
      return state.profile.avatar;
    }
    try {
      return localStorage.getItem(AVATAR_KEY) || '';
    } catch {
      return '';
    }
  }

  function saveAvatarValue(dataUrl) {
    if (typeof state !== 'undefined') {
      state.profile = state.profile || {};
      state.profile.avatar = dataUrl || '';
    }
    try {
      if (dataUrl) {
        localStorage.setItem(AVATAR_KEY, dataUrl);
      } else {
        localStorage.removeItem(AVATAR_KEY);
      }
    } catch {}
    if (typeof saveState === 'function') {
      saveState();
    }
  }

  function refreshAllAvatarElements(dataUrl) {
    const fallbackLetter = (
      (typeof state !== 'undefined' && state && state.profile && state.profile.name) ||
      document.getElementById('profileDisplayName')?.textContent ||
      'م'
    ).trim().charAt(0).toUpperCase() || 'م';

    document.querySelectorAll('[data-user-avatar-img]').forEach(img => {
      if (dataUrl) {
        img.src = dataUrl;
        img.classList.remove('hidden');
        img.style.display = 'block';
      } else {
        img.removeAttribute('src');
        img.classList.add('hidden');
        img.style.display = 'none';
      }
    });

    document.querySelectorAll('[data-user-avatar-fallback]').forEach(el => {
      el.textContent = fallbackLetter;
      el.classList.toggle('hidden', Boolean(dataUrl));
      el.style.display = dataUrl ? 'none' : 'flex';
    });

    const delBtn = document.getElementById('avatarMenuDeleteBtn');
    if (delBtn) {
      delBtn.style.display = dataUrl ? 'block' : 'none';
    }
  }

  function openAvatarChooser() {
    let input = document.getElementById('profileAvatarUpload');
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.id = 'profileAvatarUpload';
      input.accept = 'image/*';
      input.className = 'hidden';
      document.body.appendChild(input);
    }

    input.onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;

      if (!file.type || !file.type.startsWith('image/')) {
        if (typeof showToast === 'function') showToast('اختر ملف صورة صالح.');
        e.target.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        if (!result) return;
        saveAvatarValue(result);
        refreshAllAvatarElements(result);
        menuOpen = false;
        const menu = document.getElementById('avatarActionDropdown');
        if (menu) menu.style.display = 'none';
        if (typeof showToast === 'function') showToast('تم تغيير الصورة الشخصية.');
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    };

    input.click();
  }

  // توفير الدوال في النطاق العام تحسباً لأي استدعاء مباشر من onclick في HTML
  window.triggerAvatarFilePicker = openAvatarChooser;
  window.handleAvatarFileUpload = function (e) {
    const file = e?.target?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) return;
      saveAvatarValue(result);
      refreshAllAvatarElements(result);
      if (typeof showToast === 'function') showToast('تم تغيير الصورة الشخصية.');
    };
    reader.readAsDataURL(file);
    if (e.target) e.target.value = '';
  };

  function bindProfileAvatarMenu() {
    const profileView = document.getElementById('view-profile');
    if (!profileView) return;

    const avatarBtn = profileView.querySelector('button[aria-label="تغيير الصورة الشخصية"], button[title*="الصورة الشخصية"]');
    if (!avatarBtn) return;

    // إزالة onclick القديم حتى لا يفتح نافذة الملفات مباشرة قبل إظهار القائمة
    if (avatarBtn.hasAttribute('onclick')) {
      avatarBtn.removeAttribute('onclick');
    }

    const parentBox = avatarBtn.parentElement;
    if (!parentBox) return;

    if (getComputedStyle(parentBox).position === 'static') {
      parentBox.style.position = 'relative';
    }

    let menu = document.getElementById('avatarActionDropdown');
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'avatarActionDropdown';
      menu.style.cssText = `
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        min-width: 165px;
        padding: 6px;
        border-radius: 12px;
        background: #111827;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.35);
        box-shadow: 0 14px 30px rgba(0, 0, 0, 0.5);
        display: none;
        z-index: 9999;
      `;

      const changeBtn = document.createElement('button');
      changeBtn.type = 'button';
      changeBtn.textContent = 'تغيير صورة';
      changeBtn.style.cssText = `
        width: 100%;
        text-align: right;
        padding: 9px 12px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 700;
        background: transparent;
        color: #f8fafc;
        border: none;
        cursor: pointer;
        display: block;
      `;
      changeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        menuOpen = false;
        menu.style.display = 'none';
        openAvatarChooser();
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.id = 'avatarMenuDeleteBtn';
      deleteBtn.textContent = 'حذف الصورة';
      deleteBtn.style.cssText = `
        width: 100%;
        text-align: right;
        padding: 9px 12px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 700;
        background: transparent;
        color: #f87171;
        border: none;
        cursor: pointer;
        display: none;
        margin-top: 2px;
      `;
      deleteBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        saveAvatarValue('');
        refreshAllAvatarElements('');
        menuOpen = false;
        menu.style.display = 'none';
        if (typeof showToast === 'function') showToast('تم حذف الصورة الشخصية.');
      });

      menu.appendChild(changeBtn);
      menu.appendChild(deleteBtn);
      parentBox.appendChild(menu);

      avatarBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        menuOpen = !menuOpen;
        const currentImg = getSavedAvatar();
        deleteBtn.style.display = currentImg ? 'block' : 'none';
        menu.style.display = menuOpen ? 'block' : 'none';
      });

      document.addEventListener('click', (e) => {
        if (menuOpen && !parentBox.contains(e.target)) {
          menuOpen = false;
          menu.style.display = 'none';
        }
      });
    }

    const saved = getSavedAvatar();
    if (saved && typeof state !== 'undefined' && state && state.profile && !state.profile.avatar) {
      state.profile.avatar = saved;
    }
    refreshAllAvatarElements(saved);
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindProfileAvatarMenu();
    setTimeout(bindProfileAvatarMenu, 300);
  });

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    bindProfileAvatarMenu();
  }
})();
/* =====================================================================
   تثبيت ترتيب القائمة الجانبية في جميع الصفحات
===================================================================== */
(function () {
  function lockSidebarOrder() {
    const sampleBtn = document.querySelector('.nav-btn');
    const nav = sampleBtn ? sampleBtn.parentElement : null;
    if (!nav) return;

    const desiredOrder = [
      'dashboard',
      'plan',
      'hassani',
      'mistakes',
      'profile',
      'settings'
    ];

    const buttonsByKey = new Map();
    nav.querySelectorAll('.nav-btn').forEach(btn => {
      const key = btn.dataset.nav;
      if (key) buttonsByKey.set(key, btn);
    });

    desiredOrder.forEach(key => {
      const btn = buttonsByKey.get(key);
      if (btn && btn.parentElement === nav) {
        nav.appendChild(btn);
      }
    });

    // إبقاء أي أزرار إضافية غير مذكورة في نهاية القائمة بدون تبديل
    buttonsByKey.forEach((btn, key) => {
      if (!desiredOrder.includes(key) && btn.parentElement === nav) {
        nav.appendChild(btn);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', lockSidebarOrder);
  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    lockSidebarOrder();
  }
  setInterval(lockSidebarOrder, 400);
})();
/* =====================================================================
   زر مباشر تحت صورة الملف الشخصي لتغيير الصورة أو حذفها
===================================================================== */
(function () {
  const AVATAR_STORE_KEY = 'step_user_avatar_direct_v1';

  function readAvatar() {
    if (typeof state !== 'undefined' && state && state.profile && typeof state.profile.avatar === 'string' && state.profile.avatar) {
      return state.profile.avatar;
    }
    try {
      return localStorage.getItem(AVATAR_STORE_KEY) || '';
    } catch {
      return '';
    }
  }

  function writeAvatar(dataUrl) {
    if (typeof state !== 'undefined') {
      state.profile = state.profile || {};
      state.profile.avatar = dataUrl || '';
    }
    try {
      if (dataUrl) {
        localStorage.setItem(AVATAR_STORE_KEY, dataUrl);
      } else {
        localStorage.removeItem(AVATAR_STORE_KEY);
      }
    } catch {}
    if (typeof saveState === 'function') {
      saveState();
    }
  }

  function applyAvatarEverywhere(dataUrl) {
    const initial = (
      (typeof state !== 'undefined' && state && state.profile && state.profile.name) ||
      document.getElementById('profileDisplayName')?.textContent ||
      'م'
    ).trim().charAt(0).toUpperCase() || 'م';

    document.querySelectorAll('[data-user-avatar-img]').forEach(img => {
      if (dataUrl) {
        img.src = dataUrl;
        img.classList.remove('hidden');
        img.style.display = 'block';
      } else {
        img.removeAttribute('src');
        img.classList.add('hidden');
        img.style.display = 'none';
      }
    });

    document.querySelectorAll('[data-user-avatar-fallback]').forEach(el => {
      el.textContent = initial;
      el.classList.toggle('hidden', Boolean(dataUrl));
      el.style.display = dataUrl ? 'none' : 'flex';
    });

    const delBtn = document.getElementById('directDeleteAvatarBtn');
    if (delBtn) {
      delBtn.classList.toggle('hidden', !dataUrl);
      delBtn.style.display = dataUrl ? 'inline-flex' : 'none';
    }
  }

  function ensureDirectAvatarInput() {
    let input = document.getElementById('directAvatarFileInput');
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.id = 'directAvatarFileInput';
      input.accept = 'image/*';
      input.style.display = 'none';

      input.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        if (!file.type || !file.type.startsWith('image/')) {
          if (typeof showToast === 'function') showToast('اختر ملف صورة صالح.');
          e.target.value = '';
          return;
        }

        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          if (!result) return;
          writeAvatar(result);
          applyAvatarEverywhere(result);
          if (typeof showToast === 'function') showToast('تم تحديث صورة الحساب.');
        };
        reader.readAsDataURL(file);
        e.target.value = '';
      });

      document.body.appendChild(input);
    }
    return input;
  }

  function mountButtonsUnderAvatar() {
    const profileView = document.getElementById('view-profile');
    if (!profileView) return;

    const fileInput = ensureDirectAvatarInput();
    const avatarImg = profileView.querySelector('[data-user-avatar-img]');
    const avatarAnchor =
      (avatarImg && avatarImg.closest('button, div')) ||
      profileView.querySelector('.flex.items-center.gap-4 > div:first-child') ||
      profileView.querySelector('.surface-card');

    if (!avatarAnchor) return;

    let bar = document.getElementById('directAvatarButtonsBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'directAvatarButtonsBar';
      bar.className = 'flex flex-wrap items-center gap-2 mt-2';

      const changeBtn = document.createElement('button');
      changeBtn.type = 'button';
      changeBtn.id = 'directChangeAvatarBtn';
      changeBtn.textContent = 'تغيير الصورة';
      changeBtn.className = 'elevated-box px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer hover:opacity-90 transition';
      changeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fileInput.click();
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.id = 'directDeleteAvatarBtn';
      deleteBtn.textContent = 'حذف الصورة';
      deleteBtn.className = 'px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer border border-rose-500/40 text-rose-400 hover:bg-rose-500/10 transition hidden';
      deleteBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        writeAvatar('');
        applyAvatarEverywhere('');
        if (typeof showToast === 'function') showToast('تم حذف الصورة.');
      });

      bar.appendChild(changeBtn);
      bar.appendChild(deleteBtn);

      // وضع الأزرار تحت عنصر الصورة مباشرة
      if (avatarAnchor.parentElement && avatarAnchor.parentElement.classList.contains('flex-col')) {
        avatarAnchor.insertAdjacentElement('afterend', bar);
      } else {
        const stackWrapper = document.createElement('div');
        stackWrapper.className = 'flex flex-col items-center shrink-0';
        avatarAnchor.parentNode.insertBefore(stackWrapper, avatarAnchor);
        stackWrapper.appendChild(avatarAnchor);
        stackWrapper.appendChild(bar);
      }
    }

    const current = readAvatar();
    if (current && typeof state !== 'undefined' && state && state.profile && !state.profile.avatar) {
      state.profile.avatar = current;
    }
    applyAvatarEverywhere(current);
  }

  document.addEventListener('DOMContentLoaded', () => {
    mountButtonsUnderAvatar();
    setTimeout(mountButtonsUnderAvatar, 300);
  });

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    mountButtonsUnderAvatar();
  }
})();
/* =====================================================================
   تثبيت ترتيب القائمة الجانبية بشكل آمن (بدون حوسة عند الضغط)
===================================================================== */
(function () {
  let isReorderingNav = false;

  function applyCleanSidebarOrder() {
    if (isReorderingNav) return;

    const sampleBtn = document.querySelector('.nav-btn');
    const nav = sampleBtn ? sampleBtn.parentElement : null;
    if (!nav) return;

    isReorderingNav = true;
    try {
      const allBtns = Array.from(nav.querySelectorAll('.nav-btn'));
      if (!allBtns.length) return;

      // ترتيب أساسي واضح يضع الحساني فوق بنك الأخطاء، والصفحة الشخصية فوق الإعدادات،
      // مع الإبقاء على الاختبارات المحاكية والروابط في ترتيبها الطبيعي دون دفعها للأسفل
      const preferredOrder = [
        'dashboard',
        'plan',
        'hassani',
        'mocks',
        'links',
        'mistakes',
        'profile',
        'settings'
      ];

      const map = new Map();
      allBtns.forEach(btn => {
        const key = btn.dataset.nav;
        if (key && !map.has(key)) {
          map.set(key, btn);
        }
      });

      const orderedNodes = [];
      preferredOrder.forEach(key => {
        if (map.has(key)) {
          orderedNodes.push(map.get(key));
          map.delete(key);
        }
      });

      // إضافة أي أزرار أخرى موجودة في القائمة بنفس ترتيبها الأصلي
      allBtns.forEach(btn => {
        if (map.has(btn.dataset.nav)) {
          orderedNodes.push(btn);
          map.delete(btn.dataset.nav);
        }
      });

      // إعادة الإدراج فقط إذا كان الترتيب الحالي مختلفاً بالفعل
      const currentOrder = Array.from(nav.querySelectorAll('.nav-btn'));
      const isDifferent =
        currentOrder.length !== orderedNodes.length ||
        orderedNodes.some((node, idx) => currentOrder[idx] !== node);

      if (isDifferent) {
        orderedNodes.forEach(node => nav.appendChild(node));
      }
    } finally {
      isReorderingNav = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyCleanSidebarOrder();
    setTimeout(applyCleanSidebarOrder, 200);
  });

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    applyCleanSidebarOrder();
  }

  // مراقبة تغيرات القائمة فقط عند إضافة أو إزالة أزرار، وليس عند كل ضغطة
  const sampleForObserver = document.querySelector('.nav-btn');
  if (sampleForObserver && sampleForObserver.parentElement && typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver((mutations) => {
      if (isReorderingNav) return;
      const structuralChange = mutations.some(m => m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0));
      if (structuralChange) {
        applyCleanSidebarOrder();
      }
    });
    observer.observe(sampleForObserver.parentElement, { childList: true });
  }
})();
